package api_test

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aansore/portus/server/internal/api"
	"github.com/aansore/portus/server/internal/auth"
	"github.com/aansore/portus/server/internal/config"
	"github.com/aansore/portus/server/internal/models"
	"github.com/aansore/portus/server/internal/storage"
	"github.com/fasthttp/websocket"
)

func setupTestServerWithConfig(t *testing.T, mutate func(*config.Config)) *api.Server {
	t.Helper()

	dbPath := filepath.Join(t.TempDir(), "portus_test.db")
	store, err := storage.NewSQLiteStore(t.Context(), dbPath)
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })

	cfg := &config.Config{
		Env:                  "test",
		Port:                 "0",
		DBDriver:             "sqlite",
		SQLitePath:           dbPath,
		JWTSecret:            "super-secret-jwt-test-key-32bytes!",
		AccessTokenTTL:       15 * time.Minute,
		RefreshTokenTTL:      24 * time.Hour,
		UpdaterCacheTTL:      10 * time.Minute,
		UpdaterGitHubAPIBase: "https://api.github.com",
		CORSAllowedOrigins:   "*",
	}
	if mutate != nil {
		mutate(cfg)
	}

	srv := api.NewServer(cfg, store, api.Options{LogWriter: io.Discard})
	t.Cleanup(func() {
		srv.Hub.CloseAll()
		if srv.WebSSH != nil {
			srv.WebSSH.CloseAll()
		}
	})
	return srv
}

func setupTestServer(t *testing.T) *api.Server {
	t.Helper()
	return setupTestServerWithConfig(t, func(cfg *config.Config) {
		cfg.AllowPublicRegistration = true
	})
}

func doJSON(t *testing.T, srv *api.Server, method, path string, body any, bearer string) (*http.Response, []byte) {
	t.Helper()

	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal request body: %v", err)
		}
		reader = bytes.NewReader(b)
	}

	req := httptest.NewRequest(method, path, reader)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}

	resp, err := srv.App.Test(req, -1)
	if err != nil {
		t.Fatalf("App.Test %s %s: %v", method, path, err)
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read response body: %v", err)
	}
	return resp, raw
}

