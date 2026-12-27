package webssh

import (
	"archive/zip"
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	fastws "github.com/fasthttp/websocket"
	"github.com/gofiber/fiber/v2"
	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

type testSSHConfig struct {
	workDir         string
	password        string
	keyboardIntPass string
	allowedPubKey   ssh.PublicKey
	trustedCA       ssh.PublicKey
	execHandler     func(cmd string) (int, string, string)
	allowDirectTCP  bool
}

type mockSSHServer struct {
	addr         string
	port         uint16
	ln           net.Listener
	cfg          *ssh.ServerConfig
	workDir      string
	execHandler  func(cmd string) (int, string, string)
	allowForward bool

	mu             sync.Mutex
	activeExecs    atomic.Int32
	maxActiveExecs atomic.Int32
	execCommands   []string
	resizeEvents   [][2]uint32 // [cols, rows]
	conns          []net.Conn
	wg             sync.WaitGroup
	closed         atomic.Bool
}

func startMockSSHServer(t *testing.T, opts testSSHConfig) *mockSSHServer {
	t.Helper()
	if opts.workDir == "" {
		opts.workDir = t.TempDir()
	}

	_, hostPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate host key: %v", err)
	}
	hostSigner, err := ssh.NewSignerFromKey(hostPriv)
	if err != nil {
		t.Fatalf("host signer: %v", err)
	}

	srv := &mockSSHServer{
		workDir:      opts.workDir,
		execHandler:  opts.execHandler,
		allowForward: opts.allowDirectTCP,
	}

	serverCfg := &ssh.ServerConfig{}
	if opts.password != "" {
		serverCfg.PasswordCallback = func(conn ssh.ConnMetadata, pass []byte) (*ssh.Permissions, error) {
			if string(pass) == opts.password {
				return nil, nil
			}
			return nil, fmt.Errorf("invalid password")
		}
	}
	if opts.keyboardIntPass != "" {
		serverCfg.KeyboardInteractiveCallback = func(conn ssh.ConnMetadata, challenge ssh.KeyboardInteractiveChallenge) (*ssh.Permissions, error) {
			answers, err := challenge(conn.User(), "", []string{"Password: "}, []bool{false})
			if err != nil || len(answers) != 1 || answers[0] != opts.keyboardIntPass {
				return nil, fmt.Errorf("keyboard-interactive auth failed")
			}
			return nil, nil
		}
	}
	if opts.allowedPubKey != nil || opts.trustedCA != nil {
		certChecker := &ssh.CertChecker{
			IsUserAuthority: func(auth ssh.PublicKey) bool {
				return opts.trustedCA != nil && bytes.Equal(auth.Marshal(), opts.trustedCA.Marshal())
			},
			UserKeyFallback: func(conn ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
				if opts.allowedPubKey != nil && bytes.Equal(key.Marshal(), opts.allowedPubKey.Marshal()) {
					return nil, nil
				}
				return nil, fmt.Errorf("unknown public key")
			},
		}
		serverCfg.PublicKeyCallback = certChecker.Authenticate
	}
	serverCfg.AddHostKey(hostSigner)
	srv.cfg = serverCfg

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen mock ssh: %v", err)
	}
	srv.ln = ln
	srv.addr = ln.Addr().String()
	_, portStr, _ := net.SplitHostPort(srv.addr)
	p, _ := strconv.Atoi(portStr)
	srv.port = uint16(p)

	srv.wg.Add(1)
	go func() {
		defer srv.wg.Done()
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			srv.mu.Lock()
			srv.conns = append(srv.conns, conn)
			srv.mu.Unlock()

			srv.wg.Add(1)
			go func(nc net.Conn) {
				defer srv.wg.Done()
				srv.handleConn(nc)
			}(conn)
		}
	}()

	t.Cleanup(srv.Close)
	return srv
}

func (s *mockSSHServer) Close() {
	if s.closed.Swap(true) {
		return
	}
	_ = s.ln.Close()
	s.mu.Lock()
	for _, c := range s.conns {
		_ = c.Close()
	}
	s.mu.Unlock()
	s.wg.Wait()
}

func (s *mockSSHServer) handleConn(nc net.Conn) {
	defer func() { _ = nc.Close() }()

	sshConn, chans, reqs, err := ssh.NewServerConn(nc, s.cfg)
	if err != nil {
		return
	}
	defer func() { _ = sshConn.Close() }()

	go ssh.DiscardRequests(reqs)

	for newChan := range chans {
		switch newChan.ChannelType() {
		case "session":
			ch, reqCh, err := newChan.Accept()
			if err != nil {
				continue
			}
			s.wg.Add(1)
			go func(c ssh.Channel, rc <-chan *ssh.Request) {
				defer s.wg.Done()
				s.handleSession(c, rc)
			}(ch, reqCh)

		case "direct-tcpip":
			if !s.allowForward {
				_ = newChan.Reject(ssh.Prohibited, "forwarding disabled")
				continue
			}
			var msg struct {
				DestAddr   string
				DestPort   uint32
				OriginAddr string
				OriginPort uint32
			}
			if err := ssh.Unmarshal(newChan.ExtraData(), &msg); err != nil {
				_ = newChan.Reject(ssh.UnknownChannelType, "bad direct-tcpip payload")
				continue
			}
			targetConn, err := net.DialTimeout("tcp", net.JoinHostPort(msg.DestAddr, strconv.Itoa(int(msg.DestPort))), 5*time.Second)
			if err != nil {
				_ = newChan.Reject(ssh.ConnectionFailed, err.Error())
				continue
			}
			ch, reqCh, err := newChan.Accept()
			if err != nil {
				_ = targetConn.Close()
				continue
			}
			go ssh.DiscardRequests(reqCh)
			s.wg.Add(1)
			go func() {
				defer s.wg.Done()
				defer func() { _ = ch.Close() }()
				defer func() { _ = targetConn.Close() }()
				var copyWG sync.WaitGroup
				copyWG.Add(2)
				go func() {
					defer copyWG.Done()
					_, _ = io.Copy(targetConn, ch)
					if tc, ok := targetConn.(*net.TCPConn); ok {
						_ = tc.CloseWrite()
					}
				}()
				go func() {
					defer copyWG.Done()
					_, _ = io.Copy(ch, targetConn)
					_ = ch.CloseWrite()
				}()
				copyWG.Wait()
			}()

		default:
			_ = newChan.Reject(ssh.UnknownChannelType, "unsupported channel")
		}
	}
}

