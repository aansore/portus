package auth

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"net/mail"
	"strconv"
	"strings"
	"time"

	"github.com/aansore/portus/server/internal/models"
	"github.com/aansore/portus/server/internal/storage"
	"github.com/gofiber/fiber/v2"
	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"golang.org/x/crypto/argon2"
)

const (
	LocalUserID   = "user_id"
	LocalDeviceID = "device_id"
	LocalUserRole = "user_role"

	WebSessionCookieName = "portus_web_session"
	WebSessionMaxTTL     = 7 * 24 * time.Hour

	argonMemoryKiB   uint32 = 19456 // 19 MiB (OWASP recommended baseline)
	argonIterations  uint32 = 2
	argonParallelism uint8  = 1
	argonSaltLen            = 16
	argonKeyLen      uint32 = 32
)

// DeviceCloseHook is called when a device is revoked or logs out so active WebSockets are terminated.
type DeviceCloseHook func(userID, deviceID string)

// UserRevokeHook is called when an entire user account is disabled, deleted, or has its password admin-reset.
type UserRevokeHook func(userID string)

// Option configures optional auth Service behavior.
type Option func(*Service)

// WithAllowPublicRegistration controls whether POST /api/v1/auth/register is enabled.
func WithAllowPublicRegistration(allow bool) Option {
	return func(s *Service) {
		s.allowPublicRegistration = allow
	}
}

// WithUserRevokeHook sets a callback invoked whenever all sessions for a user must terminate.
func WithUserRevokeHook(hook UserRevokeHook) Option {
	return func(s *Service) {
		s.onUserRevoked = hook
	}
}

// Claims defines JWT payload claims including user_id, device_id, and token_version.
type Claims struct {
	UserID       string `json:"user_id"`
	DeviceID     string `json:"device_id"`
	TokenVersion int64  `json:"tv,omitempty"`
	jwt.RegisteredClaims
}

// Service implements authentication, Argon2id verifier hashing, JWTs, refresh rotation, and device management.
type Service struct {
	store                   storage.Store
	jwtSecret               []byte
	accessTokenTTL          time.Duration
	refreshTokenTTL         time.Duration
	allowPublicRegistration bool
	onDeviceRevoked         DeviceCloseHook
	onUserRevoked           UserRevokeHook
}

// NewService constructs an auth Service.
func NewService(store storage.Store, jwtSecret string, accessTTL, refreshTTL time.Duration, onDeviceRevoked DeviceCloseHook, opts ...Option) *Service {
	svc := &Service{
		store:           store,
		jwtSecret:       []byte(jwtSecret),
		accessTokenTTL:  accessTTL,
		refreshTokenTTL: refreshTTL,
		onDeviceRevoked: onDeviceRevoked,
	}
	for _, opt := range opts {
		if opt != nil {
			opt(svc)
		}
	}
	return svc
}

// HashVerifier hashes the client-supplied auth_verifier using Argon2id with a random salt.
func HashVerifier(verifier string) (string, error) {
	salt := make([]byte, argonSaltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	hash := argon2.IDKey([]byte(verifier), salt, argonIterations, argonMemoryKiB, argonParallelism, argonKeyLen)
	b64Salt := base64.RawStdEncoding.EncodeToString(salt)
	b64Hash := base64.RawStdEncoding.EncodeToString(hash)
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s",
		argon2.Version, argonMemoryKiB, argonIterations, argonParallelism, b64Salt, b64Hash), nil
}