func TestHealthAndAuthLifecycleAndDeviceRevocation(t *testing.T) {
	srv := setupTestServer(t)

	// 1. Health check
	resp, raw := doJSON(t, srv, http.MethodGet, "/health", nil, "")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 /health, got %d: %s", resp.StatusCode, string(raw))
	}
	var health models.HealthResponse
	if err := json.Unmarshal(raw, &health); err != nil {
		t.Fatalf("unmarshal health: %v", err)
	}
	if health.Status != "ok" || health.DB != "sqlite" {
		t.Fatalf("unexpected health response: %+v", health)
	}

	// 2. Register Device 1
	regReq := models.RegisterRequest{
		Email:        "Alice@Example.com",
		AuthVerifier: "hkdf-derived-auth-verifier-v1",
		KdfSalt:      "base64-salt-1234",
		KdfParams: models.KdfParams{
			MemoryKiB:   65536,
			Iterations:  3,
			Parallelism: 1,
		},
		DeviceName: "MacBook Pro",
		Platform:   "darwin",
		OSVersion:  "15.2",
		AppVersion: "0.1.0",
	}
	resp, raw = doJSON(t, srv, http.MethodPost, "/api/v1/auth/register", regReq, "")
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 register, got %d: %s", resp.StatusCode, string(raw))
	}
	var dev1Auth models.AuthResponse
	if err := json.Unmarshal(raw, &dev1Auth); err != nil {
		t.Fatalf("unmarshal register response: %v", err)
	}
	if dev1Auth.UserID == "" || dev1Auth.DeviceID == "" || dev1Auth.AccessToken == "" || dev1Auth.RefreshToken == "" {
		t.Fatalf("missing fields in register response: %+v", dev1Auth)
	}
	if dev1Auth.ExpiresIn != 900 || dev1Auth.KdfSalt != "base64-salt-1234" {
		t.Fatalf("unexpected register metadata: %+v", dev1Auth)
	}

	// Duplicate registration returns 409
	resp, _ = doJSON(t, srv, http.MethodPost, "/api/v1/auth/register", regReq, "")
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("expected 409 duplicate register, got %d", resp.StatusCode)
	}

	// 3. KDF Params lookup (case-insensitive email)
	resp, raw = doJSON(t, srv, http.MethodPost, "/api/v1/auth/kdf-params", models.KdfParamsRequest{Email: "alice@example.com"}, "")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 kdf-params, got %d: %s", resp.StatusCode, string(raw))
	}
	var kdfResp models.KdfParamsResponse
	if err := json.Unmarshal(raw, &kdfResp); err != nil {
		t.Fatalf("unmarshal kdf-params: %v", err)
	}
	if kdfResp.KdfSalt != "base64-salt-1234" || kdfResp.KdfParams.MemoryKiB != 65536 {
		t.Fatalf("unexpected kdf-params: %+v", kdfResp)
	}

	// Wrong login verifier returns 401
	resp, _ = doJSON(t, srv, http.MethodPost, "/api/v1/auth/login", models.LoginRequest{
		Email:        "alice@example.com",
		AuthVerifier: "wrong-verifier",
		DeviceName:   "Rogue",
		Platform:     "linux",
	}, "")
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 wrong verifier, got %d", resp.StatusCode)
	}

	// 4. Login Device 2
	resp, raw = doJSON(t, srv, http.MethodPost, "/api/v1/auth/login", models.LoginRequest{
		Email:        "alice@example.com",
		AuthVerifier: "hkdf-derived-auth-verifier-v1",
		DeviceName:   "ThinkPad Linux",
		Platform:     "linux",
		OSVersion:    "Ubuntu 24.04",
		AppVersion:   "0.1.0",
	}, "")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 login, got %d: %s", resp.StatusCode, string(raw))
	}
	var dev2Auth models.AuthResponse
	if err := json.Unmarshal(raw, &dev2Auth); err != nil {
		t.Fatalf("unmarshal login: %v", err)
	}
	if dev2Auth.DeviceID == dev1Auth.DeviceID || dev2Auth.UserID != dev1Auth.UserID {
		t.Fatalf("expected distinct device_id for same user, dev1=%s dev2=%s", dev1Auth.DeviceID, dev2Auth.DeviceID)
	}

	// 5. Refresh token rotation for Device 2
	resp, raw = doJSON(t, srv, http.MethodPost, "/api/v1/auth/refresh", models.RefreshRequest{
		RefreshToken: dev2Auth.RefreshToken,
	}, "")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 refresh, got %d: %s", resp.StatusCode, string(raw))
	}
	var rotResp models.RefreshResponse
	if err := json.Unmarshal(raw, &rotResp); err != nil {
		t.Fatalf("unmarshal refresh: %v", err)
	}
	if rotResp.AccessToken == "" || rotResp.RefreshToken == "" || rotResp.RefreshToken == dev2Auth.RefreshToken {
		t.Fatalf("expected rotated tokens, got %+v", rotResp)
	}
	dev2JWT := rotResp.AccessToken
	dev2Refresh := rotResp.RefreshToken

	// Replaying old refresh token must fail 401
	resp, _ = doJSON(t, srv, http.MethodPost, "/api/v1/auth/refresh", models.RefreshRequest{
		RefreshToken: dev2Auth.RefreshToken,
	}, "")
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 replayed old refresh token, got %d", resp.StatusCode)
	}

	// 6. List devices from Device 1
	resp, raw = doJSON(t, srv, http.MethodGet, "/api/v1/devices", nil, dev1Auth.AccessToken)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 devices, got %d: %s", resp.StatusCode, string(raw))
	}
	var devList models.DevicesResponse
	if err := json.Unmarshal(raw, &devList); err != nil {
		t.Fatalf("unmarshal devices: %v", err)
	}
	if len(devList.Devices) != 2 {
		t.Fatalf("expected 2 devices, got %d", len(devList.Devices))
	}
	for _, d := range devList.Devices {
		if d.ID == dev1Auth.DeviceID && !d.IsCurrent {
			t.Fatalf("expected device 1 to have is_current=true")
		}
		if d.ID == dev2Auth.DeviceID && d.IsCurrent {
			t.Fatalf("expected device 2 to have is_current=false")
		}
	}

	// 7. Remote revoke Device 2 from Device 1 -> Device 2 JWT immediately returns 401
	resp, _ = doJSON(t, srv, http.MethodDelete, "/api/v1/devices/"+dev2Auth.DeviceID, nil, dev1Auth.AccessToken)
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("expected 204 delete device, got %d", resp.StatusCode)
	}

	resp, _ = doJSON(t, srv, http.MethodGet, "/api/v1/devices", nil, dev2JWT)
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 immediately after remote revocation, got %d", resp.StatusCode)
	}

	// Device 2's latest refresh token must also fail 401
	resp, _ = doJSON(t, srv, http.MethodPost, "/api/v1/auth/refresh", models.RefreshRequest{
		RefreshToken: dev2Refresh,
	}, "")
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 refresh for revoked device, got %d", resp.StatusCode)
	}

	// Device 1 still sees Device 2 marked revoked=true
	resp, raw = doJSON(t, srv, http.MethodGet, "/api/v1/devices", nil, dev1Auth.AccessToken)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 devices after revoke, got %d", resp.StatusCode)
	}
	_ = json.Unmarshal(raw, &devList)
	foundRevoked := false
	for _, d := range devList.Devices {
		if d.ID == dev2Auth.DeviceID && d.Revoked {
			foundRevoked = true
		}
	}
	if !foundRevoked {
		t.Fatalf("expected device 2 marked revoked=true in device list: %+v", devList.Devices)
	}

	// 8. Logout Device 1 -> 204 and JWT/refresh immediately invalidated
	resp, _ = doJSON(t, srv, http.MethodPost, "/api/v1/auth/logout", nil, dev1Auth.AccessToken)
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("expected 204 logout, got %d", resp.StatusCode)
	}

	resp, _ = doJSON(t, srv, http.MethodGet, "/api/v1/sync/pull?since=0", nil, dev1Auth.AccessToken)
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 after logout, got %d", resp.StatusCode)
	}
}

