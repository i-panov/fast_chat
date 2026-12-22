BACKEND_PORT ?= 8080
# SERVER_HOST — адрес бинда, а не публичный домен. PUBLIC_DOMAIN — необязательная
# идентичность для ников и федерации: если пусто, домен = SERVER_HOST:BACKEND_PORT.
SERVER_HOST ?= localhost
PUBLIC_DOMAIN ?=
FRONTEND_PORT ?= 5173
API_PROXY ?= http://localhost:$(BACKEND_PORT)

# Пути инстанса выводятся из его порта: второй локальный сервер не должен
# драться с первым за базу и за каталог загрузок.
ifeq ($(BACKEND_PORT),8080)
DB_PATH ?= /tmp/fastchat.db
UPLOADS_DIR ?= uploads
else
DB_PATH ?= /tmp/fastchat-$(BACKEND_PORT).db
UPLOADS_DIR ?= uploads-$(BACKEND_PORT)
endif

CORS_ORIGIN ?= http://localhost:$(FRONTEND_PORT)

# First run after clone: point git at the repo-managed hooks. The pre-commit
# hook runs the wiki gates and the backend/frontend VERSION auto-bump, so
# without it commits silently skip both. Re-run after moving the checkout;
# harmless to run twice.
setup:
	git config core.hooksPath .agents/wiki/bin/hooks

# golangci-lint собирается из исходников тем же тулчейном, что и бэкенд.
# Готовый бинарник, собранный более старым Go, не парсит stdlib новой версии
# и падает с "file requires newer Go version" — поэтому ставим через go install.
GOLANGCI_LINT_VERSION ?= v2.16.0
GOLANGCI_LINT := $(shell go env GOPATH)/bin/golangci-lint

# Architectural lint. It is a separate opt-in check because the binary is not
# part of the regular toolchain; install it with `make deslop:install`.
# The version is pinned so CI and a local run agree on what "clean" means.
DESLOP_VERSION ?= 0.2.0
DESLOP ?= deslop-please

# Конфигурация живёт в файле, а значения ниже перекрывают его через
# окружение: так второй инстанс запускается из того же файла.
backend\:run:
	cd backend && \
	FASTCHAT_HOST=$(SERVER_HOST) \
	FASTCHAT_PUBLIC_DOMAIN=$(PUBLIC_DOMAIN) \
	FASTCHAT_PORT=$(BACKEND_PORT) \
	FASTCHAT_DB_PATH=$(DB_PATH) \
	FASTCHAT_UPLOADS_DIR=$(UPLOADS_DIR) \
	FASTCHAT_CORS_ORIGIN=$(CORS_ORIGIN) \
	go run . --config=../config/dev.yaml

backend\:lint:
	@if [ ! -x "$(GOLANGCI_LINT)" ]; then \
		echo "golangci-lint not found at $(GOLANGCI_LINT)"; \
		echo "Install it with: make backend:lint:install"; \
		exit 1; \
	fi
	cd backend && $(GOLANGCI_LINT) run ./...

# SARIF-отчёт для GitHub code scanning (см. .github/workflows/ci.yml). Файл
# кладётся в корень репозитория, откуда его забирает upload-sarif, и не
# попадает в git (.gitignore). Тот же guard на бинарник, что у backend:lint:
# отчёт обязан строиться тем же линтером, что и обычная проверка.
backend\:lint\:sarif:
	@if [ ! -x "$(GOLANGCI_LINT)" ]; then \
		echo "golangci-lint not found at $(GOLANGCI_LINT)"; \
		echo "Install it with: make backend:lint:install"; \
		exit 1; \
	fi
	cd backend && $(GOLANGCI_LINT) run --output.sarif.path=$(CURDIR)/golangci.sarif ./...

# Обновление линтера: поднять GOLANGCI_LINT_VERSION и выполнить эту цель.
# Перепроверять после каждого обновления тулчейна Go.
backend\:lint\:install:
	go install github.com/golangci/golangci-lint/v2/cmd/golangci-lint@$(GOLANGCI_LINT_VERSION)

