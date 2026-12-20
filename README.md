# Portus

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
| **Terminal Engine** | `xterm.js` (WebGL + Canvas fallback), 6 classic themes, bundled fonts (`JetBrains Mono`, `Source Code Pro`, `Hack`, `Fira Code`, `IBM Plex Mono`), search, clickable links, long-press key repeat (incl. macOS press-and-hold override & mobile hold-to-repeat) | Custom terminal renderer |
| **Split Panes & Broadcast** | Unlimited recursive horizontal/vertical splits + multi-session broadcast bar | Paid plans |
| **Local Terminal** | Built-in desktop local shell (`portable-pty`) | Paid plans |
| **SSH Authentication** | Password, Ed25519/RSA/ECDSA keys, certificates, SSH agent forwarding | Yes |
| **Jump Hosts & Proxies** | Recursive `ProxyJump` + HTTP CONNECT & SOCKS5 proxy support | Yes |
| **Mosh Support** | Mosh session bootstrap (`mosh-server`) & roaming descriptor | Yes |
| **SFTP Client** | Dual-pane local/remote browser (native), remote SFTP browser + upload/download (Web), `chmod`, inline text editor | Paid plans |
| **Port Forwarding** | Local (`-L`), Remote (`-R`), Dynamic SOCKS5 (`-D`) with live TX/RX stats | Paid plans |
| **Snippets & Batch Exec** | Parameterized `{{var}}` snippets + parallel multi-host execution drawer | Paid plans |
| **SSH Config Compatibility** | Import & export standard `~/.ssh/config` | Yes |
| **Platforms** | Web Browser, Linux, Windows, macOS (Apple Silicon & Intel), Android, iOS | Desktop, Mobile & Web |
| **Auto-Updater** | Self-hosted GitHub Releases proxy (`UPDATER_PROXY_DOWNLOAD` optional) | Vendor-managed |
| **Mobile Ergonomics** | Bottom nav, touch scrollback, pinch-to-zoom, IME-docked `Esc`/`Tab`/`Ctrl`/`Alt` bar | Yes |

---

## Directory Layout

