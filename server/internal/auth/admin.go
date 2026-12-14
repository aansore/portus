package auth

import (
	"errors"
	"strings"
	"time"

	"github.com/aansore/portus/server/internal/models"
	"github.com/aansore/portus/server/internal/storage"
	"github.com/gofiber/fiber/v2"
	"github.com/google/uuid"
)

// RequireAdmin returns Fiber middleware that restricts access to active admin users.
func (s *Service) RequireAdmin() fiber.Handler {
	return func(c *fiber.Ctx) error {
		role, _ := c.Locals(LocalUserRole).(string)
		if role != models.RoleAdmin {
			return c.Status(fiber.StatusForbidden).JSON(models.ErrorResponse{Error: "admin access required"})
		}
		return c.Next()
	}
}

// AdminListUsers handles GET /api/v1/admin/users.
func (s *Service) AdminListUsers(c *fiber.Ctx) error {
	users, err := s.store.ListUsers(c.UserContext())
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to list users"})
	}
	if users == nil {
		users = make([]models.AdminUserSummary, 0)
	}
	return c.Status(fiber.StatusOK).JSON(models.AdminUsersResponse{Users: users})
}

// AdminCreateUser handles POST /api/v1/admin/users.
func (s *Service) AdminCreateUser(c *fiber.Ctx) error {
	var req models.AdminCreateUserRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "invalid request body"})
	}

	email, ok := normalizeEmail(req.Email)
	if !ok {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "invalid email address"})
	}

	role := models.RoleUser
	if rawRole := strings.TrimSpace(strings.ToLower(req.Role)); rawRole != "" {
		if rawRole != models.RoleAdmin && rawRole != models.RoleUser {
			return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "role must be admin or user"})
		}
		role = rawRole
	}

	verifierHash, kdfSalt, kdfParams, errMsg, statusCode := s.resolveCredentials(req.Password, req.AuthVerifier, req.KdfSalt, req.KdfParams)
	if errMsg != "" {
		return c.Status(statusCode).JSON(models.ErrorResponse{Error: errMsg})
	}

	mustChange := true
	if req.MustChangePassword != nil {
		mustChange = *req.MustChangePassword
	}

	now := time.Now().UTC()
	user := models.User{
		ID:                 uuid.NewString(),
		Email:              email,
		DisplayName:        strings.TrimSpace(req.DisplayName),
		Role:               role,
		Disabled:           false,
		MustChangePassword: mustChange,
		VerifierHash:       verifierHash,
		KdfSalt:            kdfSalt,
		KdfParams:          kdfParams,
		SyncCursor:         0,
		CreatedAt:          now,
	}

	if err := s.store.CreateUser(c.UserContext(), user); err != nil {
		if errors.Is(err, storage.ErrConflict) {
			return c.Status(fiber.StatusConflict).JSON(models.ErrorResponse{Error: "email already registered"})
		}
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to create user"})
	}

	return c.Status(fiber.StatusCreated).JSON(models.AdminUserSummary{
		ID:                 user.ID,
		Email:              user.Email,
		DisplayName:        user.DisplayName,
		Role:               user.Role,
		Disabled:           user.Disabled,
		MustChangePassword: user.MustChangePassword,
		DeviceCount:        0,
		SyncCursor:         user.SyncCursor,
		CreatedAt:          user.CreatedAt,
	})
}

// AdminUpdateUser handles PATCH /api/v1/admin/users/:id.
func (s *Service) AdminUpdateUser(c *fiber.Ctx) error {
	targetID := extractUserIDParam(c)
	if targetID == "" {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "user id is required"})
	}

	var req models.AdminUpdateUserRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "invalid request body"})
	}

	var displayNamePtr *string
	if req.DisplayName != nil {
		trimmed := strings.TrimSpace(*req.DisplayName)
		displayNamePtr = &trimmed
	}

	var rolePtr *string
	if req.Role != nil {
		normalizedRole := strings.TrimSpace(strings.ToLower(*req.Role))
		if normalizedRole != models.RoleAdmin && normalizedRole != models.RoleUser {
			return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "role must be admin or user"})
		}
		rolePtr = &normalizedRole
	}

	target, err := s.store.GetUserByID(c.UserContext(), targetID)
	if err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return c.Status(fiber.StatusNotFound).JSON(models.ErrorResponse{Error: "user not found"})
		}
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "internal server error"})
	}

	if target.Role == models.RoleAdmin && !target.Disabled {
		demoting := rolePtr != nil && *rolePtr != models.RoleAdmin
		disabling := req.Disabled != nil && *req.Disabled
		if demoting || disabling {
			adminCount, err := s.store.CountAdmins(c.UserContext())
			if err != nil {
				return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "internal server error"})
			}
			if adminCount <= 1 {
				return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "cannot disable or demote the last active admin"})
			}
		}
	}

	updated, err := s.store.UpdateUser(c.UserContext(), targetID, displayNamePtr, rolePtr, req.Disabled)
	if err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return c.Status(fiber.StatusNotFound).JSON(models.ErrorResponse{Error: "user not found"})
		}
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to update user"})
	}

	if req.Disabled != nil && *req.Disabled {
		if err := s.store.RevokeAllUserDevices(c.UserContext(), targetID); err != nil {
			return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to revoke user devices"})
		}
		if s.onUserRevoked != nil {
			s.onUserRevoked(targetID)
		}
	}

	deviceCount, err := s.countActiveDevices(c, updated.ID)
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to count user devices"})
	}

	return c.Status(fiber.StatusOK).JSON(toAdminUserSummary(updated, deviceCount))
}

