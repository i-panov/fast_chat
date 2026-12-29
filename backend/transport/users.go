package transport

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"unicode/utf8"

	"github.com/danielgtaylor/huma/v2"

	"fast_chat/config"
	"fast_chat/federation"
	"fast_chat/model"
	"fast_chat/service"
	"fast_chat/store"
)

// RegisterUsers adds the config, user-search, public-key, and key-backup
// operations. All routes except /api/config require a Bearer token.
func RegisterUsers(api huma.API, st *store.Store, svc *service.Service, fed *federation.Client, cfg *config.Config, apiCfg *APIConfig) {
	registerClientConfig(api, svc, cfg, apiCfg)
	registerUserProfile(api, st, svc)
	registerUserSearch(api, st, fed, cfg)
	registerUserKeys(api, st, fed, cfg)
	registerKeyBackup(api, st)
	registerUserAvatar(api, st)
	registerUserBlocks(api, st, svc)
	registerUserDevices(api, st)
	registerUserAliases(api, svc)
}

// registerUserProfile exposes the caller's own profile fields. The username is
// deliberately immutable: it is part of every id and every federation route,
// so renaming it would break conversations that were already shared.
func registerUserProfile(api huma.API, st *store.Store, svc *service.Service) {
	// The client caches the profile in localStorage at login time. Without a
	// read endpoint, a role granted by an administrator in the panel would not
	// reach an already signed-in browser until the user logged out and back in.
	huma.Register(api, huma.Operation{
		OperationID: "get-me",
		Method:      http.MethodGet,
		Path:        pathProfile,
		Summary:     "Get the caller's profile",
		Security:    []map[string][]string{{bearerScheme: {}}},
		// A role-bearing response must not be reused by an intermediary. The
		// Authorization header already prevents shared caching, but no-store
		// makes the intent explicit.
		Middlewares: huma.Middlewares{
			func(ctx huma.Context, next func(huma.Context)) {
				ctx.SetHeader("Cache-Control", "no-store")
				next(ctx)
			},
		},
	}, func(ctx context.Context, _ *struct{}) (*userEnvelopeOutput, error) {
		auth, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}
		if auth.User == nil {
			return nil, errInternal
		}

		pub := auth.User.Public()
		// The own-account response may carry the role; public user DTOs must
		// not. The client uses this field to refresh its cached account.
		pub.IsAdmin = auth.User.IsAdmin
		pub.Online = st.IsOnline(auth.ID)

		var out userEnvelopeOutput
		out.Body.User = pub

		return &out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "update-me",
		Method:      http.MethodPatch,
		Path:        pathProfile,
		Summary:     "Update the caller's profile",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *updateMeInput) (*userEnvelopeOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		updated, err := svc.UpdateDisplayName(ctx, user.ID, input.Body.DisplayName)
		if err != nil {
			if errors.Is(err, service.ErrDisplayNameInvalid) {
				return nil, &statusError{
					ErrorMessage: service.ErrDisplayNameInvalid.Error(),
					code:         http.StatusBadRequest,
				}
			}
			if errors.Is(err, service.ErrUserNotFound) {
				return nil, &statusError{ErrorMessage: msgUserNotFound, code: http.StatusNotFound}
			}

			return nil, errInternal
		}

		var out userEnvelopeOutput
		out.Body.User = updated
		// Keep the own-account responses symmetric: GET /me carries the role,
		// so a PATCH response must not silently drop it.
		out.Body.User.IsAdmin = user.IsAdmin
		out.Body.User.Online = st.IsOnline(user.ID)

		return &out, nil
	})
}

