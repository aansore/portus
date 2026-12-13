use std::{
    collections::HashMap,
    net::{Ipv4Addr, Ipv6Addr},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

use chrono::Utc;
use tauri::{AppHandle, Emitter};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::watch,
};

use crate::{
    error::{PortusError, Result},
    models::{PortForwardRule, TunnelStats},
    ssh::session::{
        bridge_streams_with_counters, connect_ssh_chain, RemoteForwardMap, RemoteForwardTarget,
        SshHandleChain,
    },
    storage::VaultStorage,
};

struct ActiveTunnel {
    rule_id: String,
    active: Arc<AtomicBool>,
    active_connections: Arc<AtomicU64>,
    bytes_tx: Arc<AtomicU64>,
    bytes_rx: Arc<AtomicU64>,
    started_at: Option<String>,
    error: Arc<Mutex<Option<String>>>,
    shutdown_tx: watch::Sender<bool>,
}

impl ActiveTunnel {
    fn snapshot(&self) -> TunnelStats {
        TunnelStats {
            rule_id: self.rule_id.clone(),
            active: self.active.load(Ordering::Relaxed),
            active_connections: self.active_connections.load(Ordering::Relaxed),
            bytes_tx: self.bytes_tx.load(Ordering::Relaxed),
            bytes_rx: self.bytes_rx.load(Ordering::Relaxed),
            started_at: self.started_at.clone(),
            error: self
                .error
                .lock()
                .expect("tunnel error mutex poisoned")
                .clone(),
        }
    }
}

#[derive(Default)]
pub struct TunnelManager {
    tunnels: Arc<Mutex<HashMap<String, ActiveTunnel>>>,
}

