package transport

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"math"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humachi"

	"fast_chat/config"
	"fast_chat/federation"
	"fast_chat/internal/filestage"
	"fast_chat/model"
	"fast_chat/service"
	"fast_chat/store"
)

const (
	// msgSaveFileMetadata is shared by the upload and dedup failure paths.
	msgSaveFileMetadata     = "failed to save file metadata"
	msgFileTooLarge         = "file too large"
	msgInvalidMultipartBody = "invalid multipart body"
	fieldEncrypted          = "encrypted"
	fieldHash               = "hash"
	// Multipart headers/boundaries add a small amount on top of the file
	// limit. Chunked encryption framing is derived from the configured limit
	// by encryptedFileOverhead so a file at the limit still fits.
	uploadMultipartOverhead = 1 << 20
	// FCFILE01 framing: 8-byte magic plus, per 4 MiB plaintext chunk, a
	// 4-byte ciphertext length and a 16-byte Poly1305 tag.
	fileEncryptionChunkSize     = 4 << 20
	fileEncryptionMagicBytes    = 8
	fileEncryptionChunkOverhead = 4 + 16
	federatedFileWorkers        = 16
	// Waiting for a free proxy slot is bounded, so a burst cannot pile up
	// goroutines behind a stalled transfer.
	federatedFileSlotTimeout = 10 * time.Second
)

// ErrFederatedFileBusy reports that all proxy slots stayed busy past the
// wait budget.
var ErrFederatedFileBusy = errors.New("federated file proxy is busy")

var federatedFileSlots = make(chan struct{}, federatedFileWorkers)

// releaseReadCloser releases the concurrency slot exactly once, when the
// streamed response body is closed.
type releaseReadCloser struct {
	io.ReadCloser
	once    sync.Once
	release func()
}

func (r *releaseReadCloser) Close() error {
	err := r.ReadCloser.Close()
	r.once.Do(r.release)
	return err
}

// RegisterFiles adds the file upload, download, and existence-check
// operations.
func RegisterFiles(api huma.API, st *store.Store, svc *service.Service, fed *federation.Client, cfg *config.Config) {
	huma.Register(api, huma.Operation{
		OperationID: "upload-file",
		Method:      http.MethodPost,
		Path:        "/api/files/upload",
		Summary:     "Upload a file (multipart/form-data)",
		Security:    []map[string][]string{{bearerScheme: {}}},
		// The upload streams through MultipartReader directly into staged
		// storage; the configured uploads.max_file_bytes applies instead of
		// Huma's 1MB default, plus room for multipart framing and
		// encrypted-file overhead.
		MaxBodyBytes: maxUploadBodyBytes(cfg),
	}, func(ctx context.Context, _ *struct{}) (*uploadFileOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		rawRequest, hasRequest := requestFromContext(ctx)
		rawWriter, hasWriter := responseWriterFromContext(ctx)
		if !hasRequest || !hasWriter {
			return nil, errInternal
		}

		return uploadFile(ctx, st, svc, cfg, user.ID, rawWriter, rawRequest)
	})

	registerServeFile(api, st, svc, fed, cfg)

	huma.Register(api, huma.Operation{
		OperationID: "file-exists",
		Method:      http.MethodGet,
		Path:        "/api/files/exists",
		Summary:     "Check content-hash existence for dedup",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *fileExistsInput) (*fileExistsOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		if input.Hash == "" {
			return nil, &statusError{ErrorMessage: "hash parameter required", code: http.StatusBadRequest}
		}

		// The upload path normalizes the hash to lowercase; the existence
		// check must do the same, or an uppercase hash answers false for a
		// file the server already has.
		hash := strings.ToLower(input.Hash)

		if len(hash) != 64 || !service.IsHexString(hash) {
			return nil, &statusError{ErrorMessage: "invalid hash format", code: http.StatusBadRequest}
		}

		exists, err := st.FileExistsByHashE(ctx, hash, user.ID)
		if err != nil {
			return nil, err
		}
		var out fileExistsOutput
		out.Body.Exists = exists

		return &out, nil
	})
}

