package api

import (
	"errors"
	"io"
	"strings"

	"github.com/aansore/portus/server/internal/auth"
	"github.com/aansore/portus/server/internal/config"
	"github.com/aansore/portus/server/internal/models"
	"github.com/aansore/portus/server/internal/storage"
	syncpkg "github.com/aansore/portus/server/internal/sync"
	"github.com/aansore/portus/server/internal/updater"
	"github.com/gofiber/fiber/v2"
	"github.com/gofiber/fiber/v2/middleware/cors"
	"github.com/gofiber/fiber/v2/middleware/logger"
	"github.com/gofiber/fiber/v2/middleware/recover"
)

// Server wraps the Fiber application and core services.
type Server struct {
	App     *fiber.App
	Hub     *syncpkg.Hub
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

// NewServer creates and wires the Fiber HTTP/WebSocket router with all Contract A routes.
func NewServer(cfg *config.Config, store storage.Store, opts ...Options) *Server {
	var opt Options
	if len(opts) > 0 {
		opt = opts[0]
	}

	hub := syncpkg.NewHub()
	authSvc := auth.NewService(store, cfg.JWTSecret, cfg.AccessTokenTTL, cfg.RefreshTokenTTL, hub.CloseDevice)
	syncSvc := syncpkg.NewService(store, hub)
	updaterSvc := updater.NewService(cfg, opt.UpdaterOpts...)

	app := fiber.New(fiber.Config{
		AppName:               "Portus Sync & Update Server",
		Network:               fiber.NetworkTCP,
		DisableStartupMessage: true,
		BodyLimit:             16 * 1024 * 1024,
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
		AllowMethods:     "GET,POST,PUT,DELETE,OPTIONS",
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

	// Device management routes
	devicesGroup := v1.Group("/devices", authSvc.RequireAuth(false))
	devicesGroup.Get("/", authSvc.ListDevices)
	devicesGroup.Delete("/:id", authSvc.RevokeDevice)

	// E2EE Sync routes
	syncGroup := v1.Group("/sync")
	syncGroup.Post("/push", authSvc.RequireAuth(false), syncSvc.Push)
	syncGroup.Get("/pull", authSvc.RequireAuth(false), syncSvc.Pull)
	syncGroup.Get("/ws", authSvc.RequireAuth(true), syncpkg.UpgradeRequired(), hub.HandleWS())

	// Tauri v2 Updater routes (unauthenticated)
	updatesGroup := v1.Group("/updates")
	updatesGroup.Get("/download", updaterSvc.HandleDownload)
	updatesGroup.Get("/:target/:arch/:current_version", updaterSvc.HandleCheck)

	return &Server{
		App:     app,
		Hub:     hub,
		Auth:    authSvc,
		Sync:    syncSvc,
		Updater: updaterSvc,
		Store:   store,
	}
}
