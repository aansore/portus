# Self-Hosted Updater Setup Guide

Portus desktop builds (Linux, Windows, macOS) support cryptographic, zero-third-party auto-updates powered by `tauri-plugin-updater` and your self-hosted Portus Go server.

> [!NOTE]
> Mobile platforms (Android and iOS) do not support `tauri-plugin-updater` in-app binary replacement. On mobile, `updater_check` cleanly reports `{ "supported": false, "available": false }`, and updates are distributed via APK releases, Google Play, TestFlight, or the App Store.

---

## Architecture Overview

1. **GitHub Actions (`release.yml`)** signs desktop updater bundles using `TAURI_SIGNING_PRIVATE_KEY` and uploads `.sig` files alongside `latest.json` to GitHub Releases.
2. **Portus Go Server (`internal/updater/updater.go`)** polls the latest non-draft, non-prerelease release from `UPDATER_GITHUB_REPO`, caches `latest.json` in memory for `UPDATER_CACHE_TTL`, compares SemVer versions (`Masterminds/semver/v3`), and serves:
   - `GET /api/v1/updates/:target/:arch/:current_version`
   - `GET /api/v1/updates/download?asset_id=<int64>` (when `UPDATER_PROXY_DOWNLOAD=true`)
3. **Portus Desktop Client (`hooks/useUpdater.ts` -> Rust `updater/mod.rs`)** queries either the user's **Custom Updater URL** (`settings.customUpdaterUrl`) or the baked-in endpoint in `client/src-tauri/tauri.conf.json`, verifies the bundle signature against `pubkey` inside Tauri, streams `updater:progress` events, and restarts via `tauri-plugin-process`.

---

## Step 1: Generate the Tauri Updater Signing Keypair

Run the Tauri v2 CLI signer from the `client/` directory:

```bash
cd client
npx tauri signer generate -w ~/.tauri/portus.key
```

You will be prompted to enter (and confirm) an optional password for the private key. This command produces two files:

| File | Sensitivity | Destination |
| :--- | :--- | :--- |
| `~/.tauri/portus.key` | **SECRET — never commit** | Store contents in GitHub Actions secret `TAURI_SIGNING_PRIVATE_KEY` (and password in `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`). |
| `~/.tauri/portus.key.pub` | Public key | Paste into `client/src-tauri/tauri.conf.json` under `plugins.updater.pubkey`. |

Print both values to inspect them:

```bash
cat ~/.tauri/portus.key.pub
cat ~/.tauri/portus.key
```

---

## Step 2: Update `client/src-tauri/tauri.conf.json`

Open `client/src-tauri/tauri.conf.json` and replace `REPLACE_WITH_TAURI_UPDATER_PUBLIC_KEY` with the exact content of `~/.tauri/portus.key.pub`, and set `endpoints` to your Portus server domain:

```json
{
  "bundle": {
    "active": true,
    "targets": "all",
    "createUpdaterArtifacts": true
  },
  "plugins": {
    "updater": {
      "pubkey": "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXkK...",
      "endpoints": [
        "https://portus.example.com/api/v1/updates/{{target}}/{{arch}}/{{current_version}}"
      ]
    }
  }
}
```

### Verify Capabilities (`client/src-tauri/capabilities/default.json`)

Ensure the default capability permits both update checks/downloads and application restarts (already configured in Portus):

```json
{
  "permissions": [
    "core:default",
    "updater:default",
    "process:allow-restart",
    "process:allow-exit"
  ]
}
```

> [!TIP]
> Users can override the update endpoint per installation in **Settings -> About -> Custom Updater URL** without rebuilding the client, provided the release was signed with the matching `pubkey`.

---

## Step 3: Configure CI Secrets & Publish a Signed Release

1. Add `TAURI_SIGNING_PRIVATE_KEY` (full contents of `~/.tauri/portus.key`) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` to **GitHub Repository -> Settings -> Secrets and variables -> Actions**.
2. Push a SemVer tag to trigger `.github/workflows/release.yml`:

```bash
git tag v0.2.1
git push origin v0.2.1
```

3. Confirm the resulting GitHub Release contains both the desktop installers, `.sig` files, and `latest.json`.

---

## Step 4: Configure the Go Server

Set the updater environment variables in `server/.env` (or in your container/orchestrator environment):

```dotenv
# GitHub repository hosting desktop releases & latest.json
UPDATER_GITHUB_REPO=aansore/portus

