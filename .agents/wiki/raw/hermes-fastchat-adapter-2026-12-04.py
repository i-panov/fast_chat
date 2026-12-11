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

from fastchat_bot import (
    BotAPIError,
    BotCallbackQuery,
    BotClient,
    BotMessage,
    EncryptionKeyPair,
    decrypt_file_bytes,
    generate_key_pair,
)
from fastchat_bot.crypto import generate_signing_key_pair
from gateway.config import Platform, PlatformConfig
from gateway.platforms.base import (
    BasePlatformAdapter,
    ExecApprovalPrompt,
    SendResult,
)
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
_CHAT_CREDENTIALS: dict[str, tuple[str, str, str, str, float]] = {}
_CHAT_CREDENTIALS_LOCK = threading.Lock()
_CHAT_CREDENTIALS_TTL_SECONDS = 24 * 60 * 60
_CHAT_CREDENTIALS_MAX = 256
# The chat whose message is currently being processed. A tool call must not
# target another chat just because its id appeared in a prompt.
_CURRENT_CHAT: contextvars.ContextVar[str] = contextvars.ContextVar(
    "fastchat_current_chat", default=""
)

_APPROVAL_PREFIX = "ea"
_APPROVAL_MAX_PENDING = 64
_APPROVAL_TEXTS = {
    "en": {
        "once": "Approved for this request",
        "session": "Approved for this session",
        "always": "Approved permanently",
        "deny": "Denied",
        "expired": "Approval expired",
        "invalid": "Invalid approval action",
        "wrong_card": "Approval belongs to another chat or message",
        "forbidden": "Not allowed to approve",
        "failed": "Approval failed",
    },
    "ru": {
        "once": "Одобрено для этого запроса",
        "session": "Одобрено для этой сессии",
        "always": "Одобрено навсегда",
        "deny": "Отклонено",
        "expired": "Срок подтверждения истёк",
        "invalid": "Неизвестное действие подтверждения",
        "wrong_card": "Подтверждение относится к другому чату или сообщению",
        "forbidden": "Недостаточно прав для подтверждения",
        "failed": "Не удалось применить подтверждение",  # noqa: RUF001 - Russian UI text
    },
}


def _approval_language() -> str:
    try:
        from agent.i18n import get_language

        return str(get_language() or "en").lower()
    except Exception:  # noqa: BLE001 - Hermes may expose a different i18n surface
        return "en"


def _approval_text(key: str) -> str:
    language = _approval_language()
    table = _APPROVAL_TEXTS["ru" if language.startswith("ru") else "en"]
    return table.get(key, _APPROVAL_TEXTS["en"].get(key, key))


def _approval_result_text(choice: str, count: int) -> str:
    return _approval_text("expired" if not count else choice)


class _PendingApproval:
    __slots__ = (
        "chat_id",
        "choices",
        "message_id",
        "request_id",
        "session_key",
        "text",
    )

    def __init__(
        self,
        *,
        chat_id: str,
        choices: tuple[str, ...],
        message_id: str,
        session_key: str,
        request_id: Optional[str],
        text: str,
    ) -> None:
        self.chat_id = chat_id
        self.choices = choices
        self.message_id = message_id
        self.session_key = session_key
        self.request_id = request_id
        self.text = text


