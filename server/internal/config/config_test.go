package config_test

import (
	"testing"
	"time"

	"github.com/aansore/portus/server/internal/config"
)

func TestConfigLoadDefaultsAndValidation(t *testing.T) {
	t.Setenv("PORTUS_ENV", "")
	t.Setenv("APP_ENV", "")
	t.Setenv("ENV", "")
	t.Setenv("PORT", "")
	t.Setenv("DB_DRIVER", "")
	t.Setenv("SQLITE_PATH", "")
	t.Setenv("JWT_SECRET", "")
	t.Setenv("ACCESS_TOKEN_TTL", "")
	t.Setenv("REFRESH_TOKEN_TTL", "")
	t.Setenv("UPDATER_CACHE_TTL", "")
	t.Setenv("UPDATER_PROXY_DOWNLOAD", "")
	t.Setenv("UPDATER_GITHUB_API_BASE", "")
	t.Setenv("ALLOW_PUBLIC_REGISTRATION", "")
	t.Setenv("ADMIN_EMAIL", "")
	t.Setenv("ADMIN_PASSWORD", "")
	t.Setenv("WEB_DIST_DIR", "")
	t.Setenv("PORTUS_IN_DOCKER", "")

	cfg, err := config.Load()
	if err != nil {
		t.Fatalf("expected default dev config to load, got error: %v", err)
	}
	if cfg.Port != "8080" || cfg.DBDriver != "sqlite" || cfg.SQLitePath != "/data/portus.db" {
		t.Fatalf("unexpected defaults: %+v", cfg)
	}
	if cfg.JWTSecret == "" {
		t.Fatalf("expected ephemeral fallback JWT_SECRET in dev")
	}
	if cfg.AccessTokenTTL != 15*time.Minute || cfg.RefreshTokenTTL != 720*time.Hour || cfg.UpdaterCacheTTL != 10*time.Minute {
		t.Fatalf("unexpected TTL defaults: %+v", cfg)
	}
	if cfg.UpdaterGitHubAPIBase != "https://api.github.com" || cfg.UpdaterProxyDownload {
		t.Fatalf("unexpected updater defaults: %+v", cfg)
	}
	if cfg.AllowPublicRegistration || cfg.AdminEmail != "admin@portus.local" || cfg.AdminPassword != "" || cfg.WebDistDir != "" || cfg.InDocker {
		t.Fatalf("unexpected admin/web/docker defaults: %+v", cfg)
	}

	// Production requires explicit JWT_SECRET
	t.Setenv("PORTUS_ENV", "production")
	t.Setenv("JWT_SECRET", "")
	if _, err := config.Load(); err == nil {
		t.Fatalf("expected error when JWT_SECRET is empty in production")
	}

	// Postgres requires DATABASE_URL
	t.Setenv("JWT_SECRET", "prod-secret")
	t.Setenv("DB_DRIVER", "postgres")
	t.Setenv("DATABASE_URL", "")
	if _, err := config.Load(); err == nil {
		t.Fatalf("expected error when DATABASE_URL is empty for postgres")
	}

	t.Setenv("DATABASE_URL", "postgres://user:pass@localhost:5432/portus")
	t.Setenv("UPDATER_PROXY_DOWNLOAD", "true")
	t.Setenv("ALLOW_PUBLIC_REGISTRATION", "true")
	t.Setenv("ADMIN_EMAIL", "ops@example.com")
	t.Setenv("ADMIN_PASSWORD", "super-secret-pass")
	t.Setenv("WEB_DIST_DIR", "/srv/web")
	t.Setenv("PORTUS_IN_DOCKER", "true")
	cfgPg, err := config.Load()
	if err != nil {
		t.Fatalf("expected valid postgres config, got: %v", err)
	}
	if cfgPg.DBDriver != "postgres" || !cfgPg.UpdaterProxyDownload {
		t.Fatalf("unexpected postgres config: %+v", cfgPg)
	}
	if !cfgPg.AllowPublicRegistration || cfgPg.AdminEmail != "ops@example.com" || cfgPg.AdminPassword != "super-secret-pass" || cfgPg.WebDistDir != "/srv/web" || !cfgPg.InDocker {
		t.Fatalf("unexpected overridden admin/web/docker config: %+v", cfgPg)
	}

	t.Setenv("ALLOW_PUBLIC_REGISTRATION", "not-a-bool")
	if _, err := config.Load(); err == nil {
		t.Fatalf("expected error for invalid ALLOW_PUBLIC_REGISTRATION")
	}
	t.Setenv("ALLOW_PUBLIC_REGISTRATION", "false")
	t.Setenv("PORTUS_IN_DOCKER", "not-a-bool")
	if _, err := config.Load(); err == nil {
		t.Fatalf("expected error for invalid PORTUS_IN_DOCKER")
	}
}