// openFederatedFile acquires a proxy slot and opens the peer's file stream.
// The returned release function must be called exactly once, when the body is
// closed.
func openFederatedFile(
	ctx context.Context,
	fed *federation.Client,
	remoteServer, fileID string,
	maxBytes int64,
	streamTimeout time.Duration,
) (*http.Response, func(), error) {

	timer := time.NewTimer(federatedFileSlotTimeout)
	defer timer.Stop()

	select {
	case federatedFileSlots <- struct{}{}:
	case <-ctx.Done():
		return nil, nil, ctx.Err()
	case <-timer.C:
		return nil, nil, ErrFederatedFileBusy
	}

	streamCtx, cancel := context.WithTimeout(ctx, streamTimeout)
	release := func() {
		cancel()
		<-federatedFileSlots
	}

	headers := http.Header{}
	if rawRequest, ok := requestFromContext(ctx); ok {
		for _, name := range []string{"Range", "If-Range", "If-None-Match", "If-Modified-Since"} {
			if value := rawRequest.Header.Get(name); value != "" {
				headers.Set(name, value)
			}
		}
	}

	remoteURL := fed.URL(remoteServer, federation.Path("files", fileID))
	resp, err := fed.OpenStream(streamCtx, http.MethodGet, remoteURL, nil, maxBytes, headers)
	if err != nil {
		release()
		return nil, nil, err
	}
	return resp, release, nil
}

// federatedFileStreamError maps a peer refusal to the same status locally.
// A 416 keeps its Content-Range and is rendered as a stream response: Huma's
// error type cannot carry response headers.
func federatedFileStreamError(err error) (*huma.StreamResponse, error) {
	if errors.Is(err, ErrFederatedFileBusy) {
		return nil, &statusError{ErrorMessage: "file proxy is busy", code: http.StatusServiceUnavailable}
	}
	if errors.Is(err, federation.ErrResponseTooLarge) {
		return nil, &statusError{ErrorMessage: "federated file is too large", code: http.StatusBadGateway}
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return nil, &statusError{ErrorMessage: "request cancelled", code: http.StatusServiceUnavailable}
	}

	var statusErr *federation.StatusError
	if !errors.As(err, &statusErr) {
		return nil, &statusError{ErrorMessage: "failed to fetch federated file", code: http.StatusBadGateway}
	}

	switch statusErr.Status {
	case http.StatusRequestedRangeNotSatisfiable:
		contentRange := statusErr.Header.Get("Content-Range")
		return &huma.StreamResponse{Body: func(hctx huma.Context) {
			_, w := humachi.Unwrap(hctx)
			w.Header().Set("X-Content-Type-Options", "nosniff")
			if contentRange != "" {
				w.Header().Set("Content-Range", contentRange)
			}
			w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
		}}, nil
	case http.StatusForbidden, http.StatusNotFound, http.StatusTooManyRequests:
		return nil, &statusError{ErrorMessage: "federated file is unavailable", code: statusErr.Status}
	default:
		return nil, &statusError{ErrorMessage: "failed to fetch federated file", code: http.StatusBadGateway}
	}
}

// deadlineWriter renews the response write deadline before every write, so a
// slow client that reads a little at a time is cut off after the timeout while
// a healthy large download is never killed by a fixed total-duration deadline.
type deadlineWriter struct {
	w          io.Writer
	controller *http.ResponseController
	timeout    time.Duration
}

func (d *deadlineWriter) Write(p []byte) (int, error) {
	if err := d.controller.SetWriteDeadline(time.Now().Add(d.timeout)); err != nil {
		slog.Debug("cannot refresh response write deadline", "err", err)
	}
	return d.w.Write(p)
}