def _remember_chat_credentials(
    chat_id: str, token: str, base_url: str, bot_id: str, user_id: str
) -> None:
    now = time.monotonic()
    with _CHAT_CREDENTIALS_LOCK:
        _CHAT_CREDENTIALS[chat_id] = (token, base_url, bot_id, user_id, now)
        if len(_CHAT_CREDENTIALS) > _CHAT_CREDENTIALS_MAX:
            oldest = sorted(
                _CHAT_CREDENTIALS.items(), key=lambda item: item[1][4]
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


def _chat_credentials(chat_id: str) -> Optional[tuple[str, str, str, str]]:
    with _CHAT_CREDENTIALS_LOCK:
        entry = _CHAT_CREDENTIALS.get(chat_id)
        if entry is None:
            return None
        if time.monotonic() - entry[4] > _CHAT_CREDENTIALS_TTL_SECONDS:
            _CHAT_CREDENTIALS.pop(chat_id, None)
            return None
        return entry[0], entry[1], entry[2], entry[3]


def _only_known_chat() -> str:
    with _CHAT_CREDENTIALS_LOCK:
        if len(_CHAT_CREDENTIALS) == 1:
            return next(iter(_CHAT_CREDENTIALS))
    return ""


_HERMES_HOME_CACHE: Path | None = None
_HERMES_HOME_LOCK = threading.Lock()


def _hermes_home() -> Path:
    """Resolve the Hermes home once and never fall back to the process CWD."""
    global _HERMES_HOME_CACHE
    with _HERMES_HOME_LOCK:
        if _HERMES_HOME_CACHE is not None:
            return _HERMES_HOME_CACHE

        candidates = []
        if _get_hermes_home is not None:
            try:
                candidates.append(_get_hermes_home())
            except Exception:  # noqa: BLE001 - optional Hermes API
                logger.debug("Hermes home lookup failed", exc_info=True)
        candidates.append(os.environ.get("HERMES_HOME"))

        for raw in candidates:
            text = str(raw or "").strip()
            if not text:
                continue
            path = Path(text).expanduser()
            if path.is_absolute():
                _HERMES_HOME_CACHE = path
                return path

        _HERMES_HOME_CACHE = Path.home() / ".hermes"
        return _HERMES_HOME_CACHE


def _keys_path(bot_id: str) -> Path:
    digest = hashlib.sha256(bot_id.encode("utf-8")).hexdigest()[:20]
    return _hermes_home() / "fastchat" / "keys" / f"{digest}.json"


def _key_pair(value: Any) -> EncryptionKeyPair:
    if not isinstance(value, dict):
        raise ValueError("key pair is not an object")
    public_key = str(value.get("public_key") or "").strip()
    private_key = str(value.get("private_key") or "").strip()
    if not public_key or not private_key:
        raise ValueError("key pair is empty")
    return EncryptionKeyPair(public_key, private_key)


def _load_bot_keys(
    bot_id: str,
) -> tuple[EncryptionKeyPair, EncryptionKeyPair] | None:
    path = _keys_path(bot_id)
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict) or raw.get("bot_id") != bot_id:
            raise ValueError("key file belongs to another bot")
        encryption = _key_pair(raw.get("encryption"))
        identity = _key_pair(raw.get("identity"))
    except FileNotFoundError:
        return None
    except (OSError, ValueError, KeyError, TypeError) as exc:
        logger.warning("Fast Chat E2EE key file is unreadable: %s", exc)
        return None

    # A key copied from a backup may carry broader permissions; tighten it
    # before using it. The private key must not stay world-readable.
    with contextlib.suppress(OSError):
        if os.stat(path).st_mode & 0o077:
            os.chmod(path, 0o600)

    return encryption, identity


