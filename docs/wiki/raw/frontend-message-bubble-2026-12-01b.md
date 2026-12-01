# Frontend message bubble: width, meta and code blocks (2026-12-01b)

Source: `frontend/src/styles.css`, `frontend/src/components/chat/CodeBlock.tsx`,
`frontend/src/components/chat/bubble/MessageBody.tsx` (state on 2026-12-01,
after the meta and code-block follow-up).

## Bubble width

```css
.bubble-wrap {
	width: fit-content;
	max-width: min(75%, 720px);
	min-width: 0;
}

@media (max-width: 600px) {
	.bubble-wrap {
		max-width: 85%;
	}
}
```

`width: fit-content` makes a short bubble narrow ("Ок" is ~80 px) while a long
message is capped at 85% (mobile) or 75% / 720 px (desktop).

## Time and status

The meta is no longer a second column in the text flex row. `MessageBody` renders
the text block full width and the meta on its own line below, aligned right. The
text therefore uses the whole bubble width; before this change the meta column
left an empty strip on the right of every line.

## Code blocks

`CodeBlock` scrolls its long line inside the bubble: the scroll container has
`overflow: auto`, the `<pre>` has no width cap of its own, and the copy button
sits inside the block in the top-right corner (it copies the whole block). A
right-edge gradient appears while the block can still be scrolled and disappears
at the end.

Check: a 400-character line in a 390 px viewport gives `scrollWidth = 1125`,
`clientWidth = 294` inside the block, while the message Paper keeps
`scrollWidth == clientWidth` (no clipping of the message itself).
