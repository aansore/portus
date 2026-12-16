package auth_test

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/aansore/portus/server/internal/auth"
	"github.com/aansore/portus/server/internal/models"
	"github.com/aansore/portus/server/internal/storage"
	"github.com/gofiber/fiber/v2"
	"github.com/golang-jwt/jwt/v5"
)

func TestHashAndVerifyVerifier(t *testing.T) {
	verifier := "hkdf-client-verifier-0123456789abcdef"
	hash, err := auth.HashVerifier(verifier)
	if err != nil {
		t.Fatalf("HashVerifier: %v", err)
	}

	ok, err := auth.VerifyVerifier(verifier, hash)
	if err != nil || !ok {
		t.Fatalf("expected verifier to match (ok=%v, err=%v)", ok, err)
	}

	ok, err = auth.VerifyVerifier("wrong-verifier", hash)
	if err != nil || ok {
		t.Fatalf("expected wrong verifier mismatch (ok=%v, err=%v)", ok, err)
	}

	if _, err := auth.VerifyVerifier(verifier, "not-a-phc-hash"); err == nil {
		t.Fatalf("expected error for malformed PHC hash")
	}
}

func TestJWTSigningAndAlgProtection(t *testing.T) {
	store, err := storage.NewSQLiteStore(t.Context(), ":memory:")
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}
	defer store.Close()

	svc := auth.NewService(store, "unit-test-secret", 15*time.Minute, 24*time.Hour, nil)
	tok, err := svc.SignAccessToken("user-1", "dev-1", 1)
	if err != nil {
		t.Fatalf("SignAccessToken: %v", err)
	}

	claims, err := svc.ParseAccessToken(tok)
	if err != nil {
		t.Fatalf("ParseAccessToken: %v", err)
	}
	if claims.UserID != "user-1" || claims.DeviceID != "dev-1" {
		t.Fatalf("unexpected claims: %+v", claims)
	}

	// Wrong secret must fail
	otherSvc := auth.NewService(store, "other-secret", 15*time.Minute, 24*time.Hour, nil)
	if _, err := otherSvc.ParseAccessToken(tok); err == nil {
		t.Fatalf("expected ParseAccessToken with wrong secret to fail")
	}

	// Non-HS256 token (HS512) signed with same secret must be rejected
	hs512 := jwt.NewWithClaims(jwt.SigningMethodHS512, auth.Claims{
		UserID:   "user-1",
		DeviceID: "dev-1",
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour)),
		},
	})
	badAlgTok, err := hs512.SignedString([]byte("unit-test-secret"))
	if err != nil {
		t.Fatalf("sign hs512: %v", err)
	}
	if _, err := svc.ParseAccessToken(badAlgTok); err == nil {
		t.Fatalf("expected non-HS256 token to be rejected")
	}

	// Expired token must be rejected
	expiredSvc := auth.NewService(store, "unit-test-secret", -1*time.Minute, 24*time.Hour, nil)
	expTok, err := expiredSvc.SignAccessToken("user-1", "dev-1", 1)
	if err != nil {
		t.Fatalf("SignAccessToken expired: %v", err)
	}
	if _, err := svc.ParseAccessToken(expTok); err == nil {
		t.Fatalf("expected expired JWT to be rejected")
	}
}

func TestExpiredRefreshTokenRejected(t *testing.T) {
	store, err := storage.NewSQLiteStore(t.Context(), ":memory:")
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}
	defer store.Close()

	now := time.Now().UTC()
	err = store.CreateUserWithDeviceAndToken(
		t.Context(),
		models.User{
			ID:           "u1",
			Email:        "exp@example.com",
			VerifierHash: "h",
			KdfSalt:      "s",
			KdfParams:    models.KdfParams{MemoryKiB: 19456, Iterations: 2, Parallelism: 1},
			CreatedAt:    now,
		},
		models.Device{
			ID:         "d1",
			UserID:     "u1",
			Name:       "dev",
			Platform:   "linux",
			LastSeenAt: now,
			CreatedAt:  now,
		},
		models.RefreshToken{
			ID:        "rt1",
			UserID:    "u1",
			DeviceID:  "d1",
			TokenHash: "expired-hash",
			ExpiresAt: now.Add(-1 * time.Second),
			CreatedAt: now.Add(-1 * time.Hour),
		},
	)
	if err != nil {
		t.Fatalf("CreateUserWithDeviceAndToken: %v", err)
	}

	_, _, _, err = store.RotateRefreshToken(t.Context(), "expired-hash", models.RefreshToken{
		ID:        "rt2",
		TokenHash: "new-hash",
		ExpiresAt: now.Add(time.Hour),
		CreatedAt: now,
	}, 24*time.Hour)
	if err != storage.ErrTokenExpired {
		t.Fatalf("expected ErrTokenExpired, got %v", err)
	}
}

func TestSharedKdfVectorParity(t *testing.T) {
	defaults := auth.DefaultKdfParams()
	if defaults.MemoryKiB != 65536 || defaults.Iterations != 3 || defaults.Parallelism != 1 {
		t.Fatalf("unexpected DefaultKdfParams: %+v", defaults)
	}

	rawSalt, b64Salt, err := auth.GenerateKdfSalt()
	if err != nil {
		t.Fatalf("GenerateKdfSalt: %v", err)
	}
	if len(rawSalt) != 16 || base64.StdEncoding.EncodeToString(rawSalt) != b64Salt {
		t.Fatalf("unexpected salt encoding: rawLen=%d b64=%q", len(rawSalt), b64Salt)
	}

	params := models.KdfParams{MemoryKiB: 8192, Iterations: 1, Parallelism: 1}
	verifier, err := auth.DeriveAuthVerifier("portus-test-master-password", []byte("0123456789abcdef"), params)
	if err != nil {
		t.Fatalf("DeriveAuthVerifier: %v", err)
	}
	const expectedVerifier = "b8SmBukDBxB5plrD4a4R2whrXJeV26PnFQw/ikHP9rg="
	if verifier != expectedVerifier {
		t.Fatalf("shared KDF vector mismatch: got %q, want %q", verifier, expectedVerifier)
	}
	decoded, err := base64.StdEncoding.DecodeString(verifier)
	if err != nil || len(decoded) != 32 {
		t.Fatalf("expected 32-byte standard base64 verifier, got %q (err=%v)", verifier, err)
	}
}

