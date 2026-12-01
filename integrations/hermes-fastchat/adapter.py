"""Fast Chat platform adapter for Hermes Agent.

Hermes plugins are Python, so this adapter uses the Fast Chat Python Bot SDK
directly. It implements long polling and maps Fast Chat bot updates to
Hermes MessageEvent objects.
"""

from __future__ import annotations

import asyncio
import contextlib
import contextvars
import datetime
import hashlib
import ipaddress
import json
import logging
import mimetypes
import os
import socket
import sys
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Optional
from urllib.parse import urlparse
from urllib.request import HTTPRedirectHandler, build_opener

# Load the bot SDK straight from the checkout. The plugin directory is
# symlinked into ~/.hermes/plugins, so __file__.resolve() points back into the
# repository and sdk/python stays the single source of truth: edits are live
# and a Hermes dependency rebuild cannot remove the package. The guard keeps
# pip-installed copies (or a copied plugin tree) on the normal import path.
_SDK_PATH = Path(__file__).resolve().parents[2] / "sdk" / "python"
if not (_SDK_PATH / "fastchat_bot").is_dir():
    # ``hermes plugins doctor`` copies the plugin to a temporary directory, so
    # the checkout-relative path stops resolving there. FASTCHAT_SDK_PATH lets
    # the probe point at sdk/python explicitly.
    _override = os.environ.get("FASTCHAT_SDK_PATH", "").strip()
    if _override:
        _SDK_PATH = Path(_override).expanduser()
if (_SDK_PATH / "fastchat_bot").is_dir() and str(_SDK_PATH) not in sys.path:
    sys.path.insert(0, str(_SDK_PATH))

from fastchat_bot import BotClient, BotMessage
from gateway.config import Platform, PlatformConfig
from gateway.platforms.base import BasePlatformAdapter, SendResult
from gateway.platforms.event import MessageEvent, MessageType

try:  # pragma: no cover - Hermes >= 0.7 exposes scoped profile secrets.
    from gateway.platforms._shared import extra_or_secret as _extra_or_secret
except Exception:  # noqa: BLE001 - the import is optional on older Hermes
    _extra_or_secret = None

try:  # pragma: no cover - the module only exists inside a Hermes install.
    from hermes_constants import get_hermes_home as _get_hermes_home
except Exception:  # noqa: BLE001 - the import is optional outside Hermes
    _get_hermes_home = None

logger = logging.getLogger(__name__)

DEFAULT_BASE_URL = "http://localhost:8080"


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_NO_REDIRECT_OPENER = build_opener(_NoRedirect)

# chat_id -> (bot token, base URL, bot id, last seen). The model only chooses
# a chat; credentials never travel through tool arguments. The registry is
# bounded and entries expire so a long-lived process cannot grow it without
# limit.
_CHAT_CREDENTIALS: dict[str, tuple[str, str, str, float]] = {}
_CHAT_CREDENTIALS_LOCK = threading.Lock()
_CHAT_CREDENTIALS_TTL_SECONDS = 24 * 60 * 60
_CHAT_CREDENTIALS_MAX = 256
# The chat whose message is currently being processed. A tool call must not
# target another chat just because its id appeared in a prompt.
_CURRENT_CHAT: contextvars.ContextVar[str] = contextvars.ContextVar(
    "fastchat_current_chat", default=""
)


def _remember_chat_credentials(
    chat_id: str, token: str, base_url: str, bot_id: str
) -> None:
    now = time.monotonic()
    with _CHAT_CREDENTIALS_LOCK:
        _CHAT_CREDENTIALS[chat_id] = (token, base_url, bot_id, now)
        if len(_CHAT_CREDENTIALS) > _CHAT_CREDENTIALS_MAX:
            oldest = sorted(
                _CHAT_CREDENTIALS.items(), key=lambda item: item[1][3]
            )[: len(_CHAT_CREDENTIALS) - _CHAT_CREDENTIALS_MAX]
            for stale_id, _ in oldest:
                _CHAT_CREDENTIALS.pop(stale_id, None)


def _forget_chat_credentials(bot_id: str) -> None:
    if not bot_id:
        return
    with _CHAT_CREDENTIALS_LOCK:
        stale = [
            chat_id
            for chat_id, entry in _CHAT_CREDENTIALS.items()
            if entry[2] == bot_id
        ]
        for chat_id in stale:
            _CHAT_CREDENTIALS.pop(chat_id, None)


