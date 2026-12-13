use std::sync::Arc;

use tauri::AppHandle;

use crate::{error::Result, models::TerminalSessionInfo, ssh::TerminalRegistry};

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn open_local_pty(
    app: AppHandle,
    registry: Arc<TerminalRegistry>,
    shell: Option<String>,
    cols: u16,
    rows: u16,
) -> Result<TerminalSessionInfo> {
    use std::io::{Read, Write};

    use portable_pty::{native_pty_system, CommandBuilder, PtySize};
    use tokio::sync::mpsc;
    use uuid::Uuid;

    use crate::{
        error::PortusError,
        ssh::{emit_terminal_data, emit_terminal_status, TerminalCommand},
    };

    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows: rows.max(1),
            cols: cols.max(1),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| PortusError::Pty(format!("Failed to open PTY: {e}")))?;

    let default_shell = {
        #[cfg(windows)]
        {
            std::env::var("COMSPEC").unwrap_or_else(|_| "powershell.exe".to_string())
        }
        #[cfg(not(windows))]
        {
            std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".to_string())
        }
    };
    let shell_cmd = shell
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&default_shell)
        .to_string();

    let mut cmd = CommandBuilder::new(&shell_cmd);
    if let Some(home) = dirs::home_dir() {
        cmd.cwd(home);
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");

    let mut child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| PortusError::Pty(format!("Failed to spawn shell '{shell_cmd}': {e}")))?;
    drop(pair.slave);

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| PortusError::Pty(format!("Failed to clone PTY reader: {e}")))?;
    let mut writer = pair
        .master
        .take_writer()
        .map_err(|e| PortusError::Pty(format!("Failed to obtain PTY writer: {e}")))?;

    let session_id = Uuid::new_v4().to_string();
    let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel::<TerminalCommand>();
    registry.register(session_id.clone(), cmd_tx);

    let app_rd = app.clone();
    let reg_rd = registry.clone();
    let sid_rd = session_id.clone();
    let shell_label = shell_cmd.clone();
    std::thread::spawn(move || {
        let app_status = app_rd.clone();
        let sid_status = sid_rd.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(60));
            emit_terminal_status(
                &app_status,
                &sid_status,
                "connected",
                Some(format!("Local shell ready ({shell_label})")),
            );
        });
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    emit_terminal_data(&app_rd, &sid_rd, &buf[..n]);
                }
            }
        }
        reg_rd.remove(&sid_rd);
        emit_terminal_status(
            &app_rd,
            &sid_rd,
            "disconnected",
            Some("Local shell exited".to_string()),
        );
    });

    let master = pair.master;
    std::thread::spawn(move || {
        while let Some(cmd) = cmd_rx.blocking_recv() {
            match cmd {
                TerminalCommand::Write(bytes) => {
                    if writer.write_all(&bytes).is_err() || writer.flush().is_err() {
                        break;
                    }
                }
                TerminalCommand::Resize { cols, rows } => {
                    let _ = master.resize(PtySize {
                        rows: rows.max(1),
                        cols: cols.max(1),
                        pixel_width: 0,
                        pixel_height: 0,
                    });
                }
                TerminalCommand::Close => {
                    let _ = child.kill();
                    break;
                }
            }
        }
        let _ = child.wait();
    });

    Ok(TerminalSessionInfo {
        session_id,
        protocol: "local".to_string(),
        host_name: Some("Local Shell".to_string()),
        mosh_port: None,
        mosh_key: None,
    })
}

#[cfg(any(target_os = "android", target_os = "ios"))]
pub fn open_local_pty(
    _app: AppHandle,
    _registry: Arc<TerminalRegistry>,
    _shell: Option<String>,
    _cols: u16,
    _rows: u16,
) -> Result<TerminalSessionInfo> {
    Err(crate::error::PortusError::Unsupported(
        "Local PTY is only supported on desktop platforms.".to_string(),
    ))
}