func TestSyncPushPullLWWAndPaginationAndWebSocket(t *testing.T) {
	srv := setupTestServer(t)

	// Start real TCP listener to verify WebSocket push fanout end-to-end.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("net.Listen: %v", err)
	}
	addr := ln.Addr().String()
	go func() {
		_ = srv.App.Listener(ln)
	}()
	t.Cleanup(func() {
		srv.Hub.CloseAll()
		_ = srv.App.Shutdown()
	})

	// Register Device 1
	resp, raw := doJSON(t, srv, http.MethodPost, "/api/v1/auth/register", models.RegisterRequest{
		Email:        "syncuser@example.com",
		AuthVerifier: "verifier-secret-abc",
		KdfSalt:      "salt-xyz",
		KdfParams:    models.KdfParams{MemoryKiB: 19456, Iterations: 2, Parallelism: 1},
		DeviceName:   "Desktop",
		Platform:     "linux",
	}, "")
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("register failed (%d): %s", resp.StatusCode, string(raw))
	}
	var dev1 models.AuthResponse
	_ = json.Unmarshal(raw, &dev1)

	// Login Device 2
	resp, raw = doJSON(t, srv, http.MethodPost, "/api/v1/auth/login", models.LoginRequest{
		Email:        "syncuser@example.com",
		AuthVerifier: "verifier-secret-abc",
		DeviceName:   "Phone",
		Platform:     "android",
	}, "")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("login failed (%d): %s", resp.StatusCode, string(raw))
	}
	var dev2 models.AuthResponse
	_ = json.Unmarshal(raw, &dev2)

	// Connect Device 1 WS via Bearer header & Device 2 WS via ?token= query param
	wsHeader := http.Header{"Authorization": []string{"Bearer " + dev1.AccessToken}}
	ws1, _, err := websocket.DefaultDialer.Dial(fmt.Sprintf("ws://%s/api/v1/sync/ws", addr), wsHeader)
	if err != nil {
		t.Fatalf("dial ws1: %v", err)
	}
	defer ws1.Close()

	ws2, _, err := websocket.DefaultDialer.Dial(fmt.Sprintf("ws://%s/api/v1/sync/ws?token=%s", addr, dev2.AccessToken), nil)
	if err != nil {
		t.Fatalf("dial ws2: %v", err)
	}
	defer ws2.Close()

	// Unauthorized WS attempt must fail
	if _, httpResp, err := websocket.DefaultDialer.Dial(fmt.Sprintf("ws://%s/api/v1/sync/ws?token=invalid", addr), nil); err == nil {
		t.Fatalf("expected invalid WS connection to fail")
	} else if httpResp != nil && httpResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 on invalid WS token, got %d", httpResp.StatusCode)
	}

	t1 := time.Date(2026, 12, 13, 1, 0, 0, 0, time.UTC)
	t2 := t1.Add(10 * time.Second)
	t3 := t2.Add(10 * time.Second)

	// 1. Push 5 items across all allowed item types from Device 1
	pushItems := []models.SyncPushItem{
		{ID: "item-1", ItemType: models.ItemTypeHost, Ciphertext: "enc-host-v1", Nonce: "n1", Version: 2, Deleted: false, UpdatedAt: t2},
		{ID: "item-2", ItemType: models.ItemTypeGroup, Ciphertext: "enc-group-v1", Nonce: "n2", Version: 1, Deleted: false, UpdatedAt: t1},
		{ID: "item-3", ItemType: models.ItemTypeKey, Ciphertext: "enc-key-v1", Nonce: "n3", Version: 1, Deleted: false, UpdatedAt: t1},
		{ID: "item-4", ItemType: models.ItemTypeSnippet, Ciphertext: "enc-snip-v1", Nonce: "n4", Version: 1, Deleted: false, UpdatedAt: t1},
		{ID: "item-5", ItemType: models.ItemTypePortForward, Ciphertext: "enc-pf-v1", Nonce: "n5", Version: 1, Deleted: false, UpdatedAt: t1},
		{ID: "item-6", ItemType: models.ItemTypeSetting, Ciphertext: "enc-set-v1", Nonce: "n6", Version: 1, Deleted: false, UpdatedAt: t1},
	}

	resp, raw = doJSON(t, srv, http.MethodPost, "/api/v1/sync/push", models.SyncPushRequest{Items: pushItems}, dev1.AccessToken)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("push failed (%d): %s", resp.StatusCode, string(raw))
	}
	var pushResp models.SyncPushResponse
	if err := json.Unmarshal(raw, &pushResp); err != nil {
		t.Fatalf("unmarshal push: %v", err)
	}
	if len(pushResp.Accepted) != 6 || len(pushResp.Conflicts) != 0 || pushResp.ServerCursor != 6 {
		t.Fatalf("unexpected push response: %+v", pushResp)
	}

	// Ensure conflicts marshals as [] not null
	if !bytes.Contains(raw, []byte(`"conflicts":[]`)) {
		t.Fatalf("expected empty conflicts as [], got %s", string(raw))
	}

	// Device 2 WS must receive sync_available from Device 1
	_ = ws2.SetReadDeadline(time.Now().Add(3 * time.Second))
	var wsMsg models.WsSyncAvailableMessage
	if err := ws2.ReadJSON(&wsMsg); err != nil {
		t.Fatalf("ws2 ReadJSON: %v", err)
	}
	if wsMsg.Type != "sync_available" || wsMsg.ServerCursor != 6 || wsMsg.FromDeviceID != dev1.DeviceID {
		t.Fatalf("unexpected WS notification: %+v", wsMsg)
	}

	// Device 1 WS must NOT receive its own push notification
	_ = ws1.SetReadDeadline(time.Now().Add(100 * time.Millisecond))
	var ignored models.WsSyncAvailableMessage
	if err := ws1.ReadJSON(&ignored); err == nil {
		t.Fatalf("expected ws1 not to receive self notification, got %+v", ignored)
	}

	// 2. LWW Conflict Resolution tests on item-1 (stored: version=2, updated_at=t2)
	lwwReq := models.SyncPushRequest{
		Items: []models.SyncPushItem{
			// Stale version=1 even with newer timestamp t3 -> MUST conflict
			{ID: "item-1", ItemType: models.ItemTypeHost, Ciphertext: "stale-v1", Nonce: "ns", Version: 1, Deleted: false, UpdatedAt: t3},
			// Item-2 (stored: version=1, updated_at=t1) -> same version=1, newer t2 -> MUST win
			{ID: "item-2", ItemType: models.ItemTypeGroup, Ciphertext: "updated-group-t2", Nonce: "n2b", Version: 1, Deleted: false, UpdatedAt: t2},
			// Item-3 (stored: version=1, updated_at=t1) -> higher version=2 with earlier t1 -> MUST win
			{ID: "item-3", ItemType: models.ItemTypeKey, Ciphertext: "deleted-key-v2", Nonce: "n3b", Version: 2, Deleted: true, UpdatedAt: t1},
		},
	}
	resp, raw = doJSON(t, srv, http.MethodPost, "/api/v1/sync/push", lwwReq, dev2.AccessToken)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("lww push failed (%d): %s", resp.StatusCode, string(raw))
	}
	var lwwResp models.SyncPushResponse
	_ = json.Unmarshal(raw, &lwwResp)
	if len(lwwResp.Accepted) != 2 || lwwResp.Accepted[0] != "item-2" || lwwResp.Accepted[1] != "item-3" {
		t.Fatalf("unexpected LWW accepted: %+v", lwwResp.Accepted)
	}
	if len(lwwResp.Conflicts) != 1 || lwwResp.Conflicts[0].ID != "item-1" || lwwResp.Conflicts[0].Ciphertext != "enc-host-v1" {
		t.Fatalf("unexpected LWW conflicts: %+v", lwwResp.Conflicts)
	}
	if lwwResp.ServerCursor != 8 {
		t.Fatalf("expected server_cursor=8, got %d", lwwResp.ServerCursor)
	}

	// 3. Same version=2, older timestamp t1 on item-1 -> MUST conflict; same version=2, newer t3 -> MUST win
	tieBreakReq := models.SyncPushRequest{
		Items: []models.SyncPushItem{
			{ID: "item-1", ItemType: models.ItemTypeHost, Ciphertext: "older-v2", Nonce: "n1o", Version: 2, Deleted: false, UpdatedAt: t1},
		},
	}
	resp, raw = doJSON(t, srv, http.MethodPost, "/api/v1/sync/push", tieBreakReq, dev2.AccessToken)
	var tieResp models.SyncPushResponse
	_ = json.Unmarshal(raw, &tieResp)
	if len(tieResp.Accepted) != 0 || len(tieResp.Conflicts) != 1 || tieResp.ServerCursor != 8 {
		t.Fatalf("expected conflict on older timestamp at same version, got %+v", tieResp)
	}

	winTieReq := models.SyncPushRequest{
		Items: []models.SyncPushItem{
			{ID: "item-1", ItemType: models.ItemTypeHost, Ciphertext: "newer-v2-t3", Nonce: "n1n", Version: 2, Deleted: false, UpdatedAt: t3},
		},
	}
	resp, raw = doJSON(t, srv, http.MethodPost, "/api/v1/sync/push", winTieReq, dev2.AccessToken)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("winTie push failed (%d): %s", resp.StatusCode, string(raw))
	}
	var winTieResp models.SyncPushResponse
	_ = json.Unmarshal(raw, &winTieResp)
	if len(winTieResp.Accepted) != 1 || winTieResp.ServerCursor != 9 {
		t.Fatalf("expected newer timestamp at same version to win, got %+v", winTieResp)
	}

	// 4. Paginated Pull (6 distinct items in DB, ordered by server_cursor)
	var allPulled []models.SyncItemWithCursor
	var since int64
	pages := 0
	for {
		pages++
		resp, raw = doJSON(t, srv, http.MethodGet, fmt.Sprintf("/api/v1/sync/pull?since=%d&limit=2", since), nil, dev1.AccessToken)
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("pull page %d failed (%d): %s", pages, resp.StatusCode, string(raw))
		}
		var pullResp models.SyncPullResponse
		if err := json.Unmarshal(raw, &pullResp); err != nil {
			t.Fatalf("unmarshal pull: %v", err)
		}
		allPulled = append(allPulled, pullResp.Items...)
		since = pullResp.ServerCursor
		if !pullResp.HasMore {
			break
		}
		if pages > 10 {
			t.Fatalf("pagination did not terminate")
		}
	}
	if pages != 3 || len(allPulled) != 6 || since != 9 {
		t.Fatalf("expected 3 pages, 6 items, final cursor 9; got pages=%d items=%d since=%d", pages, len(allPulled), since)
	}

	// Pulling from latest cursor returns empty slice and has_more=false
	resp, raw = doJSON(t, srv, http.MethodGet, fmt.Sprintf("/api/v1/sync/pull?since=%d&limit=50", since), nil, dev1.AccessToken)
	var emptyPull models.SyncPullResponse
	_ = json.Unmarshal(raw, &emptyPull)
	if len(emptyPull.Items) != 0 || emptyPull.HasMore || emptyPull.ServerCursor != 9 {
		t.Fatalf("expected empty pull at head, got %+v", emptyPull)
	}
}

