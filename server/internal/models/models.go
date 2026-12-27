package models

import "time"

// HealthResponse represents GET /health response.
type HealthResponse struct {
	Status string `json:"status"`
	DB     string `json:"db"`
}

// ErrorResponse represents standard JSON error payloads.
type ErrorResponse struct {
	Error string `json:"error"`
}

// KdfParams stores client-side Argon2id key derivation parameters.
type KdfParams struct {
	MemoryKiB   uint32 `json:"memory_kib"`
	Iterations  uint32 `json:"iterations"`
	Parallelism uint32 `json:"parallelism"`
}

// RegisterRequest represents POST /api/v1/auth/register payload.
type RegisterRequest struct {
	Email        string    `json:"email"`
	AuthVerifier string    `json:"auth_verifier"`
	KdfSalt      string    `json:"kdf_salt"`
	KdfParams    KdfParams `json:"kdf_params"`
	DeviceName   string    `json:"device_name"`
	Platform     string    `json:"platform"`
	OSVersion    string    `json:"os_version"`
	AppVersion   string    `json:"app_version"`
}

const (
	RoleAdmin = "admin"
	RoleUser  = "user"
)

// AuthResponse represents register (201) and login (200) responses.
type AuthResponse struct {
	UserID             string     `json:"user_id"`
	DeviceID           string     `json:"device_id"`
	Email              string     `json:"email"`
	DisplayName        string     `json:"display_name"`
	Role               string     `json:"role"`
	MustChangePassword bool       `json:"must_change_password"`
	KdfSalt            string     `json:"kdf_salt"`
	KdfParams          KdfParams  `json:"kdf_params"`
	AccessToken        string     `json:"access_token"`
	RefreshToken       string     `json:"refresh_token"`
	ExpiresIn          int64      `json:"expires_in"`
	SessionExpiresAt   *time.Time `json:"session_expires_at,omitempty"`
}

// KdfParamsRequest represents POST /api/v1/auth/kdf-params payload.
type KdfParamsRequest struct {
	Email string `json:"email"`
}

// KdfParamsResponse represents POST /api/v1/auth/kdf-params response.
type KdfParamsResponse struct {
	KdfSalt   string    `json:"kdf_salt"`
	KdfParams KdfParams `json:"kdf_params"`
}

// LoginRequest represents POST /api/v1/auth/login payload.
type LoginRequest struct {
	Email        string `json:"email"`
	AuthVerifier string `json:"auth_verifier"`
	DeviceName   string `json:"device_name"`
	Platform     string `json:"platform"`
	OSVersion    string `json:"os_version"`
	AppVersion   string `json:"app_version"`
}

// RefreshRequest represents POST /api/v1/auth/refresh payload.
type RefreshRequest struct {
	RefreshToken string `json:"refresh_token"`
}

// RefreshResponse represents POST /api/v1/auth/refresh response.
type RefreshResponse struct {
	AccessToken      string     `json:"access_token"`
	RefreshToken     string     `json:"refresh_token"`
	ExpiresIn        int64      `json:"expires_in"`
	SessionExpiresAt *time.Time `json:"session_expires_at,omitempty"`
}

// WsSessionRevokedMessage notifies a WebSocket client that its device or account was revoked.
type WsSessionRevokedMessage struct {
	Type   string `json:"type"`
	Reason string `json:"reason"`
}

// UserProfileResponse represents GET /api/v1/auth/me response.
type UserProfileResponse struct {
	ID                 string    `json:"id"`
	Email              string    `json:"email"`
	DisplayName        string    `json:"display_name"`
	Role               string    `json:"role"`
	Disabled           bool      `json:"disabled"`
	MustChangePassword bool      `json:"must_change_password"`
	DeviceID           string    `json:"device_id"`
	KdfSalt            string    `json:"kdf_salt"`
	KdfParams          KdfParams `json:"kdf_params"`
	SyncCursor         int64     `json:"sync_cursor"`
	CreatedAt          time.Time `json:"created_at"`
}

// ChangePasswordRequest represents POST /api/v1/auth/change-password payload.
type ChangePasswordRequest struct {
	CurrentAuthVerifier string         `json:"current_auth_verifier"`
	NewAuthVerifier     string         `json:"new_auth_verifier"`
	NewKdfSalt          string         `json:"new_kdf_salt"`
	NewKdfParams        KdfParams      `json:"new_kdf_params"`
	Items               []SyncPushItem `json:"items"`
}

// AdminUserSummary represents a user record returned by admin endpoints.
type AdminUserSummary struct {
	ID                 string    `json:"id"`
	Email              string    `json:"email"`
	DisplayName        string    `json:"display_name"`
	Role               string    `json:"role"`
	Disabled           bool      `json:"disabled"`
	MustChangePassword bool      `json:"must_change_password"`
	DeviceCount        int       `json:"device_count"`
	SyncCursor         int64     `json:"sync_cursor"`
	CreatedAt          time.Time `json:"created_at"`
}

// AdminUsersResponse represents GET /api/v1/admin/users response.
type AdminUsersResponse struct {
	Users []AdminUserSummary `json:"users"`
}

// AdminCreateUserRequest represents POST /api/v1/admin/users payload.
type AdminCreateUserRequest struct {
	Email              string     `json:"email"`
	DisplayName        string     `json:"display_name"`
	Role               string     `json:"role"`
	Password           string     `json:"password,omitempty"`
	AuthVerifier       string     `json:"auth_verifier,omitempty"`
	KdfSalt            string     `json:"kdf_salt,omitempty"`
	KdfParams          *KdfParams `json:"kdf_params,omitempty"`
	MustChangePassword *bool      `json:"must_change_password,omitempty"`
}

