package store

import (
	"context"
	"errors"
	"testing"
)

// TestErrorAwareGettersDistinguishNotFoundFromFailure pins the error-aware
// getter contract: a missing row is not an error (or ErrThreadNotFound for
// threads), while a closed database must surface a real error instead of
// looking like a 404/403.
//
//nolint:gocognit,gocyclo,maintidx // exhaustive table of error-aware getters in one contract test
func TestErrorAwareGettersDistinguishNotFoundFromFailure(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	if user, err := s.GetUserByIDE(ctx, "missing"); err != nil || user != nil {
		t.Fatalf("missing user = %+v, %v", user, err)
	}
	if user, err := s.GetUserByUsernameE(ctx, "missing"); err != nil || user != nil {
		t.Fatalf("missing username = %+v, %v", user, err)
	}
	if chat, err := s.GetChatE(ctx, "missing"); err != nil || chat != nil {
		t.Fatalf("missing chat = %+v, %v", chat, err)
	}
	if bot, err := s.GetBotE(ctx, "missing"); err != nil || bot != nil {
		t.Fatalf("missing bot = %+v, %v", bot, err)
	}
	if bot, err := s.GetBotByTokenHashE(ctx, "missing"); err != nil || bot != nil {
		t.Fatalf("missing bot token = %+v, %v", bot, err)
	}
	if bc, err := s.GetBotChatE(ctx, "b", "u"); err != nil || bc != nil {
		t.Fatalf("missing bot chat = %+v, %v", bc, err)
	}
	if bc, err := s.GetBotChatByChatIDE(ctx, "c"); err != nil || bc != nil {
		t.Fatalf("missing bot chat by chat = %+v, %v", bc, err)
	}
	if q, err := s.GetBotCallbackQueryE(ctx, "q", "b"); err != nil || q != nil {
		t.Fatalf("missing callback query = %+v, %v", q, err)
	}
	if state, err := s.GetBotFatherStateE(ctx, "u"); err != nil || state != nil {
		t.Fatalf("missing bot father state = %+v, %v", state, err)
	}
	if invite, err := s.GetInviteE(ctx, "missing"); err != nil || invite != nil {
		t.Fatalf("missing invite = %+v, %v", invite, err)
	}
	if key, err := s.LatestChannelKeyE(ctx, "missing"); err != nil || key != nil {
		t.Fatalf("missing channel key = %+v, %v", key, err)
	}
	if key, err := s.LatestGroupCallKeyE(ctx, "missing"); err != nil || key != nil {
		t.Fatalf("missing group call key = %+v, %v", key, err)
	}
	if blob, err := s.GetKeyBackupE(ctx, "missing"); err != nil || blob != "" {
		t.Fatalf("missing key backup = %q, %v", blob, err)
	}
	if file, err := s.FindFileByHashE(ctx, "missing"); err != nil || file != nil {
		t.Fatalf("missing file = %+v, %v", file, err)
	}
	if file, err := s.FindFileByHashForUploaderE(ctx, "missing", "u"); err != nil || file != nil {
		t.Fatalf("missing uploader file = %+v, %v", file, err)
	}
	if file, err := s.FindLegacyFileByHashE(ctx, "missing"); err != nil || file != nil {
		t.Fatalf("missing legacy file = %+v, %v", file, err)
	}
	if file, err := s.FindFileByHashAndNameE(ctx, "missing", "n", "u"); err != nil || file != nil {
		t.Fatalf("missing named file = %+v, %v", file, err)
	}
	if exists, err := s.FileExistsByHashE(ctx, "missing", "u"); err != nil || exists {
		t.Fatalf("missing file exists = %v, %v", exists, err)
	}
	if _, err := s.GetThreadByParentMessageE(ctx, "c", "m"); !errors.Is(err, ErrThreadNotFound) {
		t.Fatalf("missing thread err = %v, want ErrThreadNotFound", err)
	}
	if id, err := s.GetChatBotIDE(ctx, "missing"); err != nil || id != "" {
		t.Fatalf("missing chat bot id = %q, %v", id, err)
	}

	s.Close()

	if _, err := s.GetUserByIDE(ctx, "u"); err == nil {
		t.Fatal("GetUserByIDE masked a closed database as not found")
	}
	if _, err := s.GetUserByUsernameE(ctx, "u"); err == nil {
		t.Fatal("GetUserByUsernameE masked a closed database as not found")
	}
	if _, err := s.GetChatE(ctx, "c"); err == nil {
		t.Fatal("GetChatE masked a closed database as not found")
	}
	if _, err := s.GetBotE(ctx, "b"); err == nil {
		t.Fatal("GetBotE masked a closed database as not found")
	}
	if _, err := s.GetBotByTokenHashE(ctx, "h"); err == nil {
		t.Fatal("GetBotByTokenHashE masked a closed database as not found")
	}
	if _, err := s.GetBotChatE(ctx, "b", "u"); err == nil {
		t.Fatal("GetBotChatE masked a closed database as not found")
	}
	if _, err := s.GetBotChatByChatIDE(ctx, "c"); err == nil {
		t.Fatal("GetBotChatByChatIDE masked a closed database as not found")
	}
	if _, err := s.GetBotCallbackQueryE(ctx, "q", "b"); err == nil {
		t.Fatal("GetBotCallbackQueryE masked a closed database as not found")
	}
	if _, err := s.GetBotFatherStateE(ctx, "u"); err == nil {
		t.Fatal("GetBotFatherStateE masked a closed database as not found")
	}
	if _, err := s.GetInviteE(ctx, "t"); err == nil {
		t.Fatal("GetInviteE masked a closed database as not found")
	}
	if _, err := s.LatestChannelKeyE(ctx, "c"); err == nil {
		t.Fatal("LatestChannelKeyE masked a closed database as not found")
	}
	if _, err := s.LatestGroupCallKeyE(ctx, "c"); err == nil {
		t.Fatal("LatestGroupCallKeyE masked a closed database as not found")
	}
	if _, err := s.GetKeyBackupE(ctx, "u"); err == nil {
		t.Fatal("GetKeyBackupE masked a closed database as not found")
	}
	if _, err := s.FindFileByHashE(ctx, "h"); err == nil {
		t.Fatal("FindFileByHashE masked a closed database as not found")
	}
	if _, err := s.FindFileByHashForUploaderE(ctx, "h", "u"); err == nil {
		t.Fatal("FindFileByHashForUploaderE masked a closed database as not found")
	}
	if _, err := s.FindLegacyFileByHashE(ctx, "h"); err == nil {
		t.Fatal("FindLegacyFileByHashE masked a closed database as not found")
	}
	if _, err := s.FindFileByHashAndNameE(ctx, "h", "n", "u"); err == nil {
		t.Fatal("FindFileByHashAndNameE masked a closed database as not found")
	}
	if _, err := s.FileExistsByHashE(ctx, "h", "u"); err == nil {
		t.Fatal("FileExistsByHashE masked a closed database as not found")
	}
	if _, err := s.GetThreadByParentMessageE(ctx, "c", "m"); err == nil || errors.Is(err, ErrThreadNotFound) {
		t.Fatalf("GetThreadByParentMessageE outage err = %v, want storage error", err)
	}
	if _, err := s.GetChatBotIDE(ctx, "c"); err == nil {
		t.Fatal("GetChatBotIDE masked a closed database as not found")
	}
}
