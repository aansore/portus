package storage_test

import (
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aansore/portus/server/internal/models"
	"github.com/aansore/portus/server/internal/storage"
	_ "modernc.org/sqlite"
)

func TestSQLitePragmasAndConcurrentSyncPush(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "concurrent.db")
	store, err := storage.NewSQLiteStore(t.Context(), dbPath)
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}
	defer store.Close()

	now := time.Now().UTC()
	err = store.CreateUserWithDeviceAndToken(
		t.Context(),
		models.User{
			ID:           "user-race",
			Email:        "race@example.com",
			VerifierHash: "hash",
			KdfSalt:      "salt",
			KdfParams:    models.KdfParams{MemoryKiB: 19456, Iterations: 2, Parallelism: 1},
			CreatedAt:    now,
		},
		models.Device{
			ID:         "dev-race",
			UserID:     "user-race",
			Name:       "dev",
			Platform:   "linux",
			LastSeenAt: now,
			CreatedAt:  now,
		},
		models.RefreshToken{
			ID:        "rt-race",
			UserID:    "user-race",
			DeviceID:  "dev-race",
			TokenHash: "hash-race",
			ExpiresAt: now.Add(time.Hour),
			CreatedAt: now,
		},
	)
	if err != nil {
		t.Fatalf("CreateUserWithDeviceAndToken: %v", err)
	}

	const workers = 8
	const itemsPerWorker = 5

	var wg sync.WaitGroup
	errCh := make(chan error, workers)

	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func(workerID int) {
			defer wg.Done()
			batch := make([]models.SyncPushItem, 0, itemsPerWorker)
			for i := 0; i < itemsPerWorker; i++ {
				batch = append(batch, models.SyncPushItem{
					ID:         fmt.Sprintf("item-%d-%d", workerID, i),
					ItemType:   models.ItemTypeHost,
					Ciphertext: "cipher",
					Nonce:      "nonce",
					Version:    1,
					Deleted:    false,
					UpdatedAt:  now.Add(time.Duration(workerID*10+i) * time.Millisecond),
				})
			}
			if _, err := store.PushSyncItems(t.Context(), "user-race", batch); err != nil {
				errCh <- err
			}
		}(w)
	}

	wg.Wait()
	close(errCh)

	for err := range errCh {
		t.Fatalf("concurrent PushSyncItems failed: %v", err)
	}

	pullResp, err := store.PullSyncItems(t.Context(), "user-race", 0, 100)
	if err != nil {
		t.Fatalf("PullSyncItems: %v", err)
	}
	expectedTotal := workers * itemsPerWorker
	if len(pullResp.Items) != expectedTotal {
		t.Fatalf("expected %d items, got %d", expectedTotal, len(pullResp.Items))
	}
	if pullResp.ServerCursor != int64(expectedTotal) {
		t.Fatalf("expected final cursor %d, got %d", expectedTotal, pullResp.ServerCursor)
	}
	for idx, item := range pullResp.Items {
		if item.ServerCursor != int64(idx+1) {
			t.Fatalf("expected contiguous monotonic cursor %d at index %d, got %d", idx+1, idx, item.ServerCursor)
		}
	}
}

func TestSQLiteStoreUnwritableDirReturnsPermissionError(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("skipping permission test when running as root")
	}

	roDir := filepath.Join(t.TempDir(), "readonly")
	if err := os.MkdirAll(roDir, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.Chmod(roDir, 0o555); err != nil {
		t.Fatalf("chmod 555: %v", err)
	}
	t.Cleanup(func() {
		_ = os.Chmod(roDir, 0o755)
	})

	_, err := storage.NewSQLiteStore(t.Context(), filepath.Join(roDir, "portus.db"))
	if err == nil {
		t.Fatal("expected error for unwritable sqlite directory, got nil")
	}
	if !strings.Contains(err.Error(), "not writable") {
		t.Fatalf("expected 'not writable' error, got: %v", err)
	}
	if strings.Contains(err.Error(), "out of memory") {
		t.Fatalf("error should not report misleading 'out of memory': %v", err)
	}
}