impl TunnelManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn status_list(&self, storage: &VaultStorage) -> Result<Vec<TunnelStats>> {
        let rules = storage.tunnel_rule_list()?;
        let guard = self.tunnels.lock().expect("tunnels mutex poisoned");
        let mut out = Vec::with_capacity(rules.len());
        for rule in rules {
            if let Some(active) = guard.get(&rule.id) {
                out.push(active.snapshot());
            } else {
                out.push(TunnelStats {
                    rule_id: rule.id,
                    active: false,
                    active_connections: 0,
                    bytes_tx: 0,
                    bytes_rx: 0,
                    started_at: None,
                    error: None,
                });
            }
        }
        Ok(out)
    }

    pub async fn start(
        &self,
        app: AppHandle,
        storage: Arc<VaultStorage>,
        rule_id: &str,
    ) -> Result<TunnelStats> {
        let rule = storage.tunnel_rule_get(rule_id)?;
        let host = storage.host_get(&rule.host_id)?;

        // Stop existing active instance if already running.
        let _ = self.stop(app.clone(), rule_id).await;

        let active = Arc::new(AtomicBool::new(true));
        let active_connections = Arc::new(AtomicU64::new(0));
        let bytes_tx = Arc::new(AtomicU64::new(0));
        let bytes_rx = Arc::new(AtomicU64::new(0));
        let error = Arc::new(Mutex::new(None));
        let started_at = Utc::now().to_rfc3339();
        let (shutdown_tx, shutdown_rx) = watch::channel(false);

        let entry = ActiveTunnel {
            rule_id: rule.id.clone(),
            active: active.clone(),
            active_connections: active_connections.clone(),
            bytes_tx: bytes_tx.clone(),
            bytes_rx: bytes_rx.clone(),
            started_at: Some(started_at.clone()),
            error: error.clone(),
            shutdown_tx,
        };
        let initial_stats = entry.snapshot();

        match rule.forward_type.as_str() {
            "local" => {
                let target_host = rule
                    .target_host
                    .clone()
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        PortusError::Tunnel("Local forward requires targetHost".into())
                    })?;
                let target_port = rule.target_port.ok_or_else(|| {
                    PortusError::Tunnel("Local forward requires targetPort".into())
                })?;
                let listener = TcpListener::bind((rule.bind_address.as_str(), rule.bind_port))
                    .await
                    .map_err(|e| {
                        PortusError::Tunnel(format!(
                            "Failed to bind {}:{}: {e}",
                            rule.bind_address, rule.bind_port
                        ))
                    })?;
                let chain = Arc::new(connect_ssh_chain(storage, &host, None).await?);

                self.tunnels
                    .lock()
                    .expect("tunnels mutex poisoned")
                    .insert(rule.id.clone(), entry);
                emit_tunnel_stats(&app, &initial_stats);

                spawn_local_forward_loop(
                    app,
                    rule,
                    target_host,
                    target_port,
                    listener,
                    chain,
                    active,
                    active_connections,
                    bytes_tx,
                    bytes_rx,
                    started_at,
                    error,
                    shutdown_rx,
                );
            }
            "remote" => {
                let target_host = rule
                    .target_host
                    .clone()
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        PortusError::Tunnel("Remote forward requires targetHost".into())
                    })?;
                let target_port = rule.target_port.ok_or_else(|| {
                    PortusError::Tunnel("Remote forward requires targetPort".into())
                })?;

                let remote_map: RemoteForwardMap =
                    Arc::new(Mutex::new(vec![RemoteForwardTarget {
                        bind_address: rule.bind_address.clone(),
                        bind_port: rule.bind_port,
                        target_host,
                        target_port,
                        active_connections: active_connections.clone(),
                        bytes_tx: bytes_tx.clone(),
                        bytes_rx: bytes_rx.clone(),
                    }]));

                let mut chain = connect_ssh_chain(storage, &host, Some(remote_map)).await?;
                chain
                    .target_mut()
                    .tcpip_forward(rule.bind_address.clone(), u32::from(rule.bind_port))
                    .await
                    .map_err(|e| {
                        PortusError::Tunnel(format!(
                            "Remote tcpip_forward on {}:{} failed: {e}",
                            rule.bind_address, rule.bind_port
                        ))
                    })?;

                self.tunnels
                    .lock()
                    .expect("tunnels mutex poisoned")
                    .insert(rule.id.clone(), entry);
                emit_tunnel_stats(&app, &initial_stats);

                spawn_remote_forward_loop(
                    app,
                    rule,
                    chain,
                    active,
                    active_connections,
                    bytes_tx,
                    bytes_rx,
                    started_at,
                    error,
                    shutdown_rx,
                );
            }
            "dynamic" => {
                let listener = TcpListener::bind((rule.bind_address.as_str(), rule.bind_port))
                    .await
                    .map_err(|e| {
                        PortusError::Tunnel(format!(
                            "Failed to bind SOCKS5 {}:{}: {e}",
                            rule.bind_address, rule.bind_port
                        ))
                    })?;
                let chain = Arc::new(connect_ssh_chain(storage, &host, None).await?);

                self.tunnels
                    .lock()
                    .expect("tunnels mutex poisoned")
                    .insert(rule.id.clone(), entry);
                emit_tunnel_stats(&app, &initial_stats);

                spawn_dynamic_socks5_loop(
                    app,
                    rule,
                    listener,
                    chain,
                    active,
                    active_connections,
                    bytes_tx,
                    bytes_rx,
                    started_at,
                    error,
                    shutdown_rx,
                );
            }
            other => {
                return Err(PortusError::Tunnel(format!(
                    "Unsupported forwardType '{other}'"
                )));
            }
        }

        Ok(initial_stats)
    }

    pub async fn stop(&self, app: AppHandle, rule_id: &str) -> Result<TunnelStats> {
        let stats = {
            let mut guard = self.tunnels.lock().expect("tunnels mutex poisoned");
            if let Some(entry) = guard.remove(rule_id) {
                entry.active.store(false, Ordering::Relaxed);
                entry.active_connections.store(0, Ordering::Relaxed);
                let _ = entry.shutdown_tx.send(true);
                entry.snapshot()
            } else {
                TunnelStats {
                    rule_id: rule_id.to_string(),
                    active: false,
                    active_connections: 0,
                    bytes_tx: 0,
                    bytes_rx: 0,
                    started_at: None,
                    error: None,
                }
            }
        };
        emit_tunnel_stats(&app, &stats);
        Ok(stats)
    }
}

fn emit_tunnel_stats(app: &AppHandle, stats: &TunnelStats) {
    let _ = app.emit("tunnel:stats", stats.clone());
}

