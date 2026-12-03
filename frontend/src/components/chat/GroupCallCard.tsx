import {
	Badge,
	Button,
	Group,
	Paper,
	Stack,
	Text,
	ThemeIcon,
} from "@mantine/core";
import { PhoneCall, PhoneOff } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { GroupCall } from "../../types/api.ts";

interface Props {
	call: GroupCall;
	starterNick: string;
	canJoin?: boolean;
	onJoin?: (callId: string) => void;
}

// formatDuration renders the wall time of a call as m:ss. The card is a
// summary, so seconds are enough; a call over an hour keeps the same shape.
function formatDuration(
	startedAt: string,
	endedAt: string | undefined,
): string {
	const start = Date.parse(startedAt);
	const end = endedAt === undefined ? Date.now() : Date.parse(endedAt);
	if (!Number.isFinite(start) || !Number.isFinite(end)) return "0:00";

	const seconds = Math.max(0, Math.floor((end - start) / 1000));
	const minutes = Math.floor(seconds / 60);

	return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

// GroupCallCard is the system message in the timeline. It is not a user
// message: it has no author line, reply, reaction or menu, and its only action
// is joining an active call.
export function GroupCallCard({
	call,
	starterNick,
	canJoin = true,
	onJoin,
}: Props) {
	const { t } = useTranslation();
	const active = call.status === "active";

	return (
		<Paper
			p="sm"
			withBorder
			radius="md"
			style={{ maxWidth: 420 }}
			data-testid="group-call-card"
		>
			<Group justify="space-between" wrap="nowrap" gap="sm">
				<Group gap="sm" wrap="nowrap">
					<ThemeIcon
						color={active ? "green" : "gray"}
						variant="light"
						radius="xl"
					>
						{active ? <PhoneCall size={18} /> : <PhoneOff size={18} />}
					</ThemeIcon>
					<Stack gap={2}>
						<Text fw={500} size="sm">
							{active
								? t("call.groupStarted", { nick: starterNick })
								: t("call.groupEnded")}
						</Text>
						<Text size="xs" c="dimmed">
							{active
								? t("call.participants", { count: call.participantCount })
								: `${t("call.duration", {
										duration: formatDuration(call.startedAt, call.endedAt),
									})} · ${t("call.groupPeak", { count: call.peakParticipants })}`}
						</Text>
					</Stack>
				</Group>

				{active ? (
					<Button
						size="compact-sm"
						disabled={!canJoin}
						onClick={() => onJoin?.(call.id)}
					>
						{t("call.join")}
					</Button>
				) : (
					<Badge size="sm" variant="light" color="gray">
						{formatDuration(call.startedAt, call.endedAt)}
					</Badge>
				)}
			</Group>
		</Paper>
	);
}
