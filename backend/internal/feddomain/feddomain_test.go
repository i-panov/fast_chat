package feddomain

import "testing"

func TestNormalize(t *testing.T) {
	cases := map[string]string{
		"Example.COM":       "example.com",
		"example.com.":      "example.com",
		"EXAMPLE.com:443":   "example.com",
		"example.com:8443":  "example.com:8443",
		"localhost:8080":    "localhost:8080",
		"[::1]:8080":        "[::1]:8080",
		"[2001:DB8::1]:443": "2001:db8::1",
		"  EVIL.TEST  ":     "evil.test",
		"":                  "",
	}
	for input, want := range cases {
		if got := Normalize(input); got != want {
			t.Errorf("Normalize(%q) = %q, want %q", input, got, want)
		}
	}
}
