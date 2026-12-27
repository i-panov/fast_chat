"""Shared support helpers: config lookup, URL safety, plugin entry points."""

from __future__ import annotations

import http.client
import ipaddress
import logging
import os
import socket
from typing import Any, Optional
from urllib.parse import urlparse
from urllib.request import HTTPHandler, HTTPRedirectHandler, HTTPSHandler, build_opener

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


def _build_pinned_opener(scheme: str, pinned_ip: str):
    """Build an opener that connects to ``pinned_ip`` without re-resolving DNS."""

    class PinnedHTTPHandler(HTTPHandler):
        def http_open(self, req):
            class PinnedHTTPConnection(http.client.HTTPConnection):
                def connect(self):
                    self.sock = socket.create_connection(
                        (pinned_ip, self.port), self.timeout
                    )

            return self.do_open(PinnedHTTPConnection, req)

    class PinnedHTTPSHandler(HTTPSHandler):
        def https_open(self, req):
            context = self._context

            class PinnedHTTPSConnection(http.client.HTTPSConnection):
                def connect(self):
                    sock = socket.create_connection(
                        (pinned_ip, self.port), self.timeout
                    )
                    self.sock = context.wrap_socket(
                        sock, server_hostname=self.host
                    )

            return self.do_open(
                PinnedHTTPSConnection,
                req,
                context=context,
                check_hostname=self._check_hostname,
            )

    handlers = [_NoRedirect]
    if scheme == "https":
        handlers.append(PinnedHTTPSHandler)
    else:
        handlers.append(PinnedHTTPHandler)
    return build_opener(*handlers)


def _is_loopback_host(hostname: str) -> bool:
    if hostname.lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(hostname).is_loopback
    except ValueError:
        return False


def _is_allowed_base_url(base_url: str) -> bool:
    parsed = urlparse(base_url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        return False
    if parsed.scheme == "https":
        return True
    return _is_loopback_host(parsed.hostname)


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
        except Exception:  # a missing scoped secret must not break auth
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
        except Exception:  # optional scoped secret
            logger.debug("scoped boolean lookup failed", exc_info=True)

    raw = os.getenv(env)
    if raw is not None and raw.strip() != "":
        return raw.strip().lower() in {"true", "1", "yes", "on"}

    return default


def _resolve_public_addresses(url: str) -> list[str] | None:
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        return None
    try:
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        addresses = socket.getaddrinfo(parsed.hostname, port)
    except (OSError, ValueError):
        return None
    resolved: list[str] = []
    for address in addresses:
        try:
            ip = ipaddress.ip_address(address[4][0])
        except ValueError:
            return None
        if not ip.is_global or ip.is_multicast:
            return None
        resolved.append(str(ip))
    return resolved or None


def _is_safe_public_url(url: str) -> bool:
    return _resolve_public_addresses(url) is not None


def _open_public_url(url: str, timeout: float = 60):
    """Validate and open a public URL, pinning the resolved IP for the request.

    DNS is resolved once; the connection is made to that exact address so a
    second lookup cannot rebind the hostname to a private address between the
    check and the fetch.
    """
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ValueError("only http(s) URLs are supported")
    addresses = _resolve_public_addresses(url)
    if not addresses:
        raise ValueError("URL is not publicly routable")
    opener = _build_pinned_opener(parsed.scheme, addresses[0])
    return opener.open(url, timeout=timeout)


def check_requirements() -> bool:
    # Hermes calls this before it has the configured PlatformConfig. The
    # config-only path is checked by validate_config instead.
    return True


def validate_config(config: PlatformConfig) -> bool:
    if not _env_or_extra(config, "FASTCHAT_BOT_TOKEN", "token"):
        return False
    base_url = _env_or_extra(
        config, "FASTCHAT_BOT_BASE_URL", "base_url", DEFAULT_BASE_URL
    ).rstrip("/")
    return _is_allowed_base_url(base_url)


def _env_enablement() -> Optional[dict[str, Any]]:
    token = os.getenv("FASTCHAT_BOT_TOKEN", "").strip()
    if not token:
        return None
    extra: dict[str, Any] = {"token": token}
    base_url = os.getenv("FASTCHAT_BOT_BASE_URL", "").strip()
    if base_url:
        extra["base_url"] = base_url.rstrip("/")
    return extra
