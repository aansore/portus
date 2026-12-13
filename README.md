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

## Quick Start & Connection Guide (服务端部署与客户端连接完整流程)

### 1. 自托管服务端部署 (Self-Hosted Server via GHCR)

`server/docker-compose.yml` 直接拉取 GHCR 预构建的多架构镜像 `ghcr.io/aansore/portus-server`（支持 `linux/amd64` 与 `linux/arm64`），无需在服务器上安装 Go 编译环境，也不绑定 Caddy 容器（反向代理与 HTTPS 可由宿主机 Caddy / Nginx 独立接管）。

#### 步骤 1：准备配置文件

```bash
cd server
cp .env.example .env
```

编辑 `server/.env`（重点核对以下参数）：

| 环境变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `PORTUS_VERSION` | `latest` | 镜像版本标签（建议使用 `latest` 或固定为 `0.1.1`） |
| `PORTUS_ENV` | `production` | 运行环境；`production` 下强制校验 `JWT_SECRET` |
| `PORTUS_BIND` | `0.0.0.0` | 宿主机监听地址；**直接通过 IP/局域网访问填 `0.0.0.0`**，本机前置 Caddy/Nginx 反代建议填 `127.0.0.1` |
| `PORT` | `8080` | **宿主机对外映射端口**（容器内部始终监听 `8080`，可安全改写为如 `18080` 而不会导致端口错位） |
| `JWT_SECRET` | **必填** | JWT 签名密钥；请先执行 `openssl rand -hex 32` 生成 64 位随机十六进制字符串填入 |
| `DB_DRIVER` | `sqlite` | 数据库后端；默认嵌入式 `sqlite`（数据持久化于 `portus_data` 卷的 `/data/portus.db`），团队版可改为 `postgres` |
| `UPDATER_GITHUB_REPO` | `aansore/portus` | 客户端检查更新的 GitHub 仓库 |
| `UPDATER_PROXY_DOWNLOAD` | `false` | 设为 `true` 时可通过自托管服务端代理转发更新安装包下载流量（需同步设置 `UPDATER_PUBLIC_BASE_URL`） |

快速生成密钥并写入 `.env` 示例：

```bash
sed -i "s/^JWT_SECRET=.*/JWT_SECRET=$(openssl rand -hex 32)/" .env
```

#### 步骤 2：启动服务端并验证健康检查

```bash
# 拉取最新镜像并后台启动（默认 SQLite）
docker compose pull
docker compose up -d
```

如团队使用 **PostgreSQL 16**，请在 `.env` 中设置 `DB_DRIVER=postgres` 与 `DATABASE_URL=postgres://portus:<password>@postgres:5432/portus?sslmode=disable`，然后执行：

```bash
docker compose --profile postgres pull
docker compose --profile postgres up -d
```

验证容器运行状态、日志及 `/health` 接口：

```bash
# 1. 确认容器状态为 Up (healthy)
docker compose ps

# 2. 查看启动日志（应看到 "Portus server listening on :8080 (db=sqlite)"）
docker compose logs -f portus-server

# 3. 本机健康检查（加 --noproxy '*' 可避免宿主机代理环境变量干扰）
curl --noproxy '*' -i http://127.0.0.1:${PORT:-8080}/health
```

健康检查成功返回示例：

```http
HTTP/1.1 200 OK
Content-Type: application/json

{"status":"ok","db":"sqlite"}
```

#### 步骤 3（生产环境推荐）：配置反向代理与自动 HTTPS

同步端到端加密流量和实时 WebSocket（`/api/v1/sync/ws`）建议在公网环境下通过 **Caddy 2** 或 **Nginx** 终结 HTTPS：

**Caddy 2 参考配置 (`/etc/caddy/Caddyfile`)：**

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

**Nginx 参考配置：**

```nginx
server {
    listen 443 ssl http2;
    server_name sync.example.com;

    # ssl_certificate / ssl_certificate_key ...
    client_max_body_size 20m;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # WebSocket (/api/v1/sync/ws) & Updater 下载流透传必需
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_buffering off;
        proxy_read_timeout 3600s;
    }
}
```

> [!TIP]
> - Caddy 中设置 `flush_interval -1`、Nginx 中设置 `proxy_buffering off` 与 `Upgrade`/`Connection` 头，可确保 `/api/v1/sync/ws` 实时推送与 `UPDATER_PROXY_DOWNLOAD=true` 安装包流式下载正常工作。
> - 若反向代理与 Portus 运行在同一台机器上，建议在 `server/.env` 中设置 `PORTUS_BIND=127.0.0.1`，并在防火墙/安全组仅开放 `80`/`443`；若客户端不经过域名反代而直接连接 IP:端口，则需设置 `PORTUS_BIND=0.0.0.0` 并放行宿主机 `${PORT}`（默认 `8080`）端口。

#### 无 Docker 环境直接源码运行

```bash
cd server
JWT_SECRET=$(openssl rand -hex 32) SQLITE_PATH=./portus.db go run ./cmd/server
```

---

### 2. 客户端配置与连接流程 (Client Setup & Multi-Device Sync)

#### 场景 A：首次使用（第一台设备注册云端账号）

你可以采用以下任一方式完成首台设备接入：

