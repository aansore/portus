package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os/signal"
	"syscall"
	"time"

	"github.com/aansore/portus/server/internal/api"
	"github.com/aansore/portus/server/internal/config"
	"github.com/aansore/portus/server/internal/storage"
)

func main() {
	cfg, err := config.Load()
	if err != nil {
		log.Fatalf("failed to load configuration: %v", err)
	}

	initCtx, initCancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer initCancel()

	var store storage.Store
	switch cfg.DBDriver {
	case "sqlite":
		store, err = storage.NewSQLiteStore(initCtx, cfg.SQLitePath)
	case "postgres":
		store, err = storage.NewPostgresStore(initCtx, cfg.DatabaseURL)
	default:
		log.Fatalf("unsupported DB_DRIVER: %s", cfg.DBDriver)
	}
	if err != nil {
		log.Fatalf("failed to initialize %s storage: %v", cfg.DBDriver, err)
	}
	defer func() {
		if err := store.Close(); err != nil {
			log.Printf("error closing database: %v", err)
		}
	}()

	srv := api.NewServer(cfg, store)

	addr := ":" + cfg.Port
	errCh := make(chan error, 1)
	go func() {
		log.Printf("Portus server listening on %s (db=%s)", addr, store.Driver())
		if err := srv.App.Listen(addr); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()

	sigCtx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	select {
	case <-sigCtx.Done():
		log.Println("shutdown signal received, draining connections...")
	case listenErr := <-errCh:
		if listenErr != nil {
			log.Fatalf("server listen failed: %v", listenErr)
		}
		return
	}

	srv.Hub.CloseAll()

	if err := srv.App.ShutdownWithTimeout(10 * time.Second); err != nil {
		log.Printf("error during graceful HTTP shutdown: %v", err)
	}

	log.Println("Portus server stopped cleanly")
}