// registerClientConfig registers a subset of the operations.
func registerClientConfig(api huma.API, svc *service.Service, cfg *config.Config, apiCfg *APIConfig) {
	huma.Register(api, huma.Operation{
		OperationID: "get-config",
		Method:      http.MethodGet,
		Path:        "/api/config",
		Summary:     "Public client configuration",
	}, func(ctx context.Context, _ *struct{}) (*configOutput, error) {
		ttls := svc.EffectiveMessageTTLs(ctx)
		var out configOutput
		out.Body.MessageEditTTL = ttls.EditTTL
		out.Body.MessageDeleteTTL = ttls.DeleteTTL
		out.Body.LiveKitEnabled = cfg.LiveKit.Enabled
		out.Body.MaxFileBytes = cfg.Uploads.MaxFileBytes
		out.Body.Version = apiCfg.Version
		out.Body.Commit = apiCfg.Commit
		out.Body.BuildNumber = apiCfg.BuildNumber
		out.Body.WebClientVersion = apiCfg.WebClientVersion

		return &out, nil
	})
}

// registerUserSearch registers a subset of the operations.
func registerUserSearch(api huma.API, st *store.Store, fed *federation.Client, cfg *config.Config) {
	huma.Register(api, huma.Operation{
		OperationID: "search-users",
		Method:      http.MethodGet,
		Path:        "/api/users/search",
		Summary:     "Search users by nick (local or federated)",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *searchUsersInput) (*searchUsersOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		query := input.Q
		if before, after, has := strings.Cut(query, ":"); has {
			return searchFederated(ctx, st, fed, before, after, user.ID, cfg.Server.Domain, cfg.Federation.AllowPrivateAddresses)
		}

		if utf8.RuneCountInString(strings.TrimSpace(query)) < service.MinSearchRunes {
			return &searchUsersOutput{Body: struct {
				Users []model.PublicUser `json:"users"`
			}{Users: []model.PublicUser{}}}, nil
		}

		users := filterBlockedUsers(ctx, st, user.ID, st.SearchUsers(ctx, query, user.ID))

		return &searchUsersOutput{Body: struct {
			Users []model.PublicUser `json:"users"`
		}{Users: users}}, nil
	})
}

