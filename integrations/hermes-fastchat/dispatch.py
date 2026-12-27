"""Inbound dispatch: polling, message mapping, exec-approval cards."""

from __future__ import annotations

import asyncio
import contextlib
import datetime
import logging
import os
import tempfile
import time
import uuid
from pathlib import Path

try:
    from ._sdk import _SDK_PATH
except ImportError:  # pragma: no cover - top-level loading (py-modules = ["adapter"])
    from _sdk import _SDK_PATH  # noqa: F401 - imported for the sys.path side effect

from fastchat_bot import BotCallbackQuery, BotMessage
from fastchat_bot.crypto import iter_decrypt_file
from gateway.platforms.base import ExecApprovalPrompt, SendResult
from gateway.platforms.event import MessageEvent, MessageType

try:
    from .approvals import (
        _APPROVAL_MAX_PENDING,
        _APPROVAL_PREFIX,
        _approval_result_text,
        _approval_text,
        _PendingApproval,
    )
except ImportError:  # pragma: no cover - top-level loading (py-modules = ["adapter"])
    from approvals import (
        _APPROVAL_MAX_PENDING,
        _APPROVAL_PREFIX,
        _approval_result_text,
        _approval_text,
        _PendingApproval,
    )

try:
    from .storage import _CURRENT_CHAT, _remember_chat_credentials
except ImportError:  # pragma: no cover - top-level loading (py-modules = ["adapter"])
    from storage import _CURRENT_CHAT, _remember_chat_credentials

logger = logging.getLogger(__name__)

_MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024
_MAX_TOTAL_TEMP_BYTES = 200 * 1024 * 1024
_TEMP_FILE_TTL_SECONDS = 60 * 60
_MAX_MESSAGE_AGE_SECONDS = 5 * 60


def _decrypt_file_to(source_path: str, target_path: str, file_key) -> None:
    with open(source_path, "rb") as source, open(target_path, "wb") as target:
        for chunk in iter_decrypt_file(source, file_key):
            target.write(chunk)


