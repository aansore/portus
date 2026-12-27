use std::{
    collections::HashMap,
    io::SeekFrom,
    path::PathBuf,
    sync::Arc,
    time::{Instant, UNIX_EPOCH},
};

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use chrono::{DateTime, Utc};
use russh_sftp::{
    client::{fs::File as SftpRemoteFile, SftpSession},
    protocol::{FileAttributes, OpenFlags},
};
use tauri::{AppHandle, Emitter};
use tokio::{
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
    sync::Mutex,
};
use uuid::Uuid;

use crate::{
    error::{PortusError, Result},
    models::{SftpEntry, SftpListResult, SftpOpenResult, SftpProgressEvent},
    ssh::session::{connect_ssh_chain, SshHandleChain},
    storage::VaultStorage,
};

const CHUNK_SIZE: usize = 64 * 1024;

pub struct ActiveSftpSession {
    pub sftp: SftpSession,
    pub chain: Mutex<Option<SshHandleChain>>,
    pub home_dir: String,
}

struct ActiveStreamUpload {
    sftp_id: String,
    file: SftpRemoteFile,
    local_name: String,
    remote_path: String,
    bytes_transferred: u64,
    total_bytes: u64,
    last_emit: Instant,
}

#[derive(Default)]
pub struct SftpManager {
    sessions: Mutex<HashMap<String, Arc<ActiveSftpSession>>>,
    stream_uploads: Mutex<HashMap<String, Arc<Mutex<ActiveStreamUpload>>>>,
}

impl SftpManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn open(&self, storage: Arc<VaultStorage>, host_id: &str) -> Result<SftpOpenResult> {
        let host = storage.host_get(host_id)?;
        let chain = connect_ssh_chain(storage, &host, None).await?;
        let channel = chain
            .target()
            .channel_open_session()
            .await
            .map_err(|e| PortusError::Sftp(format!("Failed to open SFTP channel: {e}")))?;
        channel
            .request_subsystem(true, "sftp")
            .await
            .map_err(|e| PortusError::Sftp(format!("Failed to start SFTP subsystem: {e}")))?;

        let sftp = SftpSession::new(channel.into_stream())
            .await
            .map_err(|e| PortusError::Sftp(format!("SFTP initialization failed: {e}")))?;
        sftp.set_timeout(30);

        let home_dir = sftp
            .canonicalize(".")
            .await
            .unwrap_or_else(|_| "/".to_string());
        let sftp_id = Uuid::new_v4().to_string();

        self.sessions.lock().await.insert(
            sftp_id.clone(),
            Arc::new(ActiveSftpSession {
                sftp,
                chain: Mutex::new(Some(chain)),
                home_dir: home_dir.clone(),
            }),
        );

