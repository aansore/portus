package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/aansore/portus/server/internal/models"
	"modernc.org/sqlite"
)

const sqliteTimeLayout = "2006-01-02T15:04:05.000000000Z"

// SQLiteStore implements Store using pure-Go modernc.org/sqlite.
type SQLiteStore struct {
	db      *sql.DB
	writeMu sync.Mutex
}

// NewSQLiteStore opens/initializes SQLite with WAL, foreign keys, busy timeout, and runs migrations.
func NewSQLiteStore(ctx context.Context, sqlitePath string) (*SQLiteStore, error) {
	if sqlitePath == "" {
		return nil, fmt.Errorf("sqlite path must not be empty")
	}

	isMemory := sqlitePath == ":memory:" || strings.HasPrefix(sqlitePath, "file::memory:")
	if !isMemory && !strings.HasPrefix(sqlitePath, "file:") {
		dir := filepath.Dir(sqlitePath)
		if dir != "" && dir != "." {
			if err := os.MkdirAll(dir, 0o755); err != nil {
				return nil, fmt.Errorf("create sqlite directory %q: %w", dir, err)
			}
		}
		f, err := os.OpenFile(sqlitePath, os.O_RDWR|os.O_CREATE, 0o600)
		if err != nil {
			return nil, fmt.Errorf("sqlite path %q is not writable (uid=%d, gid=%d): %w", sqlitePath, os.Geteuid(), os.Getegid(), err)
		}
		_ = f.Close()
	}

	sep := "?"
	if strings.Contains(sqlitePath, "?") {
		sep = "&"
	}
	dsn := sqlitePath + sep + "_pragma=foreign_keys(1)&_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)"

	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}

	if isMemory {
		db.SetMaxOpenConns(1)
	} else {
		db.SetMaxOpenConns(4)
		db.SetMaxIdleConns(4)
	}

	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("ping sqlite: %w", err)
	}

	store := &SQLiteStore{db: db}
	if err := store.migrate(ctx); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("migrate sqlite: %w", err)
	}

	return store, nil
}

func (s *SQLiteStore) Driver() string {
	return "sqlite"
}

func (s *SQLiteStore) Ping(ctx context.Context) error {
	return s.db.PingContext(ctx)
}

func (s *SQLiteStore) Close() error {
	return s.db.Close()
}

