use chrono::Utc;
use uuid::Uuid;

use crate::models::{Host, SshConfigImportResult, SshKey};

#[derive(Default)]
struct RawBlock {
    patterns: Vec<String>,
    hostname: Option<String>,
    user: Option<String>,
    port: Option<u16>,
    identity_file: Option<String>,
    certificate_file: Option<String>,
    proxy_jump: Option<String>,
    proxy_command: Option<String>,
    forward_agent: Option<bool>,
    server_alive_interval: Option<u64>,
}

fn split_directive(line: &str) -> Option<(String, String)> {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return None;
    }

    // Strip inline comments only outside quotes (simple parser).
    let mut cleaned = String::with_capacity(trimmed.len());
    let mut in_quotes = false;
    for ch in trimmed.chars() {
        if ch == '"' {
            in_quotes = !in_quotes;
            cleaned.push(ch);
        } else if ch == '#' && !in_quotes {
            break;
        } else {
            cleaned.push(ch);
        }
    }
    let cleaned = cleaned.trim();
    if cleaned.is_empty() {
        return None;
    }

    if let Some((k, v)) = cleaned.split_once('=') {
        let key = k.trim().to_ascii_lowercase();
        let val = v.trim().trim_matches('"').to_string();
        if !key.is_empty() {
            return Some((key, val));
        }
    }

    let mut parts = cleaned.splitn(2, char::is_whitespace);
    let key = parts.next()?.trim().to_ascii_lowercase();
    let val = parts.next()?.trim().trim_matches('"').to_string();
    Some((key, val))
}

fn parse_proxy_command(cmd: &str) -> (String, Option<String>, Option<u16>) {
    // Detect common nc / connect / socat patterns like `nc -X 5 -x 127.0.0.1:1080 %h %p`
    // or `nc -X connect -x proxy:8080 %h %p`.
    let tokens: Vec<&str> = cmd.split_whitespace().collect();
    let mut proxy_type = "none".to_string();
    let mut proxy_host = None;
    let mut proxy_port = None;

    for (i, tok) in tokens.iter().enumerate() {
        if *tok == "-X" {
            if let Some(kind) = tokens.get(i + 1) {
                if *kind == "5" || *kind == "4" {
                    proxy_type = "socks5".to_string();
                } else if kind.eq_ignore_ascii_case("connect") {
                    proxy_type = "http".to_string();
                }
            }
        } else if *tok == "-x" {
            if let Some(addr) = tokens.get(i + 1) {
                if let Some((h, p)) = addr.rsplit_once(':') {
                    proxy_host = Some(h.trim_matches(['[', ']'].as_ref()).to_string());
                    proxy_port = p.parse::<u16>().ok();
                }
            }
        } else if *tok == "-S" {
            proxy_type = "socks5".to_string();
            if let Some(addr) = tokens.get(i + 1) {
                if let Some((h, p)) = addr.rsplit_once(':') {
                    proxy_host = Some(h.to_string());
                    proxy_port = p.parse::<u16>().ok();
                }
            }
        } else if *tok == "-H" {
            proxy_type = "http".to_string();
            if let Some(addr) = tokens.get(i + 1) {
                if let Some((h, p)) = addr.rsplit_once(':') {
                    proxy_host = Some(h.to_string());
                    proxy_port = p.parse::<u16>().ok();
                }
            }
        }
    }

    if proxy_type == "none" || proxy_host.is_none() {
        ("none".to_string(), None, None)
    } else {
        (proxy_type, proxy_host, proxy_port)
    }
}

