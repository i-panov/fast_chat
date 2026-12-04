package model

import "time"

// Group call status values. A call is active until the reconcile job or a
// LiveKit webhook ends it; clients never end a call for everyone.
const (
	GroupCallStatusActive = "active"
	GroupCallStatusEnded  = "ended"
)

// GroupCall is one group call. Room is the LiveKit room name and is derived
// from the chat id, so every participant lands in the same room.
type GroupCall struct {
	ID               string     `gorm:"primaryKey"          json:"id"`
	ChatID           string     `gorm:"index;not null"      json:"chatId"`
	Room             string     `gorm:"not null"            json:"room"`
	StartedBy        string     `gorm:"not null"            json:"startedBy"`
	StartedAt        time.Time  `gorm:"not null"            json:"startedAt"`
	EndedAt          *time.Time `json:"endedAt,omitempty"`
	Status           string     `gorm:"not null;index"      json:"status"`
	PeakParticipants int        `gorm:"not null;default:0"  json:"peakParticipants"`
	EndReason        string     `gorm:"not null;default:''" json:"endReason,omitempty"`
	// OwnerServer is empty on the owner server and carries the owner domain
	// on a replica.
	OwnerServer string `gorm:"not null;default:''" json:"-"`
	// ParticipantIDs is the last SFU snapshot, persisted so catch-up and the
	// remote busy check do not need an SFU round trip.
	ParticipantIDs []string `gorm:"serializer:json" json:"-"`
}

// GroupCallKey is one version of the call's E2EE key wrapped for every
// participant device. The server stores the envelopes as opaque JSON and never
// sees the key itself.
type GroupCallKey struct {
	CallID    string    `gorm:"primaryKey" json:"callId"`
	Version   int       `gorm:"primaryKey" json:"version"`
	Envelopes string    `gorm:"not null"   json:"envelopes"`
	CreatedBy string    `gorm:"not null"   json:"createdBy"`
	CreatedAt time.Time `gorm:"not null"   json:"createdAt"`
}

// GroupCallView is the call state a client renders. ParticipantCount and
// RekeyBy come from the live SFU and are never persisted; the zero values mean
// "unknown" (an ended call or an unreachable SFU).
type GroupCallView struct {
	ID               string     `json:"id"`
	ChatID           string     `json:"chatId"`
	Room             string     `json:"room"`
	StartedBy        string     `json:"startedBy"`
	Status           string     `json:"status"`
	StartedAt        time.Time  `json:"startedAt"`
	EndedAt          *time.Time `json:"endedAt,omitempty"`
	EndReason        string     `json:"endReason,omitempty"`
	ParticipantCount int        `json:"participantCount"`
	PeakParticipants int        `json:"peakParticipants"`
	RekeyBy          string     `json:"rekeyBy,omitempty"`
	ParticipantIDs   []string   `json:"participantIds,omitempty"` //nolint:tagliatelle // the API uses lower-case Id
}
