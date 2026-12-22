use super::{internal_error, SharedFiles};
use crate::{
    models::{AppError, ErrorCode, FileRef, ResultEnvelope},
    services::terminal::{TerminalEvent, TerminalOpenResult, TerminalService, TerminalSink},
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use tauri::{ipc::Request, AppHandle, Emitter, Manager, WebviewWindow};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OpenRequest {
    session_id: String,
    root: FileRef,
    cols: u16,
    rows: u16,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WriteRequest {
    session_id: String,
    data: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ResizeRequest {
    session_id: String,
    cols: u16,
    rows: u16,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CloseRequest {
    session_id: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalAck {
    completed: bool,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalOutputPayload {
    session_id: String,
    data: String,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalExitPayload {
    session_id: String,
    code: Option<u32>,
}

fn parse<T: DeserializeOwned>(request: &Request<'_>) -> Result<T, AppError> {
    let tauri::ipc::InvokeBody::Json(value) = request.body() else {
        return Err(invalid("终端请求必须为 JSON 对象。"));
    };
    serde_json::from_value(value.clone()).map_err(|_| invalid("终端请求格式无效。"))
}

fn invalid(message: &str) -> AppError {
    AppError::new(ErrorCode::InvalidInput, message)
}

fn service(app: &AppHandle) -> Arc<Mutex<TerminalService>> {
    app.state::<Arc<Mutex<TerminalService>>>().inner().clone()
}

#[tauri::command]
pub async fn terminal_open(
    app: AppHandle,
    webview: WebviewWindow,
    request: Request<'_>,
) -> Result<ResultEnvelope<TerminalOpenResult>, ()> {
    let request = match parse::<OpenRequest>(&request) {
        Ok(request) => request,
        Err(error) => return Ok(Err(error).into()),
    };
    let files = app.state::<SharedFiles>().inner().clone();
    let cwd = if request.root.relative_path.is_empty() {
        let files = match files.lock() {
            Ok(files) => files,
            Err(_) => return Ok(Err(internal_error()).into()),
        };
        match files.grants.resolve_directory(&request.root) {
            Ok(path) => path,
            Err(error) => return Ok(Err(error).into()),
        }
    } else {
        return Ok(Err(invalid("终端只能在工作区根目录打开。")).into());
    };
    let owner = webview.label().to_owned();
    let app_for_sink = app.clone();
    let owner_for_sink = owner.clone();
    let sink: TerminalSink = Arc::new(move |event| match event {
        TerminalEvent::Output { session_id, data } => {
            let _ = app_for_sink.emit_to(
                owner_for_sink.as_str(),
                "terminal_output",
                TerminalOutputPayload {
                    session_id,
                    data: STANDARD.encode(data),
                },
            );
        }
        TerminalEvent::Exit { session_id, code } => {
            let _ = app_for_sink.emit_to(
                owner_for_sink.as_str(),
                "terminal_exit",
                TerminalExitPayload { session_id, code },
            );
        }
    });
    let result = {
        let service = service(&app);
        let service = match service.lock() {
            Ok(service) => service,
            Err(_) => return Ok(Err(internal_error()).into()),
        };
        service.open(
            &owner,
            request.session_id,
            &cwd,
            request.cols,
            request.rows,
            sink,
        )
    };
    Ok(result.into())
}

#[tauri::command]
pub async fn terminal_write(
    app: AppHandle,
    webview: WebviewWindow,
    request: Request<'_>,
) -> Result<ResultEnvelope<TerminalAck>, ()> {
    let request = match parse::<WriteRequest>(&request) {
        Ok(request) => request,
        Err(error) => return Ok(Err(error).into()),
    };
    let service = service(&app);
    let result = match service.lock() {
        Ok(service) => service
            .write(webview.label(), &request.session_id, &request.data)
            .map(|_| TerminalAck { completed: true }),
        Err(_) => Err(internal_error()),
    };
    Ok(result.into())
}

#[tauri::command]
pub async fn terminal_resize(
    app: AppHandle,
    webview: WebviewWindow,
    request: Request<'_>,
) -> Result<ResultEnvelope<TerminalAck>, ()> {
    let request = match parse::<ResizeRequest>(&request) {
        Ok(request) => request,
        Err(error) => return Ok(Err(error).into()),
    };
    let service = service(&app);
    let result = match service.lock() {
        Ok(service) => service
            .resize(
                webview.label(),
                &request.session_id,
                request.cols,
                request.rows,
            )
            .map(|_| TerminalAck { completed: true }),
        Err(_) => Err(internal_error()),
    };
    Ok(result.into())
}

#[tauri::command]
pub async fn terminal_close(
    app: AppHandle,
    webview: WebviewWindow,
    request: Request<'_>,
) -> Result<ResultEnvelope<TerminalAck>, ()> {
    let request = match parse::<CloseRequest>(&request) {
        Ok(request) => request,
        Err(error) => return Ok(Err(error).into()),
    };
    let service = service(&app);
    let result = match service.lock() {
        Ok(service) => service
            .close(webview.label(), &request.session_id)
            .map(|_| TerminalAck { completed: true }),
        Err(_) => Err(internal_error()),
    };
    Ok(result.into())
}

pub fn close_window_sessions(app: &AppHandle, owner: &str) {
    let service = service(app);
    let guard = match service.lock() {
        Ok(guard) => guard,
        Err(_) => return,
    };
    guard.close_owner(owner);
}
