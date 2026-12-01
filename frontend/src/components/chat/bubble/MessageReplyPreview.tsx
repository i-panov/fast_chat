import { Text, UnstyledButton } from "@mantine/core";
import { MapPin } from "lucide-react";
import type { Location, ReplyToInfo } from "../../../types/api.ts";
import { formatCoords } from "../../../utils/chat.ts";
import { BORDER_RADIUS_XS } from "../../../utils/constants.ts";
import { ReplyFilePreviewInline } from "../input/ReplyFilePreviewInline.tsx";

function ReplyLocationChip({ location }: { location: Location }) {
	return (
		<div
			style={{
				display: "flex",
				alignItems: "center",
				gap: 4,
				marginTop: 2,
			}}
		>
			<MapPin size={12} style={{ flexShrink: 0 }} />
			<Text size="xs" c="dimmed" truncate="end">
				{formatCoords(location)}
			</Text>
		</div>
	);
}

interface Props {
	replyTo: ReplyToInfo;
	photoBlobUrl: string | null;
	onReplyClick?: (messageId: string) => void;
}

// resolveAuthorName maps the nick stored on a message (the author's username
// for humans, the display name for bots) to the current display name, so a
// renamed member reads the same everywhere the message is quoted.
export function resolveAuthorName(
	nick: string | undefined,
	authorNames: Record<string, string> | undefined,
): string | undefined {
	if (nick === undefined || authorNames === undefined) return nick;

	return authorNames[nick] ?? nick;
}

// resolveReplyTo applies resolveAuthorName to the quoted author of a message.
export function resolveReplyTo(
	replyTo: ReplyToInfo | undefined,
	authorNames: Record<string, string> | undefined,
): ReplyToInfo | undefined {
	if (replyTo === undefined) return replyTo;

	return {
		...replyTo,
		fromNick:
			resolveAuthorName(replyTo.fromNick, authorNames) ?? replyTo.fromNick,
	};
}

export function MessageReplyPreview({
	replyTo,
	photoBlobUrl,
	onReplyClick,
}: Props) {
	return (
		<UnstyledButton
			style={{
				display: "block",
				width: "100%",
				textAlign: "left",
				marginBottom: 6,
				padding: "2px 6px",
				borderLeft: "3px solid var(--mantine-color-blue-5)",
				background: "var(--mantine-color-dark-6)",
				borderRadius: BORDER_RADIUS_XS,
				overflow: "hidden",
				cursor: "pointer",
			}}
			onClick={() => onReplyClick?.(replyTo.messageId)}
		>
			<Text size="xs" c="blue" truncate="end">
				{/* The name is a display name resolved by MessageList, not a
				    handle: an "@" would read as a username. */}
				{replyTo.fromNick}
			</Text>
			{replyTo.text.length > 0 ? (
				<Text
					size="xs"
					c="dimmed"
					style={{
						display: "-webkit-box",
						WebkitLineClamp: 2,
						WebkitBoxOrient: "vertical",
						overflow: "hidden",
					}}
				>
					{replyTo.text}
				</Text>
			) : (
				<ReplyFilePreviewInline
					files={replyTo.files ?? []}
					photoBlobUrl={photoBlobUrl}
					imgSize={24}
					iconSize={20}
					borderRadius={BORDER_RADIUS_XS}
				/>
			)}
			{replyTo.location !== undefined && (
				<ReplyLocationChip location={replyTo.location} />
			)}
		</UnstyledButton>
	);
}
