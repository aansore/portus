package webssh

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/pem"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/gofiber/fiber/v2"
	"golang.org/x/crypto/ssh"
)

const (
	maxExecConcurrency = 8
	execTimeout        = 60 * time.Second
	maxExecOutputBytes = 4 * 1024 * 1024 // 4 MiB per stream
)

type execRequest struct {
	Targets []SSHTarget `json:"targets"`
	Command string      `json:"command"`
}

// ExecHostResult matches Portus's camelCase SnippetExecHostResult DTO.
type ExecHostResult struct {
	HostID   string  `json:"hostId"`
	HostName string  `json:"hostName"`
	ExitCode *int    `json:"exitCode"`
	Stdout   string  `json:"stdout"`
	Stderr   string  `json:"stderr"`
	Error    *string `json:"error,omitempty"`
}

type execResponse struct {
	Results []ExecHostResult `json:"results"`
}

type deployKeyRequest struct {
	Target    SSHTarget `json:"target"`
	PublicKey string    `json:"publicKey"`
}

type deployKeyResponse struct {
	Success bool   `json:"success"`
	Message string `json:"message"`
}

type generateKeyRequest struct {
	Name       string `json:"name"`
	Passphrase string `json:"passphrase"`
	Comment    string `json:"comment"`
}

type generateKeyResponse struct {
	KeyType     string `json:"keyType"`
	PublicKey   string `json:"publicKey"`
	PrivateKey  string `json:"privateKey"`
	Fingerprint string `json:"fingerprint"`
}

type limitedBuffer struct {
	buf bytes.Buffer
	max int
}

func (l *limitedBuffer) Write(p []byte) (int, error) {
	rem := l.max - l.buf.Len()
	if rem > 0 {
		if len(p) > rem {
			l.buf.Write(p[:rem])
		} else {
			l.buf.Write(p)
		}
	}
	return len(p), nil
}

func (l *limitedBuffer) String() string {
	return l.buf.String()
}

func execRemoteCommand(ctx context.Context, target SSHTarget, command string) (int, string, string, error) {
	runCtx, cancel := context.WithTimeout(ctx, execTimeout)
	defer cancel()

	chain, err := dialSSHChain(runCtx, target)
	if err != nil {
		return 0, "", "", err
	}
	defer chain.Close()

	sess, err := chain.target().NewSession()
	if err != nil {
		return 0, "", "", fmt.Errorf("open ssh session: %w", err)
	}
	defer func() { _ = sess.Close() }()

	stdout := &limitedBuffer{max: maxExecOutputBytes}
	stderr := &limitedBuffer{max: maxExecOutputBytes}
	sess.Stdout = stdout
	sess.Stderr = stderr

	runErrCh := make(chan error, 1)
	go func() {
		runErrCh <- sess.Run(command)
	}()

	var runErr error
	select {
	case runErr = <-runErrCh:
	case <-runCtx.Done():
		_ = sess.Close()
		chain.Close()
		<-runErrCh
		return 0, stdout.String(), stderr.String(), runCtx.Err()
	}

	if runErr == nil {
		return 0, stdout.String(), stderr.String(), nil
	}

	var exitErr *ssh.ExitError
	if errors.As(runErr, &exitErr) {
		return exitErr.ExitStatus(), stdout.String(), stderr.String(), nil
	}
	return 0, stdout.String(), stderr.String(), runErr
}

// HandleExec handles POST /api/v1/web/ssh/exec with bounded concurrency (8).
func (m *Manager) HandleExec(c *fiber.Ctx) error {
	if _, _, ok := authIdentity(c); !ok {
		return c.Status(fiber.StatusUnauthorized).JSON(errorResponse{Error: "unauthorized"})
	}

	var req execRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "invalid request body"})
	}
	if len(req.Targets) == 0 {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "at least one target is required"})
	}
	if strings.TrimSpace(req.Command) == "" {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "command is required"})
	}

	results := make([]ExecHostResult, len(req.Targets))
	sem := make(chan struct{}, maxExecConcurrency)
	var wg sync.WaitGroup
	baseCtx := c.UserContext()

	for i, target := range req.Targets {
		wg.Add(1)
		go func(idx int, t SSHTarget) {
			defer wg.Done()

			select {
			case sem <- struct{}{}:
			case <-baseCtx.Done():
				errMsg := baseCtx.Err().Error()
				hostName := strings.TrimSpace(t.Name)
				if hostName == "" {
					hostName = strings.TrimSpace(t.Hostname)
				}
				results[idx] = ExecHostResult{
					HostID:   t.HostID,
					HostName: hostName,
					Error:    &errMsg,
				}
				return
			}
			defer func() { <-sem }()

			hostName := strings.TrimSpace(t.Name)
			if hostName == "" {
				hostName = strings.TrimSpace(t.Hostname)
			}

			code, stdout, stderr, err := execRemoteCommand(baseCtx, t, req.Command)
			if err != nil {
				errMsg := err.Error()
				results[idx] = ExecHostResult{
					HostID:   t.HostID,
					HostName: hostName,
					Stdout:   stdout,
					Stderr:   stderr,
					Error:    &errMsg,
				}
				return
			}

			exitCode := code
			results[idx] = ExecHostResult{
				HostID:   t.HostID,
				HostName: hostName,
				ExitCode: &exitCode,
				Stdout:   stdout,
				Stderr:   stderr,
			}
		}(i, target)
	}

	wg.Wait()
	return c.Status(fiber.StatusOK).JSON(execResponse{Results: results})
}

