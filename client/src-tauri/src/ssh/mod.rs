pub mod proxy;
pub mod session;

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use russh::{ChannelMsg, Pty};
use tauri::{AppHandle, Emitter};
use tokio::sync::mpsc;
use uuid::Uuid;

use crate::{
    error::{PortusError, Result},
    models::{
        Host, KeyDeployResult, SnippetExecHostResult, TerminalDataEvent, TerminalSessionInfo,
        TerminalStatusEvent,
    },
    ssh::session::{connect_ssh_chain, exec_remote_command},
    storage::VaultStorage,
};

#[derive(Debug)]
pub enum TerminalCommand {
    Write(Vec<u8>),
    Resize { cols: u16, rows: u16 },
    Close,
}

#[derive(Default)]
pub struct TerminalRegistry {
    sessions: Mutex<HashMap<String, mpsc::UnboundedSender<TerminalCommand>>>,
}

impl TerminalRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register(&self, session_id: String, tx: mpsc::UnboundedSender<TerminalCommand>) {
        self.sessions
            .lock()
            .expect("terminal registry mutex poisoned")
            .insert(session_id, tx);
    }

    pub fn remove(&self, session_id: &str) {
        self.sessions
            .lock()
            .expect("terminal registry mutex poisoned")
            .remove(session_id);
    }

    pub fn write(&self, session_id: &str, data: &str) -> Result<()> {
        let tx = self
            .sessions
            .lock()
            .expect("terminal registry mutex poisoned")
            .get(session_id)
            .cloned()
            .ok_or_else(|| {
                PortusError::NotFound(format!("Terminal session '{session_id}' not found"))
            })?;
        tx.send(TerminalCommand::Write(data.as_bytes().to_vec()))
            .map_err(|_| PortusError::Ssh("Terminal session channel closed".into()))
    }

    pub fn broadcast_write(&self, session_ids: &[String], data: &str) -> Result<()> {
        let bytes = data.as_bytes().to_vec();
        let senders: Vec<mpsc::UnboundedSender<TerminalCommand>> = {
            let guard = self
                .sessions
                .lock()
                .expect("terminal registry mutex poisoned");
            session_ids
                .iter()
                .filter_map(|id| guard.get(id).cloned())
                .collect()
        };
        for tx in senders {
            let _ = tx.send(TerminalCommand::Write(bytes.clone()));
        }
        Ok(())
    }

    pub fn resize(&self, session_id: &str, cols: u16, rows: u16) -> Result<()> {
        let tx = self
            .sessions
            .lock()
            .expect("terminal registry mutex poisoned")
            .get(session_id)
            .cloned()
            .ok_or_else(|| {
                PortusError::NotFound(format!("Terminal session '{session_id}' not found"))
            })?;
        tx.send(TerminalCommand::Resize { cols, rows })
            .map_err(|_| PortusError::Ssh("Terminal session channel closed".into()))
    }

    pub fn close(&self, session_id: &str) -> Result<()> {
        let tx = self
            .sessions
            .lock()
            .expect("terminal registry mutex poisoned")
            .remove(session_id);
        if let Some(sender) = tx {
            let _ = sender.send(TerminalCommand::Close);
        }
        Ok(())
    }
}

pub fn emit_terminal_data(app: &AppHandle, session_id: &str, bytes: &[u8]) {
    let _ = app.emit(
        "terminal:data",
        TerminalDataEvent {
            session_id: session_id.to_string(),
            data_base64: B64.encode(bytes),
        },
    );
}

pub fn emit_terminal_status(
    app: &AppHandle,
    session_id: &str,
    status: &str,
    message: Option<String>,
) {
    let _ = app.emit(
        "terminal:status",
        TerminalStatusEvent {
            session_id: session_id.to_string(),
            status: status.to_string(),
            message,
        },
    );
}

