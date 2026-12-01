# Frontend message bubble: width and wrapping (2026-12-01)

Source: `frontend/src/styles.css`, `frontend/src/components/chat/CodeBlock.tsx`,
`frontend/src/components/chat/bubble/MessageBody.tsx`,
`frontend/src/components/chat/MessageBubble.tsx`,
`frontend/src/components/chat/MessageList.tsx` (state on 2026-12-01).

## Bubble layout

The bubble wrapper owns the width; the Paper inside is 100% of it:

```css
.bubble-wrap {
	max-width: min(75%, 720px);
	min-width: 0;
}

@media (max-width: 600px) {
	.bubble-wrap {
		max-width: 85%;
	}
}
```

Own and other bubbles wrap long words instead of clipping them:

```css
.bubble-own,
.bubble-other {
	padding: 8px 12px;
	overflow-wrap: anywhere;
	word-break: break-word;
}
```

## Why code blocks used to clip the whole message

`CodeBlock` rendered a `<pre>` without a width cap. A `<pre>` does not wrap, so it
stretched the flex item inside `MessageBody` (`min-width: auto`), the item became
wider than the Paper, and the Paper's `overflow: hidden` clipped every line —
including the paragraphs above the code block.

The fix keeps the long code line scrollable inside the block:

- `MessageBody`: the text flex item gets `minWidth: 0`, `maxWidth: 100%`,
  `flex: 1 1 auto`; the wrapping `Group` gets `minWidth: 0`, `maxWidth: 100%`.
- `CodeBlock`: the outer block gets `maxWidth: 100%`, `minWidth: 0`; the `<pre>`
  gets `maxWidth: 100%`, `overflowX: auto`.

Measured on a 390 px viewport with a message containing a long code line:
`Paper.clientWidth = 318`, `Paper.scrollWidth = 318` after the fix (before:
`clientWidth = 256`, `scrollWidth = 1207`).