def _chat_credentials(chat_id: str) -> Optional[tuple[str, str]]:
    with _CHAT_CREDENTIALS_LOCK:
        entry = _CHAT_CREDENTIALS.get(chat_id)
        if entry is None:
            return None
        if time.monotonic() - entry[3] > _CHAT_CREDENTIALS_TTL_SECONDS:
            _CHAT_CREDENTIALS.pop(chat_id, None)
            return None
        return entry[0], entry[1]


def _only_known_chat() -> str:
    with _CHAT_CREDENTIALS_LOCK:
        if len(_CHAT_CREDENTIALS) == 1:
            return next(iter(_CHAT_CREDENTIALS))
    return ""


def _env_or_extra(
    config: PlatformConfig, env: str, key: str, default: str = ""
) -> str:
    extra = getattr(config, "extra", {}) or {}
    typed = getattr(config, "token", "") if key == "token" else ""
    if _extra_or_secret is not None:
        try:
            scoped = _extra_or_secret(extra, key, env)
            if scoped:
                return str(scoped)
        except Exception:  # noqa: BLE001 - a missing scoped secret must not break auth
            logger.debug("scoped secret lookup failed", exc_info=True)
    return (
        str(extra.get(key, "") or "")
        or str(typed or "")
        or os.getenv(env)
        or default
    )


