"""Exec-approval prompts: texts, i18n helpers and pending-card state."""

from __future__ import annotations

from typing import Optional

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
