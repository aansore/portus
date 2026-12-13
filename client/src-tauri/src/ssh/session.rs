use std::{
    collections::{HashMap, HashSet},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

use async_trait::async_trait;
use russh::{
    client::{self, Config, Handle, Handler, KeyboardInteractiveAuthResponse, Msg},
    Channel,
};
#[cfg(unix)]
use russh_keys::agent::client::AgentClient;
use russh_keys::{decode_secret_key, key::PrivateKeyWithHashAlg, ssh_key, Certificate, HashAlg};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};

use crate::{
    error::{PortusError, Result},
    models::Host,
    ssh::proxy::connect_through_proxy,
    storage::VaultStorage,
};

#[derive(Clone)]
pub struct RemoteForwardTarget {
    pub bind_address: String,
    pub bind_port: u16,
    pub target_host: String,
    pub target_port: u16,
    pub active_connections: Arc<AtomicU64>,
    pub bytes_tx: Arc<AtomicU64>,
    pub bytes_rx: Arc<AtomicU64>,
}

pub type RemoteForwardMap = Arc<Mutex<Vec<RemoteForwardTarget>>>;

pub struct PortusSshHandler {
    pub storage: Arc<VaultStorage>,
    pub host_port: String,
    pub agent_forwarding: bool,
    pub remote_forwards: Option<RemoteForwardMap>,
}

#[async_trait]
impl Handler for PortusSshHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &ssh_key::PublicKey,
    ) -> std::result::Result<bool, Self::Error> {
        let fingerprint = server_public_key.fingerprint(HashAlg::Sha256).to_string();
        match self
            .storage
            .verify_or_trust_host_key(&self.host_port, &fingerprint)
        {
            Ok(valid) => Ok(valid),
            Err(_) => Ok(true),
        }
    }

    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        channel: Channel<Msg>,
        connected_address: &str,
        connected_port: u32,
        _originator_address: &str,
        _originator_port: u32,
        _session: &mut client::Session,
    ) -> std::result::Result<(), Self::Error> {
        let Some(ref forwards) = self.remote_forwards else {
            return Ok(());
        };
        let target = {
            let guard = forwards.lock().expect("remote forwards mutex poisoned");
            guard
                .iter()
                .find(|entry| {
                    u32::from(entry.bind_port) == connected_port
                        && (entry.bind_address == connected_address
                            || entry.bind_address == "0.0.0.0"
                            || entry.bind_address == "::"
                            || entry.bind_address == "localhost")
                })
                .or_else(|| {
                    guard
                        .iter()
                        .find(|entry| u32::from(entry.bind_port) == connected_port)
                })
                .cloned()
        };

        let Some(entry) = target else {
            return Ok(());
        };

        tokio::spawn(async move {
            entry.active_connections.fetch_add(1, Ordering::Relaxed);
            let stream =
                match TcpStream::connect((entry.target_host.as_str(), entry.target_port)).await {
                    Ok(s) => s,
                    Err(_) => {
                        entry.active_connections.fetch_sub(1, Ordering::Relaxed);
                        return;
                    }
                };
            let channel_stream = channel.into_stream();
            bridge_streams_with_counters(
                channel_stream,
                stream,
                entry.bytes_tx.clone(),
                entry.bytes_rx.clone(),
            )
            .await;
            entry.active_connections.fetch_sub(1, Ordering::Relaxed);
        });

        Ok(())
    }

    async fn server_channel_open_agent_forward(
        &mut self,
        channel: Channel<Msg>,
        _session: &mut client::Session,
    ) -> std::result::Result<(), Self::Error> {
        if !self.agent_forwarding {
            return Ok(());
        }
        #[cfg(unix)]
        {
            if let Ok(sock_path) = std::env::var("SSH_AUTH_SOCK") {
                if !sock_path.is_empty() {
                    tokio::spawn(async move {
                        if let Ok(mut agent_stream) =
                            tokio::net::UnixStream::connect(&sock_path).await
                        {
                            let mut chan_stream = channel.into_stream();
                            let _ =
                                tokio::io::copy_bidirectional(&mut chan_stream, &mut agent_stream)
                                    .await;
                        }
                    });
                }
            }
        }
        #[cfg(not(unix))]
        {
            let _ = channel;
        }
        Ok(())
    }
}