func TestSQLiteMigrationV1ToV2UpgradeAndUserAdminCRUD(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "v1_upgrade.db")

	// Seed a pure v1 schema database before v2 columns existed.
	rawDB, err := sql.Open("sqlite", dbPath+"?_pragma=foreign_keys(1)")
	if err != nil {
		t.Fatalf("open raw v1 sqlite: %v", err)
	}
	v1Schema := `
		CREATE TABLE schema_migrations (
			version INTEGER PRIMARY KEY,
			applied_at TEXT NOT NULL
		);
		INSERT INTO schema_migrations (version, applied_at) VALUES (1, '2026-01-01T00:00:00.000000000Z');
		CREATE TABLE users (
			id TEXT PRIMARY KEY,
			email TEXT NOT NULL UNIQUE,
			verifier_hash TEXT NOT NULL,
			kdf_salt TEXT NOT NULL,
			kdf_memory_kib INTEGER NOT NULL,
			kdf_iterations INTEGER NOT NULL,
			kdf_parallelism INTEGER NOT NULL,
			sync_cursor INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL
		);
		CREATE TABLE devices (
			id TEXT PRIMARY KEY,
			user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			name TEXT NOT NULL,
			platform TEXT NOT NULL,
			os_version TEXT NOT NULL,
			app_version TEXT NOT NULL,
			last_seen_at TEXT NOT NULL,
			created_at TEXT NOT NULL,
			revoked INTEGER NOT NULL DEFAULT 0
		);
		CREATE TABLE refresh_tokens (
			id TEXT PRIMARY KEY,
			user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
			token_hash TEXT NOT NULL UNIQUE,
			expires_at TEXT NOT NULL,
			revoked INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL
		);
		CREATE TABLE sync_items (
			user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			id TEXT NOT NULL,
			item_type TEXT NOT NULL,
			ciphertext TEXT NOT NULL,
			nonce TEXT NOT NULL,
			version INTEGER NOT NULL,
			deleted INTEGER NOT NULL DEFAULT 0,
			updated_at TEXT NOT NULL,
			server_cursor INTEGER NOT NULL,
			PRIMARY KEY (user_id, id)
		);
		INSERT INTO users (id, email, verifier_hash, kdf_salt, kdf_memory_kib, kdf_iterations, kdf_parallelism, sync_cursor, created_at)
		VALUES ('v1-user', 'legacy@example.com', 'v1-hash', 'v1-salt', 65536, 3, 1, 1, '2026-01-01T00:00:00.000000000Z');
		INSERT INTO devices (id, user_id, name, platform, os_version, app_version, last_seen_at, created_at, revoked)
		VALUES ('v1-dev-1', 'v1-user', 'Laptop', 'linux', '24.04', '0.1.0', '2026-01-01T00:00:00.000000000Z', '2026-01-01T00:00:00.000000000Z', 0);
		INSERT INTO devices (id, user_id, name, platform, os_version, app_version, last_seen_at, created_at, revoked)
		VALUES ('v1-dev-revoked', 'v1-user', 'Old Phone', 'android', '14', '0.1.0', '2026-01-01T00:00:00.000000000Z', '2026-01-01T00:00:00.000000000Z', 1);
		INSERT INTO sync_items (user_id, id, item_type, ciphertext, nonce, version, deleted, updated_at, server_cursor)
		VALUES ('v1-user', 'host-1', 'host', 'old-cipher', 'old-nonce', 3, 0, '2026-06-01T00:00:00.000000000Z', 1);
	`
	if _, err := rawDB.Exec(v1Schema); err != nil {
		_ = rawDB.Close()
		t.Fatalf("seed v1 schema: %v", err)
	}
	if err := rawDB.Close(); err != nil {
		t.Fatalf("close raw v1 sqlite: %v", err)
	}

	// Open via NewSQLiteStore -> runs migration v2 automatically.
	store, err := storage.NewSQLiteStore(t.Context(), dbPath)
	if err != nil {
		t.Fatalf("NewSQLiteStore upgrade: %v", err)
	}
	defer store.Close()

	// Verify upgraded legacy user defaults.
	legacy, err := store.GetUserByEmail(t.Context(), "legacy@example.com")
	if err != nil {
		t.Fatalf("GetUserByEmail upgraded user: %v", err)
	}
	if legacy.Role != models.RoleUser || legacy.Disabled || legacy.DisplayName != "" || legacy.MustChangePassword {
		t.Fatalf("unexpected upgraded v1 user defaults: %+v", legacy)
	}

	admins, err := store.CountAdmins(t.Context())
	if err != nil || admins != 0 {
		t.Fatalf("expected 0 admins after v1 upgrade, got %d (err=%v)", admins, err)
	}

	// CreateUser + conflict check
	now := time.Now().UTC()
	adminUser := models.User{
		ID:                 "admin-1",
		Email:              "admin@example.com",
		DisplayName:        "Root Admin",
		Role:               models.RoleAdmin,
		Disabled:           false,
		MustChangePassword: true,
		VerifierHash:       "admin-hash",
		KdfSalt:            "admin-salt",
		KdfParams:          models.KdfParams{MemoryKiB: 65536, Iterations: 3, Parallelism: 1},
		CreatedAt:          now,
	}
	if err := store.CreateUser(t.Context(), adminUser); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	if err := store.CreateUser(t.Context(), adminUser); !errors.Is(err, storage.ErrConflict) {
		t.Fatalf("expected ErrConflict on duplicate CreateUser, got %v", err)
	}

	admins, err = store.CountAdmins(t.Context())
	if err != nil || admins != 1 {
		t.Fatalf("expected 1 admin, got %d (err=%v)", admins, err)
	}

	// ListUsers counts only non-revoked devices.
	users, err := store.ListUsers(t.Context())
	if err != nil {
		t.Fatalf("ListUsers: %v", err)
	}
	if len(users) != 2 {
		t.Fatalf("expected 2 users, got %d", len(users))
	}
	var foundLegacy, foundAdmin bool
	for _, u := range users {
		if u.ID == "v1-user" {
			foundLegacy = true
			if u.DeviceCount != 1 {
				t.Fatalf("expected legacy user device_count=1 (non-revoked only), got %d", u.DeviceCount)
			}
		}
		if u.ID == "admin-1" {
			foundAdmin = true
			if !u.MustChangePassword || u.Role != models.RoleAdmin || u.DeviceCount != 0 {
				t.Fatalf("unexpected admin summary: %+v", u)
			}
		}
	}
	if !foundLegacy || !foundAdmin {
		t.Fatalf("missing users in ListUsers: %+v", users)
	}

	// UpdateUser
	newName := "Legacy Upgraded"
	newRole := models.RoleAdmin
	disabledTrue := true
	updated, err := store.UpdateUser(t.Context(), "v1-user", &newName, &newRole, &disabledTrue)
	if err != nil {
		t.Fatalf("UpdateUser: %v", err)
	}
	if updated.DisplayName != newName || updated.Role != models.RoleAdmin || !updated.Disabled {
		t.Fatalf("unexpected UpdateUser result: %+v", updated)
	}
	// Disabled admin does not count toward active admins.
	admins, err = store.CountAdmins(t.Context())
	if err != nil || admins != 1 {
		t.Fatalf("expected 1 active admin, got %d (err=%v)", admins, err)
	}

	// UpdateUserPassword with reencryptedItems replaces items even with same version & earlier timestamp (no LWW rejection).
	earlier := time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC)
	err = store.UpdateUserPassword(
		t.Context(),
		"v1-user",
		"new-hash",
		"new-salt",
		models.KdfParams{MemoryKiB: 65536, Iterations: 3, Parallelism: 1},
		false,
		false,
		[]models.SyncPushItem{
			{
				ID:         "host-1",
				ItemType:   models.ItemTypeHost,
				Ciphertext: "reencrypted-cipher",
				Nonce:      "reencrypted-nonce",
				Version:    3,
				Deleted:    false,
				UpdatedAt:  earlier,
			},
		},
	)
	if err != nil {
		t.Fatalf("UpdateUserPassword reencryption: %v", err)
	}

	pullResp, err := store.PullSyncItems(t.Context(), "v1-user", 0, 50)
	if err != nil {
		t.Fatalf("PullSyncItems after key rotation: %v", err)
	}
	if len(pullResp.Items) != 1 || pullResp.Items[0].Ciphertext != "reencrypted-cipher" || pullResp.ServerCursor != 2 {
		t.Fatalf("expected reencrypted item with bumped cursor=2, got %+v", pullResp)
	}

	// UpdateUserPassword with clearSyncItems=true wipes sync_items and resets sync_cursor=0.
	err = store.UpdateUserPassword(
		t.Context(),
		"v1-user",
		"reset-hash",
		"reset-salt",
		models.KdfParams{MemoryKiB: 65536, Iterations: 3, Parallelism: 1},
		true,
		true,
		nil,
	)
	if err != nil {
		t.Fatalf("UpdateUserPassword clearSyncItems: %v", err)
	}
	pullCleared, err := store.PullSyncItems(t.Context(), "v1-user", 0, 50)
	if err != nil {
		t.Fatalf("PullSyncItems after clear: %v", err)
	}
	if len(pullCleared.Items) != 0 || pullCleared.ServerCursor != 0 {
		t.Fatalf("expected empty vault and cursor 0 after clearSyncItems, got %+v", pullCleared)
	}

	// RevokeAllUserDevices + DeleteUser
	if err := store.RevokeAllUserDevices(t.Context(), "v1-user"); err != nil {
		t.Fatalf("RevokeAllUserDevices: %v", err)
	}
	devs, err := store.ListDevicesByUser(t.Context(), "v1-user")
	if err != nil {
		t.Fatalf("ListDevicesByUser: %v", err)
	}
	for _, d := range devs {
		if !d.Revoked {
			t.Fatalf("expected all devices revoked, got %+v", d)
		}
	}

	if err := store.DeleteUser(t.Context(), "v1-user"); err != nil {
		t.Fatalf("DeleteUser: %v", err)
	}
	if err := store.DeleteUser(t.Context(), "v1-user"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("expected ErrNotFound on second DeleteUser, got %v", err)
	}
	if _, err := store.GetUserByID(t.Context(), "v1-user"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("expected ErrNotFound after DeleteUser, got %v", err)
	}
}

