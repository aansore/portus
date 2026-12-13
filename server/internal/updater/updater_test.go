package updater_test

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aansore/portus/server/internal/api"
	"github.com/aansore/portus/server/internal/config"
	"github.com/aansore/portus/server/internal/models"
	"github.com/aansore/portus/server/internal/storage"
	"github.com/aansore/portus/server/internal/updater"
)

type mockGitHubState struct {
	mu               sync.RWMutex
	releasesCalls    atomic.Int32
	manifestCalls    atomic.Int32
	downloadCalls    atomic.Int32
	lastAcceptHeader string
	lastAuthHeader   string
	version          string
	notes            string
	pubDate          string
	assetID          int64
	assetName        string
	assetPayload     []byte
}

func setupMockGitHubServer(t *testing.T, state *mockGitHubState) *httptest.Server {
	t.Helper()

	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		state.mu.RLock()
		version := state.version
		notes := state.notes
		pubDate := state.pubDate
		assetID := state.assetID
		assetName := state.assetName
		payload := state.assetPayload
		state.mu.RUnlock()

		switch r.URL.Path {
		case "/repos/aansore/portus/releases":
			state.releasesCalls.Add(1)
			releases := []map[string]any{
				{
					"tag_name":     "v9.9.9-draft",
					"draft":        true,
					"prerelease":   false,
					"published_at": "2026-12-13T04:00:00Z",
					"assets":       []any{},
				},
				{
					"tag_name":     "v9.9.9-rc.1",
					"draft":        false,
					"prerelease":   true,
					"published_at": "2026-12-13T03:00:00Z",
					"assets":       []any{},
				},
				{
					"tag_name":     "v" + version,
					"name":         "Release " + version,
					"body":         notes,
					"draft":        false,
					"prerelease":   false,
					"published_at": pubDate,
					"assets": []map[string]any{
						{
							"id":                   1001,
							"name":                 "latest.json",
							"url":                  srv.URL + "/repos/aansore/portus/releases/assets/1001",
							"browser_download_url": srv.URL + "/download/latest.json",
						},
						{
							"id":                   assetID,
							"name":                 assetName,
							"url":                  fmt.Sprintf("%s/repos/aansore/portus/releases/assets/%d", srv.URL, assetID),
							"browser_download_url": fmt.Sprintf("%s/download/%s", srv.URL, assetName),
						},
					},
				},
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(releases)

		case "/repos/aansore/portus/releases/assets/1001":
			state.manifestCalls.Add(1)
			manifest := map[string]any{
				"version":  version,
				"notes":    notes,
				"pub_date": pubDate,
				"platforms": map[string]any{
					"linux-x86_64": map[string]any{
						"signature": "sig-linux-x86_64",
						"url":       fmt.Sprintf("%s/download/%s", srv.URL, assetName),
					},
					"darwin-aarch64": map[string]any{
						"signature": "sig-darwin-aarch64",
						"url":       fmt.Sprintf("%s/download/%s", srv.URL, assetName),
					},
					"windows-x86_64": map[string]any{
						"signature": "sig-windows-x86_64",
						"url":       fmt.Sprintf("%s/download/%s", srv.URL, assetName),
					},
				},
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(manifest)

		case fmt.Sprintf("/repos/aansore/portus/releases/assets/%d", assetID):
			state.downloadCalls.Add(1)
			state.mu.Lock()
			state.lastAcceptHeader = r.Header.Get("Accept")
			state.lastAuthHeader = r.Header.Get("Authorization")
			state.mu.Unlock()
			w.Header().Set("Content-Type", "application/octet-stream")
			w.Header().Set("Content-Length", fmt.Sprintf("%d", len(payload)))
			_, _ = w.Write(payload)

		default:
			state.downloadCalls.Add(1)
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func newTestRouter(t *testing.T, ghURL string, proxy bool, publicBase string, cacheTTL time.Duration, clock func() time.Time) *api.Server {
	t.Helper()
	store, err := storage.NewSQLiteStore(t.Context(), ":memory:")
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })

	cfg := &config.Config{
		Env:                  "test",
		DBDriver:             "sqlite",
		JWTSecret:            "test-secret-0123456789abcdef",
		AccessTokenTTL:       15 * time.Minute,
		RefreshTokenTTL:      24 * time.Hour,
		UpdaterGitHubRepo:    "aansore/portus",
		UpdaterGitHubToken:   "ghp_testtoken123",
		UpdaterCacheTTL:      cacheTTL,
		UpdaterProxyDownload: proxy,
		UpdaterPublicBaseURL: publicBase,
		UpdaterGitHubAPIBase: ghURL,
		CORSAllowedOrigins:   "*",
	}

	return api.NewServer(cfg, store, api.Options{
		LogWriter:   io.Discard,
		UpdaterOpts: []updater.Option{updater.WithClock(clock)},
	})
}

func TestUpdaterEndpointsAndCache(t *testing.T) {
	binaryData := bytes.Repeat([]byte("PORTUS-BINARY-CHUNK-"), 4096)
	state := &mockGitHubState{
		version:      "0.2.0",
		notes:        "Initial stable release",
		pubDate:      "2026-12-13T01:00:00Z",
		assetID:      55123,
		assetName:    "Portus_0.2.0_amd64.AppImage",
		assetPayload: binaryData,
	}
	ghSrv := setupMockGitHubServer(t, state)

	var clockMu sync.Mutex
	now := time.Date(2026, 12, 13, 5, 0, 0, 0, time.UTC)
	clock := func() time.Time {
		clockMu.Lock()
		defer clockMu.Unlock()
		return now
	}

	srv := newTestRouter(t, ghSrv.URL, false, "", 10*time.Minute, clock)

	// 1. 200 Upgrade available (linux-x86_64)
	req := httptest.NewRequest(http.MethodGet, "/api/v1/updates/linux/x86_64/0.1.0", nil)
	resp, err := srv.App.Test(req, -1)
	if err != nil {
		t.Fatalf("App.Test: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", resp.StatusCode)
	}
	var info models.UpdateInfo
	if err := json.NewDecoder(resp.Body).Decode(&info); err != nil {
		t.Fatalf("decode UpdateInfo: %v", err)
	}
	if info.Version != "0.2.0" || info.Notes != "Initial stable release" || info.Signature != "sig-linux-x86_64" {
		t.Fatalf("unexpected UpdateInfo: %+v", info)
	}
	expectedDirectURL := fmt.Sprintf("%s/download/Portus_0.2.0_amd64.AppImage", ghSrv.URL)
	if info.URL != expectedDirectURL {
		t.Fatalf("expected direct URL %q, got %q", expectedDirectURL, info.URL)
	}

	// 2. Cache hit check: multiple requests (including macos/arm64 alias & 204 cases) must not hit GitHub API again.
	cases := []struct {
		path   string
		status int
	}{
		{"/api/v1/updates/macos/arm64/v0.1.9", http.StatusOK},        // platform normalization
		{"/api/v1/updates/linux/x86_64/0.2.0", http.StatusNoContent}, // up-to-date
		{"/api/v1/updates/linux/x86_64/0.3.0", http.StatusNoContent}, // newer client
		{"/api/v1/updates/freebsd/riscv64/0.1.0", http.StatusNoContent},
	}
	for _, tc := range cases {
		r := httptest.NewRequest(http.MethodGet, tc.path, nil)
		res, err := srv.App.Test(r, -1)
		if err != nil {
			t.Fatalf("App.Test %s: %v", tc.path, err)
		}
		_ = res.Body.Close()
		if res.StatusCode != tc.status {
			t.Fatalf("%s: expected status %d, got %d", tc.path, tc.status, res.StatusCode)
		}
	}

	if got := state.releasesCalls.Load(); got != 1 {
		t.Fatalf("expected GitHub releases API called once due to cache, got %d", got)
	}
	if got := state.manifestCalls.Load(); got != 1 {
		t.Fatalf("expected latest.json fetched once due to cache, got %d", got)
	}

	// 3. Cache TTL expiry: advance clock past 10m and bump mock version to 0.3.0.
	state.mu.Lock()
	state.version = "0.3.0"
	state.notes = "Second release"
	state.mu.Unlock()

	clockMu.Lock()
	now = now.Add(11 * time.Minute)
	clockMu.Unlock()

	req2 := httptest.NewRequest(http.MethodGet, "/api/v1/updates/windows/x86_64/0.2.0", nil)
	resp2, err := srv.App.Test(req2, -1)
	if err != nil {
		t.Fatalf("App.Test after TTL expiry: %v", err)
	}
	defer resp2.Body.Close()
	if resp2.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 after TTL expiry, got %d", resp2.StatusCode)
	}
	var info2 models.UpdateInfo
	if err := json.NewDecoder(resp2.Body).Decode(&info2); err != nil {
		t.Fatalf("decode UpdateInfo 2: %v", err)
	}
	if info2.Version != "0.3.0" || info2.Notes != "Second release" || info2.Signature != "sig-windows-x86_64" {
		t.Fatalf("unexpected UpdateInfo after expiry: %+v", info2)
	}
	if got := state.releasesCalls.Load(); got != 2 {
		t.Fatalf("expected GitHub releases API called twice after TTL expiry, got %d", got)
	}
}

func TestUpdaterProxyDownloadAndSSRFAllowlist(t *testing.T) {
	binaryData := bytes.Repeat([]byte("PORTUS-STREAM-PAYLOAD-1234567890"), 8192)
	expectedDigest := sha256.Sum256(binaryData)

	state := &mockGitHubState{
		version:      "0.4.0",
		notes:        "Proxied release",
		pubDate:      "2026-12-13T02:00:00Z",
		assetID:      778899,
		assetName:    "Portus_0.4.0_aarch64.dmg",
		assetPayload: binaryData,
	}
	ghSrv := setupMockGitHubServer(t, state)

	srv := newTestRouter(t, ghSrv.URL, true, "https://updates.example.com", 10*time.Minute, time.Now)

	// 1. Check URL rewrite when UPDATER_PROXY_DOWNLOAD=true
	req := httptest.NewRequest(http.MethodGet, "/api/v1/updates/darwin/aarch64/0.1.0", nil)
	resp, err := srv.App.Test(req, -1)
	if err != nil {
		t.Fatalf("App.Test update check: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", resp.StatusCode)
	}
	var info models.UpdateInfo
	if err := json.NewDecoder(resp.Body).Decode(&info); err != nil {
		t.Fatalf("decode UpdateInfo: %v", err)
	}
	wantURL := "https://updates.example.com/api/v1/updates/download?asset_id=778899"
	if info.URL != wantURL {
		t.Fatalf("expected proxied URL %q, got %q", wantURL, info.URL)
	}

	// 2. Streamed download integrity check + Accept: application/octet-stream verification
	dlReq := httptest.NewRequest(http.MethodGet, "/api/v1/updates/download?asset_id=778899", nil)
	dlResp, err := srv.App.Test(dlReq, -1)
	if err != nil {
		t.Fatalf("App.Test proxy download: %v", err)
	}
	defer dlResp.Body.Close()
	if dlResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on valid asset download, got %d", dlResp.StatusCode)
	}
	gotBytes, err := io.ReadAll(dlResp.Body)
	if err != nil {
		t.Fatalf("read streamed body: %v", err)
	}
	gotDigest := sha256.Sum256(gotBytes)
	if gotDigest != expectedDigest {
		t.Fatalf("streamed binary checksum mismatch: got %x want %x", gotDigest, expectedDigest)
	}

	state.mu.RLock()
	acceptHdr := state.lastAcceptHeader
	authHdr := state.lastAuthHeader
	state.mu.RUnlock()
	if acceptHdr != "application/octet-stream" {
		t.Fatalf("expected Accept: application/octet-stream, got %q", acceptHdr)
	}
	if authHdr != "Bearer ghp_testtoken123" {
		t.Fatalf("expected Authorization header forwarded to GitHub API, got %q", authHdr)
	}

	// 3. Strict SSRF allowlist blocks unknown asset_ids (and manifest asset_id 1001!) without hitting upstream.
	beforeCalls := state.downloadCalls.Load()
	for _, blockedID := range []string{"999999", "1001", "1"} {
		badReq := httptest.NewRequest(http.MethodGet, "/api/v1/updates/download?asset_id="+blockedID, nil)
		badResp, err := srv.App.Test(badReq, -1)
		if err != nil {
			t.Fatalf("App.Test blocked asset %s: %v", blockedID, err)
		}
		_ = badResp.Body.Close()
		if badResp.StatusCode != http.StatusForbidden && badResp.StatusCode != http.StatusNotFound {
			t.Fatalf("expected 403 or 404 for unknown asset_id=%s, got %d", blockedID, badResp.StatusCode)
		}
	}
	if afterCalls := state.downloadCalls.Load(); afterCalls != beforeCalls {
		t.Fatalf("SSRF block failed: upstream was called %d extra times", afterCalls-beforeCalls)
	}

	// Invalid/missing asset_id query param -> 400
	for _, badQuery := range []string{"", "?asset_id=abc", "?asset_id=-5"} {
		badReq := httptest.NewRequest(http.MethodGet, "/api/v1/updates/download"+badQuery, nil)
		badResp, err := srv.App.Test(badReq, -1)
		if err != nil {
			t.Fatalf("App.Test bad query %s: %v", badQuery, err)
		}
		_ = badResp.Body.Close()
		if badResp.StatusCode != http.StatusBadRequest {
			t.Fatalf("expected 400 for query %q, got %d", badQuery, badResp.StatusCode)
		}
	}
}
