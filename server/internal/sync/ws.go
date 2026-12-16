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

type connState struct {
	wmu    *sync.Mutex
	closed bool
}

// Hub tracks active WebSocket connections keyed by userID -> deviceID -> *websocket.Conn.
type Hub struct {
	mu         sync.RWMutex
	conns      map[string]map[string]*websocket.Conn
	states     map[*websocket.Conn]*connState
	onActivity func(deviceID string)
}

// NewHub constructs an empty WebSocket Hub.
func NewHub() *Hub {
	return &Hub{
		conns:  make(map[string]map[string]*websocket.Conn),
		states: make(map[*websocket.Conn]*connState),
	}
}

// SetActivityHook sets a callback invoked (throttled) when an active WebSocket connection shows heartbeat activity.
func (h *Hub) SetActivityHook(fn func(deviceID string)) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.onActivity = fn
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
func (h *Hub) Register(userID, deviceID string, conn *websocket.Conn) *connState {
	cs := &connState{wmu: &sync.Mutex{}}

	h.mu.Lock()
	userConns, ok := h.conns[userID]
	if !ok {
		userConns = make(map[string]*websocket.Conn)
		h.conns[userID] = userConns
	}
	var oldConn *websocket.Conn
	var oldState *connState
	if prev, exists := userConns[deviceID]; exists && prev != conn {
		oldConn = prev
		oldState = h.states[prev]
		delete(h.states, prev)
	}
	userConns[deviceID] = conn
	h.states[conn] = cs
	h.mu.Unlock()

	if oldConn != nil {
		closeConnSafely(oldConn, oldState)
	}
	return cs
}

// Unregister removes conn only if it is still the registered connection for (userID, deviceID).
func (h *Hub) Unregister(userID, deviceID string, conn *websocket.Conn) {
	h.mu.Lock()
	defer h.mu.Unlock()

	userConns, ok := h.conns[userID]
	if !ok {
		delete(h.states, conn)
		return
	}
	if cur, exists := userConns[deviceID]; exists && cur == conn {
		delete(userConns, deviceID)
		if len(userConns) == 0 {
			delete(h.conns, userID)
		}
	}
	delete(h.states, conn)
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
	cs := h.states[conn]
	delete(userConns, deviceID)
	if len(userConns) == 0 {
		delete(h.conns, userID)
	}
	delete(h.states, conn)
	h.mu.Unlock()

	closeConnRevoked(conn, cs, "device_revoked")
}

// CloseUser immediately closes all active WebSocket connections for userID.
func (h *Hub) CloseUser(userID string) {
	type entry struct {
		conn *websocket.Conn
		cs   *connState
	}

	h.mu.Lock()
	userConns, ok := h.conns[userID]
	if !ok {
		h.mu.Unlock()
		return
	}
	entries := make([]entry, 0, len(userConns))
	for _, conn := range userConns {
		entries = append(entries, entry{conn: conn, cs: h.states[conn]})
		delete(h.states, conn)
	}
	delete(h.conns, userID)
	h.mu.Unlock()

	for _, e := range entries {
		closeConnRevoked(e.conn, e.cs, "account_revoked")
	}
}

// BroadcastSyncAvailable notifies all other online devices of userID that new sync data is available.
func (h *Hub) BroadcastSyncAvailable(userID, fromDeviceID string, serverCursor int64) {
	type target struct {
		deviceID string
		conn     *websocket.Conn
		cs       *connState
	}

	h.mu.RLock()
	userConns := h.conns[userID]
	targets := make([]target, 0, len(userConns))
	for dID, conn := range userConns {
		if dID == fromDeviceID {
			continue
		}
		if cs := h.states[conn]; cs != nil {
			targets = append(targets, target{deviceID: dID, conn: conn, cs: cs})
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
		t.cs.wmu.Lock()
		if t.cs.closed {
			t.cs.wmu.Unlock()
			continue
		}
		_ = t.conn.SetWriteDeadline(time.Now().Add(wsWriteWait))
		err := t.conn.WriteJSON(msg)
		if err != nil {
			t.cs.closed = true
			_ = t.conn.Close()
		}
		t.cs.wmu.Unlock()
		if err != nil {
			h.Unregister(userID, t.deviceID, t.conn)
		}
	}
}

// CloseAll gracefully closes all active WebSocket connections during server shutdown.
func (h *Hub) CloseAll() {
	type entry struct {
		conn *websocket.Conn
		cs   *connState
	}

	h.mu.Lock()
	all := make([]entry, 0, len(h.states))
	for conn, cs := range h.states {
		all = append(all, entry{conn: conn, cs: cs})
	}
	h.conns = make(map[string]map[string]*websocket.Conn)
	h.states = make(map[*websocket.Conn]*connState)
	h.mu.Unlock()

	for _, e := range all {
		closeConnSafely(e.conn, e.cs)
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

		cs := h.Register(userID, deviceID, c)
		stopPing := make(chan struct{})
		pingDone := make(chan struct{})

		defer func() {
			close(stopPing)
			<-pingDone
			h.Unregister(userID, deviceID, c)
			cs.wmu.Lock()
			if !cs.closed {
				cs.closed = true
				_ = c.Close()
			}
			cs.wmu.Unlock()
		}()

		lastActivityTouch := time.Now().UTC()
		_ = c.SetReadDeadline(time.Now().Add(wsPongWait))
		c.SetPongHandler(func(string) error {
			now := time.Now().UTC()
			if now.Sub(lastActivityTouch) >= 10*time.Minute {
				lastActivityTouch = now
				h.mu.RLock()
				hook := h.onActivity
				h.mu.RUnlock()
				if hook != nil {
					go hook(deviceID)
				}
			}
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
					cs.wmu.Lock()
					if cs.closed {
						cs.wmu.Unlock()
						return
					}
					deadline := time.Now().Add(wsWriteWait)
					err := c.WriteControl(websocket.PingMessage, nil, deadline)
					cs.wmu.Unlock()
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

func closeConnSafely(conn *websocket.Conn, cs *connState) {
	if conn == nil {
		return
	}
	if cs != nil {
		cs.wmu.Lock()
		defer cs.wmu.Unlock()
		if cs.closed {
			return
		}
		cs.closed = true
	}
	_ = conn.WriteControl(
		websocket.CloseMessage,
		websocket.FormatCloseMessage(websocket.CloseNormalClosure, "session closed"),
		time.Now().Add(time.Second),
	)
	_ = conn.Close()
}

func closeConnRevoked(conn *websocket.Conn, cs *connState, reason string) {
	if conn == nil {
		return
	}
	if cs != nil {
		cs.wmu.Lock()
		defer cs.wmu.Unlock()
		if cs.closed {
			return
		}
		cs.closed = true
	}
	deadline := time.Now().Add(time.Second)
	_ = conn.SetWriteDeadline(deadline)
	_ = conn.WriteJSON(models.WsSessionRevokedMessage{
		Type:   "session_revoked",
		Reason: reason,
	})
	_ = conn.WriteControl(
		websocket.CloseMessage,
		websocket.FormatCloseMessage(4001, reason),
		time.Now().Add(time.Second),
	)
	_ = conn.Close()
}
