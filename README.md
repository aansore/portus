# Portus

English | [Chinese](README_ZH.md)

**Portus** is a self-hosted, zero-knowledge end-to-end encrypted (E2EE) cross-platform SSH, Mosh, SFTP, and port-forwarding client designed as an open-source alternative to Termius.

Built with **Tauri v2**, **Rust**, **React 18 + xterm.js**, and a lightweight **Go 1.24** self-hosted sync, Web UI & updater server, Portus keeps your credentials encrypted locally with **SQLCipher** and **AES-256-GCM** while synchronizing hosts, keys, snippets, and tunnel rules across **Web, Linux, Windows, macOS, Android, and iOS**.

---

## Architecture

```mermaid
flowchart TB
    subgraph NativeClient["Portus Native Client (Desktop & Mobile - Tauri v2)"]
        UI["React 18 + TypeScript + TailwindCSS + Zustand"]
        XTerm["xterm.js Workspace (WebGL / Canvas, Split Panes, Broadcast, Virtual Keys)"]
        IPC["Tauri v2 IPC (invoke commands & streaming events)"]

        subgraph RustCore["Rust Core Engine (portus_lib)"]
            Crypto["Crypto (Argon2id, HKDF-SHA256, AES-256-GCM, Ed25519)"]
            Vault["SQLCipher Encrypted Local Vault & ~/.ssh/config Parser"]
            Net["SSH / ProxyJump / HTTP & SOCKS5 (russh), SFTP (russh-sftp), Tunnels (-L/-R/-D)"]
            Local["Local PTY (portable-pty, desktop) & Mosh Bootstrapper"]
            SyncClient["E2EE Sync Client & Self-Hosted Updater"]
        end
    end

    subgraph WebClient["Portus Web Client (Served from Docker Image at /)"]
        WebUI["React SPA + @noble Argon2id / HKDF / AES-256-GCM (7d HttpOnly Cookie & Idle Lock)"]
    end

    subgraph Server["Self-Hosted Portus Server (Docker / Go 1.24)"]
        Proxy["External Reverse Proxy (e.g., Caddy 2 / Nginx with TLS)"]
        API["Fiber v2 API (Auth, Admin CRUD, Sync, WebSSH/SFTP Gateway, Updater, Static SPA)"]
        DB["SQLite (WAL, pure-Go) or PostgreSQL 16 (pgx/v5)"]
        GH["GitHub Releases (latest.json & signed installers)"]
    end

    UI --> XTerm
    UI --> IPC
    XTerm --> IPC
    IPC --> RustCore
    Crypto --> Vault
    Vault --> SyncClient
    SyncClient -- "HTTPS REST & WSS (Ciphertext Only)" --> Proxy
    SyncClient -- "Update Check / Download" --> Proxy
    WebUI -- "HTTPS REST, Admin API, Sync WS & WebSSH/SFTP WS" --> Proxy
    Proxy --> API
    API --> DB
    API -. "Cached Metadata / Proxy Stream" .-> GH
```

### Zero-Knowledge & Private Access Security Model
1. **Master Key Derivation**: On unlock or Web sign-in, the client derives a master key from your master password and per-account salt using **Argon2id** (native Rust or pure-JS `@noble/hashes` in the browser so it works over both HTTPS and plain LAN HTTP).
2. **Key Separation (`HKDF-SHA256`)**: The master key is split into independent keys:
   - `db_key` — unlocks the local **SQLCipher** database (native clients).
   - `sync_enc_key` — encrypts/decrypts synced vault payloads client-side with **AES-256-GCM** + AAD before upload.
   - `auth_verifier` — sent to the server during login/creation (the server hashes it again with Argon2id; it never stores your master password or vault decryption keys).
3. **Closed Public Registration & Admin Control**: Public self-registration is **disabled by default** (`ALLOW_PUBLIC_REGISTRATION=false`) to keep private deployments invite-only. Administrators create/manage accounts, assign roles (`admin` / `user`), reset passwords, and disable users or revoke/delete devices in real time.
4. **Device Management, Session Persistence & Revocation**:
   - **Web App**: Supports an `HttpOnly` refresh cookie valid up to **7 days** across page reloads plus configurable inactivity lock timeout (requiring only the Master Password to re-unlock inside the 7-day window, and full sign-in after 7 days).
   - **Desktop & Mobile**: Access & refresh tokens use a **30-day (`720h`) sliding inactivity timeout** — actively used clients stay signed in, while devices inactive for over 30 days require re-authentication. Also supports configurable auto-lock timeout across app restarts (including Never Lock or Lock on Exit) and permanently persists the Sync Server URL.
   - **Single Session per Device Name & Instant Revocation**: Each account keeps at most one active record per normalized device name in **Authorized Devices**; re-signing in from the same device name refreshes that entry and immediately invalidates older tokens/WebSockets. Revoking a device or disabling a user also terminates active sessions immediately, and revoked entries can be permanently deleted.

