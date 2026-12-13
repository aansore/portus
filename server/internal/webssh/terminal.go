package webssh

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gofiber/contrib/websocket"
	"github.com/gofiber/fiber/v2"
	"github.com/google/uuid"
	"golang.org/x/crypto/ssh"
)

const (
	wsWriteWait  = 5 * time.Second
	wsPongWait   = 90 * time.Second
	wsPingPeriod = 30 * time.Second
	termReadBuf  = 32 * 1024
)

type wsInboundMsg struct {
	Type   string     `json:"type"`
	Target *SSHTarget `json:"target,omitempty"`
	Cols   uint16     `json:"cols,omitempty"`
	Rows   uint16     `json:"rows,omitempty"`
	Data   string     `json:"data,omitempty"`
}

type wsOutboundMsg struct {
	Type       string `json:"type"`
	Status     string `json:"status,omitempty"`
	Message    string `json:"message,omitempty"`
	DataBase64 string `json:"dataBase64,omitempty"`
}

// HandleTerminalWS returns a Fiber WebSocket handler bridging an interactive SSH PTY session.
// It expects to be mounted behind RequireAuth(true) and UpgradeRequired().
func (m *Manager) HandleTerminalWS() fiber.Handler {
	return websocket.New(func(c *websocket.Conn) {
		userID, deviceID, ok := authWSIdentity(c)
		if !ok {
			_ = c.Close()
			return
		}

		var writeMu sync.Mutex
		var wsClosed atomic.Bool

		writeJSON := func(msg wsOutboundMsg) error {
			writeMu.Lock()
			defer writeMu.Unlock()
			if wsClosed.Load() {
				return errors.New("websocket closed")
			}
			_ = c.SetWriteDeadline(time.Now().Add(wsWriteWait))
			return c.WriteJSON(msg)
		}

		sendStatus := func(status, message string) {
			_ = writeJSON(wsOutboundMsg{
				Type:    "status",
				Status:  status,
				Message: message,
			})
		}

		closeWS := func(reason string) {
			writeMu.Lock()
			defer writeMu.Unlock()
			if wsClosed.Swap(true) {
				return
			}
			_ = c.WriteControl(
				websocket.CloseMessage,
				websocket.FormatCloseMessage(websocket.CloseNormalClosure, reason),
				time.Now().Add(time.Second),
			)
			_ = c.Close()
		}

		_ = c.SetReadDeadline(time.Now().Add(wsPongWait))
		c.SetPongHandler(func(string) error {
			return c.SetReadDeadline(time.Now().Add(wsPongWait))
		})

		stopPing := make(chan struct{})
		pingDone := make(chan struct{})
		go func() {
			defer close(pingDone)
			ticker := time.NewTicker(wsPingPeriod)
			defer ticker.Stop()

			for {
				select {
				case <-stopPing:
					return
				case <-ticker.C:
					writeMu.Lock()
					if wsClosed.Load() {
						writeMu.Unlock()
						return
					}
					err := c.WriteControl(websocket.PingMessage, nil, time.Now().Add(wsWriteWait))
					writeMu.Unlock()
					if err != nil {
						return
					}
				}
			}
		}()

		defer func() {
			close(stopPing)
			<-pingDone
			closeWS("session ended")
		}()

		// 1. Read initial {"type":"connect","target":{...},"cols":80,"rows":24}
		_, rawInit, err := c.ReadMessage()
		if err != nil {
			return
		}
		_ = c.SetReadDeadline(time.Now().Add(wsPongWait))

		var initMsg wsInboundMsg
		if err := json.Unmarshal(rawInit, &initMsg); err != nil || initMsg.Type != "connect" || initMsg.Target == nil {
			sendStatus("error", "expected initial connect message with target")
			return
		}

		cols := initMsg.Cols
		if cols == 0 {
			cols = 80
		}
		rows := initMsg.Rows
		if rows == 0 {
			rows = 24
		}

		sessionID := uuid.NewString()
		dialCtx, cancelDial := context.WithCancel(context.Background())

		var sshMu sync.Mutex
		var sshSess *ssh.Session
		var sshChainPtr *sshChain
		var sshClosed atomic.Bool
		var managerClosed atomic.Bool

		closeSSH := func() {
			cancelDial()
			if sshClosed.Swap(true) {
				return
			}
			sshMu.Lock()
			s := sshSess
			ch := sshChainPtr
			sshMu.Unlock()

			if s != nil {
				_ = s.Close()
			}
			if ch != nil {
				ch.Close()
			}
		}

		wsSess := &wsSession{
			id:       sessionID,
			userID:   userID,
			deviceID: deviceID,
			closeFn: func() {
				managerClosed.Store(true)
				closeSSH()
				closeWS("session revoked")
			},
		}
		m.registerWSSession(wsSess)
		defer func() {
			m.unregisterWSSession(sessionID)
			closeSSH()
		}()

		if managerClosed.Load() {
			return
		}

		// 2. Dial target & start PTY shell
		sendStatus("connecting", fmt.Sprintf("Connecting to %s@%s...", initMsg.Target.Username, initMsg.Target.Hostname))

		chain, err := dialSSHChain(dialCtx, *initMsg.Target)
		if err != nil {
			if !managerClosed.Load() {
				sendStatus("error", err.Error())
			}
			return
		}

		sshMu.Lock()
		if sshClosed.Load() {
			sshMu.Unlock()
			chain.Close()
			return
		}
		sshChainPtr = chain
		sshMu.Unlock()

		sess, err := chain.target().NewSession()
		if err != nil {
			if !managerClosed.Load() {
				sendStatus("error", fmt.Sprintf("failed to open ssh session: %v", err))
			}
			return
		}

		sshMu.Lock()
		if sshClosed.Load() {
			sshMu.Unlock()
			_ = sess.Close()
			return
		}
		sshSess = sess
		sshMu.Unlock()

		modes := ssh.TerminalModes{
			ssh.ECHO:          1,
			ssh.TTY_OP_ISPEED: 14400,
			ssh.TTY_OP_OSPEED: 14400,
		}
		if err := sess.RequestPty("xterm-256color", int(rows), int(cols), modes); err != nil {
			if !managerClosed.Load() {
				sendStatus("error", fmt.Sprintf("pty request failed: %v", err))
			}
			return
		}

		stdin, err := sess.StdinPipe()
		if err != nil {
			if !managerClosed.Load() {
				sendStatus("error", fmt.Sprintf("stdin pipe failed: %v", err))
			}
			return
		}
		stdout, err := sess.StdoutPipe()
		if err != nil {
			if !managerClosed.Load() {
				sendStatus("error", fmt.Sprintf("stdout pipe failed: %v", err))
			}
			return
		}
		stderr, err := sess.StderrPipe()
		if err != nil {
			if !managerClosed.Load() {
				sendStatus("error", fmt.Sprintf("stderr pipe failed: %v", err))
			}
			return
		}

		if err := sess.Shell(); err != nil {
			if !managerClosed.Load() {
				sendStatus("error", fmt.Sprintf("shell start failed: %v", err))
			}
			return
		}

		if err := writeJSON(wsOutboundMsg{
			Type:    "status",
			Status:  "connected",
			Message: fmt.Sprintf("Connected to %s@%s", initMsg.Target.Username, initMsg.Target.Hostname),
		}); err != nil {
			return
		}

		// 3. Stream stdout & stderr to WebSocket
		var ioWG sync.WaitGroup
		pump := func(r io.Reader) {
			defer ioWG.Done()
			buf := make([]byte, termReadBuf)
			for {
				n, readErr := r.Read(buf)
				if n > 0 {
					if err := writeJSON(wsOutboundMsg{
						Type:       "data",
						DataBase64: base64.StdEncoding.EncodeToString(buf[:n]),
					}); err != nil {
						return
					}
				}
				if readErr != nil {
					return
				}
			}
		}

		ioWG.Add(2)
		go pump(stdout)
		go pump(stderr)

		var userClosed atomic.Bool
		waitDone := make(chan struct{})
		go func() {
			defer close(waitDone)
			waitErr := sess.Wait()
			ioWG.Wait()

			if !managerClosed.Load() && !wsClosed.Load() {
				var exitErr *ssh.ExitError
				if userClosed.Load() || waitErr == nil || errors.As(waitErr, &exitErr) {
					sendStatus("disconnected", "SSH session closed")
				} else {
					sendStatus("error", waitErr.Error())
				}
			}
			closeSSH()
			closeWS("session closed")
		}()

		// 4. Read inbound WebSocket control/input frames
		for {
			_, raw, err := c.ReadMessage()
			if err != nil {
				userClosed.Store(true)
				break
			}
			_ = c.SetReadDeadline(time.Now().Add(wsPongWait))

			var msg wsInboundMsg
			if err := json.Unmarshal(raw, &msg); err != nil {
				continue
			}

			switch msg.Type {
			case "input":
				if msg.Data != "" {
					if _, err := io.WriteString(stdin, msg.Data); err != nil {
						userClosed.Store(true)
						goto done
					}
				}
			case "resize":
				if msg.Cols > 0 && msg.Rows > 0 {
					_ = sess.WindowChange(int(msg.Rows), int(msg.Cols))
				}
			case "close":
				userClosed.Store(true)
				_ = stdin.Close()
				goto done
			}
		}

	done:
		closeSSH()
		<-waitDone
	})
}