func TestEnsureAdminUser(t *testing.T) {
	t.Run("generates 18-char password when ADMIN_PASSWORD is empty", func(t *testing.T) {
		store, err := storage.NewSQLiteStore(t.Context(), ":memory:")
		if err != nil {
			t.Fatalf("NewSQLiteStore: %v", err)
		}
		defer store.Close()

		created, genPass, err := auth.EnsureAdminUser(t.Context(), store, "Admin@Portus.Local", "")
		if err != nil {
			t.Fatalf("EnsureAdminUser: %v", err)
		}
		if !created || len(genPass) != 18 {
			t.Fatalf("expected created=true and 18-char password, got created=%v len=%d", created, len(genPass))
		}

		u, err := store.GetUserByEmail(t.Context(), "admin@portus.local")
		if err != nil {
			t.Fatalf("GetUserByEmail: %v", err)
		}
		if u.Role != models.RoleAdmin || u.Disabled || !u.MustChangePassword {
			t.Fatalf("unexpected admin user state: %+v", u)
		}
		saltBytes, err := base64.StdEncoding.DecodeString(u.KdfSalt)
		if err != nil || len(saltBytes) != 16 {
			t.Fatalf("expected 16-byte standard base64 salt, got %q (err=%v)", u.KdfSalt, err)
		}
		verifier, err := auth.DeriveAuthVerifier(genPass, saltBytes, u.KdfParams)
		if err != nil {
			t.Fatalf("DeriveAuthVerifier: %v", err)
		}
		ok, err := auth.VerifyVerifier(verifier, u.VerifierHash)
		if err != nil || !ok {
			t.Fatalf("generated password verifier failed verification: ok=%v err=%v", ok, err)
		}

		// Calling EnsureAdminUser again is a no-op
		created2, genPass2, err := auth.EnsureAdminUser(t.Context(), store, "admin@portus.local", "")
		if err != nil || created2 || genPass2 != "" {
			t.Fatalf("expected second EnsureAdminUser to no-op, got created=%v gen=%q err=%v", created2, genPass2, err)
		}
	})

	t.Run("uses configured password with MustChangePassword=false", func(t *testing.T) {
		store, err := storage.NewSQLiteStore(t.Context(), ":memory:")
		if err != nil {
			t.Fatalf("NewSQLiteStore: %v", err)
		}
		defer store.Close()

		created, genPass, err := auth.EnsureAdminUser(t.Context(), store, "root@example.com", "configured-admin-pass")
		if err != nil {
			t.Fatalf("EnsureAdminUser: %v", err)
		}
		if !created || genPass != "" {
			t.Fatalf("expected created=true and empty generatedPassword, got created=%v gen=%q", created, genPass)
		}
		u, err := store.GetUserByEmail(t.Context(), "root@example.com")
		if err != nil {
			t.Fatalf("GetUserByEmail: %v", err)
		}
		if u.Role != models.RoleAdmin || u.MustChangePassword || u.Disabled {
			t.Fatalf("unexpected configured admin user state: %+v", u)
		}
	})

	t.Run("promotes existing user matching normalized email to active admin", func(t *testing.T) {
		store, err := storage.NewSQLiteStore(t.Context(), ":memory:")
		if err != nil {
			t.Fatalf("NewSQLiteStore: %v", err)
		}
		defer store.Close()

		now := time.Now().UTC()
		if err := store.CreateUser(t.Context(), models.User{
			ID:           "existing-1",
			Email:        "ops@example.com",
			DisplayName:  "Ops User",
			Role:         models.RoleUser,
			Disabled:     true,
			VerifierHash: "existing-hash",
			KdfSalt:      "existing-salt",
			KdfParams:    auth.DefaultKdfParams(),
			CreatedAt:    now,
		}); err != nil {
			t.Fatalf("CreateUser: %v", err)
		}

		created, genPass, err := auth.EnsureAdminUser(t.Context(), store, "  OPS@Example.COM ", "")
		if err != nil {
			t.Fatalf("EnsureAdminUser promote: %v", err)
		}
		if created || genPass != "" {
			t.Fatalf("expected promotion without new creation, got created=%v gen=%q", created, genPass)
		}
		u, err := store.GetUserByID(t.Context(), "existing-1")
		if err != nil {
			t.Fatalf("GetUserByID: %v", err)
		}
		if u.Role != models.RoleAdmin || u.Disabled || u.VerifierHash != "existing-hash" {
			t.Fatalf("expected promoted enabled admin preserving credentials, got %+v", u)
		}
	})
}

func newTestAuthApp(svc *auth.Service) *fiber.App {
	app := fiber.New()
	v1 := app.Group("/api/v1")
	authGroup := v1.Group("/auth")
	authGroup.Post("/register", svc.Register)
	authGroup.Post("/kdf-params", svc.GetKdfParams)
	authGroup.Post("/login", svc.Login)
	authGroup.Post("/refresh", svc.Refresh)
	authGroup.Post("/logout", svc.RequireAuth(false), svc.Logout)
	authGroup.Get("/me", svc.RequireAuth(false), svc.GetMe)
	authGroup.Post("/change-password", svc.RequireAuth(false), svc.ChangePassword)

	adminGroup := v1.Group("/admin", svc.RequireAuth(false), svc.RequireAdmin())
	adminGroup.Get("/users", svc.AdminListUsers)
	adminGroup.Post("/users", svc.AdminCreateUser)
	adminGroup.Patch("/users/:id", svc.AdminUpdateUser)
	adminGroup.Post("/users/:id/reset-password", svc.AdminResetUserPassword)
	adminGroup.Delete("/users/:id", svc.AdminDeleteUser)
	adminGroup.Get("/users/:id/devices", svc.AdminListUserDevices)
	adminGroup.Delete("/users/:id/devices/:deviceId", svc.AdminRevokeUserDevice)

	return app
}

func doAuthJSON(t *testing.T, app *fiber.App, method, path string, body any, bearer string) (*http.Response, []byte) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal body: %v", err)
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
	resp, err := app.Test(req, -1)
	if err != nil {
		t.Fatalf("app.Test %s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read body: %v", err)
	}
	return resp, raw
}

