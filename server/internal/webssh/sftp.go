package webssh

import (
	"archive/zip"
	"errors"
	"fmt"
	"io"
	"math"
	"mime"
	"os"
	"path"
	"sort"
	"strings"
	"time"

	"github.com/gofiber/fiber/v2"
	"github.com/google/uuid"
	"github.com/pkg/sftp"
)

const maxReadTextBytes = 10 * 1024 * 1024 // 10 MiB

var (
	errSFTPNotFound  = errors.New("sftp session not found")
	errSFTPForbidden = errors.New("forbidden: sftp session belongs to another user")
)

type sftpOpenRequest struct {
	Target SSHTarget `json:"target"`
}

type sftpOpenResponse struct {
	SFTPID  string `json:"sftpId"`
	HomeDir string `json:"homeDir"`
}

type sftpCloseRequest struct {
	SFTPID string `json:"sftpId"`
}

type sftpListRequest struct {
	SFTPID string `json:"sftpId"`
	Path   string `json:"path"`
}

// SFTPEntry matches the camelCase SftpEntry DTO used across Portus clients.
type SFTPEntry struct {
	Name        string `json:"name"`
	Path        string `json:"path"`
	IsDir       bool   `json:"isDir"`
	IsSymlink   bool   `json:"isSymlink"`
	Size        int64  `json:"size"`
	Permissions string `json:"permissions"`
	Mode        uint32 `json:"mode"`
	ModifiedAt  string `json:"modifiedAt"`
}

type sftpListResponse struct {
	Path    string      `json:"path"`
	Entries []SFTPEntry `json:"entries"`
}

type sftpReadTextRequest struct {
	SFTPID     string `json:"sftpId"`
	RemotePath string `json:"remotePath"`
}

type sftpReadTextResponse struct {
	Content string `json:"content"`
}

type sftpWriteTextRequest struct {
	SFTPID     string `json:"sftpId"`
	RemotePath string `json:"remotePath"`
	Content    string `json:"content"`
}

type sftpMkdirRequest struct {
	SFTPID     string `json:"sftpId"`
	RemotePath string `json:"remotePath"`
}

type sftpRenameRequest struct {
	SFTPID  string `json:"sftpId"`
	OldPath string `json:"oldPath"`
	NewPath string `json:"newPath"`
}

type sftpDeleteRequest struct {
	SFTPID     string `json:"sftpId"`
	RemotePath string `json:"remotePath"`
	IsDir      bool   `json:"isDir"`
}

type sftpChmodRequest struct {
	SFTPID     string `json:"sftpId"`
	RemotePath string `json:"remotePath"`
	Mode       uint32 `json:"mode"`
}

type sftpUploadResponse struct {
	BytesWritten int64 `json:"bytesWritten"`
}

func (m *Manager) getSFTPSession(sftpID, authUserID string) (*sftpSession, error) {
	sftpID = strings.TrimSpace(sftpID)
	if sftpID == "" {
		return nil, errSFTPNotFound
	}

	m.mu.Lock()
	sess, exists := m.sftpSessions[sftpID]
	m.mu.Unlock()

	if !exists || sess == nil {
		return nil, errSFTPNotFound
	}
	if sess.userID != authUserID {
		return nil, errSFTPForbidden
	}

	sess.mu.Lock()
	closed := sess.closed
	if !closed {
		sess.lastUsed = time.Now().UTC()
	}
	sess.mu.Unlock()

	if closed {
		return nil, errSFTPNotFound
	}
	return sess, nil
}

func writeSFTPSessionErr(c *fiber.Ctx, err error) error {
	switch {
	case errors.Is(err, errSFTPForbidden):
		return c.Status(fiber.StatusForbidden).JSON(errorResponse{Error: err.Error()})
	case errors.Is(err, errSFTPNotFound):
		return c.Status(fiber.StatusNotFound).JSON(errorResponse{Error: err.Error()})
	default:
		return c.Status(fiber.StatusInternalServerError).JSON(errorResponse{Error: "internal server error"})
	}
}