        Ok(SftpOpenResult { sftp_id, home_dir })
    }

    async fn get_session(&self, sftp_id: &str) -> Result<Arc<ActiveSftpSession>> {
        self.sessions
            .lock()
            .await
            .get(sftp_id)
            .cloned()
            .ok_or_else(|| PortusError::NotFound(format!("SFTP session '{sftp_id}' not found")))
    }

    pub async fn close(&self, sftp_id: &str) -> Result<()> {
        {
            let mut uploads = self.stream_uploads.lock().await;
            let stale: Vec<String> = {
                let mut ids = Vec::new();
                for (tid, entry) in uploads.iter() {
                    if let Ok(guard) = entry.try_lock() {
                        if guard.sftp_id == sftp_id {
                            ids.push(tid.clone());
                        }
                    }
                }
                ids
            };
            for tid in stale {
                uploads.remove(&tid);
            }
        }
        if let Some(sess) = self.sessions.lock().await.remove(sftp_id) {
            let _ = sess.sftp.close().await;
            if let Some(chain) = sess.chain.lock().await.take() {
                chain.disconnect_all().await;
            }
        }
        Ok(())
    }

    pub async fn list_dir(&self, sftp_id: &str, path: &str) -> Result<SftpListResult> {
        let sess = self.get_session(sftp_id).await?;
        let trimmed = path.trim();
        let resolved = if trimmed.is_empty() || trimmed == "~" {
            sess.home_dir.clone()
        } else if let Some(rest) = trimmed.strip_prefix("~/") {
            let base = sess.home_dir.trim_end_matches('/');
            format!("{base}/{rest}")
        } else {
            sess.sftp
                .canonicalize(trimmed)
                .await
                .unwrap_or_else(|_| trimmed.to_string())
        };

        let rd = sess
            .sftp
            .read_dir(&resolved)
            .await
            .map_err(|e| PortusError::Sftp(format!("Failed to list '{resolved}': {e}")))?;

        let mut entries: Vec<SftpEntry> = rd
            .map(|entry| {
                let meta = entry.metadata();
                let is_dir = meta.is_dir();
                let is_symlink = meta.is_symlink();
                let prefix = if is_dir {
                    'd'
                } else if is_symlink {
                    'l'
                } else {
                    '-'
                };
                let perms = format!("{prefix}{}", meta.permissions());
                let mode = meta.permissions.unwrap_or(0) & 0o7777;
                let modified_at = meta
                    .modified()
                    .ok()
                    .map(DateTime::<Utc>::from)
                    .unwrap_or_else(|| DateTime::<Utc>::from(UNIX_EPOCH))
                    .to_rfc3339();
                SftpEntry {
                    name: entry.file_name(),
                    path: entry.path(),
                    is_dir,
                    is_symlink,
                    size: meta.len(),
                    permissions: perms,
                    mode,
                    modified_at,
                }
            })
            .collect();

        entries.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });

        Ok(SftpListResult {
            path: resolved,
            entries,
        })
    }

    pub fn list_local_dir(
        &self,
        path: Option<String>,
        default_candidates: &[PathBuf],
    ) -> Result<SftpListResult> {
        let resolved: PathBuf = match path.as_deref().map(str::trim) {
            None | Some("") | Some("~") => resolve_default_local_dir(default_candidates)
                .ok_or_else(|| {
                    PortusError::Sftp("No readable local directory available on this device".into())
                })?,
            Some(p) if p.starts_with("~/") => {
                let home = resolve_default_local_dir(default_candidates).ok_or_else(|| {
                    PortusError::Sftp("No readable local directory available on this device".into())
                })?;
                home.join(p.trim_start_matches("~/"))
            }
            Some(p) => PathBuf::from(p),
        };
        let canonical = std::fs::canonicalize(&resolved).unwrap_or(resolved);
        let read_dir = std::fs::read_dir(&canonical).map_err(|e| {
            PortusError::Sftp(format!(
                "Failed to list local dir '{}': {e}",
                canonical.display()
            ))
        })?;

        let mut entries = Vec::new();
        for item in read_dir {
            let Ok(entry) = item else { continue };
            let name = entry.file_name().to_string_lossy().to_string();
            let entry_path = entry.path();
            let sym_meta = std::fs::symlink_metadata(&entry_path);
            let meta = std::fs::metadata(&entry_path);
            let (is_dir, is_symlink, size, mode, modified_at) = match (&sym_meta, &meta) {
                (Ok(sm), m_res) => {
                    let is_sym = sm.file_type().is_symlink();
                    let target_m = m_res.as_ref().unwrap_or(sm);
                    let mode_bits = local_mode(target_m);
                    let mtime = target_m
                        .modified()
                        .ok()
                        .map(DateTime::<Utc>::from)
                        .unwrap_or_else(|| DateTime::<Utc>::from(UNIX_EPOCH))
                        .to_rfc3339();
                    (
                        target_m.is_dir(),
                        is_sym,
                        target_m.len(),
                        mode_bits & 0o7777,
                        mtime,
                    )
                }
                _ => (
                    false,
                    false,
                    0,
                    0o644,
                    DateTime::<Utc>::from(UNIX_EPOCH).to_rfc3339(),
                ),
            };
            entries.push(SftpEntry {
                name,
                path: entry_path.to_string_lossy().to_string(),
                is_dir,
                is_symlink,
                size,
                permissions: format_mode_string(is_dir, is_symlink, mode),
                mode,
                modified_at,
            });
        }

        entries.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });

        Ok(SftpListResult {
            path: canonical.to_string_lossy().to_string(),
            entries,
        })
    }

    pub async fn read_text(&self, sftp_id: &str, remote_path: &str) -> Result<String> {
        let sess = self.get_session(sftp_id).await?;
        let bytes = sess
            .sftp
            .read(remote_path)
            .await
            .map_err(|e| PortusError::Sftp(format!("Failed to read '{remote_path}': {e}")))?;
        Ok(String::from_utf8_lossy(&bytes).to_string())
    }

    pub async fn write_text(&self, sftp_id: &str, remote_path: &str, content: &str) -> Result<()> {
        let sess = self.get_session(sftp_id).await?;
        let mut file = sess
            .sftp
            .create(remote_path)
            .await
            .map_err(|e| PortusError::Sftp(format!("Failed to open '{remote_path}': {e}")))?;
        file.write_all(content.as_bytes())
            .await
            .map_err(|e| PortusError::Sftp(format!("Failed to write '{remote_path}': {e}")))?;
        file.shutdown()
            .await
            .map_err(|e| PortusError::Sftp(format!("Failed to flush '{remote_path}': {e}")))?;
        Ok(())
    }

    pub async fn mkdir(&self, sftp_id: &str, remote_path: &str) -> Result<()> {
        let sess = self.get_session(sftp_id).await?;
        sess.sftp.create_dir(remote_path).await.map_err(|e| {
            PortusError::Sftp(format!("Failed to create directory '{remote_path}': {e}"))
        })
    }

    pub async fn rename(&self, sftp_id: &str, old_path: &str, new_path: &str) -> Result<()> {
        let sess = self.get_session(sftp_id).await?;
        sess.sftp
            .rename(old_path, new_path)
            .await
            .map_err(|e| PortusError::Sftp(format!("Failed to rename '{old_path}': {e}")))
    }

    pub async fn delete(&self, sftp_id: &str, remote_path: &str, is_dir: bool) -> Result<()> {
        let sess = self.get_session(sftp_id).await?;
        if !is_dir {
            return sess
                .sftp
                .remove_file(remote_path)
                .await
                .map_err(|e| PortusError::Sftp(format!("Failed to delete '{remote_path}': {e}")));
        }

        // Iterative post-order directory removal to avoid recursive async boxing.
        let mut stack: Vec<(String, bool)> = vec![(remote_path.to_string(), false)];
        while let Some((dir_path, expanded)) = stack.pop() {
            if expanded {
                sess.sftp.remove_dir(&dir_path).await.map_err(|e| {
                    PortusError::Sftp(format!("Failed to remove dir '{dir_path}': {e}"))
                })?;
                continue;
            }
            let entries: Vec<(String, bool)> = sess
                .sftp
                .read_dir(&dir_path)
                .await
                .map_err(|e| PortusError::Sftp(format!("Failed to read dir '{dir_path}': {e}")))?
                .map(|e| {
                    (
                        e.path(),
                        e.metadata().is_dir() && !e.metadata().is_symlink(),
                    )
                })
                .collect();

            stack.push((dir_path, true));
            for (child_path, child_is_dir) in entries {
                if child_is_dir {
                    stack.push((child_path, false));
                } else {
                    sess.sftp.remove_file(&child_path).await.map_err(|e| {
                        PortusError::Sftp(format!("Failed to delete '{child_path}': {e}"))
                    })?;
                }
            }
        }
        Ok(())
    }

    pub async fn chmod(&self, sftp_id: &str, remote_path: &str, mode: u32) -> Result<()> {
        let sess = self.get_session(sftp_id).await?;
        let attrs = FileAttributes {
            permissions: Some(mode & 0o7777),
            ..Default::default()
        };
        sess.sftp
            .set_metadata(remote_path, attrs)
            .await
            .map_err(|e| PortusError::Sftp(format!("Failed to chmod '{remote_path}': {e}")))
    }

    pub async fn upload(
        &self,
        app: AppHandle,
        sftp_id: &str,
        transfer_id: &str,
        local_path: &str,
        remote_path: &str,
        resume: bool,
    ) -> Result<()> {
        let sess = self.get_session(sftp_id).await?;
        let local_meta = tokio::fs::metadata(local_path).await.map_err(|e| {
            let err = format!("Failed to stat local path '{local_path}': {e}");
            emit_progress(
                &app,
                transfer_id,
                "upload",
                local_path,
                remote_path,
                0,
                0,
                "error",
                Some(err.clone()),
            );
            PortusError::Sftp(err)
        })?;

        if local_meta.is_dir() {
            return self
                .upload_dir_recursive(&app, &sess, transfer_id, local_path, remote_path)
                .await;
        }

        let mut local_file = tokio::fs::File::open(local_path).await.map_err(|e| {
            let err = format!("Failed to open local file '{local_path}': {e}");
            emit_progress(
                &app,
                transfer_id,
                "upload",
                local_path,
                remote_path,
                0,
                0,
                "error",
                Some(err.clone()),
            );
            PortusError::Sftp(err)
        })?;

        let total_bytes = local_file.metadata().await?.len();
        if let Some(parent) = remote_parent_dir(remote_path) {
            ensure_remote_dir_all(&sess.sftp, &parent).await;
        }
        let mut offset = 0u64;

        if resume {
            if let Ok(remote_meta) = sess.sftp.metadata(remote_path).await {
                let remote_len = remote_meta.len();
                if remote_len > 0 && remote_len < total_bytes {
                    offset = remote_len;
                }
            }
        }

        let mut remote_file = if offset > 0 {
            local_file.seek(SeekFrom::Start(offset)).await?;
            let mut rf = sess
                .sftp
                .open_with_flags(remote_path, OpenFlags::WRITE | OpenFlags::CREATE)
                .await
                .map_err(|e| {
                    let err = format!("Failed to open remote file '{remote_path}': {e}");
                    emit_progress(
                        &app,
                        transfer_id,
                        "upload",
                        local_path,
                        remote_path,
                        offset,
                        total_bytes,
                        "error",
                        Some(err.clone()),
                    );
                    PortusError::Sftp(err)
                })?;
            rf.seek(SeekFrom::Start(offset)).await?;
            rf
        } else {
            sess.sftp.create(remote_path).await.map_err(|e| {
                let err = format!("Failed to create remote file '{remote_path}': {e}");
                emit_progress(
                    &app,
                    transfer_id,
                    "upload",
                    local_path,
                    remote_path,
                    0,
                    total_bytes,
                    "error",
                    Some(err.clone()),
                );
                PortusError::Sftp(err)
            })?
        };

        let mut transferred = offset;
        emit_progress(
            &app,
            transfer_id,
            "upload",
            local_path,
            remote_path,
            transferred,
            total_bytes,
            "running",
            None,
        );

        let mut buf = vec![0u8; CHUNK_SIZE];
        let mut last_emit = Instant::now();

        loop {
            let n = match local_file.read(&mut buf).await {
                Ok(n) => n,
                Err(e) => {
                    let err = format!("Local read failed: {e}");
                    emit_progress(
                        &app,
                        transfer_id,
                        "upload",
                        local_path,
                        remote_path,
                        transferred,
                        total_bytes,
                        "error",
                        Some(err.clone()),
                    );
                    return Err(PortusError::Sftp(err));
                }
            };
            if n == 0 {
                break;
            }
            if let Err(e) = remote_file.write_all(&buf[..n]).await {
                let err = format!("Remote write failed: {e}");
                emit_progress(
                    &app,
                    transfer_id,
                    "upload",
                    local_path,
                    remote_path,
                    transferred,
                    total_bytes,
                    "error",
                    Some(err.clone()),
                );
                return Err(PortusError::Sftp(err));
            }
            transferred += n as u64;
            if last_emit.elapsed().as_millis() >= 80 {
                emit_progress(
                    &app,
                    transfer_id,
                    "upload",
                    local_path,
                    remote_path,
                    transferred,
                    total_bytes,
                    "running",
                    None,
                );
                last_emit = Instant::now();
            }
        }

        remote_file
            .shutdown()
            .await
            .map_err(|e| PortusError::Sftp(format!("Failed to finalize upload: {e}")))?;

        emit_progress(
            &app,
            transfer_id,
            "upload",
            local_path,
            remote_path,
            transferred,
            total_bytes,
            "completed",
            None,
        );
        Ok(())
    }

    async fn upload_dir_recursive(
        &self,
        app: &AppHandle,
        sess: &ActiveSftpSession,
        transfer_id: &str,
        local_root: &str,
        remote_root: &str,
    ) -> Result<()> {
        let (subdirs, files, total_bytes) =
            collect_local_dir_entries(std::path::Path::new(local_root)).inspect_err(|e| {
                emit_progress(
                    app,
                    transfer_id,
                    "upload",
                    local_root,
                    remote_root,
                    0,
                    0,
                    "error",
                    Some(e.to_string()),
                );
            })?;

        emit_progress(
            app,
            transfer_id,
            "upload",
            local_root,
            remote_root,
            0,
            total_bytes,
            "running",
            None,
        );

        let clean_remote_root = if remote_root == "/" {
            "/".to_string()
        } else {
            remote_root.trim_end_matches('/').to_string()
        };
        ensure_remote_dir_all(&sess.sftp, &clean_remote_root).await;
        for rel_dir in subdirs {
            let target_dir = join_remote_posix(&clean_remote_root, &rel_dir);
            ensure_remote_dir_all(&sess.sftp, &target_dir).await;
        }

        let mut transferred = 0u64;
        let mut buf = vec![0u8; CHUNK_SIZE];
        let mut last_emit = Instant::now();

        for (local_file_path, rel_path, _) in files {
            let remote_file_path = join_remote_posix(&clean_remote_root, &rel_path);
            if let Some(parent) = remote_parent_dir(&remote_file_path) {
                ensure_remote_dir_all(&sess.sftp, &parent).await;
            }
            let mut local_file = tokio::fs::File::open(&local_file_path).await.map_err(|e| {
                let err = format!("Failed to open '{}': {e}", local_file_path.display());
                emit_progress(
                    app,
                    transfer_id,
                    "upload",
                    local_root,
                    remote_root,
                    transferred,
                    total_bytes,
                    "error",
                    Some(err.clone()),
                );
                PortusError::Sftp(err)
            })?;
            let mut remote_file = sess.sftp.create(&remote_file_path).await.map_err(|e| {
                let err = format!("Failed to create '{remote_file_path}': {e}");
                emit_progress(
                    app,
                    transfer_id,
                    "upload",
                    local_root,
                    remote_root,
                    transferred,
                    total_bytes,
                    "error",
                    Some(err.clone()),
                );
                PortusError::Sftp(err)
            })?;

            loop {
                let n = local_file.read(&mut buf).await.map_err(|e| {
                    let err = format!("Local read failed: {e}");
                    emit_progress(
                        app,
                        transfer_id,
                        "upload",
                        local_root,
                        remote_root,
                        transferred,
                        total_bytes,
                        "error",
                        Some(err.clone()),
                    );
                    PortusError::Sftp(err)
                })?;
                if n == 0 {
                    break;
                }
                remote_file.write_all(&buf[..n]).await.map_err(|e| {
                    let err = format!("Remote write failed: {e}");
                    emit_progress(
                        app,
                        transfer_id,
                        "upload",
                        local_root,
                        remote_root,
                        transferred,
                        total_bytes,
                        "error",
                        Some(err.clone()),
                    );
                    PortusError::Sftp(err)
                })?;
                transferred += n as u64;
                if last_emit.elapsed().as_millis() >= 80 {
                    emit_progress(
                        app,
                        transfer_id,
                        "upload",
                        local_root,
                        remote_root,
                        transferred,
                        total_bytes,
                        "running",
                        None,
                    );
                    last_emit = Instant::now();
                }
            }
            remote_file.shutdown().await.map_err(|e| {
                let err = format!("Failed to finalize '{remote_file_path}': {e}");
                emit_progress(
                    app,
                    transfer_id,
                    "upload",
                    local_root,
                    remote_root,
                    transferred,
                    total_bytes,
                    "error",
                    Some(err.clone()),
                );
                PortusError::Sftp(err)
            })?;
        }

        emit_progress(
            app,
            transfer_id,
            "upload",
            local_root,
            remote_root,
            transferred,
            total_bytes.max(transferred),
            "completed",
            None,
        );
        Ok(())
    }

    pub async fn download(
        &self,
        app: AppHandle,
        sftp_id: &str,
        transfer_id: &str,
        remote_path: &str,
        local_path: &str,
        resume: bool,
    ) -> Result<()> {
        let sess = self.get_session(sftp_id).await?;
        let remote_meta = sess.sftp.metadata(remote_path).await.map_err(|e| {
            let err = format!("Failed to stat remote file '{remote_path}': {e}");
            emit_progress(
                &app,
                transfer_id,
                "download",
                local_path,
                remote_path,
                0,
                0,
                "error",
                Some(err.clone()),
            );
            PortusError::Sftp(err)
        })?;
        if remote_meta.is_dir() {
            return self
                .download_dir_recursive(&app, &sess, transfer_id, remote_path, local_path)
                .await;
        }
        let total_bytes = remote_meta.len();

        let mut offset = 0u64;
        if resume {
            if let Ok(local_meta) = tokio::fs::metadata(local_path).await {
                let local_len = local_meta.len();
                if local_len > 0 && local_len < total_bytes {
                    offset = local_len;
                }
            }
        }

        if let Some(parent) = std::path::Path::new(local_path).parent() {
            let _ = tokio::fs::create_dir_all(parent).await;
        }

        let mut remote_file = sess.sftp.open(remote_path).await.map_err(|e| {
            let err = format!("Failed to open remote file '{remote_path}': {e}");
            emit_progress(
                &app,
                transfer_id,
                "download",
                local_path,
                remote_path,
                offset,
                total_bytes,
                "error",
                Some(err.clone()),
            );
            PortusError::Sftp(err)
        })?;

        let mut local_file = if offset > 0 {
            remote_file.seek(SeekFrom::Start(offset)).await?;
            let mut lf = tokio::fs::OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(false)
                .open(local_path)
                .await?;
            lf.seek(SeekFrom::Start(offset)).await?;
            lf
        } else {
            tokio::fs::File::create(local_path).await?
        };

        let mut transferred = offset;
        emit_progress(
            &app,
            transfer_id,
            "download",
            local_path,
            remote_path,
            transferred,
            total_bytes,
            "running",
            None,
        );

        let mut buf = vec![0u8; CHUNK_SIZE];
        let mut last_emit = Instant::now();

        loop {
            let n = match remote_file.read(&mut buf).await {
                Ok(n) => n,
                Err(e) => {
                    let err = format!("Remote read failed: {e}");
                    emit_progress(
                        &app,
                        transfer_id,
                        "download",
                        local_path,
                        remote_path,
                        transferred,
                        total_bytes,
                        "error",
                        Some(err.clone()),
                    );
                    return Err(PortusError::Sftp(err));
                }
            };
            if n == 0 {
                break;
            }
            if let Err(e) = local_file.write_all(&buf[..n]).await {
                let err = format!("Local write failed: {e}");
                emit_progress(
                    &app,
                    transfer_id,
                    "download",
                    local_path,
                    remote_path,
                    transferred,
                    total_bytes,
                    "error",
                    Some(err.clone()),
                );
                return Err(PortusError::Sftp(err));
            }
            transferred += n as u64;
            if last_emit.elapsed().as_millis() >= 80 {
                emit_progress(
                    &app,
                    transfer_id,
                    "download",
                    local_path,
                    remote_path,
                    transferred,
                    total_bytes,
                    "running",
                    None,
                );
                last_emit = Instant::now();
            }
        }

        local_file.flush().await?;
        let _ = remote_file.close().await;

        emit_progress(
            &app,
            transfer_id,
            "download",
            local_path,
            remote_path,
            transferred,
            total_bytes,
            "completed",
            None,
        );
        Ok(())
    }

    async fn download_dir_recursive(
        &self,
        app: &AppHandle,
        sess: &ActiveSftpSession,
        transfer_id: &str,
        remote_root: &str,
        local_root: &str,
    ) -> Result<()> {
        let mut subdirs: Vec<String> = Vec::new();
        let mut files: Vec<(String, String, u64)> = Vec::new();
        let mut total_bytes = 0u64;
        let mut stack: Vec<(String, String)> = vec![(remote_root.to_string(), String::new())];

        while let Some((cur_remote, cur_rel)) = stack.pop() {
            let rd = sess.sftp.read_dir(&cur_remote).await.map_err(|e| {
                let err = format!("Failed to read remote dir '{cur_remote}': {e}");
                emit_progress(
                    app,
                    transfer_id,
                    "download",
                    local_root,
                    remote_root,
                    0,
                    0,
                    "error",
                    Some(err.clone()),
                );
                PortusError::Sftp(err)
            })?;

            for entry in rd {
                let name = entry.file_name();
                if name == "." || name == ".." {
                    continue;
                }
                let meta = entry.metadata();
                if meta.is_symlink() {
                    continue;
                }
                let child_remote = entry.path();
                let child_rel = if cur_rel.is_empty() {
                    name
                } else {
                    format!("{cur_rel}/{name}")
                };
                if meta.is_dir() {
                    subdirs.push(child_rel.clone());
                    stack.push((child_remote, child_rel));
                } else {
                    let size = meta.len();
                    total_bytes += size;
                    files.push((child_remote, child_rel, size));
                }
            }
        }

        emit_progress(
            app,
            transfer_id,
            "download",
            local_root,
            remote_root,
            0,
            total_bytes,
            "running",
            None,
        );

        let local_root_path = std::path::Path::new(local_root);
        tokio::fs::create_dir_all(local_root_path)
            .await
            .map_err(|e| {
                let err = format!("Failed to create local dir '{local_root}': {e}");
                emit_progress(
                    app,
                    transfer_id,
                    "download",
                    local_root,
                    remote_root,
                    0,
                    total_bytes,
                    "error",
                    Some(err.clone()),
                );
                PortusError::Sftp(err)
            })?;
        for rel_dir in subdirs {
            let mut target = local_root_path.to_path_buf();
            for seg in rel_dir.split('/').filter(|s| !s.is_empty() && *s != "..") {
                target.push(seg);
            }
            let _ = tokio::fs::create_dir_all(&target).await;
        }

        let mut transferred = 0u64;
        let mut buf = vec![0u8; CHUNK_SIZE];
        let mut last_emit = Instant::now();

        for (remote_file_path, rel_path, _) in files {
            let mut target = local_root_path.to_path_buf();
            for seg in rel_path.split('/').filter(|s| !s.is_empty() && *s != "..") {
                target.push(seg);
            }
            if let Some(parent) = target.parent() {
                let _ = tokio::fs::create_dir_all(parent).await;
            }
            let mut remote_file = sess.sftp.open(&remote_file_path).await.map_err(|e| {
                let err = format!("Failed to open remote file '{remote_file_path}': {e}");
                emit_progress(
                    app,
                    transfer_id,
                    "download",
                    local_root,
                    remote_root,
                    transferred,
                    total_bytes,
                    "error",
                    Some(err.clone()),
                );
                PortusError::Sftp(err)
            })?;
            let mut local_file = tokio::fs::File::create(&target).await.map_err(|e| {
                let err = format!("Failed to create local file '{}': {e}", target.display());
                emit_progress(
                    app,
                    transfer_id,
                    "download",
                    local_root,
                    remote_root,
                    transferred,
                    total_bytes,
                    "error",
                    Some(err.clone()),
                );
                PortusError::Sftp(err)
            })?;

            loop {
                let n = remote_file.read(&mut buf).await.map_err(|e| {
                    let err = format!("Remote read failed: {e}");
                    emit_progress(
                        app,
                        transfer_id,
                        "download",
                        local_root,
                        remote_root,
                        transferred,
                        total_bytes,
                        "error",
                        Some(err.clone()),
                    );
                    PortusError::Sftp(err)
                })?;
                if n == 0 {
                    break;
                }
                local_file.write_all(&buf[..n]).await.map_err(|e| {
                    let err = format!("Local write failed: {e}");
                    emit_progress(
                        app,
                        transfer_id,
                        "download",
                        local_root,
                        remote_root,
                        transferred,
                        total_bytes,
                        "error",
                        Some(err.clone()),
                    );
                    PortusError::Sftp(err)
                })?;
                transferred += n as u64;
                if last_emit.elapsed().as_millis() >= 80 {
                    emit_progress(
                        app,
                        transfer_id,
                        "download",
                        local_root,
                        remote_root,
                        transferred,
                        total_bytes,
                        "running",
                        None,
                    );
                    last_emit = Instant::now();
                }
            }
            local_file.flush().await?;
            let _ = remote_file.close().await;
        }

        emit_progress(
            app,
            transfer_id,
            "download",
            local_root,
            remote_root,
            transferred,
            total_bytes.max(transferred),
            "completed",
            None,
        );
        Ok(())
    }

    async fn get_stream_upload(&self, transfer_id: &str) -> Result<Arc<Mutex<ActiveStreamUpload>>> {
        self.stream_uploads
            .lock()
            .await
            .get(transfer_id)
            .cloned()
            .ok_or_else(|| {
                PortusError::NotFound(format!("Upload stream '{transfer_id}' not found"))
            })
    }

    async fn take_stream_upload(
        &self,
        transfer_id: &str,
    ) -> Result<Arc<Mutex<ActiveStreamUpload>>> {
        self.stream_uploads
            .lock()
            .await
            .remove(transfer_id)
            .ok_or_else(|| {
                PortusError::NotFound(format!("Upload stream '{transfer_id}' not found"))
            })
    }

    pub async fn upload_stream_start(
        &self,
        app: AppHandle,
        sftp_id: &str,
        transfer_id: &str,
        local_name: &str,
        remote_path: &str,
        total_bytes: u64,
    ) -> Result<()> {
        let sess = self.get_session(sftp_id).await?;
        if let Some(parent) = remote_parent_dir(remote_path) {
            ensure_remote_dir_all(&sess.sftp, &parent).await;
        }
        let file = sess.sftp.create(remote_path).await.map_err(|e| {
            let err = format!("Failed to create remote file '{remote_path}': {e}");
            emit_progress(
                &app,
                transfer_id,
                "upload",
                local_name,
                remote_path,
                0,
                total_bytes,
                "error",
                Some(err.clone()),
            );
            PortusError::Sftp(err)
        })?;

        self.stream_uploads.lock().await.insert(
            transfer_id.to_string(),
            Arc::new(Mutex::new(ActiveStreamUpload {
                sftp_id: sftp_id.to_string(),
                file,
                local_name: local_name.to_string(),
                remote_path: remote_path.to_string(),
                bytes_transferred: 0,
                total_bytes,
                last_emit: Instant::now(),
            })),
        );

        emit_progress(
            &app,
            transfer_id,
            "upload",
            local_name,
            remote_path,
            0,
            total_bytes,
            "running",
            None,
        );
        Ok(())
    }

    pub async fn upload_stream_chunk(
        &self,
        app: AppHandle,
        transfer_id: &str,
        data_base64: &str,
    ) -> Result<u64> {
        let entry = self.get_stream_upload(transfer_id).await?;
        let bytes = BASE64
            .decode(data_base64)
            .map_err(|e| PortusError::Sftp(format!("Invalid upload chunk encoding: {e}")))?;

        let mut guard = entry.lock().await;
        if let Err(e) = guard.file.write_all(&bytes).await {
            let err = format!("Remote write failed: {e}");
            let local_name = guard.local_name.clone();
            let remote_path = guard.remote_path.clone();
            let transferred = guard.bytes_transferred;
            let total_bytes = guard.total_bytes;
            drop(guard);
            let _ = self.stream_uploads.lock().await.remove(transfer_id);
            emit_progress(
                &app,
                transfer_id,
                "upload",
                &local_name,
                &remote_path,
                transferred,
                total_bytes,
                "error",
                Some(err.clone()),
            );
            return Err(PortusError::Sftp(err));
        }

        guard.bytes_transferred += bytes.len() as u64;
        if guard.last_emit.elapsed().as_millis() >= 80
            || (guard.total_bytes > 0 && guard.bytes_transferred >= guard.total_bytes)
        {
            emit_progress(
                &app,
                transfer_id,
                "upload",
                &guard.local_name,
                &guard.remote_path,
                guard.bytes_transferred,
                guard.total_bytes,
                "running",
                None,
            );
            guard.last_emit = Instant::now();
        }
        Ok(guard.bytes_transferred)
    }

    pub async fn upload_stream_finish(
        &self,
        app: AppHandle,
        transfer_id: &str,
        cancel: bool,
    ) -> Result<()> {
        let entry = self.take_stream_upload(transfer_id).await?;
        let mut guard = entry.lock().await;
        let local_name = guard.local_name.clone();
        let remote_path = guard.remote_path.clone();
        let transferred = guard.bytes_transferred;
        let total_bytes = guard.total_bytes.max(transferred);

        if cancel {
            emit_progress(
                &app,
                transfer_id,
                "upload",
                &local_name,
                &remote_path,
                transferred,
                total_bytes,
                "error",
                Some("Upload cancelled".to_string()),
            );
            return Ok(());
        }

        if let Err(e) = guard.file.shutdown().await {
            let err = format!("Failed to finalize upload: {e}");
            emit_progress(
                &app,
                transfer_id,
                "upload",
                &local_name,
                &remote_path,
                transferred,
                total_bytes,
                "error",
                Some(err.clone()),
            );
            return Err(PortusError::Sftp(err));
        }

        emit_progress(
            &app,
            transfer_id,
            "upload",
            &local_name,
            &remote_path,
            transferred,
            total_bytes,
            "completed",
            None,
        );
        Ok(())
    }
}