```text
portus/
├── .dockerignore                        # Root Docker build context exclusions
├── .github/
│   └── workflows/
│       ├── ci.yml                       # Parallel Go, frontend TypeScript/Vite, and Tauri/Rust CI checks
│       └── release.yml                  # Multi-arch GHCR Docker image (Web UI + Server), Desktop, Android, and iOS builds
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
│   │   ├── patch-android-ime.mjs        # Android edge-to-edge IME WindowInsets resize & JS bridge
│   │   └── test-key-repeat.mjs          # Unit tests for TerminalKeyRepeatController
│   ├── src/
│   │   ├── App.tsx
│   │   ├── index.css
│   │   ├── main.tsx
│   │   ├── components/
│   │   │   ├── AdminUsersView.tsx       # Admin user CRUD, role toggle, password reset, device revocation
│   │   │   ├── BroadcastBar.tsx         # Multi-session terminal input broadcast bar
│   │   │   ├── CommandPalette.tsx       # Cmd/Ctrl+K global search across hosts, groups, snippets, tunnels
│   │   │   ├── HostModal.tsx            # Host, ProxyJump, HTTP/SOCKS5, auth, and protocol editor
│   │   │   ├── HostsView.tsx            # Nested group tree, tags, pinned hosts, connection history
│   │   │   ├── KeychainView.tsx         # SSH key vault, Ed25519 generator, ssh-copy-id deployment
│   │   │   ├── MobileNav.tsx            # Touch-first mobile navigation bar
│   │   │   ├── PortForwardView.tsx      # -L / -R / -D tunnel CRUD and live TX/RX byte telemetry
│   │   │   ├── RemoteEditorModal.tsx    # Built-in SFTP remote text editor
│   │   │   ├── SettingsView.tsx         # Themes, built-in fonts, session auto-lock, E2EE sync, password rotation, devices, updater
│   │   │   ├── SftpView.tsx             # Dual-pane native / Web SFTP browser with chmod, upload/download & drag-and-drop
│   │   │   ├── Sidebar.tsx              # Desktop navigation sidebar
│   │   │   ├── SnippetsView.tsx         # Grouped snippets with {{var}} prompts & multi-host execution
│   │   │   ├── SplitPaneTree.tsx        # Recursive horizontal/vertical split-pane layout tree
│   │   │   ├── SshConfigModal.tsx       # ~/.ssh/config import/export modal
│   │   │   ├── TerminalWorkspace.tsx    # Multi-tab terminal workspace manager
│   │   │   ├── TransferQueue.tsx        # Chunked SFTP upload/download queue with resume & progress
│   │   │   ├── UpdateModal.tsx          # In-app desktop update prompt and download progress
│   │   │   ├── VaultGate.tsx            # Master password unlock, Web 7-day unlock & Sign In & Pull
│   │   │   ├── VirtualKeyboardBar.tsx   # Customizable mobile terminal virtual key toolbar (IME-docked, hold-to-repeat)
│   │   │   └── XtermPane.tsx            # xterm.js terminal instance (WebGL/Canvas, search, web-links, key repeat)
│   │   ├── hooks/
│   │   │   ├── useMobileKeyboard.ts     # Mobile IME & visualViewport tracking
│   │   │   └── useUpdater.ts
│   │   ├── lib/
│   │   │   ├── keyRepeat.ts             # Cross-platform long-press terminal key-repeat fallback controller
│   │   │   ├── tauri.ts                 # Dual-runtime (Tauri IPC + Web browser) typed client API
│   │   │   ├── terminalStreamHub.ts     # Base64 terminal data stream dispatcher
│   │   │   ├── webBackend.ts            # Pure-browser E2EE vault sync, 7d cookie session, WebSSH WS, Web SFTP & Exec
│   │   │   └── webCrypto.ts             # Pure-JS @noble Argon2id, HKDF-SHA256 & AES-256-GCM (HTTP-safe)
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

## Quick Start & Connection Guide (服务端部署、网页版与客户端连接完整流程)

### 1. 自托管服务端与网页版部署 (Self-Hosted Server + Bundled Web UI via GHCR)

`server/docker-compose.yml` 直接拉取 GHCR 预构建的多架构镜像 `ghcr.io/aansore/portus-server`（支持 `linux/amd64` 与 `linux/arm64`），**镜像内已自带完整 Portus 网页版前端（静态 SPA + WebSSH/SFTP 网关）**，无需额外部署 Nginx/Node 容器；宿主机反代（Caddy / Nginx）按需单独配置即可。

#### 步骤 1：准备配置文件

```bash
cd server
cp .env.example .env
```

编辑 `server/.env`（重点核对以下参数）：

| 环境变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `PORTUS_VERSION` | `latest` | 镜像版本标签（建议使用 `latest` 或固定为 `0.2.4`） |
| `PORTUS_ENV` | `production` | 运行环境；`production` 下强制校验 `JWT_SECRET` |
| `PORTUS_BIND` | `0.0.0.0` | 宿主机监听地址；**直接 IP/局域网访问填 `0.0.0.0`**，本机前置 Caddy/Nginx 反代建议填 `127.0.0.1` |
| `PORT` | `8080` | **宿主机对外映射端口**（默认 `8080`，可按需修改如 `18080`；容器内始终监听 `8080` 并兼听 `$PORT`） |
| `JWT_SECRET` | **必填** | JWT 签名密钥；执行 `openssl rand -hex 32` 生成 64 位随机十六进制字符串填入 |
| `ACCESS_TOKEN_TTL` | `720h` | 原生端（桌面/移动）访问令牌与不活跃过期阈值（默认 `720h` = 30 天滑动活跃续期；Web 端强制上限 7 天） |
| `REFRESH_TOKEN_TTL` | `720h` | 刷新令牌默认有效期与不活跃过期时间（`720h` = 30 天，活跃使用自动顺延） |
| `ALLOW_PUBLIC_REGISTRATION` | `false` | 是否允许公开自助注册；**私有部署默认关闭 (`false`)**，由管理员后台添加账号 |
| `ADMIN_EMAIL` | `admin@portus.local` | 默认管理员邮箱；若库中尚无管理员，启动时自动创建该管理员（或将匹配该邮箱的既有用户提升为管理员） |
| `ADMIN_PASSWORD` | 空（自动生成） | 可选初始管理员密码；若留空且首次创建管理员，将在启动日志中**一次性打印随机 18 位强密码** |
| `DB_DRIVER` | `sqlite` | 数据库后端；默认嵌入式 `sqlite`（持久化于 `/data/portus.db`），团队版可改为 `postgres` |
| `UPDATER_GITHUB_REPO` | `aansore/portus` | 客户端检查更新的 GitHub 仓库 |
| `UPDATER_PROXY_DOWNLOAD` | `false` | 设为 `true` 时可通过自托管服务端代理转发更新安装包下载流量（需同步设置 `UPDATER_PUBLIC_BASE_URL`） |

快速生成密钥并写入 `.env` 示例：

```bash
sed -i "s/^JWT_SECRET=.*/JWT_SECRET=$(openssl rand -hex 32)/" .env
```

#### 步骤 2：启动服务端并获取初始管理员凭证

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

查看启动日志、管理员初始密码，并验证 `/health` 与网页版：

```bash
# 1. 确认容器状态为 Up (healthy)
docker compose ps