func writeSFTPOpErr(c *fiber.Ctx, op string, err error) error {
	switch {
	case errors.Is(err, os.ErrNotExist):
		return c.Status(fiber.StatusNotFound).JSON(errorResponse{Error: fmt.Sprintf("%s: %v", op, err)})
	case errors.Is(err, os.ErrPermission):
		return c.Status(fiber.StatusForbidden).JSON(errorResponse{Error: fmt.Sprintf("%s: %v", op, err)})
	default:
		return c.Status(fiber.StatusBadGateway).JSON(errorResponse{Error: fmt.Sprintf("%s: %v", op, err)})
	}
}

func resolveSFTPPath(sess *sftpSession, rawPath string) string {
	trimmed := strings.TrimSpace(rawPath)
	if trimmed == "" || trimmed == "~" {
		return sess.homeDir
	}
	if strings.HasPrefix(trimmed, "~/") {
		return path.Join(sess.homeDir, strings.TrimPrefix(trimmed, "~/"))
	}
	return trimmed
}

// HandleOpen handles POST /api/v1/web/sftp/open.
func (m *Manager) HandleOpen(c *fiber.Ctx) error {
	userID, deviceID, ok := authIdentity(c)
	if !ok {
		return c.Status(fiber.StatusUnauthorized).JSON(errorResponse{Error: "unauthorized"})
	}

	var req sftpOpenRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "invalid request body"})
	}
	if _, err := normalizeTarget(req.Target); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: err.Error()})
	}

	chain, err := dialSSHChain(c.UserContext(), req.Target)
	if err != nil {
		return c.Status(fiber.StatusBadGateway).JSON(errorResponse{Error: err.Error()})
	}

	client, err := sftp.NewClient(chain.target())
	if err != nil {
		chain.Close()
		return c.Status(fiber.StatusBadGateway).JSON(errorResponse{Error: fmt.Sprintf("failed to start sftp subsystem: %v", err)})
	}

	homeDir, err := client.RealPath(".")
	if err != nil || strings.TrimSpace(homeDir) == "" {
		homeDir, err = client.Getwd()
		if err != nil || strings.TrimSpace(homeDir) == "" {
			homeDir = "/"
		}
	}

	sftpID := uuid.NewString()
	sess := &sftpSession{
		id:       sftpID,
		userID:   userID,
		deviceID: deviceID,
		homeDir:  homeDir,
		client:   client,
		chain:    chain,
		lastUsed: time.Now().UTC(),
	}

	if !m.registerSFTPSession(sess) {
		sess.close()
		return c.Status(fiber.StatusServiceUnavailable).JSON(errorResponse{Error: "server shutting down"})
	}

	return c.Status(fiber.StatusOK).JSON(sftpOpenResponse{
		SFTPID:  sftpID,
		HomeDir: homeDir,
	})
}

// HandleClose handles POST /api/v1/web/sftp/close.
func (m *Manager) HandleClose(c *fiber.Ctx) error {
	userID, _, ok := authIdentity(c)
	if !ok {
		return c.Status(fiber.StatusUnauthorized).JSON(errorResponse{Error: "unauthorized"})
	}

	var req sftpCloseRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "invalid request body"})
	}
	sftpID := strings.TrimSpace(req.SFTPID)
	if sftpID == "" {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "sftpId is required"})
	}

	m.mu.Lock()
	sess, exists := m.sftpSessions[sftpID]
	if exists {
		if sess.userID != userID {
			m.mu.Unlock()
			return c.Status(fiber.StatusForbidden).JSON(errorResponse{Error: errSFTPForbidden.Error()})
		}
		delete(m.sftpSessions, sftpID)
	}
	m.mu.Unlock()

	if sess != nil {
		sess.close()
	}
	return c.SendStatus(fiber.StatusNoContent)
}

