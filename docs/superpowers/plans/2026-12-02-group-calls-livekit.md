# Групповые звонки на LiveKit — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Добавить E2EE-групповые аудио/видеозвонки до 16 участников в полностью локальных группах, с карточкой в истории, полноэкранным UI и push-уведомлением без рингтона.

**Architecture:** LiveKit single-node SFU раздаёт медиа; Fast Chat проверяет членство, локальность группы и лимит, хранит запись звонка и карточку, выдаёт короткоживущий JWT. Ключ E2EE случайный на звонок, распространяется opaque-конвертами на устройства; сервер и SFU ключ не видят. Федеративные группы в v1 отключены.

**Tech Stack:** Go 1.26, Huma v2, GORM + SQLite, SSE, Web Push, LiveKit Server, `livekit-client`, React/Mantine, Vitest, Playwright.

**Scope:** только v1 из `docs/superpowers/specs/2026-12-02-group-calls-design.md`. Screen share, запись, федеративные групповые звонки и мультидевайс в одном звонке — вне scope.

**Commits:** по `AGENTS.md` коммиты запрещены без явного разрешения пользователя. Шаги «Commit checkpoint» выполнять только после отдельной команды.

**Порядок:** Gate 0 (spike) → 1–7 backend → 8–12 frontend → 13–14 проверки и деплой. Задачи 4–7 можно вести параллельно только после 2–3; порядок в документе — рекомендуемый.

---

## File map

Создаются:

- `deploy/livekit/config.yaml`, `deploy/livekit/README.md`, `deploy/livekit/docker-compose.dev.yml`.
- `backend/model/group_calls.go` — `GroupCall`, `GroupCallKey`.
- `backend/store/group_calls.go` — CRUD звонков, карточек и ключей.
- `backend/store/group_calls_test.go`.
- `backend/service/group_calls.go` — join/token/keys/local-only guard.
- `backend/service/group_calls_test.go`.
- `backend/service/group_calls_webhook.go` — webhooks, reconcile, push.
- `backend/service/group_calls_webhook_test.go`.
- `backend/transport/group_calls.go` — HTTP API и webhook route.
- `backend/transport/group_calls_test.go`.
- `backend/calls/livekit_admin.go` — интерфейс и SDK-адаптер.
- `frontend/src/components/chat/GroupCallCard.tsx` — карточка в таймлайне.
- `frontend/src/components/chat/GroupCallCard.test.tsx`.
- `frontend/src/components/chat/GroupCallOverlay.tsx` — полноэкранный звонок.
- `frontend/src/components/chat/GroupCallOverlay.test.tsx`.
- `frontend/src/calls/groupCallManager.ts` — LiveKit room, media, participants.
- `frontend/src/calls/groupCallKeys.ts` — E2EE key manager и конверты.
- `frontend/src/calls/groupCallKeys.test.ts`.
- `frontend/src/hooks/useGroupCall.ts`.
- `frontend/src/hooks/useGroupCall.test.ts`.
- `frontend/e2e/group-calls.e2e.ts`.

Меняются:

- `backend/go.mod`, `backend/go.sum` — LiveKit protocol/server SDK.
- `backend/internal/tools/tools.go` — build-tag `tools` pin для LiveKit SDK,
  чтобы `go mod tidy` не выбрасывал зависимости, нужные только адаптеру.
- `backend/config/config.go`, `backend/config/config_test.go` — `livekit`.
- `backend/model/types.go` — `Message.Kind`, `Message.CallID`.
- `backend/store/db.go` — AutoMigrate `GroupCall`/`GroupCallKey`.
- `backend/store/migrations.go` — partial unique index активного звонка.
- `backend/store/messages.go` — исключение `group_call` из unread и last-message.
- `backend/store/messages_test.go`, `backend/store/chat_list_test.go`.
- `backend/service/service.go` — LiveKit admin/client поля.
- `backend/service/chat.go` — `ChatView.ActiveGroupCall`.
- `backend/service/sync.go` — активный звонок в sync.
- `backend/main.go` — reconcile worker, LiveKit init.
- `backend/transport/transport.go` — регистрация `RegisterGroupCalls`, webhook route.
- `frontend/package.json` — `livekit-client`.
- `frontend/src/types/api.ts` — `GroupCall`, `Message.kind/callId/groupCall`, `Chat.activeGroupCall`.
- `frontend/src/api.ts` — join/get/key.
- `frontend/src/hooks/useSseEvents.ts` — `group_call_*`.
- `frontend/src/hooks/useSseEvents.test.ts`.
- `frontend/src/components/chat/MessageList.tsx` — ветка `group_call`.
- `frontend/src/components/chat/ChatList.tsx` — плашка «Идёт звонок».
- `frontend/src/pages/ChatPage.tsx` — кнопка группы, overlay, banner.
- `frontend/src/components/chat/ChatHeader.tsx` — групповая call-кнопка.
- `frontend/src/locales/en.json`, `ru.json`.
- `docker-compose.yml`, `.env.example`, `config/prod.yaml.example`, `config/docker.prod.yaml.example`.
- `README.md`, `docs/SESSION-STATE.md`.

---

## Gate 0: E2EE key rotation spike (обязательный) — PASSED on Chromium

**Result:** `docs/superpowers/notes/2026-12-02-livekit-e2ee-spike.md`.
Versioned `BaseKeyProvider` rotation works live; connection stays up;
2–3.7 s freeze until the next keyframe. WebKit/Safari is a manual gate.

**Files:**
- Create: `deploy/livekit/docker-compose.dev.yml`
- Create: `frontend/e2e/livekit-e2ee-spike.spike.ts`
- Create: `frontend/e2e/spike/`, `frontend/playwright.spike.config.ts`,
  `frontend/vite.spike.config.ts`
- Result note: `docs/superpowers/notes/2026-12-02-livekit-e2ee-spike.md`

- [x] **Step 1: Поднять LiveKit dev**

`deploy/livekit/docker-compose.dev.yml`:

```yaml
services:
  livekit:
    image: livekit/livekit-server:${LIVEKIT_VERSION}
    command: --dev --bind 0.0.0.0
    ports:
      - "7880:7880"
      - "7881:7881"
      - "7882:7882/udp"
```

Run:

```bash
LIVEKIT_VERSION="$(curl -fsSL https://api.github.com/repos/livekit/livekit/releases/latest | python3 -c 'import json,sys; print(json.load(sys.stdin)["tag_name"])')"
echo "pin $LIVEKIT_VERSION in deploy/livekit/.env"
cd deploy/livekit
LIVEKIT_VERSION="$LIVEKIT_VERSION" docker compose -f docker-compose.dev.yml up -d
```