---

## Feature Matrix vs. Termius

| Capability | Portus | Termius |
| :--- | :--- | :--- |
| **Licensing & Hosting** | Open-source, self-hosted Go server (SQLite or PostgreSQL) | Proprietary SaaS cloud sync (paid tiers) |
| **Bundled Web App** | Included in Docker image at `/` (WebSocket SSH terminal, SFTP, Snippets, Keys, Admin) | Paid / Cloud web client |
| **Access Control** | Private-first: closed public registration + Admin User/Device Management UI | Team plans |
| **Vault Encryption & Sync** | Local SQLCipher + client-side AES-256-GCM E2EE sync with debounced push & WebSocket live sync | Cloud E2EE sync (proprietary) |
| **Remote Device Revocation** | Built-in per-device JWT/refresh & live WS/SSH invalidation | Paid plans |
| **Terminal Engine** | `xterm.js` (WebGL + Canvas fallback), 7 themes (6 classic dark + GitHub Light), selectable cursor style (`block` / `underline` / `bar` with live preview & quick-cycle toolbar button), bundled fonts (`JetBrains Mono`, `Source Code Pro`, `Hack`, `Fira Code`, `IBM Plex Mono`), toolbar font-size buttons (`A-`/`A+`, `Ctrl/Cmd + =/-/0`), search, clickable links, long-press key repeat (incl. macOS press-and-hold override & mobile hold-to-repeat), auto-closing tabs/panes on normal `logout`/`exit` | Custom terminal renderer |
| **Split Panes & Broadcast** | Unlimited recursive horizontal/vertical splits + multi-session broadcast bar | Paid plans |
| **Local Terminal** | Built-in desktop local shell (`portable-pty`; PC left sidebar shortcut removed and hidden on mobile devices) | Paid plans |
| **SSH Authentication** | Password, Ed25519/RSA/ECDSA keys, certificates, SSH agent forwarding | Yes |
| **Jump Hosts & Proxies** | Recursive `ProxyJump` + HTTP CONNECT & SOCKS5 proxy support | Yes |
| **Mosh Support** | Mosh session bootstrap (`mosh-server`) & roaming descriptor | Yes |
| **SFTP Client** | Dual-pane local/remote browser (native, with Android storage permissions & system file picker upload), recursive file & folder drag-and-drop upload/download (native OS drop, Web `webkitGetAsEntry()` & folder picker, server ZIP directory download, floating drop-to-download dock), explicit disconnect/close, `chmod`, inline text editor | Paid plans |
| **Port Forwarding** | Local (`-L`), Remote (`-R`), Dynamic SOCKS5 (`-D`) with live TX/RX stats | Paid plans |
| **Snippets & Batch Exec** | Parameterized `{{var}}` snippets + parallel multi-host execution drawer | Paid plans |
| **SSH Config Compatibility** | Import & export standard `~/.ssh/config` | Yes |
| **Localization (i18n)** | Built-in English (`en`) and Simplified Chinese (`zh`) switchable in Settings & Vault lock screen (stored per device locally) | Partial |
| **Platforms** | Web Browser, Linux, Windows, macOS (Apple Silicon & Intel), Android (slim per-ABI APKs + universal AAB), iOS | Desktop, Mobile & Web |
| **Auto-Updater** | Self-hosted GitHub Releases proxy (`UPDATER_PROXY_DOWNLOAD` optional) | Vendor-managed |
| **Mobile Ergonomics** | Adaptive status bar & display cutout clearance, double-back exit guard (More sub-pages return to More; tabs return to Hosts), floating Liquid Glass pill bottom nav, inset-grouped **More** hub (Terminal Appearance, Session & Auto-Lock, E2EE Sync, Updates & About), compact collapsible Host Groups bar, E2EE-synced deletable/clearable connection history, touch scrollback, pinch-to-zoom, IME-docked `Esc`/`Tab`/`Ctrl`/`Alt` and arrow virtual key buttons with IME-stable hold-to-repeat | Yes |
| **Brand Identity & Layout** | Light-default unified Portus anchor logo with dark-mode variant across Web, Desktop, Android, iOS & in-app UI; macOS 27 & iOS 27 Liquid Glass aesthetic with Light, Dark & Follow-System themes (zero-flash pre-paint, device-local personalization); collapsible desktop navigation sidebar (without theme toggle button); unified `ConfirmDialog` for every destructive action; minimal name-only Snippets list | Yes |

