package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"math/big"
	"strings"
	"time"

	"github.com/aansore/portus/server/internal/models"
	"github.com/aansore/portus/server/internal/storage"
	"github.com/google/uuid"
	"golang.org/x/crypto/argon2"
	"golang.org/x/crypto/hkdf"
)

const (
	hkdfInfoAuthVerifier  = "portus-v1-auth-verifier"
	defaultKdfSaltBytes   = 16
	generatedAdminPassLen = 18
	adminPassAlphabet     = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"
)

// DefaultKdfParams returns the standard client-compatible Argon2id parameters.
func DefaultKdfParams() models.KdfParams {
	return models.KdfParams{
		MemoryKiB:   65536,
		Iterations:  3,
		Parallelism: 1,
	}
}

// GenerateKdfSalt generates 16 random bytes and their standard base64 encoding
// matching Rust/Web client expectations.
func GenerateKdfSalt() ([]byte, string, error) {
	salt := make([]byte, defaultKdfSaltBytes)
	if _, err := rand.Read(salt); err != nil {
		return nil, "", err
	}
	return salt, base64.StdEncoding.EncodeToString(salt), nil
}

// DeriveAuthVerifier derives the base64-encoded auth_verifier from a master password,
// raw salt bytes, and Argon2id parameters using Argon2id + HKDF-SHA256, matching
// the Rust and Web client KDF pipeline identically.
func DeriveAuthVerifier(password string, salt []byte, params models.KdfParams) (string, error) {
	if password == "" {
		return "", fmt.Errorf("password cannot be empty")
	}
	if len(salt) < 8 {
		return "", fmt.Errorf("salt must be at least 8 bytes")
	}
	if params.MemoryKiB == 0 || params.Iterations == 0 || params.Parallelism == 0 || params.Parallelism > 255 {
		return "", fmt.Errorf("invalid argon2id kdf parameters")
	}

	masterKey := argon2.IDKey(
		[]byte(password),
		salt,
		params.Iterations,
		params.MemoryKiB,
		uint8(params.Parallelism),
		32,
	)
	defer clear(masterKey)

	hk := hkdf.New(sha256.New, masterKey, nil, []byte(hkdfInfoAuthVerifier))
	authVerifier := make([]byte, 32)
	defer clear(authVerifier)
	if _, err := io.ReadFull(hk, authVerifier); err != nil {
		return "", fmt.Errorf("hkdf expand auth_verifier: %w", err)
	}

	return base64.StdEncoding.EncodeToString(authVerifier), nil
}

// EnsureAdminUser guarantees that at least one active admin user exists on startup.
// If CountAdmins == 0, it either promotes an existing user matching the normalized email
// to active admin, or creates a new admin user (generating an 18-character random password
// with MustChangePassword=true when password is empty).
func EnsureAdminUser(ctx context.Context, store storage.Store, email, password string) (created bool, generatedPassword string, err error) {
	adminCount, err := store.CountAdmins(ctx)
	if err != nil {
		return false, "", err
	}
	if adminCount > 0 {
		return false, "", nil
	}

	if strings.TrimSpace(email) == "" {
		email = "admin@portus.local"
	}
	normalizedEmail, ok := normalizeEmail(email)
	if !ok {
		return false, "", fmt.Errorf("invalid admin email %q", email)
	}

	existing, err := store.GetUserByEmail(ctx, normalizedEmail)
	if err == nil {
		adminRole := models.RoleAdmin
		disabledFalse := false
		if _, err := store.UpdateUser(ctx, existing.ID, nil, &adminRole, &disabledFalse); err != nil {
			return false, "", err
		}
		return false, "", nil
	}
	if !errors.Is(err, storage.ErrNotFound) {
		return false, "", err
	}

	mustChange := false
	effectivePassword := password
	if effectivePassword == "" {
		generated, err := generateRandomPassword(generatedAdminPassLen)
		if err != nil {
			return false, "", fmt.Errorf("generate admin password: %w", err)
		}
		effectivePassword = generated
		generatedPassword = generated
		mustChange = true
	}

	saltBytes, kdfSalt, err := GenerateKdfSalt()
	if err != nil {
		return false, "", fmt.Errorf("generate admin kdf salt: %w", err)
	}
	kdfParams := DefaultKdfParams()
	authVerifier, err := DeriveAuthVerifier(effectivePassword, saltBytes, kdfParams)
	if err != nil {
		return false, "", fmt.Errorf("derive admin auth verifier: %w", err)
	}
	verifierHash, err := HashVerifier(authVerifier)
	if err != nil {
		return false, "", fmt.Errorf("hash admin auth verifier: %w", err)
	}

	user := models.User{
		ID:                 uuid.NewString(),
		Email:              normalizedEmail,
		DisplayName:        "Administrator",
		Role:               models.RoleAdmin,
		Disabled:           false,
		MustChangePassword: mustChange,
		VerifierHash:       verifierHash,
		KdfSalt:            kdfSalt,
		KdfParams:          kdfParams,
		SyncCursor:         0,
		CreatedAt:          time.Now().UTC(),
	}

	if err := store.CreateUser(ctx, user); err != nil {
		return false, "", err
	}

	return true, generatedPassword, nil
}

func generateRandomPassword(length int) (string, error) {
	max := big.NewInt(int64(len(adminPassAlphabet)))
	out := make([]byte, length)
	for i := range out {
		n, err := rand.Int(rand.Reader, max)
		if err != nil {
			return "", err
		}
		out[i] = adminPassAlphabet[n.Int64()]
	}
	return string(out), nil
}