func (s *mockSSHServer) handleSession(ch ssh.Channel, reqs <-chan *ssh.Request) {
	defer func() { _ = ch.Close() }()

	ptyTerm := ""
	for req := range reqs {
		switch req.Type {
		case "pty-req":
			var pty struct {
				Term     string
				Cols     uint32
				Rows     uint32
				WidthPx  uint32
				HeightPx uint32
				Modes    string
			}
			if err := ssh.Unmarshal(req.Payload, &pty); err == nil {
				ptyTerm = pty.Term
			}
			if req.WantReply {
				_ = req.Reply(true, nil)
			}

		case "window-change":
			var win struct {
				Cols     uint32
				Rows     uint32
				WidthPx  uint32
				HeightPx uint32
			}
			if err := ssh.Unmarshal(req.Payload, &win); err == nil {
				s.mu.Lock()
				s.resizeEvents = append(s.resizeEvents, [2]uint32{win.Cols, win.Rows})
				s.mu.Unlock()
			}
			if req.WantReply {
				_ = req.Reply(true, nil)
			}

		case "exec":
			var cmdPayload struct {
				Command string
			}
			_ = ssh.Unmarshal(req.Payload, &cmdPayload)
			if req.WantReply {
				_ = req.Reply(true, nil)
			}

			cur := s.activeExecs.Add(1)
			for {
				prev := s.maxActiveExecs.Load()
				if cur <= prev || s.maxActiveExecs.CompareAndSwap(prev, cur) {
					break
				}
			}

			s.mu.Lock()
			s.execCommands = append(s.execCommands, cmdPayload.Command)
			s.mu.Unlock()

			code := 0
			stdout := ""
			stderr := ""
			if s.execHandler != nil {
				code, stdout, stderr = s.execHandler(cmdPayload.Command)
			} else {
				stdout = "ok:" + cmdPayload.Command
			}
			s.activeExecs.Add(-1)

			if stdout != "" {
				_, _ = io.WriteString(ch, stdout)
			}
			if stderr != "" {
				_, _ = io.WriteString(ch.Stderr(), stderr)
			}
			_ = ch.CloseWrite()
			_, _ = ch.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{uint32(code)}))
			return

		case "shell":
			if req.WantReply {
				_ = req.Reply(true, nil)
			}
			s.wg.Add(1)
			go func() {
				defer s.wg.Done()
				_, _ = fmt.Fprintf(ch, "welcome:%s\n", ptyTerm)
				_, _ = io.WriteString(ch.Stderr(), "stderr-ready\n")

				reader := bufio.NewReader(ch)
				for {
					line, err := reader.ReadString('\n')
					if len(line) > 0 {
						trimmed := strings.TrimSpace(line)
						if trimmed == "exit" {
							_, _ = io.WriteString(ch, "bye\n")
							_ = ch.CloseWrite()
							_, _ = ch.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{0}))
							_ = ch.Close()
							return
						}
						_, _ = fmt.Fprintf(ch, "echo:%s\n", trimmed)
					}
					if err != nil {
						return
					}
				}
			}()
			// Continue draining reqs (e.g. window-change) while shell runs.

		case "subsystem":
			var sub struct {
				Name string
			}
			_ = ssh.Unmarshal(req.Payload, &sub)
			if sub.Name != "sftp" {
				if req.WantReply {
					_ = req.Reply(false, nil)
				}
				continue
			}
			if req.WantReply {
				_ = req.Reply(true, nil)
			}
			sftpSrv, err := sftp.NewServer(ch, sftp.WithServerWorkingDirectory(s.workDir))
			if err != nil {
				return
			}
			_ = sftpSrv.Serve()
			_ = sftpSrv.Close()
			return

		default:
			if req.WantReply {
				_ = req.Reply(false, nil)
			}
		}
	}
}

func generateTestEd25519(t *testing.T, passphrase string) (pubAuth string, privPEM string, signer ssh.Signer) {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("ed25519 keygen: %v", err)
	}
	sshPub, err := ssh.NewPublicKey(pub)
	if err != nil {
		t.Fatalf("ssh public key: %v", err)
	}
	signer, err = ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatalf("signer: %v", err)
	}
	var block *pem.Block
	if passphrase != "" {
		block, err = ssh.MarshalPrivateKeyWithPassphrase(priv, "test@portus", []byte(passphrase))
	} else {
		block, err = ssh.MarshalPrivateKey(priv, "test@portus")
	}
	if err != nil {
		t.Fatalf("marshal private key: %v", err)
	}
	return strings.TrimSpace(string(ssh.MarshalAuthorizedKey(sshPub))), string(pem.EncodeToMemory(block)), signer
}

func startMockHTTPConnectProxy(t *testing.T, expectUser, expectPass string) (string, uint16, *atomic.Bool) {
	t.Helper()
	var sawAuth atomic.Bool
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen http proxy: %v", err)
	}
	var mu sync.Mutex
	var conns []net.Conn
	trackConn := func(c net.Conn) {
		mu.Lock()
		conns = append(conns, c)
		mu.Unlock()
	}

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			trackConn(c)
			wg.Add(1)
			go func(client net.Conn) {
				defer wg.Done()
				defer func() { _ = client.Close() }()

				headerBuf := make([]byte, 0, 512)
				var b [1]byte
				for {
					n, rerr := client.Read(b[:])
					if n > 0 {
						headerBuf = append(headerBuf, b[0])
						if bytes.HasSuffix(headerBuf, []byte("\r\n\r\n")) {
							break
						}
					}
					if rerr != nil {
						return
					}
				}
				lines := strings.Split(string(headerBuf), "\r\n")
				parts := strings.Split(lines[0], " ")
				if len(parts) < 2 || parts[0] != "CONNECT" {
					_, _ = io.WriteString(client, "HTTP/1.1 400 Bad Request\r\n\r\n")
					return
				}
				if expectUser != "" {
					want := "Basic " + base64.StdEncoding.EncodeToString([]byte(expectUser+":"+expectPass))
					authOK := false
					for _, l := range lines[1:] {
						if strings.HasPrefix(strings.ToLower(l), "proxy-authorization:") {
							val := strings.TrimSpace(strings.SplitN(l, ":", 2)[1])
							if val == want {
								authOK = true
							}
						}
					}
					if !authOK {
						_, _ = io.WriteString(client, "HTTP/1.1 407 Proxy Authentication Required\r\n\r\n")
						return
					}
					sawAuth.Store(true)
				}

				upstream, err := net.DialTimeout("tcp", parts[1], 5*time.Second)
				if err != nil {
					_, _ = io.WriteString(client, "HTTP/1.1 502 Bad Gateway\r\n\r\n")
					return
				}
				trackConn(upstream)
				defer func() { _ = upstream.Close() }()

				_, _ = io.WriteString(client, "HTTP/1.1 200 Connection Established\r\n\r\n")
				var copyWG sync.WaitGroup
				copyWG.Add(2)
				go func() {
					defer copyWG.Done()
					_, _ = io.Copy(upstream, client)
					if tc, ok := upstream.(*net.TCPConn); ok {
						_ = tc.CloseWrite()
					}
				}()
				go func() {
					defer copyWG.Done()
					_, _ = io.Copy(client, upstream)
					if tc, ok := client.(*net.TCPConn); ok {
						_ = tc.CloseWrite()
					}
				}()
				copyWG.Wait()
			}(c)
		}
	}()

	t.Cleanup(func() {
		_ = ln.Close()
		mu.Lock()
		for _, c := range conns {
			_ = c.Close()
		}
		mu.Unlock()
		wg.Wait()
	})
	host, portStr, _ := net.SplitHostPort(ln.Addr().String())
	p, _ := strconv.Atoi(portStr)
	return host, uint16(p), &sawAuth
}