#[allow(clippy::too_many_arguments)]
fn spawn_local_forward_loop(
    app: AppHandle,
    rule: PortForwardRule,
    target_host: String,
    target_port: u16,
    listener: TcpListener,
    chain: Arc<SshHandleChain>,
    active: Arc<AtomicBool>,
    active_connections: Arc<AtomicU64>,
    bytes_tx: Arc<AtomicU64>,
    bytes_rx: Arc<AtomicU64>,
    started_at: String,
    error: Arc<Mutex<Option<String>>>,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(1));
        let mut last_snapshot = (0u64, 0u64, 0u64);

        loop {
            tokio::select! {
                _ = shutdown_rx.changed() => {
                    break;
                }
                _ = ticker.tick() => {
                    let cur = (
                        active_connections.load(Ordering::Relaxed),
                        bytes_tx.load(Ordering::Relaxed),
                        bytes_rx.load(Ordering::Relaxed),
                    );
                    if cur != last_snapshot {
                        last_snapshot = cur;
                        emit_tunnel_stats(&app, &TunnelStats {
                            rule_id: rule.id.clone(),
                            active: active.load(Ordering::Relaxed),
                            active_connections: cur.0,
                            bytes_tx: cur.1,
                            bytes_rx: cur.2,
                            started_at: Some(started_at.clone()),
                            error: error.lock().expect("mutex").clone(),
                        });
                    }
                }
                accept_res = listener.accept() => {
                    match accept_res {
                        Ok((socket, peer_addr)) => {
                            let chain_cl = chain.clone();
                            let th = target_host.clone();
                            let ac = active_connections.clone();
                            let tx = bytes_tx.clone();
                            let rx = bytes_rx.clone();
                            tokio::spawn(async move {
                                ac.fetch_add(1, Ordering::Relaxed);
                                if let Ok(chan) = chain_cl
                                    .target()
                                    .channel_open_direct_tcpip(
                                        th,
                                        u32::from(target_port),
                                        peer_addr.ip().to_string(),
                                        u32::from(peer_addr.port()),
                                    )
                                    .await
                                {
                                    bridge_streams_with_counters(socket, chan.into_stream(), tx, rx).await;
                                }
                                ac.fetch_sub(1, Ordering::Relaxed);
                            });
                        }
                        Err(e) => {
                            *error.lock().expect("mutex") = Some(e.to_string());
                            break;
                        }
                    }
                }
            }
        }

        active.store(false, Ordering::Relaxed);
        if let Ok(owned) = Arc::try_unwrap(chain) {
            owned.disconnect_all().await;
        }
        emit_tunnel_stats(
            &app,
            &TunnelStats {
                rule_id: rule.id,
                active: false,
                active_connections: 0,
                bytes_tx: bytes_tx.load(Ordering::Relaxed),
                bytes_rx: bytes_rx.load(Ordering::Relaxed),
                started_at: None,
                error: error.lock().expect("mutex").clone(),
            },
        );
    });
}

#[allow(clippy::too_many_arguments)]
fn spawn_remote_forward_loop(
    app: AppHandle,
    rule: PortForwardRule,
    mut chain: SshHandleChain,
    active: Arc<AtomicBool>,
    active_connections: Arc<AtomicU64>,
    bytes_tx: Arc<AtomicU64>,
    bytes_rx: Arc<AtomicU64>,
    started_at: String,
    error: Arc<Mutex<Option<String>>>,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(1));
        let mut last_snapshot = (0u64, 0u64, 0u64);

        loop {
            tokio::select! {
                _ = shutdown_rx.changed() => {
                    break;
                }
                _ = ticker.tick() => {
                    let cur = (
                        active_connections.load(Ordering::Relaxed),
                        bytes_tx.load(Ordering::Relaxed),
                        bytes_rx.load(Ordering::Relaxed),
                    );
                    if cur != last_snapshot {
                        last_snapshot = cur;
                        emit_tunnel_stats(&app, &TunnelStats {
                            rule_id: rule.id.clone(),
                            active: active.load(Ordering::Relaxed),
                            active_connections: cur.0,
                            bytes_tx: cur.1,
                            bytes_rx: cur.2,
                            started_at: Some(started_at.clone()),
                            error: error.lock().expect("mutex").clone(),
                        });
                    }
                }
            }
        }

        let _ = chain
            .target_mut()
            .cancel_tcpip_forward(rule.bind_address, u32::from(rule.bind_port))
            .await;
        chain.disconnect_all().await;
        active.store(false, Ordering::Relaxed);
        emit_tunnel_stats(
            &app,
            &TunnelStats {
                rule_id: rule.id,
                active: false,
                active_connections: 0,
                bytes_tx: bytes_tx.load(Ordering::Relaxed),
                bytes_rx: bytes_rx.load(Ordering::Relaxed),
                started_at: None,
                error: error.lock().expect("mutex").clone(),
            },
        );
    });
}