---

## Directory Layout

```text
portus/
├── .dockerignore                        # Root Docker build context exclusions
├── .github/
│   └── workflows/
│       ├── ci.yml                       # Parallel Go, frontend TypeScript/Vite, and Tauri/Rust CI checks
│       └── release.yml                  # Multi-arch GHCR Docker image (Web UI + Server), Desktop, per-ABI Android APKs/AAB, and iOS builds
├── .gitignore
├── README.md
├── README_ZH.md
├── docs/
│   ├── CI_CD_SETUP.md                   # Secrets reference, branch protection, and tag release guide
│   └── UPDATER_SETUP.md                 # Tauri signing keys, Go updater config, and endpoint verification
├── client/
│   ├── index.html
│   ├── package.json
│   ├── package-lock.json
│   ├── postcss.config.js
│   ├── tailwind.config.js
│   ├── tsconfig.json
│   ├── tsconfig.node.json
│   ├── vite.config.ts
│   ├── public/                          # Unified light/dark web favicons, Apple touch icon, PWA icons & manifest.webmanifest
│   ├── scripts/
│   │   ├── generate-brand-icons.py      # 4x supersampled unified light + dark icon generator for Web, Desktop & Mobile
│   │   ├── patch-android-ime.mjs        # Android edge-to-edge IME/cutout insets, adaptive system bars, back handler, storage bridge & light adaptive icon bg
│   │   ├── test-android-patch.mjs       # Idempotency, XML validity, light icon, system bars, back handler & storage bridge checks
│   │   ├── test-i18n.mjs                # Unit tests for en/zh translation key parity & interpolation
│   │   ├── test-key-repeat.mjs          # Unit tests for TerminalKeyRepeatController
│   │   ├── test-terminal-ux.mjs         # Unit tests for mobile virtual key touch repeat & terminal tab/pane auto-close
│   │   ├── test-ui-layout.mjs           # Unit tests for hostGroupsUi helpers & unified light/dark brand icon/manifest/Dockerfile checks
│   │   ├── test-v027-features.mjs       # Unit tests for theme/cursor helpers, SFTP drag-drop utils, CSS vars & sidebar checks
│   │   └── test-v030-features.mjs       # Unit tests for mobileBackNav, deviceSettings, Liquid Glass tokens, Snippets & ConfirmDialog coverage
│   ├── src/
│   │   ├── App.tsx
│   │   ├── index.css
│   │   ├── main.tsx
│   │   ├── i18n/
│   │   │   ├── core.ts                  # Pure language detection, persistence & interpolation helpers
│   │   │   ├── en.ts                    # English UI strings dictionary
│   │   │   ├── zh.ts                    # Simplified Chinese UI strings dictionary
│   │   │   └── index.ts                 # React useI18n() hook and exports
│   │   ├── components/
│   │   │   ├── AdminUsersView.tsx       # Admin user CRUD, role toggle, password reset, device revocation with ConfirmDialog
│   │   │   ├── BroadcastBar.tsx         # Multi-session terminal input broadcast bar
│   │   │   ├── CommandPalette.tsx       # Cmd/Ctrl+K global search across hosts, groups, snippets, tunnels
│   │   │   ├── ConfirmDialog.tsx        # Reusable Liquid Glass confirmation dialog for all destructive actions
│   │   │   ├── HostModal.tsx            # Host, ProxyJump, HTTP/SOCKS5, auth, protocol editor & confirmed Delete button
│   │   │   ├── HostsView.tsx            # Collapsible horizontal Groups & Tags filter card, host cards, synced deletable/clearable history
│   │   │   ├── KeychainView.tsx         # SSH key vault, Ed25519 generator, ssh-copy-id deployment
│   │   │   ├── MobileMoreView.tsx       # Mobile inset-grouped More hub (Terminal Appearance, inline theme/lang, Session & Auto-Lock, E2EE Sync, Updates & About)
│   │   │   ├── MobileNav.tsx            # Floating Liquid Glass pill mobile bottom navigation bar
│   │   │   ├── PortForwardView.tsx      # -L / -R / -D tunnel CRUD and live TX/RX byte telemetry
│   │   │   ├── PortusLogo.tsx           # Adaptive inline SVG Portus brand logo component (auto light/dark)
│   │   │   ├── RemoteEditorModal.tsx    # Built-in SFTP remote text editor
│   │   │   ├── SettingsView.tsx         # Device-local personalization (focus-filtered on mobile), auto-lock, E2EE sync, devices & updater
│   │   │   ├── SftpView.tsx             # Dual-pane native / Web SFTP browser with status dot, drag-drop, ZIP download & confirmed deletes
│   │   │   ├── Sidebar.tsx              # Collapsible Liquid Glass desktop navigation sidebar
│   │   │   ├── SnippetsView.tsx         # Minimal name-only clickable snippets list with editor Delete & batch exec
│   │   │   ├── SplitPaneTree.tsx        # Recursive horizontal/vertical split-pane layout tree
│   │   │   ├── SshConfigModal.tsx       # ~/.ssh/config import/export modal
│   │   │   ├── TerminalWorkspace.tsx    # Multi-tab terminal workspace manager with cursor quick-cycle button
│   │   │   ├── TransferQueue.tsx        # Chunked SFTP upload/download queue with resume & progress
│   │   │   ├── UpdateModal.tsx          # In-app desktop update prompt and download progress
│   │   │   ├── VaultGate.tsx            # Master password unlock, Web 7-day unlock & Sign In & Pull
│   │   │   ├── VirtualKeyboardBar.tsx   # Customizable mobile terminal virtual key toolbar (IME-docked, hold-to-repeat)
│   │   │   └── XtermPane.tsx            # xterm.js terminal instance (WebGL/Canvas, search, web-links, key repeat)
│   │   ├── hooks/
│   │   │   ├── useMobileKeyboard.ts     # Mobile IME & visualViewport tracking
│   │   │   └── useUpdater.ts
│   │   ├── lib/
│   │   │   ├── deviceSettings.ts        # Device-local personalization settings normalization & storage helpers
│   │   │   ├── hostGroupsUi.ts          # Pure host groups collapse persistence & active group summary helpers
│   │   │   ├── keyRepeat.ts             # Cross-platform long-press terminal key-repeat fallback controller
│   │   │   ├── mobileBackNav.ts         # LIFO modal overlay stack & mobile double-back navigation state machine
│   │   │   ├── sftpDragDrop.ts          # SFTP file/folder drag-and-drop payload, path sanitizer, recursive web walker & pane hit-test
│   │   │   ├── tauri.ts                 # Dual-runtime (Tauri IPC + Web browser) typed client API
│   │   │   ├── terminalStreamHub.ts     # Base64 terminal data stream dispatcher
│   │   │   ├── terminalTabs.ts          # Pure terminal split-pane & tab removal helpers
│   │   │   ├── theme.ts                 # UI theme (light/dark/system) & terminal cursor style normalize/cache/apply helpers
│   │   │   ├── virtualKeyTouch.ts       # Mobile virtual key repeat, swipe-cancel & arrow key mapping controller
│   │   │   ├── webBackend.ts            # Pure-browser E2EE vault sync, 7d cookie session, WebSSH WS, Web SFTP & Exec
│   │   │   └── webCrypto.ts             # Pure-JS @noble Argon2id, HKDF-SHA256 & AES-256-GCM (HTTP-safe)
│   │   ├── store/
│   │   │   └── usePortusStore.ts        # Global Zustand state
│   │   ├── themes/
│   │   │   ├── terminalFonts.ts         # Offline bundled fonts (JetBrains Mono, Source Code Pro, Hack, Fira Code, IBM Plex Mono)
│   │   │   └── terminalThemes.ts        # Dracula, Nord, Solarized Dark, One Dark, Tokyo Night, Catppuccin Mocha, GitHub Light
│   │   └── types/
│   │       └── index.ts
│   └── src-tauri/
│       ├── Cargo.lock
│       ├── Cargo.toml
│       ├── build.rs
│       ├── tauri.conf.json
│       ├── capabilities/
│       │   ├── default.json             # Desktop capabilities (core, updater, process restart/exit)
│       │   └── mobile.json              # Android & iOS capabilities
│       ├── icons/
│       │   ├── 32x32.png
│       │   ├── 128x128.png
│       │   ├── 128x128@2x.png
│       │   ├── icon.icns
│       │   └── icon.ico
│       └── src/
│           ├── lib.rs                   # Tauri builder, plugins, and command registration
│           ├── main.rs
│           ├── error.rs
│           ├── models.rs
│           ├── commands/mod.rs
│           ├── crypto/mod.rs
│           ├── mosh/mod.rs
│           ├── pty/mod.rs
│           ├── sftp/mod.rs
│           ├── ssh/{mod.rs,proxy.rs,session.rs}
│           ├── storage/{mod.rs,ssh_config.rs}
│           ├── sync/mod.rs
│           ├── tunnel/mod.rs
│           └── updater/mod.rs
└── server/
    ├── Dockerfile                       # Multi-stage Vite Web UI + static Go build -> Alpine 3.21 image
    ├── docker-compose.yml               # Direct GHCR deployment (ghcr.io/aansore/portus-server) + optional postgres profile
    ├── docker-entrypoint.sh             # UID/GID 10001 permission fix & su-exec runner
    ├── .env.example
    ├── go.mod
    ├── go.sum
    ├── cmd/server/
    │   ├── main.go
    │   ├── listener.go                  # Hardened IPv4 + best-effort IPv6 & Docker dual-port listener
    │   ├── listener_unix.go
    │   ├── listener_nonunix.go
    │   └── listener_test.go
    └── internal/
        ├── api/{router.go,api_test.go}
        ├── auth/{auth.go,admin.go,kdf.go,auth_test.go}
        ├── config/{config.go,config_test.go}
        ├── models/models.go
        ├── storage/{storage.go,sqlite.go,sqlite_test.go,postgres.go}
        ├── sync/{sync.go,ws.go}
        ├── updater/{updater.go,updater_test.go}
        └── webssh/{dial.go,terminal.go,sftp.go,exec.go,webssh_test.go}
```

