"""E2EE primitives shared with the Fast Chat TypeScript SDK.

The wire format is the same as the browser client:

* message content is a JSON object encrypted with XChaCha20-Poly1305;
* the random message key is wrapped for every participant's master key;
* the payload is JSON ``{"v":3,...}`` with an identity signature;
* callback data sent to a bot is ``"fcbenc:" + base64(sealed data)``.
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import os
import struct
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any, BinaryIO

from nacl.bindings import (
    crypto_aead_xchacha20poly1305_ietf_ABYTES,
    crypto_aead_xchacha20poly1305_ietf_decrypt,
    crypto_aead_xchacha20poly1305_ietf_encrypt,
    crypto_aead_xchacha20poly1305_ietf_KEYBYTES,
    crypto_aead_xchacha20poly1305_ietf_NPUBBYTES,
    crypto_box_easy,
    crypto_box_keypair,
    crypto_box_open_easy,
    crypto_box_seal,
    crypto_box_seal_open,
)
from nacl.signing import SigningKey, VerifyKey


class SenderIdentityChangedError(ValueError):
    """A peer identity key does not match the locally pinned TOFU value."""


@dataclass(frozen=True, slots=True)
class EncryptionKeyPair:
    public_key: str
    private_key: str


@dataclass(frozen=True, slots=True)
class DeviceKey:
    id: str
    public_key: str
    key_version: int = 1


@dataclass(frozen=True, slots=True)
class FileKey:
    nonce: str
    key: str


@dataclass(frozen=True, slots=True)
class ChannelKey:
    """Per-channel signing and encryption key pair.

    The private halves are a 32-byte Ed25519 seed and a 32-byte X25519 key, the
    same shape the browser encrypts into the admin envelopes.
    """

    sign_public_key: str
    sign_private_key: str
    box_public_key: str
    box_private_key: str


def generate_key_pair() -> EncryptionKeyPair:
    public, private = crypto_box_keypair()
    return EncryptionKeyPair(_b64(public), _b64(private))


def generate_signing_key_pair() -> EncryptionKeyPair:
    key = SigningKey.generate()
    return EncryptionKeyPair(
        _b64(bytes(key.verify_key)), _b64(bytes(key))
    )


def message_aad(
    chat_id: str, message_id: str, from_id: str, thread_id: str | None = None
) -> str:
    return "|".join([chat_id, message_id, from_id, thread_id or ""])


def channel_aad(
    chat_id: str, message_id: str, thread_id: str | None = None
) -> str:
    return "|".join([chat_id, message_id, "channel", thread_id or ""])


def channel_post_binding(
    aad: str,
    version: int,
    sign_public_key: str,
    box_public_key: str,
    nonce: str,
    ciphertext: str,
) -> str:
    return "|".join(
        [
            aad,
            "channel-post",
            str(version),
            sign_public_key,
            box_public_key,
            nonce,
            ciphertext,
        ]
    )


def channel_key_binding(
    chat_id: str, version: int, sign_public_key: str, box_public_key: str
) -> str:
    return ":".join(
        ["channel-key", chat_id, str(version), sign_public_key, box_public_key]
    )


def generate_channel_key() -> ChannelKey:
    signing = SigningKey.generate()
    box_public, box_private = crypto_box_keypair()
    return ChannelKey(
        sign_public_key=_b64(bytes(signing.verify_key)),
        sign_private_key=_b64(bytes(signing)),
        box_public_key=_b64(box_public),
        box_private_key=_b64(box_private),
    )


def seal_channel_key(
    channel_key: ChannelKey, devices: list[DeviceKey]
) -> list[dict[str, Any]]:
    """Seal the channel private halves into one envelope per admin device."""
    secret = json.dumps(
        {
            "signPrivateKey": channel_key.sign_private_key,
            "boxPrivateKey": channel_key.box_private_key,
            "signPublicKey": channel_key.sign_public_key,
            "boxPublicKey": channel_key.box_public_key,
        },
        separators=(",", ":"),
    ).encode()
    return [
        {
            "keyId": device.id,
            "keyVersion": max(1, device.key_version),
            "box": _b64(crypto_box_seal(secret, _unb64(device.public_key))),
        }
        for device in devices
    ]


def channel_key_binding_signature(
    identity_key: EncryptionKeyPair, binding: str, publisher_key: str
) -> str:
    signature = SigningKey(_unb64(identity_key.private_key)[:32]).sign(
        f"{binding}|{publisher_key}".encode()
    ).signature
    return _b64(signature)


def verify_channel_key_record(
    record: dict[str, Any],
    *,
    pinned_publisher_identity_key: str | None = None,
) -> None:
    binding = channel_key_binding(
        str(record.get("chatId", "")),
        int(record.get("version", 0)),
        str(record.get("signPublicKey", "")),
        str(record.get("boxPublicKey", "")),
    )
    publisher_key = str(record.get("publisherKey", ""))
    identity_key = str(record.get("publisherIdentityKey", ""))
    signature = str(record.get("publisherIdentitySig", ""))
    if pinned_publisher_identity_key is not None and not same_public_key(
        identity_key, pinned_publisher_identity_key
    ):
        raise SenderIdentityChangedError(
            "channel key publisher identity key changed"
        )
    try:
        VerifyKey(_unb64(identity_key)).verify(
            f"{binding}|{publisher_key}".encode(), _unb64(signature)
        )
    except Exception as exc:
        raise ValueError("channel key publisher signature is invalid") from exc


def open_channel_key(
    record: dict[str, Any],
    key_id: str,
    encryption_key: EncryptionKeyPair,
    *,
    pinned_publisher_identity_key: str | None = None,
) -> ChannelKey:
    verify_channel_key_record(
        record,
        pinned_publisher_identity_key=pinned_publisher_identity_key,
    )
    for envelope in record.get("envelopes") or []:
        if str(envelope.get("keyId", "")) != key_id:
            continue
        try:
            plain = crypto_box_seal_open(
                _unb64(str(envelope["box"])),
                _unb64(encryption_key.public_key),
                _unb64(encryption_key.private_key),
            )
            secret = json.loads(plain.decode())
            sign_public = str(record["signPublicKey"])
            box_public = str(record["boxPublicKey"])
            if secret.get("signPublicKey") not in (None, sign_public):
                continue
            if secret.get("boxPublicKey") not in (None, box_public):
                continue
            return ChannelKey(
                sign_public_key=sign_public,
                sign_private_key=str(secret["signPrivateKey"]),
                box_public_key=box_public,
                box_private_key=str(secret["boxPrivateKey"]),
            )
        except Exception:  # noqa: BLE001, S112 - an unreadable envelope is skipped
            continue
    raise ValueError("channel key has no readable envelope for this bot")


def sign_channel_post(channel_key: ChannelKey, binding: str) -> str:
    signature = SigningKey(_unb64(channel_key.sign_private_key)[:32]).sign(
        binding.encode()
    ).signature
    return _b64(signature)


def verify_channel_post(
    sign_public_key: str, binding: str, signature: str
) -> None:
    try:
        VerifyKey(_unb64(sign_public_key)).verify(
            binding.encode(), _unb64(signature)
        )
    except Exception as exc:
        raise ValueError("channel post signature is invalid") from exc


def encrypt_channel_content(
    content: dict[str, Any],
    devices: list[DeviceKey],
    *,
    channel_key: ChannelKey,
    channel_key_version: int,
    author_id: str,
    identity_key: EncryptionKeyPair,
    author_devices: list[DeviceKey],
    binding: dict[str, str],
) -> tuple[str, str]:
    """Encrypt and sign an anonymous v4 channel post."""
    if not devices:
        raise ValueError("no channel subscriber device keys")
    if not author_devices:
        raise ValueError("no channel admin device keys")
    message_key = os.urandom(crypto_aead_xchacha20poly1305_ietf_KEYBYTES)
    nonce = os.urandom(crypto_aead_xchacha20poly1305_ietf_NPUBBYTES)
    aad = channel_aad(
        binding["chatId"], binding["messageId"], binding.get("threadId")
    )
    plaintext = json.dumps(content, separators=(",", ":")).encode()
    ciphertext = crypto_aead_xchacha20poly1305_ietf_encrypt(
        plaintext, aad.encode(), nonce, message_key
    )
    nonce_b64 = _b64(nonce)
    ciphertext_b64 = _b64(ciphertext)
    envelopes = [
        {
            "keyId": device.id,
            "keyVersion": max(1, device.key_version),
            "box": _b64(crypto_box_seal(message_key, _unb64(device.public_key))),
        }
        for device in devices
    ]
    post_binding = channel_post_binding(
        aad,
        channel_key_version,
        channel_key.sign_public_key,
        channel_key.box_public_key,
        nonce_b64,
        ciphertext_b64,
    )
    author_sig = SigningKey(_unb64(identity_key.private_key)[:32]).sign(
        f"{post_binding}|{author_id}".encode()
    ).signature
    author_record = json.dumps(
        {
            "authorId": author_id,
            "identityKey": identity_key.public_key,
            "identitySig": _b64(author_sig),
        },
        separators=(",", ":"),
    ).encode()
    author_envelopes = [
        {
            "keyId": device.id,
            "keyVersion": max(1, device.key_version),
            "box": _b64(
                crypto_box_seal(author_record, _unb64(device.public_key))
            ),
        }
        for device in author_devices
    ]
    payload = {
        "v": 4,
        "nonce": nonce_b64,
        "channelKeyVersion": channel_key_version,
        "channelSignKey": channel_key.sign_public_key,
        "channelBoxKey": channel_key.box_public_key,
        "signature": sign_channel_post(channel_key, post_binding),
        "envelopes": envelopes,
        "authorEnvelopes": author_envelopes,
    }
    return ciphertext_b64, json.dumps(payload, separators=(",", ":"))


def decrypt_channel_content(
    text: str,
    encrypted_payload: str,
    key_id: str,
    key: EncryptionKeyPair,
    binding: dict[str, str],
    *,
    pinned_sign_public_key: str | None = None,
    pinned_box_public_key: str | None = None,
) -> dict[str, Any]:
    """Open a v4 channel post; the channel signature is verified first."""
    payload = json.loads(encrypted_payload)
    if payload.get("v") != 4:
        raise ValueError("unsupported encrypted payload version")
    if pinned_sign_public_key is not None and not same_public_key(
        str(payload.get("channelSignKey", "")), pinned_sign_public_key
    ):
        raise ValueError("channel post sign key does not match the pinned key")
    if pinned_box_public_key is not None and not same_public_key(
        str(payload.get("channelBoxKey", "")), pinned_box_public_key
    ):
        raise ValueError("channel post box key does not match the pinned key")
    aad = channel_aad(
        binding["chatId"], binding["messageId"], binding.get("threadId")
    )
    post_binding = channel_post_binding(
        aad,
        int(payload["channelKeyVersion"]),
        str(payload["channelSignKey"]),
        str(payload["channelBoxKey"]),
        str(payload["nonce"]),
        text,
    )
    verify_channel_post(
        str(payload["channelSignKey"]), post_binding, str(payload["signature"])
    )
    for envelope in payload.get("envelopes", []):
        if str(envelope.get("keyId", "")) != key_id:
            continue
        try:
            message_key = crypto_box_seal_open(
                _unb64(str(envelope["box"])),
                _unb64(key.public_key),
                _unb64(key.private_key),
            )
            plaintext = crypto_aead_xchacha20poly1305_ietf_decrypt(
                _unb64(text),
                aad.encode(),
                _unb64(str(payload["nonce"])),
                message_key,
            )
            return json.loads(plaintext.decode())
        except Exception:  # noqa: BLE001, S112 - try next envelope
            continue
    raise ValueError("no channel envelope for this key")


def encrypt_content(
    content: dict[str, Any],
    devices: list[DeviceKey],
    *,
    sender_key: EncryptionKeyPair,
    identity_key: EncryptionKeyPair,
    binding: dict[str, str],
) -> tuple[str, str]:
    """Return (base64 ciphertext, encryptedPayload JSON)."""
    if not devices:
        raise ValueError("no recipient device keys")
    message_key = os.urandom(
        crypto_aead_xchacha20poly1305_ietf_KEYBYTES
    )
    nonce = os.urandom(crypto_aead_xchacha20poly1305_ietf_NPUBBYTES)
    aad = message_aad(
        binding["chatId"],
        binding["messageId"],
        binding["fromId"],
        binding.get("threadId"),
    )
    plaintext = json.dumps(content, separators=(",", ":")).encode()
    ciphertext = crypto_aead_xchacha20poly1305_ietf_encrypt(
        plaintext, aad.encode(), nonce, message_key
    )
    envelopes = []
    for device in devices:
        envelope_nonce = os.urandom(24)
        envelopes.append(
            {
                "keyId": device.id,
                "keyVersion": max(1, device.key_version),
                "box": _b64(
                    crypto_box_easy(
                        message_key,
                        envelope_nonce,
                        _unb64(device.public_key),
                        _unb64(sender_key.private_key),
                    )
                ),
                "nonce": _b64(envelope_nonce),
            }
        )
    signature = SigningKey(_unb64(identity_key.private_key)[:32]).sign(
        f"{aad}|{sender_key.public_key}".encode()
    ).signature
    payload = {
        "v": 3,
        "nonce": _b64(nonce),
        "senderKey": sender_key.public_key,
        "identityKey": identity_key.public_key,
        "identitySig": _b64(signature),
        "envelopes": envelopes,
    }
    return _b64(ciphertext), json.dumps(payload, separators=(",", ":"))

def decrypt_content(
    text: str,
    encrypted_payload: str,
    key_id: str,
    key: EncryptionKeyPair,
    binding: dict[str, str],
    *,
    pinned_identity_key: str | None = None,
    pinned_sender_key: str | None = None,
) -> dict[str, Any]:
    """Open the envelope addressed to key_id and decrypt v3 content."""
    payload = json.loads(encrypted_payload)
    if payload.get("v") != 3:
        raise ValueError("unsupported encrypted payload version")
    sender_key = payload.get("senderKey")
    identity_key = payload.get("identityKey")
    identity_sig = payload.get("identitySig")
    if not all(isinstance(value, str) for value in (
        sender_key, identity_key, identity_sig
    )):
        raise ValueError("v3 message is missing its sender binding")
    if pinned_identity_key is not None and not same_public_key(
        identity_key, pinned_identity_key
    ):
        raise SenderIdentityChangedError()
    if pinned_sender_key is not None and not same_public_key(
        sender_key, pinned_sender_key
    ):
        raise SenderIdentityChangedError("sender encryption key changed")

    aad = message_aad(
        binding["chatId"],
        binding["messageId"],
        binding["fromId"],
        binding.get("threadId"),
    )
    try:
        VerifyKey(_unb64(identity_key)).verify(
            f"{aad}|{sender_key}".encode(), _unb64(identity_sig)
        )
    except Exception as exc:
        raise ValueError("sender identity signature is invalid") from exc

    for envelope in payload.get("envelopes", []):
        if str(envelope.get("keyId", "")) != key_id:
            continue
        try:
            message_key = crypto_box_open_easy(
                _unb64(str(envelope["box"])),
                _unb64(str(envelope["nonce"])),
                _unb64(sender_key),
                _unb64(key.private_key),
            )
            plaintext = crypto_aead_xchacha20poly1305_ietf_decrypt(
                _unb64(text),
                aad.encode(),
                _unb64(str(payload["nonce"])),
                message_key,
            )
            return json.loads(plaintext.decode())
        except Exception:  # noqa: BLE001, S112 - an envelope that is not ours is simply skipped
            continue
    raise ValueError("no matching bot envelope")

_CALLBACK_V2_PREFIX = "fcbenc:v2:"
_CALLBACK_V2_DOMAIN = "fastchat-callback-v2"
_CALLBACK_MAX_LENGTH = 256


def _callback_key_from_identity(seed_private_key: str) -> bytes:
    raw = _unb64(seed_private_key)
    seed = raw[:32] if len(raw) >= 32 else raw
    return hashlib.blake2b(
        f"{_CALLBACK_V2_DOMAIN}|".encode() + seed, digest_size=32
    ).digest()


def _callback_aad(binding: dict[str, str]) -> bytes:
    return "|".join(
        [_CALLBACK_V2_DOMAIN, binding["chatId"], binding["messageId"]]
    ).encode()


def encrypt_callback_data(
    data: str,
    bot_public_key: str,
    *,
    identity_key: EncryptionKeyPair | None = None,
    binding: dict[str, str] | None = None,
) -> str:
    if identity_key is not None or binding is not None:
        if identity_key is None or binding is None:
            raise ValueError(
                "authenticated callback data requires both identity_key and binding"
            )
        nonce = os.urandom(crypto_aead_xchacha20poly1305_ietf_NPUBBYTES)
        ciphertext = crypto_aead_xchacha20poly1305_ietf_encrypt(
            data.encode(),
            _callback_aad(binding),
            nonce,
            _callback_key_from_identity(identity_key.private_key),
        )
        encrypted = _CALLBACK_V2_PREFIX + _b64(nonce + ciphertext)
    else:
        # Legacy unauthenticated format: kept for callers that only have the
        # bot public key. BotClient never uses it in E2EE mode.
        encrypted = "fcbenc:" + _b64(
            crypto_box_seal(data.encode(), _unb64(bot_public_key))
        )
    if len(encrypted) > _CALLBACK_MAX_LENGTH:
        raise ValueError("encrypted callback data is too long (max 256 chars)")
    return encrypted


def decrypt_callback_data(
    data: str,
    key: EncryptionKeyPair,
    *,
    identity_key: EncryptionKeyPair | None = None,
    binding: dict[str, str] | None = None,
    allow_legacy: bool = True,
) -> str:
    if data.startswith(_CALLBACK_V2_PREFIX):
        if identity_key is None or binding is None:
            raise ValueError(
                "decrypting authenticated callback data requires identity_key and binding"
            )
        combined = _unb64(data[len(_CALLBACK_V2_PREFIX) :])
        nonce_size = crypto_aead_xchacha20poly1305_ietf_NPUBBYTES
        if len(combined) <= nonce_size:
            raise ValueError("invalid authenticated callback data")
        plaintext = crypto_aead_xchacha20poly1305_ietf_decrypt(
            combined[nonce_size:],
            _callback_aad(binding),
            combined[:nonce_size],
            _callback_key_from_identity(identity_key.private_key),
        )
        return plaintext.decode()
    if not data.startswith("fcbenc:"):
        return data
    if not allow_legacy:
        raise ValueError("legacy unauthenticated callback data is not accepted")
    plaintext = crypto_box_seal_open(
        _unb64(data[len("fcbenc:") :]),
        _unb64(key.public_key),
        _unb64(key.private_key),
    )
    return plaintext.decode()


def encrypt_reply_markup(
    markup: dict[str, Any] | None,
    bot_public_key: str,
    *,
    identity_key: EncryptionKeyPair | None = None,
    binding: dict[str, str] | None = None,
) -> dict[str, Any] | None:
    if markup is None:
        return None
    rows = []
    for row in markup.get("inline_keyboard", []):
        buttons = []
        for button in row:
            item: dict[str, Any] = {"text": str(button.get("text", ""))}
            if "callback_data" in button:
                item["callback_data"] = encrypt_callback_data(
                    str(button["callback_data"]),
                    bot_public_key,
                    identity_key=identity_key,
                    binding=binding,
                )
            if "url" in button:
                url = str(button["url"])
                if not url.startswith(("http://", "https://")):
                    raise ValueError("inline keyboard URL must be http(s)")
                item["url"] = url
            buttons.append(item)
        rows.append(buttons)
    return {"inline_keyboard": rows}


def same_public_key(left: str, right: str) -> bool:
    if left == right:
        return True
    try:
        left_bytes = _unb64(left)
        right_bytes = _unb64(right)
    except Exception:  # noqa: BLE001 - malformed bases fall back to text equality
        return False
    return len(left_bytes) == len(right_bytes) and left_bytes == right_bytes


def _b64(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode().rstrip("=")


def _unb64(value: str) -> bytes:
    padded = value + "=" * (-len(value) % 4)
    return base64.urlsafe_b64decode(padded)


def sign_account_key_binding(
    identity_key: EncryptionKeyPair, public_key: str, version: int
) -> str:
    """Sign the canonical padded standard-base64 account public key."""
    canonical = base64.b64encode(_unb64(public_key)).decode()
    message = f"account-key:{max(1, int(version))}|{canonical}".encode()
    signature = SigningKey(_unb64(identity_key.private_key)[:32]).sign(message).signature
    return _b64(signature)


def generate_file_key() -> FileKey:
    return FileKey(
        _b64(os.urandom(crypto_aead_xchacha20poly1305_ietf_NPUBBYTES)),
        _b64(os.urandom(crypto_aead_xchacha20poly1305_ietf_KEYBYTES)),
    )


# Chunked E2EE file format, identical to packages/shared/src/e2ee/file-crypto.ts:
#   FILE_MAGIC || [uint32 BE ciphertext_len][ciphertext]*
# Plaintext chunks are FILE_CHUNK_SIZE bytes; every chunk except the last is
# exactly that size and the last is shorter, including an empty terminal chunk
# when the plaintext is empty or a multiple of FILE_CHUNK_SIZE.
# The nonce for chunk i is the base nonce with big-endian uint64 i XORed into
# its last 8 bytes; AAD is FILE_MAGIC || uint64 BE i.
# Absence of FILE_MAGIC means the legacy whole-file AEAD format.
FILE_MAGIC = b"FCFILE01"
FILE_CHUNK_SIZE = 4 * 1024 * 1024
MAX_LEGACY_FILE_BYTES = 64 * 1024 * 1024
_FILE_TAG_BYTES = crypto_aead_xchacha20poly1305_ietf_ABYTES
_MAX_CHUNK_CIPHERTEXT = FILE_CHUNK_SIZE + _FILE_TAG_BYTES


def chunked_ciphertext_size(plaintext_size: int) -> int:
    """Exact ciphertext size produced by iter_encrypt_file for this size."""
    if plaintext_size < 0:
        raise ValueError("plaintext_size must be non-negative")
    chunks = plaintext_size // FILE_CHUNK_SIZE + 1
    return (
        len(FILE_MAGIC)
        + plaintext_size
        + chunks * (4 + _FILE_TAG_BYTES)
    )


def _chunk_nonce(base_nonce: bytes, index: int) -> bytes:
    suffix = bytes(
        byte ^ mask
        for byte, mask in zip(
            base_nonce[-8:], struct.pack(">Q", index), strict=True
        )
    )
    return base_nonce[:-8] + suffix


def _chunk_aad(index: int) -> bytes:
    return FILE_MAGIC + struct.pack(">Q", index)


def _read_up_to(reader: BinaryIO, size: int) -> bytes:
    parts: list[bytes] = []
    remaining = size
    while remaining > 0:
        chunk = reader.read(remaining)
        if not chunk:
            break
        parts.append(chunk)
        remaining -= len(chunk)
    if len(parts) == 1:
        return parts[0]
    return b"".join(parts)


def _read_exact(reader: BinaryIO, size: int, what: str) -> bytes:
    data = _read_up_to(reader, size)
    if len(data) != size:
        raise ValueError(f"truncated encrypted file: missing {what}")
    return data


def iter_encrypt_file(reader: BinaryIO, file_key: FileKey) -> Iterator[bytes]:
    """Encrypt a binary stream in FILE_CHUNK_SIZE chunks, yielding wire bytes."""
    key = _unb64(file_key.key)
    base_nonce = _unb64(file_key.nonce)
    yield FILE_MAGIC
    index = 0
    while True:
        chunk = _read_up_to(reader, FILE_CHUNK_SIZE)
        ciphertext = crypto_aead_xchacha20poly1305_ietf_encrypt(
            chunk,
            _chunk_aad(index),
            _chunk_nonce(base_nonce, index),
            key,
        )
        yield struct.pack(">I", len(ciphertext)) + ciphertext
        if len(chunk) < FILE_CHUNK_SIZE:
            return
        index += 1


def iter_decrypt_file(
    reader: BinaryIO,
    file_key: FileKey,
    *,
    max_legacy_bytes: int = MAX_LEGACY_FILE_BYTES,
) -> Iterator[bytes]:
    """Decrypt a chunked E2EE file stream; accepts the legacy AEAD format.

    Yields plaintext pieces (one per chunk); the last piece may be empty.
    Legacy whole-file ciphertext must be buffered for AEAD verification, so it
    is capped at ``max_legacy_bytes`` (64 MiB by default).
    """
    if max_legacy_bytes < 0:
        raise ValueError("max_legacy_bytes must be non-negative")
    key = _unb64(file_key.key)
    base_nonce = _unb64(file_key.nonce)
    magic = _read_up_to(reader, len(FILE_MAGIC))
    if magic != FILE_MAGIC:
        remaining = max(0, max_legacy_bytes - len(magic))
        rest = _read_up_to(reader, remaining + 1)
        if len(magic) + len(rest) > max_legacy_bytes:
            raise ValueError("legacy encrypted file is too large")
        yield crypto_aead_xchacha20poly1305_ietf_decrypt(
            magic + rest, None, base_nonce, key
        )
        return
    index = 0
    while True:
        header = _read_exact(reader, 4, "chunk length")
        length = struct.unpack(">I", header)[0]
        if length < _FILE_TAG_BYTES or length > _MAX_CHUNK_CIPHERTEXT:
            raise ValueError("invalid encrypted chunk length")
        ciphertext = _read_exact(reader, length, "chunk ciphertext")
        plaintext = crypto_aead_xchacha20poly1305_ietf_decrypt(
            ciphertext,
            _chunk_aad(index),
            _chunk_nonce(base_nonce, index),
            key,
        )
        if len(plaintext) < FILE_CHUNK_SIZE:
            if reader.read(1):
                raise ValueError("trailing data after encrypted file")
            yield plaintext
            return
        yield plaintext
        index += 1


def encrypt_file_bytes(data: bytes, file_key: FileKey) -> bytes:
    return b"".join(iter_encrypt_file(io.BytesIO(data), file_key))


def decrypt_file_bytes(data: bytes, file_key: FileKey) -> bytes:
    return b"".join(iter_decrypt_file(io.BytesIO(data), file_key))