// VerifyVerifier checks a plaintext auth_verifier against a PHC-encoded Argon2id hash.
func VerifyVerifier(verifier, encodedHash string) (bool, error) {
	parts := strings.Split(encodedHash, "$")
	if len(parts) != 6 || parts[1] != "argon2id" {
		return false, fmt.Errorf("invalid argon2id hash format")
	}

	var version int
	if _, err := fmt.Sscanf(parts[2], "v=%d", &version); err != nil || version != argon2.Version {
		return false, fmt.Errorf("unsupported argon2id version")
	}

	var memory, iterations uint32
	var parallelism uint8
	for _, kv := range strings.Split(parts[3], ",") {
		pair := strings.SplitN(kv, "=", 2)
		if len(pair) != 2 {
			return false, fmt.Errorf("malformed argon2id params")
		}
		val, err := strconv.ParseUint(pair[1], 10, 32)
		if err != nil {
			return false, fmt.Errorf("malformed argon2id param value: %w", err)
		}
		switch pair[0] {
		case "m":
			memory = uint32(val)
		case "t":
			iterations = uint32(val)
		case "p":
			parallelism = uint8(val)
		}
	}
	if memory == 0 || iterations == 0 || parallelism == 0 {
		return false, fmt.Errorf("invalid argon2id parameters")
	}

	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil {
		return false, fmt.Errorf("decode argon2id salt: %w", err)
	}
	expectedHash, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil {
		return false, fmt.Errorf("decode argon2id hash: %w", err)
	}

	computed := argon2.IDKey([]byte(verifier), salt, iterations, memory, parallelism, uint32(len(expectedHash)))
	return subtle.ConstantTimeCompare(computed, expectedHash) == 1, nil
}

// SignAccessToken creates an HS256 JWT containing user_id, device_id, and token_version.
func (s *Service) SignAccessToken(userID, deviceID string, tokenVersion int64) (string, error) {
	return s.SignAccessTokenWithTTL(userID, deviceID, tokenVersion, s.accessTokenTTL)
}

// SignAccessTokenWithTTL creates an HS256 JWT with an explicit lifetime override.
func (s *Service) SignAccessTokenWithTTL(userID, deviceID string, tokenVersion int64, ttl time.Duration) (string, error) {
	now := time.Now().UTC()
	if tokenVersion <= 0 {
		tokenVersion = 1
	}
	claims := Claims{
		UserID:       userID,
		DeviceID:     deviceID,
		TokenVersion: tokenVersion,
		RegisteredClaims: jwt.RegisteredClaims{
			Subject:   userID,
			ID:        uuid.NewString(),
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(ttl)),
		},
	}
	tok := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	return tok.SignedString(s.jwtSecret)
}

// ParseAccessToken validates an HS256 JWT and returns its claims.
func (s *Service) ParseAccessToken(tokenString string) (*Claims, error) {
	tok, err := jwt.ParseWithClaims(
		tokenString,
		&Claims{},
		func(t *jwt.Token) (any, error) {
			if t.Method != jwt.SigningMethodHS256 {
				return nil, fmt.Errorf("unexpected signing method: %v", t.Header["alg"])
			}
			return s.jwtSecret, nil
		},
		jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}),
	)
	if err != nil {
		return nil, err
	}
	claims, ok := tok.Claims.(*Claims)
	if !ok || !tok.Valid || claims.UserID == "" || claims.DeviceID == "" {
		return nil, fmt.Errorf("invalid token claims")
	}
	return claims, nil
}

