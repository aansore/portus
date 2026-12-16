package storage

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/aansore/portus/server/internal/models"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// PostgresStore implements Store using jackc/pgx/v5 connection pool.
type PostgresStore struct {
	pool *pgxpool.Pool
}

// NewPostgresStore connects to PostgreSQL, verifies health, and executes schema migrations.
func NewPostgresStore(ctx context.Context, databaseURL string) (*PostgresStore, error) {
	if databaseURL == "" {
		return nil, fmt.Errorf("database URL must not be empty")
	}

	pool, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		return nil, fmt.Errorf("create pgx pool: %w", err)
	}

	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("ping postgres: %w", err)
	}

	store := &PostgresStore{pool: pool}
	if err := store.migrate(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("migrate postgres: %w", err)
	}

	return store, nil
}

func (s *PostgresStore) Driver() string {
	return "postgres"
}

func (s *PostgresStore) Ping(ctx context.Context) error {
	return s.pool.Ping(ctx)
}

func (s *PostgresStore) Close() error {
	s.pool.Close()
	return nil
}

func (s *PostgresStore) migrate(ctx context.Context) error {
	if _, err := s.pool.Exec(ctx, `
		CREATE TABLE IF NOT EXISTS schema_migrations (
			version INTEGER PRIMARY KEY,
			applied_at TIMESTAMPTZ NOT NULL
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
					kdf_memory_kib BIGINT NOT NULL,
					kdf_iterations BIGINT NOT NULL,
					kdf_parallelism INTEGER NOT NULL,
					sync_cursor BIGINT NOT NULL DEFAULT 0,
					created_at TIMESTAMPTZ NOT NULL
				);`,
				`CREATE TABLE IF NOT EXISTS devices (
					id TEXT PRIMARY KEY,
					user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
					name TEXT NOT NULL,
					platform TEXT NOT NULL,
					os_version TEXT NOT NULL,
					app_version TEXT NOT NULL,
					last_seen_at TIMESTAMPTZ NOT NULL,
					created_at TIMESTAMPTZ NOT NULL,
					revoked BOOLEAN NOT NULL DEFAULT FALSE
				);`,
				`CREATE INDEX IF NOT EXISTS idx_devices_user_id ON devices(user_id, created_at);`,
				`CREATE TABLE IF NOT EXISTS refresh_tokens (
					id TEXT PRIMARY KEY,
					user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
					device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
					token_hash TEXT NOT NULL UNIQUE,
					expires_at TIMESTAMPTZ NOT NULL,
					revoked BOOLEAN NOT NULL DEFAULT FALSE,
					created_at TIMESTAMPTZ NOT NULL
				);`,
				`CREATE INDEX IF NOT EXISTS idx_refresh_tokens_device_id ON refresh_tokens(device_id);`,
				`CREATE TABLE IF NOT EXISTS sync_items (
					user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
					id TEXT NOT NULL,
					item_type TEXT NOT NULL,
					ciphertext TEXT NOT NULL,
					nonce TEXT NOT NULL,
					version BIGINT NOT NULL,
					deleted BOOLEAN NOT NULL DEFAULT FALSE,
					updated_at TIMESTAMPTZ NOT NULL,
					server_cursor BIGINT NOT NULL,
					PRIMARY KEY (user_id, id)
				);`,
				`CREATE INDEX IF NOT EXISTS idx_sync_items_user_cursor ON sync_items(user_id, server_cursor);`,
			},
		},
		{
			version: 2,
			stmts: []string{
				`ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user';`,
				`ALTER TABLE users ADD COLUMN IF NOT EXISTS disabled BOOLEAN NOT NULL DEFAULT FALSE;`,
				`ALTER TABLE users ADD COLUMN IF NOT EXISTS display_name TEXT NOT NULL DEFAULT '';`,
				`ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;`,
			},
		},
		{
			version: 3,
			stmts: []string{
				`ALTER TABLE devices ADD COLUMN IF NOT EXISTS token_version BIGINT NOT NULL DEFAULT 1;`,
				`DELETE FROM devices
				WHERE id IN (
					SELECT id FROM (
						SELECT id,
						       ROW_NUMBER() OVER (
						           PARTITION BY user_id, LOWER(TRIM(name))
						           ORDER BY revoked ASC, last_seen_at DESC, created_at DESC, id ASC
						       ) AS rn
						FROM devices
					) dup
					WHERE dup.rn > 1
				);`,
				`CREATE UNIQUE INDEX IF NOT EXISTS idx_devices_user_name_unique ON devices(user_id, LOWER(TRIM(name)));`,
			},
		},
	}

	for _, m := range migrations {
		var exists int
		if err := s.pool.QueryRow(ctx, `SELECT COUNT(1) FROM schema_migrations WHERE version = $1`, m.version).Scan(&exists); err != nil {
			return err
		}
		if exists > 0 {
			continue
		}

		tx, err := s.pool.Begin(ctx)
		if err != nil {
			return err
		}
		for _, stmt := range m.stmts {
			if _, err := tx.Exec(ctx, stmt); err != nil {
				_ = tx.Rollback(ctx)
				return err
			}
		}
		if _, err := tx.Exec(ctx, `INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)`, m.version, time.Now().UTC()); err != nil {
			_ = tx.Rollback(ctx)
			return err
		}
		if err := tx.Commit(ctx); err != nil {
			return err
		}
	}

	return nil
}