func TestServerRealTCPHealth(t *testing.T) {
	srv := setupTestServer(t)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("net.Listen: %v", err)
	}
	addr := ln.Addr().String()
	errCh := make(chan error, 1)
	go func() {
		errCh <- srv.App.Listener(ln)
	}()
	t.Cleanup(func() {
		srv.Hub.CloseAll()
		_ = srv.App.Shutdown()
	})

	client := &http.Client{Timeout: 3 * time.Second}
	var resp *http.Response
	for i := 0; i < 20; i++ {
		resp, err = client.Get(fmt.Sprintf("http://%s/health", addr))
		if err == nil {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if err != nil {
		t.Fatalf("GET /health failed: %v", err)
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read /health body: %v", err)
	}
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 OK from /health, got %d: %s", resp.StatusCode, string(raw))
	}

	var health models.HealthResponse
	if err := json.Unmarshal(raw, &health); err != nil {
		t.Fatalf("unmarshal /health JSON: %v (raw=%s)", err, string(raw))
	}
	if health.Status != "ok" || health.DB != "sqlite" {
		t.Fatalf("unexpected health payload: %+v", health)
	}
}

func loginWithPassword(t *testing.T, srv *api.Server, email, password, deviceName, platform string) (models.AuthResponse, string) {
	t.Helper()

	resp, raw := doJSON(t, srv, http.MethodPost, "/api/v1/auth/kdf-params", models.KdfParamsRequest{Email: email}, "")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("kdf-params for %s failed (%d): %s", email, resp.StatusCode, string(raw))
	}
	var kdfResp models.KdfParamsResponse
	if err := json.Unmarshal(raw, &kdfResp); err != nil {
		t.Fatalf("unmarshal kdf-params: %v", err)
	}
	saltBytes, err := base64.StdEncoding.DecodeString(kdfResp.KdfSalt)
	if err != nil {
		t.Fatalf("decode kdf salt: %v", err)
	}
	verifier, err := auth.DeriveAuthVerifier(password, saltBytes, kdfResp.KdfParams)
	if err != nil {
		t.Fatalf("DeriveAuthVerifier: %v", err)
	}

	resp, raw = doJSON(t, srv, http.MethodPost, "/api/v1/auth/login", models.LoginRequest{
		Email:        email,
		AuthVerifier: verifier,
		DeviceName:   deviceName,
		Platform:     platform,
		AppVersion:   "0.2.0",
	}, "")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("login for %s failed (%d): %s", email, resp.StatusCode, string(raw))
	}
	var authResp models.AuthResponse
	if err := json.Unmarshal(raw, &authResp); err != nil {
		t.Fatalf("unmarshal login response: %v", err)
	}
	return authResp, verifier
}

