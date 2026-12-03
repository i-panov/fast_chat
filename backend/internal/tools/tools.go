//go:build tools

// Package tools pins dependencies that the group-calls implementation uses
// but no production file imports yet. The LiveKit admin adapter lands later in
// the plan; until then the blank imports keep go mod tidy from dropping the
// pinned modules and their go.sum entries.
package tools

import (
	_ "github.com/livekit/protocol/auth"
	_ "github.com/livekit/server-sdk-go/v2"
)