// registerUserKeys registers a subset of the operations.
//
//nolint:gocognit,funlen // two key operations share setup and validation
func registerUserKeys(api huma.API, st *store.Store, fed *federation.Client, cfg *config.Config) {
	huma.Register(api, huma.Operation{
		OperationID: "update-public-key",
		Method:      http.MethodPut,
		Path:        "/api/users/public-key",
		Summary:     "Store the caller's E2E public key",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *updatePublicKeyInput) (*statusOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		rawKey, err := service.DecodePublicKey(input.Body.PublicKey)
		if err != nil {
			return nil, &statusError{ErrorMessage: msgInvalidPublicKey, code: http.StatusBadRequest}
		}
		rawIdentity, identityErr := service.DecodePublicKey(input.Body.IdentityPublicKey)
		if identityErr != nil {
			return nil, &statusError{ErrorMessage: msgInvalidPublicKey, code: http.StatusBadRequest}
		}

		normalized := base64.StdEncoding.EncodeToString(rawKey)
		normalizedIdentity := base64.StdEncoding.EncodeToString(rawIdentity)
		version := max(input.Body.MasterKeyVersion, 1)
		if err := service.ValidateAccountKeySignature(normalized, normalizedIdentity, input.Body.KeyIdentitySig, version); err != nil {
			return nil, &statusError{ErrorMessage: msgInvalidPublicKey, code: http.StatusBadRequest}
		}

		if err := st.UpdateUserMasterKeyWithSig(ctx, user.ID, normalized, normalizedIdentity, input.Body.KeyIdentitySig, version); err != nil {
			if errors.Is(err, store.ErrStaleMasterKey) {
				return nil, &statusError{
					ErrorMessage: "stale E2EE key version",
					ErrorCode:    "stale-master-key",
					code:         http.StatusConflict,
				}
			}
			slog.Error("failed to update public key", "err", err)
			return nil, errInternal
		}

		return &statusOutput{Body: struct {
			Status string `example:"ok" json:"status"`
		}{Status: "ok"}}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "get-user-public-key",
		Method:      http.MethodGet,
		Path:        "/api/users/{userId}/public-key",
		Summary:     "Fetch a user's E2E public key (proxied for federated users)",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *publicKeyPathInput) (*publicKeyOutput, error) {
		if _, ok := userFromContext(ctx); !ok {
			return nil, errUnauthorized
		}

		remoteDomain := service.RemoteServerFromIDFor(input.UserID, cfg.Federation.AllowPrivateAddresses)
		if remoteDomain == "" || remoteDomain == cfg.Server.Domain {
			publicKey, identityKey, identitySig, version, exists := st.GetUserMasterKeyWithSig(ctx, input.UserID)
			if !exists {
				return nil, &statusError{ErrorMessage: "user has no public key", code: http.StatusNotFound}
			}

			return publicKeyResponseBody(publicKey, identityKey, identitySig, version), nil
		}

		if fed == nil {
			return nil, &statusError{ErrorMessage: "failed to fetch public key", code: http.StatusBadGateway}
		}

		remoteURL := fed.URL(remoteDomain, federation.Path("users", input.UserID, "public-key"))

		data, err := fed.Request(ctx, http.MethodGet, remoteURL, nil)
		if err != nil {
			slog.Warn("remote public key fetch failed", "err", err)
			return nil, &statusError{ErrorMessage: "failed to fetch public key", code: http.StatusBadGateway}
		}

		var result struct {
			PublicKey         string `json:"publicKey"`
			IdentityPublicKey string `json:"identityPublicKey"`
			KeyIdentityKey    string `json:"keyIdentityKey"`
			KeyIdentitySig    string `json:"keyIdentitySig"`
			KeyVersion        string `json:"keyVersion"`
			MasterKeyVersion  int    `json:"masterKeyVersion"`
		}

		if err := json.Unmarshal(data, &result); err != nil || result.PublicKey == "" {
			return nil, &statusError{ErrorMessage: msgFailedParseRemote, code: http.StatusBadGateway}
		}

		// A peer must not plant arbitrary bytes as someone's E2E keys: both
		// must decode to 32-byte public keys like locally stored ones.
		if _, err := service.DecodePublicKey(result.PublicKey); err != nil {
			return nil, &statusError{ErrorMessage: "invalid remote public key", code: http.StatusBadGateway}
		}
		// Identity is optional for encryption and old/partial accounts may
		// not have it; only reject bytes that are present but malformed.
		if result.IdentityPublicKey != "" {
			if _, err := service.DecodePublicKey(result.IdentityPublicKey); err != nil {
				return nil, &statusError{ErrorMessage: "invalid remote identity key", code: http.StatusBadGateway}
			}
		}

		keyVersion := result.KeyVersion
		if keyVersion == "" {
			keyVersion = service.KeyVersionFor(result.PublicKey)
		}
		version := max(result.MasterKeyVersion, 1)
		if result.KeyIdentitySig != "" {
			identityKey := result.KeyIdentityKey
			if identityKey == "" {
				identityKey = result.IdentityPublicKey
			}
			if err := service.ValidateAccountKeySignature(result.PublicKey, identityKey, result.KeyIdentitySig, version); err != nil {
				return nil, &statusError{ErrorMessage: "invalid remote key identity signature", code: http.StatusBadGateway}
			}
			result.IdentityPublicKey = identityKey
		}

		var out publicKeyOutput
		out.Body.PublicKey = result.PublicKey
		out.Body.IdentityPublicKey = result.IdentityPublicKey
		out.Body.KeyIdentityKey = result.KeyIdentityKey
		out.Body.KeyIdentitySig = result.KeyIdentitySig
		out.Body.KeyVersion = keyVersion
		out.Body.MasterKeyVersion = version

		return &out, nil
	})
}