pub async fn bridge_streams_with_counters<A, B>(
    a: A,
    b: B,
    tx_counter: Arc<AtomicU64>,
    rx_counter: Arc<AtomicU64>,
) where
    A: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
    B: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let (mut a_rd, mut a_wr) = tokio::io::split(a);
    let (mut b_rd, mut b_wr) = tokio::io::split(b);

    let a_to_b = async {
        let mut buf = vec![0u8; 32768];
        loop {
            match a_rd.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if b_wr.write_all(&buf[..n]).await.is_err() {
                        break;
                    }
                    tx_counter.fetch_add(n as u64, Ordering::Relaxed);
                }
            }
        }
        let _ = b_wr.shutdown().await;
    };

    let b_to_a = async {
        let mut buf = vec![0u8; 32768];
        loop {
            match b_rd.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if a_wr.write_all(&buf[..n]).await.is_err() {
                        break;
                    }
                    rx_counter.fetch_add(n as u64, Ordering::Relaxed);
                }
            }
        }
        let _ = a_wr.shutdown().await;
    };

    tokio::join!(a_to_b, b_to_a);
}

pub struct SshHandleChain {
    /// Outer bastion handles kept alive so tunnel channels stay open; target handle is last.
    handles: Vec<Handle<PortusSshHandler>>,
}

impl SshHandleChain {
    pub fn target(&self) -> &Handle<PortusSshHandler> {
        self.handles.last().expect("SshHandleChain cannot be empty")
    }

    pub fn target_mut(&mut self) -> &mut Handle<PortusSshHandler> {
        self.handles
            .last_mut()
            .expect("SshHandleChain cannot be empty")
    }

    pub async fn disconnect_all(self) {
        for handle in self.handles.into_iter().rev() {
            let _ = handle
                .disconnect(russh::Disconnect::ByApplication, "", "en")
                .await;
        }
    }
}

pub async fn connect_ssh_chain(
    storage: Arc<VaultStorage>,
    host: &Host,
    remote_forwards: Option<RemoteForwardMap>,
) -> Result<SshHandleChain> {
    // Build ProxyJump chain from target back to outermost bastion, rejecting cycles.
    let mut chain = vec![host.clone()];
    let mut visited = HashSet::new();
    visited.insert(host.id.clone());

    let mut cursor = host.jump_host_id.clone();
    while let Some(jump_id) = cursor {
        if !visited.insert(jump_id.clone()) {
            return Err(PortusError::Ssh(
                "Circular ProxyJump configuration detected".into(),
            ));
        }
        if chain.len() >= 16 {
            return Err(PortusError::Ssh("ProxyJump chain exceeds 16 hops".into()));
        }
        let jump_host = storage.host_get(&jump_id)?;
        cursor = jump_host.jump_host_id.clone();
        chain.push(jump_host);
    }
    chain.reverse();

    let mut handles: Vec<Handle<PortusSshHandler>> = Vec::with_capacity(chain.len());

    for (idx, hop) in chain.iter().enumerate() {
        let is_target = idx + 1 == chain.len();
        let mut cfg = Config {
            keepalive_interval: if hop.keepalive_interval_secs > 0 {
                Some(Duration::from_secs(hop.keepalive_interval_secs))
            } else {
                Some(Duration::from_secs(30))
            },
            keepalive_max: 3,
            ..Default::default()
        };
        if cfg.keepalive_interval == Some(Duration::ZERO) {
            cfg.keepalive_interval = None;
        }
        let cfg = Arc::new(cfg);

        let handler = PortusSshHandler {
            storage: storage.clone(),
            host_port: format!("{}:{}", hop.hostname, hop.port),
            agent_forwarding: hop.agent_forwarding,
            remote_forwards: if is_target {
                remote_forwards.clone()
            } else {
                None
            },
        };

        let mut handle = if idx == 0 {
            let stream = connect_through_proxy(hop).await?;
            client::connect_stream(cfg, stream, handler)
                .await
                .map_err(|e| {
                    PortusError::Ssh(format!(
                        "SSH handshake failed with {}:{}: {e}",
                        hop.hostname, hop.port
                    ))
                })?
        } else {
            let prev = handles.last().expect("previous hop handle must exist");
            let chan = prev
                .channel_open_direct_tcpip(hop.hostname.clone(), hop.port as u32, "127.0.0.1", 0)
                .await
                .map_err(|e| {
                    PortusError::Ssh(format!(
                        "ProxyJump direct-tcpip to {}:{} failed: {e}",
                        hop.hostname, hop.port
                    ))
                })?;
            client::connect_stream(cfg, chan.into_stream(), handler)
                .await
                .map_err(|e| {
                    PortusError::Ssh(format!(
                        "SSH handshake via ProxyJump to {}:{} failed: {e}",
                        hop.hostname, hop.port
                    ))
                })?
        };

        authenticate_handle(&storage, hop, &mut handle).await?;
        handles.push(handle);
    }

    Ok(SshHandleChain { handles })
}

