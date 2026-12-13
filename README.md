# Portus

**Portus** is a self-hosted, zero-knowledge end-to-end encrypted (E2EE) cross-platform SSH, Mosh, SFTP, and port-forwarding client designed as an open-source alternative to Termius.

Built with **Tauri v2**, **Rust**, **React 18 + xterm.js**, and a lightweight **Go 1.24** self-hosted sync and update server, Portus keeps your credentials encrypted locally with **SQLCipher** and **AES-256-GCM** while synchronizing hosts, keys, snippets, and tunnel rules across Linux, Windows, macOS, Android, and iOS.

---

## Architecture

```mermaid
flowchart TB
    subgraph Client["Portus Client (Desktop & Mobile - Tauri v2)"]
        UI["React 18 + TypeScript + TailwindCSS + Zustand"]
        XTerm["xterm.js Workspace (WebGL / Canvas, Split Panes, Broadcast, Virtual Keys)"]
        IPC["Tauri v2 IPC (invoke commands & streaming events)"]

        subgraph RustCore["Rust Core Engine (portus_lib)"]
            Crypto["Crypto (Argon2id, HKDF-SHA256, AES-256-GCM, Ed25519)"]
            Vault["SQLCipher Encrypted Local Vault & ~/.ssh/config Parser"]
            Net["SSH / ProxyJump / HTTP & SOCKS5 (russh), SFTP (russh-sftp), Tunnels (-L/-R/-D)"]
            Local["Local PTY (portable-pty, desktop) & Mosh Bootstrapper"]
            SyncClient["E2EE Sync Client, Biometry & Self-Hosted Updater"]
        end
    end

    subgraph Server["Self-Hosted Portus Server (Docker / Go 1.24)"]
        Proxy["External Reverse Proxy (e.g., Caddy / Nginx with TLS)"]
        API["Fiber v2 API (Auth, Device Revocation, Sync, WebSocket Hub, Updater)"]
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
    Proxy --> API
    API --> DB
    API -. "Cached Metadata / Proxy Stream" .-> GH
```

### Zero-Knowledge Security Model
1. **Master Key Derivation**: On unlock, the client derives a master key from your master password and per-account salt using **Argon2id**.
2. **Key Separation (`HKDF-SHA256`)**: The master key is split into independent keys:
   - `db_key` — unlocks the local **SQLCipher** database.
   - `sync_enc_key` — encrypts/decrypts synced vault payloads client-side with **AES-256-GCM** + AAD before upload.
   - `auth_verifier` — sent to the server during registration/login (the server hashes it again with Argon2id; it never sees your master password or encryption keys).
3. **Device Management & Revocation**: Every authenticated request verifies device status (`revoked = false`) so revoking a lost device immediately invalidates its JWT and refresh token.

---

## Feature Matrix vs. Termius

| Capability | Portus | Termius |
| :--- | :--- | :--- |
| **Licensing & Hosting** | Open-source, self-hosted Go server (SQLite or PostgreSQL) | Proprietary SaaS cloud sync (paid tiers) |
| **Vault Encryption** | Local SQLCipher + client-side AES-256-GCM E2EE sync | Cloud E2EE sync (proprietary) |
| **Remote Device Revocation** | Built-in per-device JWT/refresh invalidation | Paid plans |
| **Terminal Engine** | `xterm.js` (WebGL + Canvas fallback), 6 classic themes, bundled fonts (`JetBrains Mono`, `Source Code Pro`, `Hack`, `Fira Code`, `IBM Plex Mono`), search, clickable links | Custom terminal renderer |
| **Split Panes & Broadcast** | Unlimited recursive horizontal/vertical splits + multi-session broadcast bar | Paid plans |
| **Local Terminal** | Built-in desktop local shell (`portable-pty`) | Paid plans |
| **SSH Authentication** | Password, Ed25519/RSA/ECDSA keys, certificates, SSH agent forwarding | Yes |
| **Jump Hosts & Proxies** | Recursive `ProxyJump` + HTTP CONNECT & SOCKS5 proxy support | Yes |
| **Mosh Support** | Mosh session bootstrap (`mosh-server`) & roaming descriptor | Yes |
| **SFTP Client** | Dual-pane local/remote browser, resume queue, `chmod`, inline text editor | Paid plans |
| **Port Forwarding** | Local (`-L`), Remote (`-R`), Dynamic SOCKS5 (`-D`) with live TX/RX stats | Paid plans |
| **Snippets & Batch Exec** | Parameterized `{{var}}` snippets + parallel multi-host execution drawer | Paid plans |
| **SSH Config Compatibility** | Import & export standard `~/.ssh/config` | Yes |
| **Platforms** | Linux, Windows, macOS (Apple Silicon & Intel), Android, iOS | Desktop & Mobile |
| **Auto-Updater** | Self-hosted GitHub Releases proxy (`UPDATER_PROXY_DOWNLOAD` optional) | Vendor-managed |
| **Mobile Ergonomics** | Bottom nav, touch scrollback, pinch-to-zoom, IME-docked `Esc`/`Tab`/`Ctrl`/`Alt` bar | Yes |

