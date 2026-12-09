"""Shared support helpers: config lookup, URL safety, plugin entry points."""

from __future__ import annotations

import ipaddress
import logging
import os
import socket
from typing import Any, Optional
from urllib.parse import urlparse
from urllib.request import HTTPRedirectHandler, build_opener

from gateway.config import PlatformConfig

try:  # pragma: no cover - Hermes >= 0.7 exposes scoped profile secrets.
    from gateway.platforms._shared import extra_or_secret as _extra_or_secret
except Exception:  # noqa: BLE001 - the import is optional on older Hermes
    _extra_or_secret = None

logger = logging.getLogger(__name__)

DEFAULT_BASE_URL = "http://localhost:8080"


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_NO_REDIRECT_OPENER = build_opener(_NoRedirect)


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