# 2. 查看日志（若 ADMIN_PASSWORD 留空，首次启动会在此打印默认管理员 Email 与 Password）
docker compose logs portus-server

# 3. 本机健康检查（加 --noproxy '*' 避免宿主机代理环境变量干扰）
curl --noproxy '*' -i http://127.0.0.1:${PORT:-8080}/health

# 4. 验证网页版首页已内置返回 HTML
curl --noproxy '*' -I http://127.0.0.1:${PORT:-8080}/
```

健康检查成功返回示例：

```http
HTTP/1.1 200 OK
Content-Type: application/json

{"status":"ok","db":"sqlite"}
```

#### 步骤 3（生产环境推荐）：配置反向代理与自动 HTTPS

同步流量、Web UI（`/`）、WebSocket（`/api/v1/sync/ws` 与 `/api/v1/web/ssh/ws`）及 Web SFTP 上传建议在公网环境下通过 **Caddy 2** 或 **Nginx** 终结 HTTPS（默认反代本机 `8080` 端口）：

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

> 修改后务必执行校验并重载：`sudo caddy validate --config /etc/caddy/Caddyfile && sudo systemctl reload caddy`。

**Nginx 参考配置：**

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

        # WebSocket (/api/v1/sync/ws & /api/v1/web/ssh/ws) 与下载流透传必需
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_buffering off;
        proxy_read_timeout 3600s;
    }
}
```

> [!TIP]
> - 反代目标端口需与 `.env` 中 `PORT=` 保持一致（默认为 `8080`）。
> - 若反代运行在宿主机，建议 `.env` 中设 `PORTUS_BIND=127.0.0.1`，防火墙只放行 `80`/`443`；若需局域网/公网 IP 直连，设 `PORTUS_BIND=0.0.0.0` 并放行 `${PORT}`。

---

### 2. 网页版使用与管理员用户管理 (Web App & Admin Management)

1. **打开网页版**：浏览器访问 `https://sync.example.com`（或局域网 `http://<服务器IP>:${PORT}`）。
2. **管理员首次登录**：由于公开注册已关闭，登录页仅提供登录表单。使用 `ADMIN_EMAIL`（默认 `admin@portus.local`）与初始密码登录（设备名称由浏览器自动识别）。
3. **7 天会话保持与超时锁定**：网页版登录后通过 `HttpOnly` 刷新 Cookie 在同台设备最长保持 **7 天** 登录状态（7 天到期后强制重新输入邮箱与主密码登录）。可在 **Settings -> Session & Auto-Lock** 中设置页面刷新与无操作锁定超时时间（或设为永不超时，超时/锁定后仅需重新输入主密码解锁）。
4. **立即修改主密码**：若使用系统自动生成的随机密码，登录后会引导前往 **Settings -> Change Master Password**。输入当前密码与新主密码后，客户端会在本地重新派生密钥并原子重加密上传 Vault。
5. **添加与管理成员账号（仅管理员可见）**：点击左侧导航栏（或移动端底部菜单）的 **Users**：
   - **创建账号**：点击 **Add User**，输入邮箱、显示名、角色（`user` / `admin`）与初始密码（支持一键生成高强度密码并复制，勾选「首次登录要求修改密码」）。
   - **成员生命周期管控**：支持一键切换角色、**禁用/启用账号**（禁用后服务端会立刻踢下线该账号的所有 Sync 与 WebSSH WebSocket 会话）、重置密码（支持可选清空其旧 Vault 以便重新初始化）、查看/远程吊销成员的任意已登录设备、**永久删除已吊销 (Revoked) 的设备记录**及删除账号。
   - **已吊销设备强制重新认证**：在用户设置或管理员后台手动吊销设备后，对应设备会自动下线锁定并要求重新使用邮箱与主密码完整登录。
