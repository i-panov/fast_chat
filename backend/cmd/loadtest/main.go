package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"strings"
)

var (
	errUsage           = errors.New("usage error")
	errInvalidOptions  = errors.New("invalid options")
	errInvalidFixtures = errors.New("invalid fixtures")
	errSeedOptions     = errors.New("invalid seed options")
	errInvalidScenario = errors.New("invalid scenario")
	errLimitProbe      = errors.New("rate limit probe failed")
)

func main() {
	if err := runCLI(context.Background(), os.Args[1:]); err != nil {
		printErrf("loadtest: %v\n", err)
		os.Exit(1)
	}
}

func runCLI(ctx context.Context, args []string) error {
	if len(args) == 0 {
		printUsage()
		return fmt.Errorf("%w: subcommand is required", errUsage)
	}
	switch args[0] {
	case "seed":
		return runSeedCLI(ctx, args[1:])
	case "run":
		return runLoadCLI(ctx, args[1:])
	case "help", "-h", "--help":
		printUsage()
		return nil
	default:
		printUsage()
		return fmt.Errorf("%w: unknown subcommand", errUsage)
	}
}

func printUsage() {
	printOutf(`Usage:
  loadtest seed [flags]   Create fixture users, chats and messages.
  loadtest run  [flags]   Run a load scenario against an existing fixture.

Run "loadtest seed -h" or "loadtest run -h" for flags.
`)
}

func parseFlags(flags *flag.FlagSet, args []string) error {
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return fmt.Errorf("%w: %w", errUsage, err)
	}
	if flags.NArg() > 0 {
		return fmt.Errorf("%w: unexpected arguments: %s", errUsage, strings.Join(flags.Args(), " "))
	}
	return nil
}

func runSeedCLI(ctx context.Context, args []string) error {
	flags := flag.NewFlagSet("seed", flag.ContinueOnError)
	baseURL := flags.String("base-url", "http://127.0.0.1:18080", "backend base URL")
	prefix := flags.String("prefix", "lt", "fixture email/username prefix")
	outPath := flags.String("out", ".loadtest/fixtures.json", "fixtures output path")
	users := flags.Int("users", defaultSeedUsers, "number of fixture users")
	chats := flags.Int("chats", defaultSeedChats, "number of group chats")
	messages := flags.Int("messages-per-chat", defaultSeedMessages, "seed messages per chat")
	messageBytes := flags.Int("message-bytes", defaultMessageBytes, "approximate message payload bytes")
	concurrency := flags.Int("concurrency", defaultSeedWorkers, "parallel seed workers")
	if err := parseFlags(flags, args); err != nil {
		return err
	}
	opts := seedOptions{
		BaseURL:         *baseURL,
		Prefix:          *prefix,
		OutPath:         *outPath,
		Users:           *users,
		Chats:           *chats,
		MessagesPerChat: *messages,
		MessageBytes:    *messageBytes,
		Concurrency:     *concurrency,
	}
	fixtures, err := runSeed(ctx, &opts)
	if err != nil {
		return err
	}
	printSeedSummary(fixtures, opts.OutPath)
	return nil
}

func runLoadCLI(ctx context.Context, args []string) error {
	flags := flag.NewFlagSet("run", flag.ContinueOnError)
	fixturesPath := flags.String("fixtures", ".loadtest/fixtures.json", "fixtures path")
	baseURL := flags.String("base-url", "", "override backend base URL from fixtures")
	scenario := flags.String("scenario", "smoke", "scenario: smoke, read, write, mixed, sse, files, limits")
	vus := flags.Int("vus", 10, "number of virtual users/subscribers")
	duration := flags.Duration("duration", defaultDuration, "scenario duration")
	ramp := flags.Duration("ramp", 0, "linear worker ramp-up inside duration")
	think := flags.Duration("think", defaultThink, "delay between iterations per worker")
	senders := flags.Int("senders", 1, "senders for the sse scenario")
	fileSize := flags.Int("file-size", defaultFileSize, "upload size in bytes for the files scenario")
	messageBytes := flags.Int("message-bytes", defaultMessageBytes, "approximate message payload bytes")
	spoofIP := flags.Bool("spoof-ip", true, "send a unique X-Forwarded-For per worker (requires trusted_proxies)")
	targetPID := flags.Int("target-pid", 0, "optional backend PID for CPU/RSS sampling")
	dbPath := flags.String("db-path", "", "optional SQLite path for DB/WAL size sampling")
	outPath := flags.String("out", "", "optional JSON report output path")
	timeout := flags.Duration("timeout", defaultTimeout, "per-request HTTP timeout")
	if err := parseFlags(flags, args); err != nil {
		return err
	}
	fixtures, err := loadFixtures(*fixturesPath)
	if err != nil {
		return err
	}
	opts := runOptions{
		BaseURL:      *baseURL,
		FixturesPath: *fixturesPath,
		Scenario:     *scenario,
		VUs:          *vus,
		Duration:     *duration,
		Ramp:         *ramp,
		Think:        *think,
		Senders:      *senders,
		FileSize:     *fileSize,
		MessageBytes: *messageBytes,
		SpoofIP:      *spoofIP,
		TargetPID:    *targetPID,
		DBPath:       *dbPath,
		OutPath:      *outPath,
		Timeout:      *timeout,
	}
	report, runErr := runScenario(ctx, &opts, fixtures)
	if report != nil {
		printReport(report, opts.OutPath)
		if writeErr := writeReport(opts.OutPath, report); writeErr != nil {
			return errors.Join(runErr, writeErr)
		}
	}
	return runErr
}
