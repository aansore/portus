# Portus

[English](README.md) | 简体中文

**Portus** 是一款自托管（Self-Hosted）、零知识端到端加密（E2EE）的跨平台 SSH、Mosh、SFTP 与端口转发客户端，旨在成为 Termius 的开源替代方案。

基于 **Tauri v2**、**Rust**、**React 18 + xterm.js** 以及轻量级 **Go 1.24** 自托管同步、网页版与更新服务端构建，Portus 使用 **SQLCipher** 与 **AES-256-GCM** 在本地加密存储你的凭证，同时支持在 **Web、Linux、Windows、macOS、Android 与 iOS** 之间安全同步主机、密钥、代码片段与隧道规则。

---

## 架构概览

```mermaid
flowchart TB
    subgraph NativeClient["Portus 原生客户端 (桌面端与移动端 - Tauri v2)"]
        UI["React 18 + TypeScript + TailwindCSS + Zustand"]
        XTerm["xterm.js 工作区 (WebGL / Canvas, 分屏, 广播输入, 虚拟键盘)"]
        IPC["Tauri v2 IPC (命令调用与流式事件)"]

        subgraph RustCore["Rust 核心引擎 (portus_lib)"]
            Crypto["密码学 (Argon2id, HKDF-SHA256, AES-256-GCM, Ed25519)"]
            Vault["SQLCipher 本地加密保险库与 ~/.ssh/config 解析器"]
            Net["SSH / ProxyJump / HTTP & SOCKS5 (russh), SFTP (russh-sftp), 端口转发 (-L/-R/-D)"]
            Local["本地 PTY (portable-pty, 桌面端) 与 Mosh 引导器"]
            SyncClient["E2EE 同步客户端与自托管更新器"]
        end
    end

    subgraph WebClient["Portus 网页客户端 (随 Docker 镜像部署于 /)"]
        WebUI["React SPA + @noble Argon2id / HKDF / AES-256-GCM (7 天 HttpOnly Cookie 与空闲锁定)"]
    end

    subgraph Server["自托管 Portus 服务端 (Docker / Go 1.24)"]
        Proxy["外部反向代理 (如 Caddy 2 / Nginx + TLS)"]
        API["Fiber v2 API (认证, 管理员 CRUD, 同步, WebSSH/SFTP 网关, 更新器, 静态 SPA)"]
        DB["SQLite (WAL, 纯 Go) 或 PostgreSQL 16 (pgx/v5)"]
        GH["GitHub Releases (latest.json 与签名安装包)"]
    end

    UI --> XTerm
    UI --> IPC
    XTerm --> IPC
    IPC --> RustCore
    Crypto --> Vault
    Vault --> SyncClient
    SyncClient -- "HTTPS REST 与 WSS (仅密文)" --> Proxy
    SyncClient -- "更新检查 / 下载" --> Proxy
    WebUI -- "HTTPS REST, 管理 API, 同步 WS 与 WebSSH/SFTP WS" --> Proxy
    Proxy --> API
    API --> DB
    API -. "缓存元数据 / 代理流式下载" .-> GH
```

### 零知识加密与私有访问安全模型
1. **主密钥派生**：解锁保险库或登录网页版时，客户端使用 **Argon2id** 结合你的主密码与账户专属盐值派生主密钥（原生端使用 Rust，浏览器端使用纯 JS `@noble/hashes`，确保 HTTPS 与局域网纯 HTTP 环境下均可正常工作）。
2. **密钥分离 (`HKDF-SHA256`)**：主密钥被拆分为彼此独立的子密钥：
   - `db_key` — 用于解锁本地 **SQLCipher** 数据库（原生客户端）。
   - `sync_enc_key` — 在上传前于客户端侧使用 **AES-256-GCM** + AAD 加密/解密同步的保险库数据。
   - `auth_verifier` — 在登录或创建账号时发送至服务端（服务端会再次使用 Argon2id 哈希存储；绝不会接触或存储你的主密码与保险库解密密钥）。