func TestRegistrationGatingAndDisabledUserAndChangePassword(t *testing.T) {
	store, err := storage.NewSQLiteStore(t.Context(), ":memory:")
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}
	defer store.Close()

	// 1. Default service blocks public registration with 403.
	blockedSvc := auth.NewService(store, "jwt-secret", 15*time.Minute, 24*time.Hour, nil)
	blockedApp := newTestAuthApp(blockedSvc)

	regReq := models.RegisterRequest{
		Email:        "user1@example.com",
		AuthVerifier: "verifier-v1",
		KdfSalt:      base64.StdEncoding.EncodeToString([]byte("0123456789abcdef")),
		KdfParams:    models.KdfParams{MemoryKiB: 8192, Iterations: 1, Parallelism: 1},
		DeviceName:   "Browser",
		Platform:     "web",
	}
	resp, raw := doAuthJSON(t, blockedApp, http.MethodPost, "/api/v1/auth/register", regReq, "")
	if resp.StatusCode != http.StatusForbidden || !strings.Contains(string(raw), "public registration is disabled; please contact your administrator") {
		t.Fatalf("expected 403 disabled registration, got %d: %s", resp.StatusCode, string(raw))
	}

	// 2. Service with public registration enabled allows registration.
	openSvc := auth.NewService(store, "jwt-secret", 15*time.Minute, 24*time.Hour, nil, auth.WithAllowPublicRegistration(true))
	openApp := newTestAuthApp(openSvc)

	resp, raw = doAuthJSON(t, openApp, http.MethodPost, "/api/v1/auth/register", regReq, "")
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 register when allowed, got %d: %s", resp.StatusCode, string(raw))
	}
	var authResp models.AuthResponse
	_ = json.Unmarshal(raw, &authResp)
	if authResp.Email != "user1@example.com" || authResp.Role != models.RoleUser || authResp.MustChangePassword {
		t.Fatalf("unexpected AuthResponse fields: %+v", authResp)
	}

	// 3. Push an E2EE item, then rotate password via POST /api/v1/auth/change-password.
	tLater := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	tEarlier := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	if _, err := store.PushSyncItems(t.Context(), authResp.UserID, []models.SyncPushItem{
		{
			ID:         "host-1",
			ItemType:   models.ItemTypeHost,
			Ciphertext: "old-cipher",
			Nonce:      "old-nonce",
			Version:    4,
			Deleted:    false,
			UpdatedAt:  tLater,
		},
	}); err != nil {
		t.Fatalf("PushSyncItems: %v", err)
	}

	// Wrong current verifier -> 401
	resp, _ = doAuthJSON(t, openApp, http.MethodPost, "/api/v1/auth/change-password", models.ChangePasswordRequest{
		CurrentAuthVerifier: "wrong-verifier",
		NewAuthVerifier:     "verifier-v2",
		NewKdfSalt:          base64.StdEncoding.EncodeToString([]byte("fedcba9876543210")),
		NewKdfParams:        auth.DefaultKdfParams(),
	}, authResp.AccessToken)
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for wrong current_auth_verifier, got %d", resp.StatusCode)
	}

	// Valid change password with same version and earlier timestamp (must succeed without LWW rejection)
	newSalt := base64.StdEncoding.EncodeToString([]byte("fedcba9876543210"))
	resp, raw = doAuthJSON(t, openApp, http.MethodPost, "/api/v1/auth/change-password", models.ChangePasswordRequest{
		CurrentAuthVerifier: "verifier-v1",
		NewAuthVerifier:     "verifier-v2",
		NewKdfSalt:          newSalt,
		NewKdfParams:        auth.DefaultKdfParams(),
		Items: []models.SyncPushItem{
			{
				ID:         "host-1",
				ItemType:   models.ItemTypeHost,
				Ciphertext: "rotated-cipher",
				Nonce:      "rotated-nonce",
				Version:    4,
				Deleted:    false,
				UpdatedAt:  tEarlier,
			},
		},
	}, authResp.AccessToken)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 change-password, got %d: %s", resp.StatusCode, string(raw))
	}
	var profile models.UserProfileResponse
	_ = json.Unmarshal(raw, &profile)
	if profile.KdfSalt != newSalt || profile.MustChangePassword || profile.SyncCursor != 2 {
		t.Fatalf("unexpected profile after change-password: %+v", profile)
	}

	// GetMe reflects updated state
	resp, raw = doAuthJSON(t, openApp, http.MethodGet, "/api/v1/auth/me", nil, authResp.AccessToken)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 /auth/me, got %d: %s", resp.StatusCode, string(raw))
	}
	var me models.UserProfileResponse
	_ = json.Unmarshal(raw, &me)
	if me.ID != authResp.UserID || me.Email != "user1@example.com" || me.KdfSalt != newSalt {
		t.Fatalf("unexpected /auth/me response: %+v", me)
	}

	// Old verifier rejected, new verifier accepted
	resp, _ = doAuthJSON(t, openApp, http.MethodPost, "/api/v1/auth/login", models.LoginRequest{
		Email:        "user1@example.com",
		AuthVerifier: "verifier-v1",
	}, "")
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 login with old verifier, got %d", resp.StatusCode)
	}
	resp, raw = doAuthJSON(t, openApp, http.MethodPost, "/api/v1/auth/login", models.LoginRequest{
		Email:        "user1@example.com",
		AuthVerifier: "verifier-v2",
	}, "")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 login with new verifier, got %d: %s", resp.StatusCode, string(raw))
	}
	var login2 models.AuthResponse
	_ = json.Unmarshal(raw, &login2)

	// 4. Disable user -> Login, Refresh, and RequireAuth (/auth/me) all return 403 "account is disabled".
	disabledTrue := true
	if _, err := store.UpdateUser(t.Context(), authResp.UserID, nil, nil, &disabledTrue); err != nil {
		t.Fatalf("UpdateUser disable: %v", err)
	}
	if err := store.RevokeAllUserDevices(t.Context(), authResp.UserID); err != nil {
		t.Fatalf("RevokeAllUserDevices: %v", err)
	}

	resp, raw = doAuthJSON(t, openApp, http.MethodPost, "/api/v1/auth/login", models.LoginRequest{
		Email:        "user1@example.com",
		AuthVerifier: "verifier-v2",
	}, "")
	if resp.StatusCode != http.StatusForbidden || !strings.Contains(string(raw), "account is disabled") {
		t.Fatalf("expected 403 account is disabled on Login, got %d: %s", resp.StatusCode, string(raw))
	}

	resp, raw = doAuthJSON(t, openApp, http.MethodPost, "/api/v1/auth/refresh", models.RefreshRequest{
		RefreshToken: login2.RefreshToken,
	}, "")
	if resp.StatusCode != http.StatusForbidden || !strings.Contains(string(raw), "account is disabled") {
		t.Fatalf("expected 403 account is disabled on Refresh, got %d: %s", resp.StatusCode, string(raw))
	}

	resp, raw = doAuthJSON(t, openApp, http.MethodGet, "/api/v1/auth/me", nil, login2.AccessToken)
	if resp.StatusCode != http.StatusForbidden || !strings.Contains(string(raw), "account is disabled") {
		t.Fatalf("expected 403 account is disabled on RequireAuth, got %d: %s", resp.StatusCode, string(raw))
	}
}