6. **网页版操作能力**：
   - 支持主机/分组管理、Tag 与置顶、`Cmd/Ctrl + K` 全局搜索、SSH Config 导入导出。
   - 支持浏览器内直接打开 WebSocket SSH 终端（`xterm.js`、真彩色、多标签、自由分屏、广播输入、终端工具栏字号调整 `A-`/`A+` 及 `Ctrl/Cmd + =/-/0` 快捷键、`logout`/`exit` 正常退出自动关闭标签或分屏、移动端箭头虚拟键盘条长按连发不收起键盘）。
   - 支持 Web SFTP 远程文件浏览、创建目录、重命名、权限 `chmod`、在线文本编辑、拖拽/批量上传（最大 256 MiB）及文件流式下载。
   - 支持代码片段（占位符变量）与多主机并发批量执行（最大并发 8）。
   - 支持密钥链管理（服务端生成 Ed25519 密钥对、`ssh-copy-id` 一键部署公钥）及同步设备管理。
   - *原生端专属功能说明*：本地 Shell 终端（PTY）、本机端口绑定转发（`-L/-R/-D` 实际流量监听，规则可正常同步）及桌面自动更新仅限原生客户端。

---

### 3. 桌面端与移动端客户端接入流程 (Native Client Setup)

由于服务端默认关闭公开注册（`ALLOW_PUBLIC_REGISTRATION=false`），客户端界面中不再展示公开注册入口，**账号需由管理员在网页版 `Users` 中预先创建**。

1. 打开桌面端或移动端 Portus，在 **Portus Vault** 页面切换至 **Sync Server** 标签页（若已在本地建库，则进入 **Settings -> E2EE Self-Hosted Sync Server**）。
2. **Self-Hosted Sync Server URL**：填写服务端**纯基础地址**（例如 `https://sync.example.com` 或内网直连 `http://192.168.1.10:8080`），**不要**自行在末尾拼接 `/health` 或 `/api/v1`。服务器地址一经验证或登录即会**永久保存在本地**，后续锁定、退出或重登均无需重复输入。
3. 点击右侧 **Test Connection**，确认返回绿色 `Connected (... • status: ok, db: sqlite)`。
4. 输入管理员为你创建的 **Email** 与 **Master Password**（设备名称会自动获取当前主机名/设备型号），点击 **Sign In & Pull Encrypted Vault**。
5. 客户端向服务端拉取账号 `kdf_salt` 与参数后，在本地通过 `Argon2id + HKDF-SHA256` 派生 `db_key` 与 `sync_enc_key`，初始化本地加密库并拉取解密你的 Hosts、Groups、SSH Keys、Snippets 与 Tunnel 规则，同时建立 WebSocket 实时增量同步。
6. **客户端自动锁定设置**：可在 **Settings -> Session & Auto-Lock** 中设置应用退出/空闲自动锁定超时时间或设为「永不锁定」，避免每次重启应用都重复输入主密码。
7. **临时密码改密**：若管理员勾选了首次登录改密，请在登录后前往 **Settings -> Change Master Password** 设置你的专属主密码。
8. **桌面端自托管在线更新（可选）**：进入 **Settings -> Updates & About Portus -> Custom Self-Hosted Updater Server URL** 填入服务端基础地址即可。