// RequireAuth returns Fiber middleware enforcing JWT validity, active account, device status/version, and inactivity limits.
func (s *Service) RequireAuth(allowQueryToken bool) fiber.Handler {
	return func(c *fiber.Ctx) error {
		tokenStr := extractBearerToken(c.Get("Authorization"))
		if tokenStr == "" && allowQueryToken {
			tokenStr = strings.TrimSpace(c.Query("token"))
		}
		if tokenStr == "" {
			return c.Status(fiber.StatusUnauthorized).JSON(models.ErrorResponse{Error: "missing authentication token"})
		}

		claims, err := s.ParseAccessToken(tokenStr)
		if err != nil {
			return c.Status(fiber.StatusUnauthorized).JSON(models.ErrorResponse{Error: "invalid or expired token"})
		}

		device, err := s.store.GetDevice(c.UserContext(), claims.DeviceID)
		if err != nil {
			if errors.Is(err, storage.ErrNotFound) {
				return c.Status(fiber.StatusUnauthorized).JSON(models.ErrorResponse{Error: "device not found"})
			}
			return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "internal server error"})
		}

		if device.UserID != claims.UserID {
			return c.Status(fiber.StatusUnauthorized).JSON(models.ErrorResponse{Error: "device has been revoked"})
		}

		user, err := s.store.GetUserByID(c.UserContext(), claims.UserID)
		if err != nil {
			if errors.Is(err, storage.ErrNotFound) {
				return c.Status(fiber.StatusUnauthorized).JSON(models.ErrorResponse{Error: "user not found"})
			}
			return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "internal server error"})
		}

		if user.Disabled {
			return c.Status(fiber.StatusForbidden).JSON(models.ErrorResponse{Error: "account is disabled"})
		}

		if device.Revoked {
			return c.Status(fiber.StatusUnauthorized).JSON(models.ErrorResponse{Error: "device has been revoked"})
		}

		if device.TokenVersion != claims.TokenVersion {
			return c.Status(fiber.StatusUnauthorized).JSON(models.ErrorResponse{Error: "device session superseded or revoked"})
		}

		now := time.Now().UTC()
		if strings.EqualFold(device.Platform, "web") && !device.CreatedAt.IsZero() && !now.Before(device.CreatedAt.UTC().Add(WebSessionMaxTTL)) {
			return c.Status(fiber.StatusUnauthorized).JSON(models.ErrorResponse{Error: "web session expired"})
		}

		if !device.LastSeenAt.IsZero() && s.refreshTokenTTL > 0 && now.Sub(device.LastSeenAt) > s.refreshTokenTTL {
			return c.Status(fiber.StatusUnauthorized).JSON(models.ErrorResponse{Error: "session expired due to inactivity"})
		}

		if now.Sub(device.LastSeenAt) > time.Minute {
			_ = s.store.TouchDevice(c.UserContext(), device.ID, now, s.refreshTokenTTL)
		}

		role := user.Role
		if role == "" {
			role = models.RoleUser
		}

		c.Locals(LocalUserID, claims.UserID)
		c.Locals(LocalDeviceID, claims.DeviceID)
		c.Locals(LocalUserRole, role)
		return c.Next()
	}
}

// Register handles POST /api/v1/auth/register.
func (s *Service) Register(c *fiber.Ctx) error {
	if !s.allowPublicRegistration {
		return c.Status(fiber.StatusForbidden).JSON(models.ErrorResponse{
			Error: "public registration is disabled; please contact your administrator",
		})
	}

	var req models.RegisterRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "invalid request body"})
	}

	email, ok := normalizeEmail(req.Email)
	if !ok {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "invalid email address"})
	}
	if strings.TrimSpace(req.AuthVerifier) == "" {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "auth_verifier is required"})
	}
	if strings.TrimSpace(req.KdfSalt) == "" {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "kdf_salt is required"})
	}
	if req.KdfParams.MemoryKiB == 0 || req.KdfParams.Iterations == 0 || req.KdfParams.Parallelism == 0 || req.KdfParams.Parallelism > 255 {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "kdf_params values must be valid and positive"})
	}

	verifierHash, err := HashVerifier(req.AuthVerifier)
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to process credentials"})
	}

	rawRefresh, refreshHash, err := generateRefreshToken()
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to generate refresh token"})
	}

	now := time.Now().UTC()
	userID := uuid.NewString()
	deviceID := uuid.NewString()

	user := models.User{
		ID:                 userID,
		Email:              email,
		DisplayName:        "",
		Role:               models.RoleUser,
		Disabled:           false,
		MustChangePassword: false,
		VerifierHash:       verifierHash,
		KdfSalt:            req.KdfSalt,
		KdfParams:          req.KdfParams,
		SyncCursor:         0,
		CreatedAt:          now,
	}

	device := models.Device{
		ID:           deviceID,
		UserID:       userID,
		Name:         fallbackStr(req.DeviceName, "Unknown Device"),
		Platform:     fallbackStr(req.Platform, "unknown"),
		OSVersion:    strings.TrimSpace(req.OSVersion),
		AppVersion:   strings.TrimSpace(req.AppVersion),
		LastSeenAt:   now,
		CreatedAt:    now,
		Revoked:      false,
		TokenVersion: 1,
	}

	rt := models.RefreshToken{
		ID:        uuid.NewString(),
		UserID:    userID,
		DeviceID:  deviceID,
		TokenHash: refreshHash,
		ExpiresAt: now.Add(s.refreshTokenTTL),
		Revoked:   false,
		CreatedAt: now,
	}

	if err := s.store.CreateUserWithDeviceAndToken(c.UserContext(), user, device, rt); err != nil {
		if errors.Is(err, storage.ErrConflict) {
			return c.Status(fiber.StatusConflict).JSON(models.ErrorResponse{Error: "email already registered"})
		}
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to create user"})
	}

	accessToken, err := s.SignAccessToken(userID, deviceID, device.TokenVersion)
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to sign access token"})
	}

	return c.Status(fiber.StatusCreated).JSON(models.AuthResponse{
		UserID:             userID,
		DeviceID:           deviceID,
		Email:              user.Email,
		DisplayName:        user.DisplayName,
		Role:               user.Role,
		MustChangePassword: user.MustChangePassword,
		KdfSalt:            user.KdfSalt,
		KdfParams:          user.KdfParams,
		AccessToken:        accessToken,
		RefreshToken:       rawRefresh,
		ExpiresIn:          int64(s.accessTokenTTL.Seconds()),
	})
}

