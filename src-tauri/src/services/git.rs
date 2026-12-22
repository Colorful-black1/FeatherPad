use crate::models::{AppError, ErrorCode};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    ffi::OsString,
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const MAX_STATUS_OUTPUT: usize = 16 * 1024 * 1024;
const MAX_STATUS_ENTRIES: usize = 20_000;
const STATUS_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone)]
pub struct GitRootInput {
    pub grant_id: String,
    pub path: PathBuf,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusEntry {
    pub root_id: String,
    pub path: String,
    pub index: &'static str,
    pub worktree: &'static str,
    pub conflicted: bool,
    pub ignored: bool,
    pub directory: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusSnapshot {
    pub available: bool,
    pub message: Option<String>,
    pub entries: Vec<GitStatusEntry>,
}

#[derive(Debug)]
struct RepoInfo {
    work_tree: PathBuf,
    key: String,
}

#[derive(Debug)]
struct ScopeRoot {
    grant_id: String,
    relative: String,
}

struct DiscoveredRoot {
    repo: RepoInfo,
    scope: ScopeRoot,
}

struct GitOutput {
    stdout: Vec<u8>,
    stderr: Vec<u8>,
    success: bool,
}

pub fn git_binary_name() -> &'static str {
    if cfg!(windows) {
        "git.exe"
    } else {
        "git"
    }
}

pub fn read_status(git: &Path, roots: &[GitRootInput]) -> Result<GitStatusSnapshot, AppError> {
    if roots.is_empty() {
        return Ok(GitStatusSnapshot {
            available: true,
            message: None,
            entries: Vec::new(),
        });
    }
    let discovered = discover_roots(git, roots)?;
    let mut groups: BTreeMap<String, (PathBuf, Vec<ScopeRoot>)> = BTreeMap::new();
    for item in discovered {
        let entry = groups
            .entry(item.repo.key)
            .or_insert_with(|| (item.repo.work_tree, Vec::new()));
        entry.1.push(item.scope);
    }
    let mut entries = Vec::new();
    for (_, (work_tree, scopes)) in groups {
        let repo_entries = read_repo_status(git, &work_tree, &scopes)?;
        for entry in repo_entries {
            if entries.len() >= MAX_STATUS_ENTRIES {
                break;
            }
            entries.push(entry);
        }
    }
    entries.sort_by(|left, right| {
        left.root_id
            .cmp(&right.root_id)
            .then_with(|| left.path.cmp(&right.path))
    });
    Ok(GitStatusSnapshot {
        available: true,
        message: None,
        entries,
    })
}

fn read_repo_status(
    git: &Path,
    work_tree: &Path,
    scopes: &[ScopeRoot],
) -> Result<Vec<GitStatusEntry>, AppError> {
    let mut args = vec![
        OsString::from("status"),
        OsString::from("--porcelain=v1"),
        OsString::from("--untracked-files=all"),
        OsString::from("--ignored=matching"),
        OsString::from("--no-renames"),
        OsString::from("-z"),
        OsString::from("--"),
    ];
    for scope in scopes {
        args.push(OsString::from(if scope.relative.is_empty() {
            ".".to_owned()
        } else {
            scope.relative.clone()
        }));
    }
    let output = run_git(git, work_tree, &args, STATUS_TIMEOUT, MAX_STATUS_OUTPUT)?;
    if !output.success {
        return Err(git_failure("读取 Git 状态失败", &output));
    }
    Ok(parse_status_output(&output.stdout, scopes))
}

fn parse_status_output(bytes: &[u8], scopes: &[ScopeRoot]) -> Vec<GitStatusEntry> {
    let mut entries = Vec::new();
    for raw in bytes.split(|byte| *byte == 0) {
        if raw.len() < 4 || raw[2] != b' ' {
            continue;
        }
        let x = raw[0] as char;
        let y = raw[1] as char;
        let raw_path = String::from_utf8_lossy(&raw[3..]).replace('\\', "/");
        let ignored = x == '!' && y == '!';
        let (path, directory) = if ignored {
            match raw_path.strip_suffix('/') {
                Some(path) => (path.to_owned(), true),
                None => (raw_path, false),
            }
        } else {
            (raw_path, false)
        };
        let Some((scope, relative)) = match_scope(&path, scopes) else {
            continue;
        };
        let (index, worktree, conflicted) = parse_status_pair(x, y);
        if !ignored && index == "unmodified" && worktree == "unmodified" {
            continue;
        }
        entries.push(GitStatusEntry {
            root_id: scope.grant_id.clone(),
            path: relative,
            index,
            worktree,
            conflicted,
            ignored,
            directory,
        });
        if entries.len() >= MAX_STATUS_ENTRIES {
            break;
        }
    }
    entries
}

fn parse_status_pair(x: char, y: char) -> (&'static str, &'static str, bool) {
    if matches!(
        (x, y),
        ('A', 'A') | ('D', 'D') | ('U', 'D') | ('U', 'A') | ('D', 'U') | ('A', 'U') | ('U', 'U')
    ) {
        return ("unmerged", "unmerged", true);
    }
    if x == '?' && y == '?' {
        return ("unmodified", "untracked", false);
    }
    if x == '!' && y == '!' {
        return ("unmodified", "unmodified", false);
    }
    (status_name(x), status_name(y), false)
}

fn status_name(value: char) -> &'static str {
    match value {
        'M' => "modified",
        'T' => "type-changed",
        'A' => "added",
        'D' => "deleted",
        'R' => "renamed",
        'C' => "copied",
        'U' => "unmerged",
        _ => "unmodified",
    }
}

