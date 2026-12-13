package webssh

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gofiber/contrib/websocket"
	"github.com/gofiber/fiber/v2"
	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
	"golang.org/x/net/proxy"
)

const (
	localUserID   = "user_id"
	localDeviceID = "device_id"

	defaultSSHPort        uint16 = 22
	defaultHTTPProxyPort  uint16 = 8080
	defaultSOCKS5Port     uint16 = 1080
	dialTimeout                  = 15 * time.Second
	keepaliveInterval            = 30 * time.Second
	defaultSFTPIdleTTL           = 30 * time.Minute
	defaultSFTPSweepEvery        = 1 * time.Minute
	maxJumpHops                  = 16
	maxHTTPConnectHeaders        = 16 * 1024
)

type errorResponse struct {
	Error string `json:"error"`
}

// SSHTarget describes a transient SSH connection target supplied per-request by the web client.
// Credentials remain strictly in memory for the lifetime of the active operation/session.
type SSHTarget struct {
	HostID        string      `json:"hostId"`
	Name          string      `json:"name"`
	Hostname      string      `json:"hostname"`
	Port          uint16      `json:"port"`
	Username      string      `json:"username"`
	AuthType      string      `json:"authType"` // "password" | "key" | "certificate"
	Password      string      `json:"password,omitempty"`
	PrivateKey    string      `json:"privateKey,omitempty"`
	Passphrase    string      `json:"passphrase,omitempty"`
	Certificate   string      `json:"certificate,omitempty"`
	ProxyType     string      `json:"proxyType,omitempty"` // "none" | "http" | "socks5"
	ProxyHost     string      `json:"proxyHost,omitempty"`
	ProxyPort     uint16      `json:"proxyPort,omitempty"`
	ProxyUsername string      `json:"proxyUsername,omitempty"`
	ProxyPassword string      `json:"proxyPassword,omitempty"`
	JumpChain     []SSHTarget `json:"jumpChain,omitempty"`
}

type wsSession struct {
	id       string
	userID   string
	deviceID string
	closeFn  func()
}

type sftpSession struct {
	id       string
	userID   string
	deviceID string
	homeDir  string
	client   *sftp.Client
	chain    *sshChain

	mu       sync.Mutex
	lastUsed time.Time
	closed   bool
}

func (s *sftpSession) touch() {
	s.mu.Lock()
	s.lastUsed = time.Now().UTC()
	s.mu.Unlock()
}

func (s *sftpSession) isIdle(now time.Time, ttl time.Duration) bool {
	s.mu.Lock()
	idle := !s.closed && now.Sub(s.lastUsed) > ttl
	s.mu.Unlock()
	return idle
}

func (s *sftpSession) close() {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.closed = true
	client := s.client
	chain := s.chain
	s.mu.Unlock()

	if client != nil {
		_ = client.Close()
	}
	if chain != nil {
		chain.Close()
	}
}

// Manager tracks active WebSocket SSH terminal sessions and SFTP sessions keyed by session ID
// and associated (userID, deviceID) ownership, with idle SFTP reaping and revocation hooks.
type Manager struct {
	mu            sync.Mutex
	wsSessions    map[string]*wsSession
	sftpSessions  map[string]*sftpSession
	sftpIdleTTL   time.Duration
	sweepInterval time.Duration

	stopCh     chan struct{}
	reaperDone chan struct{}
	stopOnce   sync.Once
}

// NewManager creates a Manager with a 30-minute idle SFTP reaper.
func NewManager() *Manager {
	return newManagerWithIdleConfig(defaultSFTPIdleTTL, defaultSFTPSweepEvery)
}

