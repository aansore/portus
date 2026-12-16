package api

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/aansore/portus/server/internal/auth"
	"github.com/aansore/portus/server/internal/config"
	"github.com/aansore/portus/server/internal/models"
	"github.com/aansore/portus/server/internal/storage"
	syncpkg "github.com/aansore/portus/server/internal/sync"
	"github.com/aansore/portus/server/internal/updater"
	"github.com/aansore/portus/server/internal/webssh"
	"github.com/gofiber/fiber/v2"
	"github.com/gofiber/fiber/v2/middleware/cors"
	"github.com/gofiber/fiber/v2/middleware/logger"
	"github.com/gofiber/fiber/v2/middleware/recover"
)

// Server wraps the Fiber application and core services.
type Server struct {
	App     *fiber.App
	Hub     *syncpkg.Hub
	WebSSH  *webssh.Manager
	Auth    *auth.Service
	Sync    *syncpkg.Service
	Updater *updater.Service
	Store   storage.Store
}

// Options configures optional Server behavior (used in tests).
type Options struct {
	LogWriter   io.Writer
	UpdaterOpts []updater.Option
}

// NewServer creates and wires the Fiber HTTP/WebSocket router with all Contract A, admin, web, and SPA routes.
func NewServer(cfg *config.Config, store storage.Store, opts ...Options) *Server {
	var opt Options
	if len(opts) > 0 {
		opt = opts[0]
	}

	hub := syncpkg.NewHub()
	hub.SetActivityHook(func(deviceID string) {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = store.TouchDevice(ctx, deviceID, time.Now().UTC(), cfg.RefreshTokenTTL)
	})
	webSSHMgr := webssh.NewManager()
	onDeviceRevoked := func(userID, deviceID string) {
		hub.CloseDevice(userID, deviceID)
		webSSHMgr.CloseDevice(userID, deviceID)
	}
	onUserRevoked := func(userID string) {
		hub.CloseUser(userID)
		webSSHMgr.CloseUser(userID)
	}

	authSvc := auth.NewService(
		store,
		cfg.JWTSecret,
		cfg.AccessTokenTTL,
		cfg.RefreshTokenTTL,
		onDeviceRevoked,
		auth.WithAllowPublicRegistration(cfg.AllowPublicRegistration),
		auth.WithUserRevokeHook(onUserRevoked),
	)
	syncSvc := syncpkg.NewService(store, hub)
	updaterSvc := updater.NewService(cfg, opt.UpdaterOpts...)

	app := fiber.New(fiber.Config{
		AppName:               "Portus Sync & Update Server",
		Network:               fiber.NetworkTCP,
		DisableStartupMessage: true,
		BodyLimit:             256 * 1024 * 1024,
		ErrorHandler: func(c *fiber.Ctx, err error) error {
			code := fiber.StatusInternalServerError
			var fe *fiber.Error
			if errors.As(err, &fe) {
				code = fe.Code
			}
			return c.Status(code).JSON(models.ErrorResponse{Error: err.Error()})
		},
	})

	app.Use(recover.New(recover.Config{
		EnableStackTrace: true,
	}))

	loggerCfg := logger.Config{
		Format:     `{"time":"${time}","status":${status},"latency":"${latency}","ip":"${ip}","method":"${method}","path":"${path}","error":"${error}"}` + "\n",
		TimeFormat: "2006-01-02T15:04:05Z07:00",
		TimeZone:   "UTC",
	}
	if opt.LogWriter != nil {
		loggerCfg.Output = opt.LogWriter
	}
	app.Use(logger.New(loggerCfg))

	allowOrigins := strings.TrimSpace(cfg.CORSAllowedOrigins)
	if allowOrigins == "" {
		allowOrigins = "*"
	}
	app.Use(cors.New(cors.Config{
		AllowOrigins:     allowOrigins,
		AllowMethods:     "GET,POST,PUT,PATCH,DELETE,OPTIONS",
		AllowHeaders:     "Origin,Content-Type,Accept,Authorization",
		AllowCredentials: false,
	}))

	app.Get("/health", func(c *fiber.Ctx) error {
		if err := store.Ping(c.UserContext()); err != nil {
			return c.Status(fiber.StatusServiceUnavailable).JSON(models.HealthResponse{
				Status: "error",
				DB:     store.Driver(),
			})
		}
		return c.Status(fiber.StatusOK).JSON(models.HealthResponse{
			Status: "ok",
			DB:     store.Driver(),
		})
	})

	v1 := app.Group("/api/v1")

	// Auth routes
	authGroup := v1.Group("/auth")
	authGroup.Post("/register", authSvc.Register)
	authGroup.Post("/kdf-params", authSvc.GetKdfParams)
	authGroup.Post("/login", authSvc.Login)
	authGroup.Post("/refresh", authSvc.Refresh)
	authGroup.Post("/logout", authSvc.RequireAuth(false), authSvc.Logout)
	authGroup.Get("/me", authSvc.RequireAuth(false), authSvc.GetMe)
	authGroup.Post("/change-password", authSvc.RequireAuth(false), authSvc.ChangePassword)

	// Admin user management routes
	adminGroup := v1.Group("/admin", authSvc.RequireAuth(false), authSvc.RequireAdmin())
	adminGroup.Get("/users", authSvc.AdminListUsers)
	adminGroup.Post("/users", authSvc.AdminCreateUser)
	adminGroup.Patch("/users/:id", authSvc.AdminUpdateUser)
	adminGroup.Post("/users/:id/reset-password", authSvc.AdminResetUserPassword)
	adminGroup.Delete("/users/:id", authSvc.AdminDeleteUser)
	adminGroup.Get("/users/:id/devices", authSvc.AdminListUserDevices)
	adminGroup.Delete("/users/:id/devices/:deviceId", authSvc.AdminRevokeUserDevice)
	adminGroup.Delete("/users/:id/devices/:deviceId/permanent", authSvc.AdminDeleteUserDevice)

	// Device management routes
	devicesGroup := v1.Group("/devices", authSvc.RequireAuth(false))
	devicesGroup.Get("/", authSvc.ListDevices)
	devicesGroup.Delete("/:id", authSvc.RevokeDevice)
	devicesGroup.Delete("/:id/permanent", authSvc.DeleteDevice)

	// E2EE Sync routes
	syncGroup := v1.Group("/sync")
	syncGroup.Post("/push", authSvc.RequireAuth(false), syncSvc.Push)
	syncGroup.Get("/pull", authSvc.RequireAuth(false), syncSvc.Pull)
	syncGroup.Get("/ws", authSvc.RequireAuth(true), syncpkg.UpgradeRequired(), hub.HandleWS())

	// Web SSH / SFTP / Keygen routes
	webGroup := v1.Group("/web")
	webGroup.Get("/ssh/ws", authSvc.RequireAuth(true), webssh.UpgradeRequired(), webSSHMgr.HandleTerminalWS())
	webGroup.Post("/ssh/exec", authSvc.RequireAuth(false), webSSHMgr.HandleExec)
	webGroup.Post("/ssh/deploy-key", authSvc.RequireAuth(false), webSSHMgr.HandleDeployKey)
	webGroup.Post("/keys/generate", authSvc.RequireAuth(false), webSSHMgr.HandleGenerateEd25519)
	webGroup.Post("/sftp/open", authSvc.RequireAuth(false), webSSHMgr.HandleOpen)
	webGroup.Post("/sftp/close", authSvc.RequireAuth(false), webSSHMgr.HandleClose)
	webGroup.Post("/sftp/list", authSvc.RequireAuth(false), webSSHMgr.HandleList)
	webGroup.Post("/sftp/read-text", authSvc.RequireAuth(false), webSSHMgr.HandleReadText)
	webGroup.Post("/sftp/write-text", authSvc.RequireAuth(false), webSSHMgr.HandleWriteText)
	webGroup.Post("/sftp/mkdir", authSvc.RequireAuth(false), webSSHMgr.HandleMkdir)
	webGroup.Post("/sftp/rename", authSvc.RequireAuth(false), webSSHMgr.HandleRename)
	webGroup.Post("/sftp/delete", authSvc.RequireAuth(false), webSSHMgr.HandleDelete)
	webGroup.Post("/sftp/chmod", authSvc.RequireAuth(false), webSSHMgr.HandleChmod)
	webGroup.Post("/sftp/upload", authSvc.RequireAuth(false), webSSHMgr.HandleUpload)
	webGroup.Get("/sftp/download", authSvc.RequireAuth(true), webSSHMgr.HandleDownload)

	// Tauri v2 Updater routes (unauthenticated)
	updatesGroup := v1.Group("/updates")
	updatesGroup.Get("/download", updaterSvc.HandleDownload)
	updatesGroup.Get("/:target/:arch/:current_version", updaterSvc.HandleCheck)

	notFoundAPI := func(c *fiber.Ctx) error {
		return c.Status(fiber.StatusNotFound).JSON(models.ErrorResponse{Error: "not found"})
	}
	app.All("/api", notFoundAPI)
	app.All("/api/*", notFoundAPI)

	if webDir := strings.TrimSpace(cfg.WebDistDir); webDir != "" {
		indexHTML := filepath.Join(webDir, "index.html")
		if info, err := os.Stat(indexHTML); err == nil && !info.IsDir() {
			app.Static("/", webDir, fiber.Static{
				Index:  "index.html",
				Browse: false,
				Next: func(c *fiber.Ctx) bool {
					p := c.Path()
					return p == "/health" || p == "/api" || strings.HasPrefix(p, "/api/")
				},
			})
			app.Get("/*", func(c *fiber.Ctx) error {
				p := c.Path()
				if p == "/health" || p == "/api" || strings.HasPrefix(p, "/api/") {
					return c.Status(fiber.StatusNotFound).JSON(models.ErrorResponse{Error: "not found"})
				}
				if strings.HasPrefix(p, "/assets/") {
					return c.Status(fiber.StatusNotFound).SendString("not found")
				}
				c.Set("Cache-Control", "no-cache")
				return c.SendFile(indexHTML)
			})
		}
	}

	return &Server{
		App:     app,
		Hub:     hub,
		WebSSH:  webSSHMgr,
		Auth:    authSvc,
		Sync:    syncSvc,
		Updater: updaterSvc,
		Store:   store,
	}
}
