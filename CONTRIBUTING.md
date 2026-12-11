# Contributing to Fast Chat

Thanks for taking the time to contribute. This document covers the local setup, the checks a pull request must pass, and the conventions used in the repository.

## Requirements

- **Go 1.26+**
- **Node.js 24+**
- A C toolchain is not required: the backend builds with `CGO_ENABLED=0`.

## Local setup

```bash
git clone https://github.com/i-panov/fast_chat.git
cd fast_chat
make setup   # enable the repo-managed git hooks (wiki gates, version auto-bump)

# Terminal 1 — Go backend on :8080
make backend:run

# Terminal 2 — Vite dev server on :5173
make frontend:run
```

Open <http://localhost:5173> and sign in with any email. In the development configuration email debugging is enabled, so the verification code is printed in the UI instead of being sent.

## Checks

Run the checks for the area you changed; before opening a pull request, ideally run all of them:

```bash
make lint                   # Go, frontend, TypeScript SDK, ruff + mypy (Python)
make test                   # Go + Vitest + both SDKs
make backend:vuln           # govulncheck: Go modules and standard library
make frontend:e2e           # Playwright: calls in two real browsers
make frontend:e2e:federated # Playwright: two servers and the federated stand
```

The backend suite is time-zone sensitive by design. `make backend:test TEST_TZ=Asia/Tokyo` runs it in another zone.

The TypeScript and Python SDKs have their own test commands; `make sdk:test`
runs both, and `make sdk:lint` plus `make python:lint` cover their static checks.
See `sdk/typescript` and `sdk/python`.

## Code style

- **Go:** `gofmt`, `go vet`, `golangci-lint`. Keep the `transport → service → store` layering: HTTP concerns do not leak into business logic.
- **TypeScript/React:** biome for formatting and imports, eslint for correctness. Prefer the existing hooks and stores over new state containers.
- **Commits:** conventional prefixes, e.g. `feat:`, `fix:`, `docs:`, `test:`, `chore:`.
- **Tests:** a bug fix should come with a regression test; a feature with tests for its main path and its failure modes.
- **User-visible features:** update [`docs/COMPARISON.md`](docs/COMPARISON.md) and [`docs/COMPARISON.ru.md`](docs/COMPARISON.ru.md), and bump their "Last checked" date. The table is a positioning aid, not a marketing claim.

## Pull requests

1. Fork the repository and create a branch from `master`.
2. Keep the change focused. Refactors and behaviour changes belong in separate pull requests.
3. Run the checks above and describe what you ran in the pull request.
4. For UI changes, include a screenshot or a short recording.
5. Link the issue the change addresses, if there is one.

For larger changes, open an issue first so the design can be discussed before writing code.

### Project wiki

The repository keeps an internal knowledge base under `.agents/wiki/`. It is written for agents and maintainers, not for end users. If a change affects architecture or a documented flow, update the relevant wiki pages as described in `AGENTS.md`.

## Security

Do not open a public issue for a security vulnerability. Follow [SECURITY.md](SECURITY.md) instead.

## License

By contributing, you agree that your contribution is licensed under the MIT license (see [LICENSE](LICENSE)).