func (s *SQLiteStore) migrate(ctx context.Context) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	if _, err := s.db.ExecContext(ctx, `
		CREATE TABLE IF NOT EXISTS schema_migrations (
			version INTEGER PRIMARY KEY,
			applied_at TEXT NOT NULL
		);
	`); err != nil {
		return err
	}

	type migration struct {
		version int
		stmts   []string
	}

	migrations := []migration{
		{
			version: 1,
			stmts: []string{
				`CREATE TABLE IF NOT EXISTS users (
					id TEXT PRIMARY KEY,
					email TEXT NOT NULL UNIQUE,
					verifier_hash TEXT NOT NULL,
					kdf_salt TEXT NOT NULL,
					kdf_memory_kib INTEGER NOT NULL,
					kdf_iterations INTEGER NOT NULL,
					kdf_parallelism INTEGER NOT NULL,
					sync_cursor INTEGER NOT NULL DEFAULT 0,
					created_at TEXT NOT NULL
				);`,
				`CREATE TABLE IF NOT EXISTS devices (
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
				`CREATE INDEX IF NOT EXISTS idx_devices_user_id ON devices(user_id, created_at);`,
				`CREATE TABLE IF NOT EXISTS refresh_tokens (
					id TEXT PRIMARY KEY,
					user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
					device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
					token_hash TEXT NOT NULL UNIQUE,
					expires_at TEXT NOT NULL,
					revoked INTEGER NOT NULL DEFAULT 0,
					created_at TEXT NOT NULL
				);`,
				`CREATE INDEX IF NOT EXISTS idx_refresh_tokens_device_id ON refresh_tokens(device_id);`,
				`CREATE TABLE IF NOT EXISTS sync_items (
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
				`CREATE INDEX IF NOT EXISTS idx_sync_items_user_cursor ON sync_items(user_id, server_cursor);`,
			},
		},
		{
			version: 2,
			stmts: []string{
				`ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user';`,
				`ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0;`,
				`ALTER TABLE users ADD COLUMN display_name TEXT NOT NULL DEFAULT '';`,
				`ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;`,
			},
		},
	}

	for _, m := range migrations {
		var exists int
		err := s.db.QueryRowContext(ctx, `SELECT COUNT(1) FROM schema_migrations WHERE version = ?`, m.version).Scan(&exists)
		if err != nil {
			return err
		}
		if exists > 0 {
			continue
		}

		tx, err := s.db.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		for _, stmt := range m.stmts {
			if _, err := tx.ExecContext(ctx, stmt); err != nil {
				_ = tx.Rollback()
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)`, m.version, formatTime(time.Now())); err != nil {
			_ = tx.Rollback()
			return err
		}
		if err := tx.Commit(); err != nil {
			return err
		}
	}

	return nil
}

func (s *SQLiteStore) CreateUser(ctx context.Context, user models.User) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	role := normalizeUserRole(user.Role)
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO users (id, email, display_name, role, disabled, must_change_password, verifier_hash, kdf_salt, kdf_memory_kib, kdf_iterations, kdf_parallelism, sync_cursor, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, user.ID, user.Email, user.DisplayName, role, boolToInt(user.Disabled), boolToInt(user.MustChangePassword), user.VerifierHash, user.KdfSalt, user.KdfParams.MemoryKiB, user.KdfParams.Iterations, user.KdfParams.Parallelism, user.SyncCursor, formatTime(user.CreatedAt))
	if err != nil {
		if isSQLiteUniqueErr(err) {
			return ErrConflict
		}
		return err
	}
	return nil
}

func (s *SQLiteStore) CreateUserWithDeviceAndToken(ctx context.Context, user models.User, device models.Device, token models.RefreshToken) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	role := normalizeUserRole(user.Role)
	_, err = tx.ExecContext(ctx, `
		INSERT INTO users (id, email, display_name, role, disabled, must_change_password, verifier_hash, kdf_salt, kdf_memory_kib, kdf_iterations, kdf_parallelism, sync_cursor, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, user.ID, user.Email, user.DisplayName, role, boolToInt(user.Disabled), boolToInt(user.MustChangePassword), user.VerifierHash, user.KdfSalt, user.KdfParams.MemoryKiB, user.KdfParams.Iterations, user.KdfParams.Parallelism, user.SyncCursor, formatTime(user.CreatedAt))
	if err != nil {
		if isSQLiteUniqueErr(err) {
			return ErrConflict
		}
		return err
	}

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO devices (id, user_id, name, platform, os_version, app_version, last_seen_at, created_at, revoked)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, device.ID, device.UserID, device.Name, device.Platform, device.OSVersion, device.AppVersion, formatTime(device.LastSeenAt), formatTime(device.CreatedAt), boolToInt(device.Revoked)); err != nil {
		return err
	}

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO refresh_tokens (id, user_id, device_id, token_hash, expires_at, revoked, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
	`, token.ID, token.UserID, token.DeviceID, token.TokenHash, formatTime(token.ExpiresAt), boolToInt(token.Revoked), formatTime(token.CreatedAt)); err != nil {
		return err
	}

	return tx.Commit()
}

func (s *SQLiteStore) GetUserByEmail(ctx context.Context, email string) (*models.User, error) {
	var u models.User
	var createdAt string
	var disabledInt, mustChangeInt int
	err := s.db.QueryRowContext(ctx, `
		SELECT id, email, display_name, role, disabled, must_change_password, verifier_hash, kdf_salt, kdf_memory_kib, kdf_iterations, kdf_parallelism, sync_cursor, created_at
		FROM users WHERE email = ?
	`, email).Scan(&u.ID, &u.Email, &u.DisplayName, &u.Role, &disabledInt, &mustChangeInt, &u.VerifierHash, &u.KdfSalt, &u.KdfParams.MemoryKiB, &u.KdfParams.Iterations, &u.KdfParams.Parallelism, &u.SyncCursor, &createdAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	t, err := parseTime(createdAt)
	if err != nil {
		return nil, err
	}
	u.CreatedAt = t
	u.Disabled = disabledInt != 0
	u.MustChangePassword = mustChangeInt != 0
	return &u, nil
}

func (s *SQLiteStore) GetUserByID(ctx context.Context, userID string) (*models.User, error) {
	var u models.User
	var createdAt string
	var disabledInt, mustChangeInt int
	err := s.db.QueryRowContext(ctx, `
		SELECT id, email, display_name, role, disabled, must_change_password, verifier_hash, kdf_salt, kdf_memory_kib, kdf_iterations, kdf_parallelism, sync_cursor, created_at
		FROM users WHERE id = ?
	`, userID).Scan(&u.ID, &u.Email, &u.DisplayName, &u.Role, &disabledInt, &mustChangeInt, &u.VerifierHash, &u.KdfSalt, &u.KdfParams.MemoryKiB, &u.KdfParams.Iterations, &u.KdfParams.Parallelism, &u.SyncCursor, &createdAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	t, err := parseTime(createdAt)
	if err != nil {
		return nil, err
	}
	u.CreatedAt = t
	u.Disabled = disabledInt != 0
	u.MustChangePassword = mustChangeInt != 0
	return &u, nil
}

func (s *SQLiteStore) CountAdmins(ctx context.Context) (int, error) {
	var count int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(1) FROM users WHERE role = 'admin' AND disabled = 0`).Scan(&count); err != nil {
		return 0, err
	}
	return count, nil
}

func (s *SQLiteStore) ListUsers(ctx context.Context) ([]models.AdminUserSummary, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT u.id, u.email, u.display_name, u.role, u.disabled, u.must_change_password,
		       COUNT(d.id) AS device_count,
		       u.sync_cursor, u.created_at
		FROM users u
		LEFT JOIN devices d ON d.user_id = u.id AND d.revoked = 0
		GROUP BY u.id, u.email, u.display_name, u.role, u.disabled, u.must_change_password, u.sync_cursor, u.created_at
		ORDER BY u.created_at ASC, u.id ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	users := make([]models.AdminUserSummary, 0)
	for rows.Next() {
		var u models.AdminUserSummary
		var disabledInt, mustChangeInt int
		var createdAt string
		if err := rows.Scan(&u.ID, &u.Email, &u.DisplayName, &u.Role, &disabledInt, &mustChangeInt, &u.DeviceCount, &u.SyncCursor, &createdAt); err != nil {
			return nil, err
		}
		t, err := parseTime(createdAt)
		if err != nil {
			return nil, err
		}
		u.Disabled = disabledInt != 0
		u.MustChangePassword = mustChangeInt != 0
		u.CreatedAt = t
		users = append(users, u)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return users, nil
}

func (s *SQLiteStore) UpdateUser(ctx context.Context, userID string, displayName *string, role *string, disabled *bool) (*models.User, error) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	var u models.User
	var createdAt string
	var disabledInt, mustChangeInt int
	err = tx.QueryRowContext(ctx, `
		SELECT id, email, display_name, role, disabled, must_change_password, verifier_hash, kdf_salt, kdf_memory_kib, kdf_iterations, kdf_parallelism, sync_cursor, created_at
		FROM users WHERE id = ?
	`, userID).Scan(&u.ID, &u.Email, &u.DisplayName, &u.Role, &disabledInt, &mustChangeInt, &u.VerifierHash, &u.KdfSalt, &u.KdfParams.MemoryKiB, &u.KdfParams.Iterations, &u.KdfParams.Parallelism, &u.SyncCursor, &createdAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	t, err := parseTime(createdAt)
	if err != nil {
		return nil, err
	}
	u.CreatedAt = t
	u.Disabled = disabledInt != 0
	u.MustChangePassword = mustChangeInt != 0

	if displayName != nil {
		u.DisplayName = *displayName
	}
	if role != nil {
		u.Role = normalizeUserRole(*role)
	}
	if disabled != nil {
		u.Disabled = *disabled
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE users SET display_name = ?, role = ?, disabled = ? WHERE id = ?
	`, u.DisplayName, u.Role, boolToInt(u.Disabled), userID); err != nil {
		return nil, err
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return &u, nil
}

func (s *SQLiteStore) UpdateUserPassword(ctx context.Context, userID, verifierHash, kdfSalt string, kdfParams models.KdfParams, mustChangePassword bool, clearSyncItems bool, reencryptedItems []models.SyncPushItem) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	var cursor int64
	if err := tx.QueryRowContext(ctx, `SELECT sync_cursor FROM users WHERE id = ?`, userID).Scan(&cursor); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE users
		SET verifier_hash = ?, kdf_salt = ?, kdf_memory_kib = ?, kdf_iterations = ?, kdf_parallelism = ?, must_change_password = ?
		WHERE id = ?
	`, verifierHash, kdfSalt, kdfParams.MemoryKiB, kdfParams.Iterations, kdfParams.Parallelism, boolToInt(mustChangePassword), userID); err != nil {
		return err
	}

	if clearSyncItems {
		if _, err := tx.ExecContext(ctx, `DELETE FROM sync_items WHERE user_id = ?`, userID); err != nil {
			return err
		}
		cursor = 0
		if _, err := tx.ExecContext(ctx, `UPDATE users SET sync_cursor = 0 WHERE id = ?`, userID); err != nil {
			return err
		}
	}

	if len(reencryptedItems) > 0 {
		for _, item := range reencryptedItems {
			cursor++
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO sync_items (user_id, id, item_type, ciphertext, nonce, version, deleted, updated_at, server_cursor)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(user_id, id) DO UPDATE SET
					item_type = excluded.item_type,
					ciphertext = excluded.ciphertext,
					nonce = excluded.nonce,
					version = excluded.version,
					deleted = excluded.deleted,
					updated_at = excluded.updated_at,
					server_cursor = excluded.server_cursor
			`, userID, item.ID, string(item.ItemType), item.Ciphertext, item.Nonce, item.Version, boolToInt(item.Deleted), formatTime(item.UpdatedAt), cursor); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, `UPDATE users SET sync_cursor = ? WHERE id = ?`, cursor, userID); err != nil {
			return err
		}
	}

	return tx.Commit()
}

func (s *SQLiteStore) DeleteUser(ctx context.Context, userID string) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	res, err := s.db.ExecContext(ctx, `DELETE FROM users WHERE id = ?`, userID)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *SQLiteStore) CreateDeviceAndToken(ctx context.Context, device models.Device, token models.RefreshToken) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO devices (id, user_id, name, platform, os_version, app_version, last_seen_at, created_at, revoked)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, device.ID, device.UserID, device.Name, device.Platform, device.OSVersion, device.AppVersion, formatTime(device.LastSeenAt), formatTime(device.CreatedAt), boolToInt(device.Revoked)); err != nil {
		return err
	}

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO refresh_tokens (id, user_id, device_id, token_hash, expires_at, revoked, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
	`, token.ID, token.UserID, token.DeviceID, token.TokenHash, formatTime(token.ExpiresAt), boolToInt(token.Revoked), formatTime(token.CreatedAt)); err != nil {
		return err
	}

	return tx.Commit()
}

func (s *SQLiteStore) GetDevice(ctx context.Context, deviceID string) (*models.Device, error) {
	var d models.Device
	var lastSeen, createdAt string
	var revokedInt int
	err := s.db.QueryRowContext(ctx, `
		SELECT id, user_id, name, platform, os_version, app_version, last_seen_at, created_at, revoked
		FROM devices WHERE id = ?
	`, deviceID).Scan(&d.ID, &d.UserID, &d.Name, &d.Platform, &d.OSVersion, &d.AppVersion, &lastSeen, &createdAt, &revokedInt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	ls, err := parseTime(lastSeen)
	if err != nil {
		return nil, err
	}
	ca, err := parseTime(createdAt)
	if err != nil {
		return nil, err
	}
	d.LastSeenAt = ls
	d.CreatedAt = ca
	d.Revoked = revokedInt != 0
	return &d, nil
}

func (s *SQLiteStore) ListDevicesByUser(ctx context.Context, userID string) ([]models.Device, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, user_id, name, platform, os_version, app_version, last_seen_at, created_at, revoked
		FROM devices WHERE user_id = ?
		ORDER BY created_at DESC, id ASC
	`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	devices := make([]models.Device, 0)
	for rows.Next() {
		var d models.Device
		var lastSeen, createdAt string
		var revokedInt int
		if err := rows.Scan(&d.ID, &d.UserID, &d.Name, &d.Platform, &d.OSVersion, &d.AppVersion, &lastSeen, &createdAt, &revokedInt); err != nil {
			return nil, err
		}
		ls, err := parseTime(lastSeen)
		if err != nil {
			return nil, err
		}
		ca, err := parseTime(createdAt)
		if err != nil {
			return nil, err
		}
		d.LastSeenAt = ls
		d.CreatedAt = ca
		d.Revoked = revokedInt != 0
		devices = append(devices, d)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return devices, nil
}

func (s *SQLiteStore) TouchDevice(ctx context.Context, deviceID string, seenAt time.Time) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	_, err := s.db.ExecContext(ctx, `UPDATE devices SET last_seen_at = ? WHERE id = ? AND revoked = 0`, formatTime(seenAt), deviceID)
	return err
}

func (s *SQLiteStore) RevokeDevice(ctx context.Context, userID, deviceID string) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	res, err := tx.ExecContext(ctx, `UPDATE devices SET revoked = 1 WHERE id = ? AND user_id = ?`, deviceID, userID)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrNotFound
	}

	if _, err := tx.ExecContext(ctx, `UPDATE refresh_tokens SET revoked = 1 WHERE device_id = ? AND user_id = ?`, deviceID, userID); err != nil {
		return err
	}

	return tx.Commit()
}

func (s *SQLiteStore) DeleteDevice(ctx context.Context, userID, deviceID string) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	var revokedInt int
	err = tx.QueryRowContext(ctx, `SELECT revoked FROM devices WHERE id = ? AND user_id = ?`, deviceID, userID).Scan(&revokedInt)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if revokedInt == 0 {
		return ErrDeviceNotRevoked
	}

	if _, err := tx.ExecContext(ctx, `DELETE FROM refresh_tokens WHERE device_id = ? AND user_id = ?`, deviceID, userID); err != nil {
		return err
	}

	res, err := tx.ExecContext(ctx, `DELETE FROM devices WHERE id = ? AND user_id = ? AND revoked = 1`, deviceID, userID)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrDeviceNotRevoked
	}

	return tx.Commit()
}

func (s *SQLiteStore) RevokeAllUserDevices(ctx context.Context, userID string) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `UPDATE devices SET revoked = 1 WHERE user_id = ?`, userID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE refresh_tokens SET revoked = 1 WHERE user_id = ?`, userID); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *SQLiteStore) LogoutDevice(ctx context.Context, userID, deviceID string) error {
	return s.RevokeDevice(ctx, userID, deviceID)
}

func (s *SQLiteStore) RotateRefreshToken(ctx context.Context, oldTokenHash string, newToken models.RefreshToken) (string, string, error) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", "", err
	}
	defer func() { _ = tx.Rollback() }()

	var tokenID, userID, deviceID, expiresAtStr, devicePlatform, deviceCreatedAtStr string
	var tokenRevokedInt, deviceRevokedInt, userDisabledInt int

	err = tx.QueryRowContext(ctx, `
		SELECT rt.id, rt.user_id, rt.device_id, rt.expires_at, rt.revoked, d.revoked, u.disabled, d.platform, d.created_at
		FROM refresh_tokens rt
		JOIN devices d ON d.id = rt.device_id
		JOIN users u ON u.id = rt.user_id
		WHERE rt.token_hash = ?
	`, oldTokenHash).Scan(&tokenID, &userID, &deviceID, &expiresAtStr, &tokenRevokedInt, &deviceRevokedInt, &userDisabledInt, &devicePlatform, &deviceCreatedAtStr)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", ErrNotFound
	}
	if err != nil {
		return "", "", err
	}

	if userDisabledInt != 0 {
		return "", "", ErrUserDisabled
	}
	if deviceRevokedInt != 0 {
		return "", "", ErrDeviceRevoked
	}
	if tokenRevokedInt != 0 {
		return "", "", ErrTokenRevoked
	}

	expiresAt, err := parseTime(expiresAtStr)
	if err != nil {
		return "", "", err
	}
	now := time.Now().UTC()
	if now.After(expiresAt) {
		return "", "", ErrTokenExpired
	}

	if strings.EqualFold(devicePlatform, "web") {
		deviceCreatedAt, err := parseTime(deviceCreatedAtStr)
		if err != nil {
			return "", "", err
		}
		hardCap := deviceCreatedAt.UTC().Add(7 * 24 * time.Hour)
		if !now.Before(hardCap) {
			return "", "", ErrTokenExpired
		}
		if newToken.ExpiresAt.UTC().After(hardCap) {
			newToken.ExpiresAt = hardCap
		}
	}

	res, err := tx.ExecContext(ctx, `UPDATE refresh_tokens SET revoked = 1 WHERE id = ? AND revoked = 0`, tokenID)
	if err != nil {
		return "", "", err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return "", "", err
	}
	if n == 0 {
		return "", "", ErrTokenRevoked
	}

	newToken.UserID = userID
	newToken.DeviceID = deviceID

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO refresh_tokens (id, user_id, device_id, token_hash, expires_at, revoked, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
	`, newToken.ID, newToken.UserID, newToken.DeviceID, newToken.TokenHash, formatTime(newToken.ExpiresAt), boolToInt(newToken.Revoked), formatTime(newToken.CreatedAt)); err != nil {
		return "", "", err
	}

	if _, err := tx.ExecContext(ctx, `UPDATE devices SET last_seen_at = ? WHERE id = ?`, formatTime(now), deviceID); err != nil {
		return "", "", err
	}

	if err := tx.Commit(); err != nil {
		return "", "", err
	}

	return userID, deviceID, nil
}

func (s *SQLiteStore) PushSyncItems(ctx context.Context, userID string, items []models.SyncPushItem) (*models.SyncPushResponse, error) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	var initialCursor int64
	if err := tx.QueryRowContext(ctx, `SELECT sync_cursor FROM users WHERE id = ?`, userID).Scan(&initialCursor); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}

	cursor := initialCursor
	accepted := make([]string, 0, len(items))
	conflicts := make([]models.SyncItemWithCursor, 0)

	for _, item := range items {
		var stored models.SyncItemWithCursor
		var storedType string
		var deletedInt int
		var updatedAtStr string

		err := tx.QueryRowContext(ctx, `
			SELECT id, item_type, ciphertext, nonce, version, deleted, updated_at, server_cursor
			FROM sync_items
			WHERE user_id = ? AND id = ?
		`, userID, item.ID).Scan(
			&stored.ID, &storedType, &stored.Ciphertext, &stored.Nonce,
			&stored.Version, &deletedInt, &updatedAtStr, &stored.ServerCursor,
		)

		if errors.Is(err, sql.ErrNoRows) {
			cursor++
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO sync_items (user_id, id, item_type, ciphertext, nonce, version, deleted, updated_at, server_cursor)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
			`, userID, item.ID, string(item.ItemType), item.Ciphertext, item.Nonce, item.Version, boolToInt(item.Deleted), formatTime(item.UpdatedAt), cursor); err != nil {
				return nil, err
			}
			accepted = append(accepted, item.ID)
			continue
		}
		if err != nil {
			return nil, err
		}

		stored.ItemType = models.SyncItemType(storedType)
		stored.Deleted = deletedInt != 0
		storedUpdatedAt, err := parseTime(updatedAtStr)
		if err != nil {
			return nil, err
		}
		stored.UpdatedAt = storedUpdatedAt

		incomingWins := item.Version > stored.Version ||
			(item.Version == stored.Version && item.UpdatedAt.After(stored.UpdatedAt))

		if incomingWins {
			cursor++
			if _, err := tx.ExecContext(ctx, `
				UPDATE sync_items
				SET item_type = ?, ciphertext = ?, nonce = ?, version = ?, deleted = ?, updated_at = ?, server_cursor = ?
				WHERE user_id = ? AND id = ?
			`, string(item.ItemType), item.Ciphertext, item.Nonce, item.Version, boolToInt(item.Deleted), formatTime(item.UpdatedAt), cursor, userID, item.ID); err != nil {
				return nil, err
			}
			accepted = append(accepted, item.ID)
		} else {
			conflicts = append(conflicts, stored)
		}
	}

	if cursor > initialCursor {
		if _, err := tx.ExecContext(ctx, `UPDATE users SET sync_cursor = ? WHERE id = ?`, cursor, userID); err != nil {
			return nil, err
		}
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}

	return &models.SyncPushResponse{
		Accepted:     accepted,
		Conflicts:    conflicts,
		ServerCursor: cursor,
	}, nil
}