// registerKeyBackup registers a subset of the operations.
func registerKeyBackup(api huma.API, st *store.Store) {
	huma.Register(api, huma.Operation{
		OperationID: "set-key-backup",
		Method:      http.MethodPut,
		Path:        pathKeyBackup,
		Summary:     "Store the caller's encrypted key backup",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *setKeyBackupInput) (*statusOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		if input.Body.Backup == "" || len(input.Body.Backup) > maxKeyBackupLen {
			return nil, &statusError{ErrorMessage: msgInvalidBackup, code: http.StatusBadRequest}
		}

		if !validKeyBackupBlob(input.Body.Backup) {
			return nil, &statusError{ErrorMessage: msgInvalidBackup, code: http.StatusBadRequest}
		}

		version := max(input.Body.MasterKeyVersion, 1)
		if err := st.SetKeyBackup(ctx, user.ID, input.Body.Backup, version); err != nil {
			if errors.Is(err, store.ErrStaleKeyBackup) {
				return nil, &statusError{
					ErrorMessage: "stale E2EE key backup",
					ErrorCode:    "stale-key-backup",
					code:         http.StatusConflict,
				}
			}
			slog.Error("failed to store key backup", "err", err)
			return nil, errInternal
		}

		return &statusOutput{Body: struct {
			Status string `example:"ok" json:"status"`
		}{Status: "ok"}}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "get-key-backup",
		Method:      http.MethodGet,
		Path:        pathKeyBackup,
		Summary:     "Fetch the caller's key backup",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, _ *struct{}) (*keyBackupOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		blob, err := st.GetKeyBackupE(ctx, user.ID)
		if err != nil {
			return nil, err
		}
		if blob == "" {
			return nil, &statusError{ErrorMessage: "no key backup", code: http.StatusNotFound}
		}

		return &keyBackupOutput{Body: struct {
			Backup string `json:"backup"`
		}{Backup: blob}}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "delete-key-backup",
		Method:      http.MethodDelete,
		Path:        pathKeyBackup,
		Summary:     "Revoke the caller's key backup",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *deleteKeyBackupInput) (*statusOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		if err := st.DeleteKeyBackup(ctx, user.ID, max(input.MasterKeyVersion, 1)); err != nil {
			if errors.Is(err, store.ErrStaleKeyBackup) {
				return nil, &statusError{
					ErrorMessage: "stale E2EE key backup",
					ErrorCode:    "stale-key-backup",
					code:         http.StatusConflict,
				}
			}
			slog.Error("failed to delete key backup", "err", err)
			return nil, errInternal
		}

		slog.Info("key backup deleted", "userId", user.ID)

		return &statusOutput{Body: struct {
			Status string `example:"ok" json:"status"`
		}{Status: "ok"}}, nil
	})
}

// maxKeyBackupLen bounds the accepted backup blob size. The v4 container can
// carry a password wrapper, a passkey wrapper and the capped key/identity
// history; 64 KiB was no longer enough for the worst case.
const maxKeyBackupLen = 128 << 10

type configOutput struct {
	Body struct {
		MessageEditTTL   int    `json:"messageEditTTL"`   //nolint:tagliatelle // wire format fixed by the frontend
		MessageDeleteTTL int    `json:"messageDeleteTTL"` //nolint:tagliatelle // wire format fixed by the frontend
		LiveKitEnabled   bool   `json:"livekitEnabled"`   //nolint:tagliatelle // the public API spells the SFU name as one word
		MaxFileBytes     int64  `json:"maxFileBytes"`     //nolint:tagliatelle // wire format fixed by the frontend
		Version          string `json:"version"`
		Commit           string `json:"commit"`
		BuildNumber      string `json:"buildNumber"`
		WebClientVersion string `json:"webClientVersion"`
	}
}

type searchUsersInput struct {
	Q string `doc:"Search query" query:"q"`
}

type searchUsersOutput struct {
	Body struct {
		Users []model.PublicUser `json:"users"`
	}
}

type updatePublicKeyInput struct {
	Body struct {
		PublicKey         string `json:"publicKey"`
		IdentityPublicKey string `json:"identityPublicKey"`
		KeyIdentitySig    string `json:"keyIdentitySig,omitempty"`
		MasterKeyVersion  int    `json:"masterKeyVersion"`
	}
}

type statusOutput struct {
	Body struct {
		Status string `example:"ok" json:"status"`
	}
}

type publicKeyPathInput struct {
	UserID string `path:"userId"`
}

