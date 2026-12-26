package model

import "time"

// ContactAlias is a private per-owner display name for another account. The
// server stores only the client-sealed ciphertext; it cannot read the alias.
type ContactAlias struct {
	OwnerID    string    `gorm:"primaryKey;column:owner_id"   json:"ownerId"`
	ContactID  string    `gorm:"primaryKey;column:contact_id" json:"contactId"`
	Ciphertext string    `gorm:"type:text;not null"           json:"ciphertext"`
	UpdatedAt  time.Time `gorm:"not null"                     json:"updatedAt"`
}