func (s *PostgresStore) CreateUser(ctx context.Context, user models.User) error {
	role := normalizeUserRole(user.Role)
	_, err := s.pool.Exec(ctx, `
		INSERT INTO users (id, email, display_name, role, disabled, must_change_password, verifier_hash, kdf_salt, kdf_memory_kib, kdf_iterations, kdf_parallelism, sync_cursor, created_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
	`, user.ID, user.Email, user.DisplayName, role, user.Disabled, user.MustChangePassword, user.VerifierHash, user.KdfSalt, user.KdfParams.MemoryKiB, user.KdfParams.Iterations, user.KdfParams.Parallelism, user.SyncCursor, user.CreatedAt.UTC())
	if err != nil {
		if isPgUniqueViolation(err) {
			return ErrConflict
		}
		return err
	}
	return nil
}

func (s *PostgresStore) CreateUserWithDeviceAndToken(ctx context.Context, user models.User, device models.Device, token models.RefreshToken) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	role := normalizeUserRole(user.Role)
	_, err = tx.Exec(ctx, `
		INSERT INTO users (id, email, display_name, role, disabled, must_change_password, verifier_hash, kdf_salt, kdf_memory_kib, kdf_iterations, kdf_parallelism, sync_cursor, created_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
	`, user.ID, user.Email, user.DisplayName, role, user.Disabled, user.MustChangePassword, user.VerifierHash, user.KdfSalt, user.KdfParams.MemoryKiB, user.KdfParams.Iterations, user.KdfParams.Parallelism, user.SyncCursor, user.CreatedAt.UTC())
	if err != nil {
		if isPgUniqueViolation(err) {
			return ErrConflict
		}
		return err
	}

	device.Name = normalizeDeviceName(device.Name)
	tokenVersion := device.TokenVersion
	if tokenVersion <= 0 {
		tokenVersion = 1
	}

	if _, err := tx.Exec(ctx, `
		INSERT INTO devices (id, user_id, name, platform, os_version, app_version, last_seen_at, created_at, revoked, token_version)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
	`, device.ID, device.UserID, device.Name, device.Platform, device.OSVersion, device.AppVersion, device.LastSeenAt.UTC(), device.CreatedAt.UTC(), device.Revoked, tokenVersion); err != nil {
		return err
	}

	if _, err := tx.Exec(ctx, `
		INSERT INTO refresh_tokens (id, user_id, device_id, token_hash, expires_at, revoked, created_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7)
	`, token.ID, token.UserID, token.DeviceID, token.TokenHash, token.ExpiresAt.UTC(), token.Revoked, token.CreatedAt.UTC()); err != nil {
		return err
	}

	return tx.Commit(ctx)
}