---

## Quick Start & Connection Guide

### 1. Self-Hosted Server & Bundled Web UI Deployment (GHCR)

`server/docker-compose.yml` pulls the prebuilt multi-arch GHCR image `ghcr.io/aansore/portus-server` (`linux/amd64` and `linux/arm64`). **The image already bundles the full Portus Web UI (static SPA + WebSSH/SFTP gateway)**, so no separate Nginx/Node container is required; configure a host reverse proxy (Caddy / Nginx) separately as needed.

#### Step 1: Prepare Configuration File

```bash
cd server
cp .env.example .env
```

Edit `server/.env` (pay close attention to the settings below):

| Environment Variable | Default | Description |
| :--- | :--- | :--- |
| `PORTUS_VERSION` | `latest` | Container image tag (recommended: `latest` or pinned to `0.3.0`) |
| `PORTUS_ENV` | `production` | Runtime environment; `production` strictly requires `JWT_SECRET` |
| `PORTUS_BIND` | `0.0.0.0` | Host bind address; use `0.0.0.0` for direct LAN/IP access, or `127.0.0.1` behind a host Caddy/Nginx reverse proxy |
| `PORT` | `8080` | **Host-exposed port** (default `8080`, customizable e.g. `18080`; inside Docker the server always listens on `8080` and also binds `$PORT` if different) |
| `JWT_SECRET` | **Required** | JWT signing secret; generate a 64-char hex string with `openssl rand -hex 32` |
| `ACCESS_TOKEN_TTL` | `720h` | Native client (desktop/mobile) access token and inactivity expiration threshold (default `720h` = 30-day sliding window; Web sessions are capped at 7 days) |
| `REFRESH_TOKEN_TTL` | `720h` | Refresh token lifetime and inactivity timeout (`720h` = 30 days, extended automatically while active) |
| `ALLOW_PUBLIC_REGISTRATION` | `false` | Whether to allow public self-registration; **disabled by default (`false`)** for private deployments so accounts are created by an admin |
| `ADMIN_EMAIL` | `admin@portus.local` | Default administrator email; if no admin exists yet on startup, this account is created (or an existing user with the same email is promoted) |
| `ADMIN_PASSWORD` | empty (auto-generated) | Optional initial admin password; if left empty on first boot, a random 18-character strong password is **printed once** in container logs |
| `DB_DRIVER` | `sqlite` | Database backend; defaults to embedded `sqlite` (persisted at `/data/portus.db`), or `postgres` for team deployments |
| `UPDATER_GITHUB_REPO` | `aansore/portus` | GitHub repository used by desktop clients to check for updates |
| `UPDATER_PROXY_DOWNLOAD` | `false` | Set to `true` to proxy update binary downloads through the self-hosted server (requires `UPDATER_PUBLIC_BASE_URL`) |