func newManagerWithIdleConfig(idleTTL, sweepInterval time.Duration) *Manager {
	if idleTTL <= 0 {
		idleTTL = defaultSFTPIdleTTL
	}
	if sweepInterval <= 0 {
		sweepInterval = defaultSFTPSweepEvery
	}
	m := &Manager{
		wsSessions:    make(map[string]*wsSession),
		sftpSessions:  make(map[string]*sftpSession),
		sftpIdleTTL:   idleTTL,
		sweepInterval: sweepInterval,
		stopCh:        make(chan struct{}),
		reaperDone:    make(chan struct{}),
	}
	go m.reapIdleSFTPLoop()
	return m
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

func (m *Manager) reapIdleSFTPLoop() {
	defer close(m.reaperDone)
	ticker := time.NewTicker(m.sweepInterval)
	defer ticker.Stop()

	for {
		select {
		case <-m.stopCh:
			return
		case now := <-ticker.C:
			m.reapIdleSFTP(now.UTC())
		}
	}
}

func (m *Manager) reapIdleSFTP(now time.Time) {
	var expired []*sftpSession

	m.mu.Lock()
	for id, sess := range m.sftpSessions {
		if sess.isIdle(now, m.sftpIdleTTL) {
			delete(m.sftpSessions, id)
			expired = append(expired, sess)
		}
	}
	m.mu.Unlock()

	for _, sess := range expired {
		sess.close()
	}
}

func (m *Manager) registerWSSession(sess *wsSession) {
	m.mu.Lock()
	select {
	case <-m.stopCh:
		m.mu.Unlock()
		if sess.closeFn != nil {
			sess.closeFn()
		}
		return
	default:
	}
	m.wsSessions[sess.id] = sess
	m.mu.Unlock()
}

func (m *Manager) unregisterWSSession(id string) {
	m.mu.Lock()
	delete(m.wsSessions, id)
	m.mu.Unlock()
}

func (m *Manager) registerSFTPSession(sess *sftpSession) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	select {
	case <-m.stopCh:
		return false
	default:
	}
	m.sftpSessions[sess.id] = sess
	return true
}

// CloseUser terminates all active WebSocket SSH and SFTP sessions belonging to userID.
func (m *Manager) CloseUser(userID string) {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return
	}

	var wsToClose []*wsSession
	var sftpToClose []*sftpSession

	m.mu.Lock()
	for id, sess := range m.wsSessions {
		if sess.userID == userID {
			delete(m.wsSessions, id)
			wsToClose = append(wsToClose, sess)
		}
	}
	for id, sess := range m.sftpSessions {
		if sess.userID == userID {
			delete(m.sftpSessions, id)
			sftpToClose = append(sftpToClose, sess)
		}
	}
	m.mu.Unlock()

	for _, s := range wsToClose {
		if s.closeFn != nil {
			s.closeFn()
		}
	}
	for _, s := range sftpToClose {
		s.close()
	}
}

// CloseDevice terminates all active WebSocket SSH and SFTP sessions belonging to (userID, deviceID).
func (m *Manager) CloseDevice(userID, deviceID string) {
	userID = strings.TrimSpace(userID)
	deviceID = strings.TrimSpace(deviceID)
	if userID == "" || deviceID == "" {
		return
	}

	var wsToClose []*wsSession
	var sftpToClose []*sftpSession

	m.mu.Lock()
	for id, sess := range m.wsSessions {
		if sess.userID == userID && sess.deviceID == deviceID {
			delete(m.wsSessions, id)
			wsToClose = append(wsToClose, sess)
		}
	}
	for id, sess := range m.sftpSessions {
		if sess.userID == userID && sess.deviceID == deviceID {
			delete(m.sftpSessions, id)
			sftpToClose = append(sftpToClose, sess)
		}
	}
	m.mu.Unlock()

	for _, s := range wsToClose {
		if s.closeFn != nil {
			s.closeFn()
		}
	}
	for _, s := range sftpToClose {
		s.close()
	}
}

// CloseAll stops the idle SFTP reaper and closes every active WebSocket SSH and SFTP session.
func (m *Manager) CloseAll() {
	m.stopOnce.Do(func() {
		close(m.stopCh)
	})
	<-m.reaperDone

	m.mu.Lock()
	wsToClose := make([]*wsSession, 0, len(m.wsSessions))
	for id, sess := range m.wsSessions {
		delete(m.wsSessions, id)
		wsToClose = append(wsToClose, sess)
	}
	sftpToClose := make([]*sftpSession, 0, len(m.sftpSessions))
	for id, sess := range m.sftpSessions {
		delete(m.sftpSessions, id)
		sftpToClose = append(sftpToClose, sess)
	}
	m.mu.Unlock()

	for _, s := range wsToClose {
		if s.closeFn != nil {
			s.closeFn()
		}
	}
	for _, s := range sftpToClose {
		s.close()
	}
}