fn discover_roots(git: &Path, roots: &[GitRootInput]) -> Result<Vec<DiscoveredRoot>, AppError> {
    let mut out = Vec::new();
    for root in roots {
        let Some(repo) = discover_repo(git, &root.path)? else {
            continue;
        };
        let relative = relative_to_worktree(&root.path, &repo.work_tree)?;
        out.push(DiscoveredRoot {
            scope: ScopeRoot {
                grant_id: root.grant_id.clone(),
                relative,
            },
            repo,
        });
    }
    Ok(out)
}

fn discover_repo(git: &Path, cwd: &Path) -> Result<Option<RepoInfo>, AppError> {
    let output = run_git(
        git,
        cwd,
        &[
            OsString::from("rev-parse"),
            OsString::from("--is-inside-work-tree"),
            OsString::from("--show-toplevel"),
            OsString::from("--absolute-git-dir"),
            OsString::from("--git-common-dir"),
        ],
        STATUS_TIMEOUT,
        65_536,
    )?;
    if !output.success {
        return Ok(None);
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let lines: Vec<&str> = text.lines().map(str::trim).collect();
    if lines.first().copied() != Some("true") || lines.len() < 4 {
        return Ok(None);
    }
    let work_tree = canonical_existing(Path::new(lines[1]))?;
    let _git_dir = canonical_existing(Path::new(lines[2]))?;
    let common_raw = Path::new(lines[3]);
    let common_path = if common_raw.is_absolute() {
        common_raw.to_path_buf()
    } else {
        cwd.join(common_raw)
    };
    let common_dir = canonical_existing(&common_path)?;
    let key = repo_key(&common_dir);
    Ok(Some(RepoInfo { work_tree, key }))
}

fn canonical_existing(path: &Path) -> Result<PathBuf, AppError> {
    path.canonicalize().map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            AppError::new(ErrorCode::NotFound, "Git 仓库路径不存在。")
        } else {
            AppError::new(ErrorCode::Internal, "无法解析 Git 仓库路径。")
        }
    })
}

fn repo_key(common_dir: &Path) -> String {
    let mut hasher = Sha256::new();
    hasher.update(common_dir.to_string_lossy().as_bytes());
    format!("{:x}", hasher.finalize())
}