---

## Directory Layout

```text
portus/
├── .github/
│   └── workflows/
│       ├── ci.yml                       # Parallel Go, frontend TypeScript/Vite, and Tauri/Rust CI checks
│       └── release.yml                  # Multi-arch GHCR Docker image, signed Desktop, Android, and iOS builds
├── .gitignore
├── README.md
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
│   ├── scripts/
│   │   └── patch-android-ime.mjs        # Android edge-to-edge IME WindowInsets resize & JS bridge
│   ├── src/
│   │   ├── App.tsx
│   │   ├── index.css
│   │   ├── main.tsx
│   │   ├── components/
│   │   │   ├── BroadcastBar.tsx         # Multi-session terminal input broadcast bar
│   │   │   ├── CommandPalette.tsx       # Cmd/Ctrl+K global search across hosts, groups, snippets, tunnels
│   │   │   ├── HostModal.tsx            # Host, ProxyJump, HTTP/SOCKS5, auth, and protocol editor
│   │   │   ├── HostsView.tsx            # Nested group tree, tags, pinned hosts, connection history
│   │   │   ├── KeychainView.tsx         # SSH key vault, Ed25519 generator, ssh-copy-id deployment
│   │   │   ├── MobileNav.tsx            # Touch-first mobile navigation bar
│   │   │   ├── PortForwardView.tsx      # -L / -R / -D tunnel CRUD and live TX/RX byte telemetry
│   │   │   ├── RemoteEditorModal.tsx    # Built-in SFTP remote text editor
│   │   │   ├── SettingsView.tsx         # Themes, built-in fonts, E2EE sync, devices, biometry, updater settings
│   │   │   ├── SftpView.tsx             # Dual-pane / tabbed SFTP browser with chmod & drag-and-drop
│   │   │   ├── Sidebar.tsx              # Desktop navigation sidebar
│   │   │   ├── SnippetsView.tsx         # Grouped snippets with {{var}} prompts & multi-host execution
│   │   │   ├── SplitPaneTree.tsx        # Recursive horizontal/vertical split-pane layout tree
│   │   │   ├── SshConfigModal.tsx       # ~/.ssh/config import/export modal
│   │   │   ├── TerminalWorkspace.tsx    # Multi-tab terminal workspace manager
│   │   │   ├── TransferQueue.tsx        # Chunked SFTP upload/download queue with resume & progress
│   │   │   ├── UpdateModal.tsx          # In-app desktop update prompt and download progress
│   │   │   ├── VaultGate.tsx            # Master password, biometric unlock, and initial sync login
│   │   │   ├── VirtualKeyboardBar.tsx   # Customizable mobile terminal virtual key toolbar (IME-docked)
│   │   │   └── XtermPane.tsx            # xterm.js terminal instance (WebGL/Canvas, search, web-links)
│   │   ├── hooks/
│   │   │   ├── useMobileKeyboard.ts     # Mobile IME & visualViewport tracking
│   │   │   └── useUpdater.ts
│   │   ├── lib/
│   │   │   ├── tauri.ts                 # Typed Contract B IPC commands & event listeners
│   │   │   └── terminalStreamHub.ts     # Base64 terminal data stream dispatcher
│   │   ├── store/
│   │   │   └── usePortusStore.ts        # Global Zustand state
│   │   ├── themes/
│   │   │   ├── terminalFonts.ts         # Offline bundled fonts (JetBrains Mono, Source Code Pro, Hack, Fira Code, IBM Plex Mono)
│   │   │   └── terminalThemes.ts        # Dracula, Nord, Solarized Dark, One Dark, Tokyo Night, Catppuccin Mocha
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
│           ├── biometry/mod.rs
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
    ├── Dockerfile                       # Multi-stage static Go build -> non-root Alpine 3.21 image
    ├── docker-compose.yml               # Direct GHCR deployment (ghcr.io/aansore/portus-server) + optional postgres profile
    ├── .env.example
    ├── go.mod
    ├── go.sum
    ├── cmd/server/main.go
    └── internal/
        ├── api/{router.go,api_test.go}
        ├── auth/{auth.go,auth_test.go}
        ├── config/{config.go,config_test.go}
        ├── models/models.go
        ├── storage/{storage.go,sqlite.go,sqlite_test.go,postgres.go}
        ├── sync/{sync.go,ws.go}
        └── updater/{updater.go,updater_test.go}
```

