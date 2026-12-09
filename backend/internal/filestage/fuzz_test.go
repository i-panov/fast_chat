package filestage

import (
	"path/filepath"
	"strings"
	"testing"
)

// FuzzIsInsideUploads pins the traversal guard on hostile input. The helper
// is the shared gate for the serve path (arbitrary file read) and the
// orphan-GC delete path (arbitrary file delete), so the contract is narrow:
//
//   - it never panics, whatever bytes a corrupted DB row contains;
//   - a `true` answer always means the stored path resolves inside uploads,
//     checked independently here via filepath.Rel instead of trusting the
//     implementation.
//
// The root is constant: the fuzzer varies the attacker-controlled relative
// path, not the server-owned uploads directory.
func FuzzIsInsideUploads(f *testing.F) {
	for _, seed := range []string{
		"../etc/passwd",
		"a/../b",
		"",
		"..",
		"/etc/passwd",
		"20260102/abcdef",
		"nested/../../escape",
		"unicode-файл/ä",
		".",
		"./file",
	} {
		f.Add(seed)
	}

	f.Fuzz(func(t *testing.T, relative string) {
		const root = "/srv/uploads"

		if !IsInsideUploads(root, relative) {
			return
		}

		cleanRoot := filepath.Clean(root)
		full := filepath.Join(cleanRoot, relative)

		escaped, err := filepath.Rel(cleanRoot, full)
		if err != nil {
			t.Fatalf("IsInsideUploads(%q) = true, but filepath.Rel failed: %v", relative, err)
		}

		if escaped == ".." || filepath.IsAbs(escaped) ||
			strings.HasPrefix(escaped, ".."+string(filepath.Separator)) {

			t.Fatalf("IsInsideUploads(%q) = true, but the path escapes uploads: %q", relative, escaped)
		}
	})
}

// FuzzIsHexDigest pins the digest contract: `true` means a non-empty lowercase
// hex string, so an uppercase or exotic digest must never pass — the value is
// compared byte-for-byte against the stored hash, and a lax check would let a
// client alias one file onto another.
func FuzzIsHexDigest(f *testing.F) {
	for _, seed := range []string{
		"0123456789abcdef",
		"deadbeef",
		"",
		"ABCDEF",
		"deadBEEF",
		"g",
		"abc def",
		"ä",
		"0123456789abcdeZ",
	} {
		f.Add(seed)
	}

	f.Fuzz(func(t *testing.T, digest string) {
		got := IsHexDigest(digest)

		if strings.ContainsAny(digest, "ABCDEF") && got {
			t.Fatalf("IsHexDigest(%q) = true, uppercase hex must be rejected", digest)
		}

		if !got {
			return
		}

		if digest == "" {
			t.Fatal("IsHexDigest(\"\") = true, an empty digest must be rejected")
		}

		for _, chr := range digest {
			if (chr < '0' || chr > '9') && (chr < 'a' || chr > 'f') {
				t.Fatalf("IsHexDigest(%q) = true, but %q is not a lowercase hex digit", digest, chr)
			}
		}
	})
}

// FuzzContentDisposition pins the header-injection guard: the filename comes
// from the uploader, the result goes into a response header verbatim, so CR/LF
// must never survive — neither in the quoted fallback nor in the RFC 5987
// filename* parameter.
func FuzzContentDisposition(f *testing.F) {
	for _, seed := range []string{
		"report.pdf",
		"file with spaces.txt",
		"photo.jpg\r\nX-Injected: 1",
		"отчёт.pdf",
		"quote\"; txt",
		"../../etc/passwd",
		"",
		".",
	} {
		f.Add(seed)
	}

	const disposition = "attachment"

	f.Fuzz(func(t *testing.T, filename string) {
		out := ContentDisposition(disposition, filename)

		if strings.ContainsAny(out, "\r\n") {
			t.Fatalf("ContentDisposition(%q) = %q, header separator leaked", filename, out)
		}

		prefix := disposition + `; filename="`
		if !strings.HasPrefix(out, prefix) {
			t.Fatalf("ContentDisposition(%q) = %q, want the quoted %s prefix", filename, out, prefix)
		}

		rest := strings.TrimPrefix(out, prefix)

		end := strings.Index(rest, `"`)
		if end < 0 {
			t.Fatalf("ContentDisposition(%q) = %q, unterminated quoted filename", filename, out)
		}

		fallback := rest[:end]
		if fallback == "" {
			t.Fatalf("ContentDisposition(%q) = %q, empty fallback filename", filename, out)
		}

		for idx := range len(fallback) {
			if fallback[idx] <= ' ' || fallback[idx] >= 0x7F {
				t.Fatalf("ContentDisposition(%q) = %q, fallback contains %q", filename, out, fallback[idx])
			}
		}

		tail := rest[end+1:]
		if tail == "" {
			return
		}

		const extended = `; filename*=UTF-8''`
		if !strings.HasPrefix(tail, extended) {
			t.Fatalf("ContentDisposition(%q) = %q, unexpected tail %q", filename, out, tail)
		}

		encoded := strings.TrimPrefix(tail, extended)
		if !isRFC5987Encoded(encoded) {
			t.Fatalf("ContentDisposition(%q) = %q, filename* is not RFC 5987 encoded", filename, out)
		}
	})
}

// isRFC5987Encoded reports whether value is a concatenation of RFC 5987
// attr-chars (unreserved) and uppercase percent-encoded bytes.
func isRFC5987Encoded(value string) bool {
	for idx := 0; idx < len(value); idx++ {
		chr := value[idx]
		if isRFC5987Unreserved(chr) {
			continue
		}

		if chr != '%' || idx+2 >= len(value) {
			return false
		}

		for _, digit := range []byte{value[idx+1], value[idx+2]} {
			if (digit < '0' || digit > '9') && (digit < 'A' || digit > 'F') {
				return false
			}
		}

		idx += 2
	}

	return true
}
