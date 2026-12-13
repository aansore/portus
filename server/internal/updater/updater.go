package updater

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Masterminds/semver/v3"
	"github.com/aansore/portus/server/internal/config"
	"github.com/aansore/portus/server/internal/models"
	"github.com/gofiber/fiber/v2"
)

var ErrInvalidVersion = errors.New("invalid semantic version")

type githubRelease struct {
	TagName     string        `json:"tag_name"`
	Name        string        `json:"name"`
	Body        string        `json:"body"`
	Draft       bool          `json:"draft"`
	Prerelease  bool          `json:"prerelease"`
	PublishedAt string        `json:"published_at"`
	Assets      []githubAsset `json:"assets"`
}

type githubAsset struct {
	ID                 int64  `json:"id"`
	Name               string `json:"name"`
	URL                string `json:"url"`
	BrowserDownloadURL string `json:"browser_download_url"`
	Size               int64  `json:"size"`
	ContentType        string `json:"content_type"`
}

type tauriLatestJSON struct {
	Version   string                       `json:"version"`
	Notes     string                       `json:"notes"`
	PubDate   string                       `json:"pub_date"`
	Platforms map[string]tauriPlatformInfo `json:"platforms"`
}

type tauriPlatformInfo struct {
	Signature string `json:"signature"`
	URL       string `json:"url"`
}

type cachedRelease struct {
	expiresAt         time.Time
	hasUpdateManifest bool
	semver            *semver.Version
	notes             string
	pubDate           string
	manifest          tauriLatestJSON
	allowedAssets     map[int64]githubAsset
	platformAssetIDs  map[string]int64
}

// Service fetches, caches, and serves Tauri v2 updates backed by GitHub Releases.
type Service struct {
	repo          string
	githubToken   string
	githubAPIBase string
	cacheTTL      time.Duration
	proxyDownload bool
	publicBaseURL string

	apiClient      *http.Client
	downloadClient *http.Client
	nowFunc        func() time.Time

	mu    sync.RWMutex
	cache *cachedRelease
}

// Option customizes Service behavior (primarily for testing).
type Option func(*Service)

// WithClock overrides the clock used for cache TTL checks.
func WithClock(now func() time.Time) Option {
	return func(s *Service) {
		if now != nil {
			s.nowFunc = now
		}
	}
}

// WithHTTPClient overrides the HTTP client used for GitHub API and asset requests.
func WithHTTPClient(client *http.Client) Option {
	return func(s *Service) {
		if client != nil {
			s.apiClient = client
			s.downloadClient = client
		}
	}
}

// NewService creates a new Updater Service from config.
func NewService(cfg *config.Config, opts ...Option) *Service {
	s := &Service{
		repo:          strings.Trim(strings.TrimSpace(cfg.UpdaterGitHubRepo), "/"),
		githubToken:   cfg.UpdaterGitHubToken,
		githubAPIBase: strings.TrimRight(cfg.UpdaterGitHubAPIBase, "/"),
		cacheTTL:      cfg.UpdaterCacheTTL,
		proxyDownload: cfg.UpdaterProxyDownload,
		publicBaseURL: strings.TrimRight(cfg.UpdaterPublicBaseURL, "/"),
		apiClient: &http.Client{
			Timeout: 15 * time.Second,
		},
		downloadClient: &http.Client{
			Timeout: 10 * time.Minute,
		},
		nowFunc: time.Now,
	}
	for _, opt := range opts {
		opt(s)
	}
	return s
}

// HandleCheck handles GET /api/v1/updates/:target/:arch/:current_version.
func (s *Service) HandleCheck(c *fiber.Ctx) error {
	target := c.Params("target")
	arch := c.Params("arch")
	rawVersion := c.Params("current_version")
	if decoded, err := url.PathUnescape(rawVersion); err == nil {
		rawVersion = decoded
	}

	baseURL := s.publicBaseURL
	if baseURL == "" {
		baseURL = strings.TrimRight(c.BaseURL(), "/")
	}

	info, err := s.CheckUpdate(c.UserContext(), target, arch, rawVersion, baseURL)
	if err != nil {
		if errors.Is(err, ErrInvalidVersion) {
			return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "invalid current_version"})
		}
		return c.Status(fiber.StatusBadGateway).JSON(models.ErrorResponse{Error: "failed to check for updates"})
	}

	if info == nil {
		return c.SendStatus(fiber.StatusNoContent)
	}

	return c.Status(fiber.StatusOK).JSON(info)
}

