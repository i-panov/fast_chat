import { ActionIcon } from "@mantine/core";
import { Check, Copy } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { BORDER_RADIUS_XS } from "../../utils/constants.ts";

const CODE_BLOCK_MAX_HEIGHT = 300;
const SCROLL_HINT_WIDTH = 28;

interface Props {
	className?: string;
	code: string;
}

export function CodeBlock({ className, code }: Props) {
	const [copied, setCopied] = useState(false);
	const [canScrollRight, setCanScrollRight] = useState(false);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const scrollRef = useRef<HTMLDivElement>(null);

	const updateScrollHint = useCallback(() => {
		const element = scrollRef.current;
		if (element === null) return;
		// A <pre> never wraps: the hint tells the reader that the line goes on
		// and the block can be swiped, instead of looking like clipped text.
		setCanScrollRight(
			element.scrollLeft + element.clientWidth < element.scrollWidth - 1,
		);
	}, []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: a new code value changes the scroll width, so the hint must be re-measured
	useEffect(() => {
		updateScrollHint();
		const element = scrollRef.current;
		if (element === null || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(updateScrollHint);
		observer.observe(element);
		return () => observer.disconnect();
	}, [updateScrollHint, code]);

	useEffect(() => {
		return () => {
			if (timerRef.current !== null) clearTimeout(timerRef.current);
		};
	}, []);

	return (
		<div
			style={{
				position: "relative",
				maxWidth: "100%",
				minWidth: 0,
				marginTop: "4px",
				marginBottom: "2px",
			}}
		>
			<div
				ref={scrollRef}
				onScroll={updateScrollHint}
				style={{
					maxHeight: CODE_BLOCK_MAX_HEIGHT,
					overflow: "auto",
					background: "var(--mantine-color-dark-7)",
					borderRadius: BORDER_RADIUS_XS,
				}}
			>
				<pre
					style={{
						margin: 0,
						padding: "8px",
						maxWidth: "100%",
					}}
				>
					<code className={className}>{code}</code>
				</pre>
			</div>
			{canScrollRight && (
				<div
					aria-hidden
					style={{
						position: "absolute",
						top: 0,
						right: 0,
						bottom: 0,
						width: SCROLL_HINT_WIDTH,
						background:
							"linear-gradient(to right, transparent, var(--mantine-color-dark-7))",
						pointerEvents: "none",
						borderTopRightRadius: BORDER_RADIUS_XS,
						borderBottomRightRadius: BORDER_RADIUS_XS,
					}}
				/>
			)}
			<ActionIcon
				variant="subtle"
				color="gray"
				size="sm"
				style={{
					position: "absolute",
					top: 4,
					right: 4,
					zIndex: 2,
					background: "var(--mantine-color-dark-6)",
				}}
				onClick={() => {
					if (navigator.clipboard === undefined) return;
					void navigator.clipboard
						.writeText(code)
						.then(() => {
							setCopied(true);
							if (timerRef.current !== null) clearTimeout(timerRef.current);
							timerRef.current = setTimeout(() => setCopied(false), 2000);
						})
						.catch(() => {
							// Clipboard access denied: leave the button state
							// unchanged instead of an unhandled rejection.
						});
				}}
				aria-label="Copy code"
			>
				{copied ? <Check size={14} /> : <Copy size={14} />}
			</ActionIcon>
		</div>
	);
}