func TestClosedRegistrationAdminWorkflowAndUserRevocation(t *testing.T) {
	srv := setupTestServerWithConfig(t, nil) // AllowPublicRegistration defaults to false

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("net.Listen: %v", err)
	}
	addr := ln.Addr().String()
	go func() {
		_ = srv.App.Listener(ln)
	}()
	t.Cleanup(func() {
		srv.Hub.CloseAll()
		if srv.WebSSH != nil {
			srv.WebSSH.CloseAll()
		}
		_ = srv.App.Shutdown()
	})

	// 1. Public registration must be rejected with 403 when closed.
	resp, raw := doJSON(t, srv, http.MethodPost, "/api/v1/auth/register", models.RegisterRequest{
		Email:        "stranger@example.com",
		AuthVerifier: "some-verifier",
		KdfSalt:      "base64-salt-1234",
		KdfParams:    auth.DefaultKdfParams(),
		DeviceName:   "Rogue",
		Platform:     "linux",
	}, "")
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for closed public registration, got %d: %s", resp.StatusCode, string(raw))
	}

	// 2. Ensure default admin user & sign in as admin.
	created, genPass, err := auth.EnsureAdminUser(t.Context(), srv.Store, "admin@portus.local", "AdminPass123!")
	if err != nil {
		t.Fatalf("EnsureAdminUser: %v", err)
	}
	if !created || genPass != "" {
		t.Fatalf("expected created=true and generatedPassword='', got created=%v gen=%q", created, genPass)
	}

	adminAuth, _ := loginWithPassword(t, srv, "admin@portus.local", "AdminPass123!", "Admin Browser", "web")
	if adminAuth.Role != models.RoleAdmin {
		t.Fatalf("expected admin role, got %q", adminAuth.Role)
	}

	// Verify GET /api/v1/auth/me returns admin profile.
	resp, raw = doJSON(t, srv, http.MethodGet, "/api/v1/auth/me", nil, adminAuth.AccessToken)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 /auth/me, got %d: %s", resp.StatusCode, string(raw))
	}
	var meResp models.UserProfileResponse
	if err := json.Unmarshal(raw, &meResp); err != nil {
		t.Fatalf("unmarshal /auth/me: %v", err)
	}
	if meResp.Role != models.RoleAdmin || meResp.Email != "admin@portus.local" {
		t.Fatalf("unexpected /auth/me payload: %+v", meResp)
	}

	// 3. Admin lists users & creates a regular user.
	resp, raw = doJSON(t, srv, http.MethodGet, "/api/v1/admin/users", nil, adminAuth.AccessToken)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 /admin/users, got %d: %s", resp.StatusCode, string(raw))
	}
	var listResp models.AdminUsersResponse
	if err := json.Unmarshal(raw, &listResp); err != nil {
		t.Fatalf("unmarshal admin users: %v", err)
	}
	if len(listResp.Users) != 1 || listResp.Users[0].Email != "admin@portus.local" {
		t.Fatalf("unexpected initial admin user list: %+v", listResp.Users)
	}

	resp, raw = doJSON(t, srv, http.MethodPost, "/api/v1/admin/users", models.AdminCreateUserRequest{
		Email:       "alice@portus.local",
		DisplayName: "Alice",
		Role:        models.RoleUser,
		Password:    "AlicePass123!",
	}, adminAuth.AccessToken)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 create user, got %d: %s", resp.StatusCode, string(raw))
	}
	var aliceSummary models.AdminUserSummary
	if err := json.Unmarshal(raw, &aliceSummary); err != nil {
		t.Fatalf("unmarshal created user: %v", err)
	}
	if !aliceSummary.MustChangePassword || aliceSummary.Role != models.RoleUser {
		t.Fatalf("unexpected created user summary: %+v", aliceSummary)
	}

	// 4. Alice signs in, is blocked from /admin/*, and changes her password.
	aliceAuth, aliceOldVerifier := loginWithPassword(t, srv, "alice@portus.local", "AlicePass123!", "Alice Laptop", "linux")
	if !aliceAuth.MustChangePassword {
		t.Fatalf("expected must_change_password=true on first login")
	}

	resp, _ = doJSON(t, srv, http.MethodGet, "/api/v1/admin/users", nil, aliceAuth.AccessToken)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for non-admin on /admin/users, got %d", resp.StatusCode)
	}

	newSaltBytes, newSaltB64, err := auth.GenerateKdfSalt()
	if err != nil {
		t.Fatalf("GenerateKdfSalt: %v", err)
	}
	newParams := auth.DefaultKdfParams()
	aliceNewVerifier, err := auth.DeriveAuthVerifier("AliceRotated456!", newSaltBytes, newParams)
	if err != nil {
		t.Fatalf("DeriveAuthVerifier new: %v", err)
	}
	resp, raw = doJSON(t, srv, http.MethodPost, "/api/v1/auth/change-password", models.ChangePasswordRequest{
		CurrentAuthVerifier: aliceOldVerifier,
		NewAuthVerifier:     aliceNewVerifier,
		NewKdfSalt:          newSaltB64,
		NewKdfParams:        newParams,
		Items:               []models.SyncPushItem{},
	}, aliceAuth.AccessToken)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 change-password, got %d: %s", resp.StatusCode, string(raw))
	}
	var updatedMe models.UserProfileResponse
	if err := json.Unmarshal(raw, &updatedMe); err != nil {
		t.Fatalf("unmarshal change-password: %v", err)
	}
	if updatedMe.MustChangePassword {
		t.Fatalf("expected must_change_password=false after change-password")
	}

	// 5. Open Alice's sync WS, then admin disables Alice -> WS disconnects immediately and JWT is rejected.
	aliceWS, _, err := websocket.DefaultDialer.Dial(fmt.Sprintf("ws://%s/api/v1/sync/ws?token=%s", addr, aliceAuth.AccessToken), nil)
	if err != nil {
		t.Fatalf("dial alice ws: %v", err)
	}
	defer aliceWS.Close()

	disabledTrue := true
	resp, raw = doJSON(t, srv, http.MethodPatch, "/api/v1/admin/users/"+aliceSummary.ID, models.AdminUpdateUserRequest{
		Disabled: &disabledTrue,
	}, adminAuth.AccessToken)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 disable user, got %d: %s", resp.StatusCode, string(raw))
	}

	_ = aliceWS.SetReadDeadline(time.Now().Add(3 * time.Second))
	if _, _, wsErr := aliceWS.ReadMessage(); wsErr == nil {
		t.Fatalf("expected alice WebSocket to close immediately after user disable")
	}

	resp, _ = doJSON(t, srv, http.MethodGet, "/api/v1/auth/me", nil, aliceAuth.AccessToken)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 on disabled user's token, got %d", resp.StatusCode)
	}

	// 6. Admin lists user devices, resets password, and deletes user.
	resp, raw = doJSON(t, srv, http.MethodGet, "/api/v1/admin/users/"+aliceSummary.ID+"/devices", nil, adminAuth.AccessToken)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 admin user devices, got %d: %s", resp.StatusCode, string(raw))
	}
	var aliceDevices models.DevicesResponse
	if err := json.Unmarshal(raw, &aliceDevices); err != nil {
		t.Fatalf("unmarshal alice devices: %v", err)
	}
	if len(aliceDevices.Devices) == 0 {
		t.Fatalf("expected at least 1 device recorded for Alice")
	}

	resp, raw = doJSON(t, srv, http.MethodPost, "/api/v1/admin/users/"+aliceSummary.ID+"/reset-password", models.AdminResetPasswordRequest{
		Password:   "AliceReset789!",
		ClearVault: true,
	}, adminAuth.AccessToken)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 admin reset-password, got %d: %s", resp.StatusCode, string(raw))
	}
	var resetSummary models.AdminUserSummary
	if err := json.Unmarshal(raw, &resetSummary); err != nil {
		t.Fatalf("unmarshal reset summary: %v", err)
	}
	if !resetSummary.MustChangePassword {
		t.Fatalf("expected must_change_password=true after admin reset")
	}

	resp, _ = doJSON(t, srv, http.MethodDelete, "/api/v1/admin/users/"+aliceSummary.ID, nil, adminAuth.AccessToken)
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("expected 204 admin delete user, got %d", resp.StatusCode)
	}
}