- **方式 1：启动向导直接注册同步（推荐）**
  1. 打开 Portus 客户端，在 **Portus Vault** 页面顶部切换至 **Sync Server** 标签页，模式选择 **Register**。
  2. **Self-Hosted Sync Server URL**：填写服务端**纯基础地址**（例如 `https://sync.example.com` 或无反代内网直连 `http://192.168.1.10:8080`）。**不要**自行在末尾拼接 `/health` 或 `/api/v1`。
  3. 点击输入框右侧的 **Test Connection** 按钮，确认提示绿色 `Connected (... • status: ok, db: sqlite)`。
  4. 填写 **Email**、**Master Password** 与 **Device Name**（例如 `MacBook Pro`）。
     > [!IMPORTANT]
     > **Master Password（主密码）** 仅在本地通过 `Argon2id + HKDF-SHA256` 派生 SQLCipher 与 AES-256-GCM 密钥，**永不会上传到服务端**。请务必牢记该主密码，多端同步时必须输入完全相同的主密码。
  5. 点击 **Create Account & Initialize**，客户端会自动完成账号注册、初始化本地加密库并建立 WebSocket 实时同步。

- **方式 2：先建本地 Vault，稍后再开启同步**
  1. 在 **Create Vault** 标签页设置主密码并初始化本地加密库。
  2. 进入主界面左侧/底部 **Settings -> E2EE Self-Hosted Sync Server**，切换为 **Register New Account**。
  3. 输入服务端基础 URL 并点击 **Test Connection** 验证连通，再输入 Email、**与本地 Vault 一致的 Master Password** 与设备名，点击 **Register & Sync**。

#### 场景 B：新增设备接入（多端同步）

1. 在第二台电脑或手机打开 Portus，于 **Portus Vault** 切换到 **Sync Server -> Sign In & Pull**（若本地已建库，则进入 **Settings -> E2EE Self-Hosted Sync Server -> Login Existing Account**）。
2. 输入**同一服务端基础 URL**，先点 **Test Connection** 确认可达。
3. 输入注册时的 **Email** 与**完全一致的 Master Password**，点击 **Sign In & Pull Encrypted Vault**。
4. 客户端向服务端请求账号 `kdf_salt` 与参数后在本地重新派生 `sync_enc_key`，拉取加密数据并在本地解密还原 Hosts、Groups、SSH Keys、Snippets 与 Port Forwarding 规则。

#### 场景 C：已授权设备管理 & 自托管在线更新（桌面端）

- **查看与远程吊销设备**：登录同步后，在 **Settings -> E2EE Self-Hosted Sync Server -> Authorized Devices** 查看所有已登录设备的在线状态与最后活跃时间；点击目标设备右侧 **Revoke** 可立即作废其 JWT/Refresh Token 并踢下线。
- **配置自托管更新源（可选）**：桌面端进入 **Settings -> Updates & About Portus -> Custom Self-Hosted Updater Server URL**，填写服务端基础地址（例如 `https://sync.example.com`），客户端会自动请求 `/api/v1/updates/{{target}}/{{arch}}/{{current_version}}` 并使用内置 Ed25519 公钥校验签名。

---

### 3. 常见问题排查 (Troubleshooting)

1. **`curl: (56) Recv failure: Connection reset by peer`**
   - **端口映射错位（常见于旧版 `docker-compose.yml`）**：旧版中 `.env` 修改了 `PORT`（如 `PORT=18080`）会导致容器内部改监听 `18080`，而端口映射仍写死 `...:8080`，容器外部访问就会立刻被 RST 重置。请更新 `docker-compose.yml`（容器内部 `PORT` 固定 `"8080"`，仅宿主机侧使用 `${PORT:-8080}:8080`）后重启 `docker compose up -d`。
   - **缺少 `JWT_SECRET` 导致重启循环**：`PORTUS_ENV=production` 时未设置 `JWT_SECRET` 会让服务退出重启；请检查 `docker compose logs portus-server` 并确认 `.env` 中已写入 `openssl rand -hex 32` 生成的密钥。
   - **协议/代理干扰**：确认没有用 `http://` 访问只开 HTTPS 的端口，或终端存在代理时使用 `curl --noproxy '*' -i http://127.0.0.1:${PORT:-8080}/health` 测试。
2. **客户端报错 `HTTP request error: error decoding response body` 或 `expected JSON ... but received HTML`**
   - 请先使用输入框旁的 **Test Connection** 检查 `/health`：如果服务端地址填成了其他网站/反代默认欢迎页/Cloudflare 拦截页、或路径写错，服务端返回了 HTML 或空响应体，即会触发解码错误。最新客户端会明确提示实际 HTTP 状态码、`Content-Type` 及响应体预览片段。
   - **HTTP 跳转 HTTPS**：若反代将 `http://` `301/302` 重定向至 `https://`，`POST` 登录/注册请求可能被重定向为 `GET` 并返回 `405` 或 HTML 页面；请在客户端直接填写 `https://...`。
   - **响应压缩**：Portus 客户端已内置纯 Rust `gzip` / `deflate` / `brotli` 自动解压（如 Caddy 开启了 `zstd` 且反代强制压缩，建议在反代配置中仅启用 `encode gzip`）。
3. **Docker 运行报 `sqlite: unable to open database file: out of memory (14)`**
   - 宿主机挂载 `/data` 权限非 `10001:10001` 导致无法创建 WAL 文件；请执行 `docker compose pull && docker compose up -d` 升级至包含 `docker-entrypoint.sh` 自动修正权限的最新 `0.1.1` / `latest` 镜像。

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
