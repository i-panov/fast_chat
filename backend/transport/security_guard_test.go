package transport

import (
	"strings"
	"testing"

	"github.com/danielgtaylor/huma/v2"
)

// TestOperationsDeclareSecurityOrAreIntentionallyPublic guards against a new
// operation silently becoming public: every OpenAPI operation must declare a
// security scheme unless it is one of the documented public/auth-in-handler
// routes.
func TestOperationsDeclareSecurityOrAreIntentionallyPublic(t *testing.T) {
	tr := newTransportTestServer(t)
	doc := tr.api.OpenAPI()

	publicPrefixes := []string{"/api/auth/", "/api/bot-api/", "/api/invites/"}
	publicExact := map[string]bool{
		"/api/config":                true,
		"/api/events":                true,
		"/api/push/vapid-public-key": true,
	}
	for path, item := range doc.Paths {
		ops := []struct {
			method string
			op     *huma.Operation
		}{
			{"GET", item.Get}, {"POST", item.Post}, {"PUT", item.Put},
			{"PATCH", item.Patch}, {"DELETE", item.Delete},
		}
		for _, entry := range ops {
			if entry.op == nil || len(entry.op.Security) > 0 || publicExact[path] {
				continue
			}
			allowed := false
			for _, prefix := range publicPrefixes {
				if strings.HasPrefix(path, prefix) {
					allowed = true
					break
				}
			}
			if !allowed {
				t.Errorf("%s %s has no Security scheme and is not in the public allowlist", entry.method, path)
			}
		}
	}
}
