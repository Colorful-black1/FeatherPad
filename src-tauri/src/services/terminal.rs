use crate::models::{AppError, ErrorCode};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::{
    collections::HashMap,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    thread,
};

const MAX_WRITE_BYTES: usize = 64 * 1024;
const MIN_COLS: u16 = 20;
const MAX_COLS: u16 = 500;
const MIN_ROWS: u16 = 5;
const MAX_ROWS: u16 = 200;

#[derive(Clone, Debug)]
pub enum TerminalEvent {
    Output {
        session_id: String,
        data: Vec<u8>,
    },
    Exit {
        session_id: String,
        code: Option<u32>,
    },
}

pub type TerminalSink = Arc<dyn Fn(TerminalEvent) + Send + Sync>;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalOpenResult {
    pub session_id: String,
    pub shell: String,
}

struct TerminalSession {
    owner: String,
    master: Arc<Mutex<Box<dyn MasterPty + Send>>>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

#[derive(Default)]
pub struct TerminalService {
    sessions: Mutex<HashMap<String, TerminalSession>>,
}

impl TerminalService {
    pub fn open(
        &self,
        owner: &str,
        session_id: String,
        cwd: &Path,
        cols: u16,
        rows: u16,
        sink: TerminalSink,
    ) -> Result<TerminalOpenResult, AppError> {
        validate_session_id(&session_id)?;
        if owner.is_empty() || owner.len() > 128 {
            return Err(AppError::new(ErrorCode::InvalidInput, "终端窗口标识无效。"));
        }
        let (cols, rows) = clamped_size(cols, rows);
        if !cwd.is_dir() {
            return Err(AppError::new(
                ErrorCode::NotFound,
                "终端工作目录不存在或不可用。",
            ));
        }
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| AppError::new(ErrorCode::Internal, "终端服务暂时不可用，请重试。"))?;
        if sessions.contains_key(&session_id) {
            return Err(AppError::new(
                ErrorCode::Busy,
                "终端会话标识已存在，请重新打开终端。",
            ));
        }
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|_| AppError::new(ErrorCode::Internal, "无法创建本地终端，请重试。"))?;
        let (program, args, shell_label) = shell_command();
        let mut command = CommandBuilder::new(&program);
        for argument in &args {
            command.arg(argument);
        }
        command.cwd(cwd);
        command.env("TERM", "xterm-256color");
        let mut child = pair.slave.spawn_command(command).map_err(|_| {
            AppError::new(
                ErrorCode::Internal,
                "无法启动本地终端，请检查系统终端可用性。",
            )
        })?;
        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|_| AppError::new(ErrorCode::Internal, "无法读取终端输出。"))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|_| AppError::new(ErrorCode::Internal, "无法连接终端输入。"))?;
        let killer = child.clone_killer();
        let master: Arc<Mutex<Box<dyn MasterPty + Send>>> = Arc::new(Mutex::new(pair.master));
        let writer: Arc<Mutex<Box<dyn Write + Send>>> = Arc::new(Mutex::new(writer));
        sessions.insert(
            session_id.clone(),
            TerminalSession {
                owner: owner.to_owned(),
                master,
                writer,
                killer,
            },
        );
        drop(sessions);

        let reader_sink = sink.clone();
        let reader_session = session_id.clone();
        thread::spawn(move || read_output(reader, reader_sink, reader_session));

        let wait_sink = sink;
        let wait_session = session_id.clone();
        thread::spawn(move || {
            let exit = child.wait();
            let code = exit.ok().map(|status| status.exit_code());
            wait_sink(TerminalEvent::Exit {
                session_id: wait_session,
                code,
            });
        });

        Ok(TerminalOpenResult {
            session_id,
            shell: shell_label,
        })
    }

    pub fn write(&self, owner: &str, session_id: &str, data: &str) -> Result<(), AppError> {
        validate_session_id(session_id)?;
        if data.len() > MAX_WRITE_BYTES {
            return Err(AppError::new(
                ErrorCode::TooLarge,
                "终端单次输入超过 64 KiB 上限。",
            ));
        }
        let writer = {
            let sessions = self
                .sessions
                .lock()
                .map_err(|_| AppError::new(ErrorCode::Internal, "终端服务暂时不可用。"))?;
            let session = sessions.get(session_id).ok_or_else(|| {
                AppError::new(ErrorCode::NotFound, "终端会话已结束，请重新打开终端。")
            })?;
            if session.owner != owner {
                return Err(AppError::new(
                    ErrorCode::OutOfScope,
                    "不能操作其他窗口的终端。",
                ));
            }
            session.writer.clone()
        };
        let mut writer = writer
            .lock()
            .map_err(|_| AppError::new(ErrorCode::Internal, "终端输入通道暂时不可用。"))?;
        writer
            .write_all(data.as_bytes())
            .and_then(|_| writer.flush())
            .map_err(|_| AppError::new(ErrorCode::Internal, "无法写入终端，请重新打开终端。"))
    }

    pub fn resize(
        &self,
        owner: &str,
        session_id: &str,
        cols: u16,
        rows: u16,
    ) -> Result<(), AppError> {
        validate_session_id(session_id)?;
        let (cols, rows) = clamped_size(cols, rows);
        let master = {
            let sessions = self
                .sessions
                .lock()
                .map_err(|_| AppError::new(ErrorCode::Internal, "终端服务暂时不可用。"))?;
            let session = sessions
                .get(session_id)
                .ok_or_else(|| AppError::new(ErrorCode::NotFound, "终端会话已结束。"))?;
            if session.owner != owner {
                return Err(AppError::new(
                    ErrorCode::OutOfScope,
                    "不能操作其他窗口的终端。",
                ));
            }
            session.master.clone()
        };
        let master = master
            .lock()
            .map_err(|_| AppError::new(ErrorCode::Internal, "终端尺寸同步失败。"))?;
        master
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|_| AppError::new(ErrorCode::Internal, "终端尺寸同步失败。"))
    }

    pub fn close(&self, owner: &str, session_id: &str) -> Result<bool, AppError> {
        validate_session_id(session_id)?;
        let mut session = {
            let mut sessions = self
                .sessions
                .lock()
                .map_err(|_| AppError::new(ErrorCode::Internal, "终端服务暂时不可用。"))?;
            let Some(session) = sessions.get(session_id) else {
                return Ok(false);
            };
            if session.owner != owner {
                return Err(AppError::new(
                    ErrorCode::OutOfScope,
                    "不能操作其他窗口的终端。",
                ));
            }
            sessions
                .remove(session_id)
                .ok_or_else(|| AppError::new(ErrorCode::NotFound, "终端会话已结束。"))?
        };
        let _ = session.killer.kill();
        Ok(true)
    }

    pub fn close_owner(&self, owner: &str) {
        let removed: Vec<TerminalSession> = match self.sessions.lock() {
            Ok(mut sessions) => {
                let keys: Vec<String> = sessions
                    .iter()
                    .filter(|(_, session)| session.owner == owner)
                    .map(|(key, _)| key.clone())
                    .collect();
                keys.into_iter()
                    .filter_map(|key| sessions.remove(&key))
                    .collect()
            }
            Err(_) => Vec::new(),
        };
        for mut session in removed {
            let _ = session.killer.kill();
        }
    }
}