3. **关闭公开注册与管理员管控**：公开自助注册**默认关闭**（`ALLOW_PUBLIC_REGISTRATION=false`），确保私有部署仅限受邀成员访问。管理员可创建/管理账号、分配角色（`admin` / `user`）、重置密码、禁用用户以及实时吊销/删除设备。
4. **设备管理、会话保持与即时吊销**：
   - **网页版**：通过 `HttpOnly` 刷新 Cookie 在刷新页面后最长保持 **7 天** 登录状态，并支持自定义无操作锁定超时时间（7 天内解锁仅需输入主密码，超过 7 天需重新完整登录）。
   - **桌面端与移动端**：访问令牌与刷新令牌采用 **30 天 (`720h`) 滑动不活跃过期策略**——活跃使用的客户端可持续保持登录，超过 30 天未活跃的设备需重新认证。同时支持跨应用重启的自动锁定超时设置（包括「永不锁定」或「退出即锁定」），并永久保存同步服务器地址。
   - **同设备名单一会话与即时吊销**：每个账户在 **Authorized Devices** 中按归一化设备名最多保留一条有效记录；使用相同设备名重新登录会刷新该记录并立即使旧令牌与 WebSocket 失效。吊销设备或禁用用户也会立即终止活跃会话，且已吊销的设备记录支持永久删除。

---

## 与 Termius 功能对比

| 功能维度 | Portus | Termius |
| :--- | :--- | :--- |
| **授权与部署** | 开源、自托管 Go 服务端（SQLite 或 PostgreSQL） | 闭源 SaaS 云同步（付费分级） |
| **内置网页版** | 随 Docker 镜像部署于 `/`（WebSocket SSH 终端、SFTP、代码片段、密钥链、管理员后台） | 付费 / 云端网页客户端 |
| **访问控制** | 私有优先：默认关闭公开注册 + 管理员用户/设备管理界面 | 团队版 |
| **保险库加密与同步** | 本地 SQLCipher + 客户端 AES-256-GCM E2EE 同步，支持防抖推送与 WebSocket 实时同步 | 云端 E2EE 同步（闭源） |
| **远程设备吊销** | 内置按设备 JWT/Refresh Token 吊销与实时 WS/SSH 强制下线 | 付费版 |
| **终端引擎** | `xterm.js`（WebGL + Canvas 回退）、7 套主题（6 套经典暗色 + GitHub Light）、可选光标样式（方块 `block` / 下划线 `underline` / 竖线 `bar`，含实时预览与桌面端工具栏快捷切换）、内置字体（`JetBrains Mono`、`Source Code Pro`、`Hack`、`Fira Code`、`IBM Plex Mono`）、工具栏字号调整按钮（`A-`/`A+`、`Ctrl/Cmd + =/-/0`）、搜索、可点击链接、长按连发（含 macOS press-and-hold 覆盖与移动端长按连发）、`logout`/`exit` 正常退出自动关闭标签或分屏 | 自研终端渲染器 |
| **分屏与广播输入** | 无限层级水平/垂直递归分屏 + 多会话同步广播输入栏 | 付费版 |
| **本地终端** | 内置桌面端本地 Shell（`portable-pty`；已移除 PC 端左侧导航按钮且在移动端自动隐藏） | 付费版 |
| **SSH 认证** | 密码、Ed25519/RSA/ECDSA 密钥、证书、SSH Agent 转发 | 支持 |
| **跳板机与代理** | 递归 `ProxyJump` + HTTP CONNECT 与 SOCKS5 代理 | 支持 |
| **Mosh 支持** | Mosh 会话引导（`mosh-server`）与漫游描述符 | 支持 |
| **SFTP 客户端** | 原生端双栏本地/远程文件浏览（支持 Android 存储权限与系统文件选择器上传）、递归文件与文件夹拖拽上传/下载（原生 OS 拖入、网页端 `webkitGetAsEntry()` 与文件夹选择器、服务端 ZIP 目录打包下载、悬浮拖放下载坞）、显式关闭连接、`chmod` 权限修改、内置文本编辑器 | 付费版 |
| **端口转发** | 本地（`-L`）、远程（`-R`）、动态 SOCKS5（`-D`），含实时收发流量统计 | 付费版 |
| **代码片段与批量执行** | 支持 `{{var}}` 占位符变量与多主机并发批量执行抽屉 | 付费版 |
| **SSH Config 兼容** | 导入与导出标准 `~/.ssh/config` | 支持 |
| **多语言支持 (i18n)** | 内置英文（`en`）与简体中文（`zh`），可在设置页及保险库解锁页实时切换（仅当前设备本地保存） | 部分支持 |
| **支持平台** | 浏览器网页版、Linux、Windows、macOS（Apple Silicon 与 Intel）、Android（按架构拆分瘦身 APK + 通用 AAB）、iOS | 桌面端、移动端与网页版 |
| **自动更新** | 自托管 GitHub Releases 代理（可选 `UPDATER_PROXY_DOWNLOAD`） | 厂商托管 |
| **移动端体验** | 自适应状态栏与刘海屏安全边距、返回键保护（更多子页面返回「更多」，其他页面返回「主机」，双击退出）、悬浮液态玻璃胶囊底部导航栏、内嵌分组 **更多 (More)** 中心（终端外观设置、会话与自动锁定、E2EE 同步、更新与关于）、紧凑可收起主机分组栏、跨设备同步且可删除/清空的最近连接历史、触控滚动缓冲、双指捏合缩放字号、贴合软键盘顶部的 `Esc`/`Tab`/`Ctrl`/`Alt` 与箭头图标虚拟按键（长按连发不收起键盘） | 支持 |
| **品牌标识与布局** | Web、桌面端、Android、iOS 与应用内界面统一浅色默认 Portus 锚点 LOGO（同时保留深色变体自适应切换）；参照 macOS 27 与 iOS 27 风格的液态玻璃视觉重构，支持浅色（Light）、深色（Dark）与跟随系统主题（首帧零闪烁预注入、个性化设置按设备保存）；桌面端侧边导航栏可收起（移除左下角主题按钮）；所有删除操作统一弹出 `ConfirmDialog` 确认框；代码片段列表仅显示名称、点击直接编辑 | 支持 |

