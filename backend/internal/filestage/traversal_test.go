package filestage

import (
	"path/filepath"
	"testing"
)

// TestIsInsideUploads pins the traversal-guard semantics shared by the file
// serve path and the orphan-GC delete path: a stored relative path must
// resolve inside the uploads root, otherwise it is refused.
func TestIsInsideUploads(t *testing.T) {
	root := filepath.Join(t.TempDir(), "uploads")

	cases := []struct {
		name     string
		relative string
		want     bool
	}{
		{"valid nested path passes", filepath.Join("20060102", "abcdef"), true},
		{"single segment passes", "blob", true},
		{"inner dot-dot that stays inside passes", filepath.Join("a", "..", "b"), true},
		{"empty is refused", "", false},
		{"bare dot-dot is refused", "..", false},
		{"parent escape is refused", filepath.Join("..", "outside.txt"), false},
		{"deep escape is refused", filepath.Join("..", "..", "x"), false},
		{"nested escape is refused", filepath.Join("a", "..", "..", "x"), false},
		// An absolute-looking StoragePath is contained, not refused:
		// filepath.Join treats it as relative, so it resolves under the
		// root (same as both predecessor guards). Only ".." escapes.
		{"absolute path is contained via Join", filepath.Join(string(filepath.Separator), "etc", "passwd"), true},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := IsInsideUploads(root, c.relative); got != c.want {
				t.Errorf("IsInsideUploads(%q, %q) = %v, want %v", root, c.relative, got, c.want)
			}
		})
	}
}