Expected: `http://localhost:7880` отвечает, в логах `starting LiveKit server`.

- [x] **Step 2: Написать spike-тест**

`frontend/e2e/livekit-e2ee-spike.spike.ts` — два контекста, оба подключаются к комнате `spike`, после `room.connect()` вызывают `room.setE2EEEnabled(true)`, публикуют fake video track, проверяют, что второй видит `track`; затем публикуют новый ключ versioned-провайдером (`onSetEncryptionKey(material, undefined, keyIndex)`) на обоих и проверяют, что соединение не рвётся и новые кадры декодируются.

Ключевые проверки:

```ts
expect(await room.localParticipant.isE2EEEnabled()).toBe(true);
await expect(pageB.getByTestId("remote-video")).toBeVisible();
// после смены ключа:
await expect(pageB.getByTestId("remote-video")).toBeVisible();
```

- [x] **Step 3: Запустить spike**

Run:

```bash
cd frontend
npx playwright test --config=playwright.spike.config.ts --project=chromium
```

Expected: PASS на Chromium; WebKit/Safari — ручная проверка на реальном macOS/iOS.

- [x] **Step 4: Зафиксировать результат**

Chromium: ротация на живой комнате работает обоими API, versioned-вариант
предпочтителен (меньше decrypt-ошибок, восстановление ~2 s). WebKit из
Playwright на Linux WPE не поддерживает encoded transforms и не является
настоящим Safari. Результат и ограничения записаны в
`docs/superpowers/notes/2026-12-02-livekit-e2ee-spike.md`; реальный Safari/iOS —
ручной gate перед релизом. Временный spike остаётся opt-in (`*.spike.ts`), в
обычный `make frontend:e2e` не попадает.

---

## Task 1: Конфиг, зависимости, deployment skeleton

**Files:**
- Modify: `backend/config/config.go`
- Modify: `backend/config/config_test.go`
- Modify: `backend/go.mod`, `backend/go.sum`
- Create: `backend/internal/tools/tools.go`
- Modify: `docker-compose.yml`, `.env.example`
- Modify: `config/prod.yaml.example`, `config/docker.prod.yaml.example`
- Create: `deploy/livekit/config.yaml`, `deploy/livekit/README.md`

- [x] **Step 1: Написать падающий тест конфига**

`backend/config/config_test.go`:

```go
func TestLiveKitConfigDefaultsAndValidation(t *testing.T) {
	cfg := &Config{}
	applyLiveKitDefaults(cfg)
	if cfg.LiveKit.MaxParticipants != 16 {
		t.Fatalf("max participants = %d, want 16", cfg.LiveKit.MaxParticipants)
	}
	if cfg.LiveKit.Enabled {
		t.Fatal("livekit must be off by default")
	}

	cfg.LiveKit.Enabled = true
	if err := validateLiveKit(&cfg.LiveKit, ""); !errors.Is(err, ErrIncompleteLiveKitConfig) {
		t.Fatal("enabled livekit without url/key/secret must fail")
	}
}
```

- [x] **Step 2: Запустить и убедиться, что падает**

Run: `cd backend && go test ./config -run TestLiveKitConfig -count=1`

Expected: FAIL `undefined: applyLiveKitDefaults` / `cfg.LiveKit`.

- [x] **Step 3: Добавить конфиг**

`backend/config/config.go`:

```go
type LiveKitConfig struct {
	Enabled         bool   `yaml:"enabled" json:"enabled"`
	URL             string `yaml:"url" json:"url"`
	APIKey          string `yaml:"api_key" json:"-"`
	APISecret       string `yaml:"api_secret" json:"-"`
	MaxParticipants int    `yaml:"max_participants" json:"maxParticipants"`
}
```

- `applyLiveKitDefaults` ставит `max_participants = 16`, но не включает LiveKit.
- `validateLiveKit` всегда проверяет cap `1..16`, а при `enabled` требует
  непустые `url`, `api_key`, `api_secret` и перечисляет отсутствующие поля в
  ошибке (без значений). URL — только `ws://` или `wss://` с хостом, без
  userinfo, пути (кроме `/`), query и fragment, порт `1..65535`. При
  непустом `server.public_domain` принимается только `wss://`; `ws://`
  остаётся для локальной разработки без публичного домена.
- Если `enabled`, значения `api_key`/`api_secret`, оставшиеся в виде
  `<PLACEHOLDER>`, отклоняются (`ErrLiveKitPlaceholderConfig`); выключенная
  секция может хранить примеры с плейсхолдерами.
- `applyLiveKitEnvOverrides` поддерживает `FASTCHAT_LIVEKIT_ENABLED`, `_URL`,
  `_API_KEY`, `_API_SECRET` и `_FILE`-вариант секрета; секрет читается из
  файла с правами `0600`. Файл авторитетен: пустой файл — ошибка старта
  (`ErrSecretFileEmpty`), без отката к plain-env или YAML. Это же правило
  действует для SMTP и TURN.
- `LiveKitConfig` при сериализации в JSON не отдаёт ключ и секрет; `LogValue`
  логирует `enabled`, `url`, `max_participants`, а ключ и секрет маскирует
  как `***`.

- [x] **Step 4: Добавить зависимости**

Run:

```bash
cd backend
go get github.com/livekit/protocol@latest
go get github.com/livekit/server-sdk-go/v2@latest
go mod tidy
```

Expected: `go.mod` содержит оба модуля; выбранные версии зафиксированы.
`backend/internal/tools/tools.go` (build tag `tools`, пустые импорты) не даёт
`go mod tidy` выбросить SDK до появления адаптера:
`go build -tags tools ./...`.

MVS-побочный эффект: `livekit/protocol@v1.55.0` требует
`github.com/golang-jwt/jwt/v5`, и минимальная версия выбирается **v5.3.1**
(в `go.mod` — indirect). Существующие web-push тесты на этой версии остаются
зелёными; отдельного кода в Task 1 для JWT нет. CI собирает `-tags tools` на
UTC-ноге, чтобы пин не «сгнил» после `go mod tidy`.

- [x] **Step 5: Добавить deployment skeleton**

`deploy/livekit/config.yaml` — источник истины, монтируется в контейнер:

```yaml
port: 7880
room:
  empty_timeout: 60      # никто ещё не зашёл
  departure_timeout: 60  # 60 s grace после выхода последнего
  max_participants: 16
rtc:
  tcp_port: 7881
  udp_port: 7882-7885   # UDP mux, один порт на ядро; диапазон 50000-60000 не нужен
  use_external_ip: true
keys:
  # пары key/secret приходят из LIVEKIT_KEYS
webhook:
  api_key: fastchat
  urls:
    - http://fastchat:8080/api/livekit/webhook
```

`docker-compose.yml`:

```yaml
  livekit:
    profiles: ["livekit"]
    image: livekit/livekit-server:${LIVEKIT_VERSION}
    command: ["--config", "/etc/livekit/config.yaml"]
    restart: unless-stopped
    volumes:
      - ./deploy/livekit/config.yaml:/etc/livekit/config.yaml:ro
    ports:
      - "127.0.0.1:7880:7880"
      - "7881:7881"
      - "7882-7885:7882-7885/udp"
    environment:
      LIVEKIT_KEYS: "${LIVEKIT_API_KEY:-fastchat}: ${LIVEKIT_API_SECRET:-}"
```

`webhook.api_key` — имя ключа из `LIVEKIT_KEYS`, не секрет; при смене
`LIVEKIT_API_KEY` его нужно поменять и здесь. `profile: livekit` не даёт SFU
стартовать по умолчанию; с пустым `LIVEKIT_API_SECRET` контейнер падает на
старте с `ErrKeysNotSet` и перезапускается, поэтому секрет задаётся до
`docker compose --profile livekit up -d`.

`.env.example`: `LIVEKIT_VERSION`, `LIVEKIT_API_KEY`, пустой `LIVEKIT_API_SECRET`
(`openssl rand -hex 32`; без пробелов, `#` и `: `, потому что `LIVEKIT_KEYS`
парсится как YAML) и пустой `LIVEKIT_URL` — пустое значение оставляет URL из
`config/docker.prod.yaml`, в продакшене задаётся `wss://`. `LIVEKIT_CONFIG`
больше не нужен. `fastchat` получает те же значения через
`FASTCHAT_LIVEKIT_*`.

- [x] **Step 6: Проверить**

Run:

```bash
cd backend && go test ./config -run TestLiveKitConfig -count=1
cd backend && go build -tags tools ./...
cd .. && docker compose config >/dev/null
cd .. && docker compose --profile livekit config >/dev/null
cd frontend && npx tsc --noEmit
```

Expected: PASS, валидный compose с профилем и без, `tsc` без ошибок.

- [ ] **Step 7: Commit checkpoint**

```bash
git add backend/config backend/go.mod backend/go.sum backend/internal/tools deploy/livekit docker-compose.yml .env.example config
# commit only after explicit user permission
```

---

## Task 2: Модель, миграция, системная карточка

**Files:**
- Create: `backend/model/group_calls.go`
- Modify: `backend/model/types.go`
- Modify: `backend/store/db.go`
- Modify: `backend/store/migrations.go`
- Test: `backend/store/group_calls_test.go`, `backend/store/migrations_test.go`

- [x] **Step 1: Написать падающий тест миграции/модели**

`backend/store/group_calls_test.go`:

```go
func TestGroupCallMigrationCreatesCardKindAndActiveIndex(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	if !s.DB().Migrator().HasColumn(&model.Message{}, "kind") {
		t.Fatal("messages.kind is missing")
	}
	if !s.DB().Migrator().HasColumn(&model.Message{}, "call_id") {
		t.Fatal("messages.call_id is missing")
	}
	var indexes []struct{ Name string }
	s.DB().Raw("PRAGMA index_list('group_calls')").Scan(&indexes)
	if !containsIndex(indexes, "idx_group_calls_active_chat") {
		t.Fatal("active-call partial index is missing")
	}
}
```

- [x] **Step 2: Запустить и убедиться, что падает**

Run: `cd backend && go test ./store -run TestGroupCallMigration -count=1`

Expected: FAIL, поля/индекс отсутствуют.

- [x] **Step 3: Добавить модели**

`backend/model/group_calls.go`:

```go
package model

import "time"

type GroupCall struct {
	ID               string     `gorm:"primaryKey" json:"id"`
	ChatID           string     `gorm:"index;not null" json:"chatId"`
	Room             string     `gorm:"not null" json:"room"`
	StartedBy        string     `gorm:"not null" json:"startedBy"`
	StartedAt        time.Time  `gorm:"not null" json:"startedAt"`
	EndedAt          *time.Time `json:"endedAt,omitempty"`
	Status           string     `gorm:"not null;index" json:"status"`
	PeakParticipants int        `gorm:"not null;default:0" json:"peakParticipants"`
	EndReason        string     `gorm:"not null;default:''" json:"endReason,omitempty"`
}

type GroupCallKey struct {
	CallID    string    `gorm:"primaryKey" json:"callId"`
	Version   int       `gorm:"primaryKey" json:"version"`
	Envelopes string    `gorm:"not null" json:"envelopes"`
	CreatedBy string    `gorm:"not null" json:"createdBy"`
	CreatedAt time.Time `gorm:"not null" json:"createdAt"`
}
```

`backend/model/types.go` — в `Message`:

```go
Kind   string `gorm:"not null;default:'text'" json:"kind,omitempty"`
CallID string `gorm:"index" json:"callId,omitempty"`
```

- [x] **Step 4: Миграция и partial index**

В `store/db.go`:

```go
&model.GroupCall{},
&model.GroupCallKey{},
```

`backend/store/migrations.go` — `createIndexes` вызывает
`createGroupCallIndexes`, чтобы partial index создавался и на боевом `InitDB`,
и в тестовом store:

```go
func createGroupCallIndexes(db *gorm.DB) error {
	return db.Exec(
		"CREATE UNIQUE INDEX IF NOT EXISTS idx_group_calls_active_chat ON group_calls(chat_id) WHERE status = 'active'",
	).Error
}
```

Отдельный `UPDATE messages SET kind = 'text'` не нужен: `kind` объявлен с
`default:'text'`, и SQLite заполняет этим значением строки, существовавшие до
добавления колонки (это закреплено тестом `TestInitDBMigratesLegacyMessagesToTextKind`).

- [x] **Step 5: Проверить**

Run: `cd backend && go test ./store -run 'TestGroupCall|TestInitDBMigratesLegacyMessages|TestMigrations' -count=1`

Expected: PASS.

- [ ] **Step 6: Commit checkpoint**

```bash
git add backend/model backend/store/db.go backend/store/migrations.go backend/store/group_calls_test.go backend/store/store_test.go
# commit only after explicit user permission
```

---

## Task 3: Store — звонок, карточка, ключи, unread exclusion

**Files:**
- Create: `backend/store/group_calls.go`
- Modify: `backend/store/messages.go`
- Test: `backend/store/group_calls_test.go`, `backend/store/messages_test.go`

- [x] **Step 1: Написать падающие тесты**