// GetKdfParams handles POST /api/v1/auth/kdf-params.
func (s *Service) GetKdfParams(c *fiber.Ctx) error {
	var req models.KdfParamsRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "invalid request body"})
	}

	email, ok := normalizeEmail(req.Email)
	if !ok {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "invalid email address"})
	}

	user, err := s.store.GetUserByEmail(c.UserContext(), email)
	if err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return c.Status(fiber.StatusNotFound).JSON(models.ErrorResponse{Error: "user not found"})
		}
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "internal server error"})
	}

	return c.Status(fiber.StatusOK).JSON(models.KdfParamsResponse{
		KdfSalt:   user.KdfSalt,
		KdfParams: user.KdfParams,
	})
}

// Login handles POST /api/v1/auth/login.
func (s *Service) Login(c *fiber.Ctx) error {
	var req models.LoginRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "invalid request body"})
	}

	email, ok := normalizeEmail(req.Email)
	if !ok || strings.TrimSpace(req.AuthVerifier) == "" {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "email and auth_verifier are required"})
	}

	user, err := s.store.GetUserByEmail(c.UserContext(), email)
	if err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return c.Status(fiber.StatusUnauthorized).JSON(models.ErrorResponse{Error: "invalid credentials"})
		}
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "internal server error"})
	}

	matched, err := VerifyVerifier(req.AuthVerifier, user.VerifierHash)
	if err != nil || !matched {
		return c.Status(fiber.StatusUnauthorized).JSON(models.ErrorResponse{Error: "invalid credentials"})
	}

	if user.Disabled {
		return c.Status(fiber.StatusForbidden).JSON(models.ErrorResponse{Error: "account is disabled"})
	}

	rawRefresh, refreshHash, err := generateRefreshToken()
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to generate refresh token"})
	}

	now := time.Now().UTC()
	deviceID := uuid.NewString()
	device := models.Device{
		ID:           deviceID,
		UserID:       user.ID,
		Name:         fallbackStr(req.DeviceName, "Unknown Device"),
		Platform:     fallbackStr(req.Platform, "unknown"),
		OSVersion:    strings.TrimSpace(req.OSVersion),
		AppVersion:   strings.TrimSpace(req.AppVersion),
		LastSeenAt:   now,
		CreatedAt:    now,
		Revoked:      false,
		TokenVersion: 1,
	}

	accessTTL := s.accessTokenTTL
	rtExpiresAt := now.Add(s.refreshTokenTTL)
	isWeb := strings.EqualFold(device.Platform, "web")
	if isWeb {
		webCap := now.Add(WebSessionMaxTTL)
		if rtExpiresAt.After(webCap) {
			rtExpiresAt = webCap
		}
		if accessTTL > WebSessionMaxTTL {
			accessTTL = WebSessionMaxTTL
		}
	}

	rt := models.RefreshToken{
		ID:        uuid.NewString(),
		UserID:    user.ID,
		DeviceID:  deviceID,
		TokenHash: refreshHash,
		ExpiresAt: rtExpiresAt,
		Revoked:   false,
		CreatedAt: now,
	}

	finalDevice, replaced, err := s.store.UpsertDeviceAndToken(c.UserContext(), device, rt)
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to create session"})
	}
	if replaced && s.onDeviceRevoked != nil {
		s.onDeviceRevoked(user.ID, finalDevice.ID)
	}

	accessToken, err := s.SignAccessTokenWithTTL(user.ID, finalDevice.ID, finalDevice.TokenVersion, accessTTL)
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to sign access token"})
	}

	role := user.Role
	if role == "" {
		role = models.RoleUser
	}

	var sessionExpiresAt *time.Time
	if isWeb {
		setWebSessionCookie(c, rawRefresh, rtExpiresAt)
		exp := rtExpiresAt
		sessionExpiresAt = &exp
	}

	return c.Status(fiber.StatusOK).JSON(models.AuthResponse{
		UserID:             user.ID,
		DeviceID:           finalDevice.ID,
		Email:              user.Email,
		DisplayName:        user.DisplayName,
		Role:               role,
		MustChangePassword: user.MustChangePassword,
		KdfSalt:            user.KdfSalt,
		KdfParams:          user.KdfParams,
		AccessToken:        accessToken,
		RefreshToken:       rawRefresh,
		ExpiresIn:          int64(accessTTL.Seconds()),
		SessionExpiresAt:   sessionExpiresAt,
	})
}