// HandleList handles POST /api/v1/web/sftp/list.
func (m *Manager) HandleList(c *fiber.Ctx) error {
	userID, _, ok := authIdentity(c)
	if !ok {
		return c.Status(fiber.StatusUnauthorized).JSON(errorResponse{Error: "unauthorized"})
	}

	var req sftpListRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "invalid request body"})
	}
	if strings.TrimSpace(req.SFTPID) == "" {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "sftpId is required"})
	}

	sess, err := m.getSFTPSession(req.SFTPID, userID)
	if err != nil {
		return writeSFTPSessionErr(c, err)
	}

	resolved := resolveSFTPPath(sess, req.Path)
	if trimmed := strings.TrimSpace(req.Path); trimmed != "" && trimmed != "~" && !strings.HasPrefix(trimmed, "~/") {
		if realPath, rpErr := sess.client.RealPath(resolved); rpErr == nil && realPath != "" {
			resolved = realPath
		}
	}

	infos, err := sess.client.ReadDir(resolved)
	if err != nil {
		return writeSFTPOpErr(c, fmt.Sprintf("failed to list '%s'", resolved), err)
	}

	entries := make([]SFTPEntry, 0, len(infos))
	for _, info := range infos {
		name := info.Name()
		if name == "." || name == ".." {
			continue
		}
		isSymlink := info.Mode()&os.ModeSymlink != 0
		isDir := info.IsDir()
		var mode uint32
		if st, ok := info.Sys().(*sftp.FileStat); ok && st != nil {
			mode = st.Mode & 0o7777
		} else {
			mode = uint32(info.Mode().Perm())
		}

		entries = append(entries, SFTPEntry{
			Name:        name,
			Path:        path.Join(resolved, name),
			IsDir:       isDir,
			IsSymlink:   isSymlink,
			Size:        info.Size(),
			Permissions: formatModeString(isDir, isSymlink, mode),
			Mode:        mode,
			ModifiedAt:  info.ModTime().UTC().Format(time.RFC3339),
		})
	}

	sort.Slice(entries, func(i, j int) bool {
		if entries[i].IsDir != entries[j].IsDir {
			return entries[i].IsDir
		}
		li := strings.ToLower(entries[i].Name)
		lj := strings.ToLower(entries[j].Name)
		if li != lj {
			return li < lj
		}
		return entries[i].Name < entries[j].Name
	})

	return c.Status(fiber.StatusOK).JSON(sftpListResponse{
		Path:    resolved,
		Entries: entries,
	})
}

// HandleReadText handles POST /api/v1/web/sftp/read-text (10 MiB limit).
func (m *Manager) HandleReadText(c *fiber.Ctx) error {
	userID, _, ok := authIdentity(c)
	if !ok {
		return c.Status(fiber.StatusUnauthorized).JSON(errorResponse{Error: "unauthorized"})
	}

	var req sftpReadTextRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "invalid request body"})
	}
	if strings.TrimSpace(req.SFTPID) == "" || strings.TrimSpace(req.RemotePath) == "" {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "sftpId and remotePath are required"})
	}

	sess, err := m.getSFTPSession(req.SFTPID, userID)
	if err != nil {
		return writeSFTPSessionErr(c, err)
	}

	remotePath := resolveSFTPPath(sess, req.RemotePath)
	stat, err := sess.client.Stat(remotePath)
	if err != nil {
		return writeSFTPOpErr(c, fmt.Sprintf("failed to stat '%s'", remotePath), err)
	}
	if stat.IsDir() {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "remotePath is a directory"})
	}
	if stat.Size() > maxReadTextBytes {
		return c.Status(fiber.StatusRequestEntityTooLarge).JSON(errorResponse{Error: "file exceeds 10 MiB text read limit"})
	}

	f, err := sess.client.Open(remotePath)
	if err != nil {
		return writeSFTPOpErr(c, fmt.Sprintf("failed to open '%s'", remotePath), err)
	}
	defer func() { _ = f.Close() }()

	data, err := io.ReadAll(io.LimitReader(f, maxReadTextBytes+1))
	if err != nil {
		return writeSFTPOpErr(c, fmt.Sprintf("failed to read '%s'", remotePath), err)
	}
	if len(data) > maxReadTextBytes {
		return c.Status(fiber.StatusRequestEntityTooLarge).JSON(errorResponse{Error: "file exceeds 10 MiB text read limit"})
	}

	return c.Status(fiber.StatusOK).JSON(sftpReadTextResponse{
		Content: string(data),
	})
}