type publicKeyOutput struct {
	Body struct {
		PublicKey         string `json:"publicKey"`
		IdentityPublicKey string `json:"identityPublicKey"`
		KeyIdentityKey    string `json:"keyIdentityKey,omitempty"`
		KeyIdentitySig    string `json:"keyIdentitySig,omitempty"`
		KeyVersion        string `json:"keyVersion"`
		MasterKeyVersion  int    `json:"masterKeyVersion"`
		EncryptionMode    string `json:"encryptionMode,omitempty"`
	}
}

func publicKeyResponseBody(key, identityKey, identitySig string, version int) *publicKeyOutput {
	version = max(version, 1)
	var out publicKeyOutput
	out.Body.PublicKey = key
	out.Body.IdentityPublicKey = identityKey
	out.Body.KeyIdentityKey = identityKey
	out.Body.KeyIdentitySig = identitySig
	out.Body.KeyVersion = service.KeyVersionFor(key)
	out.Body.MasterKeyVersion = version
	out.Body.EncryptionMode = "server"

	return &out
}

type setKeyBackupInput struct {
	Body struct {
		Backup           string `json:"backup"`
		MasterKeyVersion int    `json:"masterKeyVersion"`
	}
}

// validKeyBackupBlob accepts only the v4 master-key container. The server
// cannot decrypt it, but rejecting older shapes stops a stale tab from
// replacing the current backup with an unreadable v2 blob.
func validKeyBackupBlob(blob string) bool {
	raw, err := base64.StdEncoding.DecodeString(blob)
	if err != nil {
		return false
	}
	var container struct {
		V        int     `json:"v"`
		Password *string `json:"password"`
		Passkey  *struct {
			CredentialID string `json:"credentialId"`
			Salt         string `json:"salt"`
			Blob         string `json:"blob"`
		} `json:"passkey"`
	}
	if json.Unmarshal(raw, &container) != nil || container.V != 4 {
		return false
	}
	// Password is the portable recovery factor and must always be present;
	// passkey is only an additional wrapper.
	return container.Password != nil && *container.Password != ""
}

type deleteKeyBackupInput struct {
	MasterKeyVersion int `query:"masterKeyVersion"`
}

type keyBackupOutput struct {
	Body struct {
		Backup string `json:"backup"`
	}
}

// pathKeyBackup is the key-backup route (PUT/GET/DELETE).
const pathKeyBackup = "/api/users/key-backup"

// maxFederatedSearchResults caps how many proxied remote users one search
// answers. The peer may send far more; forwarding all of it would amplify
// one remote reply into our client's response.
const maxFederatedSearchResults = 20