# Таймзона для тестов. Хранимые timestamps сравниваются как текст с курсором
# синка в UTC, поэтому дефект ловится только вне UTC: на TZ=UTC набор проходит
# тривиально. Имя TEST_TZ, а не TZ, потому что make импортирует переменные
# окружения как make-переменные — `TZ ?=` молча перекрылся бы экспортом TZ=UTC.
# Зона по умолчанию — западнее UTC. Переопределение: make backend:test TEST_TZ=Asia/Tokyo
TEST_TZ ?= America/New_York

backend\:test:
	cd backend && TZ=$(TEST_TZ) go test -race -count=1 ./...

# The Go standard library is part of the shipped binary, so a stdlib advisory
# matters as much as a module advisory. Pinned so a new tool release cannot
# silently change the result; update it together with the Go toolchain.
GOVULNCHECK_VERSION ?= v1.10.0

backend\:vuln:
	cd backend && go run golang.org/x/vuln/cmd/govulncheck@$(GOVULNCHECK_VERSION) ./...

frontend\:test:
	cd frontend && npx vitest run

# Проверяются только боевые зависимости: уязвимости сборки и тестов не
# попадают в артефакт, а их исправление часто требует мажорного обновления.
frontend\:audit:
	cd frontend && npm audit --omit=dev --audit-level=moderate

# Звонки проверяются двумя настоящими браузерами: Playwright сам поднимает
# бэкенд и dev-сервер на отдельных портах (см. frontend/playwright.config.ts).
frontend\:e2e:
	cd frontend && npx playwright test

# Федеративный стенд: Playwright поднимает два бэкенда и два dev-сервера
# на отдельных портах (см. frontend/playwright.fedstand.config.ts).
frontend\:e2e\:federated:
	cd frontend && npx playwright test -c playwright.fedstand.config.ts

# Maestro-смоки поверх того же UI (web-режим Maestro пока в бете). Смысл не в
# замене Playwright, а в том, что эти же YAML-флоу переезжают на Android/iOS,
# когда появится нативная оболочка: они ходят только по тексту и
# accessibility-лейблам. Скрипт сам поднимает одноразовые backend и dev-сервер.
e2e\:maestro:
	scripts/maestro-e2e.sh

# Local load-test harness preparation (backend/cmd/loadtest). These targets do
# not start the backend automatically: run `make backend:loadtest:server` in
# one terminal and seed/run in another. See docs/LOADTEST.md.
LOADTEST_PORT ?= 18080
LOADTEST_BASE_URL ?= http://127.0.0.1:$(LOADTEST_PORT)
LOADTEST_CONFIG ?= ../config/loadtest.yaml
LOADTEST_FIXTURES ?= ../.loadtest/fixtures.json
LOADTEST_SCENARIO ?= smoke
LOADTEST_VUS ?= 10
LOADTEST_DURATION ?= 30s
LOADTEST_SEED_USERS ?= 50
LOADTEST_SEED_CHATS ?= 8
LOADTEST_SEED_MESSAGES ?= 100

backend\:loadtest\:server:
	cd backend && mkdir -p bin && GOTOOLCHAIN=auto go build -o bin/fastchat . && exec ./bin/fastchat --config=$(LOADTEST_CONFIG)

backend\:loadtest\:seed:
	cd backend && GOTOOLCHAIN=auto go run ./cmd/loadtest seed \
		-base-url $(LOADTEST_BASE_URL) \
		-out $(LOADTEST_FIXTURES) \
		-users $(LOADTEST_SEED_USERS) \
		-chats $(LOADTEST_SEED_CHATS) \
		-messages-per-chat $(LOADTEST_SEED_MESSAGES)

backend\:loadtest\:run:
	cd backend && GOTOOLCHAIN=auto go run ./cmd/loadtest run \
		-fixtures $(LOADTEST_FIXTURES) \
		-base-url $(LOADTEST_BASE_URL) \
		-scenario $(LOADTEST_SCENARIO) \
		-vus $(LOADTEST_VUS) \
		-duration $(LOADTEST_DURATION) \
		-out ../.loadtest/last-report.json

