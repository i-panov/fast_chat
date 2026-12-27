# Fast Chat plugin for Hermes Agent

Connects a Hermes Agent to a Fast Chat bot. Hermes plugins are Python, so the
plugin uses the standalone Python Bot SDK from `sdk/python`; no Node bridge is
required.

## Install the plugin

The adapter imports `fastchat_bot` straight from this checkout's `sdk/python`:
it resolves the path from its own `__file__` when the plugin is loaded through
a symlink. There is no separate SDK install, edits in the repository are live,
and a Hermes dependency rebuild cannot drop the package.

`plugin.yaml` declares `python_runtime: external`, so Hermes PM leaves the
plugin's Python dependencies alone (the SDK is not published on PyPI). PyNaCl,
the SDK's only third-party dependency, is already part of the Hermes runtime.

Symlink the plugin directory into Hermes (this is a supported development
layout: `hermes plugins remove` deletes only the link, never the checkout):

```bash
mkdir -p ~/.hermes/plugins
ln -s "$PWD/integrations/hermes-fastchat" ~/.hermes/plugins/fastchat
hermes plugins validate ~/.hermes/plugins/fastchat
hermes plugins enable fastchat
```

Restart the gateway after changing `adapter.py` or `plugin.yaml`; Python caches
loaded modules in the running process.

`hermes plugins doctor` copies the plugin into a temporary directory before
loading it, so the checkout-relative SDK path no longer resolves there. Point
the probe at the checkout explicitly:

```bash
FASTCHAT_SDK_PATH="$PWD/sdk/python" hermes plugins doctor ~/.hermes/plugins/fastchat
```

If the checkout is not present, the adapter falls back to a normally installed
`fastchat_bot` package.

## Create a bot

In Fast Chat, open `@root_bot` and send `/newbot`, or use
**Account → Bots**. Copy the `fcb_...` token.

## Configure

```bash
export FASTCHAT_BOT_TOKEN="fcb_..."
export FASTCHAT_BOT_BASE_URL="https://chat.example.com"
export FASTCHAT_BOT_DISPLAY_NAME="Hermes"
export FASTCHAT_BOT_E2EE=true
```

`FASTCHAT_BOT_DISPLAY_NAME` is optional. When set, the adapter renames the bot
on connect if the configured name differs from `getMe().display_name`. Renaming
is a configuration change, not a runtime command: edit the value, then restart
the gateway. A failed rename is logged as a warning and does not prevent the
bot from connecting.

`FASTCHAT_BOT_E2EE` is `true` by default. On the first connect to a
server-mode bot the adapter generates a key pair, stores the private half under
`~/.hermes/fastchat/keys/` (mode 0600, directory 0700), and enables E2EE for the
bot. Set it to `false` to keep the old plaintext server mode; an E2EE bot is
never downgraded automatically.

Or in `~/.hermes/config.yaml`:

```yaml
gateway:
  platforms:
    fastchat:
      enabled: true
      extra:
        token: "fcb_..."
        base_url: "https://chat.example.com"
        display_name: "Hermes"
        e2ee: true
```

`FASTCHAT_BOT_BASE_URL` must use `https://` for any non-loopback host; plain
`http://` is accepted only for loopback (`localhost`, `127.0.0.1`, `::1`).

Optional access control:

```bash
export FASTCHAT_ALLOW_ALL_USERS=false
export FASTCHAT_ALLOWED_USERS="alice:example.com,bob:example.com"
```

The user ID is the Fast Chat ID, e.g. `alice:chat.example.com`.

Authorization is fail-closed: if Hermes does not expose
`_is_sender_authorized`, messages and approval buttons are rejected. Unauthorized
senders are dropped before credentials are recorded or attachments downloaded.
Incoming attachments are capped (50 MiB per file, 200 MiB total temp quota,
1 hour TTL) and temporary files created by a failed dispatch are removed before
retry. Messages dated more than 5 minutes in the past are treated as stale
backlog and dropped.

## E2EE and key backup