# Optional GitHub PAT (recommended for higher API rate limits; required for private repos)
UPDATER_GITHUB_TOKEN=

# In-memory cache duration for GitHub release metadata
UPDATER_CACHE_TTL=10m

# Set to true to proxy binary downloads through the Go server
# (useful for private GitHub repos or corporate intranets without direct GitHub CDN access)
UPDATER_PROXY_DOWNLOAD=false

# Public HTTPS origin of your Portus server (used to rewrite download URLs when UPDATER_PROXY_DOWNLOAD=true)
UPDATER_PUBLIC_BASE_URL=https://portus.example.com
```

### Environment Variable Reference

| Variable | Default | Description |
| :--- | :--- | :--- |
| `UPDATER_GITHUB_REPO` | `""` | Source repository in `owner/repo` format. If unset, update checks return `204 No Content`. |
| `UPDATER_GITHUB_TOKEN` | `""` | Optional GitHub token sent as `Authorization: Bearer <token>` when querying releases and streaming release assets. |
| `UPDATER_CACHE_TTL` | `10m` | How long the latest release metadata and `latest.json` payload are cached in memory. |
| `UPDATER_PROXY_DOWNLOAD` | `false` | When `true`, rewrites `url` in update responses to `<UPDATER_PUBLIC_BASE_URL>/api/v1/updates/download?asset_id=<id>` and streams assets through the server. |
| `UPDATER_PUBLIC_BASE_URL` | `""` | Public scheme + host (e.g., `https://portus.example.com`) prepended to `/api/v1/updates/download` when `UPDATER_PROXY_DOWNLOAD=true` (falls back to request host if empty). |
| `UPDATER_GITHUB_API_BASE` | `https://api.github.com` | Override for GitHub Enterprise Server or local mock testing. |

Restart the server after updating `.env`:

```bash
cd server
docker compose up -d
```

### Proxy Download Security (SSRF Protection)

When `UPDATER_PROXY_DOWNLOAD=true`, the server exposes `GET /api/v1/updates/download?asset_id=<int64>`. The Go server strictly validates that `asset_id` belongs to an asset present in the cached latest release before opening an upstream stream to GitHub (`Accept: application/octet-stream`), blocking arbitrary URL or asset enumeration requests.

---

## Step 5: Verify `GET /api/v1/updates/:target/:arch/:current_version`

Once a signed release (e.g. `v0.2.1`) is published and the server is running:

### 1. Test an Upgrade Available Response (`200 OK`)

Simulate an older client (`0.2.0`) requesting an update for `linux/x86_64`:

```bash
curl -i "https://portus.example.com/api/v1/updates/linux/x86_64/0.2.0"
```

Expected response:

```http
HTTP/2 200
content-type: application/json

{
  "version": "0.2.1",
  "notes": "Portus v0.2.1 release...",
  "pub_date": "2026-12-14T03:00:00Z",
  "url": "https://github.com/aansore/portus/releases/download/v0.2.1/Portus_0.2.1_amd64.AppImage",
  "signature": "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkK..."
}
```

Test other desktop targets/architectures (`windows/x86_64`, `darwin/aarch64`, `darwin/x86_64`):

```bash
curl -i "https://portus.example.com/api/v1/updates/darwin/aarch64/0.2.0"
curl -i "https://portus.example.com/api/v1/updates/windows/x86_64/0.2.0"
```

### 2. Test Up-to-Date / Unsupported Platform (`204 No Content`)

```bash
# Same or newer version -> 204 No Content
curl -i "https://portus.example.com/api/v1/updates/linux/x86_64/0.2.1"

# Unsupported platform -> 204 No Content
curl -i "https://portus.example.com/api/v1/updates/android/aarch64/0.2.0"
```

Expected response:

```http
HTTP/2 204
```

### 3. Test Proxy Download Mode (when `UPDATER_PROXY_DOWNLOAD=true`)

1. Confirm the `url` field returned by `GET /api/v1/updates/linux/x86_64/0.2.0` points to `https://portus.example.com/api/v1/updates/download?asset_id=<id>`.
2. Test downloading that URL (`curl -fL -o /tmp/portus-update.bin "<returned_url>"`) and confirm HTTP `200 OK` with non-zero bytes.
3. Verify SSRF protection rejects an invalid or unknown `asset_id` (`curl -i "https://portus.example.com/api/v1/updates/download?asset_id=999999999"` -> `403 Forbidden` or `404 Not Found`).