backend\:loadtest\:reset:
	rm -rf config/data/loadtest.db config/data/loadtest.db-shm config/data/loadtest.db-wal \
		config/data/loadtest-federation config/data/loadtest-push config/data/loadtest-uploads \
		.loadtest

backend\:loadtest\:test:
	cd backend && GOTOOLCHAIN=auto go test -race ./cmd/loadtest

# Maestro smoke for the native Android dev build (emulator/device must be running).
e2e\:maestro\:android:
	scripts/maestro-android-e2e.sh

shared\:lint:
	cd packages/shared && npx biome check && npx eslint .

shared\:test:
	cd packages/shared && npx vitest run

shared\:typecheck:
	cd packages/shared && npx tsc --noEmit -p tsconfig.json && npx tsc --noEmit -p tsconfig.test.json

frontend\:run:
	cd frontend && VITE_API_PROXY=$(API_PROXY) npx vite --host --port $(FRONTEND_PORT)

mobile\:lint:
	cd mobile && npx biome check && npx eslint .

mobile\:typecheck:
	cd mobile && npx tsc --noEmit

mobile\:test:
	cd mobile && npx vitest run

frontend\:lint:
	cd frontend && npx biome check && npx eslint .

frontend\:lint\:fix:
	cd frontend && npx biome check --write && npx eslint . --fix

frontend\:lint\:deadcode:
	cd frontend && npx knip

frontend\:size:
	cd frontend && npx size-limit

frontend\:format:
	cd frontend && npx biome format --write src/

SEMGREP_RULES ?= $(HOME)/semgrep-rules
SEMGREP_FLAGS = --metrics=off --config .semgrep/rules
SEMGREP_SECRETS = --config $(SEMGREP_RULES)/generic/secrets

analyze: analyze\:backend analyze\:frontend

# Штатный анализ: курируемый набор (security + best-practice), почти без шума.
analyze\:backend:
	semgrep scan $(SEMGREP_FLAGS) $(SEMGREP_SECRETS) \
		--config $(SEMGREP_RULES)/go/lang/security \
		--config $(SEMGREP_RULES)/go/lang/best-practice \
		--config $(SEMGREP_RULES)/go/gorm \
		backend/

analyze\:frontend:
	semgrep scan $(SEMGREP_FLAGS) $(SEMGREP_SECRETS) \
		--config $(SEMGREP_RULES)/typescript/react/security \
		--config $(SEMGREP_RULES)/javascript/lang \
		--config $(SEMGREP_RULES)/javascript/browser \
		frontend/src/ packages/shared/src/

# Глубокий анализ: полные пакеты правил (шумнее, но покрывает всё).
analyze\:deep: analyze\:deep\:backend analyze\:deep\:frontend

analyze\:deep\:backend:
	semgrep scan $(SEMGREP_FLAGS) $(SEMGREP_SECRETS) \
		--config $(SEMGREP_RULES)/go \
		backend/

analyze\:deep\:frontend:
	semgrep scan $(SEMGREP_FLAGS) $(SEMGREP_SECRETS) \
		--exclude-rule home.ilya.semgrep-rules.typescript.react.portability.i18next.i18next-key-format \
		--config $(SEMGREP_RULES)/javascript \
		--config $(SEMGREP_RULES)/typescript \
		frontend/src/ packages/shared/src/

# Глубокий анализ CodeQL (periodic): создаёт базы в .codeql/, SARIF в .codeql/sarif/.
codeql: codeql\:backend codeql\:frontend codeql\:python

codeql\:backend:
	scripts/codeql-go.sh

codeql\:frontend:
	scripts/codeql-js.sh

codeql\:python:
	scripts/codeql-python.sh

lint:
	make backend:lint
	make shared:lint
	make shared:typecheck
	make frontend:lint
	make mobile:lint
	make mobile:typecheck
	make sdk:lint
	make python:lint
	make python:typecheck

deslop:
	cd backend && $(DESLOP) --lang go --allow ../.deslop-please.allow
	cd frontend && $(DESLOP) --lang typescript --allow ../.deslop-please.allow