#[allow(clippy::too_many_arguments)]
fn emit_progress(
    app: &AppHandle,
    transfer_id: &str,
    direction: &str,
    local_path: &str,
    remote_path: &str,
    bytes_transferred: u64,
    total_bytes: u64,
    status: &str,
    error: Option<String>,
) {
    let _ = app.emit(
        "sftp:progress",
        SftpProgressEvent {
            transfer_id: transfer_id.to_string(),
            direction: direction.to_string(),
            local_path: local_path.to_string(),
            remote_path: remote_path.to_string(),
            bytes_transferred,
            total_bytes,
            status: status.to_string(),
            error,
        },
    );
}

fn local_mode(meta: &std::fs::Metadata) -> u32 {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode()
    }
    #[cfg(not(unix))]
    {
        if meta.permissions().readonly() {
            0o444
        } else if meta.is_dir() {
            0o755
        } else {
            0o644
        }
    }
}

fn format_mode_string(is_dir: bool, is_symlink: bool, mode: u32) -> String {
    let kind = if is_dir {
        'd'
    } else if is_symlink {
        'l'
    } else {
        '-'
    };
    let bit = |mask: u32, ch: char| if mode & mask != 0 { ch } else { '-' };
    format!(
        "{kind}{}{}{}{}{}{}{}{}{}",
        bit(0o400, 'r'),
        bit(0o200, 'w'),
        bit(0o100, 'x'),
        bit(0o040, 'r'),
        bit(0o020, 'w'),
        bit(0o010, 'x'),
        bit(0o004, 'r'),
        bit(0o002, 'w'),
        bit(0o001, 'x')
    )
}

