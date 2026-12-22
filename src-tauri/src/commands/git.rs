use super::{internal_error, save::journal_root, SharedFiles};
use crate::{
    models::{AppError, ErrorCode, FileRef, ResultEnvelope},
    services::{
        git::{git_binary_name, read_status, GitRootInput, GitStatusSnapshot},
        settings::SettingsStore,
    },
};
use serde::{de::DeserializeOwned, Deserialize};
use std::{collections::HashSet, path::PathBuf};
use tauri::{ipc::Request, AppHandle, Manager};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StatusRequest {
    roots: Vec<FileRef>,
}

fn parse<T: DeserializeOwned>(request: &Request<'_>) -> Result<T, AppError> {
    let tauri::ipc::InvokeBody::Json(value) = request.body() else {
        return Err(invalid("Git 状态请求必须为 JSON 对象。"));
    };
    serde_json::from_value(value.clone()).map_err(|_| invalid("Git 状态请求格式无效。"))
}

fn invalid(message: &str) -> AppError {
    AppError::new(ErrorCode::InvalidInput, message)
}

fn resolve_roots(
    files: &SharedFiles,
    references: &[FileRef],
) -> Result<Vec<GitRootInput>, AppError> {
    if references.is_empty() || references.len() > 16 {
        return Err(invalid("Git 状态请求的工作区根数量无效。"));
    }
    let service = files.lock().map_err(|_| internal_error())?;
    let mut seen = HashSet::new();
    let mut roots = Vec::new();
    for reference in references {
        if !reference.relative_path.is_empty() {
            return Err(invalid("Git 请求的工作区根引用无效。"));
        }
        if !seen.insert(reference.grant_id.clone()) {
            continue;
        }
        let path = service.grants.resolve_directory(reference)?;
        roots.push(GitRootInput {
            grant_id: reference.grant_id.clone(),
            path,
        });
    }
    Ok(roots)
}

fn configured_git_path(app: &AppHandle) -> Result<Option<PathBuf>, AppError> {
    let settings_root = journal_root(app)?.with_file_name("settings");
    let loaded = SettingsStore::new(settings_root).load()?;
    let Some(value) = loaded.settings.get("gitExecutable") else {
        return Ok(None);
    };
    let Some(text) = value.as_str() else {
        return Ok(None);
    };
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > 1024
        || trimmed
            .chars()
            .any(|character| character.is_control() || character == '\0')
    {
        return Err(invalid("设置中的 Git 路径格式无效。"));
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() || !path.is_file() {
        return Err(AppError::new(
            ErrorCode::Unsupported,
            "设置中的 Git 路径不存在或不是可执行文件。",
        ));
    }
    path.canonicalize()
        .map(Some)
        .map_err(|_| AppError::new(ErrorCode::Unsupported, "无法解析设置中的 Git 路径。"))
}

fn find_git_binary() -> Option<PathBuf> {
    if let Some(path_var) = std::env::var_os("PATH") {
        for directory in std::env::split_paths(&path_var) {
            let candidate = directory.join(git_binary_name());
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    #[cfg(windows)]
    {
        let candidates = [
            std::env::var_os("ProgramFiles")
                .map(|root| PathBuf::from(root).join("Git/cmd/git.exe")),
            std::env::var_os("ProgramFiles")
                .map(|root| PathBuf::from(root).join("Git/bin/git.exe")),
            std::env::var_os("ProgramFiles(x86)")
                .map(|root| PathBuf::from(root).join("Git/cmd/git.exe")),
            std::env::var_os("LOCALAPPDATA")
                .map(|root| PathBuf::from(root).join("Programs/Git/cmd/git.exe")),
        ];
        for candidate in candidates.into_iter().flatten() {
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn resolve_git_binary(app: &AppHandle) -> Result<Option<PathBuf>, AppError> {
    let configured = configured_git_path(app)?;
    let Some(path) = configured.or_else(find_git_binary) else {
        return Ok(None);
    };
    let mut command = std::process::Command::new(&path);
    command
        .arg("--version")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let output = command.output().map_err(|_| {
        AppError::new(
            ErrorCode::Unsupported,
            "无法启动 Git，请检查 Git 安装或设置中的 Git 路径。",
        )
    })?;
    if !output.status.success() {
        return Err(AppError::new(
            ErrorCode::Unsupported,
            "Git 无法正常运行，请检查 Git 安装或设置中的 Git 路径。",
        ));
    }
    Ok(Some(path))
}

fn unavailable(message: &str) -> GitStatusSnapshot {
    GitStatusSnapshot {
        available: false,
        message: Some(message.to_owned()),
        entries: Vec::new(),
    }
}

#[tauri::command]
pub async fn git_status(
    app: AppHandle,
    request: Request<'_>,
) -> Result<ResultEnvelope<GitStatusSnapshot>, ()> {
    let request = match parse::<StatusRequest>(&request) {
        Ok(request) => request,
        Err(error) => return Ok(Err(error).into()),
    };
    let files = app.state::<SharedFiles>().inner().clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let git = match resolve_git_binary(&app) {
            Ok(Some(git)) => git,
            Ok(None) => {
                return Ok(unavailable(
                    "未检测到 Git；可在设置中填写 git.exe 路径，或在终端中使用系统 Git。",
                ))
            }
            Err(error) => return Ok(unavailable(&error.message)),
        };
        let roots = resolve_roots(&files, &request.roots)?;
        read_status(&git, &roots)
    })
    .await
    .unwrap_or_else(|_| Err(internal_error()));
    Ok(result.into())
}
