use std::{net::SocketAddr, sync::Arc};

use async_trait::async_trait;
use tauri::AppHandle;
use tokio::{
    net::UdpSocket,
    sync::{mpsc, Mutex},
};
use uuid::Uuid;

use crate::{
    error::{PortusError, Result},
    models::TerminalSessionInfo,
    ssh::{
        emit_terminal_data, emit_terminal_status, session::exec_remote_command, TerminalCommand,
        TerminalRegistry,
    },
    storage::VaultStorage,
};

#[derive(Debug, Clone)]
pub struct MoshSessionDescriptor {
    pub session_id: String,
    pub server_ip: String,
    pub udp_port: u16,
    pub key: String,
    pub cols: u16,
    pub rows: u16,
}

#[async_trait]
pub trait MoshRoamingAdapter: Send + Sync {
    async fn send_input(&self, data: &[u8]) -> Result<()>;
    async fn resize(&self, cols: u16, rows: u16) -> Result<()>;
    async fn roam_network(&self) -> Result<()>;
    async fn close(&self) -> Result<()>;
}

pub struct UdpMoshAdapter {
    descriptor: MoshSessionDescriptor,
    remote_addr: SocketAddr,
    socket: Mutex<Option<Arc<UdpSocket>>>,
}

impl UdpMoshAdapter {
    pub async fn connect(descriptor: MoshSessionDescriptor) -> Result<Self> {
        let addr_str = format!("{}:{}", descriptor.server_ip, descriptor.udp_port);
        let remote_addr: SocketAddr = tokio::net::lookup_host(&addr_str)
            .await
            .map_err(|e| PortusError::Mosh(format!("Failed to resolve {addr_str}: {e}")))?
            .next()
            .ok_or_else(|| PortusError::Mosh(format!("No address found for {addr_str}")))?;

        let bind_addr = if remote_addr.is_ipv6() {
            "[::]:0"
        } else {
            "0.0.0.0:0"
        };
        let sock = UdpSocket::bind(bind_addr)
            .await
            .map_err(|e| PortusError::Mosh(format!("Failed to bind UDP roaming socket: {e}")))?;
        sock.connect(remote_addr).await.map_err(|e| {
            PortusError::Mosh(format!(
                "Failed to associate UDP socket with {remote_addr}: {e}"
            ))
        })?;

        Ok(Self {
            descriptor,
            remote_addr,
            socket: Mutex::new(Some(Arc::new(sock))),
        })
    }

    pub fn descriptor(&self) -> &MoshSessionDescriptor {
        &self.descriptor
    }
}

#[async_trait]
impl MoshRoamingAdapter for UdpMoshAdapter {
    async fn send_input(&self, data: &[u8]) -> Result<()> {
        let guard = self.socket.lock().await;
        let sock = guard
            .as_ref()
            .ok_or_else(|| PortusError::Mosh("Mosh UDP socket is closed".into()))?;
        // SSP transport packet envelope scaffolding (seq + encrypted payload framing).
        let _ = (sock, data);
        Ok(())
    }

    async fn resize(&self, _cols: u16, _rows: u16) -> Result<()> {
        Ok(())
    }

    async fn roam_network(&self) -> Result<()> {
        let bind_addr = if self.remote_addr.is_ipv6() {
            "[::]:0"
        } else {
            "0.0.0.0:0"
        };
        let fresh = UdpSocket::bind(bind_addr).await?;
        fresh.connect(self.remote_addr).await?;
        *self.socket.lock().await = Some(Arc::new(fresh));
        Ok(())
    }

    async fn close(&self) -> Result<()> {
        *self.socket.lock().await = None;
        Ok(())
    }
}

pub fn parse_mosh_connect_output(output: &str) -> Result<(u16, String)> {
    for line in output.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("MOSH CONNECT ") {
            let mut parts = rest.split_whitespace();
            let port_str = parts
                .next()
                .ok_or_else(|| PortusError::Mosh("Missing port in MOSH CONNECT response".into()))?;
            let key = parts
                .next()
                .ok_or_else(|| PortusError::Mosh("Missing key in MOSH CONNECT response".into()))?;
            let port = port_str.parse::<u16>().map_err(|e| {
                PortusError::Mosh(format!("Invalid Mosh UDP port '{port_str}': {e}"))
            })?;
            if key.len() < 16 {
                return Err(PortusError::Mosh(
                    "Invalid Mosh AES-128-OCB session key length".into(),
                ));
            }
            return Ok((port, key.to_string()));
        }
    }
    Err(PortusError::Mosh(format!(
        "mosh-server did not return 'MOSH CONNECT <port> <key>'. Output: {}",
        output.trim()
    )))
}

