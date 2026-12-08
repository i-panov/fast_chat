package filestage

import "testing"

// TestIsHexDigest pins the canonical hex-digest contract: lowercase hex
// only. Uppercase is rejected HERE — callers normalize with ToLower first
// (ParseFileHash, the file-exists check, StageAndHashFile), so the API
// still accepts uppercase client input; the helper itself stays strict so
// stored/computed digests (always lowercase from hex.EncodeToString) compare
// without case-folding surprises.
func TestIsHexDigest(t *testing.T) {
	cases := []struct {
		in   string
		want bool
	}{
		{"", false},
		{"0123456789abcdef", true},
		{"deadbeef", true},
		{"ABCDEF", false},
		{"DeadBeeF", false},
		{"zz", false},
		{"abcdefg", false},
		{"0x12", false},
		{"-1", false},
		{"ab cd", false},
	}

	for _, c := range cases {
		if got := IsHexDigest(c.in); got != c.want {
			t.Errorf("IsHexDigest(%q) = %v, want %v", c.in, got, c.want)
		}
	}
}