func authIdentity(c *fiber.Ctx) (userID, deviceID string, ok bool) {
	rawUser, _ := c.Locals(localUserID).(string)
	rawDevice, _ := c.Locals(localDeviceID).(string)
	userID = strings.Clone(strings.TrimSpace(rawUser))
	deviceID = strings.Clone(strings.TrimSpace(rawDevice))
	if userID == "" {
		return "", "", false
	}
	return userID, deviceID, true
}

func authWSIdentity(c *websocket.Conn) (userID, deviceID string, ok bool) {
	rawUser, _ := c.Locals(localUserID).(string)
	rawDevice, _ := c.Locals(localDeviceID).(string)
	userID = strings.TrimSpace(rawUser)
	deviceID = strings.TrimSpace(rawDevice)
	if userID == "" {
		return "", "", false
	}
	return userID, deviceID, true
}

// sshChain holds the ordered SSH clients from outermost bastion to final target.
type sshChain struct {
	clients       []*ssh.Client
	stopKeepalive chan struct{}
	keepaliveDone chan struct{}
	closeOnce     sync.Once
}

func (c *sshChain) target() *ssh.Client {
	return c.clients[len(c.clients)-1]
}

func (c *sshChain) startKeepalive() {
	if c.stopKeepalive == nil {
		return
	}
	go func() {
		defer close(c.keepaliveDone)
		ticker := time.NewTicker(keepaliveInterval)
		defer ticker.Stop()

		for {
			select {
			case <-c.stopKeepalive:
				return
			case <-ticker.C:
				for _, client := range c.clients {
					_, _, _ = client.SendRequest("keepalive@openssh.com", true, nil)
				}
			}
		}
	}()
}

func (c *sshChain) Close() {
	c.closeOnce.Do(func() {
		if c.stopKeepalive != nil {
			close(c.stopKeepalive)
		}
		for i := len(c.clients) - 1; i >= 0; i-- {
			if c.clients[i] != nil {
				_ = c.clients[i].Close()
			}
		}
		if c.keepaliveDone != nil {
			<-c.keepaliveDone
		}
	})
}

func flattenHopChain(target SSHTarget, depth int) ([]SSHTarget, error) {
	if depth > maxJumpHops {
		return nil, fmt.Errorf("jumpChain depth exceeds maximum of %d", maxJumpHops)
	}
	var hops []SSHTarget
	for _, jump := range target.JumpChain {
		sub, err := flattenHopChain(jump, depth+1)
		if err != nil {
			return nil, err
		}
		hops = append(hops, sub...)
	}
	node := target
	node.JumpChain = nil
	hops = append(hops, node)
	if len(hops) > maxJumpHops {
		return nil, fmt.Errorf("jumpChain exceeds maximum of %d hops", maxJumpHops)
	}
	return hops, nil
}

func normalizeTarget(t SSHTarget) (SSHTarget, error) {
	t.Hostname = strings.TrimSpace(t.Hostname)
	t.Hostname = strings.TrimPrefix(t.Hostname, "[")
	t.Hostname = strings.TrimSuffix(t.Hostname, "]")
	if t.Hostname == "" || strings.ContainsAny(t.Hostname, "\r\n\x00") {
		return t, errors.New("hostname is required")
	}
	if t.Port == 0 {
		t.Port = defaultSSHPort
	}
	t.Username = strings.TrimSpace(t.Username)
	if t.Username == "" || strings.ContainsAny(t.Username, "\r\n\x00") {
		return t, errors.New("username is required")
	}
	t.AuthType = strings.ToLower(strings.TrimSpace(t.AuthType))
	if t.AuthType == "" {
		t.AuthType = "password"
	}
	t.ProxyType = strings.ToLower(strings.TrimSpace(t.ProxyType))
	if t.ProxyType == "" {
		t.ProxyType = "none"
	}
	t.ProxyHost = strings.TrimSpace(t.ProxyHost)
	t.ProxyHost = strings.TrimPrefix(t.ProxyHost, "[")
	t.ProxyHost = strings.TrimSuffix(t.ProxyHost, "]")
	if strings.ContainsAny(t.ProxyHost, "\r\n\x00") {
		return t, errors.New("invalid proxyHost")
	}
	return t, nil
}