fn resolve_default_local_dir(candidates: &[PathBuf]) -> Option<PathBuf> {
    for candidate in candidates {
        if candidate.as_os_str().is_empty() {
            continue;
        }
        if candidate
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n == "sftp_files")
            && !candidate.exists()
        {
            let _ = std::fs::create_dir_all(candidate);
        }
        if std::fs::read_dir(candidate).is_ok() {
            return Some(candidate.clone());
        }
    }
    None
}

fn remote_parent_dir(remote_path: &str) -> Option<String> {
    let trimmed = remote_path.trim_end_matches('/');
    let idx = trimmed.rfind('/')?;
    if idx == 0 {
        return None;
    }
    Some(trimmed[..idx].to_string())
}

fn remote_parent_dirs(remote_dir: &str) -> Vec<String> {
    let clean = remote_dir.trim();
    if clean.is_empty() || clean == "/" {
        return Vec::new();
    }
    let absolute = clean.starts_with('/');
    let mut current = String::new();
    let mut out = Vec::new();
    for seg in clean.split('/').filter(|s| !s.is_empty()) {
        if current.is_empty() {
            if absolute {
                current = format!("/{seg}");
            } else {
                current = seg.to_string();
            }
        } else {
            current = format!("{current}/{seg}");
        }
        out.push(current.clone());
    }
    out
}