// Refresh handles POST /api/v1/auth/refresh with single-use opaque refresh token rotation.
func (s *Service) Refresh(c *fiber.Ctx) error {
	var req models.RefreshRequest
	if len(bytes.TrimSpace(c.Body())) > 0 {
		if err := c.BodyParser(&req); err != nil {
			return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "invalid request body"})
		}
	}

	rawOld := strings.TrimSpace(req.RefreshToken)
	cookieToken := strings.TrimSpace(c.Cookies(WebSessionCookieName))
	usedCookie := false
	if rawOld == "" && cookieToken != "" {
		rawOld = cookieToken
		usedCookie = true
	}
	if rawOld == "" {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "refresh_token is required"})
	}

	oldHash := hashToken(rawOld)
	newRaw, newHash, err := generateRefreshToken()
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to generate refresh token"})
	}

	now := time.Now().UTC()
	newRT := models.RefreshToken{
		ID:        uuid.NewString(),
		TokenHash: newHash,
		ExpiresAt: now.Add(s.refreshTokenTTL),
		Revoked:   false,
		CreatedAt: now,
	}

	userID, deviceID, tokenVersion, err := s.store.RotateRefreshToken(c.UserContext(), oldHash, newRT, s.refreshTokenTTL)
	if err != nil {
		if usedCookie || cookieToken != "" {
			clearWebSessionCookie(c)
		}
		switch {
		case errors.Is(err, storage.ErrUserDisabled):
			return c.Status(fiber.StatusForbidden).JSON(models.ErrorResponse{Error: "account is disabled"})
		case errors.Is(err, storage.ErrNotFound),
			errors.Is(err, storage.ErrTokenRevoked),
			errors.Is(err, storage.ErrTokenExpired),
			errors.Is(err, storage.ErrDeviceRevoked):
			return c.Status(fiber.StatusUnauthorized).JSON(models.ErrorResponse{Error: "invalid or expired refresh token"})
		default:
			return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "internal server error"})
		}
	}

	accessTTL := s.accessTokenTTL
	var sessionExpiresAt *time.Time
	dev, devErr := s.store.GetDevice(c.UserContext(), deviceID)
	if usedCookie || (devErr == nil && dev != nil && strings.EqualFold(dev.Platform, "web")) {
		exp := now.Add(s.refreshTokenTTL)
		if dev != nil && !dev.CreatedAt.IsZero() {
			hardCap := dev.CreatedAt.UTC().Add(WebSessionMaxTTL)
			if exp.After(hardCap) {
				exp = hardCap
			}
		} else {
			webCap := now.Add(WebSessionMaxTTL)
			if exp.After(webCap) {
				exp = webCap
			}
		}
		remaining := exp.Sub(now)
		if remaining <= 0 {
			clearWebSessionCookie(c)
			return c.Status(fiber.StatusUnauthorized).JSON(models.ErrorResponse{Error: "web session expired"})
		}
		if accessTTL > remaining {
			accessTTL = remaining
		}
		setWebSessionCookie(c, newRaw, exp)
		sessionExpiresAt = &exp
	}

	accessToken, err := s.SignAccessTokenWithTTL(userID, deviceID, tokenVersion, accessTTL)
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to sign access token"})
	}

	return c.Status(fiber.StatusOK).JSON(models.RefreshResponse{
		AccessToken:      accessToken,
		RefreshToken:     newRaw,
		ExpiresIn:        int64(accessTTL.Seconds()),
		SessionExpiresAt: sessionExpiresAt,
	})
}