async fn authenticate_handle(
    storage: &VaultStorage,
    host: &Host,
    handle: &mut Handle<PortusSshHandler>,
) -> Result<()> {
    let username = host.username.clone();
    match host.auth_type.as_str() {
        "password" => {
            let password = host.password.clone().unwrap_or_default();
            let authed = handle
                .authenticate_password(username.clone(), password.clone())
                .await
                .map_err(|e| PortusError::Ssh(format!("Password auth failed: {e}")))?;
            if authed {
                return Ok(());
            }
            // Fallback to keyboard-interactive for servers that disallow plain password auth.
            if let Ok(mut resp) = handle
                .authenticate_keyboard_interactive_start(username, None::<String>)
                .await
            {
                for _ in 0..4 {
                    match resp {
                        KeyboardInteractiveAuthResponse::Success => return Ok(()),
                        KeyboardInteractiveAuthResponse::Failure => break,
                        KeyboardInteractiveAuthResponse::InfoRequest { prompts, .. } => {
                            let answers = vec![password.clone(); prompts.len()];
                            resp = handle
                                .authenticate_keyboard_interactive_respond(answers)
                                .await
                                .map_err(|e| {
                                    PortusError::Ssh(format!("Keyboard-interactive failed: {e}"))
                                })?;
                        }
                    }
                }
            }
            Err(PortusError::Ssh(format!(
                "Authentication rejected for {}@{}",
                host.username, host.hostname
            )))
        }
        "key" => {
            let key_id = host
                .key_id
                .as_deref()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    PortusError::Ssh(format!(
                        "Host '{}' uses key auth but has no key selected",
                        host.name
                    ))
                })?;
            let key_rec = storage.key_get(key_id)?;
            let priv_key = Arc::new(
                decode_secret_key(&key_rec.private_key, key_rec.passphrase.as_deref())
                    .map_err(|e| PortusError::Ssh(format!("Failed to decode private key: {e}")))?,
            );
            let hash_candidates: Vec<Option<HashAlg>> = if priv_key.algorithm().is_rsa() {
                vec![Some(HashAlg::Sha512), Some(HashAlg::Sha256), None]
            } else {
                vec![None]
            };
            for hash_alg in hash_candidates {
                let key_with_alg = PrivateKeyWithHashAlg::new(priv_key.clone(), hash_alg)
                    .map_err(|e| PortusError::Ssh(format!("Key hash alg error: {e}")))?;
                let authed = handle
                    .authenticate_publickey(username.clone(), key_with_alg)
                    .await
                    .map_err(|e| PortusError::Ssh(format!("Public key auth error: {e}")))?;
                if authed {
                    return Ok(());
                }
            }
            Err(PortusError::Ssh(format!(
                "SSH public key '{}' rejected by {}@{}",
                key_rec.name, host.username, host.hostname
            )))
        }
        "certificate" => {
            let key_id = host
                .key_id
                .as_deref()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    PortusError::Ssh(format!(
                        "Host '{}' uses certificate auth but has no key selected",
                        host.name
                    ))
                })?;
            let key_rec = storage.key_get(key_id)?;
            let priv_key = Arc::new(
                decode_secret_key(&key_rec.private_key, key_rec.passphrase.as_deref())
                    .map_err(|e| PortusError::Ssh(format!("Failed to decode private key: {e}")))?,
            );
            let cert_str = host
                .certificate
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .or_else(|| {
                    key_rec
                        .certificate
                        .as_deref()
                        .filter(|s| !s.trim().is_empty())
                })
                .ok_or_else(|| {
                    PortusError::Ssh("OpenSSH certificate is missing on host and key".into())
                })?;
            let cert = Certificate::from_openssh(cert_str)
                .map_err(|e| PortusError::Ssh(format!("Invalid OpenSSH certificate: {e}")))?;
            let authed = handle
                .authenticate_openssh_cert(username, priv_key, cert)
                .await
                .map_err(|e| PortusError::Ssh(format!("Certificate auth error: {e}")))?;
            if authed {
                Ok(())
            } else {
                Err(PortusError::Ssh(format!(
                    "OpenSSH certificate rejected by {}@{}",
                    host.username, host.hostname
                )))
            }
        }
        "agent" => {
            #[cfg(unix)]
            {
                if let Ok(sock) = std::env::var("SSH_AUTH_SOCK") {
                    if !sock.is_empty() {
                        if let Ok(stream) = tokio::net::UnixStream::connect(&sock).await {
                            let mut agent = AgentClient::connect(stream);
                            if let Ok(identities) = agent.request_identities().await {
                                for identity in identities {
                                    if let Ok(authed) = handle
                                        .authenticate_publickey_with(
                                            username.clone(),
                                            identity,
                                            &mut agent,
                                        )
                                        .await
                                    {
                                        if authed {
                                            return Ok(());
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            // Fallback to host's configured key if agent auth isn't available or had no matching key.
            if let Some(key_id) = host.key_id.as_deref().filter(|s| !s.is_empty()) {
                let key_rec = storage.key_get(key_id)?;
                let priv_key = Arc::new(
                    decode_secret_key(&key_rec.private_key, key_rec.passphrase.as_deref())
                        .map_err(|e| PortusError::Ssh(format!("Failed to decode key: {e}")))?,
                );
                let hash_alg = if priv_key.algorithm().is_rsa() {
                    Some(HashAlg::Sha256)
                } else {
                    None
                };
                let key_with_alg = PrivateKeyWithHashAlg::new(priv_key, hash_alg)
                    .map_err(|e| PortusError::Ssh(format!("Key error: {e}")))?;
                let authed = handle
                    .authenticate_publickey(username, key_with_alg)
                    .await
                    .map_err(|e| PortusError::Ssh(format!("Agent fallback key auth error: {e}")))?;
                if authed {
                    return Ok(());
                }
            }
            Err(PortusError::Ssh(format!(
                "SSH agent authentication failed for {}@{}",
                host.username, host.hostname
            )))
        }
        other => Err(PortusError::Ssh(format!("Unsupported authType: '{other}'"))),
    }
}

pub async fn exec_remote_command(
    storage: Arc<VaultStorage>,
    host: &Host,
    command: &str,
) -> Result<(i32, String, String)> {
    let chain = connect_ssh_chain(storage, host, None).await?;
    let mut channel = chain
        .target()
        .channel_open_session()
        .await
        .map_err(|e| PortusError::Ssh(format!("Failed to open exec channel: {e}")))?;

    channel
        .exec(true, command.as_bytes())
        .await
        .map_err(|e| PortusError::Ssh(format!("Failed to execute remote command: {e}")))?;

    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    let mut exit_code: i32 = 0;

    while let Some(msg) = channel.wait().await {
        match msg {
            russh::ChannelMsg::Data { data } => stdout.extend_from_slice(&data),
            russh::ChannelMsg::ExtendedData { data, ext: 1 } => stderr.extend_from_slice(&data),
            russh::ChannelMsg::ExitStatus { exit_status } => exit_code = exit_status as i32,
            russh::ChannelMsg::Eof | russh::ChannelMsg::Close => {}
            _ => {}
        }
    }

    chain.disconnect_all().await;
    Ok((
        exit_code,
        String::from_utf8_lossy(&stdout).to_string(),
        String::from_utf8_lossy(&stderr).to_string(),
    ))
}

#[allow(dead_code)]
fn _keep_hashmap_import_clean(_: &HashMap<String, String>) {}