#[allow(clippy::too_many_arguments)]
fn spawn_dynamic_socks5_loop(
    app: AppHandle,
    rule: PortForwardRule,
    listener: TcpListener,
    chain: Arc<SshHandleChain>,
    active: Arc<AtomicBool>,
    active_connections: Arc<AtomicU64>,
    bytes_tx: Arc<AtomicU64>,
    bytes_rx: Arc<AtomicU64>,
    started_at: String,
    error: Arc<Mutex<Option<String>>>,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(1));
        let mut last_snapshot = (0u64, 0u64, 0u64);

        loop {
            tokio::select! {
                _ = shutdown_rx.changed() => {
                    break;
                }
                _ = ticker.tick() => {
                    let cur = (
                        active_connections.load(Ordering::Relaxed),
                        bytes_tx.load(Ordering::Relaxed),
                        bytes_rx.load(Ordering::Relaxed),
                    );
                    if cur != last_snapshot {
                        last_snapshot = cur;
                        emit_tunnel_stats(&app, &TunnelStats {
                            rule_id: rule.id.clone(),
                            active: active.load(Ordering::Relaxed),
                            active_connections: cur.0,
                            bytes_tx: cur.1,
                            bytes_rx: cur.2,
                            started_at: Some(started_at.clone()),
                            error: error.lock().expect("mutex").clone(),
                        });
                    }
                }
                accept_res = listener.accept() => {
                    match accept_res {
                        Ok((socket, peer_addr)) => {
                            let chain_cl = chain.clone();
                            let ac = active_connections.clone();
                            let tx = bytes_tx.clone();
                            let rx = bytes_rx.clone();
                            tokio::spawn(async move {
                                ac.fetch_add(1, Ordering::Relaxed);
                                let _ = handle_socks5_client(
                                    socket,
                                    peer_addr.ip().to_string(),
                                    peer_addr.port(),
                                    chain_cl,
                                    tx,
                                    rx,
                                ).await;
                                ac.fetch_sub(1, Ordering::Relaxed);
                            });
                        }
                        Err(e) => {
                            *error.lock().expect("mutex") = Some(e.to_string());
                            break;
                        }
                    }
                }
            }
        }

        active.store(false, Ordering::Relaxed);
        if let Ok(owned) = Arc::try_unwrap(chain) {
            owned.disconnect_all().await;
        }
        emit_tunnel_stats(
            &app,
            &TunnelStats {
                rule_id: rule.id,
                active: false,
                active_connections: 0,
                bytes_tx: bytes_tx.load(Ordering::Relaxed),
                bytes_rx: bytes_rx.load(Ordering::Relaxed),
                started_at: None,
                error: error.lock().expect("mutex").clone(),
            },
        );
    });
}

async fn handle_socks5_client(
    mut socket: TcpStream,
    peer_ip: String,
    peer_port: u16,
    chain: Arc<SshHandleChain>,
    tx: Arc<AtomicU64>,
    rx: Arc<AtomicU64>,
) -> Result<()> {
    // 1. SOCKS5 Method negotiation (RFC 1928)
    let mut hdr = [0u8; 2];
    socket.read_exact(&mut hdr).await?;
    if hdr[0] != 0x05 {
        return Err(PortusError::Tunnel("Invalid SOCKS5 version".into()));
    }
    let nmethods = hdr[1] as usize;
    let mut methods = vec![0u8; nmethods];
    socket.read_exact(&mut methods).await?;
    if !methods.contains(&0x00) {
        let _ = socket.write_all(&[0x05, 0xFF]).await;
        return Err(PortusError::Tunnel(
            "SOCKS5 client does not support NO AUTH".into(),
        ));
    }
    socket.write_all(&[0x05, 0x00]).await?;

    // 2. Request header: VER, CMD, RSV, ATYP
    let mut req = [0u8; 4];
    socket.read_exact(&mut req).await?;
    if req[0] != 0x05 || req[1] != 0x01 {
        let _ = socket
            .write_all(&[0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
            .await;
        return Err(PortusError::Tunnel(
            "Only SOCKS5 CONNECT command is supported".into(),
        ));
    }

    let dest_host = match req[3] {
        0x01 => {
            let mut ip4 = [0u8; 4];
            socket.read_exact(&mut ip4).await?;
            Ipv4Addr::from(ip4).to_string()
        }
        0x03 => {
            let mut len_b = [0u8; 1];
            socket.read_exact(&mut len_b).await?;
            let mut domain = vec![0u8; len_b[0] as usize];
            socket.read_exact(&mut domain).await?;
            String::from_utf8_lossy(&domain).to_string()
        }
        0x04 => {
            let mut ip6 = [0u8; 16];
            socket.read_exact(&mut ip6).await?;
            Ipv6Addr::from(ip6).to_string()
        }
        _ => {
            let _ = socket
                .write_all(&[0x05, 0x08, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
                .await;
            return Err(PortusError::Tunnel("Unsupported SOCKS5 ATYP".into()));
        }
    };

    let mut port_buf = [0u8; 2];
    socket.read_exact(&mut port_buf).await?;
    let dest_port = u16::from_be_bytes(port_buf);

    match chain
        .target()
        .channel_open_direct_tcpip(
            dest_host,
            u32::from(dest_port),
            peer_ip,
            u32::from(peer_port),
        )
        .await
    {
        Ok(channel) => {
            socket
                .write_all(&[0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
                .await?;
            bridge_streams_with_counters(socket, channel.into_stream(), tx, rx).await;
            Ok(())
        }
        Err(e) => {
            let _ = socket
                .write_all(&[0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
                .await;
            Err(PortusError::Tunnel(format!(
                "SOCKS5 direct-tcpip failed: {e}"
            )))
        }
    }
}