fn relative_to_worktree(path: &Path, work_tree: &Path) -> Result<String, AppError> {
    let canonical = canonical_existing(path)?;
    let relative = canonical
        .strip_prefix(work_tree)
        .map_err(|_| AppError::new(ErrorCode::OutOfScope, "工作区目录不在 Git 仓库中。"))?;
    let mut parts = Vec::new();
    for component in relative.components() {
        match component {
            Component::Normal(value) => parts.push(value.to_string_lossy().into_owned()),
            Component::CurDir => {}
            _ => {
                return Err(AppError::new(
                    ErrorCode::OutOfScope,
                    "工作区目录位于仓库之外。",
                ))
            }
        }
    }
    Ok(parts.join("/"))
}

fn match_scope<'a>(repo_path: &str, scopes: &'a [ScopeRoot]) -> Option<(&'a ScopeRoot, String)> {
    let mut best: Option<&ScopeRoot> = None;
    for scope in scopes {
        let matches = scope.relative.is_empty()
            || repo_path == scope.relative
            || repo_path
                .strip_prefix(&scope.relative)
                .is_some_and(|rest| rest.starts_with('/'));
        if matches && best.is_none_or(|current| scope.relative.len() > current.relative.len()) {
            best = Some(scope);
        }
    }
    let scope = best?;
    let relative = if scope.relative.is_empty() {
        repo_path.to_owned()
    } else {
        repo_path
            .strip_prefix(&scope.relative)?
            .strip_prefix('/')?
            .to_owned()
    };
    (!relative.is_empty()).then_some((scope, relative))
}

fn run_git(
    git: &Path,
    cwd: &Path,
    args: &[OsString],
    timeout: Duration,
    max_output: usize,
) -> Result<GitOutput, AppError> {
    if !git.is_file() {
        return Err(AppError::new(ErrorCode::Unsupported, "未检测到 Git。"));
    }
    let mut command = Command::new(git);
    command.current_dir(cwd);
    command.args(["-c", "core.fsmonitor=false"]);
    command.args(["-c", "log.showSignature=false"]);
    command.arg("--no-optional-locks");
    command.arg("--no-pager");
    command.args(["-c", &format!("core.hooksPath={}", no_hooks_path())]);
    command.args(["-c", "core.sshCommand=ssh"]);
    command.args(["-c", "credential.helper="]);
    command.args(["-c", "protocol.ext.allow=never"]);
    command.args(["-c", "diff.external="]);
    command.args(args);
    command.env("GIT_TERMINAL_PROMPT", "0");
    command.env_remove("GIT_ASKPASS");
    command.env_remove("SSH_ASKPASS");
    command.stdin(Stdio::null());
    command.stdout(Stdio::piped());
    command.stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let mut child = command.spawn().map_err(|_| {
        AppError::new(
            ErrorCode::Unsupported,
            "无法启动 Git，请确认 Git 已安装且路径有效。",
        )
    })?;
    let stdout_pipe = child
        .stdout
        .take()
        .ok_or_else(|| AppError::new(ErrorCode::Internal, "Git 输出管道不可用。"))?;
    let stderr_pipe = child
        .stderr
        .take()
        .ok_or_else(|| AppError::new(ErrorCode::Internal, "Git 输出管道不可用。"))?;
    let stdout_handle = thread::spawn(move || read_pipe(stdout_pipe, max_output));
    let stderr_handle = thread::spawn(move || read_pipe(stderr_pipe, 256 * 1024));
    let started = Instant::now();
    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {
                if started.elapsed() > timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    timed_out = true;
                    break None;
                }
                thread::sleep(Duration::from_millis(10));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    let stdout = stdout_handle.join().unwrap_or_default();
    let stderr = stderr_handle.join().unwrap_or_default();
    if timed_out {
        return Err(AppError::new(
            ErrorCode::Cancelled,
            "读取 Git 状态超时，已停止等待。",
        ));
    }
    let success = status.is_some_and(|value| value.success());
    if stdout.truncated {
        return Err(AppError::new(
            ErrorCode::TooLarge,
            "Git 状态输出超过处理上限。",
        ));
    }
    Ok(GitOutput {
        stdout: stdout.bytes,
        stderr: stderr.bytes,
        success,
    })
}