class FastChatAdapter(BasePlatformAdapter):
    """Hermes gateway adapter backed by the Fast Chat Python Bot SDK."""

    def __init__(self, config: PlatformConfig):
        super().__init__(config=config, platform=Platform("fastchat"))
        self._token = _env_or_extra(config, "FASTCHAT_BOT_TOKEN", "token")
        self._base_url = _env_or_extra(
            config, "FASTCHAT_BOT_BASE_URL", "base_url", DEFAULT_BASE_URL
        ).rstrip("/")
        self._display_name = _env_or_extra(
            config, "FASTCHAT_BOT_DISPLAY_NAME", "display_name"
        ).strip()
        self._client: Optional[BotClient] = None
        self._poll_task: Optional[asyncio.Task] = None
        self._stop = asyncio.Event()
        self._temp_files: list[str] = []
        self._offset = 0
        self._dispatch_failures = 0
        self._bot_id = ""
        self._offset_file: Optional[Path] = None

    @property
    def name(self) -> str:
        return "Fast Chat"

    async def connect(self, *, is_reconnect: bool = False) -> bool:
        if not self._token:
            self._set_fatal_error(
                "config_missing",
                "FASTCHAT_BOT_TOKEN is not configured",
                retryable=False,
            )
            return False
        try:
            client = BotClient(self._token, self._base_url)
            me = await asyncio.to_thread(client.get_me)
            self._bot_id = me.id
            if me.encryption_mode == "e2ee":
                self._set_fatal_error(
                    "e2ee_unsupported",
                    "Fast Chat bot is in E2EE mode, but this adapter has no bot key",
                    retryable=False,
                )
                return False
        except Exception as exc:  # noqa: BLE001 - remote API
            self._set_fatal_error(
                "connection_failed", str(exc), retryable=True
            )
            return False

        await self._apply_display_name(client, me.display_name)

        self._offset = self._load_offset()
        # Token rotation must not leave credentials of the old bot in the
        # process-wide tool registry.
        _forget_chat_credentials(self._bot_id)

        # connect() can run again after a reconnect without disconnect():
        # stop the previous poller first, or two loops consume updates in
        # parallel and race the offset.
        await self._stop_poll_task()

        self._client = client
        self._stop.clear()
        self._poll_task = asyncio.create_task(self._poll_loop())
        self._mark_connected()
        logger.info("Fast Chat connected to %s", self._base_url)
        return True

    async def _apply_display_name(self, client: BotClient, current: str) -> None:
        """Rename the bot to the configured display name, best effort.

        A failed rename must not break the connection: the bot still works
        under its previous name, and the next connect retries the update.
        """
        if not self._display_name or self._display_name == current:
            return
        try:
            await asyncio.to_thread(client.set_display_name, self._display_name)
        except Exception as exc:  # noqa: BLE001 - rename must not block the bot
            logger.warning("Fast Chat display name update failed: %s", exc)
            return
        logger.info("Fast Chat display name set to %s", self._display_name)

    async def _stop_poll_task(self) -> None:
        if self._poll_task is None:
            return
        self._poll_task.cancel()
        # CancelledError derives from BaseException on modern Python, so it
        # needs to be listed explicitly; any other exception is equally
        # expected while the poller is shutting down.
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await self._poll_task
        self._poll_task = None

    async def disconnect(self) -> None:
        self._stop.set()
        await self._stop_poll_task()
        _forget_chat_credentials(self._bot_id)
        self._client = None
        for path in self._temp_files:
            with contextlib.suppress(OSError):
                os.unlink(path)
        self._temp_files.clear()
        self._mark_disconnected()

    async def send(
        self,
        chat_id: str,
        content: str,
        reply_to: Optional[str] = None,
        metadata: Optional[dict[str, Any]] = None,
    ) -> SendResult:
        if self._client is None:
            return SendResult(success=False, error="Fast Chat is not connected")
        try:
            message = await asyncio.to_thread(
                self._client.send_message, chat_id, str(content)
            )
        except Exception as exc:  # noqa: BLE001 - transport failure
            return SendResult(success=False, error=str(exc))
        return SendResult(
            success=True,
            message_id=message.message_id or uuid.uuid4().hex,
        )

    async def send_document(
        self,
        chat_id: str,
        file_path: str,
        caption: Optional[str] = None,
        file_name: Optional[str] = None,
        reply_to: Optional[str] = None,
        **kwargs,
    ) -> SendResult:
        if self._client is None:
            return SendResult(success=False, error="Fast Chat is not connected")
        path = Path(file_path)
        try:
            if path.stat().st_size > 50 * 1024 * 1024:
                return SendResult(success=False, error="file is too large")
            data = await asyncio.to_thread(path.read_bytes)
            uploaded = await asyncio.to_thread(
                self._client.upload_file,
                data,
                file_name or path.name,
                mimetypes.guess_type(path.name)[0] or "application/octet-stream",
            )
            message = await asyncio.to_thread(
                self._client.send_file, chat_id, uploaded.id, caption
            )
        except Exception as exc:  # noqa: BLE001 - local/remote media failure
            return SendResult(success=False, error=str(exc))
        return SendResult(success=True, message_id=message.message_id)

    async def send_image_file(
        self,
        chat_id: str,
        image_path: str,
        caption: Optional[str] = None,
        reply_to: Optional[str] = None,
        **kwargs,
    ) -> SendResult:
        return await self.send_document(
            chat_id, image_path, caption=caption, reply_to=reply_to, **kwargs
        )

    async def send_image(
        self,
        chat_id: str,
        image_url: str,
        caption: Optional[str] = None,
        reply_to: Optional[str] = None,
        metadata: Optional[dict[str, Any]] = None,
    ) -> SendResult:
        parsed = urlparse(image_url)
        if parsed.scheme not in {"http", "https"}:
            return SendResult(success=False, error="only http(s) images are supported")
        if self._client is None:
            return SendResult(success=False, error="Fast Chat is not connected")
        try:
            if not await asyncio.to_thread(_is_safe_public_url, image_url):
                return SendResult(success=False, error="image URL is not publicly routable")

            def _fetch() -> bytes:
                with _NO_REDIRECT_OPENER.open(image_url, timeout=30) as response:
                    data = response.read(50 * 1024 * 1024 + 1)
                    if len(data) > 50 * 1024 * 1024:
                        raise ValueError("image is too large")
                    return data

            data = await asyncio.to_thread(_fetch)
            name = Path(parsed.path).name or "image"
            uploaded = await asyncio.to_thread(
                self._client.upload_file,
                data,
                name,
                mimetypes.guess_type(name)[0] or "application/octet-stream",
            )
            message = await asyncio.to_thread(
                self._client.send_file, chat_id, uploaded.id, caption
            )
        except Exception as exc:  # noqa: BLE001 - remote image failure
            return SendResult(success=False, error=str(exc))
        return SendResult(success=True, message_id=message.message_id)

    async def send_voice(
        self,
        chat_id: str,
        audio_path: str,
        caption: Optional[str] = None,
        reply_to: Optional[str] = None,
        **kwargs,
    ) -> SendResult:
        return await self.send_document(
            chat_id, audio_path, caption=caption, reply_to=reply_to, **kwargs
        )

    async def send_video(
        self,
        chat_id: str,
        video_path: str,
        caption: Optional[str] = None,
        reply_to: Optional[str] = None,
        **kwargs,
    ) -> SendResult:
        return await self.send_document(
            chat_id, video_path, caption=caption, reply_to=reply_to, **kwargs
        )

    async def send_location(
        self, chat_id: str, latitude: float, longitude: float
    ) -> SendResult:
        if self._client is None:
            return SendResult(success=False, error="Fast Chat is not connected")
        try:
            message = await asyncio.to_thread(
                self._client.send_location, chat_id, latitude, longitude
            )
        except Exception as exc:  # noqa: BLE001 - remote API
            return SendResult(success=False, error=str(exc))
        return SendResult(success=True, message_id=message.message_id)

    async def send_typing(self, chat_id: str, metadata=None) -> None:
        if self._client is None:
            return
        try:
            await asyncio.to_thread(self._client.send_chat_action, chat_id)
        except Exception:  # noqa: BLE001 - typing is best-effort
            return

    async def get_chat_info(self, chat_id: str) -> dict[str, Any]:
        if self._client is None:
            return {"name": chat_id, "type": "dm"}
        try:
            chat = await asyncio.to_thread(self._client.get_chat, chat_id)
        except Exception:  # noqa: BLE001 - chat info is optional
            return {"name": chat_id, "type": "dm"}
        return {
            "name": chat.display_name or chat.username or chat_id,
            "type": "dm",
        }

    def _offset_path(self) -> Path:
        home = (
            Path(_get_hermes_home())
            if _get_hermes_home is not None
            else Path(os.getenv("HERMES_HOME") or (Path.home() / ".hermes"))
        )
        digest = hashlib.sha256(
            f"{self._base_url}\0{self._bot_id}".encode()
        ).hexdigest()[:20]
        return home / "fastchat" / f"offset-{digest}"

    def _load_offset(self) -> int:
        if self._offset_file is None:
            self._offset_file = self._offset_path()
        try:
            return int(self._offset_file.read_text().strip())
        except (OSError, ValueError):
            return 0

    def _save_offset(self) -> None:
        if self._offset_file is None:
            return
        try:
            self._offset_file.parent.mkdir(parents=True, exist_ok=True)
            tmp = self._offset_file.with_suffix(".tmp")
            tmp.write_text(str(self._offset))
            tmp.replace(self._offset_file)
        except OSError:
            return

    async def _poll_loop(self) -> None:
        client = self._client
        if client is None:
            return
        while not self._stop.is_set():
            try:
                updates = await asyncio.to_thread(
                    client.get_updates, self._offset, 100, 25
                )
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001 - polling must survive transient failures
                logger.warning("Fast Chat polling failed: %s", exc)
                await asyncio.sleep(5)
                continue
            for update in updates:
                if update.message is not None:
                    try:
                        await self._dispatch_message(update.message)
                    except Exception as exc:  # noqa: BLE001 - keep polling
                        logger.warning("Fast Chat dispatch failed: %s", exc)
                        self._dispatch_failures += 1
                        if self._dispatch_failures < 3:
                            await asyncio.sleep(1)
                            continue
                        logger.error("dropping poison Fast Chat update")
                        self._dispatch_failures = 0
                    else:
                        self._dispatch_failures = 0
                self._offset = max(self._offset, update.update_id + 1)
                await asyncio.to_thread(self._save_offset)

    async def _dispatch_message(self, message: BotMessage) -> None:
        _remember_chat_credentials(
            message.chat_id, self._token, self._base_url, self._bot_id or ""
        )
        _CURRENT_CHAT.set(message.chat_id)
        if self._message_handler is None:
            return
        if message.undecryptable or message.encrypted:
            logger.warning("Fast Chat encrypted message cannot be handled; dropping it")
            return
        parts = [message.text]
        media_urls: list[str] = []
        media_types: list[str] = []
        for file in message.files:
            parts.append(f"[file: {file.original_name or file.id}]")
            try:
                data = await asyncio.to_thread(
                    self._client.download_file,
                    file.id,
                    max_bytes=50 * 1024 * 1024,
                )
                suffix = Path(file.original_name or "").suffix or ".bin"
                fd, path = tempfile.mkstemp(prefix="fastchat-", suffix=suffix)
                with os.fdopen(fd, "wb") as handle:
                    handle.write(data)
                self._temp_files.append(path)
                media_urls.append(path)
                media_types.append(file.mime_type or "application/octet-stream")
            except Exception as exc:  # noqa: BLE001 - attachment is best-effort
                logger.warning("Fast Chat attachment download failed: %s", exc)
        if message.location is not None:
            parts.append(
                f"[location: {message.location.lat},{message.location.lng}]"
            )
        text = "\n".join(part for part in parts if part)
        source = self.build_source(
            chat_id=message.chat_id,
            chat_name=message.chat_id,
            chat_type="dm",
            user_id=message.from_user.id,
            user_name=message.from_user.display_name
            or message.from_user.username
            or message.from_user.id,
        )
        if media_types:
            first = media_types[0]
            if first.startswith("image/"):
                message_type = MessageType.PHOTO
            elif first.startswith("video/"):
                message_type = MessageType.VIDEO
            elif first.startswith("audio/"):
                message_type = MessageType.AUDIO
            else:
                message_type = MessageType.DOCUMENT
        elif message.location is not None:
            message_type = MessageType.LOCATION
        else:
            message_type = MessageType.TEXT
        await self.handle_message(
            MessageEvent(
                text=text,
                message_type=message_type,
                user_id=message.from_user.id,
                user_name=message.from_user.display_name
                or message.from_user.username
                or message.from_user.id,
                source=source,
                raw_message=message,
                message_id=message.message_id or uuid.uuid4().hex,
                media_urls=media_urls,
                media_types=media_types,
                media_text_inlined=[False] * len(media_urls),
                timestamp=datetime.datetime.now(datetime.timezone.utc),
            )
        )