// GetMe handles GET /api/v1/auth/me.
func (s *Service) GetMe(c *fiber.Ctx) error {
	userID, _ := c.Locals(LocalUserID).(string)
	deviceID, _ := c.Locals(LocalDeviceID).(string)

	user, err := s.store.GetUserByID(c.UserContext(), userID)
	if err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return c.Status(fiber.StatusUnauthorized).JSON(models.ErrorResponse{Error: "user not found"})
		}
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "internal server error"})
	}

	if user.Disabled {
		return c.Status(fiber.StatusForbidden).JSON(models.ErrorResponse{Error: "account is disabled"})
	}

	return c.Status(fiber.StatusOK).JSON(toUserProfileResponse(user, deviceID))
}

// ChangePassword handles POST /api/v1/auth/change-password, rotating the user's KDF/verifier
// and atomically replacing re-encrypted E2EE vault items without LWW conflict rejection.
func (s *Service) ChangePassword(c *fiber.Ctx) error {
	userID, _ := c.Locals(LocalUserID).(string)
	deviceID, _ := c.Locals(LocalDeviceID).(string)

	var req models.ChangePasswordRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "invalid request body"})
	}

	if strings.TrimSpace(req.CurrentAuthVerifier) == "" {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "current_auth_verifier is required"})
	}
	if strings.TrimSpace(req.NewAuthVerifier) == "" {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "new_auth_verifier is required"})
	}
	if strings.TrimSpace(req.NewKdfSalt) == "" {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "new_kdf_salt is required"})
	}
	if req.NewKdfParams.MemoryKiB == 0 || req.NewKdfParams.Iterations == 0 || req.NewKdfParams.Parallelism == 0 || req.NewKdfParams.Parallelism > 255 {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "new_kdf_params values must be valid and positive"})
	}

	now := time.Now().UTC()
	for i := range req.Items {
		item := &req.Items[i]
		item.ID = strings.TrimSpace(item.ID)
		if item.ID == "" {
			return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "item id is required"})
		}
		if !item.ItemType.Valid() {
			return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "invalid item_type"})
		}
		if !item.Deleted {
			if strings.TrimSpace(item.Ciphertext) == "" {
				return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "ciphertext is required for non-deleted items"})
			}
			if strings.TrimSpace(item.Nonce) == "" {
				return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "nonce is required for non-deleted items"})
			}
		}
		if item.Version < 0 {
			return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "version must be non-negative"})
		}
		if item.UpdatedAt.IsZero() {
			item.UpdatedAt = now
		}
	}

	user, err := s.store.GetUserByID(c.UserContext(), userID)
	if err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return c.Status(fiber.StatusUnauthorized).JSON(models.ErrorResponse{Error: "user not found"})
		}
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "internal server error"})
	}

	if user.Disabled {
		return c.Status(fiber.StatusForbidden).JSON(models.ErrorResponse{Error: "account is disabled"})
	}

	matched, err := VerifyVerifier(req.CurrentAuthVerifier, user.VerifierHash)
	if err != nil || !matched {
		return c.Status(fiber.StatusUnauthorized).JSON(models.ErrorResponse{Error: "current password is incorrect"})
	}

	newVerifierHash, err := HashVerifier(req.NewAuthVerifier)
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to process credentials"})
	}

	if err := s.store.UpdateUserPassword(
		c.UserContext(),
		userID,
		newVerifierHash,
		req.NewKdfSalt,
		req.NewKdfParams,
		false,
		false,
		req.Items,
	); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return c.Status(fiber.StatusUnauthorized).JSON(models.ErrorResponse{Error: "user not found"})
		}
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to update password"})
	}

	updated, err := s.store.GetUserByID(c.UserContext(), userID)
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to load updated profile"})
	}

	return c.Status(fiber.StatusOK).JSON(toUserProfileResponse(updated, deviceID))
}