Quickly generate `JWT_SECRET` and write it into `.env`:

```bash
sed -i "s/^JWT_SECRET=.*/JWT_SECRET=$(openssl rand -hex 32)/" .env
```

#### Step 2: Start Server & Retrieve Initial Admin Credentials

```bash
# Pull the latest image and start in the background (default SQLite)
docker compose pull
docker compose up -d
```

For team deployments using **PostgreSQL 16**, set `DB_DRIVER=postgres` and `DATABASE_URL=postgres://portus:<password>@postgres:5432/portus?sslmode=disable` in `.env`, then run:

```bash
docker compose --profile postgres pull
docker compose --profile postgres up -d
```

Inspect startup logs, retrieve the initial admin password, and verify `/health` and the Web UI:

```bash
# 1. Confirm container status is Up (healthy)
docker compose ps

# 2. View logs (if ADMIN_PASSWORD is empty, the initial admin Email and Password are printed once here)
docker compose logs portus-server

# 3. Local health check (--noproxy '*' avoids interference from host proxy env vars)
curl --noproxy '*' -i http://127.0.0.1:${PORT:-8080}/health

# 4. Verify the bundled Web UI returns HTML
curl --noproxy '*' -I http://127.0.0.1:${PORT:-8080}/
```

Example successful health check response:

```http
HTTP/1.1 200 OK
Content-Type: application/json

{"status":"ok","db":"sqlite"}
```

#### Step 3 (Recommended for Production): Configure Reverse Proxy & Automatic HTTPS

For public deployments, terminate HTTPS in front of port `8080` using **Caddy 2** or **Nginx** to serve sync traffic, the Web UI (`/`), WebSockets (`/api/v1/sync/ws` and `/api/v1/web/ssh/ws`), and Web SFTP uploads:

**Caddy 2 reference config (`/etc/caddy/Caddyfile`):**

```caddyfile
sync.example.com {
    encode gzip

    header {
        X-Content-Type-Options "nosniff"
        X-Frame-Options "DENY"
        Referrer-Policy "strict-origin-when-cross-origin"
        -Server
    }

    reverse_proxy 127.0.0.1:8080 {
        flush_interval -1
    }
}
```

> Always validate and reload after editing: `sudo caddy validate --config /etc/caddy/Caddyfile && sudo systemctl reload caddy`.

**Nginx reference config:**

```nginx
server {
    listen 443 ssl http2;
    server_name sync.example.com;

    # ssl_certificate / ssl_certificate_key ...
    client_max_body_size 256m;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # Required for WebSocket (/api/v1/sync/ws & /api/v1/web/ssh/ws) and streaming downloads
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_buffering off;
        proxy_read_timeout 3600s;
    }
}
```

> [!TIP]
> - Keep the reverse-proxy upstream port aligned with `PORT=` in `.env` (default `8080`).
> - If the reverse proxy runs on the same host, set `PORTUS_BIND=127.0.0.1` in `.env` and expose only ports `80`/`443` through the firewall. For direct LAN/public IP access, set `PORTUS_BIND=0.0.0.0` and allow `${PORT}`.

---

### 2. Web App Usage & Administrator User Management

1. **Open the Web App**: Visit `https://sync.example.com` (or `http://<server-ip>:${PORT}` on a LAN).
2. **Initial Administrator Sign-In**: Because public registration is disabled by default, only the sign-in form is shown. Sign in using `ADMIN_EMAIL` (default `admin@portus.local`) and the initial password (device name is detected automatically from the browser).
3. **7-Day Session Persistence & Auto-Lock**: Web sessions persist for up to **7 days** on the same device via an `HttpOnly` refresh cookie (after 7 days, full email + Master Password sign-in is required). Configure page-reload and inactivity lock timeouts (or choose Never) under **Settings -> Session & Auto-Lock**; inside the 7-day window, unlocking only requires your Master Password.
4. **Change the Temporary Master Password**: If you signed in with the auto-generated random password, navigate to **Settings -> Change Master Password**. After entering your current and new passwords, the client re-derives keys locally and atomically re-encrypts and uploads the vault.
5. **Create & Manage User Accounts (Admin Only)**: Open **Users** in the left sidebar (or mobile bottom menu):
   - **Add Users**: Click **Add User**, enter email, display name, role (`user` / `admin`), and initial password (supports one-click strong password generation & copy, plus an option to require password change on first login).
   - **Lifecycle Management**: Toggle roles, **disable/enable accounts** (disabling immediately kicks all active Sync and WebSSH WebSocket sessions), reset passwords (with optional old vault wipe for re-initialization), inspect/remotely revoke any authorized device, **permanently delete revoked device records**, and delete accounts.
   - **Forced Re-Authentication on Revocation**: Once a device is manually revoked from User Settings or the Admin console, that device is logged out and locked, requiring full email + Master Password sign-in again.
6. **Web App Capabilities**:
   - Hosts/groups management, tags & pinning, `Cmd/Ctrl + K` global search, and SSH config import/export.
   - In-browser WebSocket SSH terminal (`xterm.js`, TrueColor, multiple tabs, recursive split panes, broadcast input, terminal toolbar font-size buttons `A-`/`A+` and `Ctrl/Cmd + =/-/0` shortcuts, automatic tab/pane close on normal `logout`/`exit`, and IME-stable mobile arrow virtual keyboard bar with hold-to-repeat).
   - Web SFTP remote file browser, mkdir, rename, `chmod`, inline text editor, drag-and-drop / batch upload (up to 256 MiB), and streaming downloads.
   - Snippets (with placeholder variables) and parallel multi-host batch execution (up to 8 concurrent hosts).
   - Keychain management (server-side Ed25519 key pair generation, one-click `ssh-copy-id` public key deployment) and authorized device management.
   - *Native-only features*: Local shell terminal (PTY), local port-forwarding listeners (`-L/-R/-D` live traffic binding; rules still sync across Web), and desktop auto-updates are exclusive to native clients.