E2EE is enabled by default. The bot's private keys live in
`fastchat/keys/<digest>.json` under the resolved Hermes home (`~/.hermes` by
default; `HERMES_HOME` and profile-specific homes are respected). The file is
created with mode 0600 and the directory with 0700. Back it up if you want to
keep this bot chat's
encrypted history: the Fast Chat server refuses a fresh identity for a bot that
is already E2EE, so a lost file stops this particular chat with
`e2ee_key_missing`. It does **not** erase Hermes's memory or the agent's context:
Hermes can continue in a new Fast Chat bot and a new chat. The old chat remains
unreadable.

Enabling E2EE is a one-way change for the bot: messages sent after the switch
are encrypted, while the old plaintext history stays plaintext. The server
stores ciphertext, but Hermes runs on your machine and decrypts the message
before handing it to the model. E2EE protects storage, backups and transport,
not the operator of the bot.

**Upgrade note:** with the default `true`, every existing server-mode bot is
migrated on the next connect. This is irreversible; set
`FASTCHAT_BOT_E2EE=false` before the first start if the same bot token is also
used by an older client or integration that does not support E2EE.

An E2EE bot can reply only after it has received a message from that chat; the
SDK needs the recipient device key. Hermes normally answers an incoming message,
so this matches the gateway flow, but a proactive send to a chat that never
wrote first will fail. The same applies after every gateway restart until a new
incoming message repopulates the in-memory chat-user map.

Start the gateway:

```bash
hermes gateway
```

## What works

- long polling through the Fast Chat Bot API;
- text messages in both directions;
- typing indicators (`send_chat_action`);
- chat lookup;
- dangerous-command approvals as inline buttons, with the same
  `once` / `session` / `always` / `deny` choices as the text flow; the card
  uses Fast Chat's full 10000-rune message budget so commands are not cut with
  `...`, and longer outgoing text is split into multiple messages;
- optional rename on connect from `FASTCHAT_BOT_DISPLAY_NAME`;
- incoming files are downloaded to temporary local paths and exposed to Hermes
  as `media_urls` / `media_types`; image/video/audio/document message types are
  preserved; encrypted attachments are decrypted with the per-file key from the
  E2EE message before they reach Hermes;
- incoming locations are passed as `MessageType.LOCATION` with the coordinates
  in the text;
- outgoing files, images, voice and video are uploaded through the Fast Chat
  Bot API and sent as file messages;
- `fastchat_send_location` tool lets the agent send latitude/longitude; it
  uses the adapter's env credentials and never accepts token/base URL from the model.
  The tool only targets the chat whose message is currently being processed
  (or an unexpired single known chat); a `chat_id` from another conversation is
  rejected. The credential registry is populated only for authorized senders,
  is process-wide, bounded and entries expire after 24 h;
- `/help` and slash commands work through the normal Hermes gateway flow.

The adapter uses `asyncio.to_thread` around the Python Bot SDK, so it does not
block the gateway event loop during long polling or file upload.

## Limitations

- E2EE private keys are stored only on this machine. Losing
  `~/.hermes/fastchat/keys/` loses this bot chat's encrypted history, because
  the server refuses a new identity for the same bot; Hermes memory is separate,
  so the agent can continue in a new bot chat. Back the directory up if the old
  chat matters.
- E2EE replies require a prior incoming message from the chat, because the SDK
  needs the recipient's device key. Proactive sends to a chat that never wrote
  first fail.
- Outgoing locations are available through the `fastchat_send_location` tool
  rather than the generic `send_message` tool.
- Incoming files are stored in temporary files with a size/TTL quota and are
  removed on disconnect; outgoing image URLs are resolved once and the
  connection is pinned to that public IP with a 50 MiB download cap.
- Hermes renders Markdown; Fast Chat bot chats are plain text, so platform_hint
  tells the model to keep formatting simple.
- Approval buttons stay valid for the Hermes approval window
  (`approvals.timeout`). After a press the card is edited with the result and
  its keyboard is removed; an expired tap gets an `Approval expired` answer.
  If a command is longer than one Fast Chat message, Hermes sends the full
  command in a separate message before the card and the card keeps the
  approve/deny buttons limited to the safe choice set.
- After updating this plugin, validate and restart the gateway; otherwise a
  running Hermes process keeps the old adapter and may still show the manual
  `/approve` fallback instead of inline buttons:

  ```bash
  hermes plugins validate ~/.hermes/plugins/fastchat
  # restart the running `hermes gateway` process
  ```
