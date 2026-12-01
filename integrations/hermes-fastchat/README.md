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
```

`FASTCHAT_BOT_DISPLAY_NAME` is optional. When set, the adapter renames the bot
on connect if the configured name differs from `getMe().display_name`. Renaming
is a configuration change, not a runtime command: edit the value, then restart
the gateway. A failed rename is logged as a warning and does not prevent the
bot from connecting.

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
```

Optional access control:

```bash
export FASTCHAT_ALLOW_ALL_USERS=false
export FASTCHAT_ALLOWED_USERS="alice:example.com,bob:example.com"
```

The user ID is the Fast Chat ID, e.g. `alice:chat.example.com`.

Start the gateway:

```bash
hermes gateway
```

## What works

- long polling through the Fast Chat Bot API;
- text messages in both directions;
- typing indicators (`send_chat_action`);
- chat lookup;
- optional rename on connect from `FASTCHAT_BOT_DISPLAY_NAME`;
- incoming files are downloaded to temporary local paths and exposed to Hermes
  as `media_urls` / `media_types`; image/video/audio/document message types are
  preserved;
- incoming locations are passed as `MessageType.LOCATION` with the coordinates
  in the text;
- outgoing files, images, voice and video are uploaded through the Fast Chat
  Bot API and sent as file messages;
- `fastchat_send_location` tool lets the agent send latitude/longitude; it
  uses the adapter's env credentials and never accepts token/base URL from the model.
  The tool only targets the chat whose message is currently being processed
  (or the only known chat); a `chat_id` from another conversation is rejected.
  The credential registry is process-wide, bounded and entries expire after 24 h;
- `/help` and slash commands work through the normal Hermes gateway flow.

The adapter uses `asyncio.to_thread` around the Python Bot SDK, so it does not
block the gateway event loop during long polling or file upload.

## Limitations

- The Python SDK supports E2EE, but this Hermes adapter does not configure a
  saved bot key yet. An E2EE bot is rejected at connect instead of passing
  ciphertext to the model.
- Outgoing locations are available through the `fastchat_send_location` tool
  rather than the generic `send_message` tool.
- Incoming files are kept in temporary files for the adapter lifetime; they are
  removed on disconnect.
- Hermes renders Markdown; Fast Chat bot chats are plain text, so platform_hint
  tells the model to keep formatting simple.