func TestSQLiteDeleteDeviceAndWebSevenDayCap(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "device_delete.db")
	store, err := storage.NewSQLiteStore(t.Context(), dbPath)
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}
	defer store.Close()

	now := time.Now().UTC()
	user := models.User{
		ID:           "u1",
		Email:        "webcap@example.com",
		Role:         models.RoleUser,
		VerifierHash: "hash",
		KdfSalt:      "salt",
		KdfParams:    models.KdfParams{MemoryKiB: 8192, Iterations: 1, Parallelism: 1},
		CreatedAt:    now,
	}
	activeWebDev := models.Device{
		ID:         "web-active",
		UserID:     "u1",
		Name:       "Chrome",
		Platform:   "web",
		LastSeenAt: now.Add(-1 * time.Hour),
		CreatedAt:  now.Add(-6 * 24 * time.Hour),
	}
	activeRT := models.RefreshToken{
		ID:        "rt-active",
		UserID:    "u1",
		DeviceID:  "web-active",
		TokenHash: "hash-active",
		ExpiresAt: now.Add(24 * time.Hour),
		CreatedAt: now,
	}
	if err := store.CreateUserWithDeviceAndToken(t.Context(), user, activeWebDev, activeRT); err != nil {
		t.Fatalf("CreateUserWithDeviceAndToken: %v", err)
	}

	// Active device cannot be permanently deleted before revoking.
	if err := store.DeleteDevice(t.Context(), "u1", "web-active"); !errors.Is(err, storage.ErrDeviceNotRevoked) {
		t.Fatalf("expected ErrDeviceNotRevoked for active device, got %v", err)
	}

	// Expired web device (>7 days old) cannot rotate refresh token even with valid token ExpiresAt.
	expiredWebDev := models.Device{
		ID:         "web-expired",
		UserID:     "u1",
		Name:       "Old Browser",
		Platform:   "web",
		LastSeenAt: now.Add(-1 * time.Hour),
		CreatedAt:  now.Add(-(7*24*time.Hour + time.Minute)),
	}
	expiredRT := models.RefreshToken{
		ID:        "rt-expired",
		UserID:    "u1",
		DeviceID:  "web-expired",
		TokenHash: "hash-expired",
		ExpiresAt: now.Add(24 * time.Hour),
		CreatedAt: now,
	}
	if _, _, err := store.UpsertDeviceAndToken(t.Context(), expiredWebDev, expiredRT); err != nil {
		t.Fatalf("UpsertDeviceAndToken expired web: %v", err)
	}
	if _, _, _, err := store.RotateRefreshToken(t.Context(), "hash-expired", models.RefreshToken{
		ID:        "rt-next",
		TokenHash: "hash-next",
		ExpiresAt: now.Add(30 * 24 * time.Hour),
		CreatedAt: now,
	}, 720*time.Hour); !errors.Is(err, storage.ErrTokenExpired) {
		t.Fatalf("expected ErrTokenExpired after 7d web hard cap, got %v", err)
	}

	// Valid 6-day-old web device can rotate.
	if _, _, _, err := store.RotateRefreshToken(t.Context(), "hash-active", models.RefreshToken{
		ID:        "rt-rotated",
		TokenHash: "hash-rotated",
		ExpiresAt: now.Add(30 * 24 * time.Hour),
		CreatedAt: now,
	}, 720*time.Hour); err != nil {
		t.Fatalf("expected valid 6d web device refresh to succeed, got %v", err)
	}

	// Revoke then permanently delete expiredWebDev.
	if err := store.RevokeDevice(t.Context(), "u1", "web-expired"); err != nil {
		t.Fatalf("RevokeDevice: %v", err)
	}
	if err := store.DeleteDevice(t.Context(), "u1", "web-expired"); err != nil {
		t.Fatalf("DeleteDevice after revoke: %v", err)
	}
	if err := store.DeleteDevice(t.Context(), "u1", "web-expired"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("expected ErrNotFound after device deletion, got %v", err)
	}

	devs, err := store.ListDevicesByUser(t.Context(), "u1")
	if err != nil {
		t.Fatalf("ListDevicesByUser: %v", err)
	}
	if len(devs) != 1 || devs[0].ID != "web-active" {
		t.Fatalf("expected only web-active remaining, got %+v", devs)
	}
}