```go
func TestCreateGroupCallWritesCardAndIsIdempotent(t *testing.T) {
	s := newTestStore(t)
	call, card, err := s.CreateGroupCall(ctx, "c1", "alice", "call-1", "msg-1")
	if err != nil { t.Fatal(err) }
	if call.Status != "active" || card.Kind != "group_call" || card.CallID != "call-1" {
		t.Fatalf("call=%+v card=%+v", call, card)
	}
	again, _, err := s.CreateGroupCall(ctx, "c1", "bob", "call-2", "msg-2")
	if err != nil || again.ID != "call-1" {
		t.Fatalf("second create = %+v, %v", again, err)
	}
}

func TestGroupCallCardIsNotUnreadOrLastMessage(t *testing.T) {
	// создать обычное сообщение, затем group_call с более новым временем,
	// проверить unreadCount и lastMessage.
}
```

- [x] **Step 2: Запустить, убедиться что падает**

Run: `cd backend && go test ./store -run 'TestCreateGroupCall|TestGroupCallCard' -count=1`

Expected: FAIL, методов нет.

- [x] **Step 3: Реализовать store**

`backend/store/group_calls.go` — сигнатуры (плюс `ErrGroupCallKeyStale`,
`model.MessageKindText`, `model.MessageKindGroupCall`):

```go
func (s *Store) CreateGroupCall(ctx context.Context, chatID, starterID, callID, cardMessageID string) (*model.GroupCall, *model.Message, error)
func (s *Store) GetActiveGroupCall(ctx context.Context, chatID string) (*model.GroupCall, bool)
func (s *Store) GetGroupCall(ctx context.Context, callID string) (*model.GroupCall, bool)
func (s *Store) EndGroupCall(ctx context.Context, callID, reason string, endedAt time.Time) (*model.GroupCall, bool)
func (s *Store) SetGroupCallPeak(ctx context.Context, callID string, peak int) error
func (s *Store) PutGroupCallKey(ctx context.Context, key *model.GroupCallKey) error
func (s *Store) LatestGroupCallKey(ctx context.Context, callID string) (*model.GroupCallKey, bool)
```

`CreateGroupCall` — одна транзакция: `SELECT active` (если есть — вернуть его и
карточку по `call_id`), иначе проверить чат, создать `GroupCall` и
`Message{ID: cardMessageID, Kind: group_call, CallID: callID, Text: "",
Encrypted: false, FromID: starterID}`. `FromNick` резолвится из `users` с
fallback на `starterID`. Оба `Create` идут с `ON CONFLICT DO NOTHING`: гонка за
partial unique index отдаёт существующий звонок, повтор с тем же `call_id` —
сохранённую карточку.

- [x] **Step 4: Исключить карточки**

В `LastMessagesByChats` и `UnreadCountsByChats` добавить
`AND kind <> ?` с `model.MessageKindGroupCall`. Серверного поиска сообщений нет:
поиск идёт на клиенте, поэтому фильтр `kind` там появится вместе с карточкой
(Task 9). Тесты: карточка не увеличивает badge, не становится превью, а чат
только с карточкой не имеет ни preview, ни unread.

- [x] **Step 5: Проверить**

Run:

```bash
cd backend && go test ./store -run 'TestCreateGroupCall|TestGetGroupCall|TestEndGroupCall|TestSetGroupCallPeak|TestPutGroupCallKey|TestGroupCallCard|TestUnread|TestLastMessage' -count=1
```

Expected: PASS.

- [ ] **Step 6: Commit checkpoint**

```bash
git add backend/store/group_calls.go backend/store/messages.go backend/store/group_calls_test.go
# commit only after explicit user permission
```

---

## Task 4: Service — join, local-only guard, JWT

**Files:**
- Create: `backend/calls/livekit_admin.go`
- Create: `backend/service/group_calls.go`
- Modify: `backend/service/service.go`
- Test: `backend/service/group_calls_test.go`

- [x] **Step 1: Написать падающие тесты**

```go
func TestJoinGroupCallRejectsRemoteMemberAndBot(t *testing.T) {
	// группа с remote-member -> ErrGroupCallNotLocal
	// группа с bot -> ErrGroupCallNotLocal
}

func TestJoinGroupCallCreatesOnceAndReturnsToken(t *testing.T) {
	// два вызова -> один call, два JWT с identity=userID, room=chat:<id>
}
```

- [x] **Step 2: Запустить, убедиться что падает**

Run: `cd backend && go test ./service -run TestJoinGroupCall -count=1`

Expected: FAIL.

- [x] **Step 3: Добавить LiveKit admin interface и адаптер**

`backend/calls/livekit_admin.go`:

```go
type LiveKitParticipant struct {
	Identity string
	JoinedAt time.Time
}

type LiveKitAdmin interface {
	Participants(ctx context.Context, room string) ([]LiveKitParticipant, error)
	RemoveParticipant(ctx context.Context, room, identity string) error
	RoomExists(ctx context.Context, room string) (bool, error)
	CloseRoom(ctx context.Context, room string) error
}
```

SDK-адаптер `LiveKitSDK` оборачивает `lksdk.NewRoomServiceClient`. Публичный
`ws://`/`wss://` URL переводится в `http://`/`https://` для admin API; для
тестов — fake. `JoinedAt` нужен, чтобы выбрать владельца следующей версии
ключа (самый ранний подключённый участник).

- [x] **Step 4: Реализовать join**

`backend/service/group_calls.go`:

```go
func (s *Service) JoinGroupCall(ctx context.Context, userID, chatID string) (GroupCallJoin, error) {
	chat, ok := s.store.GetChat(ctx, chatID)
	if !ok {
		return GroupCallJoin{}, ErrChatNotFound
	}
	if chat.Type != chatTypeGroup {
		return GroupCallJoin{}, ErrNotGroupChat
	}
	if !IsMember(chat, userID) {
		return GroupCallJoin{}, ErrNotParticipant
	}
	for _, memberID := range chat.Members {
		profile, ok := s.store.GetUserByID(ctx, memberID)
		if !ok || profile.IsBot || domainOfUserID(memberID) != s.ServerDomain() {
			return GroupCallJoin{}, ErrGroupCallNotLocal
		}
	}
	participants, err := s.groupCallParticipants(ctx, room)
	if err != nil {
		return GroupCallJoin{}, err
	}
	if !alreadyConnected && len(participants) >= s.groupCallCap() {
		return GroupCallJoin{}, ErrGroupCallFull
	}
	call, _, err := s.store.CreateGroupCall(
		ctx, chatID, userID, newGroupCallID(), newGroupCallCardID(),
	)
	if err != nil {
		return GroupCallJoin{}, err
	}
	token, err := newLiveKitToken(s.cfg.LiveKit, userID, "chat:"+chatID)
	if err != nil {
		return GroupCallJoin{}, err
	}
	view := s.groupCallViewWithLive(ctx, call)
	view.ParticipantCount = len(participants) + 1
	view.RekeyBy = groupCallRekeyBy(participants, call.StartedBy)

	return GroupCallJoin{Call: view, Token: token, LiveKitURL: s.cfg.LiveKit.URL}, nil
}
```

