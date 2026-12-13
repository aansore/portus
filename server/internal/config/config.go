package config

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"log"
	"os"
	"strconv"
	"strings"
	"time"
)

// Config holds all runtime configuration loaded from environment variables.
type Config struct {
	Env                     string
	Port                    string
	DBDriver                string
	DatabaseURL             string
	SQLitePath              string
	JWTSecret               string
	AccessTokenTTL          time.Duration
	RefreshTokenTTL         time.Duration
	UpdaterGitHubRepo       string
	UpdaterGitHubToken      string
	UpdaterCacheTTL         time.Duration
	UpdaterProxyDownload    bool
	UpdaterPublicBaseURL    string
	UpdaterGitHubAPIBase    string
	CORSAllowedOrigins      string
	AllowPublicRegistration bool
	AdminEmail              string
	AdminPassword           string
	WebDistDir              string
	InDocker                bool
}

// Load parses configuration from environment variables with safe defaults.
func Load() (*Config, error) {
	env := firstNonEmpty(os.Getenv("PORTUS_ENV"), os.Getenv("APP_ENV"), os.Getenv("ENV"), "development")
	port := getEnvDefault("PORT", "8080")
	dbDriver := strings.ToLower(strings.TrimSpace(getEnvDefault("DB_DRIVER", "sqlite")))
	if dbDriver != "sqlite" && dbDriver != "postgres" {
		return nil, fmt.Errorf("invalid DB_DRIVER %q: must be sqlite or postgres", dbDriver)
	}

	databaseURL := strings.TrimSpace(os.Getenv("DATABASE_URL"))
	if dbDriver == "postgres" && databaseURL == "" {
		return nil, fmt.Errorf("DATABASE_URL is required when DB_DRIVER=postgres")
	}

	sqlitePath := getEnvDefault("SQLITE_PATH", "/data/portus.db")

	jwtSecret := os.Getenv("JWT_SECRET")
	if strings.TrimSpace(jwtSecret) == "" {
		if strings.EqualFold(env, "production") || strings.EqualFold(env, "prod") {
			return nil, fmt.Errorf("JWT_SECRET must be set in production (copy .env.example to .env and set JWT_SECRET=$(openssl rand -hex 32))")
		}
		generated, err := generateRandomHex(32)
		if err != nil {
			return nil, fmt.Errorf("generate fallback jwt secret: %w", err)
		}
		jwtSecret = generated
		log.Println("WARNING: JWT_SECRET not set; using auto-generated ephemeral secret (sessions will reset on restart)")
	} else if strings.TrimSpace(jwtSecret) == "replace-with-a-64-char-hex-secret" {
		log.Println("WARNING: JWT_SECRET is set to the example placeholder value; replace it immediately with `openssl rand -hex 32`")
	}

	accessTTL, err := parseDurationEnv("ACCESS_TOKEN_TTL", 15*time.Minute)
	if err != nil {
		return nil, err
	}
	refreshTTL, err := parseDurationEnv("REFRESH_TOKEN_TTL", 720*time.Hour)
	if err != nil {
		return nil, err
	}
	updaterCacheTTL, err := parseDurationEnv("UPDATER_CACHE_TTL", 10*time.Minute)
	if err != nil {
		return nil, err
	}

	proxyDownload, err := parseBoolEnv("UPDATER_PROXY_DOWNLOAD", false)
	if err != nil {
		return nil, err
	}
	allowPublicRegistration, err := parseBoolEnv("ALLOW_PUBLIC_REGISTRATION", false)
	if err != nil {
		return nil, err
	}
	inDocker, err := parseBoolEnv("PORTUS_IN_DOCKER", false)
	if err != nil {
		return nil, err
	}

	return &Config{
		Env:                     env,
		Port:                    port,
		DBDriver:                dbDriver,
		DatabaseURL:             databaseURL,
		SQLitePath:              sqlitePath,
		JWTSecret:               jwtSecret,
		AccessTokenTTL:          accessTTL,
		RefreshTokenTTL:         refreshTTL,
		UpdaterGitHubRepo:       strings.TrimSpace(os.Getenv("UPDATER_GITHUB_REPO")),
		UpdaterGitHubToken:      strings.TrimSpace(os.Getenv("UPDATER_GITHUB_TOKEN")),
		UpdaterCacheTTL:         updaterCacheTTL,
		UpdaterProxyDownload:    proxyDownload,
		UpdaterPublicBaseURL:    strings.TrimRight(strings.TrimSpace(os.Getenv("UPDATER_PUBLIC_BASE_URL")), "/"),
		UpdaterGitHubAPIBase:    strings.TrimRight(getEnvDefault("UPDATER_GITHUB_API_BASE", "https://api.github.com"), "/"),
		CORSAllowedOrigins:      getEnvDefault("CORS_ALLOWED_ORIGINS", "*"),
		AllowPublicRegistration: allowPublicRegistration,
		AdminEmail:              getEnvDefault("ADMIN_EMAIL", "admin@portus.local"),
		AdminPassword:           os.Getenv("ADMIN_PASSWORD"),
		WebDistDir:              strings.TrimSpace(os.Getenv("WEB_DIST_DIR")),
		InDocker:                inDocker,
	}, nil
}

func getEnvDefault(key, def string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return def
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

func parseDurationEnv(key string, def time.Duration) (time.Duration, error) {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return def, nil
	}
	d, err := time.ParseDuration(raw)
	if err != nil {
		return 0, fmt.Errorf("invalid %s %q: %w", key, raw, err)
	}
	if d <= 0 {
		return 0, fmt.Errorf("invalid %s %q: duration must be positive", key, raw)
	}
	return d, nil
}

func parseBoolEnv(key string, def bool) (bool, error) {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return def, nil
	}
	parsed, err := strconv.ParseBool(raw)
	if err != nil {
		return false, fmt.Errorf("invalid %s %q: %w", key, raw, err)
	}
	return parsed, nil
}

func generateRandomHex(numBytes int) (string, error) {
	buf := make([]byte, numBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}
