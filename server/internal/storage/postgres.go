package storage

import (
	"context"
	"errors"
	"fmt"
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

func (s *PostgresStore) CreateUserWithDeviceAndToken(ctx context.Context, user models.User, device models.Device, token models.RefreshToken) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	_, err = tx.Exec(ctx, `
		INSERT INTO users (id, email, verifier_hash, kdf_salt, kdf_memory_kib, kdf_iterations, kdf_parallelism, sync_cursor, created_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
	`, user.ID, user.Email, user.VerifierHash, user.KdfSalt, user.KdfParams.MemoryKiB, user.KdfParams.Iterations, user.KdfParams.Parallelism, user.SyncCursor, user.CreatedAt.UTC())
	if err != nil {
		if isPgUniqueViolation(err) {
			return ErrConflict
		}
		return err
	}

	if _, err := tx.Exec(ctx, `
		INSERT INTO devices (id, user_id, name, platform, os_version, app_version, last_seen_at, created_at, revoked)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
	`, device.ID, device.UserID, device.Name, device.Platform, device.OSVersion, device.AppVersion, device.LastSeenAt.UTC(), device.CreatedAt.UTC(), device.Revoked); err != nil {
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
		SELECT id, email, verifier_hash, kdf_salt, kdf_memory_kib, kdf_iterations, kdf_parallelism, sync_cursor, created_at
		FROM users WHERE email = $1
	`, email).Scan(&u.ID, &u.Email, &u.VerifierHash, &u.KdfSalt, &u.KdfParams.MemoryKiB, &u.KdfParams.Iterations, &u.KdfParams.Parallelism, &u.SyncCursor, &u.CreatedAt)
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
		SELECT id, email, verifier_hash, kdf_salt, kdf_memory_kib, kdf_iterations, kdf_parallelism, sync_cursor, created_at
		FROM users WHERE id = $1
	`, userID).Scan(&u.ID, &u.Email, &u.VerifierHash, &u.KdfSalt, &u.KdfParams.MemoryKiB, &u.KdfParams.Iterations, &u.KdfParams.Parallelism, &u.SyncCursor, &u.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	u.CreatedAt = u.CreatedAt.UTC()
	return &u, nil
}

func (s *PostgresStore) CreateDeviceAndToken(ctx context.Context, device models.Device, token models.RefreshToken) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `
		INSERT INTO devices (id, user_id, name, platform, os_version, app_version, last_seen_at, created_at, revoked)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
	`, device.ID, device.UserID, device.Name, device.Platform, device.OSVersion, device.AppVersion, device.LastSeenAt.UTC(), device.CreatedAt.UTC(), device.Revoked); err != nil {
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

func (s *PostgresStore) GetDevice(ctx context.Context, deviceID string) (*models.Device, error) {
	var d models.Device
	err := s.pool.QueryRow(ctx, `
		SELECT id, user_id, name, platform, os_version, app_version, last_seen_at, created_at, revoked
		FROM devices WHERE id = $1
	`, deviceID).Scan(&d.ID, &d.UserID, &d.Name, &d.Platform, &d.OSVersion, &d.AppVersion, &d.LastSeenAt, &d.CreatedAt, &d.Revoked)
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
		SELECT id, user_id, name, platform, os_version, app_version, last_seen_at, created_at, revoked
		FROM devices WHERE user_id = $1
		ORDER BY created_at DESC, id ASC
	`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	devices := make([]models.Device, 0)
	for rows.Next() {
		var d models.Device
		if err := rows.Scan(&d.ID, &d.UserID, &d.Name, &d.Platform, &d.OSVersion, &d.AppVersion, &d.LastSeenAt, &d.CreatedAt, &d.Revoked); err != nil {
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

func (s *PostgresStore) TouchDevice(ctx context.Context, deviceID string, seenAt time.Time) error {
	_, err := s.pool.Exec(ctx, `UPDATE devices SET last_seen_at = $1 WHERE id = $2 AND revoked = FALSE`, seenAt.UTC(), deviceID)
	return err
}

func (s *PostgresStore) RevokeDevice(ctx context.Context, userID, deviceID string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	tag, err := tx.Exec(ctx, `UPDATE devices SET revoked = TRUE WHERE id = $1 AND user_id = $2`, deviceID, userID)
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

func (s *PostgresStore) LogoutDevice(ctx context.Context, userID, deviceID string) error {
	return s.RevokeDevice(ctx, userID, deviceID)
}

func (s *PostgresStore) RotateRefreshToken(ctx context.Context, oldTokenHash string, newToken models.RefreshToken) (string, string, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return "", "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var tokenID, userID, deviceID string
	var expiresAt time.Time
	var tokenRevoked, deviceRevoked bool

	err = tx.QueryRow(ctx, `
		SELECT rt.id, rt.user_id, rt.device_id, rt.expires_at, rt.revoked, d.revoked
		FROM refresh_tokens rt
		JOIN devices d ON d.id = rt.device_id
		WHERE rt.token_hash = $1
		FOR UPDATE OF rt
	`, oldTokenHash).Scan(&tokenID, &userID, &deviceID, &expiresAt, &tokenRevoked, &deviceRevoked)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", ErrNotFound
	}
	if err != nil {
		return "", "", err
	}

	if deviceRevoked {
		return "", "", ErrDeviceRevoked
	}
	if tokenRevoked {
		return "", "", ErrTokenRevoked
	}
	if time.Now().UTC().After(expiresAt.UTC()) {
		return "", "", ErrTokenExpired
	}

	tag, err := tx.Exec(ctx, `UPDATE refresh_tokens SET revoked = TRUE WHERE id = $1 AND revoked = FALSE`, tokenID)
	if err != nil {
		return "", "", err
	}
	if tag.RowsAffected() == 0 {
		return "", "", ErrTokenRevoked
	}

	newToken.UserID = userID
	newToken.DeviceID = deviceID

	if _, err := tx.Exec(ctx, `
		INSERT INTO refresh_tokens (id, user_id, device_id, token_hash, expires_at, revoked, created_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7)
	`, newToken.ID, newToken.UserID, newToken.DeviceID, newToken.TokenHash, newToken.ExpiresAt.UTC(), newToken.Revoked, newToken.CreatedAt.UTC()); err != nil {
		return "", "", err
	}

	if _, err := tx.Exec(ctx, `UPDATE devices SET last_seen_at = $1 WHERE id = $2`, time.Now().UTC(), deviceID); err != nil {
		return "", "", err
	}

	if err := tx.Commit(ctx); err != nil {
		return "", "", err
	}

	return userID, deviceID, nil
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