---

## 目录结构

```text
portus/
├── .dockerignore                        # 根目录 Docker 构建上下文忽略规则
├── .github/
│   └── workflows/
│       ├── ci.yml                       # 并行 Go、前端 TypeScript/Vite 与 Tauri/Rust CI 校验
│       └── release.yml                  # 多架构 GHCR Docker 镜像（网页版 + 服务端）、桌面端、Android 分架构 APK/AAB 与 iOS 构建
├── .gitignore
├── README.md
├── README_ZH.md
├── docs/
│   ├── CI_CD_SETUP.md                   # Secrets 说明、分支保护与 Tag 发版指南
│   └── UPDATER_SETUP.md                 # Tauri 签名密钥、Go 更新器配置与接口验证
├── client/
│   ├── index.html
│   ├── package.json
│   ├── package-lock.json
│   ├── postcss.config.js
│   ├── tailwind.config.js
│   ├── tsconfig.json
│   ├── tsconfig.node.json
│   ├── vite.config.ts
│   ├── public/                          # 统一浅色/深色网页版 Favicon、Apple Touch 图标、PWA 图标与 manifest.webmanifest
│   ├── scripts/
│   │   ├── generate-brand-icons.py      # 4 倍超采样浅色 + 深色统一品牌图标生成脚本（Web、桌面端与移动端）
│   │   ├── patch-android-ime.mjs        # Android 全面屏 IME/刘海边距、自适应系统栏、返回键拦截、存储桥接与浅色自适应图标补丁
│   │   ├── test-android-patch.mjs       # Android 补丁脚本幂等性、XML 合法性、浅色图标、系统栏、返回键与存储桥接测试
│   │   ├── test-i18n.mjs                # 中英文翻译键一致性与占位符插值单元测试
│   │   ├── test-key-repeat.mjs          # TerminalKeyRepeatController 单元测试
│   │   ├── test-terminal-ux.mjs         # 移动端虚拟按键长按连发与终端标签/分屏自动关闭单元测试
│   │   ├── test-ui-layout.mjs           # hostGroupsUi 辅助函数与浅色/深色统一品牌图标/清单/Dockerfile 校验测试
│   │   ├── test-v027-features.mjs       # 主题/光标辅助函数、SFTP 拖拽工具、CSS 变量与侧边栏校验测试
│   │   └── test-v030-features.mjs       # mobileBackNav、deviceSettings、液态玻璃 Token、代码片段与 ConfirmDialog 覆盖测试
│   ├── src/
│   │   ├── App.tsx
│   │   ├── index.css
│   │   ├── main.tsx
│   │   ├── i18n/
│   │   │   ├── core.ts                  # 纯函数语言检测、本地持久化与插值工具
│   │   │   ├── en.ts                    # 英文界面词典
│   │   │   ├── zh.ts                    # 简体中文界面词典
│   │   │   └── index.ts                 # React useI18n() Hook 与导出
│   │   ├── components/
│   │   │   ├── AdminUsersView.tsx       # 管理员用户 CRUD、角色切换、密码重置与带确认框的设备吊销/删除
│   │   │   ├── BroadcastBar.tsx         # 多会话终端同步广播输入栏
│   │   │   ├── CommandPalette.tsx       # Cmd/Ctrl+K 全局搜索（主机、分组、代码片段、隧道）
│   │   │   ├── ConfirmDialog.tsx        # 统一液态玻璃风格危险操作二次确认弹窗
│   │   │   ├── HostModal.tsx            # 主机、ProxyJump、HTTP/SOCKS5、认证、协议编辑与带确认删除按钮
│   │   │   ├── HostsView.tsx            # 可收起横向分组与标签筛选卡片、主机卡片与跨设备同步可删除/清空连接历史
│   │   │   ├── KeychainView.tsx         # SSH 密钥库、Ed25519 生成器与 ssh-copy-id 部署
│   │   │   ├── MobileMoreView.tsx       # 移动端内嵌分组「更多」中心（终端外观设置、主题/语言、会话与自动锁定、E2EE 同步、更新与关于）
│   │   │   ├── MobileNav.tsx            # 悬浮液态玻璃胶囊风格移动端底部导航栏
│   │   │   ├── PortForwardView.tsx      # -L / -R / -D 隧道管理与实时 TX/RX 字节统计
│   │   │   ├── PortusLogo.tsx           # 自适应浅色/深色内联 SVG Portus 品牌 LOGO 组件
│   │   │   ├── RemoteEditorModal.tsx    # 内置 SFTP 远程文本编辑器
│   │   │   ├── SettingsView.tsx         # 按设备本地保存的个性化设置（移动端支持按焦点分区显示）、自动锁定、E2EE 同步、设备与更新
│   │   │   ├── SftpView.tsx             # 原生端双栏 / 网页端 SFTP 浏览，含连接状态点、拖拽、ZIP 下载与删除确认
│   │   │   ├── Sidebar.tsx              # 可收起液态玻璃桌面端侧边导航栏
│   │   │   ├── SnippetsView.tsx         # 仅显示名称的可点击代码片段列表（含编辑器删除按钮与批量执行）
│   │   │   ├── SplitPaneTree.tsx        # 递归水平/垂直分屏布局树
│   │   │   ├── SshConfigModal.tsx       # ~/.ssh/config 导入/导出弹窗
│   │   │   ├── TerminalWorkspace.tsx    # 多标签终端工作区管理器（含光标样式快捷切换按钮）
│   │   │   ├── TransferQueue.tsx        # 支持断点续传与进度的分块 SFTP 传输队列
│   │   │   ├── UpdateModal.tsx          # 桌面端应用内更新提示与下载进度弹窗
│   │   │   ├── VaultGate.tsx            # 主密码解锁、网页版 7 天解锁与登录拉取入口
│   │   │   ├── VirtualKeyboardBar.tsx   # 可自定义移动端终端虚拟按键栏（贴合软键盘、长按连发）
│   │   │   └── XtermPane.tsx            # xterm.js 终端实例（WebGL/Canvas、搜索、链接、长按连发）
│   │   ├── hooks/
│   │   │   ├── useMobileKeyboard.ts     # 移动端 IME 与 visualViewport 监听
│   │   │   └── useUpdater.ts
│   │   ├── lib/
│   │   │   ├── deviceSettings.ts        # 按设备本地保存的个性化设置归一化与持久化工具
│   │   │   ├── hostGroupsUi.ts          # 主机分组收起状态持久化与当前筛选摘要纯函数工具
│   │   │   ├── keyRepeat.ts             # 跨平台终端长按连发回退控制器
│   │   │   ├── mobileBackNav.ts         # LIFO 弹窗返回栈与移动端双击返回退出状态机
│   │   │   ├── sftpDragDrop.ts          # SFTP 文件/文件夹拖拽载荷、路径清洗、网页端递归遍历与面板命中检测
│   │   │   ├── tauri.ts                 # 双运行时（Tauri IPC + 浏览器）强类型客户端 API
│   │   │   ├── terminalStreamHub.ts     # Base64 终端数据流分发中心
│   │   │   ├── terminalTabs.ts          # 终端分屏树与标签移除纯函数工具
│   │   │   ├── theme.ts                 # UI 主题（浅色/深色/跟随系统）与终端光标样式归一化、缓存与应用工具
│   │   │   ├── virtualKeyTouch.ts       # 移动端虚拟按键连发、滑动取消与箭头键映射控制器
│   │   │   ├── webBackend.ts            # 纯浏览器 E2EE 保险库同步、7 天 Cookie 会话、WebSSH WS、Web SFTP 与批量执行
│   │   │   └── webCrypto.ts             # 纯 JS @noble Argon2id、HKDF-SHA256 与 AES-256-GCM（HTTP 兼容）
│   │   ├── store/
│   │   │   └── usePortusStore.ts        # 全局 Zustand 状态管理
│   │   ├── themes/
│   │   │   ├── terminalFonts.ts         # 离线内置字体（JetBrains Mono、Source Code Pro、Hack、Fira Code、IBM Plex Mono）
│   │   │   └── terminalThemes.ts        # Dracula、Nord、Solarized Dark、One Dark、Tokyo Night、Catppuccin Mocha、GitHub Light
│   │   └── types/
│   │       └── index.ts
│   └── src-tauri/
│       ├── Cargo.lock
│       ├── Cargo.toml
│       ├── build.rs
│       ├── tauri.conf.json
│       ├── capabilities/
│       │   ├── default.json             # 桌面端权限（core、updater、process restart/exit）
│       │   └── mobile.json              # Android 与 iOS 权限
│       ├── icons/
│       │   ├── 32x32.png
│       │   ├── 128x128.png
│       │   ├── 128x128@2x.png
│       │   ├── icon.icns
│       │   └── icon.ico
│       └── src/
│           ├── lib.rs                   # Tauri 构建器、插件与命令注册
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
    ├── Dockerfile                       # 多阶段 Vite 网页版 + Go 静态编译 -> Alpine 3.21 镜像
    ├── docker-compose.yml               # 直接使用 GHCR 镜像部署（ghcr.io/aansore/portus-server）+ 可选 postgres profile
    ├── docker-entrypoint.sh             # UID/GID 10001 目录权限修正与 su-exec 启动脚本
    ├── .env.example
    ├── go.mod
    ├── go.sum
    ├── cmd/server/
    │   ├── main.go
    │   ├── listener.go                  # 加固的 IPv4 + best-effort IPv6 与 Docker 双端口监听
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

## 快速开始与连接完整流程

### 1. 自托管服务端与网页版部署 (GHCR)

`server/docker-compose.yml` 直接拉取 GHCR 预构建的多架构镜像 `ghcr.io/aansore/portus-server`（支持 `linux/amd64` 与 `linux/arm64`），**镜像内已自带完整 Portus 网页版前端（静态 SPA + WebSSH/SFTP 网关）**，无需额外部署 Nginx/Node 容器；宿主机反代（Caddy / Nginx）按需单独配置即可。

#### 步骤 1：准备配置文件

```bash
cd server
cp .env.example .env
```

编辑 `server/.env`（重点核对以下参数）：

| 环境变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `PORTUS_VERSION` | `latest` | 镜像版本标签（建议使用 `latest` 或固定为 `0.3.3`） |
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

### 2. 网页版使用与管理员用户管理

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

### 3. 桌面端与移动端客户端接入流程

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

### 4. 常见问题排查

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
   - 宿主机挂载 `/data` 权限非 `10001:10001` 导致无法创建 SQLite WAL 文件；请升级至 `0.3.3` / `latest` 镜像（自带 `docker-entrypoint.sh` 自动修正目录权限）。

---

## 客户端开发

### 桌面端开发

#### 前置要求
- **Node.js 22+** 与 **npm**
- **Rust (stable)**（通过 [rustup](https://rustup.rs/) 安装）
- **仅限 Linux**（Ubuntu/Debian）：
  ```bash
  sudo apt-get update && sudo apt-get install -y \
    libwebkit2gtk-4.1-dev \
    libayatana-appindicator3-dev \
    librsvg2-dev \
    libgtk-3-dev \
    patchelf
  ```

#### 安装与运行

```bash
cd client
npm install
```

启动 Vite 前端开发服务器（浏览器预览地址 `http://localhost:1420`）：

