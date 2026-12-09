"""Hermes tool handlers backed by the Fast Chat Bot SDK."""

from __future__ import annotations

import asyncio
import json
from typing import Any

try:
    from ._sdk import _SDK_PATH
except ImportError:  # pragma: no cover - top-level loading (py-modules = ["adapter"])
    from _sdk import _SDK_PATH  # noqa: F401 - imported for the sys.path side effect

from fastchat_bot import BotClient

try:
    from .storage import (
        _CURRENT_CHAT,
        _chat_credentials,
        _load_bot_keys,
        _only_known_chat,
    )
except ImportError:  # pragma: no cover - top-level loading (py-modules = ["adapter"])
    from storage import (
        _CURRENT_CHAT,
        _chat_credentials,
        _load_bot_keys,
        _only_known_chat,
    )


async def _send_location_tool(args: dict[str, Any], **kwargs) -> str:
    requested = str(args.get("chat_id", "")).strip()
    chat_id = _CURRENT_CHAT.get() or _only_known_chat()
    if not chat_id:
        return json.dumps(
            {"ok": False, "error": "Fast Chat chat is not connected"}
        )
    if requested and requested != chat_id:
        return json.dumps(
            {"ok": False, "error": "location target is not the active chat"}
        )
    credentials = _chat_credentials(chat_id)
    if credentials is None:
        return json.dumps({"ok": False, "error": "Fast Chat chat is not connected"})
    token, base_url, bot_id, user_id = credentials
    keys = _load_bot_keys(bot_id) if bot_id else None
    try:
        client = BotClient(
            token,
            base_url,
            encryption_key=keys[0] if keys is not None else None,
            identity_key=keys[1] if keys is not None else None,
        )
        if keys is not None and user_id:
            # The tool runs outside the update loop; seed the recipient so the
            # E2EE send path can fetch the user's device key.
            client._chat_users[chat_id] = user_id
        message = await asyncio.to_thread(
            client.send_location,
            chat_id,
            float(args["latitude"]),
            float(args["longitude"]),
        )
        return json.dumps({"ok": True, "message_id": message.message_id})
    except Exception as exc:  # noqa: BLE001 - tool contract returns errors
        return json.dumps({"ok": False, "error": str(exc)})
