package model

import "time"

// ChannelHandleReservationTTL is how long a channel's old public handle stays
// reserved after a rename. It prevents another channel or user from taking the
// old @handle immediately and breaking links or mentions.
const ChannelHandleReservationTTL = 30 * 24 * time.Hour

// ChannelHandleReservation is one retired channel handle. ReservedAt is the
// instant the handle was released; after ChannelHandleReservationTTL it is
// free again.
type ChannelHandleReservation struct {
	Handle     string    `gorm:"primaryKey"     json:"handle"`
	ChatID     string    `gorm:"index;not null" json:"chatId"`
	ReservedAt time.Time `gorm:"not null"       json:"reservedAt"`
}