func startMockSOCKS5Proxy(t *testing.T, expectUser, expectPass string) (string, uint16, *atomic.Bool) {
	t.Helper()
	var sawConnect atomic.Bool
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen socks5 proxy: %v", err)
	}
	var mu sync.Mutex
	var conns []net.Conn
	trackConn := func(c net.Conn) {
		mu.Lock()
		conns = append(conns, c)
		mu.Unlock()
	}

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			trackConn(c)
			wg.Add(1)
			go func(client net.Conn) {
				defer wg.Done()
				defer func() { _ = client.Close() }()

				var hdr [2]byte
				if _, err := io.ReadFull(client, hdr[:]); err != nil || hdr[0] != 0x05 {
					return
				}
				methods := make([]byte, hdr[1])
				if _, err := io.ReadFull(client, methods); err != nil {
					return
				}
				if expectUser != "" {
					if _, err := client.Write([]byte{0x05, 0x02}); err != nil {
						return
					}
					var ver [2]byte
					if _, err := io.ReadFull(client, ver[:]); err != nil {
						return
					}
					u := make([]byte, ver[1])
					if _, err := io.ReadFull(client, u); err != nil {
						return
					}
					var plen [1]byte
					if _, err := io.ReadFull(client, plen[:]); err != nil {
						return
					}
					p := make([]byte, plen[0])
					if _, err := io.ReadFull(client, p); err != nil {
						return
					}
					if string(u) != expectUser || string(p) != expectPass {
						_, _ = client.Write([]byte{0x01, 0x01})
						return
					}
					_, _ = client.Write([]byte{0x01, 0x00})
				} else {
					_, _ = client.Write([]byte{0x05, 0x00})
				}

				var reqHdr [4]byte
				if _, err := io.ReadFull(client, reqHdr[:]); err != nil || reqHdr[1] != 0x01 {
					return
				}
				var destHost string
				switch reqHdr[3] {
				case 0x01:
					var ip4 [4]byte
					if _, err := io.ReadFull(client, ip4[:]); err != nil {
						return
					}
					destHost = net.IP(ip4[:]).String()
				case 0x03:
					var dlen [1]byte
					if _, err := io.ReadFull(client, dlen[:]); err != nil {
						return
					}
					d := make([]byte, dlen[0])
					if _, err := io.ReadFull(client, d); err != nil {
						return
					}
					destHost = string(d)
				case 0x04:
					var ip6 [16]byte
					if _, err := io.ReadFull(client, ip6[:]); err != nil {
						return
					}
					destHost = net.IP(ip6[:]).String()
				default:
					return
				}
				var portBytes [2]byte
				if _, err := io.ReadFull(client, portBytes[:]); err != nil {
					return
				}
				destPort := binary.BigEndian.Uint16(portBytes[:])

				upstream, err := net.DialTimeout("tcp", net.JoinHostPort(destHost, strconv.Itoa(int(destPort))), 5*time.Second)
				if err != nil {
					_, _ = client.Write([]byte{0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0})
					return
				}
				trackConn(upstream)
				defer func() { _ = upstream.Close() }()

				_, _ = client.Write([]byte{0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0})
				sawConnect.Store(true)

				var copyWG sync.WaitGroup
				copyWG.Add(2)
				go func() {
					defer copyWG.Done()
					_, _ = io.Copy(upstream, client)
					if tc, ok := upstream.(*net.TCPConn); ok {
						_ = tc.CloseWrite()
					}
				}()
				go func() {
					defer copyWG.Done()
					_, _ = io.Copy(client, upstream)
					if tc, ok := client.(*net.TCPConn); ok {
						_ = tc.CloseWrite()
					}
				}()
				copyWG.Wait()
			}(c)
		}
	}()

	t.Cleanup(func() {
		_ = ln.Close()
		mu.Lock()
		for _, c := range conns {
			_ = c.Close()
		}
		mu.Unlock()
		wg.Wait()
	})
	host, portStr, _ := net.SplitHostPort(ln.Addr().String())
	p, _ := strconv.Atoi(portStr)
	return host, uint16(p), &sawConnect
}

func newTestApp(mgr *Manager) *fiber.App {
	app := fiber.New(fiber.Config{
		BodyLimit: 16 * 1024 * 1024,
	})

	// Test auth injector middleware reading X-Test-User / X-Test-Device headers (or query params for WS).
	authMiddleware := func(c *fiber.Ctx) error {
		uid := c.Get("X-Test-User")
		if uid == "" {
			uid = c.Query("test_user")
		}
		did := c.Get("X-Test-Device")
		if did == "" {
			did = c.Query("test_device")
		}
		if uid == "" {
			return c.Status(fiber.StatusUnauthorized).JSON(errorResponse{Error: "unauthorized"})
		}
		if did == "" {
			did = "dev-default"
		}
		c.Locals(localUserID, uid)
		c.Locals(localDeviceID, did)
		return c.Next()
	}

	web := app.Group("/api/v1/web", authMiddleware)
	web.Get("/ssh/ws", UpgradeRequired(), mgr.HandleTerminalWS())
	web.Post("/ssh/exec", mgr.HandleExec)
	web.Post("/ssh/deploy-key", mgr.HandleDeployKey)
	web.Post("/keys/generate", mgr.HandleGenerateEd25519)

	sftpGroup := web.Group("/sftp")
	sftpGroup.Post("/open", mgr.HandleOpen)
	sftpGroup.Post("/close", mgr.HandleClose)
	sftpGroup.Post("/list", mgr.HandleList)
	sftpGroup.Post("/read-text", mgr.HandleReadText)
	sftpGroup.Post("/write-text", mgr.HandleWriteText)
	sftpGroup.Post("/mkdir", mgr.HandleMkdir)
	sftpGroup.Post("/rename", mgr.HandleRename)
	sftpGroup.Post("/delete", mgr.HandleDelete)
	sftpGroup.Post("/chmod", mgr.HandleChmod)
	sftpGroup.Post("/upload", mgr.HandleUpload)
	sftpGroup.Get("/download", mgr.HandleDownload)

	return app
}

func doJSONReq(t *testing.T, app *fiber.App, method, path, userID string, body any) *http.Response {
	t.Helper()
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal body: %v", err)
		}
		reader = bytes.NewReader(raw)
	}
	req := httptest.NewRequest(method, path, reader)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if userID != "" {
		req.Header.Set("X-Test-User", userID)
		req.Header.Set("X-Test-Device", "dev-"+userID)
	}
	resp, err := app.Test(req, 10000)
	if err != nil {
		t.Fatalf("app.Test %s %s: %v", method, path, err)
	}
	return resp
}