func TestSQLiteMigrationV3DedupAndSlidingTouch(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "v2_seed.db")
	rawDB, err := sql.Open("sqlite", dbPath+"?_pragma=foreign_keys(1)")
	if err != nil {
		t.Fatalf("sql.Open raw v2 seed: %v", err)
	}

	seedStmts := []string{
		`CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);`,
		`INSERT INTO schema_migrations (version, applied_at) VALUES (1, '2026-01-01T00:00:00Z'), (2, '2026-01-01T00:00:00Z');`,
		`CREATE TABLE users (
			id TEXT PRIMARY KEY,
			email TEXT NOT NULL UNIQUE,
			verifier_hash TEXT NOT NULL,
			kdf_salt TEXT NOT NULL,
			kdf_memory_kib INTEGER NOT NULL,
			kdf_iterations INTEGER NOT NULL,
			kdf_parallelism INTEGER NOT NULL,
			sync_cursor INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL,
			role TEXT NOT NULL DEFAULT 'user',
			disabled INTEGER NOT NULL DEFAULT 0,
			display_name TEXT NOT NULL DEFAULT '',
			must_change_password INTEGER NOT NULL DEFAULT 0
		);`,
		`CREATE TABLE devices (
			id TEXT PRIMARY KEY,
			user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			name TEXT NOT NULL,
			platform TEXT NOT NULL,
			os_version TEXT NOT NULL,
			app_version TEXT NOT NULL,
			last_seen_at TEXT NOT NULL,
			created_at TEXT NOT NULL,
			revoked INTEGER NOT NULL DEFAULT 0
		);`,
		`CREATE TABLE refresh_tokens (
			id TEXT PRIMARY KEY,
			user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
			token_hash TEXT NOT NULL UNIQUE,
			expires_at TEXT NOT NULL,
			revoked INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL
		);`,
		`CREATE TABLE sync_items (
			user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			id TEXT NOT NULL,
			item_type TEXT NOT NULL,
			ciphertext TEXT NOT NULL,
			nonce TEXT NOT NULL,
			version INTEGER NOT NULL,
			deleted INTEGER NOT NULL DEFAULT 0,
			updated_at TEXT NOT NULL,
			server_cursor INTEGER NOT NULL,
			PRIMARY KEY (user_id, id)
		);`,
		`INSERT INTO users (id, email, verifier_hash, kdf_salt, kdf_memory_kib, kdf_iterations, kdf_parallelism, sync_cursor, created_at)
		 VALUES ('u1', 'dedup@example.com', 'h', 's', 8192, 1, 1, 0, '2026-01-01T00:00:00Z');`,
		// Revoked device with newest last_seen should lose to active device
		`INSERT INTO devices (id, user_id, name, platform, os_version, app_version, last_seen_at, created_at, revoked)
		 VALUES ('dev-revoked', 'u1', 'Workstation', 'linux', '', '', '2026-12-15T00:00:00Z', '2026-12-15T00:00:00Z', 1);`,
		// Older active duplicate
		`INSERT INTO devices (id, user_id, name, platform, os_version, app_version, last_seen_at, created_at, revoked)
		 VALUES ('dev-older', 'u1', 'Workstation', 'linux', '', '', '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z', 0);`,
		// Newest active duplicate (case + whitespace difference) -> should survive
		`INSERT INTO devices (id, user_id, name, platform, os_version, app_version, last_seen_at, created_at, revoked)
		 VALUES ('dev-newest', 'u1', ' workstation ', 'linux', '', '', '2026-12-12T00:00:00Z', '2026-12-12T00:00:00Z', 0);`,
		`INSERT INTO refresh_tokens (id, user_id, device_id, token_hash, expires_at, revoked, created_at)
		 VALUES ('rt-old', 'u1', 'dev-older', 'hash-old', '2026-12-20T00:00:00.000000000Z', 0, '2026-12-10T00:00:00Z'),
		        ('rt-new', 'u1', 'dev-newest', 'hash-new', '2026-12-20T00:00:00.000000000Z', 0, '2026-12-12T00:00:00Z');`,
	}
	for _, stmt := range seedStmts {
		if _, err := rawDB.Exec(stmt); err != nil {
			_ = rawDB.Close()
			t.Fatalf("seed v2 stmt failed: %v\nstmt: %s", err, stmt)
		}
	}
	_ = rawDB.Close()

	// Re-open via NewSQLiteStore to apply migration v3
	store, err := storage.NewSQLiteStore(t.Context(), dbPath)
	if err != nil {
		t.Fatalf("NewSQLiteStore migrate v3: %v", err)
	}
	defer store.Close()

	devs, err := store.ListDevicesByUser(t.Context(), "u1")
	if err != nil {
		t.Fatalf("ListDevicesByUser: %v", err)
	}
	if len(devs) != 1 || devs[0].ID != "dev-newest" || devs[0].TokenVersion != 1 {
		t.Fatalf("expected only dev-newest with token_version=1, got %+v", devs)
	}

	// Sliding TouchDevice extends non-web refresh token expiry forward
	futureSeen := time.Now().UTC().Add(10 * 24 * time.Hour)
	inactivityTTL := 30 * 24 * time.Hour
	if err := store.TouchDevice(t.Context(), "dev-newest", futureSeen, inactivityTTL); err != nil {
		t.Fatalf("TouchDevice sliding: %v", err)
	}

	checkDB, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatalf("sql.Open inspect: %v", err)
	}
	defer checkDB.Close()

	var expStr string
	if err := checkDB.QueryRow(`SELECT expires_at FROM refresh_tokens WHERE id = 'rt-new'`).Scan(&expStr); err != nil {
		t.Fatalf("query rt-new expires_at: %v", err)
	}
	gotExp, err := time.Parse(time.RFC3339Nano, expStr)
	if err != nil {
		t.Fatalf("parse expires_at %q: %v", expStr, err)
	}
	wantMinExp := futureSeen.Add(inactivityTTL).Add(-time.Second)
	if gotExp.Before(wantMinExp) {
		t.Fatalf("expected sliding TouchDevice to extend expires_at >= %v, got %v", wantMinExp, gotExp)
	}

	// Unique index must block duplicate normalized device name inserts for same user
	if _, err := checkDB.Exec(`
		INSERT INTO devices (id, user_id, name, platform, os_version, app_version, last_seen_at, created_at, revoked, token_version)
		VALUES ('dup', 'u1', 'WORKSTATION', 'linux', '', '', '2026-12-16T00:00:00Z', '2026-12-16T00:00:00Z', 0, 1)
	`); err == nil {
		t.Fatalf("expected unique index idx_devices_user_name_unique to reject duplicate insert")
	}
}