pub fn parse_ssh_config(
    content: &str,
    existing_keys: &[SshKey],
    existing_hosts: &[Host],
) -> SshConfigImportResult {
    let mut blocks: Vec<RawBlock> = Vec::new();
    let mut current: Option<RawBlock> = None;
    let mut warnings = Vec::new();
    let mut in_match_block = false;

    for (line_idx, line) in content.lines().enumerate() {
        let Some((key, val)) = split_directive(line) else {
            continue;
        };

        if key == "match" {
            if let Some(blk) = current.take() {
                blocks.push(blk);
            }
            in_match_block = true;
            warnings.push(format!(
                "Line {}: skipped unsupported 'Match {}' conditional block.",
                line_idx + 1,
                val
            ));
            continue;
        }

        if key == "host" {
            in_match_block = false;
            if let Some(blk) = current.take() {
                blocks.push(blk);
            }
            let patterns: Vec<String> = val.split_whitespace().map(|s| s.to_string()).collect();
            current = Some(RawBlock {
                patterns,
                ..Default::default()
            });
            continue;
        }

        if in_match_block {
            continue;
        }

        let Some(blk) = current.as_mut() else {
            continue;
        };

        match key.as_str() {
            "hostname" => blk.hostname = Some(val),
            "user" => blk.user = Some(val),
            "port" => {
                if let Ok(p) = val.parse::<u16>() {
                    blk.port = Some(p);
                } else {
                    warnings.push(format!("Line {}: invalid Port '{}'", line_idx + 1, val));
                }
            }
            "identityfile" => blk.identity_file = Some(val),
            "certificatefile" => blk.certificate_file = Some(val),
            "proxyjump" => blk.proxy_jump = Some(val),
            "proxycommand" => blk.proxy_command = Some(val),
            "forwardagent" => blk.forward_agent = Some(val.eq_ignore_ascii_case("yes")),
            "serveraliveinterval" => blk.server_alive_interval = val.parse::<u64>().ok(),
            _ => {}
        }
    }

    if let Some(blk) = current.take() {
        blocks.push(blk);
    }

    let now = Utc::now().to_rfc3339();
    let mut pending_jumps: Vec<(usize, String)> = Vec::new();
    let mut hosts = Vec::new();

    for blk in blocks {
        let concrete: Vec<String> = blk
            .patterns
            .into_iter()
            .filter(|p| !p.contains('*') && !p.contains('?') && !p.starts_with('!'))
            .collect();
        if concrete.is_empty() {
            continue;
        }

        let alias = concrete[0].clone();
        let hostname = blk.hostname.unwrap_or_else(|| alias.clone());
        let username = blk.user.unwrap_or_else(|| "root".to_string());
        let port = blk.port.unwrap_or(22);

        let (proxy_type, proxy_host, proxy_port) = blk
            .proxy_command
            .as_deref()
            .map(parse_proxy_command)
            .unwrap_or_else(|| ("none".to_string(), None, None));

        let mut matched_key_id = None;
        if let Some(ref id_path) = blk.identity_file {
            let expanded = expand_tilde(id_path);
            let file_stem = std::path::Path::new(&expanded)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("");
            if let Some(found) = existing_keys
                .iter()
                .find(|k| k.name == file_stem || k.name == *id_path)
            {
                matched_key_id = Some(found.id.clone());
            } else {
                warnings.push(format!(
                    "Host '{}': IdentityFile '{}' not found in vault keychain; defaulting to agent auth.",
                    alias, id_path
                ));
            }
        }

        let auth_type = if blk.certificate_file.is_some() && matched_key_id.is_some() {
            "certificate".to_string()
        } else if matched_key_id.is_some() {
            "key".to_string()
        } else {
            "agent".to_string()
        };

        let mut notes_parts = Vec::new();
        if let Some(ref id_path) = blk.identity_file {
            notes_parts.push(format!("IdentityFile: {id_path}"));
        }
        if let Some(ref cert_path) = blk.certificate_file {
            notes_parts.push(format!("CertificateFile: {cert_path}"));
        }

        let host = Host {
            id: Uuid::new_v4().to_string(),
            name: alias,
            hostname,
            port,
            username,
            group_id: None,
            tags: vec!["imported".to_string()],
            pinned: false,
            protocol: "ssh".to_string(),
            auth_type,
            password: None,
            key_id: matched_key_id,
            certificate: None,
            jump_host_id: None,
            proxy_type,
            proxy_host,
            proxy_port,
            proxy_username: None,
            proxy_password: None,
            agent_forwarding: blk.forward_agent.unwrap_or(false),
            keepalive_interval_secs: blk.server_alive_interval.unwrap_or(30),
            auto_reconnect: true,
            notes: if notes_parts.is_empty() {
                None
            } else {
                Some(notes_parts.join("\n"))
            },
            icon: None,
            created_at: now.clone(),
            updated_at: now.clone(),
        };

        let idx = hosts.len();
        hosts.push(host);

        if let Some(jump) = blk.proxy_jump {
            let primary_jump = jump.split(',').next().unwrap_or("").trim().to_string();
            if !primary_jump.is_empty() && !primary_jump.eq_ignore_ascii_case("none") {
                pending_jumps.push((idx, primary_jump));
            }
        }
    }

    // Resolve ProxyJump aliases against imported or existing hosts.
    let imported_lookup: Vec<(String, String)> = hosts
        .iter()
        .map(|h| (h.name.clone(), h.id.clone()))
        .collect();
    for (idx, jump_alias) in pending_jumps {
        let target_alias = jump_alias
            .split('@')
            .next_back()
            .unwrap_or(&jump_alias)
            .split(':')
            .next()
            .unwrap_or(&jump_alias);
        let jump_id = imported_lookup
            .iter()
            .find(|(name, _)| name == target_alias)
            .map(|(_, id)| id.clone())
            .or_else(|| {
                existing_hosts
                    .iter()
                    .find(|h| h.name == target_alias || h.hostname == target_alias)
                    .map(|h| h.id.clone())
            });
        if let Some(jid) = jump_id {
            hosts[idx].jump_host_id = Some(jid);
        } else {
            warnings.push(format!(
                "Host '{}': ProxyJump target '{}' was not found among imported or existing hosts.",
                hosts[idx].name, jump_alias
            ));
        }
    }

    if hosts.is_empty() && warnings.is_empty() {
        warnings.push("No concrete Host entries found in SSH config.".to_string());
    }

    SshConfigImportResult {
        imported_count: hosts.len(),
        hosts,
        warnings,
    }
}

