package federation

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

func TestPath(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name     string
		segments []string
		want     string
	}{
		{"static words", []string{"chats", "1", "messages"}, "/api/federated/chats/1/messages"},
		{"empty", nil, "/api/federated"},
		{
			"question mark stays in the segment",
			[]string{"chats", "1", "messages", "V?x"},
			"/api/federated/chats/1/messages/V%3Fx",
		},
		{
			"slash stays in the segment",
			[]string{"chats", "1", "messages", "a/b"},
			"/api/federated/chats/1/messages/a%2Fb",
		},
		{
			"fragment stays in the segment",
			[]string{"groups", "1", "members", "a#b:example.com"},
			"/api/federated/groups/1/members/a%23b:example.com",
		},
		{
			"user id keeps its colon",
			[]string{"groups", "1", "members", "bob:localhost:8080"},
			"/api/federated/groups/1/members/bob:localhost:8080",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()

			if got := Path(tc.segments...); got != tc.want {
				t.Fatalf("Path(%q) = %q, want %q", tc.segments, got, tc.want)
			}
		})
	}
}

// TestPathSurvivesRouting pins the other half of the contract: chi hands the
// peer back exactly the segment that was escaped, so a relay of "V?x" reaches
// the message "V?x" and never the message "V".
func TestPathSurvivesRouting(t *testing.T) {
	t.Parallel()

	const route = "/api/federated/chats/{chatID}/messages/{messageID}"

	var got []string
	mux := chi.NewRouter()
	mux.Delete(route, func(_ http.ResponseWriter, r *http.Request) {
		got = append(got, chi.URLParam(r, "chatID"), chi.URLParam(r, "messageID"))
	})

	target := Path("chats", "room 1", "messages", "V?x#w")
	if strings.Count(target, "/") != strings.Count(route, "/") {
		t.Fatalf("target %q is not a single-segment path", target)
	}

	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequestWithContext(t.Context(), http.MethodDelete, target, http.NoBody))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	if len(got) != 2 || got[0] != "room 1" || got[1] != "V?x#w" {
		t.Fatalf("route params = %q, want the escaped segments decoded", got)
	}
}

// TestPathHelpers pins the two shapes the relay uses: a thread message lives
// under its thread, and a message operation ends with the message.
func TestPathHelpers(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name string
		got  string
		want string
	}{
		{"chat messages", ChatMessagesPath("c1", ""), "/api/federated/chats/c1/messages"},
		{"thread messages", ChatMessagesPath("c1", "t1"), "/api/federated/chats/c1/threads/t1/messages"},
		{"chat message", MessagePath("c1", "", "m1"), "/api/federated/chats/c1/messages/m1"},
		{"thread message", MessagePath("c1", "t1", "m1"), "/api/federated/chats/c1/threads/t1/messages/m1"},
		{"escaped chat and message", MessagePath("c?1", "", "V?x"), "/api/federated/chats/c%3F1/messages/V%3Fx"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()

			if tc.got != tc.want {
				t.Fatalf("path = %q, want %q", tc.got, tc.want)
			}
		})
	}
}

// TestNoHandBuiltPaths keeps every federation path on Path: the identifiers
// inside them are chosen by the sending side, and a "/api/federated/" literal
// concatenated by hand has skipped the escaping of its segments.
func TestNoHandBuiltPaths(t *testing.T) {
	t.Parallel()

	var offenders []string
	root := ".."
	err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, walkErr error) error {
		switch {
		case walkErr != nil:
			return walkErr
		case entry.IsDir():
			return nil
		case !strings.HasSuffix(path, ".go"), strings.HasSuffix(path, "_test.go"):
			return nil
		}

		offenders = append(offenders, handBuiltPaths(path)...)

		return nil
	})
	if err != nil {
		t.Fatalf("walk %s: %v", root, err)
	}
	if len(offenders) > 0 {
		t.Fatalf("federation paths must be built with Path:\n%s", strings.Join(offenders, "\n"))
	}
}

// handBuiltPaths lists the lines where the file concatenates a federation
// path literal.
func handBuiltPaths(filename string) []string {
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, filename, nil, parser.SkipObjectResolution)
	if err != nil {
		return []string{fmt.Sprintf("%s: %v", filename, err)}
	}

	var found []string
	ast.Inspect(file, func(node ast.Node) bool {
		expr, ok := node.(*ast.BinaryExpr)
		if !ok || expr.Op != token.ADD {
			return true
		}

		for _, operand := range []ast.Expr{expr.X, expr.Y} {
			lit, isLiteral := operand.(*ast.BasicLit)
			if isLiteral && lit.Kind == token.STRING && strings.Contains(lit.Value, "/api/federated/") {
				found = append(found, fmt.Sprintf("%s:%d", filename, fset.Position(lit.Pos()).Line))
			}
		}

		return true
	})

	return found
}