class DispatchMixin:
    """Poll loop, inbound mapping and exec-approval cards for FastChatAdapter."""

    def _prune_approval_prompts(self) -> None:
        while len(self._approval_prompts) >= _APPROVAL_MAX_PENDING:
            self._approval_prompts.pop(next(iter(self._approval_prompts)), None)

    def _next_approval_id(self) -> str:
        self._approval_seq += 1
        return str(self._approval_seq)

    def _is_authorized_sender(self, user_id: str, chat_id: str) -> bool:
        """Fail closed when the Hermes authorization hook is unavailable."""
        authorized = getattr(self, "_is_sender_authorized", None)
        if not callable(authorized):
            logger.error(
                "Fast Chat sender authorization hook is missing; rejecting %s in %s",
                user_id,
                chat_id,
            )
            return False
        try:
            return bool(authorized(user_id, "dm", chat_id))
        except Exception:
            logger.exception("Fast Chat sender authorization check failed")
            return False

    def _prune_temp_files(self) -> None:
        meta = getattr(self, "_temp_file_meta", None)
        if meta is None:
            meta = {}
            self._temp_file_meta = meta
        now = time.monotonic()
        for path in list(self._temp_files):
            entry = meta.get(path)
            expired = entry is not None and now - entry[0] > _TEMP_FILE_TTL_SECONDS
            missing = not os.path.exists(path)
            if not expired and not missing:
                continue
            with contextlib.suppress(OSError):
                os.unlink(path)
            meta.pop(path, None)
            with contextlib.suppress(ValueError):
                self._temp_files.remove(path)
        total = sum(entry[1] for entry in meta.values())
        if total <= _MAX_TOTAL_TEMP_BYTES:
            return
        oldest = sorted(meta.items(), key=lambda item: item[1][0])
        for path, (_created, size) in oldest:
            if total <= _MAX_TOTAL_TEMP_BYTES:
                break
            with contextlib.suppress(OSError):
                os.unlink(path)
            meta.pop(path, None)
            with contextlib.suppress(ValueError):
                self._temp_files.remove(path)
            total -= size

    def _register_temp_file(self, path: str) -> None:
        self._prune_temp_files()
        meta = self._temp_file_meta
        try:
            size = os.path.getsize(path)
        except OSError:
            size = 0
        meta[path] = (time.monotonic(), size)
        self._temp_files.append(path)
        self._prune_temp_files()

    def _drop_temp_files(self, paths: list[str]) -> None:
        meta = getattr(self, "_temp_file_meta", {})
        for path in paths:
            with contextlib.suppress(OSError):
                os.unlink(path)
            meta.pop(path, None)
            with contextlib.suppress(ValueError):
                self._temp_files.remove(path)

    def _fresh_message_timestamp(self, value: str) -> bool:
        text = (value or "").strip()
        if not text:
            logger.warning("Fast Chat message has no timestamp; dropping it")
            return False
        try:
            parsed = datetime.datetime.fromisoformat(text.replace("Z", "+00:00"))
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=datetime.timezone.utc)
        except ValueError:
            logger.warning("Fast Chat message has an invalid timestamp; dropping it")
            return False
        age = (
            datetime.datetime.now(datetime.timezone.utc) - parsed
        ).total_seconds()
        if age > _MAX_MESSAGE_AGE_SECONDS:
            logger.warning(
                "Fast Chat message is stale (%.0f s old); dropping it", age
            )
            return False
        return True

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
        except Exception:  # a stale callback is best-effort
            logger.debug("Fast Chat callback answer failed", exc_info=True)

    async def _edit_approval_card(
        self, pending: _PendingApproval, label: str
    ) -> None:
        if self._client is None or not pending.message_id:
            return
        # A card can sit at the platform limit; keep the result label visible
        # instead of letting the edit fail with "message too long".
        suffix = f"\n\n{label}" if label else ""
        limit = getattr(self, "MAX_MESSAGE_LENGTH", 10000)
        base = pending.text
        room = max(0, limit - len(suffix))
        if len(base) > room:
            base = base[:room]
        body = base + suffix
        try:
            await asyncio.to_thread(
                self._client.edit_message_text,
                pending.chat_id,
                pending.message_id,
                body,
            )
        except Exception:  # the approval is already resolved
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
        if not callable(authorized):
            logger.error(
                "Fast Chat approval rejected: _is_sender_authorized hook is missing"
            )
            await self._answer_callback(query, _approval_text("failed"))
            return
        try:
            allowed = bool(authorized(query.from_user.id, "dm", query.chat_id))
        except Exception:
            logger.exception("Fast Chat approval authorization check failed")
            allowed = False
        if not allowed:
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
        await self._edit_approval_card(pending, label)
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
                            break
                        logger.error("dropping poison Fast Chat update")
                        self._dispatch_failures = 0
                    else:
                        self._dispatch_failures = 0
                self._offset = max(self._offset, update.update_id + 1)
                await asyncio.to_thread(self._save_offset)

    async def _dispatch_message(self, message: BotMessage) -> None:
        if not self._is_authorized_sender(message.from_user.id, message.chat_id):
            logger.debug("Fast Chat ignored unauthorized sender %s", message.from_user.id)
            return
        if not self._fresh_message_timestamp(message.date):
            return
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
        self._prune_temp_files()
        parts = [message.text]
        media_urls: list[str] = []
        media_types: list[str] = []
        created_paths: list[str] = []
        try:
            for file in message.files:
                parts.append(f"[file: {file.original_name or file.id}]")
                path: str | None = None
                encrypted_path: str | None = None
                try:
                    if file.size > _MAX_ATTACHMENT_BYTES:
                        logger.warning(
                            "Fast Chat attachment %s is too large (%s bytes); skipping",
                            file.id,
                            file.size,
                        )
                        continue
                    suffix = Path(file.original_name or "").suffix or ".bin"
                    fd, path = tempfile.mkstemp(prefix="fastchat-", suffix=suffix)
                    os.close(fd)
                    if message.encrypted:
                        file_key = message.file_keys.get(file.hash) or message.file_keys.get(
                            file.id
                        )
                        if file_key is None:
                            logger.warning(
                                "Fast Chat encrypted file %s has no matching key", file.id
                            )
                            continue
                        enc_fd, encrypted_path = tempfile.mkstemp(
                            prefix="fastchat-", suffix=".enc"
                        )
                        os.close(enc_fd)
                        await asyncio.to_thread(
                            self._client.download_file_to,
                            file.id,
                            encrypted_path,
                            max_bytes=_MAX_ATTACHMENT_BYTES + 1024 * 1024,
                        )
                        await asyncio.to_thread(
                            _decrypt_file_to, encrypted_path, path, file_key
                        )
                        if os.path.getsize(path) > _MAX_ATTACHMENT_BYTES:
                            raise ValueError("decrypted attachment is too large")
                    else:
                        await asyncio.to_thread(
                            self._client.download_file_to,
                            file.id,
                            path,
                            max_bytes=_MAX_ATTACHMENT_BYTES,
                        )
                    self._register_temp_file(path)
                    created_paths.append(path)
                    media_urls.append(path)
                    media_types.append(file.mime_type or "application/octet-stream")
                    path = None  # owned by media_urls/_temp_files now
                except Exception as exc:  # noqa: BLE001 - attachment is best-effort
                    logger.warning("Fast Chat attachment download failed: %s", exc)
                finally:
                    if path is not None:
                        with contextlib.suppress(OSError):
                            os.unlink(path)
                    if encrypted_path is not None:
                        with contextlib.suppress(OSError):
                            os.unlink(encrypted_path)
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
        except BaseException:
            self._drop_temp_files(created_paths)
            raise