JWT:

```go
func newLiveKitToken(cfg config.LiveKitConfig, userID, room string) (string, error) {
	at := auth.NewAccessToken(cfg.APIKey, cfg.APISecret)
	at.SetIdentity(userID).SetValidFor(2 * time.Hour)
	at.SetVideoGrant(&auth.VideoGrant{
		RoomJoin: true,
		Room:     room,
		CanPublish:   true,
		CanSubscribe: true,
	})
	return at.ToJWT()
}
```

- [x] **Step 5: Добавить view и ошибки**

```go
type GroupCallView struct {
	ID, ChatID, Room, StartedBy string
	Status string
	StartedAt time.Time
	EndedAt *time.Time
	ParticipantCount, PeakParticipants int
	RekeyBy string
}
var (
	ErrGroupCallNotLocal = errors.New("group calls are only available for local groups")
	ErrGroupCallFull = errors.New("group call is full")
	ErrGroupCallEnded = errors.New("group call has ended")
ErrGroupCallNotGroup = errors.New("group calls require a group chat")
ErrGroupCallUnavailable = errors.New("group calls are not configured")
)
```

`RekeyBy` — самый ранний по `JoinedAt` участник из LiveKit admin; если данных
нет — starter. Комната без записи считается пустой: первый join её создаёт.

- [x] **Step 6: Проверить**

Run: `cd backend && go test ./service -run TestJoinGroupCall -count=1`

Expected: PASS.

- [ ] **Step 7: Commit checkpoint**

```bash
git add backend/calls/livekit_admin.go backend/service/group_calls.go backend/service/service.go backend/service/group_calls_test.go
# commit only after explicit user permission
```

---

## Task 5: Service — E2EE key envelopes

**Files:**
- Modify: `backend/service/group_calls.go`
- Test: `backend/service/group_calls_test.go`

- [x] **Step 1: Написать падающие тесты**

```go
func TestPutGroupCallKeyRejectsStaleAndAcceptsHigher(t *testing.T) {
	// version 2 -> ok; version 1 -> 409/ErrStaleGroupCallKey; version 3 -> ok
}
func TestPutGroupCallKeyRequiresChatMember(t *testing.T) { ... }
```

- [x] **Step 2: Запустить, убедиться что падает**

Run: `cd backend && go test ./service -run TestPutGroupCallKey -count=1`

- [x] **Step 3: Реализовать**

```go
func (s *Service) PutGroupCallKey(ctx context.Context, userID, callID string, version int, envelopes string) error
func (s *Service) LatestGroupCallKey(ctx context.Context, userID, callID string) (*model.GroupCallKey, error)
```

Проверки: call active, user member of chat, `version >= 1`,
`len(envelopes) <= 64<<10`, JSON-массив. Store дополнительно отклоняет
не-новую версию (`ErrGroupCallKeyStale`) и публикацию для ended/missing
звонка. Публикация разрешена до подключения к LiveKit, чтобы первый ключ можно
было выложить до connect. После записи сервис рассылает членам чата
`group_call_key` с `{callId, version, envelopes}`; `GET` доступен членам и для
ended-звонка (шифртекст безвреден).

- [x] **Step 4: Проверить**

Run: `cd backend && go test ./service -run TestPutGroupCallKey -count=1`

- [ ] **Step 5: Commit checkpoint**

```bash
git add backend/service/group_calls.go backend/service/group_calls_test.go
# commit only after explicit user permission
```

---

## Task 6: Transport API

**Files:**
- Create: `backend/transport/group_calls.go`
- Modify: `backend/transport/transport.go`
- Test: `backend/transport/group_calls_test.go`

- [x] **Step 1: Написать падающий тест**

```go
func TestGroupCallJoinAndKeyRoutes(t *testing.T) {
	// POST /api/chats/{id}/group-call/join -> 200 + token
	// GET  /api/chats/{id}/group-call -> 200
	// PUT  /api/group-calls/{id}/key -> 200
	// non-member -> 403
	// remote group -> 403 + code group-call-not-local
}
```

- [x] **Step 2: Запустить, убедиться что падает**

Run: `cd backend && go test ./transport -run TestGroupCall -count=1`

- [x] **Step 3: Реализовать routes**

`backend/transport/group_calls.go` — Huma operations:

```go
POST /api/chats/{chatId}/group-call/join
GET  /api/chats/{chatId}/group-call
GET  /api/group-calls/{callId}
PUT  /api/group-calls/{callId}/key
GET  /api/group-calls/{callId}/key
```

DTO:

```go
type groupCallJoinOutput struct {
	Body struct {
		Call      service.GroupCallView `json:"call"`
		Token     string                `json:"token"`
		URL       string                `json:"livekitUrl"`
	}
}
```

Ошибки замапить в `mapServerError`: `ErrGroupCallNotLocal` → 403 с кодом `group-call-not-local`, `ErrGroupCallFull` → 409 с `group-call-full`, `ErrGroupCallKeyStale` → 409 с
`group-call-key-stale`, `ErrGroupCallUnavailable` → 503.

- [x] **Step 4: Зарегистрировать**

В `transport/transport.go` рядом с `RegisterCalls(api, svc)` добавить `RegisterGroupCalls(api, svc)`.

- [x] **Step 5: Проверить**

Run: `cd backend && go test ./transport -run TestGroupCall -count=1`

- [ ] **Step 6: Commit checkpoint**

```bash
git add backend/transport/group_calls.go backend/transport/transport.go backend/transport/group_calls_test.go
# commit only after explicit user permission
```

---

## Task 7: Webhooks, reconcile, SSE, push, active call view

**Files:**
- Create: `backend/service/group_calls_webhook.go`
- Create: `backend/service/group_calls_webhook_test.go`
- Modify: `backend/service/chat.go`, `backend/service/sync.go`, `backend/main.go`
- Modify: `backend/transport/transport.go`

- [x] **Step 1: Написать падающие тесты**

```go
func TestGroupCallWebhookIsIdempotent(t *testing.T) { ... }
func TestReconcileEndsCallMissingInLiveKit(t *testing.T) { ... }
func TestGroupCallStartPushSkipsStarter(t *testing.T) { ... }
```

- [x] **Step 2: Реализовать webhook route**

`POST /api/livekit/webhook` без bearer, с проверкой подписи LiveKit (official `webhook.Receiver` из `github.com/livekit/protocol/webhook`). Обработчики:

- `participant_joined` / `participant_left`: обновить count/peak, `group_call_updated`;
- `room_finished`: `EndGroupCall`, `group_call_ended`.

