package sync

import (
	"sync"
	"time"

	"github.com/aansore/portus/server/internal/auth"
	"github.com/aansore/portus/server/internal/models"
	"github.com/gofiber/contrib/websocket"
	"github.com/gofiber/fiber/v2"
)

const (
	wsWriteWait  = 5 * time.Second
	wsPongWait   = 90 * time.Second
	wsPingPeriod = 30 * time.Second
)

// Hub tracks active WebSocket connections keyed by userID -> deviceID -> *websocket.Conn.
type Hub struct {
	mu      sync.RWMutex
	conns   map[string]map[string]*websocket.Conn
	writeMu map[*websocket.Conn]*sync.Mutex
}

// NewHub constructs an empty WebSocket Hub.
func NewHub() *Hub {
	return &Hub{
		conns:   make(map[string]map[string]*websocket.Conn),
		writeMu: make(map[*websocket.Conn]*sync.Mutex),
	}
}

// UpgradeRequired ensures the incoming request is a WebSocket upgrade request.
func UpgradeRequired() fiber.Handler {
	return func(c *fiber.Ctx) error {
		if websocket.IsWebSocketUpgrade(c) {
			return c.Next()
		}
		return fiber.ErrUpgradeRequired
	}
}

// Register adds or replaces the active connection for a user's device.
func (h *Hub) Register(userID, deviceID string, conn *websocket.Conn) *sync.Mutex {
	wmu := &sync.Mutex{}

	h.mu.Lock()
	userConns, ok := h.conns[userID]
	if !ok {
		userConns = make(map[string]*websocket.Conn)
		h.conns[userID] = userConns
	}
	var oldConn *websocket.Conn
	var oldMu *sync.Mutex
	if prev, exists := userConns[deviceID]; exists && prev != conn {
		oldConn = prev
		oldMu = h.writeMu[prev]
		delete(h.writeMu, prev)
	}
	userConns[deviceID] = conn
	h.writeMu[conn] = wmu
	h.mu.Unlock()

	if oldConn != nil {
		closeConnSafely(oldConn, oldMu)
	}
	return wmu
}

// Unregister removes conn only if it is still the registered connection for (userID, deviceID).
func (h *Hub) Unregister(userID, deviceID string, conn *websocket.Conn) {
	h.mu.Lock()
	defer h.mu.Unlock()

	userConns, ok := h.conns[userID]
	if !ok {
		delete(h.writeMu, conn)
		return
	}
	if cur, exists := userConns[deviceID]; exists && cur == conn {
		delete(userConns, deviceID)
		if len(userConns) == 0 {
			delete(h.conns, userID)
		}
	}
	delete(h.writeMu, conn)
}

// CloseDevice immediately closes any active WebSocket session for a revoked or logged-out device.
func (h *Hub) CloseDevice(userID, deviceID string) {
	h.mu.Lock()
	userConns, ok := h.conns[userID]
	if !ok {
		h.mu.Unlock()
		return
	}
	conn, exists := userConns[deviceID]
	if !exists {
		h.mu.Unlock()
		return
	}
	wmu := h.writeMu[conn]
	delete(userConns, deviceID)
	if len(userConns) == 0 {
		delete(h.conns, userID)
	}
	delete(h.writeMu, conn)
	h.mu.Unlock()

	closeConnSafely(conn, wmu)
}

// CloseUser immediately closes all active WebSocket connections for userID.
func (h *Hub) CloseUser(userID string) {
	type entry struct {
		conn *websocket.Conn
		wmu  *sync.Mutex
	}

	h.mu.Lock()
	userConns, ok := h.conns[userID]
	if !ok {
		h.mu.Unlock()
		return
	}
	entries := make([]entry, 0, len(userConns))
	for _, conn := range userConns {
		entries = append(entries, entry{conn: conn, wmu: h.writeMu[conn]})
		delete(h.writeMu, conn)
	}
	delete(h.conns, userID)
	h.mu.Unlock()

	for _, e := range entries {
		closeConnSafely(e.conn, e.wmu)
	}
}