func TestDialAuthModesProxiesAndJumpChain(t *testing.T) {
	_, plainKeyPEM, plainSigner := generateTestEd25519(t, "")
	_, encKeyPEM, encSigner := generateTestEd25519(t, "pass123")
	_, caPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("ca keygen: %v", err)
	}
	caSigner, err := ssh.NewSignerFromKey(caPriv)
	if err != nil {
		t.Fatalf("ca signer: %v", err)
	}

	cert := &ssh.Certificate{
		Key:             plainSigner.PublicKey(),
		Serial:          1,
		CertType:        ssh.UserCert,
		KeyId:           "cert-user",
		ValidPrincipals: []string{"alice"},
		ValidAfter:      uint64(time.Now().Add(-time.Hour).Unix()),
		ValidBefore:     uint64(time.Now().Add(time.Hour).Unix()),
	}
	if err := cert.SignCert(rand.Reader, caSigner); err != nil {
		t.Fatalf("sign cert: %v", err)
	}
	certText := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(cert)))

	// Inner server accepts password, key, cert
	targetSrv := startMockSSHServer(t, testSSHConfig{
		password:      "secret-pw",
		allowedPubKey: encSigner.PublicKey(),
		trustedCA:     caSigner.PublicKey(),
		execHandler: func(cmd string) (int, string, string) {
			return 0, "ran:" + cmd, ""
		},
	})

	// Keyboard-interactive-only server
	kiSrv := startMockSSHServer(t, testSSHConfig{
		keyboardIntPass: "ki-secret",
	})

	// Bastion server supporting forwarding
	bastionSrv := startMockSSHServer(t, testSSHConfig{
		allowedPubKey:  plainSigner.PublicKey(),
		allowDirectTCP: true,
	})

	httpProxyHost, httpProxyPort, sawHTTPAuth := startMockHTTPConnectProxy(t, "proxyuser", "proxypass")
	socksHost, socksPort, sawSOCKS := startMockSOCKS5Proxy(t, "socksuser", "sockspass")

	ctx := context.Background()

	cases := []struct {
		name   string
		target SSHTarget
	}{
		{
			name: "password",
			target: SSHTarget{
				Hostname: "127.0.0.1",
				Port:     targetSrv.port,
				Username: "alice",
				AuthType: "password",
				Password: "secret-pw",
			},
		},
		{
			name: "keyboard-interactive-password",
			target: SSHTarget{
				Hostname: "127.0.0.1",
				Port:     kiSrv.port,
				Username: "alice",
				AuthType: "password",
				Password: "ki-secret",
			},
		},
		{
			name: "encrypted-key",
			target: SSHTarget{
				Hostname:   "127.0.0.1",
				Port:       targetSrv.port,
				Username:   "alice",
				AuthType:   "key",
				PrivateKey: encKeyPEM,
				Passphrase: "pass123",
			},
		},
		{
			name: "certificate",
			target: SSHTarget{
				Hostname:    "127.0.0.1",
				Port:        targetSrv.port,
				Username:    "alice",
				AuthType:    "certificate",
				PrivateKey:  plainKeyPEM,
				Certificate: certText,
			},
		},
		{
			name: "http-connect-proxy",
			target: SSHTarget{
				Hostname:      "127.0.0.1",
				Port:          targetSrv.port,
				Username:      "alice",
				AuthType:      "password",
				Password:      "secret-pw",
				ProxyType:     "http",
				ProxyHost:     httpProxyHost,
				ProxyPort:     httpProxyPort,
				ProxyUsername: "proxyuser",
				ProxyPassword: "proxypass",
			},
		},
		{
			name: "socks5-proxy",
			target: SSHTarget{
				Hostname:      "127.0.0.1",
				Port:          targetSrv.port,
				Username:      "alice",
				AuthType:      "password",
				Password:      "secret-pw",
				ProxyType:     "socks5",
				ProxyHost:     socksHost,
				ProxyPort:     socksPort,
				ProxyUsername: "socksuser",
				ProxyPassword: "sockspass",
			},
		},
		{
			name: "jump-chain",
			target: SSHTarget{
				Hostname: "127.0.0.1",
				Port:     targetSrv.port,
				Username: "alice",
				AuthType: "password",
				Password: "secret-pw",
				JumpChain: []SSHTarget{
					{
						Hostname:   "127.0.0.1",
						Port:       bastionSrv.port,
						Username:   "bastion",
						AuthType:   "key",
						PrivateKey: plainKeyPEM,
					},
				},
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			code, stdout, stderr, err := execRemoteCommand(ctx, tc.target, "uname")
			if err != nil {
				t.Fatalf("execRemoteCommand(%s): %v", tc.name, err)
			}
			if code != 0 || stderr != "" || !strings.Contains(stdout, "uname") {
				t.Fatalf("unexpected exec output: code=%d stdout=%q stderr=%q", code, stdout, stderr)
			}
		})
	}

	if !sawHTTPAuth.Load() {
		t.Fatal("expected HTTP CONNECT proxy Basic auth header to be verified")
	}
	if !sawSOCKS.Load() {
		t.Fatal("expected SOCKS5 proxy tunnel to be used")
	}
}