// HandleDownload handles GET /api/v1/updates/download?asset_id=<int64> with strict SSRF allowlisting.
func (s *Service) HandleDownload(c *fiber.Ctx) error {
	rawID := strings.TrimSpace(c.Query("asset_id"))
	if rawID == "" {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "asset_id query parameter is required"})
	}

	assetID, err := strconv.ParseInt(rawID, 10, 64)
	if err != nil || assetID <= 0 {
		return c.Status(fiber.StatusBadRequest).JSON(models.ErrorResponse{Error: "invalid asset_id"})
	}

	snapshot, err := s.getLatestSnapshot(c.UserContext())
	if err != nil {
		return c.Status(fiber.StatusBadGateway).JSON(models.ErrorResponse{Error: "failed to resolve release metadata"})
	}
	if snapshot == nil {
		return c.Status(fiber.StatusForbidden).JSON(models.ErrorResponse{Error: "no release assets available"})
	}

	asset, allowed := snapshot.allowedAssets[assetID]
	if !allowed {
		return c.Status(fiber.StatusForbidden).JSON(models.ErrorResponse{Error: "asset_id is not in latest release allowlist"})
	}

	upstreamURL := asset.URL
	if upstreamURL == "" {
		upstreamURL = asset.BrowserDownloadURL
	}
	if upstreamURL == "" {
		return c.Status(fiber.StatusBadGateway).JSON(models.ErrorResponse{Error: "asset has no download url"})
	}

	req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, upstreamURL, nil)
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(models.ErrorResponse{Error: "failed to construct download request"})
	}
	req.Header.Set("Accept", "application/octet-stream")
	req.Header.Set("User-Agent", "portus-server/1.0")
	if s.githubToken != "" {
		req.Header.Set("Authorization", "Bearer "+s.githubToken)
	}

	resp, err := s.downloadClient.Do(req)
	if err != nil {
		return c.Status(fiber.StatusBadGateway).JSON(models.ErrorResponse{Error: "upstream download failed"})
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		_ = resp.Body.Close()
		return c.Status(fiber.StatusBadGateway).JSON(models.ErrorResponse{Error: fmt.Sprintf("upstream returned status %d", resp.StatusCode)})
	}

	contentType := resp.Header.Get("Content-Type")
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	c.Set(fiber.HeaderContentType, contentType)

	if cd := resp.Header.Get("Content-Disposition"); cd != "" {
		c.Set(fiber.HeaderContentDisposition, cd)
	} else if asset.Name != "" {
		safeName := strings.ReplaceAll(path.Base(asset.Name), `"`, "")
		c.Set(fiber.HeaderContentDisposition, fmt.Sprintf(`attachment; filename="%s"`, safeName))
	}

	c.Status(fiber.StatusOK)
	if resp.ContentLength >= 0 && int64(int(resp.ContentLength)) == resp.ContentLength {
		return c.SendStream(resp.Body, int(resp.ContentLength))
	}
	return c.SendStream(resp.Body, -1)
}

