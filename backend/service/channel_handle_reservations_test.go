package service

import (
	"context"
	"errors"
	"testing"
	"time"

	"fast_chat/model"
	"fast_chat/store"
)

func TestRenameReservesOldChannelHandle(t *testing.T) {
	svc := newTestService(t)
	ctx := context.Background()
	owner, err := svc.repos.Users.CreateUser(ctx, "owner@example.com", "owner", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := svc.CreateChannel(ctx, owner.ID, "News", "", ChannelModeServer, "handleone")
	if err != nil {
		t.Fatal(err)
	}
	oldHandle := "handleone"
	newHandle := "handletwo"
	if _, err := svc.UpdateChannelProfile(ctx, owner.ID, chat.ID, nil, &newHandle); err != nil {
		t.Fatalf("rename: %v", err)
	}
	reservation, ok := svc.repos.Invites.GetChannelHandleReservation(ctx, oldHandle)
	if !ok || reservation.ChatID != chat.ID || time.Since(reservation.ReservedAt) > time.Minute {
		t.Fatalf("reservation = %+v ok=%v", reservation, ok)
	}
	if _, _, _, err := svc.repos.Users.CreateUserWithSession(
		ctx, "new@example.com", oldHandle, "New", "localhost:8080", "dev", "dev", "", time.Hour,
	); !errors.Is(err, store.ErrNicknameTaken) {
		t.Fatalf("user with reserved handle error = %v, want ErrNicknameTaken", err)
	}
	if _, err := svc.CreateChannel(ctx, owner.ID, "Other", "", ChannelModeServer, oldHandle); !errors.Is(err, ErrHandleTaken) {
		t.Fatalf("channel with reserved handle error = %v, want ErrHandleTaken", err)
	}

	// The same channel may reclaim its own retired handle; the reservation is
	// consumed then.
	if _, err := svc.UpdateChannelProfile(ctx, owner.ID, chat.ID, nil, &oldHandle); err != nil {
		t.Fatalf("reclaim own handle: %v", err)
	}
	if _, ok := svc.repos.Invites.GetChannelHandleReservation(ctx, oldHandle); ok {
		t.Fatal("reclaimed handle left a reservation behind")
	}
}

func TestExpiredChannelHandleReservationReleasesHandle(t *testing.T) {
	svc := newTestService(t)
	ctx := context.Background()
	owner, err := svc.repos.Users.CreateUser(ctx, "owner@example.com", "owner", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := svc.CreateChannel(ctx, owner.ID, "News", "", ChannelModeServer, "oldhandle")
	if err != nil {
		t.Fatal(err)
	}
	newHandle := "newhandle"
	if _, err := svc.UpdateChannelProfile(ctx, owner.ID, chat.ID, nil, &newHandle); err != nil {
		t.Fatalf("rename: %v", err)
	}
	expired := time.Now().UTC().Add(-ChannelHandleReservationTTL - time.Hour)
	if err := svc.testDB().Model(&model.ChannelHandleReservation{}).
		Where("handle = ?", "oldhandle").Update("reserved_at", expired).Error; err != nil {
		t.Fatal(err)
	}

	if _, err := svc.CreateChannel(ctx, owner.ID, "Other", "", ChannelModeServer, "oldhandle"); err != nil {
		t.Fatalf("expired handle must be reusable: %v", err)
	}
	if _, ok := svc.repos.Invites.GetChannelHandleReservation(ctx, "oldhandle"); ok {
		t.Fatal("expired reservation was not cleaned up")
	}
}
