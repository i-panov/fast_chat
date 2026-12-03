package calls

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/livekit/protocol/livekit"
	lksdk "github.com/livekit/server-sdk-go/v2"
)

// ErrInvalidLiveKitAdminURL marks a public URL that cannot be mapped to the
// SFU's HTTP admin endpoint.
var ErrInvalidLiveKitAdminURL = errors.New("invalid livekit admin url")

// LiveKitParticipant is one connected participant. JoinedAt is needed to pick
// the earliest device as the E2EE rekey owner.
type LiveKitParticipant struct {
	Identity string
	JoinedAt time.Time
}

// LiveKitAdmin is the server-side room control the group-call flow needs.
// Media itself never passes through the backend: the SFU hands out tracks
// directly, and this interface only answers "who is in the room" and removes
// participants who lost access.
type LiveKitAdmin interface {
	// Participants returns the devices currently connected to the room.
	// An unknown room is empty, not an error: the first join creates it.
	Participants(ctx context.Context, room string) ([]LiveKitParticipant, error)
	RemoveParticipant(ctx context.Context, room, identity string) error
	RoomExists(ctx context.Context, room string) (bool, error)
	CloseRoom(ctx context.Context, room string) error
}

// LiveKitSDK implements LiveKitAdmin with the official server SDK.
type LiveKitSDK struct {
	rooms *lksdk.RoomServiceClient
}

// NewLiveKitSDK builds the admin client from the same public URL the browser
// uses. The REST API speaks HTTP, so ws:// and wss:// are mapped to http:// and
// https:// respectively; the SFU serves both on the same host.
func NewLiveKitSDK(publicURL, apiKey, apiSecret string) (*LiveKitSDK, error) {
	apiURL, err := liveKitAPIURL(publicURL)
	if err != nil {
		return nil, err
	}

	return &LiveKitSDK{rooms: lksdk.NewRoomServiceClient(apiURL, apiKey, apiSecret)}, nil
}

func liveKitAPIURL(publicURL string) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(publicURL))
	if err != nil {
		return "", fmt.Errorf("parse livekit url: %w", err)
	}

	switch parsed.Scheme {
	case "ws":
		parsed.Scheme = "http"
	case "wss":
		parsed.Scheme = "https"
	default:
		return "", fmt.Errorf("%w: must use ws:// or wss://, got %q", ErrInvalidLiveKitAdminURL, publicURL)
	}

	if parsed.Host == "" {
		return "", fmt.Errorf("%w: no host in %q", ErrInvalidLiveKitAdminURL, publicURL)
	}

	parsed.Path = ""
	parsed.RawQuery = ""
	parsed.Fragment = ""

	return parsed.String(), nil
}

func (l *LiveKitSDK) Participants(ctx context.Context, room string) ([]LiveKitParticipant, error) {
	response, err := l.rooms.ListParticipants(ctx, &livekit.ListParticipantsRequest{Room: room})
	if err != nil {
		return nil, err
	}

	participants := make([]LiveKitParticipant, 0, len(response.Participants))
	for _, participant := range response.Participants {
		participants = append(participants, LiveKitParticipant{
			Identity: participant.Identity,
			JoinedAt: time.Unix(participant.JoinedAt, 0).UTC(),
		})
	}

	return participants, nil
}

func (l *LiveKitSDK) RemoveParticipant(ctx context.Context, room, identity string) error {
	_, err := l.rooms.RemoveParticipant(ctx, &livekit.RoomParticipantIdentity{
		Room:     room,
		Identity: identity,
	})

	return err
}

func (l *LiveKitSDK) RoomExists(ctx context.Context, room string) (bool, error) {
	response, err := l.rooms.ListRooms(ctx, &livekit.ListRoomsRequest{Names: []string{room}})
	if err != nil {
		return false, err
	}

	return len(response.Rooms) > 0, nil
}

func (l *LiveKitSDK) CloseRoom(ctx context.Context, room string) error {
	_, err := l.rooms.DeleteRoom(ctx, &livekit.DeleteRoomRequest{Room: room})

	return err
}