func (s *SQLiteStore) PullSyncItems(ctx context.Context, userID string, since int64, limit int) (*models.SyncPullResponse, error) {
	if limit <= 0 {
		limit = 100
	}
	if limit > 500 {
		limit = 500
	}

	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	var userCursor int64
	if err := tx.QueryRowContext(ctx, `SELECT sync_cursor FROM users WHERE id = ?`, userID).Scan(&userCursor); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}

	rows, err := tx.QueryContext(ctx, `
		SELECT id, item_type, ciphertext, nonce, version, deleted, updated_at, server_cursor
		FROM sync_items
		WHERE user_id = ? AND server_cursor > ?
		ORDER BY server_cursor ASC
		LIMIT ?
	`, userID, since, limit+1)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	items := make([]models.SyncItemWithCursor, 0)
	for rows.Next() {
		var item models.SyncItemWithCursor
		var itemType string
		var deletedInt int
		var updatedAtStr string

		if err := rows.Scan(
			&item.ID, &itemType, &item.Ciphertext, &item.Nonce,
			&item.Version, &deletedInt, &updatedAtStr, &item.ServerCursor,
		); err != nil {
			return nil, err
		}
		item.ItemType = models.SyncItemType(itemType)
		item.Deleted = deletedInt != 0
		t, err := parseTime(updatedAtStr)
		if err != nil {
			return nil, err
		}
		item.UpdatedAt = t
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	hasMore := false
	if len(items) > limit {
		hasMore = true
		items = items[:limit]
	}

	respCursor := userCursor
	if hasMore {
		respCursor = items[len(items)-1].ServerCursor
	} else if len(items) > 0 && items[len(items)-1].ServerCursor > respCursor {
		respCursor = items[len(items)-1].ServerCursor
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}

	return &models.SyncPullResponse{
		Items:        items,
		ServerCursor: respCursor,
		HasMore:      hasMore,
	}, nil
}

func formatTime(t time.Time) string {
	return t.UTC().Format(sqliteTimeLayout)
}

func parseTime(s string) (time.Time, error) {
	return time.Parse(time.RFC3339Nano, s)
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func isSQLiteUniqueErr(err error) bool {
	var se *sqlite.Error
	if errors.As(err, &se) {
		code := se.Code()
		// SQLITE_CONSTRAINT (19), SQLITE_CONSTRAINT_UNIQUE (2067), SQLITE_CONSTRAINT_PRIMARYKEY (1555)
		return code == 2067 || code == 1555 || code == 19
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "unique constraint failed")
}

func normalizeUserRole(role string) string {
	switch strings.ToLower(strings.TrimSpace(role)) {
	case models.RoleAdmin:
		return models.RoleAdmin
	default:
		return models.RoleUser
	}
}