// AdminUpdateUserRequest represents PATCH /api/v1/admin/users/:id payload.
type AdminUpdateUserRequest struct {
	DisplayName *string `json:"display_name,omitempty"`
	Role        *string `json:"role,omitempty"`
	Disabled    *bool   `json:"disabled,omitempty"`
}

// AdminResetPasswordRequest represents POST /api/v1/admin/users/:id/reset-password payload.
type AdminResetPasswordRequest struct {
	Password           string     `json:"password,omitempty"`
	AuthVerifier       string     `json:"auth_verifier,omitempty"`
	KdfSalt            string     `json:"kdf_salt,omitempty"`
	KdfParams          *KdfParams `json:"kdf_params,omitempty"`
	ClearVault         bool       `json:"clear_vault"`
	MustChangePassword *bool      `json:"must_change_password,omitempty"`
}

// DeviceInfo represents a registered device in GET /api/v1/devices.
type DeviceInfo struct {
	ID         string    `json:"id"`
	Name       string    `json:"name"`
	Platform   string    `json:"platform"`
	OSVersion  string    `json:"os_version"`
	AppVersion string    `json:"app_version"`
	LastSeenAt time.Time `json:"last_seen_at"`
	CreatedAt  time.Time `json:"created_at"`
	Revoked    bool      `json:"revoked"`
	IsCurrent  bool      `json:"is_current"`
}

// DevicesResponse represents GET /api/v1/devices response.
type DevicesResponse struct {
	Devices []DeviceInfo `json:"devices"`
}

// SyncItemType identifies the kind of E2EE synced record.
type SyncItemType string

const (
	ItemTypeHost        SyncItemType = "host"
	ItemTypeGroup       SyncItemType = "group"
	ItemTypeKey         SyncItemType = "key"
	ItemTypeSnippet     SyncItemType = "snippet"
	ItemTypePortForward SyncItemType = "port_forward"
	ItemTypeSetting     SyncItemType = "setting"
	ItemTypeHistory     SyncItemType = "history"
)

// Valid reports whether t is a supported sync item type.
func (t SyncItemType) Valid() bool {
	switch t {
	case ItemTypeHost, ItemTypeGroup, ItemTypeKey, ItemTypeSnippet, ItemTypePortForward, ItemTypeSetting, ItemTypeHistory:
		return true
	default:
		return false
	}
}

// SyncPushItem represents a single E2EE item submitted in POST /api/v1/sync/push.
type SyncPushItem struct {
	ID         string       `json:"id"`
	ItemType   SyncItemType `json:"item_type"`
	Ciphertext string       `json:"ciphertext"`
	Nonce      string       `json:"nonce"`
	Version    int64        `json:"version"`
	Deleted    bool         `json:"deleted"`
	UpdatedAt  time.Time    `json:"updated_at"`
}

// SyncPushRequest represents POST /api/v1/sync/push payload.
type SyncPushRequest struct {
	Items []SyncPushItem `json:"items"`
}

// SyncItemWithCursor represents a stored E2EE item returned in conflicts and pulls.
type SyncItemWithCursor struct {
	ID           string       `json:"id"`
	ItemType     SyncItemType `json:"item_type"`
	Ciphertext   string       `json:"ciphertext"`
	Nonce        string       `json:"nonce"`
	Version      int64        `json:"version"`
	Deleted      bool         `json:"deleted"`
	UpdatedAt    time.Time    `json:"updated_at"`
	ServerCursor int64        `json:"server_cursor"`
}

// SyncPushResponse represents POST /api/v1/sync/push response.
type SyncPushResponse struct {
	Accepted     []string             `json:"accepted"`
	Conflicts    []SyncItemWithCursor `json:"conflicts"`
	ServerCursor int64                `json:"server_cursor"`
}

// SyncPullResponse represents GET /api/v1/sync/pull response.
type SyncPullResponse struct {
	Items        []SyncItemWithCursor `json:"items"`
	ServerCursor int64                `json:"server_cursor"`
	HasMore      bool                 `json:"has_more"`
}

// WsSyncAvailableMessage is pushed over WebSocket to other active devices on push.
type WsSyncAvailableMessage struct {
	Type         string `json:"type"`
	ServerCursor int64  `json:"server_cursor"`
	FromDeviceID string `json:"from_device_id"`
}

// UpdateInfo represents GET /api/v1/updates/:target/:arch/:current_version 200 JSON.
type UpdateInfo struct {
	Version   string `json:"version"`
	Notes     string `json:"notes"`
	PubDate   string `json:"pub_date"`
	URL       string `json:"url"`
	Signature string `json:"signature"`
}

// User is the stored account domain model.
type User struct {
	ID                 string
	Email              string
	DisplayName        string
	Role               string
	Disabled           bool
	MustChangePassword bool
	VerifierHash       string
	KdfSalt            string
	KdfParams          KdfParams
	SyncCursor         int64
	CreatedAt          time.Time
}

// Device is the stored device session domain model.
type Device struct {
	ID           string
	UserID       string
	Name         string
	Platform     string
	OSVersion    string
	AppVersion   string
	LastSeenAt   time.Time
	CreatedAt    time.Time
	Revoked      bool
	TokenVersion int64
}

// RefreshToken is the stored hashed refresh token domain model.
type RefreshToken struct {
	ID        string
	UserID    string
	DeviceID  string
	TokenHash string
	ExpiresAt time.Time
	Revoked   bool
	CreatedAt time.Time
}