func TestAdminHandlersCRUDAndProtections(t *testing.T) {
	store, err := storage.NewSQLiteStore(t.Context(), ":memory:")
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}
	defer store.Close()

	var revokedDevices []string
	var revokedUsers []string
	svc := auth.NewService(
		store,
		"admin-test-secret",
		15*time.Minute,
		24*time.Hour,
		func(userID, deviceID string) {
			revokedDevices = append(revokedDevices, userID+":"+deviceID)
		},
		auth.WithUserRevokeHook(func(userID string) {
			revokedUsers = append(revokedUsers, userID)
		}),
	)
	app := newTestAuthApp(svc)

	// Bootstrap admin with explicit password.
	if _, _, err := auth.EnsureAdminUser(t.Context(), store, "admin@portus.local", "admin-master-pass"); err != nil {
		t.Fatalf("EnsureAdminUser: %v", err)
	}

	// Admin logs in via kdf-params + DeriveAuthVerifier.
	resp, raw := doAuthJSON(t, app, http.MethodPost, "/api/v1/auth/kdf-params", models.KdfParamsRequest{Email: "admin@portus.local"}, "")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("admin kdf-params failed: %d %s", resp.StatusCode, string(raw))
	}
	var adminKdf models.KdfParamsResponse
	_ = json.Unmarshal(raw, &adminKdf)
	adminSalt, _ := base64.StdEncoding.DecodeString(adminKdf.KdfSalt)
	adminVerifier, err := auth.DeriveAuthVerifier("admin-master-pass", adminSalt, adminKdf.KdfParams)
	if err != nil {
		t.Fatalf("DeriveAuthVerifier admin: %v", err)
	}

	resp, raw = doAuthJSON(t, app, http.MethodPost, "/api/v1/auth/login", models.LoginRequest{
		Email:        "admin@portus.local",
		AuthVerifier: adminVerifier,
		DeviceName:   "Admin Console",
		Platform:     "web",
	}, "")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("admin login failed: %d %s", resp.StatusCode, string(raw))
	}
	var adminAuth models.AuthResponse
	_ = json.Unmarshal(raw, &adminAuth)
	if adminAuth.Role != models.RoleAdmin {
		t.Fatalf("expected admin role, got %+v", adminAuth)
	}

	// Admin creates user A with plaintext password.
	resp, raw = doAuthJSON(t, app, http.MethodPost, "/api/v1/admin/users", models.AdminCreateUserRequest{
		Email:       "alice@portus.local",
		DisplayName: "Alice",
		Role:        models.RoleUser,
		Password:    "alice-initial-pass",
	}, adminAuth.AccessToken)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("AdminCreateUser plaintext failed: %d %s", resp.StatusCode, string(raw))
	}
	var aliceSummary models.AdminUserSummary
	_ = json.Unmarshal(raw, &aliceSummary)
	if !aliceSummary.MustChangePassword || aliceSummary.Role != models.RoleUser {
		t.Fatalf("unexpected created user summary: %+v", aliceSummary)
	}

	// Admin creates user B with client-derived verifier + must_change_password=false.
	bSalt, bSaltB64, _ := auth.GenerateKdfSalt()
	bParams := models.KdfParams{MemoryKiB: 8192, Iterations: 1, Parallelism: 1}
	bVerifier, _ := auth.DeriveAuthVerifier("bob-pass", bSalt, bParams)
	mustChangeFalse := false
	resp, raw = doAuthJSON(t, app, http.MethodPost, "/api/v1/admin/users", models.AdminCreateUserRequest{
		Email:              "bob@portus.local",
		DisplayName:        "Bob",
		Role:               models.RoleUser,
		AuthVerifier:       bVerifier,
		KdfSalt:            bSaltB64,
		KdfParams:          &bParams,
		MustChangePassword: &mustChangeFalse,
	}, adminAuth.AccessToken)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("AdminCreateUser verifier failed: %d %s", resp.StatusCode, string(raw))
	}
	var bobSummary models.AdminUserSummary
	_ = json.Unmarshal(raw, &bobSummary)
	if bobSummary.MustChangePassword {
		t.Fatalf("expected must_change_password=false for Bob")
	}

	// Alice logs in and gets 403 on admin endpoints.
	resp, raw = doAuthJSON(t, app, http.MethodPost, "/api/v1/auth/kdf-params", models.KdfParamsRequest{Email: "alice@portus.local"}, "")
	var aliceKdf models.KdfParamsResponse
	_ = json.Unmarshal(raw, &aliceKdf)
	aliceSalt, _ := base64.StdEncoding.DecodeString(aliceKdf.KdfSalt)
	aliceVerifier, _ := auth.DeriveAuthVerifier("alice-initial-pass", aliceSalt, aliceKdf.KdfParams)
	resp, raw = doAuthJSON(t, app, http.MethodPost, "/api/v1/auth/login", models.LoginRequest{
		Email:        "alice@portus.local",
		AuthVerifier: aliceVerifier,
		DeviceName:   "Alice Phone",
		Platform:     "android",
	}, "")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("alice login failed: %d %s", resp.StatusCode, string(raw))
	}
	var aliceAuth models.AuthResponse
	_ = json.Unmarshal(raw, &aliceAuth)
	if !aliceAuth.MustChangePassword {
		t.Fatalf("expected alice MustChangePassword=true on login")
	}

	resp, _ = doAuthJSON(t, app, http.MethodGet, "/api/v1/admin/users", nil, aliceAuth.AccessToken)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for non-admin calling admin endpoint, got %d", resp.StatusCode)
	}

	// Protect last active admin from disabling or demoting.
	roleUser := models.RoleUser
	disabledTrue := true
	resp, _ = doAuthJSON(t, app, http.MethodPatch, "/api/v1/admin/users/"+adminAuth.UserID, models.AdminUpdateUserRequest{
		Role: &roleUser,
	}, adminAuth.AccessToken)
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 when demoting last active admin, got %d", resp.StatusCode)
	}
	resp, _ = doAuthJSON(t, app, http.MethodPatch, "/api/v1/admin/users/"+adminAuth.UserID, models.AdminUpdateUserRequest{
		Disabled: &disabledTrue,
	}, adminAuth.AccessToken)
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 when disabling last active admin, got %d", resp.StatusCode)
	}

	// Protect self-delete.
	resp, _ = doAuthJSON(t, app, http.MethodDelete, "/api/v1/admin/users/"+adminAuth.UserID, nil, adminAuth.AccessToken)
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 when deleting self, got %d", resp.StatusCode)
	}

	// Admin lists Alice's devices and revokes her device.
	resp, raw = doAuthJSON(t, app, http.MethodGet, "/api/v1/admin/users/"+aliceSummary.ID+"/devices", nil, adminAuth.AccessToken)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("AdminListUserDevices failed: %d %s", resp.StatusCode, string(raw))
	}
	var aliceDevs models.DevicesResponse
	_ = json.Unmarshal(raw, &aliceDevs)
	if len(aliceDevs.Devices) != 1 || aliceDevs.Devices[0].ID != aliceAuth.DeviceID {
		t.Fatalf("unexpected alice devices: %+v", aliceDevs)
	}

	resp, _ = doAuthJSON(t, app, http.MethodDelete, "/api/v1/admin/users/"+aliceSummary.ID+"/devices/"+aliceAuth.DeviceID, nil, adminAuth.AccessToken)
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("AdminRevokeUserDevice failed: %d", resp.StatusCode)
	}
	if len(revokedDevices) != 1 || revokedDevices[0] != aliceSummary.ID+":"+aliceAuth.DeviceID {
		t.Fatalf("expected onDeviceRevoked hook call, got %+v", revokedDevices)
	}
	resp, _ = doAuthJSON(t, app, http.MethodGet, "/api/v1/auth/me", nil, aliceAuth.AccessToken)
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 after device revoke, got %d", resp.StatusCode)
	}

	// Admin disables Bob -> revokes Bob's devices + fires onUserRevoked.
	resp, raw = doAuthJSON(t, app, http.MethodPost, "/api/v1/auth/login", models.LoginRequest{
		Email:        "bob@portus.local",
		AuthVerifier: bVerifier,
		DeviceName:   "Bob Laptop",
		Platform:     "linux",
	}, "")
	var bobAuth models.AuthResponse
	_ = json.Unmarshal(raw, &bobAuth)

	resp, raw = doAuthJSON(t, app, http.MethodPatch, "/api/v1/admin/users/"+bobSummary.ID, models.AdminUpdateUserRequest{
		Disabled: &disabledTrue,
	}, adminAuth.AccessToken)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("AdminUpdateUser disable Bob failed: %d %s", resp.StatusCode, string(raw))
	}
	if len(revokedUsers) != 1 || revokedUsers[0] != bobSummary.ID {
		t.Fatalf("expected onUserRevoked hook for Bob, got %+v", revokedUsers)
	}
	resp, _ = doAuthJSON(t, app, http.MethodGet, "/api/v1/auth/me", nil, bobAuth.AccessToken)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for disabled Bob, got %d", resp.StatusCode)
	}

	// Admin resets Alice's password with clear_vault=true.
	if _, err := store.PushSyncItems(t.Context(), aliceSummary.ID, []models.SyncPushItem{
		{ID: "i1", ItemType: models.ItemTypeHost, Ciphertext: "c", Nonce: "n", Version: 1, UpdatedAt: time.Now().UTC()},
	}); err != nil {
		t.Fatalf("PushSyncItems for alice: %v", err)
	}
	resp, raw = doAuthJSON(t, app, http.MethodPost, "/api/v1/admin/users/"+aliceSummary.ID+"/reset-password", models.AdminResetPasswordRequest{
		Password:   "alice-reset-pass",
		ClearVault: true,
	}, adminAuth.AccessToken)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("AdminResetUserPassword failed: %d %s", resp.StatusCode, string(raw))
	}
	var resetSummary models.AdminUserSummary
	_ = json.Unmarshal(raw, &resetSummary)
	if resetSummary.SyncCursor != 0 || !resetSummary.MustChangePassword || resetSummary.DeviceCount != 0 {
		t.Fatalf("unexpected reset summary: %+v", resetSummary)
	}
	if len(revokedUsers) != 2 || revokedUsers[1] != aliceSummary.ID {
		t.Fatalf("expected onUserRevoked on password reset, got %+v", revokedUsers)
	}

	// Admin deletes Bob -> 204 and fires onUserRevoked.
	resp, _ = doAuthJSON(t, app, http.MethodDelete, "/api/v1/admin/users/"+bobSummary.ID, nil, adminAuth.AccessToken)
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("AdminDeleteUser failed: %d", resp.StatusCode)
	}
	if len(revokedUsers) != 3 || revokedUsers[2] != bobSummary.ID {
		t.Fatalf("expected onUserRevoked on delete, got %+v", revokedUsers)
	}

	// Verify list users has Admin + Alice.
	resp, raw = doAuthJSON(t, app, http.MethodGet, "/api/v1/admin/users", nil, adminAuth.AccessToken)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("AdminListUsers failed: %d %s", resp.StatusCode, string(raw))
	}
	var listResp models.AdminUsersResponse
	_ = json.Unmarshal(raw, &listResp)
	if len(listResp.Users) != 2 {
		t.Fatalf("expected 2 users remaining, got %d", len(listResp.Users))
	}
}