# Обновление линтера: поднять DESLOP_VERSION и выполнить эту цель.
deslop\:install:
	cargo install deslop-please --version $(DESLOP_VERSION) --locked

dead-code:
	make frontend:lint:deadcode

test:
	make backend:test
	make shared:test
	make frontend:test
	make mobile:test
	make sdk:test
	make hermes:test

coverage: coverage\:backend coverage\:frontend

coverage\:backend:
	mkdir -p coverage
	cd backend && go test -coverpkg=./... -coverprofile=../coverage/backend.out ./...
	cd backend && go tool cover -func=../coverage/backend.out
	cd backend && go tool cover -html=../coverage/backend.out -o ../coverage/backend.html

coverage\:frontend:
	cd frontend && npx vitest run --coverage

build\:frontend:
	npm ci
	cd sdk/typescript && npm ci
	cd frontend && npm run build

VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
COMMIT  ?= $(shell git rev-parse --short HEAD 2>/dev/null || echo none)

build\:backend:
	cd backend && mkdir -p bin && CGO_ENABLED=0 go build \
		-trimpath \
		-ldflags="-s -w -X main.version=$(VERSION) -X main.commit=$(COMMIT)" \
		-o bin/fastchat .

build: build\:frontend build\:backend
	@echo ""
	@echo "Built: backend/bin/fastchat (single binary, no CGO)"
	@echo "Run: cd backend && ./bin/fastchat --config=../config/prod.yaml"

docker\:build:
	docker build -t fastchat:local .

docker\:up:
	docker compose up -d --build

docker\:pull:
	docker compose pull

docker\:down:
	docker compose down

docker\:logs:
	docker compose logs -f

docker\:coturn:
	cd deploy/coturn && mkdir -p certs && docker compose up -d --force-recreate

dev:
	@echo "Run in separate terminals:"
	@echo "  make backend:run"
	@echo "  make frontend:run"
	@echo ""
	@echo "Second instance (federation test):"
	@echo "  make backend:run BACKEND_PORT=8081 FRONTEND_PORT=5174"
	@echo "  make frontend:run FRONTEND_PORT=5174 API_PROXY=http://localhost:8081"

UV ?= $(shell command -v uv 2>/dev/null || echo /home/ilya/.local/bin/uv)
UVX ?= uvx

# Pinned analyzers. Bump with the tooling, not per run, so CI and a local
# `make lint` agree on what "clean" means.
RUFF_VERSION ?= 0.17.6
MYPY_VERSION ?= 1.18.2
PYTHON_DIRS ?= sdk/python integrations/hermes-fastchat .agents/wiki/bin

python\:lint:
	$(UVX) ruff@$(RUFF_VERSION) check $(PYTHON_DIRS)

# The Hermes plugin is excluded from mypy: it imports gateway.* / hermes_*
# modules that only exist inside a real Hermes install. Ruff still parses it.
python\:typecheck:
	$(UVX) mypy@$(MYPY_VERSION) --ignore-missing-imports --check-untyped-defs sdk/python/fastchat_bot

sdk\:lint:
	cd sdk/typescript && npm run lint

sdk\:test:
	cd sdk/typescript && npm_config_cache=/tmp/fastchat-npm-cache npm install && npm_config_cache=/tmp/fastchat-npm-cache npm test
	cd sdk/python && UV_CACHE_DIR=/tmp/fastchat-uv-cache $(UV) sync --frozen && UV_CACHE_DIR=/tmp/fastchat-uv-cache $(UV) run python -m unittest discover -s tests -v

# Adapter helpers are tested without a Hermes install: the test stubs the
# gateway modules and exercises key storage, encrypted dispatch and the tool.
hermes\:test:
	cd sdk/python && UV_CACHE_DIR=/tmp/fastchat-uv-cache $(UV) run python -m unittest discover -s ../../integrations/hermes-fastchat/tests -v

.PHONY: sdk\:test sdk\:lint python\:lint python\:typecheck hermes\:test