// BroadcastSyncAvailable notifies all other online devices of userID that new sync data is available.
func (h *Hub) BroadcastSyncAvailable(userID, fromDeviceID string, serverCursor int64) {
	type target struct {
		deviceID string
		conn     *websocket.Conn
		wmu      *sync.Mutex
	}

	h.mu.RLock()
	userConns := h.conns[userID]
	targets := make([]target, 0, len(userConns))
	for dID, conn := range userConns {
		if dID == fromDeviceID {
			continue
		}
		if wmu := h.writeMu[conn]; wmu != nil {
			targets = append(targets, target{deviceID: dID, conn: conn, wmu: wmu})
		}
	}
	h.mu.RUnlock()

	if len(targets) == 0 {
		return
	}

	msg := models.WsSyncAvailableMessage{
		Type:         "sync_available",
		ServerCursor: serverCursor,
		FromDeviceID: fromDeviceID,
	}

	for _, t := range targets {
		t.wmu.Lock()
		_ = t.conn.SetWriteDeadline(time.Now().Add(wsWriteWait))
		err := t.conn.WriteJSON(msg)
		t.wmu.Unlock()
		if err != nil {
			h.Unregister(userID, t.deviceID, t.conn)
			_ = t.conn.Close()
		}
	}
}

// CloseAll gracefully closes all active WebSocket connections during server shutdown.
func (h *Hub) CloseAll() {
	type entry struct {
		conn *websocket.Conn
		wmu  *sync.Mutex
	}

	h.mu.Lock()
	all := make([]entry, 0, len(h.writeMu))
	for conn, wmu := range h.writeMu {
		all = append(all, entry{conn: conn, wmu: wmu})
	}
	h.conns = make(map[string]map[string]*websocket.Conn)
	h.writeMu = make(map[*websocket.Conn]*sync.Mutex)
	h.mu.Unlock()

	for _, e := range all {
		closeConnSafely(e.conn, e.wmu)
	}
}

// HandleWS returns the Fiber WebSocket handler for GET /api/v1/sync/ws.
func (h *Hub) HandleWS() fiber.Handler {
	return websocket.New(func(c *websocket.Conn) {
		userID, _ := c.Locals(auth.LocalUserID).(string)
		deviceID, _ := c.Locals(auth.LocalDeviceID).(string)
		if userID == "" || deviceID == "" {
			_ = c.Close()
			return
		}

		wmu := h.Register(userID, deviceID, c)
		stopPing := make(chan struct{})
		pingDone := make(chan struct{})

		defer func() {
			close(stopPing)
			<-pingDone
			h.Unregister(userID, deviceID, c)
			wmu.Lock()
			_ = c.Close()
			wmu.Unlock()
		}()

		_ = c.SetReadDeadline(time.Now().Add(wsPongWait))
		c.SetPongHandler(func(string) error {
			return c.SetReadDeadline(time.Now().Add(wsPongWait))
		})

		go func() {
			defer close(pingDone)
			ticker := time.NewTicker(wsPingPeriod)
			defer ticker.Stop()

			for {
				select {
				case <-stopPing:
					return
				case <-ticker.C:
					wmu.Lock()
					deadline := time.Now().Add(wsWriteWait)
					err := c.WriteControl(websocket.PingMessage, nil, deadline)
					wmu.Unlock()
					if err != nil {
						return
					}
				}
			}
		}()

		for {
			if _, _, err := c.ReadMessage(); err != nil {
				break
			}
		}
	})
}

func closeConnSafely(conn *websocket.Conn, wmu *sync.Mutex) {
	if conn == nil {
		return
	}
	if wmu != nil {
		wmu.Lock()
		defer wmu.Unlock()
	}
	_ = conn.WriteControl(
		websocket.CloseMessage,
		websocket.FormatCloseMessage(websocket.CloseNormalClosure, "session closed"),
		time.Now().Add(time.Second),
	)
	_ = conn.Close()
}