// HandleWriteText handles POST /api/v1/web/sftp/write-text.
func (m *Manager) HandleWriteText(c *fiber.Ctx) error {
	userID, _, ok := authIdentity(c)
	if !ok {
		return c.Status(fiber.StatusUnauthorized).JSON(errorResponse{Error: "unauthorized"})
	}

	var req sftpWriteTextRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "invalid request body"})
	}
	if strings.TrimSpace(req.SFTPID) == "" || strings.TrimSpace(req.RemotePath) == "" {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "sftpId and remotePath are required"})
	}

	sess, err := m.getSFTPSession(req.SFTPID, userID)
	if err != nil {
		return writeSFTPSessionErr(c, err)
	}

	remotePath := resolveSFTPPath(sess, req.RemotePath)
	f, err := sess.client.OpenFile(remotePath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC)
	if err != nil {
		return writeSFTPOpErr(c, fmt.Sprintf("failed to open '%s'", remotePath), err)
	}

	_, writeErr := io.WriteString(f, req.Content)
	closeErr := f.Close()
	if writeErr != nil {
		return writeSFTPOpErr(c, fmt.Sprintf("failed to write '%s'", remotePath), writeErr)
	}
	if closeErr != nil {
		return writeSFTPOpErr(c, fmt.Sprintf("failed to close '%s'", remotePath), closeErr)
	}

	return c.SendStatus(fiber.StatusNoContent)
}

// HandleMkdir handles POST /api/v1/web/sftp/mkdir.
func (m *Manager) HandleMkdir(c *fiber.Ctx) error {
	userID, _, ok := authIdentity(c)
	if !ok {
		return c.Status(fiber.StatusUnauthorized).JSON(errorResponse{Error: "unauthorized"})
	}

	var req sftpMkdirRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "invalid request body"})
	}
	if strings.TrimSpace(req.SFTPID) == "" || strings.TrimSpace(req.RemotePath) == "" {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "sftpId and remotePath are required"})
	}

	sess, err := m.getSFTPSession(req.SFTPID, userID)
	if err != nil {
		return writeSFTPSessionErr(c, err)
	}

	remotePath := resolveSFTPPath(sess, req.RemotePath)
	if err := sess.client.Mkdir(remotePath); err != nil {
		return writeSFTPOpErr(c, fmt.Sprintf("failed to create directory '%s'", remotePath), err)
	}

	return c.SendStatus(fiber.StatusNoContent)
}

// HandleRename handles POST /api/v1/web/sftp/rename.
func (m *Manager) HandleRename(c *fiber.Ctx) error {
	userID, _, ok := authIdentity(c)
	if !ok {
		return c.Status(fiber.StatusUnauthorized).JSON(errorResponse{Error: "unauthorized"})
	}

	var req sftpRenameRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "invalid request body"})
	}
	if strings.TrimSpace(req.SFTPID) == "" || strings.TrimSpace(req.OldPath) == "" || strings.TrimSpace(req.NewPath) == "" {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "sftpId, oldPath, and newPath are required"})
	}

	sess, err := m.getSFTPSession(req.SFTPID, userID)
	if err != nil {
		return writeSFTPSessionErr(c, err)
	}

	oldPath := resolveSFTPPath(sess, req.OldPath)
	newPath := resolveSFTPPath(sess, req.NewPath)
	if err := sess.client.Rename(oldPath, newPath); err != nil {
		return writeSFTPOpErr(c, fmt.Sprintf("failed to rename '%s'", oldPath), err)
	}

	return c.SendStatus(fiber.StatusNoContent)
}