// AdminResetUserPassword handles POST /api/v1/admin/users/:id/reset-password.
func (s *Service) AdminResetUserPassword(c *fiber.Ctx) error {
	targetID := extractUserIDParam(c)
	if targetID == "" {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "user id is required"})
	}

	var req models.AdminResetPasswordRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "invalid request body"})
	}

	if _, err := s.store.GetUserByID(c.UserContext(), targetID); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return c.Status(fiber.StatusNotFound).JSON(models.ErrorResponse{Error: "user not found"})
		}
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "internal server error"})
	}

	verifierHash, kdfSalt, kdfParams, errMsg, statusCode := s.resolveCredentials(req.Password, req.AuthVerifier, req.KdfSalt, req.KdfParams)
	if errMsg != "" {
		return c.Status(statusCode).JSON(models.ErrorResponse{Error: errMsg})
	}

	mustChange := true
	if req.MustChangePassword != nil {
		mustChange = *req.MustChangePassword
	}

	if err := s.store.UpdateUserPassword(
		c.UserContext(),
		targetID,
		verifierHash,
		kdfSalt,
		kdfParams,
		mustChange,
		req.ClearVault,
		nil,
	); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return c.Status(fiber.StatusNotFound).JSON(models.ErrorResponse{Error: "user not found"})
		}
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to reset user password"})
	}

	if err := s.store.RevokeAllUserDevices(c.UserContext(), targetID); err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to revoke user devices"})
	}
	if s.onUserRevoked != nil {
		s.onUserRevoked(targetID)
	}

	updated, err := s.store.GetUserByID(c.UserContext(), targetID)
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to load updated user"})
	}

	return c.Status(fiber.StatusOK).JSON(toAdminUserSummary(updated, 0))
}

// AdminDeleteUser handles DELETE /api/v1/admin/users/:id.
func (s *Service) AdminDeleteUser(c *fiber.Ctx) error {
	targetID := extractUserIDParam(c)
	if targetID == "" {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "user id is required"})
	}

	actorID, _ := c.Locals(LocalUserID).(string)
	if targetID == actorID {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "cannot delete your own account"})
	}

	target, err := s.store.GetUserByID(c.UserContext(), targetID)
	if err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return c.Status(fiber.StatusNotFound).JSON(models.ErrorResponse{Error: "user not found"})
		}
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "internal server error"})
	}

	if target.Role == models.RoleAdmin && !target.Disabled {
		adminCount, err := s.store.CountAdmins(c.UserContext())
		if err != nil {
			return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "internal server error"})
		}
		if adminCount <= 1 {
			return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "cannot delete the last active admin"})
		}
	}

	if err := s.store.DeleteUser(c.UserContext(), targetID); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return c.Status(fiber.StatusNotFound).JSON(models.ErrorResponse{Error: "user not found"})
		}
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to delete user"})
	}

	if s.onUserRevoked != nil {
		s.onUserRevoked(targetID)
	}

	return c.SendStatus(fiber.StatusNoContent)
}

// AdminListUserDevices handles GET /api/v1/admin/users/:id/devices.
func (s *Service) AdminListUserDevices(c *fiber.Ctx) error {
	targetID := extractUserIDParam(c)
	if targetID == "" {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "user id is required"})
	}

	if _, err := s.store.GetUserByID(c.UserContext(), targetID); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return c.Status(fiber.StatusNotFound).JSON(models.ErrorResponse{Error: "user not found"})
		}
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "internal server error"})
	}

	devices, err := s.store.ListDevicesByUser(c.UserContext(), targetID)
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to list devices"})
	}

	currentUserID, _ := c.Locals(LocalUserID).(string)
	currentDeviceID, _ := c.Locals(LocalDeviceID).(string)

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
			IsCurrent:  targetID == currentUserID && d.ID == currentDeviceID,
		})
	}

	return c.Status(fiber.StatusOK).JSON(models.DevicesResponse{Devices: out})
}