fn validate_session_id(id: &str) -> Result<(), AppError> {
    if uuid::Uuid::parse_str(id)
        .ok()
        .map(|value| value.to_string())
        .as_deref()
        != Some(id)
    {
        return Err(AppError::new(ErrorCode::InvalidInput, "终端会话标识无效。"));
    }
    Ok(())
}

fn clamped_size(cols: u16, rows: u16) -> (u16, u16) {
    (
        cols.clamp(MIN_COLS, MAX_COLS),
        rows.clamp(MIN_ROWS, MAX_ROWS),
    )
}

fn read_output(mut reader: Box<dyn Read + Send>, sink: TerminalSink, session_id: String) {
    let mut buffer = [0u8; 8192];
    loop {
        match reader.read(&mut buffer) {
            Ok(0) | Err(_) => break,
            Ok(read) => sink(TerminalEvent::Output {
                session_id: session_id.clone(),
                data: buffer[..read].to_vec(),
            }),
        }
    }
}

fn shell_command() -> (String, Vec<String>, String) {
    #[cfg(windows)]
    {
        let system_root = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
        let powershell = system_root.join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
        if powershell.is_file() {
            return (
                powershell.to_string_lossy().into_owned(),
                vec!["-NoLogo".to_owned()],
                "PowerShell".to_owned(),
            );
        }
        if let Some(comspec) = std::env::var_os("ComSpec") {
            let command = PathBuf::from(comspec);
            if command.is_file() {
                return (
                    command.to_string_lossy().into_owned(),
                    Vec::new(),
                    "命令提示符".to_owned(),
                );
            }
        }
        (
            "powershell.exe".to_owned(),
            vec!["-NoLogo".to_owned()],
            "PowerShell".to_owned(),
        )
    }
    #[cfg(not(windows))]
    {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_owned());
        let label = Path::new(&shell)
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| "shell".to_owned());
        (shell, Vec::new(), label)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        sync::mpsc,
        time::{Duration, Instant},
    };

    #[test]
    fn validates_bounds_and_session_ids() {
        assert_eq!(clamped_size(1, 1), (MIN_COLS, MIN_ROWS));
        assert_eq!(clamped_size(999, 999), (MAX_COLS, MAX_ROWS));
        let service = TerminalService::default();
        let sink: TerminalSink = Arc::new(|_| {});
        let error = service
            .open(
                "window",
                "not-a-uuid".into(),
                &std::env::temp_dir(),
                80,
                24,
                sink,
            )
            .unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidInput);
    }

    #[test]
    fn opens_local_shell_writes_input_and_closes() {
        let service = TerminalService::default();
        let session_id = uuid::Uuid::new_v4().to_string();
        let (sender, receiver) = mpsc::channel();
        let sink: TerminalSink = Arc::new(move |event| {
            let _ = sender.send(event);
        });
        let opened = service
            .open(
                "terminal-test-window",
                session_id.clone(),
                &std::env::temp_dir(),
                80,
                24,
                sink,
            )
            .expect("open terminal");
        assert_eq!(opened.session_id, session_id);
        if opened.shell.is_empty() {
            panic!("missing shell name");
        }
        #[cfg(windows)]
        let command = "Write-Output ('FP' + '_PTY_OK')\r";
        #[cfg(not(windows))]
        let command = "printf 'FP''_PTY_OK\\n'\n";
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut output = Vec::new();
        let mut responded = 0usize;
        let mut wrote_command = false;
        let mut matched = false;
        while Instant::now() < deadline {
            match receiver.recv_timeout(Duration::from_millis(100)) {
                Ok(TerminalEvent::Output { data, .. }) => {
                    output.extend_from_slice(&data);
                    let queries = output
                        .windows(4)
                        .filter(|window| *window == b"\x1b[6n")
                        .count();
                    while responded < queries {
                        let _ = service.write("terminal-test-window", &session_id, "\x1b[1;1R");
                        responded += 1;
                    }
                    if responded > 0 && !wrote_command {
                        service
                            .write("terminal-test-window", &session_id, command)
                            .expect("write terminal command");
                        wrote_command = true;
                    }
                    if output.windows(9).any(|window| window == b"FP_PTY_OK") {
                        matched = true;
                        break;
                    }
                }
                Ok(TerminalEvent::Exit { .. }) => break,
                Err(_) => {}
            }
        }
        let _ = service.close("terminal-test-window", &session_id);
        assert!(
            matched,
            "terminal output did not contain marker: {}",
            String::from_utf8_lossy(&output)
        );
    }
}