pub async fn open_ssh_terminal_session(
    app: AppHandle,
    storage: Arc<VaultStorage>,
    registry: Arc<TerminalRegistry>,
    sync: Arc<crate::sync::SyncManager>,
    host: Host,
    cols: u16,
    rows: u16,
) -> Result<TerminalSessionInfo> {
    let session_id = Uuid::new_v4().to_string();
    let history_id = storage.history_record_start(&host, "ssh").ok();
    if history_id.is_some() {
        sync.schedule_auto_sync(app.clone());
    }
    let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel::<TerminalCommand>();
    registry.register(session_id.clone(), cmd_tx);

    emit_terminal_status(
        &app,
        &session_id,
        "connecting",
        Some(format!(
            "Connecting to {}@{}:{}...",
            host.username, host.hostname, host.port
        )),
    );

    // Establish initial connection synchronously before returning session info so immediate auth errors surface.
    let initial_chain = match connect_ssh_chain(storage.clone(), &host, None).await {
        Ok(c) => c,
        Err(e) => {
            registry.remove(&session_id);
            if let Some(ref hid) = history_id {
                let _ = storage.history_update(hid, "error", Some(0));
                sync.schedule_auto_sync(app.clone());
            }
            emit_terminal_status(&app, &session_id, "error", Some(e.to_string()));
            return Err(e);
        }
    };

    let host_name = host.name.clone();
    let session_id_bg = session_id.clone();

    tokio::spawn(async move {
        let started = Instant::now();
        let mut current_cols = cols.max(1);
        let mut current_rows = rows.max(1);
        let mut chain_opt = Some(initial_chain);
        let mut reconnect_attempts = 0u32;
        let mut final_status = "disconnected";

        loop {
            let chain = match chain_opt.take() {
                Some(c) => c,
                None => {
                    emit_terminal_status(
                        &app,
                        &session_id_bg,
                        "reconnecting",
                        Some(format!(
                            "Reconnecting to {} (attempt {})...",
                            host.hostname,
                            reconnect_attempts + 1
                        )),
                    );
                    match connect_ssh_chain(storage.clone(), &host, None).await {
                        Ok(c) => c,
                        Err(e) => {
                            reconnect_attempts += 1;
                            if !host.auto_reconnect || reconnect_attempts >= 3 {
                                final_status = "error";
                                emit_terminal_status(
                                    &app,
                                    &session_id_bg,
                                    "error",
                                    Some(format!("Reconnect failed: {e}")),
                                );
                                break;
                            }
                            tokio::time::sleep(Duration::from_secs(1 << reconnect_attempts)).await;
                            continue;
                        }
                    }
                }
            };

            let mut channel = match chain.target().channel_open_session().await {
                Ok(ch) => ch,
                Err(e) => {
                    chain.disconnect_all().await;
                    if host.auto_reconnect && reconnect_attempts < 3 {
                        reconnect_attempts += 1;
                        tokio::time::sleep(Duration::from_secs(1)).await;
                        continue;
                    }
                    final_status = "error";
                    emit_terminal_status(
                        &app,
                        &session_id_bg,
                        "error",
                        Some(format!("Failed to open SSH session channel: {e}")),
                    );
                    break;
                }
            };

            let terminal_modes = [
                (Pty::TTY_OP_ISPEED, 14400),
                (Pty::TTY_OP_OSPEED, 14400),
                (Pty::ICRNL, 1),
                (Pty::ONLCR, 1),
            ];
            if let Err(e) = channel
                .request_pty(
                    true,
                    "xterm-256color",
                    u32::from(current_cols),
                    u32::from(current_rows),
                    0,
                    0,
                    &terminal_modes,
                )
                .await
            {
                chain.disconnect_all().await;
                final_status = "error";
                emit_terminal_status(
                    &app,
                    &session_id_bg,
                    "error",
                    Some(format!("PTY request failed: {e}")),
                );
                break;
            }

            if host.agent_forwarding {
                let _ = channel.agent_forward(false).await;
            }

            if let Err(e) = channel.request_shell(true).await {
                chain.disconnect_all().await;
                final_status = "error";
                emit_terminal_status(
                    &app,
                    &session_id_bg,
                    "error",
                    Some(format!("Shell request failed: {e}")),
                );
                break;
            }

            reconnect_attempts = 0;
            if let Some(ref hid) = history_id {
                let _ = storage.history_update(hid, "connected", None);
                sync.schedule_auto_sync(app.clone());
            }
            tokio::time::sleep(Duration::from_millis(60)).await;
            emit_terminal_status(
                &app,
                &session_id_bg,
                "connected",
                Some(format!(
                    "Connected to {}@{}:{}",
                    host.username, host.hostname, host.port
                )),
            );

            let mut user_closed = false;
            let mut saw_exit_status = false;
            let mut saw_remote_eof = false;
            let mut saw_remote_close = false;
            let mut eof_deadline: Option<tokio::time::Instant> = None;

            loop {
                tokio::select! {
                    msg = channel.wait() => {
                        match msg {
                            Some(ChannelMsg::Data { data }) => {
                                emit_terminal_data(&app, &session_id_bg, &data);
                            }
                            Some(ChannelMsg::ExtendedData { data, .. }) => {
                                emit_terminal_data(&app, &session_id_bg, &data);
                            }
                            Some(ChannelMsg::ExitStatus { .. }) | Some(ChannelMsg::ExitSignal { .. }) => {
                                saw_exit_status = true;
                            }
                            Some(ChannelMsg::Eof) => {
                                saw_remote_eof = true;
                                if eof_deadline.is_none() {
                                    eof_deadline = Some(tokio::time::Instant::now() + Duration::from_millis(600));
                                }
                            }
                            Some(ChannelMsg::Close) => {
                                saw_remote_close = true;
                                break;
                            }
                            None => {
                                break;
                            }
                            _ => {}
                        }
                    }
                    _ = async {
                        if let Some(deadline) = eof_deadline {
                            tokio::time::sleep_until(deadline).await;
                        } else {
                            std::future::pending::<()>().await;
                        }
                    } => {
                        break;
                    }
                    cmd = cmd_rx.recv() => {
                        match cmd {
                            Some(TerminalCommand::Write(bytes)) => {
                                if channel.data(bytes.as_slice()).await.is_err() {
                                    break;
                                }
                            }
                            Some(TerminalCommand::Resize { cols, rows }) => {
                                current_cols = cols.max(1);
                                current_rows = rows.max(1);
                                let _ = channel
                                    .window_change(
                                        u32::from(current_cols),
                                        u32::from(current_rows),
                                        0,
                                        0,
                                    )
                                    .await;
                            }
                            Some(TerminalCommand::Close) | None => {
                                user_closed = true;
                                let _ = channel.close().await;
                                break;
                            }
                        }
                    }
                }
            }

            chain.disconnect_all().await;

            match classify_channel_exit(
                user_closed,
                saw_exit_status,
                saw_remote_eof,
                saw_remote_close,
            ) {
                ChannelLoopOutcome::UserClosed | ChannelLoopOutcome::CleanRemoteExit => {
                    emit_terminal_status(
                        &app,
                        &session_id_bg,
                        "disconnected",
                        Some("SSH session closed".to_string()),
                    );
                    break;
                }
                ChannelLoopOutcome::TransportDropped => {
                    if !host.auto_reconnect {
                        final_status = "error";
                        emit_terminal_status(
                            &app,
                            &session_id_bg,
                            "error",
                            Some("SSH connection lost".to_string()),
                        );
                        break;
                    }

                    reconnect_attempts += 1;
                    if reconnect_attempts > 3 {
                        final_status = "error";
                        emit_terminal_status(
                            &app,
                            &session_id_bg,
                            "error",
                            Some("Connection lost after reconnect attempts".to_string()),
                        );
                        break;
                    }
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
            }
        }

        registry.remove(&session_id_bg);
        if let Some(ref hid) = history_id {
            let elapsed = started.elapsed().as_secs() as i64;
            let _ = storage.history_update(hid, final_status, Some(elapsed));
            sync.schedule_auto_sync(app.clone());
        }
    });

    Ok(TerminalSessionInfo {
        session_id,
        protocol: "ssh".to_string(),
        host_name: Some(host_name),
        mosh_port: None,
        mosh_key: None,
    })
}

pub async fn deploy_public_key_to_host(
    storage: Arc<VaultStorage>,
    host_id: &str,
    key_id: &str,
) -> Result<KeyDeployResult> {
    let host = storage.host_get(host_id)?;
    let key = storage.key_get(key_id)?;
    let pub_key = key.public_key.trim();
    if pub_key.is_empty() {
        return Err(PortusError::InvalidInput(
            "Selected SSH key has an empty public key".into(),
        ));
    }
    let escaped = pub_key.replace('\'', "'\"'\"'");
    let cmd = format!(
        "mkdir -p ~/.ssh && chmod 700 ~/.ssh && touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys && (grep -qxF '{escaped}' ~/.ssh/authorized_keys || printf '%s\\n' '{escaped}' >> ~/.ssh/authorized_keys)"
    );
    let (code, _stdout, stderr) = exec_remote_command(storage, &host, &cmd).await?;
    if code == 0 {
        Ok(KeyDeployResult {
            success: true,
            message: format!(
                "Deployed key '{}' to {}@{} (~/.ssh/authorized_keys).",
                key.name, host.username, host.hostname
            ),
        })
    } else {
        Ok(KeyDeployResult {
            success: false,
            message: format!("Remote command exited with code {code}: {}", stderr.trim()),
        })
    }
}

pub async fn exec_snippet_on_hosts(
    storage: Arc<VaultStorage>,
    snippet_id: &str,
    host_ids: Vec<String>,
    variables: HashMap<String, String>,
) -> Result<Vec<SnippetExecHostResult>> {
    let snippet = storage.snippet_get(snippet_id)?;
    let rendered = render_snippet_template(&snippet.command, &variables);

    let mut handles = Vec::with_capacity(host_ids.len());
    for host_id in host_ids {
        let storage_cl = storage.clone();
        let cmd_cl = rendered.clone();
        handles.push(tokio::spawn(async move {
            let host = match storage_cl.host_get(&host_id) {
                Ok(h) => h,
                Err(e) => {
                    return SnippetExecHostResult {
                        host_id,
                        host_name: "Unknown".to_string(),
                        exit_code: None,
                        stdout: String::new(),
                        stderr: String::new(),
                        error: Some(e.to_string()),
                    };
                }
            };
            let host_name = host.name.clone();
            match tokio::time::timeout(
                Duration::from_secs(60),
                exec_remote_command(storage_cl, &host, &cmd_cl),
            )
            .await
            {
                Ok(Ok((code, stdout, stderr))) => SnippetExecHostResult {
                    host_id,
                    host_name,
                    exit_code: Some(code),
                    stdout,
                    stderr,
                    error: None,
                },
                Ok(Err(e)) => SnippetExecHostResult {
                    host_id,
                    host_name,
                    exit_code: None,
                    stdout: String::new(),
                    stderr: String::new(),
                    error: Some(e.to_string()),
                },
                Err(_) => SnippetExecHostResult {
                    host_id,
                    host_name,
                    exit_code: None,
                    stdout: String::new(),
                    stderr: String::new(),
                    error: Some("Command timed out after 60s".to_string()),
                },
            }
        }));
    }

    let mut results = Vec::with_capacity(handles.len());
    for h in handles {
        match h.await {
            Ok(res) => results.push(res),
            Err(e) => results.push(SnippetExecHostResult {
                host_id: String::new(),
                host_name: "TaskError".to_string(),
                exit_code: None,
                stdout: String::new(),
                stderr: String::new(),
                error: Some(e.to_string()),
            }),
        }
    }
    Ok(results)
}

fn render_snippet_template(template: &str, variables: &HashMap<String, String>) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after_open = &rest[start + 2..];
        if let Some(end) = after_open.find("}}") {
            let key = after_open[..end].trim();
            if let Some(val) = variables.get(key) {
                out.push_str(val);
            } else {
                out.push_str(&rest[start..start + 2 + end + 2]);
            }
            rest = &after_open[end + 2..];
        } else {
            out.push_str(&rest[start..]);
            rest = "";
            break;
        }
    }
    out.push_str(rest);
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ChannelLoopOutcome {
    UserClosed,
    CleanRemoteExit,
    TransportDropped,
}

