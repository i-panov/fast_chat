package ids

import "testing"

func TestValidOpaqueID(t *testing.T) {
	t.Parallel()

	maxLetters := string(bytesOf('a', MaxIDLen))
	overMax := string(bytesOf('a', MaxIDLen+1))
	onlyNulls := string(bytesOf(0, MaxIDLen))

	cases := []struct {
		name string
		id   string
		want bool
	}{
		{"server id", "0123456789abcdef0123456789abcdef", true},
		{"uuid", "3f2a9c1e-7b4d-4e8a-9c21-5d6f7a8b9c0d", true},
		{"letters digits dot underscore dash", "Msg_1.a-b", true},
		{"max length", maxLetters, true},
		{"over max length", overMax, false},
		{"empty", "", false},
		{"question mark", "V?x", false},
		{"slash", "a/b", false},
		{"traversal", "/../../groups/1", false},
		{"fragment", "V#w", false},
		{"percent", "a%b", false},
		{"space", "a b", false},
		{"colon", "a:b", false},
		{"control character", "a\x00b", false},
		{"non-ascii", "а", false},
		{"dot segment", ".", false},
		{"dot-dot segment", "..", false},
		{"only control characters", onlyNulls, false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()

			if got := ValidOpaqueID(tc.id); got != tc.want {
				t.Fatalf("ValidOpaqueID(%q) = %v, want %v", tc.id, got, tc.want)
			}
		})
	}
}

func TestValidUserID(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name string
		id   string
		want bool
	}{
		{"plain", "alice:example.com", true},
		{"port in domain", "bob:localhost:8080", true},
		{"bracketed ipv6", "carol:[::1]:8080", true},
		{"bot", "helper_bot:example.com", true},
		{"no domain", "alice", false},
		{"empty domain", "alice:", false},
		{"empty nick", ":example.com", false},
		{"path character in nick", "a/b:example.com", false},
		{"query character in nick", "a?b:example.com", false},
		{"space in nick", "a b:example.com", false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()

			if got := ValidUserID(tc.id); got != tc.want {
				t.Fatalf("ValidUserID(%q) = %v, want %v", tc.id, got, tc.want)
			}
		})
	}
}

// bytesOf returns n copies of c, for boundary-length identifiers.
func bytesOf(c byte, n int) []byte {
	out := make([]byte, n)
	for i := range out {
		out[i] = c
	}

	return out
}
