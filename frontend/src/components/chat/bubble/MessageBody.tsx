import { highlightMentions } from "@fastchat/shared/utils/mentions";
import {
	Anchor,
	Group,
	Loader,
	Text,
	Tooltip,
	UnstyledButton,
} from "@mantine/core";
import { Eye, Lock, LockOpen } from "lucide-react";
import { Children, isValidElement, type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Message, MessageDeliveryStatus } from "../../../types/api.ts";
import { extractCodeText } from "../../../utils/chat.ts";
import { CodeBlock } from "../CodeBlock.tsx";
import { MessageStatus } from "./MessageStatus.tsx";

const BORDER_RADIUS_CODE = 3;

// Cap for inline data: images (~150 KiB decoded). Bigger inline blobs
// are dropped to alt text instead of inflating the DOM.
const MAX_INLINE_IMAGE_CHARS = 200_000;

const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

function withMentionStyles(children: ReactNode): ReactNode {
	return Children.map(children, (child) => {
		if (typeof child !== "string") return child;
		return highlightMentions(child).map((segment, index) =>
			segment.mentioned ? (
				<span
					// biome-ignore lint/suspicious/noArrayIndexKey: segments are positional text runs
					key={`${index}:${segment.text}`}
					style={{
						color: "var(--mantine-color-blue-4)",
						fontWeight: 600,
						background: "rgba(59,130,246,0.12)",
						borderRadius: 3,
						padding: "0 2px",
					}}
				>
					{segment.text}
				</span>
			) : (
				segment.text
			),
		);
	});
}

function isSafeHref(href: string | undefined): boolean {
	if (href === undefined || href === "") return false;
	const trimmed = href.trim();
	if (
		trimmed.startsWith("/") ||
		trimmed.startsWith("#") ||
		trimmed.startsWith("?")
	) {
		return true;
	}
	try {
		const url = new URL(trimmed, "https://placeholder.local");
		// Relative URLs without a scheme resolve against the placeholder;
		// only explicit http/https/mailto are allowed.
		if (!SCHEME_RE.test(trimmed)) return true;
		return (
			url.protocol === "http:" ||
			url.protocol === "https:" ||
			url.protocol === "mailto:"
		);
	} catch {
		return false;
	}
}

interface Props {
	text: string;
	status?: "sent" | "queued" | "failed";
	deliveryStatus?: MessageDeliveryStatus;
	viewCount?: number;
	isOwn?: boolean;
	time: string;
	editedAt?: string;
	locale: string;
	encrypted?: boolean;
	undecryptable?: boolean;
	undecryptableReason?: Message["undecryptableReason"];
	channelAuthorUnverified?: boolean;
}

// SafeMarkdownImage renders a markdown image without leaking a read
// receipt: remote http(s) images load only after an explicit click
// (a bare <img> would ping a third party on render). Inline data:
// images never hit the network, but oversized blobs are dropped.
function SafeMarkdownImage({ src, alt }: { src: string; alt: string }) {
	const { t } = useTranslation();
	const [loaded, setLoaded] = useState(false);
	const trimmed = src.trim();

	let remote: boolean;
	if (trimmed.toLowerCase().startsWith("data:")) {
		if (trimmed.length > MAX_INLINE_IMAGE_CHARS) return <span>{alt}</span>;
		return <img src={trimmed} alt={alt} style={{ maxWidth: "100%" }} />;
	}

	try {
		const url = new URL(trimmed);
		remote = url.protocol === "http:" || url.protocol === "https:";
	} catch {
		remote = false;
	}
	if (!remote) return <span>{alt}</span>;

	if (!loaded) {
		return (
			<UnstyledButton onClick={() => setLoaded(true)}>
				<Text size="xs" c="dimmed" style={{ textDecoration: "underline" }}>
					{t("message.loadExternalImage", { alt })}
				</Text>
			</UnstyledButton>
		);
	}
	return <img src={trimmed} alt={alt} style={{ maxWidth: "100%" }} />;
}