// HandleDelete handles POST /api/v1/web/sftp/delete with recursive directory removal.
func (m *Manager) HandleDelete(c *fiber.Ctx) error {
	userID, _, ok := authIdentity(c)
	if !ok {
		return c.Status(fiber.StatusUnauthorized).JSON(errorResponse{Error: "unauthorized"})
	}

	var req sftpDeleteRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "invalid request body"})
	}
	if strings.TrimSpace(req.SFTPID) == "" || strings.TrimSpace(req.RemotePath) == "" {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "sftpId and remotePath are required"})
	}

	sess, err := m.getSFTPSession(req.SFTPID, userID)
	if err != nil {
		return writeSFTPSessionErr(c, err)
	}

	remotePath := path.Clean(resolveSFTPPath(sess, req.RemotePath))
	if remotePath == "/" || remotePath == "." {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "refusing to delete root or current directory"})
	}

	if !req.IsDir {
		if err := sess.client.Remove(remotePath); err != nil {
			return writeSFTPOpErr(c, fmt.Sprintf("failed to delete '%s'", remotePath), err)
		}
		return c.SendStatus(fiber.StatusNoContent)
	}

	if info, lerr := sess.client.Lstat(remotePath); lerr == nil && info.Mode()&os.ModeSymlink != 0 {
		if err := sess.client.Remove(remotePath); err != nil {
			return writeSFTPOpErr(c, fmt.Sprintf("failed to delete symlink '%s'", remotePath), err)
		}
		return c.SendStatus(fiber.StatusNoContent)
	}

	if err := removeSFTPDirRecursive(sess.client, remotePath); err != nil {
		return writeSFTPOpErr(c, fmt.Sprintf("failed to delete directory '%s'", remotePath), err)
	}
	return c.SendStatus(fiber.StatusNoContent)
}

func removeSFTPDirRecursive(client *sftp.Client, root string) error {
	type frame struct {
		dir      string
		expanded bool
	}
	stack := []frame{{dir: root, expanded: false}}

	for len(stack) > 0 {
		top := stack[len(stack)-1]
		stack = stack[:len(stack)-1]

		if top.expanded {
			if err := client.RemoveDirectory(top.dir); err != nil {
				return err
			}
			continue
		}

		entries, err := client.ReadDir(top.dir)
		if err != nil {
			return err
		}

		stack = append(stack, frame{dir: top.dir, expanded: true})
		for _, entry := range entries {
			name := entry.Name()
			if name == "." || name == ".." {
				continue
			}
			childPath := path.Join(top.dir, name)
			isSymlink := entry.Mode()&os.ModeSymlink != 0
			if entry.IsDir() && !isSymlink {
				stack = append(stack, frame{dir: childPath, expanded: false})
			} else {
				if err := client.Remove(childPath); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

// HandleChmod handles POST /api/v1/web/sftp/chmod.
func (m *Manager) HandleChmod(c *fiber.Ctx) error {
	userID, _, ok := authIdentity(c)
	if !ok {
		return c.Status(fiber.StatusUnauthorized).JSON(errorResponse{Error: "unauthorized"})
	}

	var req sftpChmodRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "invalid request body"})
	}
	if strings.TrimSpace(req.SFTPID) == "" || strings.TrimSpace(req.RemotePath) == "" {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "sftpId and remotePath are required"})
	}

	sess, err := m.getSFTPSession(req.SFTPID, userID)
	if err != nil {
		return writeSFTPSessionErr(c, err)
	}

	remotePath := resolveSFTPPath(sess, req.RemotePath)
	if err := sess.client.Chmod(remotePath, os.FileMode(req.Mode&0o7777)); err != nil {
		return writeSFTPOpErr(c, fmt.Sprintf("failed to chmod '%s'", remotePath), err)
	}

	return c.SendStatus(fiber.StatusNoContent)
}