func buildAuthMethods(target SSHTarget) ([]ssh.AuthMethod, error) {
	switch target.AuthType {
	case "password":
		password := target.Password
		return []ssh.AuthMethod{
			ssh.Password(password),
			ssh.KeyboardInteractive(func(user, instruction string, questions []string, echos []bool) ([]string, error) {
				answers := make([]string, len(questions))
				for i := range questions {
					answers[i] = password
				}
				return answers, nil
			}),
		}, nil

	case "key":
		if strings.TrimSpace(target.PrivateKey) == "" {
			return nil, errors.New("privateKey is required for key auth")
		}
		signer, err := parsePrivateKey(target.PrivateKey, target.Passphrase)
		if err != nil {
			return nil, err
		}
		return []ssh.AuthMethod{ssh.PublicKeys(signer)}, nil

	case "certificate":
		if strings.TrimSpace(target.PrivateKey) == "" {
			return nil, errors.New("privateKey is required for certificate auth")
		}
		if strings.TrimSpace(target.Certificate) == "" {
			return nil, errors.New("certificate is required for certificate auth")
		}
		signer, err := parsePrivateKey(target.PrivateKey, target.Passphrase)
		if err != nil {
			return nil, err
		}
		pubKey, _, _, _, err := ssh.ParseAuthorizedKey([]byte(strings.TrimSpace(target.Certificate)))
		if err != nil {
			return nil, fmt.Errorf("invalid OpenSSH certificate: %w", err)
		}
		cert, ok := pubKey.(*ssh.Certificate)
		if !ok {
			return nil, errors.New("provided certificate is not an OpenSSH certificate")
		}
		certSigner, err := ssh.NewCertSigner(cert, signer)
		if err != nil {
			return nil, fmt.Errorf("certificate does not match private key: %w", err)
		}
		return []ssh.AuthMethod{ssh.PublicKeys(certSigner)}, nil

	default:
		return nil, fmt.Errorf("unsupported authType %q", target.AuthType)
	}
}

func parsePrivateKey(pemText, passphrase string) (ssh.Signer, error) {
	if passphrase != "" {
		signer, err := ssh.ParsePrivateKeyWithPassphrase([]byte(pemText), []byte(passphrase))
		if err != nil {
			return nil, fmt.Errorf("failed to parse encrypted private key: %w", err)
		}
		return signer, nil
	}
	signer, err := ssh.ParsePrivateKey([]byte(pemText))
	if err != nil {
		return nil, fmt.Errorf("failed to parse private key: %w", err)
	}
	return signer, nil
}