export function MessageBody({
	text,
	status,
	deliveryStatus,
	viewCount,
	isOwn,
	time,
	editedAt,
	locale,
	encrypted,
	undecryptable,
	undecryptableReason,
	channelAuthorUnverified,
}: Props) {
	const { t } = useTranslation();

	const undecryptableTitle =
		undecryptableReason === "identity-changed"
			? t("message.identityPending")
			: undecryptableReason === "own-identity-changed"
				? t("message.ownIdentityChanged")
				: t("message.undecryptable");

	const editedLabel =
		editedAt === undefined
			? null
			: // nosemgrep: missing-template-string-indicator // real interpolation, not a typo
				`${t("message.edited")} ${new Date(editedAt).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}`;

	// Attachment-only messages (files/location) have no text, but the
	// timestamp and delivery status must still be rendered.
	const meta = (
		<>
			{encrypted !== true && undecryptable !== true && (
				<Tooltip
					label={t("message.notEncrypted")}
					withArrow
					events={{ hover: true, focus: true, touch: true }}
				>
					<LockOpen
						size={12}
						style={{ color: "var(--mantine-color-red-5)" }}
						aria-label={t("message.notEncrypted")}
					/>
				</Tooltip>
			)}
			{status === "queued" && (
				<Loader size={4} aria-label={t("message.queued")} />
			)}
			{status === "failed" && (
				<span
					style={{ color: "var(--mantine-color-red-5)" }}
					title={t("message.failed")}
				>
					!
				</span>
			)}
			{editedLabel ?? time}
			{isOwn === true && deliveryStatus !== undefined && (
				<MessageStatus status={deliveryStatus} />
			)}
			{viewCount !== undefined && viewCount > 0 && (
				<span
					style={{ display: "inline-flex", alignItems: "center", gap: 2 }}
					title={t("message.views")}
				>
					<Eye size={12} />
					{viewCount}
				</span>
			)}
		</>
	);

	if (text.length === 0) {
		return (
			<Group gap={6} wrap="nowrap" align="end">
				<Text
					size="xs"
					c="gray.5"
					style={{
						flexShrink: 0,
						display: "flex",
						alignItems: "center",
						gap: 4,
					}}
				>
					{meta}
				</Text>
			</Group>
		);
	}

	return (
		<div style={{ minWidth: 0, maxWidth: "100%" }}>
			{channelAuthorUnverified === true && (
				<Text size="xs" c="orange" role="note">
					{t("message.channelAuthorUnverified")}
				</Text>
			)}
			<div
				style={{
					whiteSpace: "pre-wrap",
					wordBreak: "break-word",
					minWidth: 0,
					maxWidth: "100%",
				}}
			>
				{undecryptable === true ? (
					<div
						style={{
							fontStyle: "italic",
							color: "var(--mantine-color-gray-6)",
							display: "inline-flex",
							alignItems: "center",
							gap: 6,
							padding: "4px 8px",
							background: "var(--mantine-color-gray-0)",
							borderRadius: "4px",
						}}
						title={undecryptableTitle}
					>
						<Lock size={14} aria-hidden />
						<span>{text}</span>
					</div>
				) : (
					<Markdown
						remarkPlugins={[remarkGfm]}
						components={{
							p: ({ children }) => (
								<p style={{ margin: 0, whiteSpace: "pre-wrap" }}>
									{withMentionStyles(children)}
								</p>
							),
							a: ({ href, children }) => {
								if (!isSafeHref(href)) {
									return <span>{children}</span>;
								}
								return (
									<Anchor href={href} target="_blank" rel="noopener noreferrer">
										{children}
									</Anchor>
								);
							},
							img: ({ src, alt }) => {
								if (typeof src !== "string" || src === "") {
									return <span>{alt ?? ""}</span>;
								}
								return <SafeMarkdownImage src={src} alt={alt ?? ""} />;
							},
							code: ({ className, children }) => {
								const lang = className?.replace("language-", "");
								if (lang) {
									return <code className={className}>{children}</code>;
								}
								return (
									<code
										style={{
											background: "var(--mantine-color-dark-7)",
											padding: "1px 4px",
											borderRadius: BORDER_RADIUS_CODE,
											fontSize: "0.85em",
										}}
									>
										{children}
									</code>
								);
							},
							pre: ({ children }) => {
								if (!isValidElement(children)) {
									return <pre>{children}</pre>;
								}
								const codeEl = children as React.ReactElement<{
									className?: string;
									children: unknown;
								}>;
								const className = codeEl.props.className ?? "";
								const codeText = extractCodeText(codeEl.props.children);
								return <CodeBlock className={className} code={codeText} />;
							},
						}}
					>
						{text}
					</Markdown>
				)}
			</div>
			<div
				style={{
					display: "flex",
					justifyContent: "flex-end",
					marginTop: 2,
				}}
			>
				<Text
					size="xs"
					c="gray.5"
					style={{
						display: "flex",
						alignItems: "center",
						gap: 4,
					}}
				>
					{meta}
				</Text>
			</div>
		</div>
	);
}