func TestWebKeyGenerateAndStaticSPA(t *testing.T) {
	webDir := t.TempDir()
	assetsDir := filepath.Join(webDir, "assets")
	if err := os.MkdirAll(assetsDir, 0o755); err != nil {
		t.Fatalf("MkdirAll assets: %v", err)
	}
	if err := os.WriteFile(filepath.Join(webDir, "index.html"), []byte("<!doctype html><html><head><title>Portus Test</title></head><body>ok</body></html>"), 0o644); err != nil {
		t.Fatalf("WriteFile index.html: %v", err)
	}
	if err := os.WriteFile(filepath.Join(assetsDir, "main.js"), []byte("console.log('portus');"), 0o644); err != nil {
		t.Fatalf("WriteFile main.js: %v", err)
	}

	srv := setupTestServerWithConfig(t, func(cfg *config.Config) {
		cfg.WebDistDir = webDir
	})

	// 1. Static assets, SPA fallback, /health, and unknown /api JSON 404.
	resp, raw := doJSON(t, srv, http.MethodGet, "/", nil, "")
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(raw), "<title>Portus Test</title>") {
		t.Fatalf("expected 200 SPA index on /, got %d: %s", resp.StatusCode, string(raw))
	}

	resp, raw = doJSON(t, srv, http.MethodGet, "/settings", nil, "")
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(raw), "<title>Portus Test</title>") {
		t.Fatalf("expected 200 SPA fallback on /settings, got %d: %s", resp.StatusCode, string(raw))
	}

	resp, raw = doJSON(t, srv, http.MethodGet, "/assets/main.js", nil, "")
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(raw), "console.log('portus');") {
		t.Fatalf("expected 200 asset /assets/main.js, got %d: %s", resp.StatusCode, string(raw))
	}

	resp, _ = doJSON(t, srv, http.MethodGet, "/assets/missing.js", nil, "")
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 for missing asset, got %d", resp.StatusCode)
	}

	resp, raw = doJSON(t, srv, http.MethodGet, "/api/v1/does-not-exist", nil, "")
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 for unknown API route, got %d: %s", resp.StatusCode, string(raw))
	}
	var errResp models.ErrorResponse
	if err := json.Unmarshal(raw, &errResp); err != nil || errResp.Error != "not found" {
		t.Fatalf("expected JSON error 'not found' for unknown API route, got: %s", string(raw))
	}

	resp, raw = doJSON(t, srv, http.MethodGet, "/health", nil, "")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 /health with static middleware enabled, got %d: %s", resp.StatusCode, string(raw))
	}
	var health models.HealthResponse
	if err := json.Unmarshal(raw, &health); err != nil || health.Status != "ok" || health.DB != "sqlite" {
		t.Fatalf("unexpected /health payload: %s", string(raw))
	}

	// 2. Web Ed25519 keygen route requires auth and returns a valid OpenSSH keypair.
	resp, _ = doJSON(t, srv, http.MethodPost, "/api/v1/web/keys/generate", map[string]string{"name": "prod-key"}, "")
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauthenticated /web/keys/generate, got %d", resp.StatusCode)
	}

	if _, _, err := auth.EnsureAdminUser(t.Context(), srv.Store, "admin@portus.local", "AdminPass123!"); err != nil {
		t.Fatalf("EnsureAdminUser: %v", err)
	}
	adminAuth, _ := loginWithPassword(t, srv, "admin@portus.local", "AdminPass123!", "Web Browser", "web")

	resp, raw = doJSON(t, srv, http.MethodPost, "/api/v1/web/keys/generate", map[string]string{
		"name":    "prod-key",
		"comment": "web@portus",
	}, adminAuth.AccessToken)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 /web/keys/generate, got %d: %s", resp.StatusCode, string(raw))
	}
	var keyResp struct {
		KeyType     string `json:"keyType"`
		PublicKey   string `json:"publicKey"`
		PrivateKey  string `json:"privateKey"`
		Fingerprint string `json:"fingerprint"`
	}
	if err := json.Unmarshal(raw, &keyResp); err != nil {
		t.Fatalf("unmarshal keygen response: %v", err)
	}
	if keyResp.KeyType != "ed25519" ||
		!strings.HasPrefix(keyResp.PublicKey, "ssh-ed25519 ") ||
		!strings.Contains(keyResp.PrivateKey, "BEGIN OPENSSH PRIVATE KEY") ||
		!strings.HasPrefix(keyResp.Fingerprint, "SHA256:") {
		t.Fatalf("unexpected keygen output: %+v", keyResp)
	}
}