// CheckUpdate determines if an update is available for target/arch/currentVersion.
// Returns (nil, nil) when the client is up-to-date, newer, or the platform is unsupported.
func (s *Service) CheckUpdate(ctx context.Context, target, arch, currentVersion, requestBaseURL string) (*models.UpdateInfo, error) {
	curVer, err := semver.NewVersion(strings.TrimSpace(currentVersion))
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidVersion, err)
	}

	if s.repo == "" {
		return nil, nil
	}

	snapshot, err := s.getLatestSnapshot(ctx)
	if err != nil {
		return nil, err
	}
	if snapshot == nil || !snapshot.hasUpdateManifest || snapshot.semver == nil {
		return nil, nil
	}

	if !snapshot.semver.GreaterThan(curVer) {
		return nil, nil
	}

	platformKey, platformInfo, ok := lookupPlatform(snapshot.manifest.Platforms, target, arch)
	if !ok {
		return nil, nil
	}

	downloadURL := platformInfo.URL
	if s.proxyDownload {
		if assetID, exists := snapshot.platformAssetIDs[platformKey]; exists && assetID > 0 {
			base := s.publicBaseURL
			if base == "" {
				base = strings.TrimRight(requestBaseURL, "/")
			}
			if base != "" {
				downloadURL = fmt.Sprintf("%s/api/v1/updates/download?asset_id=%d", base, assetID)
			} else {
				downloadURL = fmt.Sprintf("/api/v1/updates/download?asset_id=%d", assetID)
			}
		}
	}

	return &models.UpdateInfo{
		Version:   snapshot.semver.String(),
		Notes:     snapshot.notes,
		PubDate:   snapshot.pubDate,
		URL:       downloadURL,
		Signature: platformInfo.Signature,
	}, nil
}

func (s *Service) getLatestSnapshot(ctx context.Context) (*cachedRelease, error) {
	if s.repo == "" {
		return nil, nil
	}

	now := s.nowFunc()
	s.mu.RLock()
	if s.cache != nil && now.Before(s.cache.expiresAt) {
		cached := s.cache
		s.mu.RUnlock()
		return cached, nil
	}
	s.mu.RUnlock()

	s.mu.Lock()
	defer s.mu.Unlock()

	now = s.nowFunc()
	if s.cache != nil && now.Before(s.cache.expiresAt) {
		return s.cache, nil
	}

	fresh, err := s.fetchLatestFromGitHub(ctx, now)
	if err != nil {
		return nil, err
	}
	s.cache = fresh
	return fresh, nil
}

func (s *Service) fetchLatestFromGitHub(ctx context.Context, now time.Time) (*cachedRelease, error) {
	releasesURL := fmt.Sprintf("%s/repos/%s/releases?per_page=20", s.githubAPIBase, s.repo)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, releasesURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "portus-server/1.0")
	if s.githubToken != "" {
		req.Header.Set("Authorization", "Bearer "+s.githubToken)
	}

	resp, err := s.apiClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusNotFound {
		return &cachedRelease{
			expiresAt:         now.Add(s.cacheTTL),
			hasUpdateManifest: false,
			allowedAssets:     map[int64]githubAsset{},
			platformAssetIDs:  map[string]int64{},
		}, nil
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		bodySnippet, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		return nil, fmt.Errorf("github releases API returned %d: %s", resp.StatusCode, strings.TrimSpace(string(bodySnippet)))
	}

	var releases []githubRelease
	if err := json.NewDecoder(resp.Body).Decode(&releases); err != nil {
		return nil, fmt.Errorf("decode github releases: %w", err)
	}

	var selected *githubRelease
	for i := range releases {
		r := &releases[i]
		if r.Draft || r.Prerelease {
			continue
		}
		if findAssetByName(r.Assets, "latest.json") != nil {
			selected = r
			break
		}
		if selected == nil {
			selected = r
		}
	}

	if selected == nil {
		return &cachedRelease{
			expiresAt:         now.Add(s.cacheTTL),
			hasUpdateManifest: false,
			allowedAssets:     map[int64]githubAsset{},
			platformAssetIDs:  map[string]int64{},
		}, nil
	}

	latestAsset := findAssetByName(selected.Assets, "latest.json")
	if latestAsset == nil {
		return &cachedRelease{
			expiresAt:         now.Add(s.cacheTTL),
			hasUpdateManifest: false,
			allowedAssets:     map[int64]githubAsset{},
			platformAssetIDs:  map[string]int64{},
		}, nil
	}

	manifest, err := s.fetchLatestJSON(ctx, *latestAsset)
	if err != nil {
		return nil, err
	}

	verStr := strings.TrimSpace(manifest.Version)
	if verStr == "" {
		verStr = strings.TrimSpace(selected.TagName)
	}
	sv, err := semver.NewVersion(verStr)
	if err != nil {
		return nil, fmt.Errorf("parse release semver %q: %w", verStr, err)
	}

	notes := manifest.Notes
	if notes == "" {
		notes = selected.Body
	}
	pubDate := manifest.PubDate
	if pubDate == "" {
		pubDate = selected.PublishedAt
	}

	allowedAssets := make(map[int64]githubAsset)
	platformAssetIDs := make(map[string]int64)

	for _, asset := range selected.Assets {
		if asset.ID > 0 && asset.Name != "latest.json" {
			allowedAssets[asset.ID] = asset
		}
	}

	for platKey, platInfo := range manifest.Platforms {
		if asset := matchPlatformAsset(selected.Assets, platInfo.URL); asset != nil && asset.ID > 0 {
			platformAssetIDs[platKey] = asset.ID
			allowedAssets[asset.ID] = *asset
		}
	}

	return &cachedRelease{
		expiresAt:         now.Add(s.cacheTTL),
		hasUpdateManifest: true,
		semver:            sv,
		notes:             notes,
		pubDate:           pubDate,
		manifest:          *manifest,
		allowedAssets:     allowedAssets,
		platformAssetIDs:  platformAssetIDs,
	}, nil
}