#### 无 Docker 环境直接源码运行

```bash
# 1. 先构建网页版静态资源（可选，若需要内置网页版）
cd client && npm install && npm run build

# 2. 启动 Go 服务端
cd ../server
JWT_SECRET=$(openssl rand -hex 32) \
  WEB_DIST_DIR=../client/dist \
  SQLITE_PATH=./portus.db \
  go run ./cmd/server
```

---

### 4. 常见问题排查 (Troubleshooting)

1. **`Sync error: Server health check received an empty HTTP 200 OK response from https://.../health`**
   - **原因**：Portus 自身的 `/health` 接口**永远会返回 JSON**（`{"status":"ok","db":"sqlite"}`），绝不会返回空响应体 200 OK。当看到该报错时，说明外部反向代理（如 Caddy / Nginx / CDN / 负载均衡）自己直接返回了空 HTTP 200 OK，**请求并没有真正转发到 Portus 后端**（常见于 Caddyfile 中对应域名块缺失或写错了 `reverse_proxy`、存在空的站点块、或者路由 matcher 未命中）。
   - **排查步骤**：
     1. 先绕过反代验证本机后端正常：
        ```bash
        curl --noproxy '*' -i http://127.0.0.1:8080/health
        ```
        此处必须看到 `{"status":"ok","db":"sqlite"}`。
     2. 再检查通过域名的实际响应头与响应体：
        ```bash
        curl -i https://sync.example.com/health
        ```
        观察是否缺少 `{"status":"ok",...}` 且存在多余或异常的 `Server` 响应头。
     3. 核对 `/etc/caddy/Caddyfile` 包含完整 `reverse_proxy 127.0.0.1:8080`（若 `.env` 修改过 `PORT`，需保持端口一致，参考上文第 3 步），运行 `sudo caddy validate --config /etc/caddy/Caddyfile && sudo systemctl reload caddy`。

2. **`curl: (56) Recv failure: Connection reset by peer`（例如 `curl --noproxy '*' -i http://127.0.0.1:8080/health`）**
   - **端口错位（最常见于旧版 `docker-compose.yml`）**：旧配置中若把宿主自定义端口（如 `PORT=18080`）直接传入容器环境变量且只映射 `18080:8080`，会导致容器内监听 `18080` 而宿主机把流量转往容器 `8080`，外部访问立即被 RST 重置。服务端现已在容器内默认强制绑定 IPv4 `0.0.0.0` + best-effort IPv6 `[::]`，并在 `PORTUS_IN_DOCKER=true` 且 `PORT!=8080` 时同时兼听 `8080` 与 `$PORT`。仍建议同步更新至最新版 `server/docker-compose.yml` 后执行 `docker compose pull && docker compose up -d`。
   - **缺少 `JWT_SECRET` 导致重启循环**：`PORTUS_ENV=production` 下未设置 `JWT_SECRET` 会让进程退出重启；请用 `docker compose logs portus-server` 查看日志，并确认 `.env` 已写入 `openssl rand -hex 32` 生成的 64 位密钥。
   - **协议混用**：请勿用 `http://` 请求仅开放 HTTPS 的反代端口。

3. **客户端提示 `expected JSON ... but received HTML` 或 403/405**
   - 确认填写的 Sync Server URL 是**纯根域名**，而非子路径或另一套服务。
   - 若反代把 `http://` 301/302 重定向到 `https://`，`POST` 登录请求会被转成 `GET` 而失败；客户端 URL 请直接填写 `https://...`。
   - 若服务端 `ALLOW_PUBLIC_REGISTRATION=false`，公开注册将返回 `403 public registration is disabled by server administrator` 提示，请使用管理员创建的账号通过 **Sign In & Pull** 登录。

4. **Docker 运行报 `sqlite: unable to open database file: out of memory (14)`**
   - 宿主机挂载 `/data` 权限非 `10001:10001` 导致无法创建 SQLite WAL 文件；请升级至 `0.2.4` / `latest` 镜像（自带 `docker-entrypoint.sh` 自动修正目录权限）。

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
