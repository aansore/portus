package sync

import (
	"errors"
	"strconv"
	"strings"

	"github.com/aansore/portus/server/internal/auth"
	"github.com/aansore/portus/server/internal/models"
	"github.com/aansore/portus/server/internal/storage"
	"github.com/gofiber/fiber/v2"
)

const (
	defaultPullLimit = 100
	maxPullLimit     = 500
)

// Service handles E2EE sync push/pull endpoints and triggers WebSocket notifications.
type Service struct {
	store storage.Store
	hub   *Hub
}

// NewService constructs a sync Service.
func NewService(store storage.Store, hub *Hub) *Service {
	return &Service{
		store: store,
		hub:   hub,
	}
}

// Push handles POST /api/v1/sync/push with atomic LWW resolution and WS fanout.
func (s *Service) Push(c *fiber.Ctx) error {
	userID, _ := c.Locals(auth.LocalUserID).(string)
	deviceID, _ := c.Locals(auth.LocalDeviceID).(string)

	var req models.SyncPushRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "invalid request body"})
	}

	if req.Items == nil {
		req.Items = make([]models.SyncPushItem, 0)
	}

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
			return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "updated_at is required"})
		}
	}

	resp, err := s.store.PushSyncItems(c.UserContext(), userID, req.Items)
	if err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return c.Status(fiber.StatusUnauthorized).JSON(models.ErrorResponse{Error: "user not found"})
		}
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to push sync items"})
	}

	if len(resp.Accepted) > 0 && s.hub != nil {
		s.hub.BroadcastSyncAvailable(userID, deviceID, resp.ServerCursor)
	}

	return c.Status(fiber.StatusOK).JSON(resp)
}

// Pull handles GET /api/v1/sync/pull?since=<int>&limit=<int>.
func (s *Service) Pull(c *fiber.Ctx) error {
	userID, _ := c.Locals(auth.LocalUserID).(string)

	var since int64
	if rawSince := strings.TrimSpace(c.Query("since")); rawSince != "" {
		v, err := strconv.ParseInt(rawSince, 10, 64)
		if err != nil || v < 0 {
			return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "since must be a non-negative integer"})
		}
		since = v
	}

	limit := defaultPullLimit
	if rawLimit := strings.TrimSpace(c.Query("limit")); rawLimit != "" {
		v, err := strconv.Atoi(rawLimit)
		if err != nil || v <= 0 {
			return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "limit must be a positive integer"})
		}
		if v > maxPullLimit {
			v = maxPullLimit
		}
		limit = v
	}

	resp, err := s.store.PullSyncItems(c.UserContext(), userID, since, limit)
	if err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return c.Status(fiber.StatusUnauthorized).JSON(models.ErrorResponse{Error: "user not found"})
		}
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to pull sync items"})
	}

	return c.Status(fiber.StatusOK).JSON(resp)
}