Идемпотентность по `event.id`/room/participant; unknown call игнорируется.
При удалении участника из чата backend вызывает
`LiveKitAdmin.RemoveParticipant(room, userID)` до/после удаления членства, чтобы
он не остался в комнате до истечения JWT.

- [x] **Step 3: Reconcile**

`RunGroupCallReconcile(ctx, interval)`:

- active call, room missing → end `livekit_error`; у свежего звонка есть
  2-минутное окно, пока первый клиент не создаст комнату;
- call older than 4h → end;
- chat deleted → end `chat_deleted` и удалить ключи.

Запуск в `main.go` рядом с другими workers; тест с fake admin.

- [x] **Step 4: SSE и ChatView**

События:

```go
eventGroupCallStarted = "group_call_started"
eventGroupCallUpdated = "group_call_updated"
eventGroupCallEnded   = "group_call_ended"
eventGroupCallKey     = "group_call_key"
```

`ChatView` и `SyncChatDTO` получают `ActiveGroupCall *GroupCallView`.
`chatListState.activeCalls` заполняется батчем
`store.ActiveGroupCallsByChats`, поэтому `enrichChatFromNicks` и
`enrichSyncChat` (через `applyChatListState`) не делают запрос на чат.

- [x] **Step 5: Push и in-app**

На старт: всем локальным участникам кроме starter, без unread; текст «Алиса начала звонок в группе …», deep link в чат. Использовать существующий push service; тест на recipients. SSE
`group_call_started` уходит всем членам с `{call, cardMessageId}`, push — только
офлайн-подпискам всех членов, кроме starter, без unread. На клиенте `group_call_started` дополнительно показывает in-app уведомление (кроме своего старта), без звука рингтона.

- [x] **Step 6: Проверить**

Run:

```bash
cd backend && go test ./service ./transport ./store -run 'TestGroupCall|TestReconcile|TestGroupCallStartPush' -count=1
```

- [ ] **Step 7: Commit checkpoint**

```bash
git add backend/service backend/transport backend/main.go
# commit only after explicit user permission
```

---

## Task 8: Frontend types and API

**Files:**
- Modify: `frontend/src/types/api.ts`
- Modify: `frontend/src/api.ts`
- Test: typecheck + API unit tests if present

- [x] **Step 1: Добавить типы**

```ts
export interface GroupCall {
	id: string;
	chatId: string;
	room: string;
	status: "active" | "ended";
	startedBy: string;
	startedAt: string;
	endedAt?: string;
	participantCount: number;
	peakParticipants: number;
	rekeyBy?: string;
}

export interface Message {
	// ...
	kind?: "text" | "group_call";
	callId?: string;
	groupCall?: GroupCall;
}

export interface Chat {
	// ...
	activeGroupCall?: GroupCall;
}
```

- [x] **Step 2: API functions**

```ts
export function joinGroupCall(token: string, chatId: string) {
	return request<{ call: GroupCall; token: string; livekitUrl: string }>(
		`/api/chats/${chatId}/group-call/join`, token, { method: "POST" },
	);
}
export function getGroupCall(token: string, chatId: string) {
	return request<{ call: GroupCall | null }>(
		`/api/chats/${chatId}/group-call`, token,
	);
}
export function putGroupCallKey(
	token: string,
	callId: string,
	version: number,
	envelopes: GroupCallEnvelopes,
) {
	return request<{ status: string }>(
		`/api/group-calls/${callId}/key`, token,
		{ method: "PUT", body: JSON.stringify({ version, envelopes }) },
	);
}
export function getGroupCallKey(token: string, callId: string) {
	return request<{ version: number; envelopes: GroupCallEnvelopes }>(
		`/api/group-calls/${callId}/key`, token,
	);
}
```

- [x] **Step 3: Проверить**

Run: `cd frontend && npx tsc --noEmit`

Expected: PASS.

- [ ] **Step 4: Commit checkpoint**

```bash
git add frontend/src/types/api.ts frontend/src/api.ts
# commit only after explicit user permission
```

---

## Task 9: Card in timeline + chat list badge + SSE

**Files:**
- Create: `frontend/src/components/chat/GroupCallCard.tsx`
- Create: `frontend/src/components/chat/GroupCallCard.test.tsx`
- Modify: `frontend/src/components/chat/MessageList.tsx`
- Modify: `frontend/src/components/chat/ChatList.tsx`
- Modify: `frontend/src/hooks/useSseEvents.ts`
- Modify: `frontend/src/hooks/useSseEvents.test.ts`
- Modify: `frontend/src/locales/en.json`, `ru.json`

- [x] **Step 1: Написать падающий тест карточки**

```tsx
it("renders an active call with join and participant count", () => {
	render(<GroupCallCard call={activeCall} currentUserId="alice" onJoin={join} />);
	expect(screen.getByText("Алиса начала звонок")).toBeTruthy();
	expect(screen.getByRole("button", { name: "Присоединиться" })).toBeTruthy();
});
```

- [x] **Step 2: Реализовать карточку**

`GroupCallCard`:

- active: starter name, participant count, join button;
- ended: duration, peak participants;
- no author line, no reply/menu;
- uses i18n keys `call.groupStarted`, `call.groupEnded`, `call.join`, `call.participants`.

- [x] **Step 3: Ветка в MessageList**

В рендере entry:

```tsx
if (entry.msg.kind === "group_call" && entry.msg.groupCall) {
	return <GroupCallCard call={entry.msg.groupCall} currentUserId={userId} onJoin={onJoinGroupCall} />;
}
```

`onJoin` прокинуть из `ChatPage`/`GroupCall` hook.

- [x] **Step 4: Chat list badge**

В `ChatList` строка чата: если `chat.activeGroupCall` — phone icon + `call.inProgress`; unread badge не меняется.

- [x] **Step 5: SSE**

`useSseEvents`: `group_call_started/updated/ended` обновляют `chatsRepo` (`activeGroupCall`) и карточку `messagesRepo` (или `groupCall` field); `group_call_key` передаётся в key manager через callback. Тесты на все три события.

- [x] **Step 6: Проверить**

Run:

```bash
cd frontend && npx vitest run src/components/chat/GroupCallCard.test.tsx src/hooks/useSseEvents.test.ts
```

- [ ] **Step 7: Commit checkpoint**

```bash
git add frontend/src/components/chat/GroupCallCard* frontend/src/components/chat/MessageList.tsx frontend/src/components/chat/ChatList.tsx frontend/src/hooks/useSseEvents* frontend/src/locales
# commit only after explicit user permission
```

---

## Task 10: Group call entry and join flow