// writeFederatedFile relays a peer's response, including its range status,
// without buffering the whole file.
func writeFederatedFile(w http.ResponseWriter, resp *http.Response, release func(), fileID string, writeTimeout time.Duration) {
	body := &releaseReadCloser{ReadCloser: resp.Body, release: release}
	defer body.Close() //nolint:errcheck // best-effort close

	// A client that stops reading must not hold the slot until the peer
	// times out: the write deadline aborts the copy.
	controller := http.NewResponseController(w)
	if deadlineErr := controller.SetWriteDeadline(time.Now().Add(writeTimeout)); deadlineErr != nil {
		slog.Warn("cannot set federated file write deadline", "fileID", fileID, "err", deadlineErr)
	}

	w.Header().Set("Accept-Ranges", "bytes")
	if lastModified := resp.Header.Get("Last-Modified"); lastModified != "" {
		w.Header().Set("Last-Modified", lastModified)
	}
	if etag := resp.Header.Get("ETag"); etag != "" {
		w.Header().Set("ETag", etag)
	}
	if resp.StatusCode == http.StatusNotModified {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	if contentType := resp.Header.Get("Content-Type"); strings.HasPrefix(contentType, "multipart/byteranges") {
		w.Header().Set("Content-Type", contentType)
	}
	if resp.ContentLength >= 0 {
		w.Header().Set("Content-Length", strconv.FormatInt(resp.ContentLength, 10))
	}
	if contentRange := resp.Header.Get("Content-Range"); contentRange != "" {
		w.Header().Set("Content-Range", contentRange)
	}

	w.WriteHeader(resp.StatusCode)
	if _, err := io.Copy(&deadlineWriter{w: w, controller: controller, timeout: writeTimeout}, body); err != nil {
		slog.Warn("federated file stream interrupted", "fileID", fileID, "err", err)
		// The response is already committed; a clean return would make a
		// truncated body look complete on chunked responses.
		panic(http.ErrAbortHandler)
	}
}

// registerServeFile streams local and federated attachments. Split out of
// RegisterFiles so the registration function stays within the complexity
// budget.
func registerServeFile(api huma.API, st *store.Store, svc *service.Service, fed *federation.Client, cfg *config.Config) {
	huma.Register(api, huma.Operation{
		OperationID: "serve-file",
		Method:      http.MethodGet,
		Path:        "/api/files/{fileId}",
		Summary:     "Download a file",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *serveFileInput) (*huma.StreamResponse, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		fileRecord, err := st.GetFile(ctx, input.FileID)
		if err != nil {
			if errors.Is(err, store.ErrFileNotFound) {
				return nil, &statusError{ErrorMessage: msgFileNotFound, code: http.StatusNotFound}
			}
			slog.Error("failed to load file record", "fileID", input.FileID, "err", err)

			return nil, errInternal
		}

		if !svc.UserCanAccessFile(ctx, user.ID, input.FileID) {
			return nil, &statusError{ErrorMessage: "not a member", code: http.StatusForbidden}
		}

		mimeType := fileRecord.MimeType
		originalName := fileRecord.OriginalName

		var remoteResp *http.Response
		var releaseSlot func()
		if fileRecord.RemoteServer != "" {
			if fed == nil {
				return nil, &statusError{ErrorMessage: msgFileNotFound, code: http.StatusNotFound}
			}
			// The generic federation client caps JSON responses at 10 MiB.
			// Stream attachment bytes with their own cap so a large file
			// never sits in memory whole; the slot is held until the response
			// body is closed.
			//nolint:bodyclose // writeFederatedFile closes the response
			resp, release, streamErr := openFederatedFile(
				ctx, fed, fileRecord.RemoteServer, input.FileID,
				maxStoredFileBytes(cfg), config.TransferTimeout(cfg.Uploads.MaxFileBytes),
			)
			if streamErr != nil {
				slog.Warn("federated file stream failed", "fileID", input.FileID, "err", streamErr)
				return federatedFileStreamError(streamErr)
			}
			remoteResp = resp
			releaseSlot = release
		}

		fullPath := filepath.Join(cfg.Uploads.Dir, fileRecord.StoragePath)

		// Check the blob before the headers are written: http.ServeFile would
		// otherwise send a 404 body under the attachment headers, and the
		// browser would save "404 page not found" as the file. The path must
		// stay inside the uploads directory, like the GC insists: a corrupted
		// row must not turn a download into an arbitrary file read.
		if remoteResp == nil {
			if !filestage.IsInsideUploads(cfg.Uploads.Dir, fileRecord.StoragePath) {
				slog.Error("refusing to serve a file outside the uploads directory", "fileID", input.FileID)

				return nil, &statusError{ErrorMessage: msgFileNotFound, code: http.StatusNotFound}
			}
			if _, statErr := os.Stat(fullPath); statErr != nil {
				return nil, &statusError{ErrorMessage: msgFileNotFound, code: http.StatusNotFound}
			}
		}

		return &huma.StreamResponse{
			Body: func(hctx huma.Context) {
				r, w := humachi.Unwrap(hctx)

				// Defense in depth: never MIME-sniff or execute inline scripts,
				// and force download for anything that could be HTML/JS/SVG.
				w.Header().Set("X-Content-Type-Options", "nosniff")
				w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
				w.Header().Set("Content-Type", mimeType)

				disposition := "attachment"
				if filestage.IsInlinableMIME(mimeType) {
					disposition = "inline"
				}

				w.Header().Set("Content-Disposition", filestage.ContentDisposition(disposition, originalName))
				w.Header().Set("Cache-Control", "private, no-store")

				if remoteResp != nil {
					writeFederatedFile(w, remoteResp, releaseSlot, input.FileID, config.TransferTimeout(cfg.Uploads.MaxFileBytes))
					return
				}
				http.ServeFile(w, r, fullPath)
			},
		}, nil
	})
}

// mimeCacheMaxAge matches the pre-migration file cache duration (one day).
const mimeCacheMaxAge = 86400

// maxUploadFieldBytes bounds non-file multipart fields (only the tiny
// encrypted/hash flags are kept). Unknown fields are discarded without
// buffering, so a malicious request cannot make the server hold them in RAM.
const maxUploadFieldBytes = 64 << 10

// encryptedFileOverhead bounds the FCFILE01 framing added to a plaintext file
// up to maxPlaintext bytes: one chunk per 4 MiB plus the terminal chunk, with
// one extra chunk of slack.
func encryptedFileOverhead(maxPlaintext int64) int64 {
	if maxPlaintext < 0 {
		maxPlaintext = 0
	}
	chunks := maxPlaintext/fileEncryptionChunkSize + 2
	if chunks > (math.MaxInt64-fileEncryptionMagicBytes)/fileEncryptionChunkOverhead {
		return math.MaxInt64 - fileEncryptionMagicBytes
	}
	return fileEncryptionMagicBytes + chunks*fileEncryptionChunkOverhead
}

// maxStoredFileBytes bounds one uploaded object on disk: plaintext up to the
// configured limit, or ciphertext with its chunk framing.
func maxStoredFileBytes(cfg *config.Config) int64 {
	return cfg.Uploads.MaxFileBytes + encryptedFileOverhead(cfg.Uploads.MaxFileBytes)
}

func maxUploadBodyBytes(cfg *config.Config) int64 {
	return maxStoredFileBytes(cfg) + uploadMultipartOverhead
}

// multipartUpload is the result of streaming a multipart request into staged
// storage.
type multipartUpload struct {
	staged   filestage.StagedFile
	filename string
	fields   map[string]string
}

func isMaxBytesError(err error) bool {
	maxErr, ok := errors.AsType[*http.MaxBytesError](err)
	return ok && maxErr != nil
}

func closeMultipartPart(part *multipart.Part) {
	if err := part.Close(); err != nil {
		slog.Debug("failed to close multipart part", "err", err)
	}
}

func multipartReadFailure(err error) *statusError {
	if isMaxBytesError(err) {
		return &statusError{ErrorMessage: msgFileTooLarge, code: http.StatusRequestEntityTooLarge}
	}
	return &statusError{ErrorMessage: msgInvalidMultipartBody, code: http.StatusBadRequest}
}

func stageUploadPart(part *multipart.Part, cfg *config.Config) (filestage.StagedFile, *statusError) {
	staged, err := filestage.StageAndHashFileWithLimit(
		part, "", false, cfg.Uploads.Dir, maxStoredFileBytes(cfg),
	)
	closeMultipartPart(part)
	if err == nil {
		return staged, nil
	}
	if isMaxBytesError(err) || errors.Is(err, filestage.ErrFileTooLarge) {
		return staged, &statusError{ErrorMessage: msgFileTooLarge, code: http.StatusRequestEntityTooLarge}
	}
	if errors.Is(err, io.ErrUnexpectedEOF) {
		return staged, &statusError{ErrorMessage: msgInvalidMultipartBody, code: http.StatusBadRequest}
	}
	slog.Error("failed to stage file", "err", err)
	return staged, &statusError{ErrorMessage: "failed to process file", code: http.StatusInternalServerError}
}

func readUploadField(part *multipart.Part) (string, *statusError) {
	defer closeMultipartPart(part)
	data, err := io.ReadAll(io.LimitReader(part, maxUploadFieldBytes+1))
	if err != nil {
		return "", multipartReadFailure(err)
	}
	if len(data) > maxUploadFieldBytes {
		return "", &statusError{ErrorMessage: msgInvalidMultipartBody, code: http.StatusBadRequest}
	}
	return string(data), nil
}

func discardMultipartPart(part *multipart.Part) *statusError {
	defer closeMultipartPart(part)
	if _, err := io.Copy(io.Discard, part); err != nil {
		return multipartReadFailure(err)
	}
	return nil
}

// parseUploadMultipart streams a multipart upload straight into staged
// storage entirely under uploadsDir: unlike ParseMultipartForm it never
// spools the file part to os.TempDir first and then copies it again. Fields
// may appear in any order; unknown fields are discarded.
func parseUploadMultipart(cfg *config.Config, r *http.Request) (*multipartUpload, *statusError) {
	upload := &multipartUpload{fields: map[string]string{}}
	reader, err := r.MultipartReader()
	if err != nil {
		return nil, &statusError{ErrorMessage: msgInvalidMultipartBody, code: http.StatusBadRequest}
	}

	var staged filestage.StagedFile
	hasFile := false
	success := false
	defer func() {
		if !success && staged.TempPath != "" {
			os.Remove(staged.TempPath) //nolint:errcheck,gosec // best-effort cleanup
		}
	}()

	for {
		part, partErr := reader.NextPart()
		if errors.Is(partErr, io.EOF) {
			break
		}
		if partErr != nil {
			return nil, multipartReadFailure(partErr)
		}

		name := part.FormName()
		switch {
		case !hasFile && name == "file" && part.FileName() != "":
			hasFile = true
			upload.filename = part.FileName()
			// The encrypted/hash fields can follow the file part, so stage
			// with the largest allowed limit and validate plaintext size
			// after parsing the fields.
			var status *statusError
			staged, status = stageUploadPart(part, cfg)
			if status != nil {
				return nil, status
			}
		case name == fieldEncrypted || name == fieldHash:
			value, status := readUploadField(part)
			if status != nil {
				return nil, status
			}
			if _, exists := upload.fields[name]; !exists {
				upload.fields[name] = value
			}
		default:
			if status := discardMultipartPart(part); status != nil {
				return nil, status
			}
		}
	}

	if !hasFile {
		return nil, &statusError{ErrorMessage: "missing file", code: http.StatusBadRequest}
	}
	upload.staged = staged
	success = true
	return upload, nil
}

// uploadFile mirrors the pre-migration multipart upload flow: cap, parse, stage,
// dedup, persist. uploader is the account that owns the resulting file
// record: only the owner may attach it to a message later.
func uploadFile(
	ctx context.Context,
	st *store.Store,
	svc *service.Service,
	cfg *config.Config,
	uploader string,
	w http.ResponseWriter,
	r *http.Request,
) (*uploadFileOutput, error) {

	r.Body = http.MaxBytesReader(w, r.Body, maxUploadBodyBytes(cfg))

	parsed, parseStatus := parseUploadMultipart(cfg, r)
	if parseStatus != nil {
		return nil, parseStatus
	}
	staged, filename := parsed.staged, parsed.filename
	defer os.Remove(staged.TempPath) //nolint:errcheck // best-effort: failure is not actionable

	clientHash, encrypted, errKey := filestage.ParseFileHashValues(parsed.fields[fieldEncrypted], parsed.fields[fieldHash])
	if errKey != "" {
		return nil, &statusError{ErrorMessage: errKey, code: http.StatusBadRequest}
	}
	bot, err := st.GetBotE(ctx, uploader)
	if err != nil {
		return nil, err
	}
	if bot != nil && bot.EncryptionMode == "e2ee" && !encrypted {
		return nil, &statusError{ErrorMessage: "encrypted file required for this bot", code: http.StatusBadRequest}
	}
	if encrypted {
		staged.Hash = clientHash
	} else if staged.Size > cfg.Uploads.MaxFileBytes {
		return nil, &statusError{ErrorMessage: "file too large", code: http.StatusRequestEntityTooLarge}
	}

	check, deduped, err := svc.DedupFileByHash(ctx, &service.FileUpload{
		Hash:         staged.Hash,
		MimeType:     staged.MimeType,
		Size:         staged.Size,
		OriginalName: filename,
		Uploader:     uploader,
		Encrypted:    encrypted,
	})
	if err != nil {
		// A dedup/miss quota rejection is answered with 413, like the
		// fast-path and the final insert — not a 500.
		if errors.Is(err, service.ErrUploadQuotaExceeded) {
			return nil, &statusError{ErrorMessage: msgStorageQuotaExceeded, code: http.StatusRequestEntityTooLarge}
		}
		slog.Error("failed to dedup file", "err", err)
		return nil, &statusError{ErrorMessage: msgSaveFileMetadata, code: http.StatusInternalServerError}
	}

	if deduped {
		status := http.StatusCreated
		if check.ExactMatch {
			status = http.StatusOK
		}

		var out uploadFileOutput
		out.Body.File = check.File.ToFileInfo()
		out.Status = status

		return &out, nil
	}

	if err := os.Rename(staged.TempPath, staged.FullPath); err != nil {
		return nil, &statusError{ErrorMessage: "failed to save file", code: http.StatusInternalServerError}
	}

	saved, err := svc.CreateUploadedFile(ctx, staged.Hash, staged.MimeType, staged.Size, filename, staged.RelativePath, uploader, encrypted)
	if err != nil {
		// The rename already happened, so the deferred TempPath cleanup no
		// longer applies: remove the renamed file best-effort instead of
		// leaving an orphan with no DB row.
		os.Remove(staged.FullPath) //nolint:errcheck,gosec // best-effort: already failing
		// The early EnsureUploadQuota is only a fast-path: a concurrent
		// upload may have filled the quota after it passed, and the
		// in-mutex recheck reports it here.
		if errors.Is(err, service.ErrUploadQuotaExceeded) {
			return nil, &statusError{ErrorMessage: msgStorageQuotaExceeded, code: http.StatusRequestEntityTooLarge}
		}
		slog.Error("failed to save file metadata", "err", err)
		return nil, &statusError{ErrorMessage: msgSaveFileMetadata, code: http.StatusInternalServerError}
	}

	var out uploadFileOutput
	out.Body.File = saved.ToFileInfo()
	out.Status = http.StatusCreated

	return &out, nil
}

type serveFileInput struct {
	FileID string `path:"fileId"`
}

type fileExistsInput struct {
	Hash string `query:"hash"`
}

type fileExistsOutput struct {
	Body struct {
		Exists bool `json:"exists"`
	}
}

type uploadFileOutput struct {
	Status int
	Body   struct {
		File model.FileInfo `json:"file"`
	}
}

func (o *uploadFileOutput) GetStatus() int {
	return o.Status
}