func TestWebCookieSessionAndPermanentDeviceDeletion(t *testing.T) {
	store, err := storage.NewSQLiteStore(t.Context(), ":memory:")
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}
	defer store.Close()
	svc := auth.NewService(
		store,
		"test-secret-0123456789abcdef",
		15*time.Minute,
		30*24*time.Hour,
		nil,
		auth.WithAllowPublicRegistration(false),
	)

	app := fiber.New()
	app.Post("/api/v1/auth/kdf-params", svc.GetKdfParams)
	app.Post("/api/v1/auth/login", svc.Login)
	app.Post("/api/v1/auth/refresh", svc.Refresh)
	app.Post("/api/v1/auth/logout", svc.RequireAuth(false), svc.Logout)
	app.Get("/api/v1/devices", svc.RequireAuth(false), svc.ListDevices)
	app.Delete("/api/v1/devices/:id", svc.RequireAuth(false), svc.RevokeDevice)
	app.Delete("/api/v1/devices/:id/permanent", svc.RequireAuth(false), svc.DeleteDevice)
	app.Get("/api/v1/admin/users/:id/devices", svc.RequireAuth(false), svc.RequireAdmin(), svc.AdminListUserDevices)
	app.Delete("/api/v1/admin/users/:id/devices/:deviceId", svc.RequireAuth(false), svc.RequireAdmin(), svc.AdminRevokeUserDevice)
	app.Delete("/api/v1/admin/users/:id/devices/:deviceId/permanent", svc.RequireAuth(false), svc.RequireAdmin(), svc.AdminDeleteUserDevice)

	if _, _, err := auth.EnsureAdminUser(t.Context(), store, "admin@portus.local", "AdminSecret123!"); err != nil {
		t.Fatalf("EnsureAdminUser: %v", err)
	}
	kdfResp, kdfRaw := doAuthJSON(t, app, http.MethodPost, "/api/v1/auth/kdf-params", models.KdfParamsRequest{Email: "admin@portus.local"}, "")
	if kdfResp.StatusCode != http.StatusOK {
		t.Fatalf("kdf-params failed: %s", string(kdfRaw))
	}
	var kdf models.KdfParamsResponse
	_ = json.Unmarshal(kdfRaw, &kdf)
	saltBytes, _ := base64.StdEncoding.DecodeString(kdf.KdfSalt)
	verifier, _ := auth.DeriveAuthVerifier("AdminSecret123!", saltBytes, kdf.KdfParams)

	// 1. Web login sets HttpOnly 7-day cookie.
	loginResp, loginRaw := doAuthJSON(t, app, http.MethodPost, "/api/v1/auth/login", models.LoginRequest{
		Email:        "admin@portus.local",
		AuthVerifier: verifier,
		DeviceName:   "Chrome on Linux",
		Platform:     "web",
	}, "")
	if loginResp.StatusCode != http.StatusOK {
		t.Fatalf("web login failed: %s", string(loginRaw))
	}
	var webAuth1 models.AuthResponse
	_ = json.Unmarshal(loginRaw, &webAuth1)
	if webAuth1.SessionExpiresAt == nil {
		t.Fatalf("expected session_expires_at in web login response")
	}
	if time.Until(*webAuth1.SessionExpiresAt) > auth.WebSessionMaxTTL+time.Minute {
		t.Fatalf("expected web session expiry <= 7d, got %v", webAuth1.SessionExpiresAt)
	}

	var sessionCookie *http.Cookie
	for _, ck := range loginResp.Cookies() {
		if ck.Name == auth.WebSessionCookieName {
			sessionCookie = ck
		}
	}
	if sessionCookie == nil || !sessionCookie.HttpOnly || sessionCookie.Value == "" || sessionCookie.MaxAge > 7*86400 {
		t.Fatalf("unexpected web session cookie: %+v", sessionCookie)
	}

	// 2. Cookie-only refresh (empty JSON body) rotates cookie & access token.
	refReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/refresh", nil)
	refReq.AddCookie(sessionCookie)
	refResp, err := app.Test(refReq, -1)
	if err != nil {
		t.Fatalf("cookie refresh App.Test: %v", err)
	}
	refRaw, _ := io.ReadAll(refResp.Body)
	refResp.Body.Close()
	if refResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 cookie-only refresh, got %d: %s", refResp.StatusCode, string(refRaw))
	}
	var refBody models.RefreshResponse
	_ = json.Unmarshal(refRaw, &refBody)
	if refBody.AccessToken == "" || refBody.SessionExpiresAt == nil {
		t.Fatalf("unexpected cookie refresh body: %+v", refBody)
	}
	var rotatedCookie *http.Cookie
	for _, ck := range refResp.Cookies() {
		if ck.Name == auth.WebSessionCookieName {
			rotatedCookie = ck
		}
	}
	if rotatedCookie == nil || rotatedCookie.Value == "" || rotatedCookie.Value == sessionCookie.Value {
		t.Fatalf("expected rotated web session cookie, got %+v", rotatedCookie)
	}

	// 3. Login second session, revoke first, reject permanent delete on active, allow delete after revoke.
	login2Resp, login2Raw := doAuthJSON(t, app, http.MethodPost, "/api/v1/auth/login", models.LoginRequest{
		Email:        "admin@portus.local",
		AuthVerifier: verifier,
		DeviceName:   "Portus-linux",
		Platform:     "linux",
	}, "")
	if login2Resp.StatusCode != http.StatusOK {
		t.Fatalf("login2 failed: %s", string(login2Raw))
	}
	var nativeAuth2 models.AuthResponse
	_ = json.Unmarshal(login2Raw, &nativeAuth2)

	// Cannot delete active device.
	delActiveResp, _ := doAuthJSON(t, app, http.MethodDelete, "/api/v1/devices/"+webAuth1.DeviceID+"/permanent", nil, nativeAuth2.AccessToken)
	if delActiveResp.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 deleting active device, got %d", delActiveResp.StatusCode)
	}

	// Revoke first device -> its cookie refresh returns 401 and clears cookie.
	revResp, _ := doAuthJSON(t, app, http.MethodDelete, "/api/v1/devices/"+webAuth1.DeviceID, nil, nativeAuth2.AccessToken)
	if revResp.StatusCode != http.StatusNoContent {
		t.Fatalf("expected 204 revoking device1, got %d", revResp.StatusCode)
	}

	badRefReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/refresh", nil)
	badRefReq.AddCookie(rotatedCookie)
	badRefResp, err := app.Test(badRefReq, -1)
	if err != nil {
		t.Fatalf("revoked cookie refresh App.Test: %v", err)
	}
	badRefResp.Body.Close()
	if badRefResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 refreshing revoked cookie, got %d", badRefResp.StatusCode)
	}
	var clearedCookie *http.Cookie
	for _, ck := range badRefResp.Cookies() {
		if ck.Name == auth.WebSessionCookieName {
			clearedCookie = ck
		}
	}
	if clearedCookie == nil || clearedCookie.Value != "" || (!clearedCookie.Expires.IsZero() && clearedCookie.Expires.After(time.Now())) || clearedCookie.MaxAge > 0 {
		t.Fatalf("expected cleared cookie on 401 refresh, got %+v", clearedCookie)
	}

	// Delete revoked device -> 204 and removed from devices list.
	delRevResp, _ := doAuthJSON(t, app, http.MethodDelete, "/api/v1/devices/"+webAuth1.DeviceID+"/permanent", nil, nativeAuth2.AccessToken)
	if delRevResp.StatusCode != http.StatusNoContent {
		t.Fatalf("expected 204 deleting revoked device, got %d", delRevResp.StatusCode)
	}
	listResp, listRaw := doAuthJSON(t, app, http.MethodGet, "/api/v1/devices", nil, nativeAuth2.AccessToken)
	if listResp.StatusCode != http.StatusOK {
		t.Fatalf("list devices failed: %s", string(listRaw))
	}
	var devList models.DevicesResponse
	_ = json.Unmarshal(listRaw, &devList)
	if len(devList.Devices) != 1 || devList.Devices[0].ID != nativeAuth2.DeviceID {
		t.Fatalf("expected only nativeAuth2 remaining after permanent delete, got %+v", devList.Devices)
	}

	// Admin revoke & permanent delete on a 3rd device.
	_, login3Raw := doAuthJSON(t, app, http.MethodPost, "/api/v1/auth/login", models.LoginRequest{
		Email:        "admin@portus.local",
		AuthVerifier: verifier,
		DeviceName:   "Device 3",
		Platform:     "windows",
	}, "")
	var dev3 models.AuthResponse
	_ = json.Unmarshal(login3Raw, &dev3)

	admDelActive, _ := doAuthJSON(t, app, http.MethodDelete, "/api/v1/admin/users/"+nativeAuth2.UserID+"/devices/"+dev3.DeviceID+"/permanent", nil, nativeAuth2.AccessToken)
	if admDelActive.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 admin deleting active device, got %d", admDelActive.StatusCode)
	}
	_, _ = doAuthJSON(t, app, http.MethodDelete, "/api/v1/admin/users/"+nativeAuth2.UserID+"/devices/"+dev3.DeviceID, nil, nativeAuth2.AccessToken)
	admDelRev, _ := doAuthJSON(t, app, http.MethodDelete, "/api/v1/admin/users/"+nativeAuth2.UserID+"/devices/"+dev3.DeviceID+"/permanent", nil, nativeAuth2.AccessToken)
	if admDelRev.StatusCode != http.StatusNoContent {
		t.Fatalf("expected 204 admin deleting revoked device, got %d", admDelRev.StatusCode)
	}
}