// HandleUpload handles multipart POST /api/v1/web/sftp/upload (sftp_id, remote_path, file).
func (m *Manager) HandleUpload(c *fiber.Ctx) error {
	userID, _, ok := authIdentity(c)
	if !ok {
		return c.Status(fiber.StatusUnauthorized).JSON(errorResponse{Error: "unauthorized"})
	}

	sftpID := strings.Clone(strings.TrimSpace(c.FormValue("sftp_id")))
	remotePathRaw := strings.Clone(strings.TrimSpace(c.FormValue("remote_path")))
	if sftpID == "" || remotePathRaw == "" {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "sftp_id and remote_path are required"})
	}

	sess, err := m.getSFTPSession(sftpID, userID)
	if err != nil {
		return writeSFTPSessionErr(c, err)
	}

	fh, err := c.FormFile("file")
	if err != nil || fh == nil {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "file field is required"})
	}

	src, err := fh.Open()
	if err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: fmt.Sprintf("failed to open uploaded file: %v", err)})
	}
	defer func() { _ = src.Close() }()

	remotePath := resolveSFTPPath(sess, remotePathRaw)
	if dir := path.Dir(remotePath); dir != "" && dir != "/" && dir != "." {
		_ = sess.client.MkdirAll(dir)
	}
	dst, err := sess.client.OpenFile(remotePath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC)
	if err != nil {
		return writeSFTPOpErr(c, fmt.Sprintf("failed to create remote file '%s'", remotePath), err)
	}

	written, copyErr := io.Copy(dst, src)
	closeErr := dst.Close()
	if copyErr != nil {
		return writeSFTPOpErr(c, fmt.Sprintf("failed to upload '%s'", remotePath), copyErr)
	}
	if closeErr != nil {
		return writeSFTPOpErr(c, fmt.Sprintf("failed to finalize upload '%s'", remotePath), closeErr)
	}

	return c.Status(fiber.StatusOK).JSON(sftpUploadResponse{
		BytesWritten: written,
	})
}

type sftpDownloadStream struct {
	file *sftp.File
	sess *sftpSession
}

func (s *sftpDownloadStream) Read(p []byte) (int, error) {
	s.sess.touch()
	return s.file.Read(p)
}

func (s *sftpDownloadStream) Close() error {
	return s.file.Close()
}

func streamSFTPDirZip(sess *sftpSession, root string, pw *io.PipeWriter) {
	zw := zip.NewWriter(pw)
	type frame struct {
		abs string
		rel string
	}
	stack := []frame{{abs: root, rel: ""}}
	var streamErr error

	for len(stack) > 0 && streamErr == nil {
		cur := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		sess.touch()

		infos, err := sess.client.ReadDir(cur.abs)
		if err != nil {
			streamErr = err
			break
		}

		wroteChild := false
		for _, info := range infos {
			name := info.Name()
			if name == "." || name == ".." {
				continue
			}
			if info.Mode()&os.ModeSymlink != 0 {
				continue
			}
			wroteChild = true
			childAbs := path.Join(cur.abs, name)
			childRel := name
			if cur.rel != "" {
				childRel = cur.rel + "/" + name
			}
			if info.IsDir() {
				stack = append(stack, frame{abs: childAbs, rel: childRel})
				continue
			}

			hdr, hErr := zip.FileInfoHeader(info)
			if hErr != nil {
				streamErr = hErr
				break
			}
			hdr.Name = childRel
			hdr.Method = zip.Deflate
			w, cErr := zw.CreateHeader(hdr)
			if cErr != nil {
				streamErr = cErr
				break
			}
			f, oErr := sess.client.Open(childAbs)
			if oErr != nil {
				streamErr = oErr
				break
			}
			_, cpErr := io.Copy(w, &sftpDownloadStream{file: f, sess: sess})
			_ = f.Close()
			if cpErr != nil {
				streamErr = cpErr
				break
			}
		}

		if streamErr == nil && !wroteChild && cur.rel != "" {
			if _, err := zw.Create(cur.rel + "/"); err != nil {
				streamErr = err
			}
		}
	}

	if closeErr := zw.Close(); streamErr == nil {
		streamErr = closeErr
	}
	if streamErr != nil {
		_ = pw.CloseWithError(streamErr)
	} else {
		_ = pw.Close()
	}
}