```bash
npm run dev
```

启动完整 Tauri v2 桌面应用（可先安装 `@tauri-apps/cli` 或直接使用 `npx @tauri-apps/cli@2`）：

```bash
npx @tauri-apps/cli@2 dev
```

在本地构建桌面端发布安装包：

```bash
npx @tauri-apps/cli@2 build
```

---

### 移动端开发 (Android 与 iOS)

#### Android
1. 安装 **JDK 17**、**Android Studio / SDK** 与 **Android NDK**，并导出环境变量 `ANDROID_HOME` 与 `NDK_HOME`。
2. 添加 Rust Android 编译目标：
   ```bash
   rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android i686-linux-android
   ```
3. 在 `client/` 目录下初始化并运行/构建：
   ```bash
   cd client
   npx @tauri-apps/cli@2 android init
   npx @tauri-apps/cli@2 android dev
   # 发布 APK 与 AAB：
   npx @tauri-apps/cli@2 android build
   ```

#### iOS（本地构建需 macOS + Xcode；GitHub Releases 已提供未签名 `.ipa`）
1. **直接侧载 / 自签名（推荐普通用户使用）**：从 [GitHub Releases](https://github.com/aansore/portus/releases) 下载 `Portus_<version>_ios_unsigned.ipa`（arm64，iOS 15.0+），使用 **AltStore**、**SideStore**、**Sideloadly**、**TrollStore**、**ESign**、**Feather** 或 **Xcode** 自签名安装。
2. **从源码本地构建**：
   1. 从 Mac App Store 安装 **Xcode** 并执行 `xcodebuild -runFirstLaunch`，同时安装 **CocoaPods**（`brew install cocoapods`）。
   2. 添加 Rust iOS 编译目标：
      ```bash
      rustup target add aarch64-apple-ios
      ```
   3. 在 `client/` 目录下初始化并构建：
      ```bash
      cd client
      npx @tauri-apps/cli@2 ios init
      npx @tauri-apps/cli@2 ios dev
      # 签名 IPA（需 Apple Developer Team）或未签名归档包：
      npx @tauri-apps/cli@2 ios build
      npx @tauri-apps/cli@2 ios build --target aarch64 --no-sign --archive-only --ci
      ```

---

## 构建校验与测试

运行与 `.github/workflows/ci.yml` 一致的检查命令：

```bash
# 1. Go 服务端
cd server && go vet ./... && go test -race -v ./...

# 2. 客户端前端
cd client && npx tsc --noEmit && npm run build

# 3. 客户端 Rust 核心
cd client/src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test && cargo check
```

---

## 相关文档

- [CI/CD 配置与发版指南](docs/CI_CD_SETUP.md) — GitHub Actions Secrets 表格（桌面端签名、Android keystore、iOS 描述文件、GHCR）、分支保护规则与 SemVer 标签发版流程。
- [自托管更新器配置指南](docs/UPDATER_SETUP.md) — 生成 Tauri 更新签名密钥对、配置 `tauri.conf.json`、设置 Go 服务端环境变量及验证更新接口。