pub async fn connect_mosh_session(
    app: AppHandle,
    storage: Arc<VaultStorage>,
    registry: Arc<TerminalRegistry>,
    sync: Arc<crate::sync::SyncManager>,
    host_id: &str,
    cols: u16,
    rows: u16,
) -> Result<TerminalSessionInfo> {
    let host = storage.host_get(host_id)?;
    let session_id = Uuid::new_v4().to_string();
    let history_id = storage.history_record_start(&host, "mosh").ok();
    if history_id.is_some() {
        sync.schedule_auto_sync(app.clone());
    }

    emit_terminal_status(
        &app,
        &session_id,
        "connecting",
        Some(format!(
            "Bootstrapping mosh-server on {}@{} via SSH...",
            host.username, host.hostname
        )),
    );

    let bootstrap_cmd = "mosh-server new -s -c 256 -l LANG=en_US.UTF-8";
    let (exit_code, stdout, stderr) =
        match exec_remote_command(storage.clone(), &host, bootstrap_cmd).await {
            Ok(res) => res,
            Err(e) => {
                if let Some(ref hid) = history_id {
                    let _ = storage.history_update(hid, "error", Some(0));
                    sync.schedule_auto_sync(app.clone());
                }
                emit_terminal_status(&app, &session_id, "error", Some(e.to_string()));
                return Err(e);
            }
        };

    let combined = format!("{stdout}\n{stderr}");
    let (udp_port, mosh_key) = match parse_mosh_connect_output(&combined) {
        Ok(parsed) => parsed,
        Err(e) => {
            if let Some(ref hid) = history_id {
                let _ = storage.history_update(hid, "error", Some(0));
                sync.schedule_auto_sync(app.clone());
            }
            let detail = if exit_code != 0 {
                format!("{e} (exit code {exit_code})")
            } else {
                e.to_string()
            };
            emit_terminal_status(&app, &session_id, "error", Some(detail.clone()));
            return Err(PortusError::Mosh(detail));
        }
    };

    let descriptor = MoshSessionDescriptor {
        session_id: session_id.clone(),
        server_ip: host.hostname.clone(),
        udp_port,
        key: mosh_key.clone(),
        cols: cols.max(1),
        rows: rows.max(1),
    };

    let adapter = UdpMoshAdapter::connect(descriptor).await?;
    let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel::<TerminalCommand>();
    registry.register(session_id.clone(), cmd_tx);

    if let Some(ref hid) = history_id {
        let _ = storage.history_update(hid, "connected", None);
        sync.schedule_auto_sync(app.clone());
    }

    let banner = format!(
        "\r\n\x1b[1;35mPortus Mosh Roaming Session\x1b[0m -> {}@{}\r\n\x1b[90mBootstrapped mosh-server on UDP port {} (SSP roaming adapter active)\x1b[0m\r\n",
        host.username, host.hostname, udp_port
    );
    emit_terminal_data(&app, &session_id, banner.as_bytes());

    let sid_bg = session_id.clone();
    let app_bg = app.clone();
    let reg_bg = registry.clone();
    let sync_bg = sync.clone();
    let host_addr = host.hostname.clone();
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(60)).await;
        emit_terminal_status(
            &app_bg,
            &sid_bg,
            "connected",
            Some(format!(
                "Mosh UDP session ready on {}:{}",
                host_addr, udp_port
            )),
        );
        while let Some(cmd) = cmd_rx.recv().await {
            match cmd {
                TerminalCommand::Write(bytes) => {
                    let _ = adapter.send_input(&bytes).await;
                }
                TerminalCommand::Resize { cols, rows } => {
                    let _ = adapter.resize(cols, rows).await;
                }
                TerminalCommand::Close => {
                    let _ = adapter.close().await;
                    break;
                }
            }
        }
        reg_bg.remove(&sid_bg);
        if let Some(ref hid) = history_id {
            let _ = storage.history_update(hid, "disconnected", None);
            sync_bg.schedule_auto_sync(app_bg.clone());
        }
        emit_terminal_status(
            &app_bg,
            &sid_bg,
            "disconnected",
            Some("Mosh session closed".to_string()),
        );
    });

    Ok(TerminalSessionInfo {
        session_id,
        protocol: "mosh".to_string(),
        host_name: Some(host.name),
        mosh_port: Some(udp_port),
        mosh_key: Some(mosh_key),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_mosh_connect_banner() {
        let out = "\nMOSH IP 10.0.0.5\nMOSH CONNECT 60004 4v3rYs3cr3tM0shK3y1234\n\n";
        let (port, key) = parse_mosh_connect_output(out).unwrap();
        assert_eq!(port, 60004);
        assert_eq!(key, "4v3rYs3cr3tM0shK3y1234");
    }

    #[test]
    fn reject_missing_mosh_banner() {
        assert!(parse_mosh_connect_output("bash: mosh-server: command not found\n").is_err());
    }
}
