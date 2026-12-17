package transport

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strconv"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humachi"

	"fast_chat/config"
	"fast_chat/federation"
	"fast_chat/internal/filestage"
	"fast_chat/service"
	"fast_chat/store"
)

//nolint:dupl // one function registers the Bot API file surface.
func registerBotsFiles(api huma.API, st *store.Store, svc *service.Service, fed *federation.Client, cfg *config.Config) {
	huma.Register(api, huma.Operation{
		OperationID:  "bot-upload-file",
		Method:       http.MethodPost,
		Path:         "/api/bot-api/uploadFile",
		Summary:      "Upload a file as a bot (multipart/form-data)",
		MaxBodyBytes: maxUploadBodyBytes(cfg),
	}, func(ctx context.Context, _ *struct{}) (*uploadFileOutput, error) {
		bot, _, err := botFromContext(ctx, svc)
		if err != nil {
			return nil, err
		}
		rawRequest, hasRequest := requestFromContext(ctx)
		rawWriter, hasWriter := responseWriterFromContext(ctx)
		if !hasRequest || !hasWriter {
			return nil, errInternal
		}
		return uploadFile(ctx, st, svc, cfg, bot.UserID, rawWriter, rawRequest)
	})
	huma.Register(api, huma.Operation{
		OperationID: "bot-send-file",
		Method:      http.MethodPost,
		Path:        "/api/bot-api/sendFile",
		Summary:     "Send a previously uploaded file to a bot chat",
	}, func(ctx context.Context, input *botSendFileInput) (*botSendMessageOutput, error) {
		bot, user, err := botFromContext(ctx, svc)
		if err != nil {
			return nil, err
		}
		msg, err := svc.SendBotFile(ctx, bot.UserID, input.Body.ChatID, input.Body.FileID, input.Body.Caption)
		if err != nil {
			return nil, botError(err)
		}
		return newBotSendOutput(msg, user, http.StatusCreated), nil
	})
	huma.Register(api, huma.Operation{
		OperationID: "bot-send-location",
		Method:      http.MethodPost,
		Path:        "/api/bot-api/sendLocation",
		Summary:     "Send a location to a bot chat",
	}, func(ctx context.Context, input *botSendLocationInput) (*botSendMessageOutput, error) {
		bot, user, err := botFromContext(ctx, svc)
		if err != nil {
			return nil, err
		}
		msg, err := svc.SendBotLocation(ctx, bot.UserID, input.Body.ChatID, input.Body.Latitude, input.Body.Longitude)
		if err != nil {
			return nil, botError(err)
		}
		return newBotSendOutput(msg, user, http.StatusCreated), nil
	})
	huma.Register(api, huma.Operation{
		OperationID: "bot-download-file",
		Method:      http.MethodGet,
		Path:        "/api/bot-api/files/{fileId}",
		Summary:     "Download a plaintext file attached to a bot chat",
	}, func(ctx context.Context, input *botFileInput) (*huma.StreamResponse, error) {
		bot, _, err := botFromContext(ctx, svc)
		if err != nil {
			return nil, err
		}
		file, err := st.GetFile(ctx, input.FileID)
		if err != nil {
			return nil, &statusError{ErrorMessage: msgFileNotFound, code: http.StatusNotFound}
		}
		if !svc.UserCanAccessFile(ctx, bot.UserID, input.FileID) {
			return nil, &statusError{ErrorMessage: "not a member", code: http.StatusForbidden}
		}

		var remoteResp *http.Response
		var releaseSlot func()
		if file.RemoteServer != "" {
			//nolint:bodyclose // writeFederatedFile closes the response
			resp, release, streamErr := openFederatedFile(
				ctx, fed, file.RemoteServer, input.FileID,
				maxStoredFileBytes(cfg), config.TransferTimeout(cfg.Uploads.MaxFileBytes),
			)
			if streamErr != nil {
				slog.Warn("bot federated file stream failed", "fileID", input.FileID, "err", streamErr)
				return federatedFileStreamError(streamErr)
			}
			remoteResp = resp
			releaseSlot = release
		}

		fullPath := filepath.Join(cfg.Uploads.Dir, file.StoragePath)
		// Mirror the user-facing file endpoint: refuse corrupted StoragePath
		// rows that escape the uploads directory, and check existence before
		// headers so a 404 body is never saved under the attachment headers.
		if remoteResp == nil {
			if !filestage.IsInsideUploads(cfg.Uploads.Dir, file.StoragePath) {
				slog.Error("refusing to serve a bot file outside the uploads directory", "fileID", input.FileID)
				return nil, &statusError{ErrorMessage: msgFileNotFound, code: http.StatusNotFound}
			}
			if _, statErr := os.Stat(fullPath); statErr != nil {
				return nil, &statusError{ErrorMessage: msgFileNotFound, code: http.StatusNotFound}
			}
		}
		botTransferTimeout := config.TransferTimeout(cfg.Uploads.MaxFileBytes)
		return &huma.StreamResponse{Body: func(hctx huma.Context) {
			r, w := humachi.Unwrap(hctx)
			// Same hardening as the user-facing file endpoint: never sniff or
			// execute inline scripts, and force download for HTML/JS/SVG. A
			// bot file served inline would run in the site origin.
			w.Header().Set("X-Content-Type-Options", "nosniff")
			w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
			w.Header().Set("Content-Type", file.MimeType)

			disposition := contentDispositionAttachment
			if filestage.IsInlinableMIME(file.MimeType) {
				disposition = contentDispositionInline
			}

			w.Header().Set("Content-Disposition", filestage.ContentDisposition(disposition, file.OriginalName))
			w.Header().Set("Cache-Control", "private, max-age="+strconv.Itoa(mimeCacheMaxAge))

			if remoteResp != nil {
				writeFederatedFile(w, remoteResp, releaseSlot, file.ID, botTransferTimeout)
				return
			}
			http.ServeFile(w, r, fullPath)
		}}, nil
	})
}

// Content-Disposition values shared with the federated file stream.
const (
	contentDispositionAttachment = "attachment"
	contentDispositionInline     = "inline"
)

type botSendFileInput struct {
	Body struct {
		ChatID  string `json:"chat_id"` //nolint:tagliatelle // Bot API uses snake_case
		FileID  string `json:"file_id"` //nolint:tagliatelle // Bot API uses snake_case
		Caption string `json:"caption,omitempty"`
	}
}

type botSendLocationInput struct {
	Body struct {
		ChatID    string  `json:"chat_id"` //nolint:tagliatelle // Bot API uses snake_case
		Latitude  float64 `json:"latitude"`
		Longitude float64 `json:"longitude"`
	}
}

type botFileInput struct {
	FileID string `path:"fileId"`
}