def _is_safe_public_url(url: str) -> bool:
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        return False
    try:
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        addresses = socket.getaddrinfo(parsed.hostname, port)
    except (OSError, ValueError):
        return False
    for address in addresses:
        try:
            ip = ipaddress.ip_address(address[4][0])
        except ValueError:
            return False
        if not ip.is_global or ip.is_multicast:
            return False
    return True


def check_requirements() -> bool:
    # Hermes calls this before it has the configured PlatformConfig. The
    # config-only path is checked by validate_config instead.
    return True


def validate_config(config: PlatformConfig) -> bool:
    return bool(_env_or_extra(config, "FASTCHAT_BOT_TOKEN", "token"))


def _env_enablement() -> Optional[dict[str, Any]]:
    token = os.getenv("FASTCHAT_BOT_TOKEN", "").strip()
    if not token:
        return None
    extra: dict[str, Any] = {"token": token}
    base_url = os.getenv("FASTCHAT_BOT_BASE_URL", "").strip()
    if base_url:
        extra["base_url"] = base_url.rstrip("/")
    return extra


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
    token, base_url = credentials
    try:
        client = BotClient(token, base_url)
        message = await asyncio.to_thread(
            client.send_location,
            chat_id,
            float(args["latitude"]),
            float(args["longitude"]),
        )
        return json.dumps({"ok": True, "message_id": message.message_id})
    except Exception as exc:  # noqa: BLE001 - tool contract returns errors
        return json.dumps({"ok": False, "error": str(exc)})


def register(ctx) -> None:
    ctx.register_tool(
        name="fastchat_send_location",
        toolset="fastchat",
        schema={
            "name": "fastchat_send_location",
            "description": (
                "Send a geographic location to the current Fast Chat chat. "
                "Use chat_id from the message source."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "chat_id": {"type": "string"},
                    "latitude": {"type": "number"},
                    "longitude": {"type": "number"},
                },
                "required": ["chat_id", "latitude", "longitude"],
            },
        },
        handler=_send_location_tool,
    )
    ctx.register_platform(
        name="fastchat",
        label="Fast Chat",
        adapter_factory=FastChatAdapter,
        check_fn=check_requirements,
        validate_config=validate_config,
        required_env=["FASTCHAT_BOT_TOKEN"],
        env_enablement_fn=_env_enablement,
        allowed_users_env="FASTCHAT_ALLOWED_USERS",
        allow_all_env="FASTCHAT_ALLOW_ALL_USERS",
        max_message_length=4096,
        emoji="💬",
        allow_update_command=True,
        platform_hint=(
            "You are chatting through Fast Chat. Messages are plain text; "
            "the platform does not render Markdown tables or HTML. "
            "Files and locations are shown as text annotations."
        ),
    )