fn classify_channel_exit(
    user_closed: bool,
    saw_exit_status: bool,
    saw_remote_eof: bool,
    _saw_remote_close: bool,
) -> ChannelLoopOutcome {
    if user_closed {
        return ChannelLoopOutcome::UserClosed;
    }
    if saw_exit_status || saw_remote_eof {
        return ChannelLoopOutcome::CleanRemoteExit;
    }
    ChannelLoopOutcome::TransportDropped
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snippet_template_supports_spaces_and_plain_vars() {
        let mut vars = HashMap::new();
        vars.insert("service".into(), "portus-api".into());
        vars.insert("lines".into(), "100".into());
        let cmd = "docker logs {{ service }} --tail {{lines}} {{unknown}}";
        assert_eq!(
            render_snippet_template(cmd, &vars),
            "docker logs portus-api --tail 100 {{unknown}}"
        );
    }

    #[test]
    fn classify_channel_exit_handles_eof_before_exit_status_and_drops() {
        assert_eq!(
            classify_channel_exit(true, false, false, false),
            ChannelLoopOutcome::UserClosed
        );
        // Eof -> ExitStatus -> Close
        assert_eq!(
            classify_channel_exit(false, true, true, true),
            ChannelLoopOutcome::CleanRemoteExit
        );
        // Eof -> Close (OpenSSH servers that omit exit-status)
        assert_eq!(
            classify_channel_exit(false, false, true, true),
            ChannelLoopOutcome::CleanRemoteExit
        );
        // Unexpected transport drop without EOF or exit status
        assert_eq!(
            classify_channel_exit(false, false, false, false),
            ChannelLoopOutcome::TransportDropped
        );
        assert_eq!(
            classify_channel_exit(false, false, false, true),
            ChannelLoopOutcome::TransportDropped
        );
    }
}