**Files:**
- Create: `frontend/src/hooks/useGroupCall.ts`
- Create: `frontend/src/hooks/useGroupCall.test.ts`
- Modify: `frontend/src/components/chat/ChatHeader.tsx`
- Modify: `frontend/src/pages/ChatPage.tsx`
- Modify: `frontend/src/locales/*.json`

- [x] **Step 1: Написать падающий тест hook**

```ts
it("joins an existing call and exposes active state", async () => {
	const { result } = renderHook(() => useGroupCall({ token: "tok", chatId: "c1" }));
	await act(() => result.current.join());
	expect(result.current.phase).toBe("joining");
});
```

- [x] **Step 2: Реализовать useGroupCall**

Состояния: `idle | joining | active | ended | error`. `join()` вызывает API, сохраняет `call`, `token`, `livekitUrl`, затем передаёт их в `GroupCallManager`. `leave()` останавливает комнату, очищает key. `error` — код (`full`, `notLocal`, `e2eeUnsupported`, `livekitDown`).

- [x] **Step 3: Кнопка в шапке группы**

`ChatHeader`/`ChatPage`: для group chat с локальными участниками показывать phone icon; если `activeGroupCall` — badge/join; для remote group — disabled с tooltip `call.groupLocalOnly`.

- [x] **Step 4: Sticky banner**

Над composer: активный звонок + join/leave + count. Скрывать в полноэкранном режиме.

- [x] **Step 5: Проверить**

Run: `cd frontend && npx vitest run src/hooks/useGroupCall.test.ts src/pages/ChatPage.test.tsx`

- [ ] **Step 6: Commit checkpoint**

```bash
git add frontend/src/hooks/useGroupCall* frontend/src/pages/ChatPage.tsx frontend/src/components/chat/ChatHeader.tsx frontend/src/locales
# commit only after explicit user permission
```

---

## Task 11: LiveKit media and E2EE key manager

**Files:**
- Modify: `frontend/package.json` — `livekit-client`
- Create: `frontend/src/calls/groupCallManager.ts`
- Create: `frontend/src/calls/groupCallKeys.ts`
- Create: `frontend/src/calls/groupCallKeys.test.ts`
- Modify: `frontend/src/hooks/useGroupCall.ts`

- [x] **Step 1: Установить зависимость**

Run: `cd frontend && npm install livekit-client`

Expected: `package.json`/lock обновлены; версия зафиксирована.

- [x] **Step 2: Написать падающие тесты key manager**

```ts
it("seals one envelope per device and opens its own", async () => {
	const envelopes = await sealCallKey(key, devices, myKeys);
	const opened = await openCallKey(envelopes, myKeys);
	expect(opened).toEqual(key);
});
it("rejects a stale version", async () => { ... });
```

- [x] **Step 3: Реализовать key manager**

`groupCallKeys.ts`:

```ts
export async function sealCallKey(key: Uint8Array, recipients: DeviceKey[], me: KeyPair): Promise<Envelope[]>
export async function openCallKey(envelopes: Envelope[], me: KeyPair): Promise<Uint8Array | null>
export function supportsEncodedTransforms(): boolean
```

Использовать существующие `sealMessageKey`/`openMessageKeyV2` из `e2ee/crypto.ts` (или их обобщение), не писать новую криптографию.

- [x] **Step 4: Реализовать GroupCallManager**

`groupCallManager.ts`:

- `new Room({ encryption: { keyProvider, worker } })`;
- connect to `livekitUrl` with token;
- publish camera/mic;
- subscribe video only for pinned/active speakers (max 9);
- expose participants, local/remote streams, muted/camera;
- handle `Disconnected`, `ParticipantDisconnected`, `TrackSubscribed`;
- `setCallKey(version, key)` updates provider.

- [x] **Step 5: Интеграция в hook**

`useGroupCall` after join:

1. fetch latest key; if no envelope → generate next version, seal to all devices, PUT;
2. `manager.connect(call, token, key)`;
3. subscribe to `group_call_key` SSE via callback and update key.

- [x] **Step 5b: Rekey on leave and membership changes**

- On `group_call_updated`, if `call.rekeyBy === currentUserId`, generate the next
  key version, seal it to every current member device, and `PUT` it.
- Subscribe to the existing `chat_member_added`/`chat_member_removed` events:
  while a call is active, the same coordinator publishes a new version.
- On the LiveKit `Disconnected`/token-expired path, call `join` again to get a
  fresh JWT and reconnect; the current key stays in memory.
- If the new key cannot be distributed, leave the room and show
  `call.keyUnavailable`; do not continue with the old key.
- Tests in `groupCallKeys.test.ts`: next version, stale version rejection,
  missing recipient envelope, and a removed member is not in the new envelope
  list.

- [x] **Step 6: Проверить**

Run:

```bash
cd frontend && npx tsc --noEmit
npx vitest run src/calls/groupCallKeys.test.ts src/hooks/useGroupCall.test.ts
```

- [ ] **Step 7: Commit checkpoint**

```bash
git add frontend/package.json frontend/package-lock.json frontend/src/calls/groupCall* frontend/src/hooks/useGroupCall*
# commit only after explicit user permission
```

---

## Task 12: Full-screen call UI

**Files:**
- Create: `frontend/src/components/chat/GroupCallOverlay.tsx`
- Create: `frontend/src/components/chat/GroupCallOverlay.test.tsx`
- Modify: `frontend/src/pages/ChatPage.tsx`
- Modify: `frontend/src/locales/*.json`

- [x] **Step 1: Написать падающий тест**

```tsx
it("renders the grid, E2EE badge and controls", () => {
	render(<GroupCallOverlay open participants={[alice, bob]} ... />);
	expect(screen.getByText("E2EE")).toBeTruthy();
	expect(screen.getByRole("button", { name: "Выключить микрофон" })).toBeTruthy();
});
```

- [x] **Step 2: Реализовать overlay**

- responsive grid: до 9 видео, остальные аудио-аватары;
- active speaker first и подсветка;
- self-preview;
- mute/camera/leave/participants list;
- minimize to sticky bar;
- quality ladder 9 → 4 → 1 и audio-only, реальные подписки, не только плитки;
- E2EE badge из фактического состояния комнаты;
- `data-testid="remote-video"` for e2e.

- [x] **Step 3: Интеграция**

`ChatPage`: при `phase === "active"` рендерить overlay; свернутый режим — bar. Удалить/скрыть старый 1-1 overlay для групп; для 1-1 ничего не менять.

- [x] **Step 4: Ошибки/unsupported**

Экран при `!supportsEncodedTransforms()`: «Браузер не поддерживает E2EE-звонки», кнопка «Понятно», без join. Ошибки `full/notLocal/livekitDown/keyMissing` — отдельные Alert.