func dialSSHChain(ctx context.Context, target SSHTarget) (*sshChain, error) {
	rawHops, err := flattenHopChain(target, 0)
	if err != nil {
		return nil, err
	}

	type preparedHop struct {
		target SSHTarget
		cfg    *ssh.ClientConfig
		addr   string
	}

	hops := make([]preparedHop, 0, len(rawHops))
	for i, raw := range rawHops {
		norm, err := normalizeTarget(raw)
		if err != nil {
			return nil, fmt.Errorf("hop %d (%s): %w", i+1, raw.Hostname, err)
		}
		authMethods, err := buildAuthMethods(norm)
		if err != nil {
			return nil, fmt.Errorf("hop %d (%s): %w", i+1, norm.Hostname, err)
		}
		cfg := &ssh.ClientConfig{
			User: norm.Username,
			Auth: authMethods,
			// Web mode uses InsecureIgnoreHostKey because browser clients lack persistent local
			// known_hosts state and the gateway does not store user credentials or host keys on disk;
			// TOFU host-key verification lives on the native Tauri/Rust desktop and mobile clients.
			HostKeyCallback: ssh.InsecureIgnoreHostKey(),
			Timeout:         dialTimeout,
		}
		addr := net.JoinHostPort(norm.Hostname, strconv.Itoa(int(norm.Port)))
		hops = append(hops, preparedHop{
			target: norm,
			cfg:    cfg,
			addr:   addr,
		})
	}

	clients := make([]*ssh.Client, 0, len(hops))
	closeClients := func() {
		for i := len(clients) - 1; i >= 0; i-- {
			_ = clients[i].Close()
		}
	}

	for i, hop := range hops {
		hopCtx, cancel := context.WithTimeout(ctx, dialTimeout)
		var conn net.Conn
		var dialErr error

		if i == 0 {
			conn, dialErr = dialTCPWithProxy(hopCtx, hop.target, hop.addr)
		} else {
			prev := clients[len(clients)-1]
			conn, dialErr = dialViaClient(hopCtx, prev, hop.addr)
		}

		if dialErr != nil {
			cancel()
			closeClients()
			return nil, fmt.Errorf("connect to %s: %w", hop.addr, dialErr)
		}

		client, sshErr := handshakeSSHConn(hopCtx, conn, hop.addr, hop.cfg)
		cancel()
		if sshErr != nil {
			_ = conn.Close()
			closeClients()
			return nil, fmt.Errorf("ssh handshake with %s: %w", hop.addr, sshErr)
		}

		clients = append(clients, client)
	}

	chain := &sshChain{
		clients:       clients,
		stopKeepalive: make(chan struct{}),
		keepaliveDone: make(chan struct{}),
	}
	chain.startKeepalive()
	return chain, nil
}

func dialViaClient(ctx context.Context, client *ssh.Client, addr string) (net.Conn, error) {
	type result struct {
		conn net.Conn
		err  error
	}
	ch := make(chan result, 1)
	go func() {
		c, err := client.Dial("tcp", addr)
		ch <- result{conn: c, err: err}
	}()

	select {
	case res := <-ch:
		return res.conn, res.err
	case <-ctx.Done():
		// Close client in caller on error; drain result asynchronously so an eventual return closes cleanly.
		go func() {
			if res := <-ch; res.conn != nil {
				_ = res.conn.Close()
			}
		}()
		return nil, ctx.Err()
	}
}

func handshakeSSHConn(ctx context.Context, conn net.Conn, addr string, cfg *ssh.ClientConfig) (*ssh.Client, error) {
	if deadline, ok := ctx.Deadline(); ok {
		// Direct net.Conn honors deadlines; ssh.tcpChanConn returns an error and is bounded by ctx select below.
		_ = conn.SetDeadline(deadline)
	}

	type result struct {
		client *ssh.Client
		err    error
	}
	ch := make(chan result, 1)
	go func() {
		sshConn, chans, reqs, err := ssh.NewClientConn(conn, addr, cfg)
		if err != nil {
			ch <- result{err: err}
			return
		}
		_ = conn.SetDeadline(time.Time{})
		ch <- result{client: ssh.NewClient(sshConn, chans, reqs)}
	}()

	select {
	case res := <-ch:
		return res.client, res.err
	case <-ctx.Done():
		_ = conn.Close()
		go func() {
			if res := <-ch; res.client != nil {
				_ = res.client.Close()
			}
		}()
		return nil, ctx.Err()
	}
}

