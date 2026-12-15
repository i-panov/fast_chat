from __future__ import annotations

import contextlib
import hashlib
import json
import logging
import mimetypes
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Any, Callable

from .crypto import (
    ChannelKey,
    DeviceKey,
    EncryptionKeyPair,
    FileKey,
    channel_key_binding,
    channel_key_binding_signature,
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
    open_channel_key,
    seal_channel_key,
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
        self._request(
            "PUT",
            "/api/bot-api/encryption-key",
            {
                "publicKey": encryption_key.public_key,
                "identityPublicKey": identity_key.public_key,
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

    def get_user_device_keys(self, user_id: str) -> list[DeviceKey]:
        raw = self._request(
            "POST",
            "/api/bot-api/getUserDeviceKeys",
            {"userId": user_id},
        )
        if not isinstance(raw, list):
            return []
        return [
            DeviceKey(
                id=str(item.get("id", "")),
                public_key=str(item.get("publicKey", "")),
                key_version=int(item.get("keyVersion", 1) or 1),
            )
            for item in raw
            if item.get("id") and item.get("publicKey")
        ]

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
        files: list[dict[str, Any]] | None = None,
        location: dict[str, float] | None = None,
        reply_markup: dict[str, Any] | None = None,
    ) -> BotMessage:
        mode = self._require_mode()
        if mode == "e2ee" and self.encryption_key is None:
            raise BotAPIError("bot is in e2ee mode; an encryption key is required")
        file_ids: list[str] = []
        file_keys: dict[str, FileKey] = {}
        file_meta: dict[str, Any] = {}
        for file in files or []:
            data = bytes(file["data"])
            name = str(file["name"])
            mime_type = str(file.get("mime_type", "application/octet-stream"))
            if mode == "e2ee":
                key = generate_file_key()
                file_hash = hashlib.sha256(data).hexdigest()
                uploaded = self.upload_file(
                    encrypt_file_bytes(data, key), name, mime_type,
                    encrypted=True, plaintext_hash=file_hash,
                )
                file_keys[file_hash] = key
                file_meta[file_hash] = {
                    "mimeType": mime_type, "name": name, "size": len(data),
                }
            else:
                uploaded = self.upload_file(data, name, mime_type)
            file_ids.append(uploaded.id)
        return self.send_message(
            chat_id,
            text,
            reply_markup=reply_markup,
            files=file_ids or None,
            location=location,
            file_keys=file_keys or None,
            file_meta=file_meta or None,
        )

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
        markup = encrypt_reply_markup(reply_markup, self.encryption_key.public_key)
        if markup is not None:
            content["replyMarkup"] = markup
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
    ) -> BotMessage:
        """Post to a channel the bot admins.

        Plaintext channels go through the normal send path. E2EE channels are
        encrypted to every subscriber; the author travels only to the admins.
        """
        mode = self._require_mode()
        if mode == "server":
            body: dict[str, Any] = {"chat_id": chat_id, "text": text}
            if reply_markup is not None:
                body["reply_markup"] = reply_markup
            return _message(self._request("POST", "/api/bot-api/sendMessage", body))

        message_id = uuid.uuid4().hex
        ciphertext, payload = self._encrypt_channel_post(
            chat_id, message_id, text, reply_markup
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
            },
        )
        message = _message(raw)
        message.text = text
        message.reply_markup = reply_markup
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
            chat_id, message_id, text, reply_markup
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
            user_id = self._chat_users.get(chat_id)
            if user_id is None:
                raise BotAPIError("unknown chat user for e2ee reply")
            devices = self.get_user_device_keys(user_id)
            markup = encrypt_reply_markup(
                reply_markup, self.encryption_key.public_key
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
            message_id = uuid.uuid4().hex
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
            devices = self.get_user_device_keys(user_id)
            markup = encrypt_reply_markup(
                reply_markup, self.encryption_key.public_key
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
            devices = self.get_user_device_keys(user_id)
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
        if encrypted and not plaintext_hash:
            raise BotAPIError("plaintext hash is required for encrypted uploads")
        boundary = f"----fastchat{uuid.uuid4().hex}"
        safe_name = filename.replace('"', "").replace("\r", "").replace("\n", "")
        mime_type = mime_type.replace("\r", "").replace("\n", "")
        if not mime_type:
            mime_type = (
                mimetypes.guess_type(safe_name)[0] or "application/octet-stream"
            )
        extra = ""
        if encrypted:
            extra += f'--{boundary}\r\nContent-Disposition: form-data; name="encrypted"\r\n\r\ntrue\r\n'
        if plaintext_hash:
            extra += f'--{boundary}\r\nContent-Disposition: form-data; name="hash"\r\n\r\n{plaintext_hash}\r\n'
        body = (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="file"; filename="{safe_name}"\r\n'
            f"Content-Type: {mime_type}\r\n\r\n"
        ).encode() + data + f"\r\n{extra}--{boundary}--\r\n".encode()
        raw = self._request(
            "POST",
            "/api/bot-api/uploadFile",
            raw_body=body,
            content_type=f"multipart/form-data; boundary={boundary}",
        )
        file_data = raw.get("file", raw)
        return BotFile(
            id=str(file_data.get("id", "")),
            original_name=str(file_data.get("originalName", filename)),
            mime_type=str(file_data.get("mimeType", mime_type)),
            size=int(file_data.get("size", len(data))),
            hash=str(file_data.get("hash", "")),
        )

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
        max_bytes: int = 50 * 1024 * 1024,
    ) -> bytes:
        return self._request(
            "GET",
            f"/api/bot-api/files/{urllib.parse.quote(file_id)}",
            raw_response=True,
            max_bytes=max_bytes,
        )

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
            except Exception:  # noqa: BLE001 - any transport error must keep the poller alive
                if stop is not None and stop():
                    return
                time.sleep(backoff)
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
                        time.sleep(backoff)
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
                    message.text = "[encrypted message]"
                else:
                    try:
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
                        )
                        message.text = str(content.get("text", ""))
                        markup = content.get("replyMarkup")
                        message.reply_markup = (
                            markup if isinstance(markup, dict) else None
                        )
                        location = content.get("location")
                        if isinstance(location, dict):
                            with contextlib.suppress(KeyError, TypeError, ValueError):
                                message.location = BotLocation(
                                    float(location["lat"]), float(location["lng"])
                                )
                        if isinstance(content.get("fileKeys"), dict):
                            message.file_keys = {
                                str(key): FileKey(
                                    nonce=str(value["nonce"]),
                                    key=str(value["key"]),
                                )
                                for key, value in content["fileKeys"].items()
                                if isinstance(value, dict)
                                and "nonce" in value
                                and "key" in value
                            }
                        if isinstance(content.get("fileMeta"), dict):
                            message.file_meta = content["fileMeta"]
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
                    except Exception:  # noqa: BLE001 - a bad envelope must not kill the update batch
                        message.undecryptable = True
                        message.text = "[encrypted message]"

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
            if self.encryption_key is not None:
                try:
                    callback.data = decrypt_callback_data(
                        callback.data, self.encryption_key
                    )
                except Exception:  # noqa: BLE001 - an undecryptable callback is reported to the caller
                    callback.undecryptable = True
            elif callback.data.startswith("fcbenc:"):
                callback.undecryptable = True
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
        raw_body: bytes | None = None,
        content_type: str | None = None,
        timeout: float | None = None,
        raw_response: bool = False,
        max_bytes: int | None = None,
    ):
        data = raw_body
        headers = {"Authorization": f"Bearer {self.token}"}
        if body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        elif content_type is not None:
            headers["Content-Type"] = content_type

        # __init__ rejects anything but absolute http(s) base URLs, so a
        # file:/custom scheme cannot reach urlopen here.
        req = urllib.request.Request(  # noqa: S310
            self.base_url + path,
            data=data,
            headers=headers,
            method=method,
        )
        try:
            with urllib.request.urlopen(  # noqa: S310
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
