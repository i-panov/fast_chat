package main

import (
	"flag"
	"fmt"
	"log/slog"
	"os"

	"fast_chat/config"
	"fast_chat/server"
)

var (
	version = "dev"
	commit  = "none"
	// buildNumber is the monotonic backend build counter (backend/VERSION,
	// bumped by the pre-commit hook). webClientVersion is the frontend
	// counter baked into the image at build time (frontend/VERSION):
	// the client compares it against its own baked version to notice a
	// newer deployment without guessing from the ref name.
	buildNumber      = "dev"
	webClientVersion = "dev"
)

func main() {
	configPath := flag.String("config", "", "path to config file (required)")
	showVersion := flag.Bool("version", false, "print version and exit")

	flag.Parse()

	if *showVersion {
		fmt.Fprintf(os.Stdout, //nolint:errcheck // best-effort: failure is not actionable
			"fastchat %s (commit %s, build %s, web %s)\n",
			version, commit, buildNumber, webClientVersion,
		)
		os.Exit(0)
	}

	if *configPath == "" {
		fmt.Fprintln(os.Stderr, "FATAL: --config flag is required")
		os.Exit(1)
	}

	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{
		Level: slog.LevelInfo,
	})))

	cfg, err := config.Load(*configPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "FATAL: Failed to load config: %v\n", err)
		os.Exit(1)
	}

	if err := server.Run(cfg, version, commit, buildNumber, webClientVersion); err != nil {
		fmt.Fprintf(os.Stderr, "FATAL: %v\n", err)
		os.Exit(1)
	}
}