// HandleDeployKey handles POST /api/v1/web/ssh/deploy-key.
func (m *Manager) HandleDeployKey(c *fiber.Ctx) error {
	if _, _, ok := authIdentity(c); !ok {
		return c.Status(fiber.StatusUnauthorized).JSON(errorResponse{Error: "unauthorized"})
	}

	var req deployKeyRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "invalid request body"})
	}
	normTarget, err := normalizeTarget(req.Target)
	if err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: err.Error()})
	}

	pubKey := strings.TrimSpace(req.PublicKey)
	if pubKey == "" {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "publicKey is required"})
	}
	if strings.ContainsAny(pubKey, "\r\n\x00") {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "publicKey must be a single line"})
	}

	escaped := strings.ReplaceAll(pubKey, "'", "'\"'\"'")
	cmd := fmt.Sprintf(
		"mkdir -p ~/.ssh && chmod 700 ~/.ssh && touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys && (grep -qxF '%s' ~/.ssh/authorized_keys || printf '%%s\\n' '%s' >> ~/.ssh/authorized_keys)",
		escaped, escaped,
	)

	code, _, stderr, err := execRemoteCommand(c.UserContext(), req.Target, cmd)
	if err != nil {
		return c.Status(fiber.StatusBadGateway).JSON(errorResponse{Error: err.Error()})
	}

	if code == 0 {
		return c.Status(fiber.StatusOK).JSON(deployKeyResponse{
			Success: true,
			Message: fmt.Sprintf("Deployed public key to %s@%s (~/.ssh/authorized_keys).", normTarget.Username, normTarget.Hostname),
		})
	}

	return c.Status(fiber.StatusOK).JSON(deployKeyResponse{
		Success: false,
		Message: fmt.Sprintf("Remote command exited with code %d: %s", code, strings.TrimSpace(stderr)),
	})
}

// HandleGenerateEd25519 handles POST /api/v1/web/keys/generate.
func (m *Manager) HandleGenerateEd25519(c *fiber.Ctx) error {
	if _, _, ok := authIdentity(c); !ok {
		return c.Status(fiber.StatusUnauthorized).JSON(errorResponse{Error: "unauthorized"})
	}

	var req generateKeyRequest
	if len(bytes.TrimSpace(c.Body())) > 0 {
		if err := c.BodyParser(&req); err != nil {
			return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "invalid request body"})
		}
	}

	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(errorResponse{Error: "failed to generate ed25519 keypair"})
	}

	sshPub, err := ssh.NewPublicKey(pub)
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(errorResponse{Error: "failed to encode ssh public key"})
	}

	comment := sanitizeKeyComment(req.Comment)
	if comment == "" {
		comment = sanitizeKeyComment(req.Name)
	}
	if comment == "" {
		comment = "portus"
	}

	publicKey := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(sshPub)))
	if comment != "" {
		publicKey = publicKey + " " + comment
	}
	fingerprint := ssh.FingerprintSHA256(sshPub)

	var block *pem.Block
	if req.Passphrase != "" {
		block, err = ssh.MarshalPrivateKeyWithPassphrase(priv, comment, []byte(req.Passphrase))
	} else {
		block, err = ssh.MarshalPrivateKey(priv, comment)
	}
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(errorResponse{Error: "failed to marshal openssh private key"})
	}

	privateKey := string(pem.EncodeToMemory(block))

	return c.Status(fiber.StatusOK).JSON(generateKeyResponse{
		KeyType:     "ed25519",
		PublicKey:   publicKey,
		PrivateKey:  privateKey,
		Fingerprint: fingerprint,
	})
}

func sanitizeKeyComment(raw string) string {
	cleaned := strings.NewReplacer("\r", "", "\n", "", "\x00", "").Replace(raw)
	return strings.TrimSpace(cleaned)
}