func toUserProfileResponse(user *models.User, deviceID string) models.UserProfileResponse {
	role := user.Role
	if role == "" {
		role = models.RoleUser
	}
	return models.UserProfileResponse{
		ID:                 user.ID,
		Email:              user.Email,
		DisplayName:        user.DisplayName,
		Role:               role,
		Disabled:           user.Disabled,
		MustChangePassword: user.MustChangePassword,
		DeviceID:           deviceID,
		KdfSalt:            user.KdfSalt,
		KdfParams:          user.KdfParams,
		SyncCursor:         user.SyncCursor,
		CreatedAt:          user.CreatedAt,
	}
}

// Logout handles POST /api/v1/auth/logout.
func (s *Service) Logout(c *fiber.Ctx) error {
	userID, _ := c.Locals(LocalUserID).(string)
	deviceID, _ := c.Locals(LocalDeviceID).(string)

	clearWebSessionCookie(c)

	if err := s.store.LogoutDevice(c.UserContext(), userID, deviceID); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return c.SendStatus(fiber.StatusNoContent)
		}
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "internal server error"})
	}

	if s.onDeviceRevoked != nil {
		s.onDeviceRevoked(userID, deviceID)
	}

	return c.SendStatus(fiber.StatusNoContent)
}

// ListDevices handles GET /api/v1/devices.
func (s *Service) ListDevices(c *fiber.Ctx) error {
	userID, _ := c.Locals(LocalUserID).(string)
	currentDeviceID, _ := c.Locals(LocalDeviceID).(string)

	devices, err := s.store.ListDevicesByUser(c.UserContext(), userID)
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to list devices"})
	}

	out := make([]models.DeviceInfo, 0, len(devices))
	for _, d := range devices {
		out = append(out, models.DeviceInfo{
			ID:         d.ID,
			Name:       d.Name,
			Platform:   d.Platform,
			OSVersion:  d.OSVersion,
			AppVersion: d.AppVersion,
			LastSeenAt: d.LastSeenAt,
			CreatedAt:  d.CreatedAt,
			Revoked:    d.Revoked,
			IsCurrent:  d.ID == currentDeviceID,
		})
	}

	return c.Status(fiber.StatusOK).JSON(models.DevicesResponse{Devices: out})
}