---

### 3. Desktop & Mobile Native Client Setup

Because public self-registration is disabled by default (`ALLOW_PUBLIC_REGISTRATION=false`), native clients do not display a public registration form. **Accounts must be pre-created by an administrator in the Web UI under `Users`.**

1. Open the desktop or mobile Portus app and switch to the **Sync Server** tab on the **Portus Vault** screen (if a local vault already exists, open **Settings -> E2EE Self-Hosted Sync Server**).
2. **Self-Hosted Sync Server URL**: Enter the server's **bare base origin** (for example `https://sync.example.com` or `http://192.168.1.10:8080`) — do **not** append `/health` or `/api/v1`. Once verified or signed in, the server URL is **permanently persisted locally** so you never have to re-enter it across locks, restarts, or re-logins.
3. Click **Test Connection** and verify the green status `Connected (... • status: ok, db: sqlite)`.
4. Enter the **Email** and **Master Password** created by your admin (the device name is detected automatically from the hostname/device model), then click **Sign In & Pull Encrypted Vault**.
5. The client fetches the account's `kdf_salt` and KDF parameters, derives `db_key` and `sync_enc_key` locally via `Argon2id + HKDF-SHA256`, initializes the encrypted local database, decrypts your Hosts, Groups, SSH Keys, Snippets, and Tunnel rules, and establishes real-time WebSocket incremental sync.
6. **Client Auto-Lock Settings**: Configure app-exit and idle auto-lock timeouts (or choose Never Lock) in **Settings -> Session & Auto-Lock** to avoid re-entering the Master Password on every launch.
7. **Temporary Password Rotation**: If the administrator required a password change on first login, go to **Settings -> Change Master Password** to set your personal Master Password.
8. **Optional Desktop Self-Hosted Updater**: Enter your server's base origin under **Settings -> Updates & About Portus -> Custom Self-Hosted Updater Server URL**.

#### Running from Source Without Docker

```bash
# 1. Build the Web UI static bundle first (optional, if you want the bundled Web app)
cd client && npm install && npm run build

# 2. Start the Go server
cd ../server
JWT_SECRET=$(openssl rand -hex 32) \
  WEB_DIST_DIR=../client/dist \
  SQLITE_PATH=./portus.db \
  go run ./cmd/server
```

---

### 4. Troubleshooting

1. **`Sync error: Server health check received an empty HTTP 200 OK response from https://.../health`**
   - **Cause**: Portus's own `/health` endpoint **always returns JSON** (`{"status":"ok","db":"sqlite"}`) and never emits an empty 200 OK body. This error means an external reverse proxy (Caddy / Nginx / CDN / load balancer) answered directly with an empty HTTP 200 OK instead of forwarding the request to Portus (common when a site block in Caddyfile is empty, missing `reverse_proxy`, or a route matcher does not match).
   - **Checklist**:
     1. Bypass the reverse proxy and test the local backend directly:
        ```bash
        curl --noproxy '*' -i http://127.0.0.1:8080/health
        ```
        This must return `{"status":"ok","db":"sqlite"}`.
     2. Check the response headers and body through your domain:
        ```bash
        curl -i https://sync.example.com/health
        ```
        Look for a missing `{"status":"ok",...}` body and unexpected `Server` headers.
     3. Verify `/etc/caddy/Caddyfile` includes `reverse_proxy 127.0.0.1:8080` (matching `PORT` in `.env` if customized; see Step 3 above), then run `sudo caddy validate --config /etc/caddy/Caddyfile && sudo systemctl reload caddy`.

2. **`curl: (56) Recv failure: Connection reset by peer` (e.g. `curl --noproxy '*' -i http://127.0.0.1:8080/health`)**
   - **Port mismatch (common with older `docker-compose.yml`)**: Passing a custom host port (e.g. `PORT=18080`) into the container while mapping `18080:8080` caused the server to bind `18080` inside the container while Docker forwarded to `8080`, resetting connections immediately. The server now binds IPv4 `0.0.0.0` + best-effort IPv6 `[::]` by default, and when `PORTUS_IN_DOCKER=true` and `PORT!=8080` it listens on both `8080` and `$PORT`. Still, update to the latest `server/docker-compose.yml` and run `docker compose pull && docker compose up -d`.
   - **Restart loop from missing `JWT_SECRET`**: In `PORTUS_ENV=production`, omitting `JWT_SECRET` causes the process to exit and restart. Check `docker compose logs portus-server` and ensure `.env` contains a 64-char hex secret generated with `openssl rand -hex 32`.
   - **Protocol mismatch**: Do not send plain `http://` requests to an HTTPS-only reverse-proxy port.