// AdminRevokeUserDevice handles DELETE /api/v1/admin/users/:id/devices/:deviceId.
func (s *Service) AdminRevokeUserDevice(c *fiber.Ctx) error {
	targetID := extractUserIDParam(c)
	deviceID := extractDeviceIDParam(c)
	if targetID == "" || deviceID == "" {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "user id and device id are required"})
	}

	if err := s.store.RevokeDevice(c.UserContext(), targetID, deviceID); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return c.Status(fiber.StatusNotFound).JSON(models.ErrorResponse{Error: "device not found"})
		}
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to revoke device"})
	}

	if s.onDeviceRevoked != nil {
		s.onDeviceRevoked(targetID, deviceID)
	}

	return c.SendStatus(fiber.StatusNoContent)
}

// AdminDeleteUserDevice handles DELETE /api/v1/admin/users/:id/devices/:deviceId/permanent.
func (s *Service) AdminDeleteUserDevice(c *fiber.Ctx) error {
	targetID := extractUserIDParam(c)
	deviceID := extractDeviceIDParam(c)
	if targetID == "" || deviceID == "" {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "user id and device id are required"})
	}

	if err := s.store.DeleteDevice(c.UserContext(), targetID, deviceID); err != nil {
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

func (s *Service) resolveCredentials(password, authVerifier, kdfSalt string, kdfParams *models.KdfParams) (verifierHash string, outSalt string, outParams models.KdfParams, errMsg string, statusCode int) {
	if strings.TrimSpace(authVerifier) != "" {
		if strings.TrimSpace(kdfSalt) == "" {
			return "", "", models.KdfParams{}, "kdf_salt is required with auth_verifier", fiber.StatusBadRequest
		}
		if kdfParams == nil || kdfParams.MemoryKiB == 0 || kdfParams.Iterations == 0 || kdfParams.Parallelism == 0 || kdfParams.Parallelism > 255 {
			return "", "", models.KdfParams{}, "kdf_params values must be valid and positive", fiber.StatusBadRequest
		}
		hash, err := HashVerifier(authVerifier)
		if err != nil {
			return "", "", models.KdfParams{}, "failed to process credentials", fiber.StatusInternalServerError
		}
		return hash, kdfSalt, *kdfParams, "", 0
	}

	if password == "" {
		return "", "", models.KdfParams{}, "password or auth_verifier is required", fiber.StatusBadRequest
	}

	saltBytes, encodedSalt, err := GenerateKdfSalt()
	if err != nil {
		return "", "", models.KdfParams{}, "failed to generate salt", fiber.StatusInternalServerError
	}
	params := DefaultKdfParams()
	verifier, err := DeriveAuthVerifier(password, saltBytes, params)
	if err != nil {
		return "", "", models.KdfParams{}, "failed to derive credentials", fiber.StatusInternalServerError
	}
	hash, err := HashVerifier(verifier)
	if err != nil {
		return "", "", models.KdfParams{}, "failed to process credentials", fiber.StatusInternalServerError
	}
	return hash, encodedSalt, params, "", 0
}

func (s *Service) countActiveDevices(c *fiber.Ctx, userID string) (int, error) {
	devices, err := s.store.ListDevicesByUser(c.UserContext(), userID)
	if err != nil {
		return 0, err
	}
	count := 0
	for _, d := range devices {
		if !d.Revoked {
			count++
		}
	}
	return count, nil
}

func toAdminUserSummary(u *models.User, deviceCount int) models.AdminUserSummary {
	role := u.Role
	if role == "" {
		role = models.RoleUser
	}
	return models.AdminUserSummary{
		ID:                 u.ID,
		Email:              u.Email,
		DisplayName:        u.DisplayName,
		Role:               role,
		Disabled:           u.Disabled,
		MustChangePassword: u.MustChangePassword,
		DeviceCount:        deviceCount,
		SyncCursor:         u.SyncCursor,
		CreatedAt:          u.CreatedAt,
	}
}

func extractUserIDParam(c *fiber.Ctx) string {
	for _, key := range []string{"id", "userId", "user_id"} {
		if v := strings.TrimSpace(c.Params(key)); v != "" {
			return v
		}
	}
	return ""
}

func extractDeviceIDParam(c *fiber.Ctx) string {
	for _, key := range []string{"deviceId", "device_id"} {
		if v := strings.TrimSpace(c.Params(key)); v != "" {
			return v
		}
	}
	return ""
}
