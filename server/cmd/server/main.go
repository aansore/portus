package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/aansore/portus/server/internal/api"
	"github.com/aansore/portus/server/internal/auth"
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

	created, generatedPassword, err := auth.EnsureAdminUser(initCtx, store, cfg.AdminEmail, cfg.AdminPassword)
	if err != nil {
		log.Fatalf("failed to ensure default admin user: %v", err)
	}
	if created {
		if generatedPassword != "" {
			log.Printf("========================================================================")
			log.Printf("Portus initialized default administrator account:")
			log.Printf("  Email:    %s", cfg.AdminEmail)
			log.Printf("  Password: %s", generatedPassword)
			log.Printf("  Note:     Sign in via the Web UI and change this password immediately.")
			log.Printf("========================================================================")
		} else {
			log.Printf("Portus initialized default administrator account: %s (from ADMIN_PASSWORD)", cfg.AdminEmail)
		}
	}

	srv := api.NewServer(cfg, store)

	ports := resolveListenPorts(cfg.Port, cfg.InDocker)
	ml, boundAddrs, err := buildMultiListener(context.Background(), ports)
	if err != nil {
		log.Fatalf("failed to bind listener: %v", err)
	}

	errCh := make(chan error, 1)
	go func() {
		log.Printf(
			"Portus server listening on [%s] (db=%s, public_registration=%t, web_ui=%q)",
			strings.Join(boundAddrs, ", "),
			store.Driver(),
			cfg.AllowPublicRegistration,
			cfg.WebDistDir,
		)
		if err := srv.App.Listener(ml); err != nil && !errors.Is(err, http.ErrServerClosed) {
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
	if srv.WebSSH != nil {
		srv.WebSSH.CloseAll()
	}

	if err := srv.App.ShutdownWithTimeout(10 * time.Second); err != nil {
		log.Printf("error during graceful HTTP shutdown: %v", err)
	}

	log.Println("Portus server stopped cleanly")
}
