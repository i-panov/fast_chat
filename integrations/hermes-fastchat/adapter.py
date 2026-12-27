"""Fast Chat platform adapter for Hermes Agent.

Hermes plugins are Python, so this adapter uses the Fast Chat Python Bot SDK
directly. It implements long polling and maps Fast Chat bot updates to
Hermes MessageEvent objects.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import logging
import mimetypes
import os
import tempfile
import uuid
from pathlib import Path
from typing import Any, Optional
from urllib.parse import urlparse

try:
    from ._sdk import _SDK_PATH
except ImportError:  # pragma: no cover - top-level loading (py-modules = ["adapter"])
    from _sdk import _SDK_PATH  # noqa: F401 - imported for the sys.path side effect

from fastchat_bot import (
    BotAPIError,
    BotClient,
    generate_key_pair,
)
from fastchat_bot.crypto import generate_signing_key_pair
from gateway.config import Platform, PlatformConfig
from gateway.platforms.base import (
    BasePlatformAdapter,
    SendResult,
)

try:
    from .approvals import (
        _APPROVAL_MAX_PENDING,  # noqa: F401 - re-exported for tests
        _PendingApproval,
    )
except ImportError:  # pragma: no cover - top-level loading (py-modules = ["adapter"])
    from approvals import _PendingApproval

try:
    from .storage import (
        _CHAT_CREDENTIALS,
        _forget_chat_credentials,
        _hermes_home,
        _load_bot_keys,
        _remember_chat_credentials,
        _save_bot_keys,
    )
except ImportError:  # pragma: no cover - top-level loading (py-modules = ["adapter"])
    from storage import (
        _CHAT_CREDENTIALS,  # noqa: F401 - re-exported for tests/back-compat
        _forget_chat_credentials,
        _hermes_home,
        _load_bot_keys,
        _remember_chat_credentials,  # noqa: F401 - re-exported for tests/back-compat
        _save_bot_keys,
    )

try:
    from .support import (
        DEFAULT_BASE_URL,
        _bool_env_or_extra,
        _env_enablement,
        _env_or_extra,
        _is_allowed_base_url,
        _open_public_url,
        check_requirements,
        validate_config,
    )
except ImportError:  # pragma: no cover - top-level loading (py-modules = ["adapter"])
    from support import (
        DEFAULT_BASE_URL,
        _bool_env_or_extra,
        _env_enablement,
        _env_or_extra,
        _is_allowed_base_url,
        _open_public_url,
        check_requirements,
        validate_config,
    )

try:
    from .tools import _send_location_tool
except ImportError:  # pragma: no cover - top-level loading (py-modules = ["adapter"])
    from tools import _send_location_tool

try:
    from .dispatch import DispatchMixin
except ImportError:  # pragma: no cover - top-level loading (py-modules = ["adapter"])
    from dispatch import DispatchMixin

__all__ = [
    "FastChatAdapter",
    "check_requirements",
    "register",
    "validate_config",
]

logger = logging.getLogger(__name__)


class FastChatAdapter(DispatchMixin, BasePlatformAdapter):
    """Hermes gateway adapter backed by the Fast Chat Python Bot SDK."""

    # Fast Chat accepts up to 10000 runes per message (backend MaxMessageLen).
    # The old 4096 cap made Hermes truncate long exec-approval commands with
    # "..." even though they fit in one message.
    MAX_MESSAGE_LENGTH = 10000
    _EA_CARD_CAP = MAX_MESSAGE_LENGTH
    _EA_REASON_BUDGET = 0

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
        self._temp_file_meta: dict[str, tuple[float, int]] = {}
        self._offset = 0
        self._dispatch_failures = 0
        self._bot_id = ""
        self._offset_file: Optional[Path] = None
        self._approval_prompts: dict[str, _PendingApproval] = {}
        self._approval_seq = 0

    @property
    def name(self) -> str:
        return "Fast Chat"

    @classmethod
    def supports_exec_approval_buttons(cls) -> bool:
        """Fast Chat renders exec approvals with inline keyboard buttons."""
        return True

    async def connect(self, *, is_reconnect: bool = False) -> bool:
        if not self._token:
            self._set_fatal_error(
                "config_missing",
                "FASTCHAT_BOT_TOKEN is not configured",
                retryable=False,
            )
            return False
        if not _is_allowed_base_url(self._base_url):
            self._set_fatal_error(
                "config_invalid",
                "FASTCHAT_BOT_BASE_URL must use https outside loopback hosts",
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
        self._temp_file_meta.clear()
        self._mark_disconnected()

    @staticmethod
    def _split_outgoing_fallback(content: str, limit: int) -> list[str]:
        """Split plain text on line boundaries when Hermes has no splitter."""
        chunks: list[str] = []
        current = ""
        for line in content.splitlines(keepends=True):
            while len(line) > limit:
                if current:
                    chunks.append(current)
                    current = ""
                chunks.append(line[:limit])
                line = line[limit:]
            if current and len(current) + len(line) > limit:
                chunks.append(current)
                current = line
            else:
                current += line
        if current or not chunks:
            chunks.append(current)
        return chunks

    def _split_outgoing(self, content: str) -> list[str]:
        if len(content) <= self.MAX_MESSAGE_LENGTH:
            return [content]
        truncate = getattr(self, "truncate_message", None)
        if callable(truncate):
            try:
                chunks = truncate(content, self.MAX_MESSAGE_LENGTH)
            except TypeError:
                chunks = truncate(content, max_length=self.MAX_MESSAGE_LENGTH)
            if isinstance(chunks, list) and all(
                isinstance(chunk, str) and chunk for chunk in chunks
            ):
                return chunks
        return self._split_outgoing_fallback(content, self.MAX_MESSAGE_LENGTH)

    async def send(
        self,
        chat_id: str,
        content: str,
        reply_to: Optional[str] = None,
        metadata: Optional[dict[str, Any]] = None,
    ) -> SendResult:
        if self._client is None:
            return SendResult(success=False, error="Fast Chat is not connected")
        chunks = self._split_outgoing(str(content))
        last_message_id = ""
        for chunk in chunks:
            try:
                message = await asyncio.to_thread(
                    self._client.send_message, chat_id, chunk
                )
            except Exception as exc:  # noqa: BLE001 - transport failure
                return SendResult(success=False, error=str(exc))
            last_message_id = message.message_id or uuid.uuid4().hex
        return SendResult(success=True, message_id=last_message_id)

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
            name = file_name or path.name
            message = await asyncio.to_thread(
                self._client.send,
                chat_id,
                caption or "",
                files=[
                    {
                        "path": str(path),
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
        tmp_path: str | None = None
        try:
            name = Path(parsed.path).name or "image"
            suffix = Path(name).suffix or ".img"
            max_bytes = 50 * 1024 * 1024

            def _fetch_to_temp() -> str:
                fd, path = tempfile.mkstemp(prefix="fastchat-image-", suffix=suffix)
                try:
                    with _open_public_url(image_url, timeout=60) as response, \
                            os.fdopen(fd, "wb") as target:
                        written = 0
                        while True:
                            chunk = response.read(1024 * 1024)
                            if not chunk:
                                break
                            written += len(chunk)
                            if written > max_bytes:
                                raise ValueError("image is too large")
                            target.write(chunk)
                except BaseException:
                    with contextlib.suppress(OSError):
                        os.unlink(path)
                    raise
                return path

            tmp_path = await asyncio.to_thread(_fetch_to_temp)
            return await self.send_document(
                chat_id,
                tmp_path,
                caption=caption,
                file_name=name,
                reply_to=reply_to,
            )
        except Exception as exc:  # noqa: BLE001 - remote image failure
            return SendResult(success=False, error=str(exc))
        finally:
            if tmp_path is not None:
                with contextlib.suppress(OSError):
                    os.unlink(tmp_path)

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
