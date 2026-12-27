from __future__ import annotations

import contextlib
import hashlib
import io
import json
import logging
import mimetypes
import os
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from collections.abc import Iterable, Mapping
from pathlib import Path
from typing import Any, BinaryIO, Callable, cast

from .crypto import (
    ChannelKey,
    DeviceKey,
    EncryptionKeyPair,
    FileKey,
    SenderIdentityChangedError,
    channel_key_binding,
    channel_key_binding_signature,
    chunked_ciphertext_size,
    decrypt_callback_data,
    decrypt_content,
    encrypt_channel_content,
    encrypt_content,
    encrypt_file_bytes,
    encrypt_reply_markup,
    generate_channel_key,
    generate_file_key,
    generate_key_pair,
    generate_signing_key_pair,
    iter_encrypt_file,
    open_channel_key,
    same_public_key,
    seal_channel_key,
    sign_account_key_binding,
)
from .types import (
    BotCallbackQuery,
    BotChat,
    BotChatMember,
    BotFile,
    BotLocation,
    BotMessage,
    BotUpdate,
    BotUser,
)

logger = logging.getLogger(__name__)


class _RefuseRedirects(urllib.request.HTTPRedirectHandler):
    """Never follow redirects: urllib would forward Authorization cross-host."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise urllib.error.HTTPError(req.full_url, code, msg, headers, fp)


_NO_REDIRECT_OPENER = urllib.request.build_opener(_RefuseRedirects)


def _open_url(req: urllib.request.Request, timeout: float | None):
    return _NO_REDIRECT_OPENER.open(req, timeout=timeout)


def _normalize_peer_pin(value: Mapping[str, Any]) -> dict[str, str]:
    identity = str(value.get("identityKey", value.get("identity_key", "")) or "")
    sender = str(value.get("senderKey", value.get("sender_key", "")) or "")
    pin: dict[str, str] = {}
    if identity:
        pin["identityKey"] = identity
    if sender:
        pin["senderKey"] = sender
    return pin


def _payload_identity(encrypted_payload: str) -> tuple[str, str] | None:
    try:
        payload = json.loads(encrypted_payload)
    except (ValueError, TypeError):
        return None
    if not isinstance(payload, dict):
        return None
    identity_key = payload.get("identityKey")
    sender_key = payload.get("senderKey")
    if isinstance(identity_key, str) and isinstance(sender_key, str):
        return identity_key, sender_key
    return None


def _sleep_with_stop(seconds: float, stop: Callable[[], bool] | None) -> bool:
    """Sleep up to ``seconds``; return False if stop() asked to exit."""
    deadline = time.monotonic() + seconds
    while True:
        if stop is not None and stop():
            return False
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return True
        time.sleep(min(remaining, 0.25))


def _normalize_plaintext_hash(value: str | None) -> str | None:
    """Return trimmed lowercase hash, None for empty, or reject invalid."""
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("plaintext hash must be a hex string")
    normalized = value.strip().lower()
    if not normalized:
        return None
    if len(normalized) != 64 or any(
        ch not in "0123456789abcdef" for ch in normalized
    ):
        raise ValueError("plaintext hash must be 64 lowercase hex characters")
    return normalized


class BotAPIError(RuntimeError):
    def __init__(self, message: str, status: int = 0) -> None:
        super().__init__(message)
        self.status = status


class E2EEKeys(tuple):
    """Unpacks as (encryption_key, identity_key).

    Also exposes the encryption pair as public_key/private_key so code written
    before the identity key existed keeps working.
    """

    def __new__(
        cls,
        encryption_key: EncryptionKeyPair,
        identity_key: EncryptionKeyPair,
    ) -> E2EEKeys:
        return super().__new__(cls, (encryption_key, identity_key))

    @property
    def encryption_key(self) -> EncryptionKeyPair:
        return self[0]

    @property
    def identity_key(self) -> EncryptionKeyPair:
        return self[1]

    @property
    def public_key(self) -> str:
        return self[0].public_key

    @property
    def private_key(self) -> str:
        return self[0].private_key


class BotClient:
    """Fast Chat Bot API client with optional E2EE support."""

    def __init__(
        self,
        token: str,
        base_url: str = "http://localhost:8080",
        *,
        timeout: float = 30.0,
        encryption_key: EncryptionKeyPair | None = None,
        identity_key: EncryptionKeyPair | None = None,
        peer_identity_pins: Mapping[str, Mapping[str, Any]] | None = None,
        on_peer_identity_pins: (
            Callable[[dict[str, dict[str, str]]], None] | None
        ) = None,
        on_peer_identity_changed: Callable[[dict[str, Any]], None] | None = None,
    ) -> None:
        if not token:
            raise ValueError("bot token is required")
        self.token = token
        self.base_url = base_url.rstrip("/")
        parsed_base = urllib.parse.urlparse(self.base_url)
        if parsed_base.scheme not in {"http", "https"} or not parsed_base.netloc:
            raise ValueError("base_url must be an absolute http(s) URL")
        self.timeout = timeout
        self.encryption_key = encryption_key
        self.identity_key = identity_key
        self._pending_e2ee: E2EEKeys | None = None
        self._mode: str | None = None
        self._bot_id: str | None = None
        self._chat_users: dict[str, str] = {}
        self._callback_contexts: dict[str, tuple[str, str, str]] = {}
        self._peer_pins: dict[str, dict[str, str]] = {
            str(user_id): _normalize_peer_pin(pin)
            for user_id, pin in (peer_identity_pins or {}).items()
            if isinstance(pin, Mapping)
        }
        self.on_peer_identity_pins = on_peer_identity_pins
        self.on_peer_identity_changed = on_peer_identity_changed

    def _is_e2ee_active(self) -> bool:
        return self._mode == "e2ee" or (
            self._mode is None and self.encryption_key is not None
        )

    def _export_peer_pins(self) -> dict[str, dict[str, str]]:
        return {user_id: dict(pin) for user_id, pin in self._peer_pins.items()}

    def _persist_peer_pins(self) -> None:
        if self.on_peer_identity_pins is None:
            return
        try:
            self.on_peer_identity_pins(self._export_peer_pins())
        except Exception:
            logger.exception("Fast Chat peer pin persistence callback failed")

    def _notify_identity_changed(self, event: dict[str, Any]) -> None:
        if self.on_peer_identity_changed is None:
            return
        try:
            self.on_peer_identity_changed(event)
        except Exception:
            logger.exception("Fast Chat identity-change callback failed")

    def _set_peer_pin(self, user_id: str, **patch: str) -> None:
        current = dict(self._peer_pins.get(user_id, {}))
        next_pin = dict(current)
        for key, value in patch.items():
            if value:
                next_pin[key] = value
        if next_pin == current:
            return
        self._peer_pins[user_id] = next_pin
        self._persist_peer_pins()

    def _validate_recipient_devices(
        self,
        user_id: str,
        devices: list[DeviceKey],
        chat_id: str | None = None,
        message_id: str | None = None,
    ) -> None:
        if not devices:
            return
        pin = self._peer_pins.get(user_id)
        if pin and pin.get("senderKey"):
            for device in devices:
                if not same_public_key(device.public_key, pin["senderKey"]):
                    self._notify_identity_changed(
                        {
                            "userId": user_id,
                            "chatId": chat_id,
                            "messageId": message_id,
                            "reason": "device-key-changed",
                            "previousKey": pin["senderKey"],
                            "newKey": device.public_key,
                        }
                    )
                    raise BotAPIError(
                        "recipient device key changed from the pinned key"
                    )
            return
        self._set_peer_pin(user_id, senderKey=devices[0].public_key)

    def get_me(self) -> BotUser:
        me = BotUser.from_api(self._request("GET", "/api/bot-api/getMe"))
        self._bot_id = me.id
        self._mode = me.encryption_mode
        return me

    def set_display_name(self, name: str) -> None:
        self._request("POST", "/api/bot-api/setDisplayName", {"name": name})

    def enable_e2ee(
        self,
        *,
        encryption_key: EncryptionKeyPair | None = None,
        identity_key: EncryptionKeyPair | None = None,
    ) -> E2EEKeys:
        """Enable E2EE, optionally with keys generated and stored by the caller.

        A caller that persists the private keys before this call can survive a
        lost PUT response: retrying with the same keys is idempotent on the
        server, while generating a fresh pair would be rejected with 409.
        """
        if (encryption_key is None) != (identity_key is None):
            raise ValueError("encryption_key and identity_key must be provided together")
        if encryption_key is not None and identity_key is not None:
            self._pending_e2ee = E2EEKeys(encryption_key, identity_key)
        # Reuse the pair from a failed attempt: a lost PUT response must not
        # make the bot generate a new identity (the server would answer 409).
        if self._pending_e2ee is None:
            self._pending_e2ee = E2EEKeys(
                generate_key_pair(), generate_signing_key_pair()
            )
        keys = self._pending_e2ee
        encryption_key, identity_key = keys
        key_identity_sig = sign_account_key_binding(
            identity_key, encryption_key.public_key, 1
        )
        self._request(
            "PUT",
            "/api/bot-api/encryption-key",
            {
                "publicKey": encryption_key.public_key,
                "identityPublicKey": identity_key.public_key,
                "keyIdentitySig": key_identity_sig,
            },
        )
        # Apply the keys only after the server accepted the public halves. A
        # failed PUT leaves _pending_e2ee set so a retry sends the same pair
        # instead of minting a new identity.
        self.encryption_key = encryption_key
        self.identity_key = identity_key
        self._pending_e2ee = None
        self._mode = "e2ee"
        # _encryption_options() loads the bot id lazily: a getMe failure here
        # would lose the private keys that the server has already accepted.
        return keys

    def get_user_device_keys(
        self,
        user_id: str,
        *,
        chat_id: str | None = None,
        message_id: str | None = None,
    ) -> list[DeviceKey]:
        raw = self._request(
            "POST",
            "/api/bot-api/getUserDeviceKeys",
            {"userId": user_id},
        )
        if not isinstance(raw, list):
            return []
        devices = [
            DeviceKey(
                id=str(item.get("id", "")),
                public_key=str(item.get("publicKey", "")),
                key_version=int(item.get("keyVersion", 1) or 1),
            )
            for item in raw
            if isinstance(item, dict) and item.get("id") and item.get("publicKey")
        ]
        self._validate_recipient_devices(user_id, devices, chat_id, message_id)
        return devices

    def get_updates(
        self,
        offset: int = 0,
        limit: int = 100,
        timeout: int = 25,
    ) -> list[BotUpdate]:
        raw = self._request(
            "POST",
            "/api/bot-api/getUpdates",
            {"offset": offset, "limit": limit, "timeout": timeout},
            timeout=self.timeout + timeout,
        )
        if not isinstance(raw, list):
            raise BotAPIError("invalid getUpdates response")
        return [self._to_update(item) for item in raw]

    def _require_mode(self) -> str:
        if self._mode is None:
            self.get_me()
        return self._mode or "server"

    def _reject_plaintext_e2ee(self) -> None:
        if self.encryption_key is None and self._require_mode() == "e2ee":
            raise BotAPIError("bot is in e2ee mode; an encryption key is required")

    def send(
        self,
        chat_id: str,
        text: str = "",
        *,
        files: list[dict[str, Any] | str] | None = None,
        location: dict[str, float] | None = None,
        reply_markup: dict[str, Any] | None = None,
    ) -> BotMessage:
        mode = self._require_mode()
        if mode == "e2ee" and self.encryption_key is None:
            raise BotAPIError("bot is in e2ee mode; an encryption key is required")
        file_ids, file_keys, file_meta = self._prepare_files(mode, files)
        return self.send_message(
            chat_id,
            text,
            reply_markup=reply_markup,
            files=file_ids or None,
            location=location,
            file_keys=file_keys or None,
            file_meta=file_meta or None,
        )

    def _prepare_files(
        self,
        mode: str,
        files: list[dict[str, Any] | str] | None,
        file_keys: dict[str, FileKey] | None = None,
        file_meta: dict[str, Any] | None = None,
    ) -> tuple[list[str], dict[str, FileKey], dict[str, Any]]:
        """Upload raw file entries and collect ids, keys and metadata."""
        file_ids: list[str] = []
        keys: dict[str, FileKey] = dict(file_keys or {})
        meta: dict[str, Any] = dict(file_meta or {})
        for file in files or []:
            if isinstance(file, str):
                file_ids.append(file)
                continue
            if not isinstance(file, dict):
                raise BotAPIError("file entry must be a dict or file id")
            if "id" in file and not any(
                key in file for key in ("data", "path", "file")
            ):
                file_ids.append(str(file["id"]))
                continue

            path_value = file.get("path", file.get("file"))
            data_value = file.get("data")
            if path_value is None and data_value is None:
                raise BotAPIError("file entry requires data, path or id")
            default_name = (
                os.path.basename(os.fspath(path_value))
                if isinstance(path_value, (str, os.PathLike))
                else "file"
            )
            name = str(file.get("name") or file.get("filename") or default_name)
            mime_type = str(
                file.get("mime_type")
                or file.get("mimeType")
                or mimetypes.guess_type(name)[0]
                or "application/octet-stream"
            )

            if mode == "e2ee":
                if path_value is not None and data_value is None:
                    size = _source_plaintext_size(path_value)
                    uploaded, key, file_hash = self.upload_encrypted_file(
                        path_value,
                        filename=name,
                        mime_type=mime_type,
                        file_key=file.get("file_key"),
                        size=size,
                        file_keys=keys,
                    )
                else:
                    if data_value is None:
                        raise BotAPIError("file entry requires data, path or id")
                    data = bytes(data_value)
                    file_hash = hashlib.sha256(data).hexdigest()
                    key = (
                        file.get("file_key")
                        or keys.get(file_hash)
                        or generate_file_key()
                    )
                    uploaded = self.upload_file(
                        encrypt_file_bytes(data, key),
                        "encrypted",
                        mime_type,
                        encrypted=True,
                        plaintext_hash=file_hash,
                    )
                    size = len(data)
                keys[file_hash] = key
                meta[file_hash] = {
                    "mimeType": mime_type,
                    "name": name,
                    "size": size,
                }
                file_ids.append(uploaded.id)
                continue

            if path_value is not None and data_value is None:
                uploaded = self.upload_file_path(
                    path_value, filename=name, mime_type=mime_type
                )
            else:
                if data_value is None:
                    raise BotAPIError("file entry requires data, path or id")
                uploaded = self.upload_file(bytes(data_value), name, mime_type)
            file_ids.append(uploaded.id)
        return file_ids, keys, meta

    def _encryption_options(
        self, chat_id: str, message_id: str
    ) -> dict[str, Any]:
        if self.encryption_key is None or self.identity_key is None:
            raise BotAPIError("bot is in e2ee mode; encryption and identity keys are required")
        if self._bot_id is None:
            self.get_me()
        if self._bot_id is None:
            raise BotAPIError("bot identity is not loaded; call get_me() first")
        return {
            "sender_key": self.encryption_key,
            "identity_key": self.identity_key,
            "binding": {
                "chatId": chat_id,
                "messageId": message_id,
                "fromId": self._bot_id,
            },
        }

    def get_my_channels(self) -> list[BotChat]:
        raw = self._request("GET", "/api/bot-api/getMyChannels")
        result = raw.get("result", raw) if isinstance(raw, dict) else raw
        if not isinstance(result, list):
            return []
        out = []
        for item in result:
            if not isinstance(item, dict):
                continue
            out.append(
                BotChat(
                    id=str(item.get("id", "")),
                    type=str(item.get("type", "private")),
                    username=str(item.get("username", "")),
                    display_name=str(item.get("name", item.get("username", ""))),
                    owner_id=str(item.get("ownerId", "")),
                    encryption_mode=str(item.get("encryptionMode", "")),
                    members=[
                        BotChatMember.from_api(member)
                        for member in (item.get("members") or [])
                        if isinstance(member, dict)
                    ],
                )
            )
        return out

    def get_channel_keys(self, chat_id: str) -> list[dict[str, Any]]:
        raw = self._request(
            "POST",
            "/api/bot-api/getChannelKeys",
            {"chatId": chat_id},
        )
        if not isinstance(raw, list):
            return []
        return [item for item in raw if isinstance(item, dict)]

    def _channel_context(self, chat_id: str) -> tuple[list[str], list[DeviceKey], dict[str, DeviceKey]]:
        if self.encryption_key is None:
            raise BotAPIError("bot is in e2ee mode; an encryption key is required")
        channels = self.get_my_channels()
        channel = next((item for item in channels if item.id == chat_id), None)
        if channel is None:
            raise BotAPIError("channel not found")
        admin_ids = channel.admin_ids()
        grouped = self.get_channel_device_keys(chat_id)
        all_devices: list[DeviceKey] = []
        admin_devices: dict[str, DeviceKey] = {}
        for user_id, keys in grouped:
            for key in keys:
                if not key.id or not key.public_key:
                    continue
                all_devices.append(key)
                if user_id in admin_ids and user_id not in admin_devices:
                    admin_devices[user_id] = key
        if self._bot_id is not None and self._bot_id in admin_ids:
            admin_devices.setdefault(
                self._bot_id,
                DeviceKey(
                    id=self._bot_id,
                    public_key=self.encryption_key.public_key,
                    key_version=1,
                ),
            )
        missing = [admin_id for admin_id in admin_ids if admin_id not in admin_devices]
        if missing:
            raise BotAPIError(f"missing channel admin device keys: {', '.join(missing)}")
        return admin_ids, all_devices, admin_devices

    def _publish_channel_key(
        self,
        chat_id: str,
        version: int,
        admin_devices: dict[str, DeviceKey],
    ) -> tuple[ChannelKey, int]:
        if self.encryption_key is None or self.identity_key is None:
            raise BotAPIError("bot is in e2ee mode; encryption and identity keys are required")
        if self._bot_id is None:
            self.get_me()
        if self._bot_id is None:
            raise BotAPIError("bot identity is not loaded; call get_me() first")
        key = generate_channel_key()
        envelopes = seal_channel_key(key, list(admin_devices.values()))
        binding = channel_key_binding(
            chat_id, version, key.sign_public_key, key.box_public_key
        )
        identity_sig = channel_key_binding_signature(
            self.identity_key, binding, self.encryption_key.public_key
        )
        self._request(
            "PUT",
            "/api/bot-api/channel-key",
            {
                "chatId": chat_id,
                "version": version,
                "signPublicKey": key.sign_public_key,
                "boxPublicKey": key.box_public_key,
                "envelopes": envelopes,
                "publisherKey": self.encryption_key.public_key,
                "publisherIdentityKey": self.identity_key.public_key,
                "publisherIdentitySig": identity_sig,
            },
        )
        return key, version

    def _ensure_channel_key(
        self,
        chat_id: str,
        admin_ids: list[str],
        admin_devices: dict[str, DeviceKey],
    ) -> tuple[ChannelKey, int]:
        if self.encryption_key is None or self.identity_key is None:
            raise BotAPIError("bot is in e2ee mode; encryption and identity keys are required")
        if self._bot_id is None:
            self.get_me()
        if self._bot_id is None:
            raise BotAPIError("bot identity is not loaded; call get_me() first")
        for _ in range(3):
            keys = self.get_channel_keys(chat_id)
            latest = max(keys, key=lambda item: int(item.get("version", 0)), default=None)
            if latest is not None:
                recipients = sorted(
                    {
                        str(envelope.get("keyId", ""))
                        for envelope in (latest.get("envelopes") or [])
                        if isinstance(envelope, dict)
                    }
                )
                if recipients == admin_ids:
                    try:
                        return (
                            open_channel_key(latest, self._bot_id, self.encryption_key),
                            int(latest.get("version", 0)),
                        )
                    except ValueError:
                        pass
            next_version = int(latest.get("version", 0)) + 1 if latest else 1
            try:
                return self._publish_channel_key(chat_id, next_version, admin_devices)
            except BotAPIError as exc:
                if exc.status == 409:
                    continue
                raise
        raise BotAPIError("could not publish a channel key version")

    def get_channel_device_keys(self, chat_id: str) -> list[tuple[str, list[DeviceKey]]]:
        raw = self._request(
            "POST",
            "/api/bot-api/getChannelDeviceKeys",
            {"chatId": chat_id},
        )
        result = raw.get("result", raw) if isinstance(raw, dict) else raw
        out: list[tuple[str, list[DeviceKey]]] = []
        if not isinstance(result, list):
            return out
        for item in result:
            if not isinstance(item, dict):
                continue
            user_id = str(item.get("userId", ""))
            keys = [
                DeviceKey(
                    id=str(k.get("id", "")),
                    public_key=str(k.get("publicKey", "")),
                    key_version=int(k.get("keyVersion", 1) or 1),
                )
                for k in (item.get("keys") or [])
                if k.get("id") and k.get("publicKey")
            ]
            out.append((user_id, keys))
        return out

    def _encrypt_channel_post(
        self,
        chat_id: str,
        message_id: str,
        text: str,
        reply_markup: dict[str, Any] | None,
        *,
        file_keys: dict[str, FileKey] | None = None,
        file_meta: dict[str, Any] | None = None,
    ) -> tuple[str, str]:
        if self.encryption_key is None or self.identity_key is None:
            raise BotAPIError("bot is in e2ee mode; encryption and identity keys are required")
        if self._bot_id is None:
            self.get_me()
        if self._bot_id is None:
            raise BotAPIError("bot identity is not loaded; call get_me() first")

        admin_ids, all_devices, admin_devices = self._channel_context(chat_id)
        if not all_devices:
            raise BotAPIError("channel has no subscriber keys")
        channel_key, channel_key_version = self._ensure_channel_key(
            chat_id, admin_ids, admin_devices
        )
        content: dict[str, Any] = {"text": text}
        markup = encrypt_reply_markup(
            reply_markup,
            self.encryption_key.public_key,
            identity_key=self.identity_key,
            binding={"chatId": chat_id, "messageId": message_id},
        )
        if markup is not None:
            content["replyMarkup"] = markup
        if file_keys:
            content["fileKeys"] = {
                key: {"nonce": value.nonce, "key": value.key}
                for key, value in file_keys.items()
            }
        if file_meta:
            content["fileMeta"] = file_meta
        return encrypt_channel_content(
            content,
            all_devices,
            channel_key=channel_key,
            channel_key_version=channel_key_version,
            author_id=self._bot_id,
            identity_key=self.identity_key,
            author_devices=list(admin_devices.values()),
            binding={
                "chatId": chat_id,
                "messageId": message_id,
                "fromId": self._bot_id,
            },
        )

    def send_channel_message(
        self,
        chat_id: str,
        text: str,
        *,
        reply_markup: dict[str, Any] | None = None,
        files: list[dict[str, Any] | str] | None = None,
        file_keys: dict[str, FileKey] | None = None,
        file_meta: dict[str, Any] | None = None,
    ) -> BotMessage:
        """Post to a channel the bot admins.

        Plaintext channels go through the normal send path. E2EE channels are
        encrypted to every subscriber; the author travels only to the admins.
        ``files`` accepts raw file dicts (``data`` or ``path`` plus name and
        mime type) or ids of files already uploaded by this bot.
        """
        mode = self._require_mode()
        if mode == "server":
            file_ids, _, _ = self._prepare_files(
                mode, files, file_keys, file_meta
            )
            body: dict[str, Any] = {"chat_id": chat_id, "text": text}
            if file_ids:
                body["files"] = [{"id": file_id} for file_id in file_ids]
            if reply_markup is not None:
                body["reply_markup"] = reply_markup
            return _message(self._request("POST", "/api/bot-api/sendMessage", body))

        file_ids, keys, meta = self._prepare_files(
            mode, files, file_keys, file_meta
        )
        message_id = uuid.uuid4().hex
        ciphertext, payload = self._encrypt_channel_post(
            chat_id,
            message_id,
            text,
            reply_markup,
            file_keys=keys or None,
            file_meta=meta or None,
        )
        body = {
            "id": message_id,
            "chat_id": chat_id,
            "text": ciphertext,
            "encrypted": True,
            "encrypted_payload": payload,
        }
        if file_ids:
            body["files"] = [{"id": file_id} for file_id in file_ids]
        raw = self._request("POST", "/api/bot-api/sendMessage", body)
        message = _message(raw)
        message.text = text
        message.reply_markup = reply_markup
        message.file_keys = {
            key: {"nonce": value.nonce, "key": value.key}
            for key, value in keys.items()
        }
        message.file_meta = meta
        return message

    def edit_channel_message(
        self,
        chat_id: str,
        message_id: str,
        text: str,
        *,
        reply_markup: dict[str, Any] | None = None,
    ) -> BotMessage:
        """Edit a channel post the bot admins, keeping the v4 binding."""
        mode = self._require_mode()
        if mode == "server":
            body: dict[str, Any] = {
                "chat_id": chat_id,
                "message_id": message_id,
                "text": text,
            }
            if reply_markup is not None:
                body["reply_markup"] = reply_markup
            return _message(self._request("POST", "/api/bot-api/editMessageText", body))
        ciphertext, payload = self._encrypt_channel_post(
            chat_id,
            message_id,
            text,
            reply_markup,
        )
        body = {
            "chat_id": chat_id,
            "message_id": message_id,
            "text": ciphertext,
            "encrypted": True,
            "encrypted_payload": payload,
        }
        raw = self._request("POST", "/api/bot-api/editMessageText", body)
        message = _message(raw)
        message.text = text
        message.reply_markup = reply_markup
        return message

    def send_message(
        self,
        chat_id: str,
        text: str,
        *,
        reply_markup: dict[str, Any] | None = None,
        files: list[str] | None = None,
        location: dict[str, float] | None = None,
        file_keys: dict[str, FileKey] | None = None,
        file_meta: dict[str, Any] | None = None,
    ) -> BotMessage:
        e2ee = self._require_mode() == "e2ee"
        if e2ee:
            if self.encryption_key is None:
                raise BotAPIError("bot is in e2ee mode; an encryption key is required")
            if self.identity_key is None:
                raise BotAPIError(
                    "bot is in e2ee mode; encryption and identity keys are required"
                )
            user_id = self._chat_users.get(chat_id)
            if user_id is None:
                raise BotAPIError("unknown chat user for e2ee reply")
            message_id = uuid.uuid4().hex
            devices = self.get_user_device_keys(
                user_id, chat_id=chat_id, message_id=message_id
            )
            markup = encrypt_reply_markup(
                reply_markup,
                self.encryption_key.public_key,
                identity_key=self.identity_key,
                binding={"chatId": chat_id, "messageId": message_id},
            )
            content: dict[str, Any] = {"text": text}
            if markup is not None:
                content["replyMarkup"] = markup
            if location is not None:
                content["location"] = location
            if file_keys is not None:
                content["fileKeys"] = {
                    key: {"nonce": value.nonce, "key": value.key}
                    for key, value in file_keys.items()
                }
            if file_meta is not None:
                content["fileMeta"] = file_meta
            ciphertext, payload = encrypt_content(
                content,
                devices,
                **self._encryption_options(chat_id, message_id),
            )
            raw = self._request(
                "POST",
                "/api/bot-api/sendMessage",
                {
                    "id": message_id,
                    "chat_id": chat_id,
                    "text": ciphertext,
                    "encrypted": True,
                    "encrypted_payload": payload,
                    "files": [{"id": file_id} for file_id in files] if files else None,
                },
            )
            message = _message(raw)
            message.text = text
            message.reply_markup = reply_markup
            return message

        self._reject_plaintext_e2ee()
        body: dict[str, Any] = {"chat_id": chat_id, "text": text}
        if files:
            body["files"] = [{"id": file_id} for file_id in files]
        if location is not None:
            body["location"] = location
        if reply_markup is not None:
            body["reply_markup"] = reply_markup
        return _message(self._request("POST", "/api/bot-api/sendMessage", body))

    def send_encrypted_file(
        self,
        chat_id: str,
        data: bytes,
        filename: str,
        mime_type: str = "application/octet-stream",
        caption: str = "",
    ) -> BotMessage:
        if self._require_mode() != "e2ee":
            raise BotAPIError("send_encrypted_file requires an e2ee bot")
        return self.send(
            chat_id,
            caption,
            files=[{"data": data, "name": filename, "mime_type": mime_type}],
        )

    def edit_message_text(
        self,
        chat_id: str,
        message_id: str,
        text: str,
        *,
        reply_markup: dict[str, Any] | None = None,
        files: list[str] | None = None,
        location: dict[str, float] | None = None,
        file_keys: dict[str, FileKey] | None = None,
        file_meta: dict[str, Any] | None = None,
    ) -> BotMessage:
        if files or location is not None or file_keys or file_meta:
            raise BotAPIError("edit_message_text does not support files or location")
        e2ee = self._require_mode() == "e2ee"
        if e2ee:
            if self.encryption_key is None:
                raise BotAPIError("bot is in e2ee mode; an encryption key is required")
            user_id = self._chat_users.get(chat_id)
            if user_id is None:
                try:
                    return self.edit_channel_message(
                        chat_id, message_id, text, reply_markup=reply_markup
                    )
                except BotAPIError as exc:
                    if str(exc) != "channel not found":
                        raise
                    raise BotAPIError("unknown chat user for e2ee edit") from exc
            if self.identity_key is None:
                raise BotAPIError(
                    "bot is in e2ee mode; encryption and identity keys are required"
                )
            devices = self.get_user_device_keys(
                user_id, chat_id=chat_id, message_id=message_id
            )
            markup = encrypt_reply_markup(
                reply_markup,
                self.encryption_key.public_key,
                identity_key=self.identity_key,
                binding={"chatId": chat_id, "messageId": message_id},
            )
            content: dict[str, Any] = {"text": text}
            if markup is not None:
                content["replyMarkup"] = markup
            ciphertext, payload = encrypt_content(
                content,
                devices,
                **self._encryption_options(chat_id, message_id),
            )
            raw = self._request(
                "POST",
                "/api/bot-api/editMessageText",
                {
                    "chat_id": chat_id,
                    "message_id": message_id,
                    "text": ciphertext,
                    "encrypted": True,
                    "encrypted_payload": payload,
                },
            )
            message = _message(raw)
            message.text = text
            message.reply_markup = reply_markup
            return message

        self._reject_plaintext_e2ee()
        body: dict[str, Any] = {
            "chat_id": chat_id,
            "message_id": message_id,
            "text": text,
        }
        if reply_markup is not None:
            body["reply_markup"] = reply_markup
        return _message(self._request("POST", "/api/bot-api/editMessageText", body))

    def delete_message(self, chat_id: str, message_id: str) -> None:
        self._request(
            "POST",
            "/api/bot-api/deleteMessage",
            {"chat_id": chat_id, "message_id": message_id},
        )

    def get_chat(self, chat_id: str) -> BotChat:
        raw = self._request("POST", "/api/bot-api/getChat", {"chat_id": chat_id})
        return BotChat(
            id=str(raw.get("id", "")),
            type=str(raw.get("type", "private")),
            username=str(raw.get("username", "")),
            display_name=str(raw.get("displayName", raw.get("username", ""))),
        )

    def send_chat_action(self, chat_id: str, action: str = "typing") -> None:
        self._request(
            "POST",
            "/api/bot-api/sendChatAction",
            {"chat_id": chat_id, "action": action},
        )

    def answer_callback_query(
        self,
        callback_query_id: str,
        text: str | None = None,
        show_alert: bool = False,
    ) -> None:
        body: dict[str, Any] = {
            "callback_query_id": callback_query_id,
            "show_alert": show_alert,
        }
        if text is not None:
            body["text"] = text
        if (
            self._require_mode() == "e2ee"
            and text is not None
            and text != ""
        ):
            context = self._callback_contexts.get(callback_query_id)
            if context is None:
                raise BotAPIError("unknown callback user for e2ee answer")
            chat_id, message_id, user_id = context
            devices = self.get_user_device_keys(
                user_id, chat_id=chat_id, message_id=message_id
            )
            ciphertext, payload = encrypt_content(
                {"text": text},
                devices,
                **self._encryption_options(chat_id, message_id),
            )
            body["text"] = ciphertext
            body["encrypted"] = True
            body["encrypted_payload"] = payload
        self._request("POST", "/api/bot-api/answerCallbackQuery", body)

    def upload_file(
        self,
        data: bytes,
        filename: str,
        mime_type: str = "application/octet-stream",
        *,
        encrypted: bool = False,
        plaintext_hash: str | None = None,
    ) -> BotFile:
        if self._require_mode() == "e2ee" and not encrypted:
            raise BotAPIError("encrypted upload is required in e2ee mode")
        plaintext_hash = _normalize_plaintext_hash(plaintext_hash)
        if encrypted and not plaintext_hash:
            raise BotAPIError("plaintext hash is required for encrypted uploads")
        boundary = f"----fastchat{uuid.uuid4().hex}"
        prefix, suffix, _, _ = _multipart_envelope(
            filename, mime_type, boundary, encrypted, plaintext_hash
        )
        body = prefix + bytes(data) + suffix
        raw = self._request(
            "POST",
            "/api/bot-api/uploadFile",
            raw_body=body,
            content_type=f"multipart/form-data; boundary={boundary}",
        )
        return _bot_file_from_response(raw, filename, mime_type, len(data))

    def upload_file_stream(
        self,
        chunks: Iterable[bytes],
        size: int,
        filename: str,
        mime_type: str = "application/octet-stream",
        *,
        encrypted: bool = False,
        plaintext_hash: str | None = None,
        reported_size: int | None = None,
    ) -> BotFile:
        """Upload a file from a byte-chunk iterator without buffering it.

        ``size`` is the exact number of bytes yielded by ``chunks``; it lets
        the multipart request carry a Content-Length instead of building the
        whole body in memory.
        """
        if self._require_mode() == "e2ee" and not encrypted:
            raise BotAPIError("encrypted upload is required in e2ee mode")
        plaintext_hash = _normalize_plaintext_hash(plaintext_hash)
        if encrypted and not plaintext_hash:
            raise BotAPIError("plaintext hash is required for encrypted uploads")
        if size < 0:
            raise ValueError("size must be non-negative")
        boundary = f"----fastchat{uuid.uuid4().hex}"
        prefix, suffix, _, _ = _multipart_envelope(
            filename, mime_type, boundary, encrypted, plaintext_hash
        )
        content_length = len(prefix) + size + len(suffix)

        def body_parts() -> Iterable[bytes]:
            yield prefix
            sent = 0
            for chunk in chunks:
                if chunk:
                    sent += len(chunk)
                    if sent > size:
                        raise ValueError(
                            f"upload stream exceeded declared size {size}"
                        )
                    yield chunk
            if sent != size:
                raise ValueError(
                    f"upload stream ended after {sent} bytes, expected {size}"
                )
            yield suffix

        raw = self._request(
            "POST",
            "/api/bot-api/uploadFile",
            raw_body=body_parts(),
            content_length=content_length,
            content_type=f"multipart/form-data; boundary={boundary}",
        )
        return _bot_file_from_response(
            raw,
            filename,
            mime_type,
            size if reported_size is None else reported_size,
        )

    def upload_file_path(
        self,
        path: str | os.PathLike[str],
        filename: str | None = None,
        mime_type: str | None = None,
    ) -> BotFile:
        """Upload a plaintext file from disk without reading it into RAM."""
        file_path = os.fspath(path)
        size = os.path.getsize(file_path)
        name = filename or os.path.basename(file_path)
        mime = (
            mime_type
            or mimetypes.guess_type(name)[0]
            or "application/octet-stream"
        )

        def chunks() -> Iterable[bytes]:
            with open(file_path, "rb") as handle:
                while True:
                    chunk = handle.read(1024 * 1024)
                    if not chunk:
                        return
                    yield chunk

        return self.upload_file_stream(chunks(), size, name, mime, reported_size=size)

    def upload_encrypted_file(
        self,
        source: str | os.PathLike[str] | BinaryIO,
        filename: str | None = None,
        mime_type: str | None = None,
        *,
        file_key: FileKey | None = None,
        file_keys: Mapping[str, FileKey] | None = None,
        plaintext_hash: str | None = None,
        size: int | None = None,
    ) -> tuple[BotFile, FileKey, str]:
        """Hash, chunk-encrypt and stream-upload a plaintext file.

        ``source`` is a filesystem path or a seekable binary stream. The
        source is opened once and the same handle is hashed, rewound and
        encrypted, so replacing the path mid-upload cannot switch files. File
        metadata is checked before/after each pass to detect in-place changes.
        The plaintext is hashed in 1 MiB blocks and encrypted in
        FILE_CHUNK_SIZE chunks while the multipart request is sent, so only
        one chunk is held in memory. Returns
        ``(uploaded_file, file_key, plaintext_hash)``. If ``file_key`` is not
        given, an entry for the computed ``plaintext_hash`` in ``file_keys`` is
        reused, so duplicate attachments in one message share one key.

        The actual plaintext byte count is measured and verified; a supplied
        ``size`` is only a cross-check and must match, otherwise ValueError is
        raised. For a non-seekable stream, ``plaintext_hash`` and ``size`` are
        required because both must be known before the request body starts;
        the end-of-stream trailing-byte probe is skipped for such streams.
        """
        plaintext_hash = _normalize_plaintext_hash(plaintext_hash)
        handle: Any = None
        if isinstance(source, (str, os.PathLike)):
            handle = open(os.fspath(source), "rb")  # noqa: SIM115 - held open while streaming
            stream: Any = handle
            start = 0
            seekable = True
        else:
            stream = source
            try:
                start = stream.tell()
            except (OSError, ValueError):
                start = 0
            seekable = stream.seekable()
        try:
            snapshot = _stat_snapshot(stream) if seekable else None
            if seekable:
                if handle is not None:
                    actual_size = os.fstat(handle.fileno()).st_size
                else:
                    stream.seek(0, os.SEEK_END)
                    actual_size = stream.tell() - start
                    stream.seek(start)
                if size is not None and size != actual_size:
                    raise ValueError(
                        f"declared size {size} does not match file size {actual_size}"
                    )
                file_size = actual_size
            else:
                if size is None:
                    raise ValueError("size is required for non-seekable streams")
                if size < 0:
                    raise ValueError("size must be non-negative")
                file_size = size

            if plaintext_hash is None:
                if not seekable:
                    raise ValueError(
                        "plaintext_hash is required for non-seekable streams"
                    )
                hasher = hashlib.sha256()
                stream.seek(start)
                limited = _LimitedReader(stream, file_size, check_trailing=True)
                while True:
                    chunk = limited.read(1024 * 1024)
                    if not chunk:
                        break
                    hasher.update(chunk)
                limited.verify_complete()
                _ensure_unchanged(stream, snapshot)
                plaintext_hash = hasher.hexdigest()
            else:
                if seekable:
                    stream.seek(start)
                _ensure_unchanged(stream, snapshot)
            key = (
                file_key
                or (file_keys.get(plaintext_hash) if file_keys else None)
                or generate_file_key()
            )

            def ciphertext_chunks() -> Iterable[bytes]:
                if seekable:
                    stream.seek(start)
                limited = _LimitedReader(
                    stream, file_size, check_trailing=seekable
                )
                yield from iter_encrypt_file(cast(BinaryIO, limited), key)
                limited.verify_complete()
                _ensure_unchanged(stream, snapshot)

            uploaded = self.upload_file_stream(
                ciphertext_chunks(),
                chunked_ciphertext_size(file_size),
                "encrypted",
                "application/octet-stream",
                encrypted=True,
                plaintext_hash=plaintext_hash,
                reported_size=file_size,
            )
            _ensure_unchanged(stream, snapshot)
            return uploaded, key, plaintext_hash
        finally:
            if handle is not None:
                handle.close()

    def send_file(
        self,
        chat_id: str,
        file: str | bytes,
        caption: str | None = None,
        filename: str = "file",
        mime_type: str = "application/octet-stream",
    ) -> BotMessage:
        if isinstance(file, bytes):
            return self.send(
                chat_id,
                caption or "",
                files=[{"data": file, "name": filename, "mime_type": mime_type}],
            )
        if self._require_mode() == "e2ee":
            raise BotAPIError("send_file requires raw file data in e2ee mode")
        body: dict[str, Any] = {"chat_id": chat_id, "file_id": file}
        if caption:
            body["caption"] = caption
        return _message(self._request("POST", "/api/bot-api/sendFile", body))

    def send_location(
        self,
        chat_id: str,
        latitude: float,
        longitude: float,
    ) -> BotMessage:
        return self.send(
            chat_id,
            "",
            location={"lat": latitude, "lng": longitude},
        )

    def download_file(
        self,
        file_id: str,
        *,
        max_bytes: int | None = None,
    ) -> bytes:
        """Download a whole file into memory.

        Intended for small files; a large file (ciphertext) will be buffered
        in RAM. Use :meth:`download_file_to` to stream large files to disk.
        """
        return self._request(
            "GET",
            f"/api/bot-api/files/{urllib.parse.quote(file_id)}",
            raw_response=True,
            max_bytes=max_bytes,
        )

    def download_file_to(
        self,
        file_id: str,
        destination: str | os.PathLike[str] | BinaryIO,
        *,
        max_bytes: int | None = None,
    ) -> int:
        """Stream a file download to a path or writable binary stream.

        Path downloads are written to a temporary file in the destination
        directory and atomically replaced on success, so an interrupted or
        oversized download never leaves a partial file at the destination.
        A caller-owned stream is written directly (it cannot be rolled back).
        """
        if isinstance(destination, (str, os.PathLike)):
            path: str | None = os.fspath(destination)
        else:
            path = None
        request = urllib.request.Request(  # noqa: S310
            self.base_url
            + f"/api/bot-api/files/{urllib.parse.quote(file_id)}",
            headers={"Authorization": f"Bearer {self.token}"},
            method="GET",
        )
        written = 0
        target: Any = None
        temp_path: Path | None = None
        try:
            with _open_url(
                request, timeout=self.timeout
            ) as response:
                length_header = response.headers.get("Content-Length")
                if (
                    max_bytes is not None
                    and length_header is not None
                    and length_header.isdigit()
                    and int(length_header) > max_bytes
                ):
                    raise BotAPIError("file is too large")
                if path is not None:
                    dest = Path(path)
                    fd, temp_name = tempfile.mkstemp(
                        prefix=f".{dest.name}.",
                        suffix=".part",
                        dir=str(dest.parent),
                    )
                    temp_path = Path(temp_name)
                    target = os.fdopen(fd, "wb")
                else:
                    target = destination
                while True:
                    chunk = response.read(1024 * 1024)
                    if not chunk:
                        break
                    written += len(chunk)
                    if max_bytes is not None and written > max_bytes:
                        raise BotAPIError("file is too large")
                    target.write(chunk)
                if path is not None:
                    target.flush()
                    target.close()
                    target = None
                    if temp_path is None:
                        raise OSError("temporary download file was not created")
                    os.replace(temp_path, path)
                    temp_path = None
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode(errors="replace")
            raise BotAPIError(detail or str(exc), exc.code) from exc
        except urllib.error.URLError as exc:
            raise BotAPIError(str(exc.reason)) from exc
        finally:
            if temp_path is not None:
                if target is not None:
                    with contextlib.suppress(OSError):
                        target.close()
                    target = None
                with contextlib.suppress(OSError):
                    temp_path.unlink()
        return written

    def run(
        self,
        on_message: Callable[[BotMessage], None] | None = None,
        on_callback: Callable[[BotCallbackQuery], None] | None = None,
        *,
        stop: Callable[[], bool] | None = None,
        initial_offset: int = 0,
    ) -> None:
        """Blocking long-poll loop. Return False from stop() to exit.

        ``initial_offset`` lets a caller resume after a restart. The offset is
        advanced only after the handlers for an update complete successfully.
        """
        offset = initial_offset
        backoff = 1.0
        handler_failures = 0
        while stop is None or not stop():
            try:
                updates = self.get_updates(offset=offset, timeout=25)
                backoff = 1.0
            except Exception as exc:  # noqa: BLE001 - any transport error must keep the poller alive
                logger.warning("Fast Chat polling failed: %s", exc)
                if stop is not None and stop():
                    return
                if not _sleep_with_stop(backoff, stop):
                    return
                backoff = min(backoff * 2, 30.0)
                continue
            for update in updates:
                try:
                    if update.message is not None and on_message is not None:
                        on_message(update.message)
                    if update.callback_query is not None and on_callback is not None:
                        on_callback(update.callback_query)
                except Exception:
                    logger.exception("Fast Chat update handler failed")
                    handler_failures += 1
                    if handler_failures < 3:
                        if not _sleep_with_stop(backoff, stop):
                            return
                        backoff = min(backoff * 2, 30.0)
                        break
                    handler_failures = 0
                else:
                    handler_failures = 0
                offset = max(offset, update.update_id + 1)

    def _to_update(self, raw: dict[str, Any]) -> BotUpdate:
        message = None
        if isinstance(raw.get("message"), dict):
            message = _message(raw["message"])
            if not message.from_user.is_bot:
                self._chat_users[message.chat_id] = message.from_user.id
            if message.encrypted:
                message.location = None
                message.reply_markup = None
                if self.encryption_key is None or not message.encrypted_payload:
                    message.undecryptable = True
                    message.undecryptable_reason = "missing-keys"
                    message.text = "[encrypted message]"
                else:
                    payload_identity = _payload_identity(message.encrypted_payload)
                    pin = self._peer_pins.get(message.from_user.id)
                    try:
                        if (
                            payload_identity is not None
                            and pin is not None
                            and pin.get("identityKey")
                            and not same_public_key(
                                payload_identity[0], pin["identityKey"]
                            )
                        ):
                            self._notify_identity_changed(
                                {
                                    "userId": message.from_user.id,
                                    "chatId": message.chat_id,
                                    "messageId": message.message_id,
                                    "reason": "identity-key-changed",
                                    "previousKey": pin["identityKey"],
                                    "newKey": payload_identity[0],
                                }
                            )
                            raise SenderIdentityChangedError()
                        content = decrypt_content(
                            message.text,
                            message.encrypted_payload,
                            self._bot_id or self.get_me().id,
                            self.encryption_key,
                            {
                                "chatId": message.chat_id,
                                "messageId": message.message_id,
                                "fromId": message.from_user.id,
                            },
                            pinned_identity_key=(
                                pin.get("identityKey") if pin else None
                            ),
                        )
                        bot_id = self._bot_id
                        if (
                            payload_identity is not None
                            and message.from_user.id != bot_id
                            and not message.from_user.is_bot
                        ):
                            self._set_peer_pin(
                                message.from_user.id,
                                identityKey=payload_identity[0],
                                senderKey=payload_identity[1],
                            )
                        text_value = content.get("text", "")
                        message.text = (
                            text_value if isinstance(text_value, str) else ""
                        )
                        markup = content.get("replyMarkup")
                        message.reply_markup = (
                            markup if isinstance(markup, dict) else None
                        )
                        location = content.get("location")
                        if isinstance(location, dict):
                            with contextlib.suppress(
                                KeyError, TypeError, ValueError
                            ):
                                location_obj = BotLocation(
                                    float(location["lat"]), float(location["lng"])
                                )
                                if (
                                    -90 <= location_obj.lat <= 90
                                    and -180 <= location_obj.lng <= 180
                                ):
                                    message.location = location_obj
                        if isinstance(content.get("fileKeys"), dict):
                            message.file_keys = {
                                str(key): FileKey(
                                    nonce=str(value["nonce"]),
                                    key=str(value["key"]),
                                )
                                for key, value in content["fileKeys"].items()
                                if isinstance(value, dict)
                                and isinstance(value.get("nonce"), str)
                                and isinstance(value.get("key"), str)
                            }
                        if isinstance(content.get("fileMeta"), dict):
                            message.file_meta = {
                                str(key): value
                                for key, value in content["fileMeta"].items()
                                if isinstance(value, dict)
                                and isinstance(value.get("mimeType"), str)
                                and isinstance(value.get("name"), str)
                                and isinstance(value.get("size"), (int, float))
                                and not isinstance(value.get("size"), bool)
                                and value["size"] >= 0
                            }
                            message.files = [
                                file
                                for file in message.files
                                if file.hash in message.file_meta
                            ]
                            for file in message.files:
                                meta = message.file_meta.get(file.hash)
                                if isinstance(meta, dict):
                                    file.mime_type = str(meta.get("mimeType", file.mime_type))
                                    file.original_name = str(meta.get("name", file.original_name))
                                    file.size = int(meta.get("size", file.size))
                    except Exception as exc:  # noqa: BLE001 - a bad envelope must not kill the update batch
                        message.undecryptable = True
                        message.undecryptable_reason = (
                            "identity-key-changed"
                            if isinstance(exc, SenderIdentityChangedError)
                            else "decrypt-failed"
                        )
                        message.text = "[encrypted message]"
            elif self._is_e2ee_active():
                message.unencrypted = True

        callback = None
        callback_raw = raw.get("callback_query")
        if isinstance(callback_raw, dict):
            callback = BotCallbackQuery(
                id=str(callback_raw.get("id", "")),
                from_user=_user(callback_raw.get("from")),
                message_id=str(callback_raw.get("message_id", "")),
                chat_id=str(callback_raw.get("chat_id", "")),
                data=str(callback_raw.get("data", "")),
            )
            self._callback_contexts[callback.id] = (
                callback.chat_id,
                callback.message_id,
                callback.from_user.id,
            )
            self._chat_users[callback.chat_id] = callback.from_user.id
            if self._is_e2ee_active():
                if not callback.data.startswith("fcbenc:"):
                    callback.undecryptable = True
                    callback.undecryptable_reason = "plaintext-callback"
                elif (
                    self.encryption_key is None
                    or self.identity_key is None
                ):
                    callback.undecryptable = True
                    callback.undecryptable_reason = "missing-keys"
                else:
                    try:
                        callback.data = decrypt_callback_data(
                            callback.data,
                            self.encryption_key,
                            identity_key=self.identity_key,
                            binding={
                                "chatId": callback.chat_id,
                                "messageId": callback.message_id,
                            },
                            allow_legacy=False,
                        )
                    except Exception:  # noqa: BLE001 - an undecryptable callback is reported to the caller
                        callback.undecryptable = True
                        callback.undecryptable_reason = "decrypt-failed"
            elif callback.data.startswith("fcbenc:"):
                callback.undecryptable = True
                callback.undecryptable_reason = "missing-keys"
        return BotUpdate(
            update_id=int(raw.get("update_id", 0)),
            message=message,
            callback_query=callback,
        )

    def _request(
        self,
        method: str,
        path: str,
        body: dict[str, Any] | None = None,
        *,
        raw_body: bytes | Iterable[bytes] | None = None,
        content_type: str | None = None,
        content_length: int | None = None,
        timeout: float | None = None,
        raw_response: bool = False,
        max_bytes: int | None = None,
    ):
        data: Any = raw_body
        headers = {"Authorization": f"Bearer {self.token}"}
        if body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        elif content_type is not None:
            headers["Content-Type"] = content_type
        if content_length is not None:
            headers["Content-Length"] = str(content_length)

        # __init__ rejects anything but absolute http(s) base URLs, so a
        # file:/custom scheme cannot reach urlopen here.
        req = urllib.request.Request(  # noqa: S310
            self.base_url + path,
            data=data,
            headers=headers,
            method=method,
        )
        try:
            with _open_url(
                req, timeout=timeout or self.timeout
            ) as response:
                payload = (
                    response.read()
                    if max_bytes is None
                    else response.read(max_bytes + 1)
                )
                if max_bytes is not None and len(payload) > max_bytes:
                    raise BotAPIError("file is too large")
                if raw_response:
                    return payload
                if not payload:
                    return {}
                decoded = json.loads(payload)
                if isinstance(decoded, dict) and decoded.get("ok") is False:
                    raise BotAPIError(str(decoded.get("error", "bot API error")))
                if isinstance(decoded, dict) and "result" in decoded:
                    return decoded["result"]
                return decoded
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode(errors="replace")
            raise BotAPIError(detail or str(exc), exc.code) from exc
        except urllib.error.URLError as exc:
            raise BotAPIError(str(exc.reason)) from exc



def _source_plaintext_size(source: Any) -> int:
    """Return the remaining byte size of a path or seekable binary stream."""
    if isinstance(source, (str, os.PathLike)):
        return os.path.getsize(os.fspath(source))
    if not source.seekable():
        raise ValueError("size is required for non-seekable streams")
    start = source.tell()
    source.seek(0, os.SEEK_END)
    end = source.tell()
    source.seek(start)
    return end - start


def _stat_snapshot(stream: Any) -> tuple[int, int, int, int] | None:
    """Return identity/size/mtime metadata for a file-backed stream.

    ctime is deliberately excluded: replacing the path while the open handle
    still points at the original inode changes nlink/ctime, but the uploaded
    bytes are unchanged.
    """
    fileno = getattr(stream, "fileno", None)
    if fileno is None:
        return None
    try:
        fd = fileno()
    except (OSError, ValueError, io.UnsupportedOperation):
        return None
    try:
        st = os.fstat(fd)
    except OSError:
        return None
    return (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns)


def _ensure_unchanged(
    stream: Any, snapshot: tuple[int, int, int, int] | None
) -> None:
    if snapshot is None:
        return
    if _stat_snapshot(stream) != snapshot:
        raise ValueError("source changed during upload")


class _LimitedReader:
    """Counts bytes read from a stream and caps them at the declared size."""

    def __init__(
        self, handle: Any, limit: int, *, check_trailing: bool = True
    ) -> None:
        self._handle = handle
        self._limit = limit
        self._check_trailing = check_trailing
        self.count = 0

    def read(self, size: int = -1) -> bytes:
        remaining = self._limit - self.count
        if remaining <= 0:
            return b""
        if size is None or size < 0 or size > remaining:
            size = remaining
        chunk = self._handle.read(size)
        self.count += len(chunk)
        return chunk

    def verify_complete(self) -> None:
        if self.count != self._limit:
            raise ValueError(
                f"stream ended after {self.count} bytes, expected {self._limit}"
            )
        if self._check_trailing and self._handle.read(1):
            raise ValueError(
                f"stream is larger than declared size {self._limit}"
            )

def _multipart_envelope(
    filename: str,
    mime_type: str,
    boundary: str,
    encrypted: bool,
    plaintext_hash: str | None,
) -> tuple[bytes, bytes, str, str]:
    safe_name = filename.replace('"', "").replace("\r", "").replace("\n", "")
    mime_type = mime_type.replace("\r", "").replace("\n", "")
    if not mime_type:
        mime_type = mimetypes.guess_type(safe_name)[0] or "application/octet-stream"
    extra = ""
    if encrypted:
        extra += (
            f'--{boundary}\r\n'
            'Content-Disposition: form-data; name="encrypted"\r\n\r\n'
            "true\r\n"
        )
    if plaintext_hash:
        extra += (
            f'--{boundary}\r\n'
            'Content-Disposition: form-data; name="hash"\r\n\r\n'
            f"{plaintext_hash}\r\n"
        )
    prefix = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="{safe_name}"\r\n'
        f"Content-Type: {mime_type}\r\n\r\n"
    ).encode()
    suffix = f"\r\n{extra}--{boundary}--\r\n".encode()
    return prefix, suffix, safe_name, mime_type


def _bot_file_from_response(
    raw: dict[str, Any], filename: str, mime_type: str, fallback_size: int
) -> BotFile:
    file_data = raw.get("file", raw)
    return BotFile(
        id=str(file_data.get("id", "")),
        original_name=str(file_data.get("originalName", filename)),
        mime_type=str(file_data.get("mimeType", mime_type)),
        size=int(file_data.get("size", fallback_size)),
        hash=str(file_data.get("hash", "")),
    )


def _user(raw: dict[str, Any] | None) -> BotUser:
    return BotUser.from_api(raw or {})


def _file(raw: dict[str, Any]) -> BotFile:
    return BotFile(
        id=str(raw.get("id", "")),
        original_name=str(raw.get("originalName", raw.get("original_name", ""))),
        mime_type=str(raw.get("mimeType", raw.get("mime_type", ""))),
        size=int(raw.get("size", 0)),
        hash=str(raw.get("hash", "")),
    )


def _message(raw: dict[str, Any]) -> BotMessage:
    location = raw.get("location")
    return BotMessage(
        message_id=str(raw.get("message_id", raw.get("messageId", ""))),
        chat_id=str(raw.get("chat_id", raw.get("chatId", ""))),
        from_user=_user(raw.get("from")),
        text=str(raw.get("text", "")),
        date=str(raw.get("date", "")),
        files=[_file(item) for item in (raw.get("files") or [])],
        location=(
            BotLocation(float(location["lat"]), float(location["lng"]))
            if isinstance(location, dict)
            else None
        ),
        encrypted=bool(raw.get("encrypted", False)),
        reply_markup=raw.get("reply_markup")
        if isinstance(raw.get("reply_markup"), dict)
        else None,
        encrypted_payload=str(raw.get("encrypted_payload", "")),
    )
