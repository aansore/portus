use std::{net::IpAddr, pin::Pin};

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::TcpStream,
};

use crate::{
    error::{PortusError, Result},
    models::Host,
};

pub trait AsyncStream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> AsyncStream for T {}

pub type BoxedStream = Pin<Box<dyn AsyncStream>>;

pub async fn connect_through_proxy(host: &Host) -> Result<BoxedStream> {
    match host.proxy_type.as_str() {
        "" | "none" => {
            let stream = TcpStream::connect((host.hostname.as_str(), host.port))
                .await
                .map_err(|e| {
                    PortusError::Ssh(format!(
                        "TCP connection to {}:{} failed: {e}",
                        host.hostname, host.port
                    ))
                })?;
            Ok(Box::pin(stream))
        }
        "http" => {
            let proxy_host = host
                .proxy_host
                .as_deref()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| PortusError::Ssh("HTTP proxy host is missing".into()))?;
            let proxy_port = host.proxy_port.unwrap_or(8080);
            let mut stream = TcpStream::connect((proxy_host, proxy_port))
                .await
                .map_err(|e| {
                    PortusError::Ssh(format!(
                        "HTTP proxy connection to {proxy_host}:{proxy_port} failed: {e}"
                    ))
                })?;

            let target = format!("{}:{}", host.hostname, host.port);
            let mut req = format!("CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n");
            if let Some(user) = host.proxy_username.as_deref().filter(|s| !s.is_empty()) {
                let pass = host.proxy_password.as_deref().unwrap_or("");
                let creds = B64.encode(format!("{user}:{pass}"));
                req.push_str(&format!("Proxy-Authorization: Basic {creds}\r\n"));
            }
            req.push_str("\r\n");
            stream.write_all(req.as_bytes()).await?;

            // Read HTTP response headers byte-by-byte until \r\n\r\n to avoid over-reading SSH banner.
            let mut header_buf = Vec::with_capacity(256);
            let mut byte = [0u8; 1];
            loop {
                let n = stream.read(&mut byte).await?;
                if n == 0 {
                    return Err(PortusError::Ssh(
                        "HTTP proxy closed connection before CONNECT response".into(),
                    ));
                }
                header_buf.push(byte[0]);
                if header_buf.ends_with(b"\r\n\r\n") {
                    break;
                }
                if header_buf.len() > 16384 {
                    return Err(PortusError::Ssh(
                        "HTTP proxy response headers exceeded 16 KiB".into(),
                    ));
                }
            }

            let status_line = String::from_utf8_lossy(&header_buf);
            let first_line = status_line.lines().next().unwrap_or("");
            if !first_line.contains(" 200 ") && !first_line.ends_with(" 200") {
                return Err(PortusError::Ssh(format!(
                    "HTTP proxy CONNECT rejected: {first_line}"
                )));
            }

            Ok(Box::pin(stream))
        }
        "socks5" => {
            let proxy_host = host
                .proxy_host
                .as_deref()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| PortusError::Ssh("SOCKS5 proxy host is missing".into()))?;
            let proxy_port = host.proxy_port.unwrap_or(1080);
            let mut stream = TcpStream::connect((proxy_host, proxy_port))
                .await
                .map_err(|e| {
                    PortusError::Ssh(format!(
                        "SOCKS5 proxy connection to {proxy_host}:{proxy_port} failed: {e}"
                    ))
                })?;

            let has_user_auth = host
                .proxy_username
                .as_deref()
                .is_some_and(|s| !s.is_empty());

            // 1. Greeting
            if has_user_auth {
                stream.write_all(&[0x05, 0x02, 0x00, 0x02]).await?;
            } else {
                stream.write_all(&[0x05, 0x01, 0x00]).await?;
            }

            let mut choice = [0u8; 2];
            stream.read_exact(&mut choice).await?;
            if choice[0] != 0x05 {
                return Err(PortusError::Ssh(format!(
                    "Invalid SOCKS5 version byte: {}",
                    choice[0]
                )));
            }

            match choice[1] {
                0x00 => {}
                0x02 => {
                    let user = host.proxy_username.as_deref().unwrap_or("");
                    let pass = host.proxy_password.as_deref().unwrap_or("");
                    if user.len() > 255 || pass.len() > 255 {
                        return Err(PortusError::Ssh(
                            "SOCKS5 username/password exceeds 255 bytes".into(),
                        ));
                    }
                    let mut auth_msg = Vec::with_capacity(3 + user.len() + pass.len());
                    auth_msg.push(0x01);
                    auth_msg.push(user.len() as u8);
                    auth_msg.extend_from_slice(user.as_bytes());
                    auth_msg.push(pass.len() as u8);
                    auth_msg.extend_from_slice(pass.as_bytes());
                    stream.write_all(&auth_msg).await?;

                    let mut auth_resp = [0u8; 2];
                    stream.read_exact(&mut auth_resp).await?;
                    if auth_resp[1] != 0x00 {
                        return Err(PortusError::Ssh(
                            "SOCKS5 proxy username/password authentication failed".into(),
                        ));
                    }
                }
                0xFF => {
                    return Err(PortusError::Ssh(
                        "SOCKS5 proxy rejected all authentication methods".into(),
                    ));
                }
                other => {
                    return Err(PortusError::Ssh(format!(
                        "Unsupported SOCKS5 auth method selected: {other}"
                    )));
                }
            }

            // 2. CONNECT request
            let mut req = Vec::with_capacity(64);
            req.extend_from_slice(&[0x05, 0x01, 0x00]);
            if let Ok(ip) = host.hostname.parse::<IpAddr>() {
                match ip {
                    IpAddr::V4(v4) => {
                        req.push(0x01);
                        req.extend_from_slice(&v4.octets());
                    }
                    IpAddr::V6(v6) => {
                        req.push(0x04);
                        req.extend_from_slice(&v6.octets());
                    }
                }
            } else {
                let domain_bytes = host.hostname.as_bytes();
                if domain_bytes.len() > 255 {
                    return Err(PortusError::Ssh(
                        "Target hostname exceeds SOCKS5 255-byte limit".into(),
                    ));
                }
                req.push(0x03);
                req.push(domain_bytes.len() as u8);
                req.extend_from_slice(domain_bytes);
            }
            req.extend_from_slice(&host.port.to_be_bytes());
            stream.write_all(&req).await?;

            // 3. Reply
            let mut reply_hdr = [0u8; 4];
            stream.read_exact(&mut reply_hdr).await?;
            if reply_hdr[0] != 0x05 || reply_hdr[1] != 0x00 {
                return Err(PortusError::Ssh(format!(
                    "SOCKS5 CONNECT failed with code 0x{:02x}",
                    reply_hdr[1]
                )));
            }
            match reply_hdr[3] {
                0x01 => {
                    let mut rest = [0u8; 6];
                    stream.read_exact(&mut rest).await?;
                }
                0x03 => {
                    let mut len_buf = [0u8; 1];
                    stream.read_exact(&mut len_buf).await?;
                    let mut rest = vec![0u8; len_buf[0] as usize + 2];
                    stream.read_exact(&mut rest).await?;
                }
                0x04 => {
                    let mut rest = [0u8; 18];
                    stream.read_exact(&mut rest).await?;
                }
                atyp => {
                    return Err(PortusError::Ssh(format!(
                        "Unknown SOCKS5 reply ATYP: {atyp}"
                    )));
                }
            }

            Ok(Box::pin(stream))
        }
        other => Err(PortusError::Ssh(format!(
            "Unsupported proxyType: '{other}'"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    fn base_host(proxy_type: &str, proxy_port: u16) -> Host {
        Host {
            id: "h1".into(),
            name: "target".into(),
            hostname: "10.20.30.40".into(),
            port: 22,
            username: "ops".into(),
            group_id: None,
            tags: vec![],
            pinned: false,
            protocol: "ssh".into(),
            auth_type: "agent".into(),
            password: None,
            key_id: None,
            certificate: None,
            jump_host_id: None,
            proxy_type: proxy_type.into(),
            proxy_host: Some("127.0.0.1".into()),
            proxy_port: Some(proxy_port),
            proxy_username: Some("u".into()),
            proxy_password: Some("p".into()),
            agent_forwarding: false,
            keepalive_interval_secs: 30,
            auto_reconnect: true,
            notes: None,
            icon: None,
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    #[tokio::test]
    async fn http_connect_proxy_handshake() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();

        let srv = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 512];
            let n = sock.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]);
            assert!(req.starts_with("CONNECT 10.20.30.40:22 HTTP/1.1\r\n"));
            assert!(req.contains("Proxy-Authorization: Basic "));
            sock.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\nSSH-2.0-Test\r\n")
                .await
                .unwrap();
        });

        let host = base_host("http", port);
        let mut stream = connect_through_proxy(&host).await.unwrap();
        let mut banner = [0u8; 14];
        stream.read_exact(&mut banner).await.unwrap();
        assert_eq!(&banner, b"SSH-2.0-Test\r\n");
        srv.await.unwrap();
    }

    #[tokio::test]
    async fn socks5_proxy_handshake_with_auth() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();

        let srv = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut greet = [0u8; 4];
            sock.read_exact(&mut greet).await.unwrap();
            assert_eq!(greet, [0x05, 0x02, 0x00, 0x02]);
            sock.write_all(&[0x05, 0x02]).await.unwrap();

            let mut auth = [0u8; 5];
            sock.read_exact(&mut auth).await.unwrap();
            assert_eq!(auth, [0x01, 0x01, b'u', 0x01, b'p']);
            sock.write_all(&[0x01, 0x00]).await.unwrap();

            let mut req = [0u8; 10];
            sock.read_exact(&mut req).await.unwrap();
            assert_eq!(&req[..4], &[0x05, 0x01, 0x00, 0x01]);
            assert_eq!(&req[4..8], &[10, 20, 30, 40]);
            assert_eq!(u16::from_be_bytes([req[8], req[9]]), 22);
            sock.write_all(&[0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
                .await
                .unwrap();
            sock.write_all(b"OK").await.unwrap();
        });

        let host = base_host("socks5", port);
        let mut stream = connect_through_proxy(&host).await.unwrap();
        let mut out = [0u8; 2];
        stream.read_exact(&mut out).await.unwrap();
        assert_eq!(&out, b"OK");
        srv.await.unwrap();
    }
}
