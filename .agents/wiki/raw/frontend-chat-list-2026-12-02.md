# Chat list rows on a phone (2026-12-02)

Source: `frontend/src/components/chat/ChatList.tsx`,
`frontend/e2e/mobile.e2e.ts` (state on 2026-12-02).

## Row layout

`ChatList` switches on `useMediaQuery("(max-width: 48em)")`:

- row `minHeight: 80`, vertical padding 12 (desktop keeps 8 and auto height);
- avatar 44 (desktop 28) through the `size` prop of `ChatAvatar`;
- title `size="md"` (16) and the group member count `size="sm"` (14);
- the `Button` gets `styles={{ inner: { width: "100%" }, label: { width:
  "100%", display: "flex" } }}`; without it the Mantine label shrinks to its
  content and the presence dot cannot reach the trailing edge;
- the title `Group` uses `justify="space-between"` and `width: 100%`, so the
  `OnlineDot` sits at the right edge of the row; groups have no dot.

## Regression

`e2e/mobile.e2e.ts` asserts that the private-chat row is taller than 70 px and
that the presence dot's `x` is in the right half of the row.