func dialTCPWithProxy(ctx context.Context, target SSHTarget, targetAddr string) (net.Conn, error) {
	switch target.ProxyType {
	case "", "none":
		d := &net.Dialer{Timeout: dialTimeout}
		return d.DialContext(ctx, "tcp", targetAddr)

	case "http":
		if target.ProxyHost == "" {
			return nil, errors.New("proxyHost is required for http proxy")
		}
		port := target.ProxyPort
		if port == 0 {
			port = defaultHTTPProxyPort
		}
		proxyAddr := net.JoinHostPort(target.ProxyHost, strconv.Itoa(int(port)))
		return dialHTTPConnect(ctx, proxyAddr, targetAddr, target.ProxyUsername, target.ProxyPassword)

	case "socks5":
		if target.ProxyHost == "" {
			return nil, errors.New("proxyHost is required for socks5 proxy")
		}
		port := target.ProxyPort
		if port == 0 {
			port = defaultSOCKS5Port
		}
		proxyAddr := net.JoinHostPort(target.ProxyHost, strconv.Itoa(int(port)))
		return dialSOCKS5(ctx, proxyAddr, targetAddr, target.ProxyUsername, target.ProxyPassword)

	default:
		return nil, fmt.Errorf("unsupported proxyType %q", target.ProxyType)
	}
}

func dialHTTPConnect(ctx context.Context, proxyAddr, targetAddr, username, password string) (net.Conn, error) {
	d := &net.Dialer{Timeout: dialTimeout}
	conn, err := d.DialContext(ctx, "tcp", proxyAddr)
	if err != nil {
		return nil, fmt.Errorf("http proxy dial %s: %w", proxyAddr, err)
	}

	deadline := time.Now().Add(dialTimeout)
	if ctxDeadline, ok := ctx.Deadline(); ok && ctxDeadline.Before(deadline) {
		deadline = ctxDeadline
	}
	_ = conn.SetDeadline(deadline)

	var req strings.Builder
	req.WriteString("CONNECT ")
	req.WriteString(targetAddr)
	req.WriteString(" HTTP/1.1\r\nHost: ")
	req.WriteString(targetAddr)
	req.WriteString("\r\n")
	if username != "" || password != "" {
		creds := base64.StdEncoding.EncodeToString([]byte(username + ":" + password))
		req.WriteString("Proxy-Authorization: Basic ")
		req.WriteString(creds)
		req.WriteString("\r\n")
	}
	req.WriteString("\r\n")

	if _, err := conn.Write([]byte(req.String())); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("http proxy CONNECT write: %w", err)
	}

	// Read response headers byte-by-byte until \r\n\r\n so we never over-read the SSH server banner.
	headerBuf := make([]byte, 0, 256)
	var b [1]byte
	for {
		n, readErr := conn.Read(b[:])
		if n > 0 {
			headerBuf = append(headerBuf, b[0])
			if bytes.HasSuffix(headerBuf, []byte("\r\n\r\n")) {
				break
			}
			if len(headerBuf) > maxHTTPConnectHeaders {
				_ = conn.Close()
				return nil, errors.New("http proxy CONNECT response headers exceeded 16 KiB")
			}
		}
		if readErr != nil {
			_ = conn.Close()
			return nil, fmt.Errorf("http proxy CONNECT read: %w", readErr)
		}
	}

	_ = conn.SetDeadline(time.Time{})

	firstLineEnd := bytes.Index(headerBuf, []byte("\r\n"))
	if firstLineEnd < 0 {
		_ = conn.Close()
		return nil, errors.New("http proxy returned malformed response")
	}
	statusLine := string(headerBuf[:firstLineEnd])
	parts := strings.SplitN(statusLine, " ", 3)
	if len(parts) < 2 || !strings.HasPrefix(parts[0], "HTTP/") || parts[1] != "200" {
		_ = conn.Close()
		return nil, fmt.Errorf("http proxy CONNECT rejected: %s", statusLine)
	}

	return conn, nil
}

func dialSOCKS5(ctx context.Context, proxyAddr, targetAddr, username, password string) (net.Conn, error) {
	var auth *proxy.Auth
	if username != "" || password != "" {
		auth = &proxy.Auth{
			User:     username,
			Password: password,
		}
	}
	forward := &net.Dialer{Timeout: dialTimeout}
	dialer, err := proxy.SOCKS5("tcp", proxyAddr, auth, forward)
	if err != nil {
		return nil, fmt.Errorf("socks5 proxy setup: %w", err)
	}
	if cd, ok := dialer.(proxy.ContextDialer); ok {
		return cd.DialContext(ctx, "tcp", targetAddr)
	}
	return dialer.Dial("tcp", targetAddr)
}