func (s *Service) fetchLatestJSON(ctx context.Context, asset githubAsset) (*tauriLatestJSON, error) {
	assetURL := asset.URL
	if assetURL == "" {
		assetURL = asset.BrowserDownloadURL
	}
	if assetURL == "" {
		return nil, fmt.Errorf("latest.json asset has no download URL")
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, assetURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/octet-stream")
	req.Header.Set("User-Agent", "portus-server/1.0")
	if s.githubToken != "" {
		req.Header.Set("Authorization", "Bearer "+s.githubToken)
	}

	resp, err := s.apiClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("download latest.json returned status %d", resp.StatusCode)
	}

	var manifest tauriLatestJSON
	if err := json.NewDecoder(resp.Body).Decode(&manifest); err != nil {
		return nil, fmt.Errorf("decode latest.json: %w", err)
	}
	if manifest.Platforms == nil {
		manifest.Platforms = make(map[string]tauriPlatformInfo)
	}
	return &manifest, nil
}

func findAssetByName(assets []githubAsset, name string) *githubAsset {
	for i := range assets {
		if assets[i].Name == name {
			return &assets[i]
		}
	}
	return nil
}

func matchPlatformAsset(assets []githubAsset, targetURL string) *githubAsset {
	for i := range assets {
		if assets[i].BrowserDownloadURL == targetURL || assets[i].URL == targetURL {
			return &assets[i]
		}
	}

	parsed, err := url.Parse(targetURL)
	if err != nil {
		return nil
	}
	base := path.Base(parsed.Path)
	if unescaped, err := url.PathUnescape(base); err == nil {
		base = unescaped
	}
	for i := range assets {
		if assets[i].Name == base {
			return &assets[i]
		}
	}
	return nil
}

func lookupPlatform(platforms map[string]tauriPlatformInfo, rawTarget, rawArch string) (string, tauriPlatformInfo, bool) {
	if len(platforms) == 0 {
		return "", tauriPlatformInfo{}, false
	}

	t := strings.ToLower(strings.TrimSpace(rawTarget))
	a := strings.ToLower(strings.TrimSpace(rawArch))

	exactKey := t + "-" + a
	if p, ok := platforms[exactKey]; ok {
		return exactKey, p, true
	}

	normT := normalizeTarget(t)
	normA := normalizeArch(a)
	normKey := normT + "-" + normA
	if p, ok := platforms[normKey]; ok {
		return normKey, p, true
	}

	if normT == "darwin" {
		if p, ok := platforms["darwin-universal"]; ok {
			return "darwin-universal", p, true
		}
	}

	return "", tauriPlatformInfo{}, false
}

func normalizeTarget(t string) string {
	switch t {
	case "macos", "osx", "mac":
		return "darwin"
	case "win", "win32":
		return "windows"
	default:
		return t
	}
}

func normalizeArch(a string) string {
	switch a {
	case "amd64", "x64", "x86-64":
		return "x86_64"
	case "arm64":
		return "aarch64"
	case "x86", "i386":
		return "i686"
	case "arm":
		return "armv7"
	default:
		return a
	}
}
