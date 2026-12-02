# Chat list: final layout (2026-12-02c)

Source: `frontend/src/components/chat/ChatList.tsx`,
`frontend/src/utils/chat.ts`, `frontend/src/components/chat/RecoveryModal.tsx`
(state after the review fixes).

## Row

- Phone (≤48em): row `minHeight: 80`, vertical padding 12, avatar 44, title
  `md` (16), preview `sm` (14).
- Desktop: avatar 40, row height auto with 8px padding; the same two-line layout.
- Two lines: title + preview; the trailing column holds the localized time and
  the unread badge (`99+`, hidden at 0).
- Presence is a dot on the avatar's bottom-right corner, green only when the
  peer is online; offline hides it. There is no separate dot at the row edge and
  no "N members" line.
- Pinned chats show a pin icon next to the title and sort first by `pinnedAt`
  desc, then everything by the last message time.

## Recovery modal

On a phone the action buttons stack (`Recover` → `Start fresh` → `Later`) and
the modal uses `fullScreen`, so no label is clipped on narrow screens.