func TestTerminalWebSocketAndDeviceClose(t *testing.T) {
	sshSrv := startMockSSHServer(t, testSSHConfig{
		password: "ws-password",
	})

	mgr := NewManager()
	defer mgr.CloseAll()

	app := newTestApp(mgr)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	go func() { _ = app.Listener(ln) }()
	defer func() { _ = app.Shutdown() }()

	wsURL := fmt.Sprintf("ws://%s/api/v1/web/ssh/ws?test_user=user-1&test_device=dev-1", ln.Addr().String())
	conn, _, err := fastws.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("dial ws: %v", err)
	}
	defer func() { _ = conn.Close() }()

	err = conn.WriteJSON(map[string]any{
		"type": "connect",
		"target": SSHTarget{
			Hostname: "127.0.0.1",
			Port:     sshSrv.port,
			Username: "alice",
			AuthType: "password",
			Password: "ws-password",
		},
		"cols": 100,
		"rows": 32,
	})
	if err != nil {
		t.Fatalf("write connect: %v", err)
	}

	readMsg := func() wsOutboundMsg {
		_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
		var m wsOutboundMsg
		if err := conn.ReadJSON(&m); err != nil {
			t.Fatalf("read ws json: %v", err)
		}
		return m
	}

	m1 := readMsg()
	if m1.Type != "status" || m1.Status != "connecting" {
		t.Fatalf("expected connecting status, got %+v", m1)
	}
	m2 := readMsg()
	if m2.Type != "status" || m2.Status != "connected" {
		t.Fatalf("expected connected status, got %+v", m2)
	}

	// Send resize & input
	if err := conn.WriteJSON(map[string]any{"type": "resize", "cols": 132, "rows": 45}); err != nil {
		t.Fatalf("write resize: %v", err)
	}
	if err := conn.WriteJSON(map[string]any{"type": "input", "data": "hello-portus\n"}); err != nil {
		t.Fatalf("write input: %v", err)
	}

	var captured strings.Builder
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		msg := readMsg()
		if msg.Type == "data" {
			raw, err := base64.StdEncoding.DecodeString(msg.DataBase64)
			if err != nil {
				t.Fatalf("decode base64: %v", err)
			}
			captured.Write(raw)
			if strings.Contains(captured.String(), "welcome:xterm-256color") &&
				strings.Contains(captured.String(), "stderr-ready") &&
				strings.Contains(captured.String(), "echo:hello-portus") {
				break
			}
		}
	}
	out := captured.String()
	if !strings.Contains(out, "welcome:xterm-256color") ||
		!strings.Contains(out, "stderr-ready") ||
		!strings.Contains(out, "echo:hello-portus") {
		t.Fatalf("missing expected terminal output: %q", out)
	}

	// Verify resize arrived at mock SSH server
	sshSrv.mu.Lock()
	resizes := append([][2]uint32(nil), sshSrv.resizeEvents...)
	sshSrv.mu.Unlock()
	foundResize := false
	for _, r := range resizes {
		if r[0] == 132 && r[1] == 45 {
			foundResize = true
			break
		}
	}
	if !foundResize {
		t.Fatalf("expected resize [132, 45] at mock SSH server, got %v", resizes)
	}

	// Send close and expect disconnected status
	if err := conn.WriteJSON(map[string]any{"type": "close"}); err != nil {
		t.Fatalf("write close: %v", err)
	}
	gotDisconnected := false
	for i := 0; i < 10; i++ {
		_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
		var msg wsOutboundMsg
		if err := conn.ReadJSON(&msg); err != nil {
			break
		}
		if msg.Type == "status" && msg.Status == "disconnected" {
			gotDisconnected = true
			break
		}
	}
	if !gotDisconnected {
		t.Fatal("expected disconnected status after close message")
	}

	// Verify CloseDevice terminates an active WebSocket terminal session immediately
	wsURL2 := fmt.Sprintf("ws://%s/api/v1/web/ssh/ws?test_user=user-2&test_device=dev-revoke", ln.Addr().String())
	conn2, _, err := fastws.DefaultDialer.Dial(wsURL2, nil)
	if err != nil {
		t.Fatalf("dial ws2: %v", err)
	}
	defer func() { _ = conn2.Close() }()
	_ = conn2.WriteJSON(map[string]any{
		"type": "connect",
		"target": SSHTarget{
			Hostname: "127.0.0.1",
			Port:     sshSrv.port,
			Username: "alice",
			AuthType: "password",
			Password: "ws-password",
		},
	})
	for {
		_ = conn2.SetReadDeadline(time.Now().Add(5 * time.Second))
		var msg wsOutboundMsg
		if err := conn2.ReadJSON(&msg); err != nil {
			t.Fatalf("ws2 read before connected: %v", err)
		}
		if msg.Type == "status" && msg.Status == "connected" {
			break
		}
	}

	mgr.CloseDevice("user-2", "dev-revoke")
	_ = conn2.SetReadDeadline(time.Now().Add(3 * time.Second))
	for {
		if _, _, err := conn2.ReadMessage(); err != nil {
			break
		}
	}
}