fn join_remote_posix(base: &str, rel: &str) -> String {
    let clean_rel = rel.trim_start_matches('/');
    if base.is_empty() || base == "/" {
        format!("/{clean_rel}")
    } else {
        format!("{}/{clean_rel}", base.trim_end_matches('/'))
    }
}

async fn ensure_remote_dir_all(sftp: &SftpSession, remote_dir: &str) {
    for prefix in remote_parent_dirs(remote_dir) {
        let _ = sftp.create_dir(&prefix).await;
    }
}

type LocalDirWalk = (Vec<String>, Vec<(PathBuf, String, u64)>, u64);

fn collect_local_dir_entries(root: &std::path::Path) -> Result<LocalDirWalk> {
    let mut subdirs: Vec<String> = Vec::new();
    let mut files: Vec<(PathBuf, String, u64)> = Vec::new();
    let mut total_bytes = 0u64;
    let mut stack: Vec<(PathBuf, String)> = vec![(root.to_path_buf(), String::new())];

    while let Some((cur_dir, cur_rel)) = stack.pop() {
        let rd = std::fs::read_dir(&cur_dir).map_err(|e| {
            PortusError::Sftp(format!(
                "Failed to read local dir '{}': {e}",
                cur_dir.display()
            ))
        })?;
        let mut children: Vec<_> = rd.filter_map(|e| e.ok()).collect();
        children.sort_by_key(|e| e.file_name());
        for entry in children {
            let path = entry.path();
            let sym_meta = std::fs::symlink_metadata(&path).map_err(|e| {
                PortusError::Sftp(format!("Failed to stat '{}': {e}", path.display()))
            })?;
            if sym_meta.file_type().is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let rel = if cur_rel.is_empty() {
                name
            } else {
                format!("{cur_rel}/{name}")
            };
            if sym_meta.is_dir() {
                subdirs.push(rel.clone());
                stack.push((path, rel));
            } else if sym_meta.is_file() {
                let len = sym_meta.len();
                total_bytes += len;
                files.push((path, rel, len));
            }
        }
    }

    Ok((subdirs, files, total_bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_test_root(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "portus_sftp_test_{label}_{}_{}",
            std::process::id(),
            Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).expect("create test root");
        dir
    }

    #[test]
    fn list_local_dir_falls_back_to_auto_created_sftp_files_dir() {
        let root = temp_test_root("fallback");
        let missing = root.join("missing_docs");
        let sftp_files = root.join("app_data").join("sftp_files");
        let mgr = SftpManager::default();

        let candidates = vec![missing, sftp_files.clone()];
        let res = mgr
            .list_local_dir(None, &candidates)
            .expect("should resolve readable sftp_files fallback");
        let canonical = std::fs::canonicalize(&sftp_files).unwrap_or(sftp_files);
        assert_eq!(res.path, canonical.to_string_lossy());
        assert_ne!(res.path, "/");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn list_local_dir_resolves_tilde_relative_to_readable_candidate() {
        let root = temp_test_root("tilde");
        let nested = root.join("nested");
        std::fs::create_dir_all(&nested).expect("create nested");
        std::fs::write(nested.join("hello.txt"), b"hi").expect("write sample file");

        let mgr = SftpManager::default();
        let res = mgr
            .list_local_dir(Some("~/nested".into()), std::slice::from_ref(&root))
            .expect("should resolve ~/nested");
        assert!(res.entries.iter().any(|e| e.name == "hello.txt"));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn list_local_dir_returns_error_when_no_candidate_is_readable() {
        let root = temp_test_root("unreadable");
        let missing = root.join("does_not_exist");
        let mgr = SftpManager::default();

        let err = mgr
            .list_local_dir(None, &[missing])
            .expect_err("should fail without falling back to '/'");
        let msg = err.to_string();
        assert!(
            msg.contains("No readable local directory"),
            "unexpected error: {msg}"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn remote_parent_dirs_and_collect_local_dir_entries_work() {
        assert_eq!(
            remote_parent_dirs("/home/user/a/b"),
            vec!["/home", "/home/user", "/home/user/a", "/home/user/a/b"]
        );
        assert_eq!(remote_parent_dirs("/"), Vec::<String>::new());
        assert_eq!(remote_parent_dir("/a/b/c.txt"), Some("/a/b".to_string()));
        assert_eq!(remote_parent_dir("/c.txt"), None);
        assert_eq!(join_remote_posix("/root", "sub/f.txt"), "/root/sub/f.txt");
        assert_eq!(join_remote_posix("/", "sub/f.txt"), "/sub/f.txt");

        let root = temp_test_root("collect_dir");
        std::fs::create_dir_all(root.join("nested/deep")).unwrap();
        std::fs::create_dir_all(root.join("empty_dir")).unwrap();
        std::fs::write(root.join("top.txt"), b"hello").unwrap();
        std::fs::write(root.join("nested/deep/inner.bin"), b"1234567").unwrap();

        let (subdirs, files, total_bytes) = collect_local_dir_entries(&root).unwrap();
        assert!(subdirs.contains(&"empty_dir".to_string()));
        assert!(subdirs.contains(&"nested".to_string()));
        assert!(subdirs.contains(&"nested/deep".to_string()));
        let rel_files: Vec<String> = files.iter().map(|(_, rel, _)| rel.clone()).collect();
        assert!(rel_files.contains(&"top.txt".to_string()));
        assert!(rel_files.contains(&"nested/deep/inner.bin".to_string()));
        assert_eq!(total_bytes, 12);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn stream_upload_lookup_returns_not_found_for_unknown_transfer_id() {
        let mgr = SftpManager::default();
        assert!(matches!(
            mgr.get_stream_upload("missing-id").await,
            Err(PortusError::NotFound(_))
        ));
        assert!(matches!(
            mgr.take_stream_upload("missing-id").await,
            Err(PortusError::NotFound(_))
        ));
        // Closing a non-existent session should succeed cleanly even with empty stream_uploads.
        mgr.close("non-existent-sftp").await.expect("close ok");
    }
}