#[derive(Default)]
struct PipeOutput {
    bytes: Vec<u8>,
    truncated: bool,
}

fn read_pipe<R: std::io::Read>(mut reader: R, limit: usize) -> PipeOutput {
    let mut bytes = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut truncated = false;
    loop {
        match reader.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(read) => {
                if bytes.len() < limit {
                    let take = read.min(limit - bytes.len());
                    bytes.extend_from_slice(&chunk[..take]);
                    if take < read {
                        truncated = true;
                    }
                } else {
                    truncated = true;
                }
            }
        }
    }
    PipeOutput { bytes, truncated }
}

fn git_failure(action: &str, output: &GitOutput) -> AppError {
    let raw = String::from_utf8_lossy(&output.stderr);
    let cleaned: String = raw
        .chars()
        .filter(|character| !character.is_control() || *character == '\n' || *character == '\t')
        .collect();
    let joined = cleaned
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .take(6)
        .collect::<Vec<_>>()
        .join(" / ");
    let message: String = joined.chars().take(500).collect();
    if message.is_empty() {
        AppError::new(ErrorCode::Internal, &format!("{action}。"))
    } else {
        AppError::new(ErrorCode::Internal, &format!("{action}：{message}"))
    }
}

fn no_hooks_path() -> &'static str {
    if cfg!(windows) {
        "NUL"
    } else {
        "/dev/null"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scopes() -> Vec<ScopeRoot> {
        vec![
            ScopeRoot {
                grant_id: "src".into(),
                relative: "src".into(),
            },
            ScopeRoot {
                grant_id: "docs".into(),
                relative: "docs".into(),
            },
        ]
    }

    #[test]
    fn parses_modified_untracked_ignored_and_ignored_directory_entries() {
        let output = concat!(
            " M src/a.txt\0",
            "?? docs/new.txt\0",
            "A  src/add.txt\0",
            "!! src/node_modules/\0",
            "!! docs/ignored.log\0",
            "!! src/skip.txt\0",
            "UU src/conflict.txt\0",
        );
        let entries = parse_status_output(output.as_bytes(), &scopes());
        assert_eq!(entries.len(), 7);
        assert_eq!(entries[0].root_id, "src");
        assert_eq!(entries[0].path, "a.txt");
        assert_eq!(entries[0].worktree, "modified");
        assert_eq!(entries[1].path, "new.txt");
        assert_eq!(entries[1].worktree, "untracked");
        assert_eq!(entries[2].index, "added");
        assert_eq!(entries[3].path, "node_modules");
        assert!(entries[3].ignored && entries[3].directory);
        assert!(entries[4].ignored);
        assert_eq!(entries[5].root_id, "src");
        assert_eq!(entries[5].path, "skip.txt");
        assert!(entries[5].ignored);
        assert!(entries[6].conflicted);
    }

    #[test]
    fn keeps_scope_boundaries_and_rejects_paths_outside_roots() {
        let scopes = scopes();
        assert_eq!(
            match_scope("src/nested/a.txt", &scopes)
                .map(|(scope, path)| { (scope.grant_id.clone(), path) }),
            Some(("src".into(), "nested/a.txt".into()))
        );
        assert!(match_scope("outside/a.txt", &scopes).is_none());
        assert!(match_scope("src2/a.txt", &scopes).is_none());
        assert!(parse_status_output(b" M ../outside.txt\0", &scopes).is_empty());
        assert!(parse_status_output(b"!! ignored-root-file.log\0", &scopes).is_empty());
    }
}