func TestSFTPEndpointsIsolationAndReaper(t *testing.T) {
	workDir := t.TempDir()
	sshSrv := startMockSSHServer(t, testSSHConfig{
		workDir:  workDir,
		password: "sftp-password",
	})

	mgr := NewManager()
	defer mgr.CloseAll()
	app := newTestApp(mgr)

	target := SSHTarget{
		Hostname: "127.0.0.1",
		Port:     sshSrv.port,
		Username: "alice",
		AuthType: "password",
		Password: "sftp-password",
	}

	// 1. Open SFTP session as user-a
	openResp := doJSONReq(t, app, http.MethodPost, "/api/v1/web/sftp/open", "user-a", map[string]any{"target": target})
	if openResp.StatusCode != http.StatusOK {
		t.Fatalf("sftp open status = %d", openResp.StatusCode)
	}
	var openData sftpOpenResponse
	if err := json.NewDecoder(openResp.Body).Decode(&openData); err != nil {
		t.Fatalf("decode open response: %v", err)
	}
	_ = openResp.Body.Close()
	if openData.SFTPID == "" || openData.HomeDir != workDir {
		t.Fatalf("unexpected open data: %+v (want homeDir=%s)", openData, workDir)
	}

	// 2. Cross-user isolation check: user-b MUST receive 403 Forbidden
	forbidResp := doJSONReq(t, app, http.MethodPost, "/api/v1/web/sftp/list", "user-b", map[string]any{
		"sftpId": openData.SFTPID,
		"path":   "~",
	})
	if forbidResp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-user SFTP list, got %d", forbidResp.StatusCode)
	}
	_ = forbidResp.Body.Close()

	forbidClose := doJSONReq(t, app, http.MethodPost, "/api/v1/web/sftp/close", "user-b", map[string]any{
		"sftpId": openData.SFTPID,
	})
	if forbidClose.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-user SFTP close, got %d", forbidClose.StatusCode)
	}
	_ = forbidClose.Body.Close()

	// 3. Mkdir, WriteText, ReadText
	subDir := filepath.Join(workDir, "docs")
	mkdirResp := doJSONReq(t, app, http.MethodPost, "/api/v1/web/sftp/mkdir", "user-a", map[string]any{
		"sftpId":     openData.SFTPID,
		"remotePath": subDir,
	})
	if mkdirResp.StatusCode != http.StatusNoContent {
		t.Fatalf("mkdir status = %d", mkdirResp.StatusCode)
	}
	_ = mkdirResp.Body.Close()

	helloPath := filepath.Join(subDir, "hello.txt")
	writeResp := doJSONReq(t, app, http.MethodPost, "/api/v1/web/sftp/write-text", "user-a", map[string]any{
		"sftpId":     openData.SFTPID,
		"remotePath": "~/docs/hello.txt",
		"content":    "hello world\nline2",
	})
	if writeResp.StatusCode != http.StatusNoContent {
		t.Fatalf("write-text status = %d", writeResp.StatusCode)
	}
	_ = writeResp.Body.Close()

	readResp := doJSONReq(t, app, http.MethodPost, "/api/v1/web/sftp/read-text", "user-a", map[string]any{
		"sftpId":     openData.SFTPID,
		"remotePath": helloPath,
	})
	if readResp.StatusCode != http.StatusOK {
		t.Fatalf("read-text status = %d", readResp.StatusCode)
	}
	var readData sftpReadTextResponse
	_ = json.NewDecoder(readResp.Body).Decode(&readData)
	_ = readResp.Body.Close()
	if readData.Content != "hello world\nline2" {
		t.Fatalf("unexpected read-text content: %q", readData.Content)
	}

	// 4. ReadText 10 MiB limit check
	bigPath := filepath.Join(workDir, "big.bin")
	if err := os.WriteFile(bigPath, make([]byte, maxReadTextBytes+1), 0o600); err != nil {
		t.Fatalf("write big file: %v", err)
	}
	bigResp := doJSONReq(t, app, http.MethodPost, "/api/v1/web/sftp/read-text", "user-a", map[string]any{
		"sftpId":     openData.SFTPID,
		"remotePath": bigPath,
	})
	if bigResp.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 for >10 MiB read-text, got %d", bigResp.StatusCode)
	}
	_ = bigResp.Body.Close()

	// 5. Chmod & List
	chmodResp := doJSONReq(t, app, http.MethodPost, "/api/v1/web/sftp/chmod", "user-a", map[string]any{
		"sftpId":     openData.SFTPID,
		"remotePath": helloPath,
		"mode":       0o750,
	})
	if chmodResp.StatusCode != http.StatusNoContent {
		t.Fatalf("chmod status = %d", chmodResp.StatusCode)
	}
	_ = chmodResp.Body.Close()

	listResp := doJSONReq(t, app, http.MethodPost, "/api/v1/web/sftp/list", "user-a", map[string]any{
		"sftpId": openData.SFTPID,
		"path":   "~/docs",
	})
	if listResp.StatusCode != http.StatusOK {
		t.Fatalf("list status = %d", listResp.StatusCode)
	}
	var listData sftpListResponse
	_ = json.NewDecoder(listResp.Body).Decode(&listData)
	_ = listResp.Body.Close()
	if listData.Path != subDir || len(listData.Entries) != 1 {
		t.Fatalf("unexpected list response: %+v", listData)
	}
	entry := listData.Entries[0]
	if entry.Name != "hello.txt" || entry.Mode != 0o750 || entry.Permissions != "-rwxr-x---" {
		t.Fatalf("unexpected sftp entry: %+v", entry)
	}
	if _, err := time.Parse(time.RFC3339, entry.ModifiedAt); err != nil {
		t.Fatalf("modifiedAt not RFC3339: %q (%v)", entry.ModifiedAt, err)
	}

	// 6. Rename
	renamedPath := filepath.Join(subDir, "hello-renamed.txt")
	renResp := doJSONReq(t, app, http.MethodPost, "/api/v1/web/sftp/rename", "user-a", map[string]any{
		"sftpId":  openData.SFTPID,
		"oldPath": helloPath,
		"newPath": renamedPath,
	})
	if renResp.StatusCode != http.StatusNoContent {
		t.Fatalf("rename status = %d", renResp.StatusCode)
	}
	_ = renResp.Body.Close()

	// 7. Multipart Upload
	var mpBuf bytes.Buffer
	mw := multipart.NewWriter(&mpBuf)
	_ = mw.WriteField("sftp_id", openData.SFTPID)
	uploadedPath := filepath.Join(subDir, "uploaded.bin")
	_ = mw.WriteField("remote_path", uploadedPath)
	fw, _ := mw.CreateFormFile("file", "uploaded.bin")
	payload := []byte("binary-upload-payload-123456")
	_, _ = fw.Write(payload)
	_ = mw.Close()

	upReq := httptest.NewRequest(http.MethodPost, "/api/v1/web/sftp/upload", &mpBuf)
	upReq.Header.Set("Content-Type", mw.FormDataContentType())
	upReq.Header.Set("X-Test-User", "user-a")
	upReq.Header.Set("X-Test-Device", "dev-user-a")
	upResp, err := app.Test(upReq, 10000)
	if err != nil {
		t.Fatalf("upload app.Test: %v", err)
	}
	if upResp.StatusCode != http.StatusOK {
		t.Fatalf("upload status = %d", upResp.StatusCode)
	}
	var upData sftpUploadResponse
	_ = json.NewDecoder(upResp.Body).Decode(&upData)
	_ = upResp.Body.Close()
	if upData.BytesWritten != int64(len(payload)) {
		t.Fatalf("bytesWritten = %d, want %d", upData.BytesWritten, len(payload))
	}

	// 8. Download with Content-Disposition: attachment
	dlReq := httptest.NewRequest(http.MethodGet, "/api/v1/web/sftp/download?sftp_id="+openData.SFTPID+"&remote_path="+uploadedPath, nil)
	dlReq.Header.Set("X-Test-User", "user-a")
	dlReq.Header.Set("X-Test-Device", "dev-user-a")
	dlResp, err := app.Test(dlReq, 10000)
	if err != nil {
		t.Fatalf("download app.Test: %v", err)
	}
	if dlResp.StatusCode != http.StatusOK {
		t.Fatalf("download status = %d", dlResp.StatusCode)
	}
	disp := dlResp.Header.Get(fiber.HeaderContentDisposition)
	if !strings.Contains(disp, "attachment") || !strings.Contains(disp, "uploaded.bin") {
		t.Fatalf("unexpected Content-Disposition: %q", disp)
	}
	dlBytes, _ := io.ReadAll(dlResp.Body)
	_ = dlResp.Body.Close()
	if !bytes.Equal(dlBytes, payload) {
		t.Fatalf("downloaded bytes mismatch: got %q", string(dlBytes))
	}

	// 8b. Multipart upload into missing nested parent directories (auto MkdirAll)
	var nestedBuf bytes.Buffer
	nmw := multipart.NewWriter(&nestedBuf)
	_ = nmw.WriteField("sftp_id", openData.SFTPID)
	nestedDir := filepath.Join(subDir, "bundle")
	nestedFile := filepath.Join(nestedDir, "deep", "nested.txt")
	_ = nmw.WriteField("remote_path", nestedFile)
	nfw, _ := nmw.CreateFormFile("file", "nested.txt")
	_, _ = nfw.Write([]byte("nested-zip-payload"))
	_ = nmw.Close()

	nupReq := httptest.NewRequest(http.MethodPost, "/api/v1/web/sftp/upload", &nestedBuf)
	nupReq.Header.Set("Content-Type", nmw.FormDataContentType())
	nupReq.Header.Set("X-Test-User", "user-a")
	nupReq.Header.Set("X-Test-Device", "dev-user-a")
	nupResp, err := app.Test(nupReq, 10000)
	if err != nil {
		t.Fatalf("nested upload app.Test: %v", err)
	}
	if nupResp.StatusCode != http.StatusOK {
		t.Fatalf("nested upload status = %d", nupResp.StatusCode)
	}
	_ = nupResp.Body.Close()
	if err := os.MkdirAll(filepath.Join(nestedDir, "empty-sub"), 0o755); err != nil {
		t.Fatalf("mkdir empty-sub: %v", err)
	}

	// 8c. Directory download streams a valid ZIP containing nested file & empty subdir
	zipReq := httptest.NewRequest(http.MethodGet, "/api/v1/web/sftp/download?sftp_id="+openData.SFTPID+"&remote_path="+nestedDir, nil)
	zipReq.Header.Set("X-Test-User", "user-a")
	zipReq.Header.Set("X-Test-Device", "dev-user-a")
	zipResp, err := app.Test(zipReq, 10000)
	if err != nil {
		t.Fatalf("zip download app.Test: %v", err)
	}
	if zipResp.StatusCode != http.StatusOK {
		t.Fatalf("zip download status = %d", zipResp.StatusCode)
	}
	if ct := zipResp.Header.Get(fiber.HeaderContentType); ct != "application/zip" {
		t.Fatalf("expected application/zip, got %q", ct)
	}
	if cd := zipResp.Header.Get(fiber.HeaderContentDisposition); !strings.Contains(cd, "bundle.zip") {
		t.Fatalf("expected bundle.zip attachment disposition, got %q", cd)
	}
	zipBytes, _ := io.ReadAll(zipResp.Body)
	_ = zipResp.Body.Close()
	zr, err := zip.NewReader(bytes.NewReader(zipBytes), int64(len(zipBytes)))
	if err != nil {
		t.Fatalf("parse downloaded zip: %v", err)
	}
	foundFile := false
	foundEmpty := false
	for _, f := range zr.File {
		if f.Name == "deep/nested.txt" {
			rc, _ := f.Open()
			body, _ := io.ReadAll(rc)
			_ = rc.Close()
			if string(body) == "nested-zip-payload" {
				foundFile = true
			}
		}
		if f.Name == "empty-sub/" {
			foundEmpty = true
		}
	}
	if !foundFile || !foundEmpty {
		t.Fatalf("zip missing expected entries (foundFile=%v, foundEmpty=%v)", foundFile, foundEmpty)
	}
	_ = os.RemoveAll(nestedDir)

	// 9. Delete file + symlink-safe recursive directory delete
	delFileResp := doJSONReq(t, app, http.MethodPost, "/api/v1/web/sftp/delete", "user-a", map[string]any{
		"sftpId":     openData.SFTPID,
		"remotePath": uploadedPath,
		"isDir":      false,
	})
	if delFileResp.StatusCode != http.StatusNoContent {
		t.Fatalf("delete file status = %d", delFileResp.StatusCode)
	}
	_ = delFileResp.Body.Close()

	// Create a symlink inside subDir pointing to outsideTargetDir and verify recursive delete removes the symlink without deleting outsideTargetDir
	outsideTargetDir := filepath.Join(workDir, "outside-protected")
	if err := os.MkdirAll(outsideTargetDir, 0o755); err != nil {
		t.Fatalf("mkdir outsideTargetDir: %v", err)
	}
	outsideFile := filepath.Join(outsideTargetDir, "keep.txt")
	if err := os.WriteFile(outsideFile, []byte("keep"), 0o644); err != nil {
		t.Fatalf("write outsideFile: %v", err)
	}
	symlinkPath := filepath.Join(subDir, "link-out")
	if err := os.Symlink(outsideTargetDir, symlinkPath); err != nil {
		t.Fatalf("symlink: %v", err)
	}

	symListResp := doJSONReq(t, app, http.MethodPost, "/api/v1/web/sftp/list", "user-a", map[string]any{
		"sftpId": openData.SFTPID,
		"path":   subDir,
	})
	if symListResp.StatusCode != http.StatusOK {
		t.Fatalf("sym list status = %d", symListResp.StatusCode)
	}
	var symListData sftpListResponse
	_ = json.NewDecoder(symListResp.Body).Decode(&symListData)
	_ = symListResp.Body.Close()
	foundSymlink := false
	for _, e := range symListData.Entries {
		if e.Name == "link-out" {
			foundSymlink = true
			if !e.IsSymlink || !strings.HasPrefix(e.Permissions, "l") {
				t.Fatalf("expected symlink entry with 'l' permission prefix, got %+v", e)
			}
		}
	}
	if !foundSymlink {
		t.Fatalf("expected symlink entry in listing: %+v", symListData.Entries)
	}

	delDirResp := doJSONReq(t, app, http.MethodPost, "/api/v1/web/sftp/delete", "user-a", map[string]any{
		"sftpId":     openData.SFTPID,
		"remotePath": subDir,
		"isDir":      true,
	})
	if delDirResp.StatusCode != http.StatusNoContent {
		t.Fatalf("delete dir status = %d", delDirResp.StatusCode)
	}
	_ = delDirResp.Body.Close()
	if _, err := os.Stat(subDir); !os.IsNotExist(err) {
		t.Fatalf("expected %s to be deleted recursively, err=%v", subDir, err)
	}
	if _, err := os.Stat(outsideFile); err != nil {
		t.Fatalf("symlink target file should NOT be deleted by recursive dir delete: %v", err)
	}

	// 10. Close session + CloseUser check
	closeResp := doJSONReq(t, app, http.MethodPost, "/api/v1/web/sftp/close", "user-a", map[string]any{
		"sftpId": openData.SFTPID,
	})
	if closeResp.StatusCode != http.StatusNoContent {
		t.Fatalf("close status = %d", closeResp.StatusCode)
	}
	_ = closeResp.Body.Close()

	afterClose := doJSONReq(t, app, http.MethodPost, "/api/v1/web/sftp/list", "user-a", map[string]any{
		"sftpId": openData.SFTPID,
		"path":   "~",
	})
	if afterClose.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 after close, got %d", afterClose.StatusCode)
	}
	_ = afterClose.Body.Close()

	// Verify CloseUser terminates open SFTP session for that user
	openU := doJSONReq(t, app, http.MethodPost, "/api/v1/web/sftp/open", "user-close", map[string]any{"target": target})
	if openU.StatusCode != http.StatusOK {
		t.Fatalf("openU status = %d", openU.StatusCode)
	}
	var openUData sftpOpenResponse
	_ = json.NewDecoder(openU.Body).Decode(&openUData)
	_ = openU.Body.Close()
	mgr.CloseUser("user-close")
	afterUserClose := doJSONReq(t, app, http.MethodPost, "/api/v1/web/sftp/list", "user-close", map[string]any{
		"sftpId": openUData.SFTPID,
		"path":   "~",
	})
	if afterUserClose.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 after CloseUser, got %d", afterUserClose.StatusCode)
	}
	_ = afterUserClose.Body.Close()

	// 11. Idle reaper test
	idleMgr := newManagerWithIdleConfig(50*time.Millisecond, 15*time.Millisecond)
	defer idleMgr.CloseAll()
	idleApp := newTestApp(idleMgr)

	r2 := doJSONReq(t, idleApp, http.MethodPost, "/api/v1/web/sftp/open", "user-idle", map[string]any{"target": target})
	if r2.StatusCode != http.StatusOK {
		t.Fatalf("idle open status = %d", r2.StatusCode)
	}
	var idleOpen sftpOpenResponse
	_ = json.NewDecoder(r2.Body).Decode(&idleOpen)
	_ = r2.Body.Close()

	deadline := time.Now().Add(2 * time.Second)
	reaped := false
	for time.Now().Before(deadline) {
		idleMgr.mu.Lock()
		_, exists := idleMgr.sftpSessions[idleOpen.SFTPID]
		idleMgr.mu.Unlock()
		if !exists {
			reaped = true
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if !reaped {
		t.Fatal("expected idle SFTP session to be reaped automatically")
	}
}

func TestExecBoundedConcurrencyDeployKeyAndKeygen(t *testing.T) {
	sshSrv := startMockSSHServer(t, testSSHConfig{
		password: "exec-password",
		execHandler: func(cmd string) (int, string, string) {
			if cmd == "slow-check" {
				time.Sleep(40 * time.Millisecond)
				return 0, "done", ""
			}
			if cmd == "fail-cmd" {
				return 42, "", "boom"
			}
			return 0, "ok:" + cmd, ""
		},
	})

	mgr := NewManager()
	defer mgr.CloseAll()
	app := newTestApp(mgr)

	// 1. Exec across 12 targets -> verifies bounded concurrency <= 8
	targets := make([]SSHTarget, 12)
	for i := range targets {
		targets[i] = SSHTarget{
			HostID:   fmt.Sprintf("h-%d", i),
			Name:     fmt.Sprintf("host-%d", i),
			Hostname: "127.0.0.1",
			Port:     sshSrv.port,
			Username: "ops",
			AuthType: "password",
			Password: "exec-password",
		}
	}
	execResp := doJSONReq(t, app, http.MethodPost, "/api/v1/web/ssh/exec", "user-1", map[string]any{
		"targets": targets,
		"command": "slow-check",
	})
	if execResp.StatusCode != http.StatusOK {
		t.Fatalf("exec status = %d", execResp.StatusCode)
	}
	var execData execResponse
	_ = json.NewDecoder(execResp.Body).Decode(&execData)
	_ = execResp.Body.Close()

	if len(execData.Results) != 12 {
		t.Fatalf("expected 12 results, got %d", len(execData.Results))
	}
	if maxSeen := sshSrv.maxActiveExecs.Load(); maxSeen > maxExecConcurrency {
		t.Fatalf("concurrency exceeded %d: max observed %d", maxExecConcurrency, maxSeen)
	}
	for i, r := range execData.Results {
		if r.HostID != fmt.Sprintf("h-%d", i) || r.ExitCode == nil || *r.ExitCode != 0 || r.Stdout != "done" {
			t.Fatalf("unexpected result[%d]: %+v", i, r)
		}
	}

	// Non-zero exit code + unreachable target
	lnClosed, _ := net.Listen("tcp", "127.0.0.1:0")
	_, closedPortStr, _ := net.SplitHostPort(lnClosed.Addr().String())
	closedPort, _ := strconv.Atoi(closedPortStr)
	_ = lnClosed.Close()

	mixedResp := doJSONReq(t, app, http.MethodPost, "/api/v1/web/ssh/exec", "user-1", map[string]any{
		"targets": []SSHTarget{
			{HostID: "ok", Name: "ok", Hostname: "127.0.0.1", Port: sshSrv.port, Username: "ops", AuthType: "password", Password: "exec-password"},
			{HostID: "down", Name: "down", Hostname: "127.0.0.1", Port: uint16(closedPort), Username: "ops", AuthType: "password", Password: "exec-password"},
		},
		"command": "fail-cmd",
	})
	var mixedData execResponse
	_ = json.NewDecoder(mixedResp.Body).Decode(&mixedData)
	_ = mixedResp.Body.Close()
	if len(mixedData.Results) != 2 {
		t.Fatalf("expected 2 results, got %d", len(mixedData.Results))
	}
	if mixedData.Results[0].ExitCode == nil || *mixedData.Results[0].ExitCode != 42 || mixedData.Results[0].Stderr != "boom" {
		t.Fatalf("unexpected exit 42 result: %+v", mixedData.Results[0])
	}
	if mixedData.Results[1].ExitCode != nil || mixedData.Results[1].Error == nil {
		t.Fatalf("expected error on unreachable target: %+v", mixedData.Results[1])
	}

	// 2. Keygen without passphrase and with passphrase
	genPlain := doJSONReq(t, app, http.MethodPost, "/api/v1/web/keys/generate", "user-1", map[string]any{
		"name":    "prod",
		"comment": "ops@portus",
	})
	if genPlain.StatusCode != http.StatusOK {
		t.Fatalf("keygen plain status = %d", genPlain.StatusCode)
	}
	var k1 generateKeyResponse
	_ = json.NewDecoder(genPlain.Body).Decode(&k1)
	_ = genPlain.Body.Close()

	if k1.KeyType != "ed25519" || !strings.HasPrefix(k1.PublicKey, "ssh-ed25519 ") || !strings.HasSuffix(k1.PublicKey, " ops@portus") {
		t.Fatalf("unexpected plain keygen public key: %+v", k1)
	}
	signer1, err := ssh.ParsePrivateKey([]byte(k1.PrivateKey))
	if err != nil {
		t.Fatalf("parse generated plain private key: %v", err)
	}
	pub1, _, _, _, err := ssh.ParseAuthorizedKey([]byte(k1.PublicKey))
	if err != nil {
		t.Fatalf("parse generated public key: %v", err)
	}
	if fp := ssh.FingerprintSHA256(pub1); fp != k1.Fingerprint || !bytes.Equal(signer1.PublicKey().Marshal(), pub1.Marshal()) {
		t.Fatalf("fingerprint or key mismatch: fp=%s want=%s", fp, k1.Fingerprint)
	}

	genEnc := doJSONReq(t, app, http.MethodPost, "/api/v1/web/keys/generate", "user-1", map[string]any{
		"name":       "ci",
		"passphrase": "my-secret-passphrase",
		"comment":    "ci@portus",
	})
	if genEnc.StatusCode != http.StatusOK {
		t.Fatalf("keygen enc status = %d", genEnc.StatusCode)
	}
	var k2 generateKeyResponse
	_ = json.NewDecoder(genEnc.Body).Decode(&k2)
	_ = genEnc.Body.Close()

	if _, err := ssh.ParsePrivateKey([]byte(k2.PrivateKey)); err == nil {
		t.Fatal("expected encrypted private key to fail unencrypted ParsePrivateKey")
	}
	if _, err := ssh.ParsePrivateKeyWithPassphrase([]byte(k2.PrivateKey), []byte("my-secret-passphrase")); err != nil {
		t.Fatalf("parse encrypted private key with passphrase: %v", err)
	}

	// 3. Deploy Key
	deployResp := doJSONReq(t, app, http.MethodPost, "/api/v1/web/ssh/deploy-key", "user-1", map[string]any{
		"target": SSHTarget{
			Hostname: "127.0.0.1",
			Port:     sshSrv.port,
			Username: "ops",
			AuthType: "password",
			Password: "exec-password",
		},
		"publicKey": k1.PublicKey,
	})
	if deployResp.StatusCode != http.StatusOK {
		t.Fatalf("deploy-key status = %d", deployResp.StatusCode)
	}
	var deployData deployKeyResponse
	_ = json.NewDecoder(deployResp.Body).Decode(&deployData)
	_ = deployResp.Body.Close()
	if !deployData.Success {
		t.Fatalf("expected deploy-key success, got %+v", deployData)
	}

	sshSrv.mu.Lock()
	lastCmd := sshSrv.execCommands[len(sshSrv.execCommands)-1]
	sshSrv.mu.Unlock()
	if !strings.Contains(lastCmd, "authorized_keys") || !strings.Contains(lastCmd, k1.PublicKey) {
		t.Fatalf("unexpected deploy-key command: %q", lastCmd)
	}

	// Reject multiline public key
	badDeploy := doJSONReq(t, app, http.MethodPost, "/api/v1/web/ssh/deploy-key", "user-1", map[string]any{
		"target": SSHTarget{
			Hostname: "127.0.0.1",
			Port:     sshSrv.port,
			Username: "ops",
			AuthType: "password",
			Password: "exec-password",
		},
		"publicKey": k1.PublicKey + "\nssh-ed25519 AAAA injected",
	})
	if badDeploy.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 for multiline publicKey, got %d", badDeploy.StatusCode)
	}
	_ = badDeploy.Body.Close()
}