// searchFederated handles "nick:domain" search queries, proxying to the
// remote server when needed (mirrors the pre-migration searchFederated handler).
func searchFederated(
	ctx context.Context,
	st *store.Store,
	fed *federation.Client,
	remoteNick, remoteDomain, callerID, localDomain string,
	allowPrivate bool,
) (*searchUsersOutput, error) {

	badRequest := &statusError{ErrorMessage: "invalid search query", code: http.StatusBadRequest}

	if remoteNick == "" || remoteDomain == "" || utf8.RuneCountInString(remoteNick) < service.MinSearchRunes {
		return nil, badRequest
	}

	if !service.IsValidRemoteDomainFor(remoteDomain, allowPrivate) {
		return nil, badRequest
	}

	if remoteDomain == localDomain {
		users := filterBlockedUsers(ctx, st, callerID, st.SearchUsers(ctx, remoteNick, callerID))

		return &searchUsersOutput{Body: struct {
			Users []model.PublicUser `json:"users"`
		}{Users: users}}, nil
	}

	if fed == nil {
		return nil, &statusError{ErrorMessage: "remote search failed", code: http.StatusBadGateway}
	}

	remoteURL := fed.URL(remoteDomain, federation.Path("users", "search")+"?q="+url.QueryEscape(remoteNick))

	data, err := fed.Request(ctx, http.MethodGet, remoteURL, nil)
	if err != nil {
		slog.Warn("remote search failed", "err", err)
		return nil, &statusError{ErrorMessage: "remote search failed", code: http.StatusBadGateway}
	}

	var result struct {
		Users []model.PublicUser `json:"users"`
	}

	if err := json.Unmarshal(data, &result); err != nil {
		return nil, &statusError{ErrorMessage: msgFailedParseRemote, code: http.StatusInternalServerError}
	}

	if result.Users == nil {
		result.Users = []model.PublicUser{}
	}

	if len(result.Users) > maxFederatedSearchResults {
		result.Users = result.Users[:maxFederatedSearchResults]
	}
	result.Users = filterBlockedUsers(ctx, st, callerID, result.Users)

	// The peer is untrusted: keep only fields that are safe to render. An id
	// from another server would let a peer inject a local-looking account,
	// isAdmin would draw an admin badge, and a foreign avatarUrl would make
	// the browser fetch from an arbitrary host.
	validated := result.Users[:0]
	for idx := range result.Users {
		user := result.Users[idx]
		if service.RemoteServerFromIDFor(user.ID, allowPrivate) != remoteDomain {
			continue
		}
		user.IsAdmin = false
		user.AvatarURL = ""
		user.Online = false
		user.IsBot = false
		user.Username = sanitizePeerText(user.Username)
		user.Nick = sanitizePeerText(user.Nick)
		user.DisplayName = sanitizePeerText(user.DisplayName)
		if user.Nick == "" {
			if before, _, has := strings.Cut(user.ID, ":"); has {
				user.Nick = sanitizePeerText(before)
			}
		}
		validated = append(validated, user)
	}
	result.Users = validated

	return &searchUsersOutput{Body: struct {
		Users []model.PublicUser `json:"users"`
	}{Users: result.Users}}, nil
}

// sanitizePeerText bounds a peer-supplied display string and strips control
// and bidi characters before it is rendered by local clients.
func sanitizePeerText(value string) string {
	const maxRunes = 64
	runes := make([]rune, 0, min(len(value), maxRunes))
	for _, r := range strings.TrimSpace(value) {
		if r < 0x20 || r == 0x7f || (r >= 0x202a && r <= 0x202e) || (r >= 0x2066 && r <= 0x2069) {
			continue
		}
		if len(runes) >= maxRunes {
			break
		}
		runes = append(runes, r)
	}
	return strings.TrimSpace(string(runes))
}

// registerUserAvatar lets a user set or clear their profile avatar. The file
// must belong to the user and be an image; the file access rule in the
// service makes it readable to authenticated users.
func registerUserAvatar(api huma.API, st *store.Store) {
	huma.Register(api, huma.Operation{
		OperationID: "update-user-avatar",
		Method:      http.MethodPost,
		Path:        "/api/users/avatar",
		Summary:     "Set the profile avatar by file ID",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *userAvatarInput) (*userEnvelopeOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		fileID := input.Body.FileID
		if fileID != "" {
			file, err := st.GetFile(ctx, fileID)
			if err != nil {
				return nil, &statusError{ErrorMessage: msgFileNotFound, code: http.StatusBadRequest}
			}
			if file.UploadedBy != user.ID {
				return nil, &statusError{ErrorMessage: "invalid avatar file", code: http.StatusBadRequest}
			}
			if !strings.HasPrefix(file.MimeType, "image/") {
				return nil, &statusError{ErrorMessage: "avatar must be an image", code: http.StatusBadRequest}
			}
		}

		updated, err := st.UpdateUserAvatar(ctx, user.ID, fileID)
		if err != nil {
			return nil, &statusError{ErrorMessage: msgUserNotFound, code: http.StatusNotFound}
		}

		var out userEnvelopeOutput
		out.Body.User = updated.Public()
		return &out, nil
	})
}

type userAvatarInput struct {
	Body struct {
		FileID string `json:"fileId"`
	}
}

// userEnvelopeOutput is the shared shape of GET and PATCH /api/users/me.
type userEnvelopeOutput struct {
	Body struct {
		User model.PublicUser `json:"user"`
	}
}

type updateMeInput struct {
	Body struct {
		DisplayName string `json:"displayName"`
	}
}