// HandleDownload handles GET /api/v1/web/sftp/download?sftp_id=...&remote_path=...
func (m *Manager) HandleDownload(c *fiber.Ctx) error {
	userID, _, ok := authIdentity(c)
	if !ok {
		return c.Status(fiber.StatusUnauthorized).JSON(errorResponse{Error: "unauthorized"})
	}

	sftpID := strings.Clone(strings.TrimSpace(c.Query("sftp_id")))
	remotePathRaw := strings.Clone(strings.TrimSpace(c.Query("remote_path")))
	if sftpID == "" || remotePathRaw == "" {
		return c.Status(fiber.StatusBadRequest).JSON(errorResponse{Error: "sftp_id and remote_path are required"})
	}

	sess, err := m.getSFTPSession(sftpID, userID)
	if err != nil {
		return writeSFTPSessionErr(c, err)
	}

	remotePath := resolveSFTPPath(sess, remotePathRaw)
	stat, err := sess.client.Stat(remotePath)
	if err != nil {
		return writeSFTPOpErr(c, fmt.Sprintf("failed to stat '%s'", remotePath), err)
	}
	if stat.IsDir() {
		base := path.Base(path.Clean(remotePath))
		if base == "" || base == "/" || base == "." {
			base = "folder"
		}
		zipName := base + ".zip"
		disposition := mime.FormatMediaType("attachment", map[string]string{"filename": zipName})
		if disposition == "" {
			disposition = "attachment"
		}
		c.Set(fiber.HeaderContentDisposition, disposition)
		c.Set(fiber.HeaderContentType, "application/zip")
		pr, pw := io.Pipe()
		go streamSFTPDirZip(sess, remotePath, pw)
		return c.SendStream(pr, -1)
	}

	f, err := sess.client.Open(remotePath)
	if err != nil {
		return writeSFTPOpErr(c, fmt.Sprintf("failed to open '%s'", remotePath), err)
	}

	filename := path.Base(remotePath)
	disposition := mime.FormatMediaType("attachment", map[string]string{"filename": filename})
	if disposition == "" {
		disposition = "attachment"
	}

	c.Set(fiber.HeaderContentDisposition, disposition)
	c.Set(fiber.HeaderContentType, "application/octet-stream")

	size := -1
	if stat.Size() >= 0 && stat.Size() <= int64(math.MaxInt) {
		size = int(stat.Size())
	}
	return c.SendStream(&sftpDownloadStream{file: f, sess: sess}, size)
}

func formatModeString(isDir, isSymlink bool, mode uint32) string {
	kind := byte('-')
	if isDir {
		kind = 'd'
	} else if isSymlink {
		kind = 'l'
	}

	bit := func(mask uint32, ch byte) byte {
		if mode&mask != 0 {
			return ch
		}
		return '-'
	}

	return string([]byte{
		kind,
		bit(0o400, 'r'),
		bit(0o200, 'w'),
		bit(0o100, 'x'),
		bit(0o040, 'r'),
		bit(0o020, 'w'),
		bit(0o010, 'x'),
		bit(0o004, 'r'),
		bit(0o002, 'w'),
		bit(0o001, 'x'),
	})
}
