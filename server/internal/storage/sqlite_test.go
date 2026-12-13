package storage_test

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aansore/portus/server/internal/models"
	"github.com/aansore/portus/server/internal/storage"
)

func TestSQLitePragmasAndConcurrentSyncPush(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "concurrent.db")
	store, err := storage.NewSQLiteStore(t.Context(), dbPath)
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}
	defer store.Close()

	now := time.Now().UTC()
	err = store.CreateUserWithDeviceAndToken(
		t.Context(),
		models.User{
			ID:           "user-race",
			Email:        "race@example.com",
			VerifierHash: "hash",
			KdfSalt:      "salt",
			KdfParams:    models.KdfParams{MemoryKiB: 19456, Iterations: 2, Parallelism: 1},
			CreatedAt:    now,
		},
		models.Device{
			ID:         "dev-race",
			UserID:     "user-race",
			Name:       "dev",
			Platform:   "linux",
			LastSeenAt: now,
			CreatedAt:  now,
		},
		models.RefreshToken{
			ID:        "rt-race",
			UserID:    "user-race",
			DeviceID:  "dev-race",
			TokenHash: "hash-race",
			ExpiresAt: now.Add(time.Hour),
			CreatedAt: now,
		},
	)
	if err != nil {
		t.Fatalf("CreateUserWithDeviceAndToken: %v", err)
	}

	const workers = 8
	const itemsPerWorker = 5

	var wg sync.WaitGroup
	errCh := make(chan error, workers)

	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func(workerID int) {
			defer wg.Done()
			batch := make([]models.SyncPushItem, 0, itemsPerWorker)
			for i := 0; i < itemsPerWorker; i++ {
				batch = append(batch, models.SyncPushItem{
					ID:         fmt.Sprintf("item-%d-%d", workerID, i),
					ItemType:   models.ItemTypeHost,
					Ciphertext: "cipher",
					Nonce:      "nonce",
					Version:    1,
					Deleted:    false,
					UpdatedAt:  now.Add(time.Duration(workerID*10+i) * time.Millisecond),
				})
			}
			if _, err := store.PushSyncItems(t.Context(), "user-race", batch); err != nil {
				errCh <- err
			}
		}(w)
	}

	wg.Wait()
	close(errCh)

	for err := range errCh {
		t.Fatalf("concurrent PushSyncItems failed: %v", err)
	}

	pullResp, err := store.PullSyncItems(t.Context(), "user-race", 0, 100)
	if err != nil {
		t.Fatalf("PullSyncItems: %v", err)
	}
	expectedTotal := workers * itemsPerWorker
	if len(pullResp.Items) != expectedTotal {
		t.Fatalf("expected %d items, got %d", expectedTotal, len(pullResp.Items))
	}
	if pullResp.ServerCursor != int64(expectedTotal) {
		t.Fatalf("expected final cursor %d, got %d", expectedTotal, pullResp.ServerCursor)
	}
	for idx, item := range pullResp.Items {
		if item.ServerCursor != int64(idx+1) {
			t.Fatalf("expected contiguous monotonic cursor %d at index %d, got %d", idx+1, idx, item.ServerCursor)
		}
	}
}

func TestSQLiteStoreUnwritableDirReturnsPermissionError(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("skipping permission test when running as root")
	}

	roDir := filepath.Join(t.TempDir(), "readonly")
	if err := os.MkdirAll(roDir, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.Chmod(roDir, 0o555); err != nil {
		t.Fatalf("chmod 555: %v", err)
	}
	t.Cleanup(func() {
		_ = os.Chmod(roDir, 0o755)
	})

	_, err := storage.NewSQLiteStore(t.Context(), filepath.Join(roDir, "portus.db"))
	if err == nil {
		t.Fatal("expected error for unwritable sqlite directory, got nil")
	}
	if !strings.Contains(err.Error(), "not writable") {
		t.Fatalf("expected 'not writable' error, got: %v", err)
	}
	if strings.Contains(err.Error(), "out of memory") {
		t.Fatalf("error should not report misleading 'out of memory': %v", err)
	}
}

