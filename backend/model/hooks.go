package model

import "gorm.io/gorm"

// BeforeCreate keeps a message without mentions from inserting SQL NULL into
// the NOT NULL mentions column. GORM's JSON serializer maps a nil slice to
// NULL, while an empty non-nil slice is stored as "[]" (the column default).
func (m *Message) BeforeCreate(_ *gorm.DB) error {
	if m.Mentions == nil {
		m.Mentions = []string{}
	}
	return nil
}