func TestLoginDeviceDeduplicationAndInactivityExpiry(t *testing.T) {
	store, err := storage.NewSQLiteStore(t.Context(), ":memory:")
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}
	defer store.Close()

	var hookEvents []string
	inactivityTTL := 720 * time.Hour // 30 days
	svc := auth.NewService(
		store,
		"test-secret-0123456789abcdef",
		inactivityTTL,
		inactivityTTL,
		func(userID, deviceID string) {
			hookEvents = append(hookEvents, userID+":"+deviceID)
		},
		auth.WithAllowPublicRegistration(false),
	)

	app := fiber.New()
	app.Post("/api/v1/auth/kdf-params", svc.GetKdfParams)
	app.Post("/api/v1/auth/login", svc.Login)
	app.Post("/api/v1/auth/refresh", svc.Refresh)
	app.Get("/api/v1/auth/me", svc.RequireAuth(false), svc.GetMe)
	app.Get("/api/v1/devices", svc.RequireAuth(false), svc.ListDevices)
	app.Delete("/api/v1/devices/:id", svc.RequireAuth(false), svc.RevokeDevice)

	if _, _, err := auth.EnsureAdminUser(t.Context(), store, "ops@portus.local", "OpsSecret123!"); err != nil {
		t.Fatalf("EnsureAdminUser: %v", err)
	}
	_, kdfRaw := doAuthJSON(t, app, http.MethodPost, "/api/v1/auth/kdf-params", models.KdfParamsRequest{Email: "ops@portus.local"}, "")
	var kdf models.KdfParamsResponse
	_ = json.Unmarshal(kdfRaw, &kdf)
	saltBytes, _ := base64.StdEncoding.DecodeString(kdf.KdfSalt)
	verifier, _ := auth.DeriveAuthVerifier("OpsSecret123!", saltBytes, kdf.KdfParams)

	// 1. First login for native device -> 30d ExpiresIn
	resp, raw := doAuthJSON(t, app, http.MethodPost, "/api/v1/auth/login", models.LoginRequest{
		Email:        "ops@portus.local",
		AuthVerifier: verifier,
		DeviceName:   " My-Phone ",
		Platform:     "android",
	}, "")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("first login failed: %d %s", resp.StatusCode, string(raw))
	}
	var login1 models.AuthResponse
	_ = json.Unmarshal(raw, &login1)
	if login1.ExpiresIn != int64(inactivityTTL.Seconds()) {
		t.Fatalf("expected 30d ExpiresIn (%d), got %d", int64(inactivityTTL.Seconds()), login1.ExpiresIn)
	}

	// 2. Re-login with same device name (different case/whitespace) -> reuses device_id, bumps token_version, invalidates old tokens
	resp, raw = doAuthJSON(t, app, http.MethodPost, "/api/v1/auth/login", models.LoginRequest{
		Email:        "ops@portus.local",
		AuthVerifier: verifier,
		DeviceName:   "my-phone",
		Platform:     "android",
	}, "")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("second login failed: %d %s", resp.StatusCode, string(raw))
	}
	var login2 models.AuthResponse
	_ = json.Unmarshal(raw, &login2)
	if login2.DeviceID != login1.DeviceID {
		t.Fatalf("expected reused DeviceID %q, got %q", login1.DeviceID, login2.DeviceID)
	}
	if len(hookEvents) != 1 || hookEvents[0] != login1.UserID+":"+login1.DeviceID {
		t.Fatalf("expected onDeviceRevoked hook on device takeover, got %+v", hookEvents)
	}

	// Old JWT & old refresh token must fail 401
	oldMeResp, oldMeRaw := doAuthJSON(t, app, http.MethodGet, "/api/v1/auth/me", nil, login1.AccessToken)
	if oldMeResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for superseded JWT, got %d: %s", oldMeResp.StatusCode, string(oldMeRaw))
	}
	oldRefResp, _ := doAuthJSON(t, app, http.MethodPost, "/api/v1/auth/refresh", models.RefreshRequest{
		RefreshToken: login1.RefreshToken,
	}, "")
	if oldRefResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for superseded refresh token, got %d", oldRefResp.StatusCode)
	}

	// New JWT works & device list still has 1 entry
	devsResp, devsRaw := doAuthJSON(t, app, http.MethodGet, "/api/v1/devices", nil, login2.AccessToken)
	if devsResp.StatusCode != http.StatusOK {
		t.Fatalf("list devices failed: %d %s", devsResp.StatusCode, string(devsRaw))
	}
	var devList models.DevicesResponse
	_ = json.Unmarshal(devsRaw, &devList)
	if len(devList.Devices) != 1 || devList.Devices[0].ID != login2.DeviceID || devList.Devices[0].Name != "my-phone" {
		t.Fatalf("expected single deduplicated device entry, got %+v", devList.Devices)
	}

	// Refresh rotation works and keeps valid token_version
	rotResp, rotRaw := doAuthJSON(t, app, http.MethodPost, "/api/v1/auth/refresh", models.RefreshRequest{
		RefreshToken: login2.RefreshToken,
	}, "")
	if rotResp.StatusCode != http.StatusOK {
		t.Fatalf("refresh after dedup failed: %d %s", rotResp.StatusCode, string(rotRaw))
	}
	var rotBody models.RefreshResponse
	_ = json.Unmarshal(rotRaw, &rotBody)
	meAfterRot, _ := doAuthJSON(t, app, http.MethodGet, "/api/v1/auth/me", nil, rotBody.AccessToken)
	if meAfterRot.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 /auth/me with rotated token, got %d", meAfterRot.StatusCode)
	}

	// 3. Revoke device, then re-login with same name -> reactivates single row
	revResp, _ := doAuthJSON(t, app, http.MethodDelete, "/api/v1/devices/"+login2.DeviceID, nil, rotBody.AccessToken)
	if revResp.StatusCode != http.StatusNoContent {
		t.Fatalf("revoke failed: %d", revResp.StatusCode)
	}
	resp, raw = doAuthJSON(t, app, http.MethodPost, "/api/v1/auth/login", models.LoginRequest{
		Email:        "ops@portus.local",
		AuthVerifier: verifier,
		DeviceName:   "My-Phone",
		Platform:     "android",
	}, "")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("re-login after revoke failed: %d %s", resp.StatusCode, string(raw))
	}
	var login3 models.AuthResponse
	_ = json.Unmarshal(raw, &login3)
	if login3.DeviceID != login1.DeviceID {
		t.Fatalf("expected reactivated DeviceID %q, got %q", login1.DeviceID, login3.DeviceID)
	}
	devsResp, devsRaw = doAuthJSON(t, app, http.MethodGet, "/api/v1/devices", nil, login3.AccessToken)
	if devsResp.StatusCode != http.StatusOK {
		t.Fatalf("list devices after reactivation failed: %d", devsResp.StatusCode)
	}
	_ = json.Unmarshal(devsRaw, &devList)
	if len(devList.Devices) != 1 || devList.Devices[0].Revoked {
		t.Fatalf("expected 1 unrevoked device after re-login, got %+v", devList.Devices)
	}

	// 4. Web login respects 7d hard cap even when server AccessTokenTTL=30d
	webResp, webRaw := doAuthJSON(t, app, http.MethodPost, "/api/v1/auth/login", models.LoginRequest{
		Email:        "ops@portus.local",
		AuthVerifier: verifier,
		DeviceName:   "Web Console",
		Platform:     "web",
	}, "")
	if webResp.StatusCode != http.StatusOK {
		t.Fatalf("web login failed: %d %s", webResp.StatusCode, string(webRaw))
	}
	var webAuth models.AuthResponse
	_ = json.Unmarshal(webRaw, &webAuth)
	if webAuth.ExpiresIn > int64(auth.WebSessionMaxTTL.Seconds()) {
		t.Fatalf("expected web ExpiresIn <= 7d (%d), got %d", int64(auth.WebSessionMaxTTL.Seconds()), webAuth.ExpiresIn)
	}

	// 5. Native device idle >30 days expires both RequireAuth (JWT) and Refresh
	staleAt := time.Now().UTC().Add(-(inactivityTTL + 2*time.Minute))
	if err := store.TouchDevice(t.Context(), login3.DeviceID, staleAt, 0); err != nil {
		t.Fatalf("TouchDevice stale: %v", err)
	}
	staleMeResp, staleMeRaw := doAuthJSON(t, app, http.MethodGet, "/api/v1/auth/me", nil, login3.AccessToken)
	if staleMeResp.StatusCode != http.StatusUnauthorized || !strings.Contains(string(staleMeRaw), "inactivity") {
		t.Fatalf("expected 401 inactivity expiry on /auth/me, got %d: %s", staleMeResp.StatusCode, string(staleMeRaw))
	}
	staleRefResp, _ := doAuthJSON(t, app, http.MethodPost, "/api/v1/auth/refresh", models.RefreshRequest{
		RefreshToken: login3.RefreshToken,
	}, "")
	if staleRefResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 inactivity expiry on /auth/refresh, got %d", staleRefResp.StatusCode)
	}
}