pub fn export_ssh_config(hosts: &[Host], keys: &[SshKey]) -> String {
    let mut out = String::from("# Exported by Portus SSH Client\n\n");
    for host in hosts {
        let alias = host.name.split_whitespace().collect::<Vec<_>>().join("-");
        let alias = if alias.is_empty() {
            host.hostname.clone()
        } else {
            alias
        };
        out.push_str(&format!("Host {alias}\n"));
        out.push_str(&format!("  HostName {}\n", host.hostname));
        out.push_str(&format!("  User {}\n", host.username));
        out.push_str(&format!("  Port {}\n", host.port));

        if host.agent_forwarding {
            out.push_str("  ForwardAgent yes\n");
        }
        if host.keepalive_interval_secs > 0 {
            out.push_str(&format!(
                "  ServerAliveInterval {}\n",
                host.keepalive_interval_secs
            ));
        }
        if let Some(ref jump_id) = host.jump_host_id {
            if let Some(jump) = hosts.iter().find(|h| &h.id == jump_id) {
                let jump_alias = jump.name.split_whitespace().collect::<Vec<_>>().join("-");
                out.push_str(&format!("  ProxyJump {jump_alias}\n"));
            }
        }
        if let Some(ref key_id) = host.key_id {
            if let Some(k) = keys.iter().find(|k| &k.id == key_id) {
                out.push_str(&format!("  # Portus Key: {} ({})\n", k.name, k.fingerprint));
            }
        }
        if host.proxy_type == "socks5" {
            if let (Some(ph), Some(pp)) = (&host.proxy_host, host.proxy_port) {
                out.push_str(&format!("  ProxyCommand nc -X 5 -x {ph}:{pp} %h %p\n"));
            }
        } else if host.proxy_type == "http" {
            if let (Some(ph), Some(pp)) = (&host.proxy_host, host.proxy_port) {
                out.push_str(&format!(
                    "  ProxyCommand nc -X connect -x {ph}:{pp} %h %p\n"
                ));
            }
        }
        out.push('\n');
    }
    out
}

fn expand_tilde(path: &str) -> String {
    if let Some(rest) = path.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest).to_string_lossy().to_string();
        }
    }
    path.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_and_export_ssh_config_roundtrip() {
        let sample = r#"
# Global defaults ignored for concrete imports
Host *
  ServerAliveInterval 60

Host bastion
  HostName 203.0.113.10
  User ops
  Port 2222
  ForwardAgent yes

Host app-internal
  HostName 10.0.1.25
  User deploy
  ProxyJump bastion
  ProxyCommand nc -X 5 -x 127.0.0.1:1080 %h %p
  ServerAliveInterval 15
"#;
        let result = parse_ssh_config(sample, &[], &[]);
        assert_eq!(result.imported_count, 2);
        let bastion = &result.hosts[0];
        let app = &result.hosts[1];
        assert_eq!(bastion.name, "bastion");
        assert_eq!(bastion.hostname, "203.0.113.10");
        assert_eq!(bastion.port, 2222);
        assert!(bastion.agent_forwarding);

        assert_eq!(app.name, "app-internal");
        assert_eq!(app.jump_host_id.as_deref(), Some(bastion.id.as_str()));
        assert_eq!(app.proxy_type, "socks5");
        assert_eq!(app.proxy_host.as_deref(), Some("127.0.0.1"));
        assert_eq!(app.proxy_port, Some(1080));
        assert_eq!(app.keepalive_interval_secs, 15);

        let exported = export_ssh_config(&result.hosts, &[]);
        assert!(exported.contains("Host bastion"));
        assert!(exported.contains("HostName 203.0.113.10"));
        assert!(exported.contains("ProxyJump bastion"));
        assert!(exported.contains("ProxyCommand nc -X 5 -x 127.0.0.1:1080 %h %p"));
    }
}