3. **Client reports `expected JSON ... but received HTML` or 403/405**
   - Verify the configured Sync Server URL is the **bare root origin**, not a subpath or a different service.
   - If the reverse proxy 301/302-redirects `http://` to `https://`, `POST` login requests are downgraded to `GET` and fail; enter `https://...` directly in the client.
   - When `ALLOW_PUBLIC_REGISTRATION=false`, public registration returns `403 public registration is disabled by server administrator`; sign in with an admin-created account via **Sign In & Pull**.

4. **Docker fails with `sqlite: unable to open database file: out of memory (14)`**
   - The host-mounted `/data` directory is not writable by UID/GID `10001:10001`, preventing SQLite WAL file creation. Upgrade to the `0.3.0` / `latest` image (which includes `docker-entrypoint.sh` to fix directory ownership automatically).

---

## Client Development

### Desktop Development

#### Prerequisites
- **Node.js 22+** and **npm**
- **Rust (stable)** via [rustup](https://rustup.rs/)
- **Linux only** (Ubuntu/Debian):
  ```bash
  sudo apt-get update && sudo apt-get install -y \
    libwebkit2gtk-4.1-dev \
    libayatana-appindicator3-dev \
    librsvg2-dev \
    libgtk-3-dev \
    patchelf
  ```

#### Install & Run

```bash
cd client
npm install
```

Run the Vite frontend dev server (browser preview at `http://localhost:1420`):

```bash
npm run dev
```

Run the full Tauri v2 desktop application (install `@tauri-apps/cli` or use `npx @tauri-apps/cli@2`):

```bash
npx @tauri-apps/cli@2 dev
```

Build release desktop installers locally:

```bash
npx @tauri-apps/cli@2 build
```

---

### Mobile Development (Android & iOS)

#### Android
1. Install **JDK 17**, **Android Studio / SDK**, and **Android NDK**, and export `ANDROID_HOME` and `NDK_HOME`.
2. Add Rust Android targets:
   ```bash
   rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android i686-linux-android
   ```
3. Initialize and run/build from `client/`:
   ```bash
   cd client
   npx @tauri-apps/cli@2 android init
   npx @tauri-apps/cli@2 android dev
   # Release APK & AAB:
   npx @tauri-apps/cli@2 android build
   ```

#### iOS (macOS + Xcode required for local builds; unsigned `.ipa` published on GitHub Releases)
1. **Direct Sideload / Self-Signing (Recommended for Users)**: Download `Portus_<version>_ios_unsigned.ipa` (arm64, iOS 15.0+) from [GitHub Releases](https://github.com/aansore/portus/releases) and self-sign/install using **AltStore**, **SideStore**, **Sideloadly**, **TrollStore**, **ESign**, **Feather**, or **Xcode**.
2. **Local Build from Source**:
   1. Install **Xcode** from the Mac App Store and run `xcodebuild -runFirstLaunch`, plus **CocoaPods** (`brew install cocoapods`).
   2. Add the Rust iOS target:
      ```bash
      rustup target add aarch64-apple-ios
      ```
   3. Initialize and build from `client/`:
      ```bash
      cd client
      npx @tauri-apps/cli@2 ios init
      npx @tauri-apps/cli@2 ios dev
      # Signed IPA (requires Apple Developer Team) or unsigned archive:
      npx @tauri-apps/cli@2 ios build
      npx @tauri-apps/cli@2 ios build --target aarch64 --no-sign --archive-only --ci
      ```

---

## Verification & Testing

Run the same checks enforced by `.github/workflows/ci.yml`:

```bash
# 1. Go Server
cd server && go vet ./... && go test -race -v ./...

# 2. Client Frontend
cd client && npx tsc --noEmit && npm run build

# 3. Client Rust Core
cd client/src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test && cargo check
```

---

## Documentation

- [CI/CD Setup & Release Guide](docs/CI_CD_SETUP.md) — GitHub Actions secrets table (desktop signing, Android keystore, iOS provisioning, GHCR), branch protection rules, and SemVer tag releases.
- [Self-Hosted Updater Setup Guide](docs/UPDATER_SETUP.md) — Generating Tauri updater keypairs, configuring `tauri.conf.json`, setting Go server environment variables, and verifying update endpoints.