- [x] **Step 5: Проверить**

Run:

```bash
cd frontend && npx vitest run src/components/chat/GroupCallOverlay.test.tsx src/pages/ChatPage.test.tsx
```

- [ ] **Step 6: Commit checkpoint**

```bash
git add frontend/src/components/chat/GroupCallOverlay* frontend/src/pages/ChatPage.tsx frontend/src/locales
# commit only after explicit user permission
```

---

## Task 13: E2E

**Files:**
- Create: `frontend/e2e/group-calls.e2e.ts`
- Create: `frontend/playwright.groupcalls.config.ts`
- Create: `frontend/e2e/group-calls.compose.yml`, `frontend/e2e/group-calls.livekit.yaml`
- Create: `frontend/e2e/livekit-webhook-proxy.mjs`
- Modify: `frontend/playwright.config.ts` (`testIgnore` for the opt-in spec)
- Modify: `frontend/playwright.config.ts` if a LiveKit dev server is needed

- [x] **Step 1: Написать e2e**

Сценарий:

1. Зарегистрировать A, B, C.
2. A создаёт локальную группу с B и C.
3. A открывает чат и стартует звонок.
4. B и C видят карточку и заходят.
5. Все видят друг друга (fake media).
6. A выходит, B/C видят уменьшение count.
7. Последний выходит, карточка «Звонок завершён», duration > 0.
8. Группа с remote member — кнопка disabled.
9. Браузер без encoded transforms — blocking screen (mock).

Ключевые проверки:

```ts
await expect(pageA.getByTestId("remote-video")).toHaveCount(2);
await expect(pageB.getByText("Звонок завершён")).toBeVisible();
```

- [x] **Step 2: Запустить**

The suite needs a LiveKit SFU that sends webhooks, so it uses its own compose
file and config. From `frontend/`:

```bash
docker compose -f e2e/group-calls.compose.yml up -d
npx playwright test --config=playwright.groupcalls.config.ts
docker compose -f e2e/group-calls.compose.yml down
```

The container mounts `e2e/group-calls.livekit.yaml`; its webhook points at
`host.containers.internal:8099`, where `e2e/livekit-webhook-proxy.mjs`
forwards to the loopback backend on `127.0.0.1:8082`. The relay is needed
because a container cannot reach a backend bound to `127.0.0.1`, while
rebinding the backend to `0.0.0.0` would require `server.public_domain` and
disable the debug e-mail the registration helpers use. The opt-in config uses
ports 8082/5176, so it can run next to `make frontend:e2e` (8081/5174).

Expected: PASS с LiveKit dev server; иначе тест явно помечает, что нужен сервер, и падает, а не пропускает.

**Статус 2026-12-02:** 3/3 opt-in теста зелёные на реальном LiveKit
(`3 passed`), включая media/E2EE, leave и `room_finished`; default
`make frontend:e2e` SFU не требует. Подробности —
`docs/superpowers/notes/2026-12-02-group-calls-e2e.md`.

- [ ] **Step 3: Commit checkpoint**

```bash
git add frontend/e2e/group-calls.e2e.ts frontend/playwright.groupcalls.config.ts frontend/playwright.config.ts frontend/e2e/group-calls.compose.yml frontend/e2e/group-calls.livekit.yaml frontend/e2e/livekit-webhook-proxy.mjs
# commit only after explicit user permission
```

---

## Task 14: Deploy, docs, final verification

**Files:**
- Modify: `deploy/livekit/README.md`, `README.md`, `docs/SESSION-STATE.md`
- Modify: `docs/wiki/wiki/pages/mod-call-registry.md` or create `mod-group-calls.md`
- Create: `docs/wiki/raw/group-calls-2026-12-02.md`

- [x] **Step 1: Документация**

- порты/firewall/NAT; TLS reverse proxy для `wss://livekit.<domain>`;
- `.env` ключи; `LIVEKIT_VERSION`;
- TURN: baseline UDP/TCP, optional embedded TURN on separate domain/ports;
- manual checklist: desktop + mobile, camera/mic, 16 participants, E2EE CPU, reload, network drop.

- [x] **Step 2: Wiki**

Страница `mod-group-calls`: token, card, key envelopes, webhooks, reconcile, local-only, risks. Сноски на raw-снимок кода/решений.

- [x] **Step 3: Final checks**

```bash
cd backend && go test -race ./...
cd ../frontend && npx tsc --noEmit
npx vitest run
cd .. && make lint
make frontend:e2e
```

Expected: все зелёные; `make lint` может упираться в отсутствующий `uvx` — зафиксировать как окружение.

**Статус 2026-12-03:** после review-фиксов `make test` (backend `-race` +
vitest 1107 + Python SDK), `make frontend:e2e` (15/15), opt-in group-call e2e
(3/3) и `make lint` — зелёные. Исправлены гонка двух издателей ключа (пиннинг
identity по `senderId`, а не по получателю), обновление `videoParticipantIds`
на каждое изменение топологии и проверка unsupported-браузера без клика по
недоступной кнопке.

Деплой: LiveKit переведён на UDP-mux `7882-7885`; диапазон `50000-60000`
убран, чтобы Docker не поднимал 10 000 `docker-proxy` на Raspberry Pi.
Добавлена инструкция `docs/DEPLOY.ru.md` (Docker + Caddy + coturn + LiveKit,
порты, проверка, диагностика).

- [ ] **Step 4: Manual test**

Проверить на реальном десктопе и телефоне: E2EE badge, звук, видео, NAT/TURN, 16 участников, выход/вход, удаление из группы, reload.

- [ ] **Step 5: Rollout**

- `livekit.enabled: false` по умолчанию;
- включить на dev, затем на проде после manual;
- federated groups остаются disabled;
- мониторить webhook/reconcile ошибки.

- [ ] **Step 6: Commit checkpoint**

```bash
git add deploy/livekit README.md docs
# commit only after explicit user permission
```

---

## Acceptance checklist

- [ ] 16 участников, аудио+видео, E2EE, без plaintext fallback. (cap и unit покрыты; нагрузочный прогон — manual)
- [x] Карточка в истории и sticky banner; chat-list badge без unread.
- [x] Push без рингтона; 1-1 ringtone не изменён.
- [x] Join/leave/rekey и removed member — e2e на реальном LiveKit, rekey-stale в unit.
- [ ] Reload и network drop на реальном устройстве — manual.
- [x] LiveKit webhooks + reconcile; нет вечных active.
- [x] Локальные группы — можно; federated — disabled.
- [x] Full-screen UI, minimize, mute/camera/leave, video cap.
- [x] `go test -race`, vitest, e2e, lint.
- [ ] Manual desktop+mobile pass.
- [x] Spec and wiki updated.