def _fsync_dir(path: Path) -> None:
    try:
        fd = os.open(path, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
    except OSError:
        return
    try:
        os.fsync(fd)
    except OSError:
        logger.warning("cannot fsync Fast Chat key directory %s", path)
    finally:
        os.close(fd)


def _save_bot_keys(
    bot_id: str,
    encryption_key: EncryptionKeyPair,
    identity_key: EncryptionKeyPair,
) -> Path:
    """Persist private keys before the server accepts the public halves.

    The file is the only copy: losing it means this bot chat's encrypted
    history is gone, and the server refuses a fresh identity for an E2EE bot.
    A hard link publishes the fully written and fsynced temp file without ever
    overwriting a key another process may have already activated.
    """
    path = _keys_path(bot_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    with contextlib.suppress(OSError):
        os.chmod(path.parent, 0o700)

    for stale in path.parent.glob(f".{path.name}.*.tmp"):
        with contextlib.suppress(OSError):
            if time.time() - stale.stat().st_mtime > 3600:
                stale.unlink()

    payload = {
        "bot_id": bot_id,
        "encryption": {
            "public_key": encryption_key.public_key,
            "private_key": encryption_key.private_key,
        },
        "identity": {
            "public_key": identity_key.public_key,
            "private_key": identity_key.private_key,
        },
    }
    tmp = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, indent=2)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.link(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise
    with contextlib.suppress(OSError):
        os.unlink(tmp)
    with contextlib.suppress(OSError):
        os.chmod(path, 0o600)
    _fsync_dir(path.parent)

    return path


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


def _bool_env_or_extra(
    config: PlatformConfig, env: str, key: str, default: bool
) -> bool:
    """Read a boolean without collapsing an explicit YAML false into the default.

    ``_env_or_extra`` uses truthiness for string fields; for the one-way E2EE
    migration that would turn ``e2ee: false`` into the default ``true`` and
    silently migrate the bot. Presence is therefore checked explicitly.
    """
    extra = getattr(config, "extra", {}) or {}
    if key in extra:
        value = extra[key]
        if isinstance(value, bool):
            return value
        text = str(value).strip().lower()
        if text:
            return text in {"true", "1", "yes", "on"}

    if _extra_or_secret is not None:
        try:
            scoped = _extra_or_secret(extra, key, env)
            if scoped is not None and str(scoped).strip() != "":
                return str(scoped).strip().lower() in {"true", "1", "yes", "on"}
        except Exception:  # noqa: BLE001 - optional scoped secret
            logger.debug("scoped boolean lookup failed", exc_info=True)

    raw = os.getenv(env)
    if raw is not None and raw.strip() != "":
        return raw.strip().lower() in {"true", "1", "yes", "on"}

    return default


class FastChatAdapter(BasePlatformAdapter):
    """Hermes gateway adapter backed by the Fast Chat Python Bot SDK."""

    MAX_MESSAGE_LENGTH = 4096
    _EA_CARD_CAP = MAX_MESSAGE_LENGTH
    _EA_REASON_BUDGET = 500

    def __init__(self, config: PlatformConfig):
        super().__init__(config=config, platform=Platform("fastchat"))
        self._token = _env_or_extra(config, "FASTCHAT_BOT_TOKEN", "token")
        self._base_url = _env_or_extra(
            config, "FASTCHAT_BOT_BASE_URL", "base_url", DEFAULT_BASE_URL
        ).rstrip("/")
        self._display_name = _env_or_extra(
            config, "FASTCHAT_BOT_DISPLAY_NAME", "display_name"
        ).strip()
        self._e2ee = _bool_env_or_extra(
            config, "FASTCHAT_BOT_E2EE", "e2ee", True
        )
        self._client: Optional[BotClient] = None
        self._poll_task: Optional[asyncio.Task] = None
        self._stop = asyncio.Event()
        self._temp_files: list[str] = []
        self._offset = 0
        self._dispatch_failures = 0
        self._bot_id = ""
        self._offset_file: Optional[Path] = None
        self._approval_prompts: dict[str, _PendingApproval] = {}
        self._approval_seq = 0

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
                # The server has the public half; without the stored private
                # half the bot cannot read anything and cannot mint a new
                # identity (the API returns 409 for a different key).
                keys = _load_bot_keys(me.id)
                if keys is None:
                    self._set_fatal_error(
                        "e2ee_key_missing",
                        "Fast Chat bot is E2EE but its local key file is missing; "
                        "restore ~/.hermes/fastchat/keys to keep this chat's history, "
                        "or create a new bot and continue in a new chat "
                        "(Hermes memory is independent of the chat)",
                        retryable=False,
                    )
                    return False
                client = BotClient(
                    self._token,
                    self._base_url,
                    encryption_key=keys[0],
                    identity_key=keys[1],
                )
                await asyncio.to_thread(client.get_me)
            elif self._e2ee:
                keys = _load_bot_keys(me.id)
                if keys is None:
                    encryption_key = generate_key_pair()
                    identity_key = generate_signing_key_pair()
                    try:
                        path = _save_bot_keys(me.id, encryption_key, identity_key)
                    except FileExistsError:
                        # Another process won the race. Use the keys it
                        # published instead of overwriting an identity the
                        # server may already have accepted.
                        keys = _load_bot_keys(me.id)
                        if keys is None:
                            self._set_fatal_error(
                                "e2ee_key_store_failed",
                                "another process created the Fast Chat E2EE key "
                                "file but it is unreadable; restore the backup",
                                retryable=False,
                            )
                            return False
                        logger.info("using the Fast Chat E2EE keys created by another process")
                    except OSError as exc:
                        self._set_fatal_error(
                            "e2ee_key_store_failed",
                            f"cannot store the Fast Chat E2EE keys: {exc}",
                            retryable=False,
                        )
                        return False
                    else:
                        logger.info("Fast Chat E2EE keys stored at %s", path)
                        keys = (encryption_key, identity_key)
                logger.warning(
                    "Enabling E2EE for Fast Chat bot %s; this is a one-way "
                    "migration and proactive sends fail until the chat writes again",
                    me.id,
                )
                try:
                    await asyncio.to_thread(
                        client.enable_e2ee,
                        encryption_key=keys[0],
                        identity_key=keys[1],
                    )
                except BotAPIError as exc:
                    if exc.status == 409:
                        self._set_fatal_error(
                            "e2ee_key_conflict",
                            "Fast Chat already has different E2EE keys for this bot; "
                            "restore the matching key file, or create a new bot and "
                            "continue in a new chat",
                            retryable=False,
                        )
                        return False
                    raise
                logger.info("Fast Chat E2EE enabled")
            else:
                logger.warning(
                    "Fast Chat bot is in server mode; messages are plaintext"
                )
        except Exception as exc:  # noqa: BLE001 - remote API
            self._set_fatal_error(
                "connection_failed", str(exc), retryable=True
            )
            return False

        await self._apply_display_name(client, me.display_name)

        self._offset = self._load_offset()
        # A reconnect invalidates cards sent by the previous connection.
        self._approval_prompts.clear()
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
        self._approval_prompts.clear()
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
            name = file_name or path.name
            message = await asyncio.to_thread(
                self._client.send,
                chat_id,
                caption or "",
                files=[
                    {
                        "data": data,
                        "name": name,
                        "mime_type": mimetypes.guess_type(name)[0]
                        or "application/octet-stream",
                    }
                ],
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
            message = await asyncio.to_thread(
                self._client.send,
                chat_id,
                caption or "",
                files=[
                    {
                        "data": data,
                        "name": name,
                        "mime_type": mimetypes.guess_type(name)[0]
                        or "application/octet-stream",
                    }
                ],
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
        digest = hashlib.sha256(
            f"{self._base_url}\0{self._bot_id}".encode()
        ).hexdigest()[:20]
        return _hermes_home() / "fastchat" / f"offset-{digest}"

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

    def _prune_approval_prompts(self) -> None:
        while len(self._approval_prompts) >= _APPROVAL_MAX_PENDING:
            self._approval_prompts.pop(next(iter(self._approval_prompts)), None)

    def _next_approval_id(self) -> str:
        self._approval_seq += 1
        return str(self._approval_seq)

    async def _send_exec_approval_prompt(
        self, prompt: ExecApprovalPrompt
    ) -> SendResult:
        if self._client is None:
            return SendResult(success=False, error="Fast Chat is not connected")
        self._prune_approval_prompts()
        approval_id = self._next_approval_id()
        buttons = [
            {
                "text": label,
                "callback_data": f"{_APPROVAL_PREFIX}:{choice}:{approval_id}",
            }
            for label, choice, _style in prompt.actions
        ]
        markup = (
            {"inline_keyboard": [buttons[i : i + 2] for i in range(0, len(buttons), 2)]}
            if buttons
            else None
        )
        pending = _PendingApproval(
            chat_id=prompt.chat_id,
            choices=tuple(choice for _label, choice, _style in prompt.actions),
            message_id="",
            session_key=prompt.session_key,
            request_id=prompt.request_id,
            text=prompt.text,
        )
        self._approval_prompts[approval_id] = pending
        try:
            message = await asyncio.to_thread(
                self._client.send_message,
                prompt.chat_id,
                prompt.text,
                reply_markup=markup,
            )
        except Exception as exc:  # noqa: BLE001 - approval transport failure
            self._approval_prompts.pop(approval_id, None)
            return SendResult(success=False, error=str(exc))
        pending.message_id = message.message_id or ""
        return SendResult(success=True, message_id=message.message_id)

    async def _answer_callback(
        self, query: BotCallbackQuery, text: str | None = None
    ) -> None:
        if self._client is None:
            return
        try:
            await asyncio.to_thread(
                self._client.answer_callback_query, query.id, text
            )
        except Exception:  # noqa: BLE001 - a stale callback is best-effort
            logger.debug("Fast Chat callback answer failed", exc_info=True)

    async def _edit_approval_card(
        self, pending: _PendingApproval, text: str
    ) -> None:
        if self._client is None or not pending.message_id:
            return
        try:
            await asyncio.to_thread(
                self._client.edit_message_text,
                pending.chat_id,
                pending.message_id,
                text,
            )
        except Exception:  # noqa: BLE001 - the approval is already resolved
            logger.warning("Fast Chat approval card update failed", exc_info=True)

    async def _dispatch_callback(self, query: BotCallbackQuery) -> None:
        if query.undecryptable:
            logger.warning("Fast Chat callback could not be decrypted; dropping it")
            await self._answer_callback(query)
            return

        data = str(query.data or "")
        if not data.startswith(f"{_APPROVAL_PREFIX}:"):
            logger.debug("Fast Chat unhandled callback data")
            await self._answer_callback(query)
            return
        parts = data.split(":", 2)
        if len(parts) != 3:
            await self._answer_callback(query, _approval_text("invalid"))
            return
        _prefix, choice, approval_id = parts
        self._prune_approval_prompts()
        pending = self._approval_prompts.get(approval_id)
        if pending is None:
            await self._answer_callback(query, _approval_text("expired"))
            return
        if query.chat_id != pending.chat_id or (
            pending.message_id and query.message_id != pending.message_id
        ):
            logger.warning("Fast Chat approval callback came from another chat")
            await self._answer_callback(query, _approval_text("wrong_card"))
            return
        if choice not in pending.choices:
            await self._answer_callback(query, _approval_text("invalid"))
            return
        authorized = getattr(self, "_is_sender_authorized", None)
        if authorized is not None and authorized(
            query.from_user.id, "dm", query.chat_id
        ) is False:
            await self._answer_callback(query, _approval_text("forbidden"))
            return

        self._approval_prompts.pop(approval_id, None)
        try:
            from approval.gate import resolve_gateway_approval_card

            count = resolve_gateway_approval_card(
                pending.session_key,
                choice,
                pending.request_id,
                actor_id=query.from_user.id,
                extra=self.config.extra,
            )
        except Exception as exc:  # noqa: BLE001 - approval backend failure
            logger.error("Fast Chat approval resolution failed: %s", exc)
            await self._answer_callback(query, _approval_text("failed"))
            return

        label = _approval_result_text(choice, count)
        await self._answer_callback(query, label)
        await self._edit_approval_card(pending, f"{pending.text}\n\n{label}")
        resume_typing = getattr(self, "resume_typing_for_chat", None)
        if count and callable(resume_typing):
            resume_typing(pending.chat_id)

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
                if update.callback_query is not None:
                    try:
                        await self._dispatch_callback(update.callback_query)
                    except Exception as exc:  # noqa: BLE001 - keep polling
                        logger.warning("Fast Chat callback dispatch failed: %s", exc)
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
            message.chat_id,
            self._token,
            self._base_url,
            self._bot_id or "",
            message.from_user.id,
        )
        _CURRENT_CHAT.set(message.chat_id)
        if self._message_handler is None:
            return
        if message.undecryptable:
            logger.warning("Fast Chat encrypted message could not be decrypted; dropping it")
            return
        parts = [message.text]
        media_urls: list[str] = []
        media_types: list[str] = []
        for file in message.files:
            parts.append(f"[file: {file.original_name or file.id}]")
            try:
                # AEAD adds a small tag; leave room for it so a plaintext just
                # under the limit is not rejected on the ciphertext length.
                download_limit = 50 * 1024 * 1024
                if message.encrypted:
                    download_limit += 1024
                data = await asyncio.to_thread(
                    self._client.download_file,
                    file.id,
                    max_bytes=download_limit,
                )
                if message.encrypted:
                    file_key = message.file_keys.get(file.hash) or message.file_keys.get(
                        file.id
                    )
                    if file_key is None:
                        logger.warning(
                            "Fast Chat encrypted file %s has no matching key", file.id
                        )
                        continue
                    data = await asyncio.to_thread(
                        decrypt_file_bytes, data, file_key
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