func (s *PostgresStore) GetUserByEmail(ctx context.Context, email string) (*models.User, error) {
	var u models.User
	err := s.pool.QueryRow(ctx, `
		SELECT id, email, display_name, role, disabled, must_change_password, verifier_hash, kdf_salt, kdf_memory_kib, kdf_iterations, kdf_parallelism, sync_cursor, created_at
		FROM users WHERE email = $1
	`, email).Scan(&u.ID, &u.Email, &u.DisplayName, &u.Role, &u.Disabled, &u.MustChangePassword, &u.VerifierHash, &u.KdfSalt, &u.KdfParams.MemoryKiB, &u.KdfParams.Iterations, &u.KdfParams.Parallelism, &u.SyncCursor, &u.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	u.CreatedAt = u.CreatedAt.UTC()
	return &u, nil
}

func (s *PostgresStore) GetUserByID(ctx context.Context, userID string) (*models.User, error) {
	var u models.User
	err := s.pool.QueryRow(ctx, `
		SELECT id, email, display_name, role, disabled, must_change_password, verifier_hash, kdf_salt, kdf_memory_kib, kdf_iterations, kdf_parallelism, sync_cursor, created_at
		FROM users WHERE id = $1
	`, userID).Scan(&u.ID, &u.Email, &u.DisplayName, &u.Role, &u.Disabled, &u.MustChangePassword, &u.VerifierHash, &u.KdfSalt, &u.KdfParams.MemoryKiB, &u.KdfParams.Iterations, &u.KdfParams.Parallelism, &u.SyncCursor, &u.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	u.CreatedAt = u.CreatedAt.UTC()
	return &u, nil
}

func (s *PostgresStore) CountAdmins(ctx context.Context) (int, error) {
	var count int
	if err := s.pool.QueryRow(ctx, `SELECT COUNT(1) FROM users WHERE role = 'admin' AND disabled = FALSE`).Scan(&count); err != nil {
		return 0, err
	}
	return count, nil
}

func (s *PostgresStore) ListUsers(ctx context.Context) ([]models.AdminUserSummary, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT u.id, u.email, u.display_name, u.role, u.disabled, u.must_change_password,
		       COUNT(d.id) AS device_count,
		       u.sync_cursor, u.created_at
		FROM users u
		LEFT JOIN devices d ON d.user_id = u.id AND d.revoked = FALSE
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
		if err := rows.Scan(&u.ID, &u.Email, &u.DisplayName, &u.Role, &u.Disabled, &u.MustChangePassword, &u.DeviceCount, &u.SyncCursor, &u.CreatedAt); err != nil {
			return nil, err
		}
		u.CreatedAt = u.CreatedAt.UTC()
		users = append(users, u)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return users, nil
}

func (s *PostgresStore) UpdateUser(ctx context.Context, userID string, displayName *string, role *string, disabled *bool) (*models.User, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var u models.User
	err = tx.QueryRow(ctx, `
		SELECT id, email, display_name, role, disabled, must_change_password, verifier_hash, kdf_salt, kdf_memory_kib, kdf_iterations, kdf_parallelism, sync_cursor, created_at
		FROM users WHERE id = $1
		FOR UPDATE
	`, userID).Scan(&u.ID, &u.Email, &u.DisplayName, &u.Role, &u.Disabled, &u.MustChangePassword, &u.VerifierHash, &u.KdfSalt, &u.KdfParams.MemoryKiB, &u.KdfParams.Iterations, &u.KdfParams.Parallelism, &u.SyncCursor, &u.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	u.CreatedAt = u.CreatedAt.UTC()

	if displayName != nil {
		u.DisplayName = *displayName
	}
	if role != nil {
		u.Role = normalizeUserRole(*role)
	}
	if disabled != nil {
		u.Disabled = *disabled
	}

	if _, err := tx.Exec(ctx, `
		UPDATE users SET display_name = $1, role = $2, disabled = $3 WHERE id = $4
	`, u.DisplayName, u.Role, u.Disabled, userID); err != nil {
		return nil, err
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &u, nil
}

func (s *PostgresStore) UpdateUserPassword(ctx context.Context, userID, verifierHash, kdfSalt string, kdfParams models.KdfParams, mustChangePassword bool, clearSyncItems bool, reencryptedItems []models.SyncPushItem) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var cursor int64
	if err := tx.QueryRow(ctx, `SELECT sync_cursor FROM users WHERE id = $1 FOR UPDATE`, userID).Scan(&cursor); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}

	if _, err := tx.Exec(ctx, `
		UPDATE users
		SET verifier_hash = $1, kdf_salt = $2, kdf_memory_kib = $3, kdf_iterations = $4, kdf_parallelism = $5, must_change_password = $6
		WHERE id = $7
	`, verifierHash, kdfSalt, kdfParams.MemoryKiB, kdfParams.Iterations, kdfParams.Parallelism, mustChangePassword, userID); err != nil {
		return err
	}

	if clearSyncItems {
		if _, err := tx.Exec(ctx, `DELETE FROM sync_items WHERE user_id = $1`, userID); err != nil {
			return err
		}
		cursor = 0
		if _, err := tx.Exec(ctx, `UPDATE users SET sync_cursor = 0 WHERE id = $1`, userID); err != nil {
			return err
		}
	}

	if len(reencryptedItems) > 0 {
		for _, item := range reencryptedItems {
			cursor++
			if _, err := tx.Exec(ctx, `
				INSERT INTO sync_items (user_id, id, item_type, ciphertext, nonce, version, deleted, updated_at, server_cursor)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
				ON CONFLICT (user_id, id) DO UPDATE SET
					item_type = EXCLUDED.item_type,
					ciphertext = EXCLUDED.ciphertext,
					nonce = EXCLUDED.nonce,
					version = EXCLUDED.version,
					deleted = EXCLUDED.deleted,
					updated_at = EXCLUDED.updated_at,
					server_cursor = EXCLUDED.server_cursor
			`, userID, item.ID, string(item.ItemType), item.Ciphertext, item.Nonce, item.Version, item.Deleted, item.UpdatedAt.UTC(), cursor); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE users SET sync_cursor = $1 WHERE id = $2`, cursor, userID); err != nil {
			return err
		}
	}

	return tx.Commit(ctx)
}

func (s *PostgresStore) DeleteUser(ctx context.Context, userID string) error {
	tag, err := s.pool.Exec(ctx, `DELETE FROM users WHERE id = $1`, userID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PostgresStore) UpsertDeviceAndToken(ctx context.Context, device models.Device, token models.RefreshToken) (models.Device, bool, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return models.Device{}, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// Serialize concurrent logins per user to avoid unique-index races on (user_id, LOWER(TRIM(name))).
	var lockedUserID string
	if err := tx.QueryRow(ctx, `SELECT id FROM users WHERE id = $1 FOR UPDATE`, device.UserID).Scan(&lockedUserID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return models.Device{}, false, ErrNotFound
		}
		return models.Device{}, false, err
	}

	device.Name = normalizeDeviceName(device.Name)

	type existingDev struct {
		id           string
		tokenVersion int64
	}
	rows, err := tx.Query(ctx, `
		SELECT id, token_version
		FROM devices
		WHERE user_id = $1 AND LOWER(TRIM(name)) = LOWER(TRIM($2))
		ORDER BY revoked ASC, last_seen_at DESC, created_at DESC, id ASC
		FOR UPDATE
	`, device.UserID, device.Name)
	if err != nil {
		return models.Device{}, false, err
	}
	var matches []existingDev
	for rows.Next() {
		var m existingDev
		if err := rows.Scan(&m.id, &m.tokenVersion); err != nil {
			rows.Close()
			return models.Device{}, false, err
		}
		matches = append(matches, m)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return models.Device{}, false, err
	}
	rows.Close()

	replaced := len(matches) > 0
	if !replaced {
		if device.TokenVersion <= 0 {
			device.TokenVersion = 1
		}
		device.Revoked = false
		if _, err := tx.Exec(ctx, `
			INSERT INTO devices (id, user_id, name, platform, os_version, app_version, last_seen_at, created_at, revoked, token_version)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, FALSE, $9)
		`, device.ID, device.UserID, device.Name, device.Platform, device.OSVersion, device.AppVersion, device.LastSeenAt.UTC(), device.CreatedAt.UTC(), device.TokenVersion); err != nil {
			return models.Device{}, false, err
		}
	} else {
		kept := matches[0]
		nextVer := kept.tokenVersion + 1
		if nextVer < 2 {
			nextVer = 2
		}
		device.ID = kept.id
		device.TokenVersion = nextVer
		device.Revoked = false

		if _, err := tx.Exec(ctx, `
			UPDATE devices
			SET name = $1, platform = $2, os_version = $3, app_version = $4, last_seen_at = $5, created_at = $6, revoked = FALSE, token_version = $7
			WHERE id = $8 AND user_id = $9
		`, device.Name, device.Platform, device.OSVersion, device.AppVersion, device.LastSeenAt.UTC(), device.CreatedAt.UTC(), device.TokenVersion, device.ID, device.UserID); err != nil {
			return models.Device{}, false, err
		}

		if _, err := tx.Exec(ctx, `
			DELETE FROM refresh_tokens WHERE device_id = $1 AND user_id = $2
		`, device.ID, device.UserID); err != nil {
			return models.Device{}, false, err
		}

		for _, extra := range matches[1:] {
			if _, err := tx.Exec(ctx, `DELETE FROM devices WHERE id = $1 AND user_id = $2`, extra.id, device.UserID); err != nil {
				return models.Device{}, false, err
			}
		}
	}

	token.UserID = device.UserID
	token.DeviceID = device.ID
	if _, err := tx.Exec(ctx, `
		INSERT INTO refresh_tokens (id, user_id, device_id, token_hash, expires_at, revoked, created_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7)
	`, token.ID, token.UserID, token.DeviceID, token.TokenHash, token.ExpiresAt.UTC(), token.Revoked, token.CreatedAt.UTC()); err != nil {
		return models.Device{}, false, err
	}

	if err := tx.Commit(ctx); err != nil {
		return models.Device{}, false, err
	}

	return device, replaced, nil
}

func (s *PostgresStore) GetDevice(ctx context.Context, deviceID string) (*models.Device, error) {
	var d models.Device
	err := s.pool.QueryRow(ctx, `
		SELECT id, user_id, name, platform, os_version, app_version, last_seen_at, created_at, revoked, token_version
		FROM devices WHERE id = $1
	`, deviceID).Scan(&d.ID, &d.UserID, &d.Name, &d.Platform, &d.OSVersion, &d.AppVersion, &d.LastSeenAt, &d.CreatedAt, &d.Revoked, &d.TokenVersion)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	d.LastSeenAt = d.LastSeenAt.UTC()
	d.CreatedAt = d.CreatedAt.UTC()
	return &d, nil
}

func (s *PostgresStore) ListDevicesByUser(ctx context.Context, userID string) ([]models.Device, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT id, user_id, name, platform, os_version, app_version, last_seen_at, created_at, revoked, token_version
		FROM devices WHERE user_id = $1
		ORDER BY last_seen_at DESC, created_at DESC, id ASC
	`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	devices := make([]models.Device, 0)
	for rows.Next() {
		var d models.Device
		if err := rows.Scan(&d.ID, &d.UserID, &d.Name, &d.Platform, &d.OSVersion, &d.AppVersion, &d.LastSeenAt, &d.CreatedAt, &d.Revoked, &d.TokenVersion); err != nil {
			return nil, err
		}
		d.LastSeenAt = d.LastSeenAt.UTC()
		d.CreatedAt = d.CreatedAt.UTC()
		devices = append(devices, d)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return devices, nil
}

func (s *PostgresStore) TouchDevice(ctx context.Context, deviceID string, seenAt time.Time, extendRefreshTTL time.Duration) error {
	seenUTC := seenAt.UTC()
	if extendRefreshTTL <= 0 {
		_, err := s.pool.Exec(ctx, `UPDATE devices SET last_seen_at = $1 WHERE id = $2 AND revoked = FALSE`, seenUTC, deviceID)
		return err
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `UPDATE devices SET last_seen_at = $1 WHERE id = $2 AND revoked = FALSE`, seenUTC, deviceID); err != nil {
		return err
	}

	newExp := seenUTC.Add(extendRefreshTTL)
	if _, err := tx.Exec(ctx, `
		UPDATE refresh_tokens rt
		SET expires_at = $1
		FROM devices d
		WHERE rt.device_id = $2
		  AND d.id = rt.device_id
		  AND rt.revoked = FALSE
		  AND d.revoked = FALSE
		  AND LOWER(d.platform) != 'web'
		  AND rt.expires_at < $1
	`, newExp, deviceID); err != nil {
		return err
	}

	return tx.Commit(ctx)
}

func (s *PostgresStore) RevokeDevice(ctx context.Context, userID, deviceID string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	tag, err := tx.Exec(ctx, `UPDATE devices SET revoked = TRUE, token_version = token_version + 1 WHERE id = $1 AND user_id = $2`, deviceID, userID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}

	if _, err := tx.Exec(ctx, `UPDATE refresh_tokens SET revoked = TRUE WHERE device_id = $1 AND user_id = $2`, deviceID, userID); err != nil {
		return err
	}

	return tx.Commit(ctx)
}

func (s *PostgresStore) DeleteDevice(ctx context.Context, userID, deviceID string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var revoked bool
	err = tx.QueryRow(ctx, `SELECT revoked FROM devices WHERE id = $1 AND user_id = $2 FOR UPDATE`, deviceID, userID).Scan(&revoked)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if !revoked {
		return ErrDeviceNotRevoked
	}

	if _, err := tx.Exec(ctx, `DELETE FROM refresh_tokens WHERE device_id = $1 AND user_id = $2`, deviceID, userID); err != nil {
		return err
	}

	tag, err := tx.Exec(ctx, `DELETE FROM devices WHERE id = $1 AND user_id = $2 AND revoked = TRUE`, deviceID, userID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrDeviceNotRevoked
	}

	return tx.Commit(ctx)
}

func (s *PostgresStore) RevokeAllUserDevices(ctx context.Context, userID string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `UPDATE devices SET revoked = TRUE, token_version = token_version + 1 WHERE user_id = $1`, userID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE refresh_tokens SET revoked = TRUE WHERE user_id = $1`, userID); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *PostgresStore) LogoutDevice(ctx context.Context, userID, deviceID string) error {
	return s.RevokeDevice(ctx, userID, deviceID)
}

func (s *PostgresStore) RotateRefreshToken(ctx context.Context, oldTokenHash string, newToken models.RefreshToken, inactivityTTL time.Duration) (string, string, int64, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return "", "", 0, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var tokenID, userID, deviceID, devicePlatform string
	var expiresAt, deviceCreatedAt, deviceLastSeenAt time.Time
	var tokenRevoked, deviceRevoked, userDisabled bool
	var deviceTokenVersion int64

	err = tx.QueryRow(ctx, `
		SELECT rt.id, rt.user_id, rt.device_id, rt.expires_at, rt.revoked, d.revoked, u.disabled, d.platform, d.created_at, d.last_seen_at, d.token_version
		FROM refresh_tokens rt
		JOIN devices d ON d.id = rt.device_id
		JOIN users u ON u.id = rt.user_id
		WHERE rt.token_hash = $1
		FOR UPDATE OF rt
	`, oldTokenHash).Scan(&tokenID, &userID, &deviceID, &expiresAt, &tokenRevoked, &deviceRevoked, &userDisabled, &devicePlatform, &deviceCreatedAt, &deviceLastSeenAt, &deviceTokenVersion)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", 0, ErrNotFound
	}
	if err != nil {
		return "", "", 0, err
	}

	if userDisabled {
		return "", "", 0, ErrUserDisabled
	}
	if deviceRevoked {
		return "", "", 0, ErrDeviceRevoked
	}
	if tokenRevoked {
		return "", "", 0, ErrTokenRevoked
	}
	now := time.Now().UTC()
	if now.After(expiresAt.UTC()) {
		return "", "", 0, ErrTokenExpired
	}
	if inactivityTTL > 0 && !deviceLastSeenAt.IsZero() && now.Sub(deviceLastSeenAt.UTC()) > inactivityTTL {
		return "", "", 0, ErrTokenExpired
	}

	if strings.EqualFold(devicePlatform, "web") {
		hardCap := deviceCreatedAt.UTC().Add(7 * 24 * time.Hour)
		if !now.Before(hardCap) {
			return "", "", 0, ErrTokenExpired
		}
		if newToken.ExpiresAt.UTC().After(hardCap) {
			newToken.ExpiresAt = hardCap
		}
	}

	tag, err := tx.Exec(ctx, `UPDATE refresh_tokens SET revoked = TRUE WHERE id = $1 AND revoked = FALSE`, tokenID)
	if err != nil {
		return "", "", 0, err
	}
	if tag.RowsAffected() == 0 {
		return "", "", 0, ErrTokenRevoked
	}

	newToken.UserID = userID
	newToken.DeviceID = deviceID

	if _, err := tx.Exec(ctx, `
		INSERT INTO refresh_tokens (id, user_id, device_id, token_hash, expires_at, revoked, created_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7)
	`, newToken.ID, newToken.UserID, newToken.DeviceID, newToken.TokenHash, newToken.ExpiresAt.UTC(), newToken.Revoked, newToken.CreatedAt.UTC()); err != nil {
		return "", "", 0, err
	}

	if _, err := tx.Exec(ctx, `UPDATE devices SET last_seen_at = $1 WHERE id = $2`, now, deviceID); err != nil {
		return "", "", 0, err
	}

	if err := tx.Commit(ctx); err != nil {
		return "", "", 0, err
	}

	return userID, deviceID, deviceTokenVersion, nil
}

func (s *PostgresStore) PushSyncItems(ctx context.Context, userID string, items []models.SyncPushItem) (*models.SyncPushResponse, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// Lock the user's cursor row to strictly serialize concurrent sync pushes per user.
	var initialCursor int64
	if err := tx.QueryRow(ctx, `SELECT sync_cursor FROM users WHERE id = $1 FOR UPDATE`, userID).Scan(&initialCursor); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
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

		err := tx.QueryRow(ctx, `
			SELECT id, item_type, ciphertext, nonce, version, deleted, updated_at, server_cursor
			FROM sync_items
			WHERE user_id = $1 AND id = $2
			FOR UPDATE
		`, userID, item.ID).Scan(
			&stored.ID, &storedType, &stored.Ciphertext, &stored.Nonce,
			&stored.Version, &stored.Deleted, &stored.UpdatedAt, &stored.ServerCursor,
		)

		if errors.Is(err, pgx.ErrNoRows) {
			cursor++
			if _, err := tx.Exec(ctx, `
				INSERT INTO sync_items (user_id, id, item_type, ciphertext, nonce, version, deleted, updated_at, server_cursor)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
			`, userID, item.ID, string(item.ItemType), item.Ciphertext, item.Nonce, item.Version, item.Deleted, item.UpdatedAt.UTC(), cursor); err != nil {
				return nil, err
			}
			accepted = append(accepted, item.ID)
			continue
		}
		if err != nil {
			return nil, err
		}

		stored.ItemType = models.SyncItemType(storedType)
		stored.UpdatedAt = stored.UpdatedAt.UTC()

		incomingWins := item.Version > stored.Version ||
			(item.Version == stored.Version && item.UpdatedAt.UTC().After(stored.UpdatedAt))

		if incomingWins {
			cursor++
			if _, err := tx.Exec(ctx, `
				UPDATE sync_items
				SET item_type = $1, ciphertext = $2, nonce = $3, version = $4, deleted = $5, updated_at = $6, server_cursor = $7
				WHERE user_id = $8 AND id = $9
			`, string(item.ItemType), item.Ciphertext, item.Nonce, item.Version, item.Deleted, item.UpdatedAt.UTC(), cursor, userID, item.ID); err != nil {
				return nil, err
			}
			accepted = append(accepted, item.ID)
		} else {
			conflicts = append(conflicts, stored)
		}
	}

	if cursor > initialCursor {
		if _, err := tx.Exec(ctx, `UPDATE users SET sync_cursor = $1 WHERE id = $2`, cursor, userID); err != nil {
			return nil, err
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}

	return &models.SyncPushResponse{
		Accepted:     accepted,
		Conflicts:    conflicts,
		ServerCursor: cursor,
	}, nil
}

func (s *PostgresStore) PullSyncItems(ctx context.Context, userID string, since int64, limit int) (*models.SyncPullResponse, error) {
	if limit <= 0 {
		limit = 100
	}
	if limit > 500 {
		limit = 500
	}

	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{
		IsoLevel:   pgx.RepeatableRead,
		AccessMode: pgx.ReadOnly,
	})
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var userCursor int64
	if err := tx.QueryRow(ctx, `SELECT sync_cursor FROM users WHERE id = $1`, userID).Scan(&userCursor); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}

	rows, err := tx.Query(ctx, `
		SELECT id, item_type, ciphertext, nonce, version, deleted, updated_at, server_cursor
		FROM sync_items
		WHERE user_id = $1 AND server_cursor > $2
		ORDER BY server_cursor ASC
		LIMIT $3
	`, userID, since, limit+1)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	items := make([]models.SyncItemWithCursor, 0)
	for rows.Next() {
		var item models.SyncItemWithCursor
		var itemType string
		if err := rows.Scan(
			&item.ID, &itemType, &item.Ciphertext, &item.Nonce,
			&item.Version, &item.Deleted, &item.UpdatedAt, &item.ServerCursor,
		); err != nil {
			return nil, err
		}
		item.ItemType = models.SyncItemType(itemType)
		item.UpdatedAt = item.UpdatedAt.UTC()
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

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}

	return &models.SyncPullResponse{
		Items:        items,
		ServerCursor: respCursor,
		HasMore:      hasMore,
	}, nil
}

func isPgUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		return pgErr.Code == "23505"
	}
	return false
}