// RevokeDevice handles DELETE /api/v1/devices/:id.
func (s *Service) RevokeDevice(c *fiber.Ctx) error {
	userID, _ := c.Locals(LocalUserID).(string)
	targetID := strings.TrimSpace(c.Params("id"))
	if targetID == "" {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "device id is required"})
	}

	if err := s.store.RevokeDevice(c.UserContext(), userID, targetID); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return c.Status(fiber.StatusNotFound).JSON(models.ErrorResponse{Error: "device not found"})
		}
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to revoke device"})
	}

	if s.onDeviceRevoked != nil {
		s.onDeviceRevoked(userID, targetID)
	}

	return c.SendStatus(fiber.StatusNoContent)
}

// DeleteDevice handles DELETE /api/v1/devices/:id/permanent.
func (s *Service) DeleteDevice(c *fiber.Ctx) error {
	userID, _ := c.Locals(LocalUserID).(string)
	targetID := strings.TrimSpace(c.Params("id"))
	if targetID == "" {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "device id is required"})
	}

	if err := s.store.DeleteDevice(c.UserContext(), userID, targetID); err != nil {
		switch {
		case errors.Is(err, storage.ErrNotFound):
			return c.Status(fiber.StatusNotFound).JSON(models.ErrorResponse{Error: "device not found"})
		case errors.Is(err, storage.ErrDeviceNotRevoked):
			return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "device must be revoked before deleting"})
		default:
			return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to delete device"})
		}
	}

	return c.SendStatus(fiber.StatusNoContent)
}

func isHTTPSRequest(c *fiber.Ctx) bool {
	return c.Protocol() == "https" || strings.EqualFold(c.Get("X-Forwarded-Proto"), "https")
}

func setWebSessionCookie(c *fiber.Ctx, rawToken string, expiresAt time.Time) {
	maxAge := int(time.Until(expiresAt).Seconds())
	maxCap := int(WebSessionMaxTTL.Seconds())
	if maxAge < 0 {
		maxAge = 0
	} else if maxAge > maxCap {
		maxAge = maxCap
	}
	c.Cookie(&fiber.Cookie{
		Name:     WebSessionCookieName,
		Value:    rawToken,
		Path:     "/",
		Expires:  expiresAt.UTC(),
		MaxAge:   maxAge,
		HTTPOnly: true,
		Secure:   isHTTPSRequest(c),
		SameSite: fiber.CookieSameSiteLaxMode,
	})
}

func clearWebSessionCookie(c *fiber.Ctx) {
	c.Cookie(&fiber.Cookie{
		Name:     WebSessionCookieName,
		Value:    "",
		Path:     "/",
		Expires:  time.Unix(0, 0).UTC(),
		MaxAge:   -1,
		HTTPOnly: true,
		Secure:   isHTTPSRequest(c),
		SameSite: fiber.CookieSameSiteLaxMode,
	})
}

func generateRefreshToken() (raw string, hash string, err error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", "", err
	}
	raw = base64.RawURLEncoding.EncodeToString(buf)
	return raw, hashToken(raw), nil
}

func hashToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func extractBearerToken(header string) string {
	if header == "" {
		return ""
	}
	parts := strings.SplitN(strings.TrimSpace(header), " ", 2)
	if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") {
		return ""
	}
	return strings.TrimSpace(parts[1])
}

func normalizeEmail(raw string) (string, bool) {
	trimmed := strings.TrimSpace(strings.ToLower(raw))
	if trimmed == "" || strings.ContainsAny(trimmed, " \t\r\n<>") {
		return "", false
	}
	addr, err := mail.ParseAddress(trimmed)
	if err != nil || addr.Address != trimmed {
		return "", false
	}
	atIdx := strings.IndexByte(trimmed, '@')
	if atIdx <= 0 || atIdx >= len(trimmed)-1 {
		return "", false
	}
	return trimmed, true
}

func fallbackStr(val, def string) string {
	if trimmed := strings.TrimSpace(val); trimmed != "" {
		return trimmed
	}
	return def
}