---

## Quick Start

### 1. Self-Hosted Server (`docker compose up -d` via GHCR)

`server/docker-compose.yml` pulls the prebuilt multi-arch (`linux/amd64`, `linux/arm64`) image `ghcr.io/aansore/portus-server` directly — no local Go toolchain or reverse proxy container required:

```bash
cd server
cp .env.example .env
```

Edit `server/.env`:
- Set `PORTUS_VERSION=latest` (or pin a specific release tag such as `0.1.1`)
- Set `PORTUS_ENV=production`
- Set `PORTUS_BIND=127.0.0.1` if placing a reverse proxy (Caddy / Nginx / Traefik) on the same host, or `0.0.0.0` to expose `:8080` directly
- Generate a strong `JWT_SECRET`:
  ```bash
  openssl rand -hex 32
  ```
- Optionally configure `UPDATER_GITHUB_REPO=aansore/portus` and `UPDATER_PROXY_DOWNLOAD` (see [Updater Setup Guide](docs/UPDATER_SETUP.md)).

Start the server (default SQLite with WAL persistence in the `portus_data` volume):

```bash
docker compose up -d
```

To use **PostgreSQL 16** instead of SQLite, set `DB_DRIVER=postgres` and `DATABASE_URL=postgres://portus:<password>@postgres:5432/portus?sslmode=disable` in `server/.env`, then launch with the `postgres` profile:

```bash
docker compose --profile postgres up -d
```

Verify the server is healthy:

```bash
curl -i http://127.0.0.1:8080/health
# {"status":"ok","db":"sqlite"}
```

#### Reverse Proxy & Automatic HTTPS (Caddy Reference Configuration)

Place **Caddy 2** (or Nginx/Traefik) in front of `127.0.0.1:8080` to terminate TLS automatically and proxy WebSocket real-time sync (`/api/v1/sync/ws`) plus streaming updates (`/api/v1/updates/download`):

```caddyfile
sync.example.com {
    encode zstd gzip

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

> [!TIP]
> `flush_interval -1` ensures Caddy disables response buffering for `/api/v1/sync/ws` WebSocket notifications and `UPDATER_PROXY_DOWNLOAD=true` binary streams. When fronting with Caddy on the same machine, set `PORTUS_BIND=127.0.0.1` in `server/.env` so port `8080` is not exposed directly on public interfaces.

#### Running the Server Without Docker

```bash
cd server
JWT_SECRET=$(openssl rand -hex 32) SQLITE_PATH=./portus.db go run ./cmd/server
```

---

### 2. Desktop Development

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

### 3. Mobile Development (Android & iOS)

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

#### iOS (macOS + Xcode required)
1. Install **Xcode** from the Mac App Store and run `xcodebuild -runFirstLaunch`.
2. Add the Rust iOS target:
   ```bash
   rustup target add aarch64-apple-ios
   ```
3. Initialize and run/build from `client/`:
   ```bash
   cd client
   npx @tauri-apps/cli@2 ios init
   npx @tauri-apps/cli@2 ios dev
   # Release IPA:
   npx @tauri-apps/cli@2 ios build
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
