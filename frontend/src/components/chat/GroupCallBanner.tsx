import { Alert, Badge, Button, Group, Paper, Text } from "@mantine/core";
import { Phone, PhoneOff } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { UseGroupCallResult } from "../../hooks/useGroupCall.ts";
import type { GroupCall } from "../../types/api.ts";

interface Props {
	state: UseGroupCallResult;
	activeCall: GroupCall | undefined;
	onRestore?: () => void;
	supported?: boolean;
}

// GroupCallBanner sits above the composer while a group call is running or
// this device is in it. It never renders in the full-screen overlay, which is
// the caller's decision.
export function GroupCallBanner({
	state,
	activeCall,
	onRestore,
	supported = true,
}: Props) {
	const { t } = useTranslation();

	if (!supported) {
		return (
			<Alert color="red" variant="light">
				{t("call.error.e2eeUnsupported")}
			</Alert>
		);
	}

	const inCall = state.phase === "active" || state.phase === "joining";
	const call = state.call ?? activeCall;
	if (call === undefined && state.phase !== "error") return null;

	if (state.phase === "error") {
		const suffix =
			state.error === "full" ||
			state.error === "notLocal" ||
			state.error === "e2eeUnsupported" ||
			state.error === "livekitDown" ||
			state.error === "keyUnavailable" ||
			state.error === "noKeys" ||
			state.error === "ended" ||
			state.error === "notGroup"
				? state.error
				: "failed";

		return (
			<Alert color="red" variant="light">
				{t(`call.error.${suffix}`)}
			</Alert>
		);
	}

	if (state.phase === "moved") {
		return (
			<Alert color="yellow" variant="light">
				{t("call.moved")}
			</Alert>
		);
	}

	if (call === undefined) return null;

	const participants = inCall
		? Math.max(state.participants.length, call.participantCount)
		: call.participantCount;

	return (
		<Paper p="xs" withBorder radius={0}>
			<Group justify="space-between" wrap="nowrap" gap="sm">
				<Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
					<Phone size={16} />
					<Text size="sm" fw={500} truncate>
						{t("call.inProgress")}
					</Text>
					<Badge size="sm" variant="light" color="green">
						{t("call.participants", { count: participants })}
					</Badge>
				</Group>
				<Group gap="xs" wrap="nowrap">
					{inCall && onRestore !== undefined && (
						<Button
							size="compact-sm"
							variant="filled"
							leftSection={<Phone size={14} />}
							onClick={onRestore}
						>
							{t("call.return")}
						</Button>
					)}
					<Button
						size="compact-sm"
						variant={inCall ? "light" : "filled"}
						color={inCall ? "red" : "green"}
						loading={state.phase === "joining"}
						leftSection={inCall ? <PhoneOff size={14} /> : <Phone size={14} />}
						onClick={() => {
							void (inCall ? state.leave() : state.join());
						}}
					>
						{inCall ? t("call.leave") : t("call.join")}
					</Button>
				</Group>
			</Group>
		</Paper>
	);
}
