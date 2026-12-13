use tauri::AppHandle;

use crate::{
    error::Result,
    models::{AppSettings, UpdateInfo},
};

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn resolve_endpoints(
    server_url: Option<String>,
    settings: &AppSettings,
) -> Option<Vec<reqwest::Url>> {
    let raw = server_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            let s = settings.custom_updater_url.trim();
            if s.is_empty() {
                None
            } else {
                Some(s)
            }
        })?;

    let template = if raw.contains("{{target}}") || raw.ends_with(".json") {
        raw.to_string()
    } else {
        format!(
            "{}/api/v1/updates/{{{{target}}}}/{{{{arch}}}}/{{{{current_version}}}}",
            raw.trim_end_matches('/')
        )
    };

    reqwest::Url::parse(&template).ok().map(|u| vec![u])
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub async fn check_for_updates(
    app: &AppHandle,
    server_url: Option<String>,
    settings: &AppSettings,
) -> Result<UpdateInfo> {
    use tauri_plugin_updater::UpdaterExt;

    use crate::error::PortusError;

    let current_version = app.package_info().version.to_string();
    let updater = match resolve_endpoints(server_url, settings) {
        Some(endpoints) => app
            .updater_builder()
            .endpoints(endpoints)
            .map_err(|e| PortusError::Updater(format!("Invalid updater endpoint: {e}")))?
            .build()
            .map_err(|e| PortusError::Updater(format!("Failed to build updater: {e}")))?,
        None => app
            .updater()
            .map_err(|e| PortusError::Updater(format!("Failed to initialize updater: {e}")))?,
    };

    match updater
        .check()
        .await
        .map_err(|e| PortusError::Updater(format!("Update check failed: {e}")))?
    {
        Some(update) => Ok(UpdateInfo {
            supported: true,
            available: true,
            current_version: Some(update.current_version),
            version: Some(update.version),
            notes: update.body,
            pub_date: update.date.map(|d| d.to_string()),
            url: Some(update.download_url.to_string()),
        }),
        None => Ok(UpdateInfo {
            supported: true,
            available: false,
            current_version: Some(current_version),
            version: None,
            notes: None,
            pub_date: None,
            url: None,
        }),
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub async fn download_and_install(
    app: &AppHandle,
    server_url: Option<String>,
    settings: &AppSettings,
) -> Result<()> {
    use std::sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    };

    use tauri::Emitter;
    use tauri_plugin_updater::UpdaterExt;

    use crate::{error::PortusError, models::UpdaterProgressEvent};

    let updater = match resolve_endpoints(server_url, settings) {
        Some(endpoints) => app
            .updater_builder()
            .endpoints(endpoints)
            .map_err(|e| PortusError::Updater(format!("Invalid updater endpoint: {e}")))?
            .build()
            .map_err(|e| PortusError::Updater(format!("Failed to build updater: {e}")))?,
        None => app
            .updater()
            .map_err(|e| PortusError::Updater(format!("Failed to initialize updater: {e}")))?,
    };

    let update = updater
        .check()
        .await
        .map_err(|e| PortusError::Updater(format!("Update check failed: {e}")))?
        .ok_or_else(|| PortusError::Updater("No update available to install".into()))?;

    let downloaded = Arc::new(AtomicU64::new(0));
    let total_ref = Arc::new(AtomicU64::new(0));

    let app_chunk = app.clone();
    let dl_chunk = downloaded.clone();
    let tot_chunk = total_ref.clone();

    let app_done = app.clone();
    let dl_done = downloaded.clone();
    let tot_done = total_ref.clone();

    let res = update
        .download_and_install(
            move |chunk_len, total| {
                let bytes =
                    dl_chunk.fetch_add(chunk_len as u64, Ordering::Relaxed) + chunk_len as u64;
                if let Some(t) = total {
                    tot_chunk.store(t, Ordering::Relaxed);
                }
                let _ = app_chunk.emit(
                    "updater:progress",
                    UpdaterProgressEvent {
                        downloaded: bytes,
                        total,
                        status: "downloading".to_string(),
                        error: None,
                    },
                );
            },
            move || {
                let bytes = dl_done.load(Ordering::Relaxed);
                let tot = tot_done.load(Ordering::Relaxed);
                let _ = app_done.emit(
                    "updater:progress",
                    UpdaterProgressEvent {
                        downloaded: bytes,
                        total: if tot > 0 { Some(tot) } else { Some(bytes) },
                        status: "ready".to_string(),
                        error: None,
                    },
                );
            },
        )
        .await;

    if let Err(e) = res {
        let msg = format!("Update download/install failed: {e}");
        let _ = app.emit(
            "updater:progress",
            UpdaterProgressEvent {
                downloaded: downloaded.load(Ordering::Relaxed),
                total: None,
                status: "error".to_string(),
                error: Some(msg.clone()),
            },
        );
        return Err(PortusError::Updater(msg));
    }

    Ok(())
}

#[cfg(any(target_os = "android", target_os = "ios"))]
pub async fn check_for_updates(
    app: &AppHandle,
    _server_url: Option<String>,
    _settings: &AppSettings,
) -> Result<UpdateInfo> {
    Ok(UpdateInfo {
        supported: false,
        available: false,
        current_version: Some(app.package_info().version.to_string()),
        version: None,
        notes: None,
        pub_date: None,
        url: None,
    })
}

#[cfg(any(target_os = "android", target_os = "ios"))]
pub async fn download_and_install(
    _app: &AppHandle,
    _server_url: Option<String>,
    _settings: &AppSettings,
) -> Result<()> {
    Err(crate::error::PortusError::Unsupported(
        "In-app updater is not supported on mobile platforms.".to_string(),
    ))
}
