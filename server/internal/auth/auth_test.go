package auth_test

import (
	"testing"
	"time"

	"github.com/aansore/portus/server/internal/auth"
	"github.com/aansore/portus/server/internal/models"
	"github.com/aansore/portus/server/internal/storage"
	"github.com/golang-jwt/jwt/v5"
)

func TestHashAndVerifyVerifier(t *testing.T) {
	verifier := "hkdf-client-verifier-0123456789abcdef"
	hash, err := auth.HashVerifier(verifier)
	if err != nil {
		t.Fatalf("HashVerifier: %v", err)
	}

	ok, err := auth.VerifyVerifier(verifier, hash)
	if err != nil || !ok {
		t.Fatalf("expected verifier to match (ok=%v, err=%v)", ok, err)
	}

	ok, err = auth.VerifyVerifier("wrong-verifier", hash)
	if err != nil || ok {
		t.Fatalf("expected wrong verifier mismatch (ok=%v, err=%v)", ok, err)
	}

	if _, err := auth.VerifyVerifier(verifier, "not-a-phc-hash"); err == nil {
		t.Fatalf("expected error for malformed PHC hash")
	}
}

func TestJWTSigningAndAlgProtection(t *testing.T) {
	store, err := storage.NewSQLiteStore(t.Context(), ":memory:")
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}
	defer store.Close()

	svc := auth.NewService(store, "unit-test-secret", 15*time.Minute, 24*time.Hour, nil)
	tok, err := svc.SignAccessToken("user-1", "dev-1")
	if err != nil {
		t.Fatalf("SignAccessToken: %v", err)
	}

	claims, err := svc.ParseAccessToken(tok)
	if err != nil {
		t.Fatalf("ParseAccessToken: %v", err)
	}
	if claims.UserID != "user-1" || claims.DeviceID != "dev-1" {
		t.Fatalf("unexpected claims: %+v", claims)
	}

	// Wrong secret must fail
	otherSvc := auth.NewService(store, "other-secret", 15*time.Minute, 24*time.Hour, nil)
	if _, err := otherSvc.ParseAccessToken(tok); err == nil {
		t.Fatalf("expected ParseAccessToken with wrong secret to fail")
	}

	// Non-HS256 token (HS512) signed with same secret must be rejected
	hs512 := jwt.NewWithClaims(jwt.SigningMethodHS512, auth.Claims{
		UserID:   "user-1",
		DeviceID: "dev-1",
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour)),
		},
	})
	badAlgTok, err := hs512.SignedString([]byte("unit-test-secret"))
	if err != nil {
		t.Fatalf("sign hs512: %v", err)
	}
	if _, err := svc.ParseAccessToken(badAlgTok); err == nil {
		t.Fatalf("expected non-HS256 token to be rejected")
	}

	// Expired token must be rejected
	expiredSvc := auth.NewService(store, "unit-test-secret", -1*time.Minute, 24*time.Hour, nil)
	expTok, err := expiredSvc.SignAccessToken("user-1", "dev-1")
	if err != nil {
		t.Fatalf("SignAccessToken expired: %v", err)
	}
	if _, err := svc.ParseAccessToken(expTok); err == nil {
		t.Fatalf("expected expired JWT to be rejected")
	}
}

func TestExpiredRefreshTokenRejected(t *testing.T) {
	store, err := storage.NewSQLiteStore(t.Context(), ":memory:")
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}
	defer store.Close()

	now := time.Now().UTC()
	err = store.CreateUserWithDeviceAndToken(
		t.Context(),
		models.User{
			ID:           "u1",
			Email:        "exp@example.com",
			VerifierHash: "h",
			KdfSalt:      "s",
			KdfParams:    models.KdfParams{MemoryKiB: 19456, Iterations: 2, Parallelism: 1},
			CreatedAt:    now,
		},
		models.Device{
			ID:         "d1",
			UserID:     "u1",
			Name:       "dev",
			Platform:   "linux",
			LastSeenAt: now,
			CreatedAt:  now,
		},
		models.RefreshToken{
			ID:        "rt1",
			UserID:    "u1",
			DeviceID:  "d1",
			TokenHash: "expired-hash",
			ExpiresAt: now.Add(-1 * time.Second),
			CreatedAt: now.Add(-1 * time.Hour),
		},
	)
	if err != nil {
		t.Fatalf("CreateUserWithDeviceAndToken: %v", err)
	}

	_, _, err = store.RotateRefreshToken(t.Context(), "expired-hash", models.RefreshToken{
		ID:        "rt2",
		TokenHash: "new-hash",
		ExpiresAt: now.Add(time.Hour),
		CreatedAt: now,
	})
	if err != storage.ErrTokenExpired {
		t.Fatalf("expected ErrTokenExpired, got %v", err)
	}
}
