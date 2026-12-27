"""Process-wide storage: chat credentials, Hermes home, bot E2EE key files."""

from __future__ import annotations

import contextlib
import contextvars
import hashlib
import json
import logging
import os
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Optional

try:
    from ._sdk import _SDK_PATH
except ImportError:  # pragma: no cover - top-level loading (py-modules = ["adapter"])
    from _sdk import _SDK_PATH  # noqa: F401 - imported for the sys.path side effect

from fastchat_bot import EncryptionKeyPair

try:  # pragma: no cover - the module only exists inside a Hermes install.
    from hermes_constants import get_hermes_home as _get_hermes_home
except Exception:  # noqa: BLE001 - the import is optional outside Hermes
    _get_hermes_home = None

logger = logging.getLogger(__name__)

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
    now = time.monotonic()
    with _CHAT_CREDENTIALS_LOCK:
        expired = [
            chat_id
            for chat_id, entry in _CHAT_CREDENTIALS.items()
            if now - entry[4] > _CHAT_CREDENTIALS_TTL_SECONDS
        ]
        for chat_id in expired:
            _CHAT_CREDENTIALS.pop(chat_id, None)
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
            except Exception:  # optional Hermes API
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
