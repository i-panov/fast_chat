import { Alert } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { callErrorKey, toUiPhase } from "../../calls/callUi.ts";
import type { GroupCall } from "../../types/api.ts";
import type { UseGroupCallResult } from "../../types/groupCall.ts";
import { CallBar } from "../call/CallBar.tsx";

interface Props {
	state: UseGroupCallResult;
	activeCall: GroupCall | undefined;
	onRestore?: () => void;
	supported?: boolean;
	enabled?: boolean;
	// configReady is false while /api/config is still in flight. Without it
	// the banner treats the unknown livekitEnabled as "disabled" and flashes
	// the red "SFU unavailable" alert for a frame on every page load.
	configReady?: boolean;
	onJoin?: () => void;
}

// GroupCallBanner sits above the composer while a group call is running or
// this device is in it. It never renders in the full-screen overlay, which is
// the caller's decision.
export function GroupCallBanner({
	state,
	activeCall,
	onRestore,
	supported = true,
	enabled = true,
	configReady = true,
	onJoin,
}: Props) {
	const { t } = useTranslation();

	if (!supported) {
		return (
			<Alert color="red" variant="light">
				{t("call.error.e2eeUnsupported")}
			</Alert>
		);
	}

	if (!configReady) {
		return null;
	}

	if (!enabled) {
		return (
			<Alert color="red" variant="light">
				{t("call.error.livekitDown")}
			</Alert>
		);
	}

	const phase = toUiPhase(state.phase);
	const inCall = phase === "active" || phase === "joining";
	const call = state.call ?? activeCall;
	if (call === undefined && phase !== "error") return null;

	if (phase === "error") {
		return (
			<Alert color="red" variant="light">
				{t(callErrorKey(state.error))}
			</Alert>
		);
	}

	if (phase === "moved") {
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
		<CallBar
			participants={participants}
			inCall={inCall}
			joining={phase === "joining"}
			onRestore={onRestore}
			onJoin={() => {
				if (onJoin !== undefined) {
					onJoin();
					return;
				}
				void state.join();
			}}
			onLeave={() => {
				void state.leave();
			}}
		/>
	);
}
