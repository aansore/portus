package storage

import (
	"context"
	"errors"
	"time"

	"github.com/aansore/portus/server/internal/models"
)

var (
	ErrNotFound      = errors.New("record not found")
	ErrConflict      = errors.New("record already exists")
	ErrTokenRevoked     = errors.New("refresh token revoked")
	ErrTokenExpired     = errors.New("refresh token expired")
	ErrDeviceRevoked    = errors.New("device revoked")
	ErrDeviceNotRevoked = errors.New("device must be revoked before deleting")
	ErrUserDisabled     = errors.New("account is disabled")
)

// Store defines the persistence contract implemented by SQLite and PostgreSQL backends.
type Store interface {
	Driver() string
	Ping(ctx context.Context) error
	Close() error

	// Account & Authentication
	CreateUser(ctx context.Context, user models.User) error
	CreateUserWithDeviceAndToken(ctx context.Context, user models.User, device models.Device, token models.RefreshToken) error
	GetUserByEmail(ctx context.Context, email string) (*models.User, error)
	GetUserByID(ctx context.Context, userID string) (*models.User, error)
	CountAdmins(ctx context.Context) (int, error)
	ListUsers(ctx context.Context) ([]models.AdminUserSummary, error)
	UpdateUser(ctx context.Context, userID string, displayName *string, role *string, disabled *bool) (*models.User, error)
	UpdateUserPassword(ctx context.Context, userID, verifierHash, kdfSalt string, kdfParams models.KdfParams, mustChangePassword bool, clearSyncItems bool, reencryptedItems []models.SyncPushItem) error
	DeleteUser(ctx context.Context, userID string) error

	// Devices & Sessions
	UpsertDeviceAndToken(ctx context.Context, device models.Device, token models.RefreshToken) (finalDevice models.Device, replaced bool, err error)
	GetDevice(ctx context.Context, deviceID string) (*models.Device, error)
	ListDevicesByUser(ctx context.Context, userID string) ([]models.Device, error)
	TouchDevice(ctx context.Context, deviceID string, seenAt time.Time, extendRefreshTTL time.Duration) error
	RevokeDevice(ctx context.Context, userID, deviceID string) error
	DeleteDevice(ctx context.Context, userID, deviceID string) error
	RevokeAllUserDevices(ctx context.Context, userID string) error
	LogoutDevice(ctx context.Context, userID, deviceID string) error

	// Refresh Token Rotation
	RotateRefreshToken(ctx context.Context, oldTokenHash string, newToken models.RefreshToken, inactivityTTL time.Duration) (userID string, deviceID string, tokenVersion int64, err error)

	// E2EE Sync
	PushSyncItems(ctx context.Context, userID string, items []models.SyncPushItem) (*models.SyncPushResponse, error)
	PullSyncItems(ctx context.Context, userID string, since int64, limit int) (*models.SyncPullResponse, error)
}
