import { Avatar, Box, Group, Text } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { Mic, MicOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CallParticipant } from "../../calls/callParticipants.ts";
import { VideoSurface } from "./VideoSurface.tsx";

const LOCAL_VIDEO_TEST_ID = "local-video";
const REMOTE_VIDEO_TEST_ID = "remote-video";
const ACTIVE_OUTLINE = "2px solid var(--mantine-color-green-5)";

interface CallStageProps {
	participants: CallParticipant[];
	audioOnly: boolean;
	localFront: boolean;
	// preferredIds are participants that actually have a subscribed video
	// track; the initial focus prefers one of them.
	preferredIds?: string[];
}

interface ParticipantVisualProps {
	participant: CallParticipant;
	audioOnly: boolean;
	muted?: boolean;
	mirrored?: boolean;
	speaking?: boolean;
	fit?: "cover" | "contain";
	testId?: string;
}

// ParticipantVisual is the one video/avatar renderer used by the full tile,
// the PiP and the filmstrip cards. It keeps the data-testid and
// data-encrypted attributes the group-call e2e suite relies on.
function ParticipantVisual({
	participant,
	audioOnly,
	muted = false,
	mirrored = false,
	speaking = false,
	fit = "cover",
	testId,
}: ParticipantVisualProps) {
	const video =
		!audioOnly &&
		participant.isCameraEnabled &&
		(participant.videoTrack !== undefined ||
			(participant.stream?.getVideoTracks().some((track) => track.enabled) ??
				false));

	return (
		<>
			{video ? (
				<VideoSurface
					stream={participant.stream}
					track={participant.videoTrack}
					muted={muted}
					mirrored={mirrored}
					fit={fit}
					testId={testId}
					encrypted={participant.encrypted}
					label={participant.name}
					style={
						speaking
							? {
									outline: ACTIVE_OUTLINE,
									outlineOffset: -2,
								}
							: undefined
					}
				/>
			) : (
				<Box
					style={{
						width: "100%",
						height: "100%",
						display: "grid",
						placeItems: "center",
						background: "var(--mantine-color-dark-7)",
						outline: speaking ? ACTIVE_OUTLINE : undefined,
						outlineOffset: speaking ? -2 : undefined,
					}}
				>
					<Avatar size={96} radius="xl">
						{participant.name.slice(0, 1).toUpperCase()}
					</Avatar>
				</Box>
			)}
			<Group
				gap={4}
				wrap="nowrap"
				style={{
					position: "absolute",
					left: 8,
					bottom: 8,
					maxWidth: "calc(100% - 16px)",
					padding: "2px 6px",
					borderRadius: 4,
					background: "rgba(0,0,0,0.55)",
				}}
			>
				<Text size="xs" truncate>
					{participant.name}
				</Text>
				{participant.isMicEnabled ? (
					<Mic size={12} />
				) : (
					<MicOff size={12} color="var(--mantine-color-red-5)" />
				)}
			</Group>
		</>
	);
}

function PiP({
	participant,
	audioOnly,
	mirrored,
	onFocus,
	testId,
}: {
	participant: CallParticipant;
	audioOnly: boolean;
	mirrored: boolean;
	onFocus: () => void;
	testId?: string;
}) {
	const { t } = useTranslation();

	return (
		<Box
			component="div"
			role="button"
			tabIndex={0}
			data-testid="call-stage-pip"
			aria-label={t("call.focusParticipant", { name: participant.name })}
			onClick={onFocus}
			onKeyDown={(event) => {
				if (event.key === "Enter" || event.key === " ") {
					event.preventDefault();
					onFocus();
				}
			}}
			style={{
				position: "absolute",
				right: 12,
				bottom: 12,
				width: "clamp(110px, 26vw, 200px)",
				aspectRatio: "3 / 4",
				padding: 0,
				border: "2px solid var(--mantine-color-dark-4)",
				borderRadius: 12,
				overflow: "hidden",
				background: "var(--mantine-color-dark-8)",
				cursor: "pointer",
				boxShadow: "0 6px 24px rgba(0,0,0,0.45)",
			}}
		>
			<ParticipantVisual
				participant={participant}
				audioOnly={audioOnly}
				muted
				mirrored={mirrored}
				speaking={participant.isSpeaking}
				testId={testId}
			/>
		</Box>
	);
}

function FilmstripCard({
	participant,
	audioOnly,
	mirrored,
	selected,
	onFocus,
	testId,
	cardRef,
}: {
	participant: CallParticipant;
	audioOnly: boolean;
	mirrored: boolean;
	selected: boolean;
	onFocus: () => void;
	testId?: string;
	cardRef?: (element: HTMLDivElement | null) => void;
}) {
	const { t } = useTranslation();

	return (
		<Box
			component="div"
			role="button"
			tabIndex={0}
			ref={cardRef}
			data-testid="call-stage-card"
			aria-label={t("call.focusParticipant", { name: participant.name })}
			aria-pressed={selected}
			onClick={onFocus}
			onKeyDown={(event) => {
				if (event.key === "Enter" || event.key === " ") {
					event.preventDefault();
					onFocus();
				}
			}}
			style={{
				position: "relative",
				flex: "0 0 auto",
				width: 116,
				aspectRatio: "16 / 10",
				padding: 0,
				border: selected ? ACTIVE_OUTLINE : "2px solid transparent",
				borderRadius: 10,
				overflow: "hidden",
				background: "var(--mantine-color-dark-7)",
				cursor: "pointer",
			}}
		>
			<ParticipantVisual
				participant={participant}
				audioOnly={audioOnly}
				muted
				mirrored={mirrored}
				speaking={participant.isSpeaking}
				testId={testId}
			/>
		</Box>
	);
}

// filmstripOrder sorts the 3+ filmstrip: participants with a subscribed
// video track first, then the speaking ones, then local-first. The rest
// keeps the incoming order (Array.prototype.sort is stable).
export function filmstripOrder(
	participants: CallParticipant[],
	preferredIds: readonly string[] = [],
): CallParticipant[] {
	const preferred = new Set(preferredIds);

	return [...participants].sort((a, b) => {
		const preferredRank =
			(preferred.has(a.id) ? 0 : 1) - (preferred.has(b.id) ? 0 : 1);
		if (preferredRank !== 0) return preferredRank;
		const speakingRank = (a.isSpeaking ? 0 : 1) - (b.isSpeaking ? 0 : 1);
		if (speakingRank !== 0) return speakingRank;

		return Number(b.isLocal) - Number(a.isLocal);
	});
}

// CallStage owns the video layout only: 1 participant fills the stage, 2 use
// a full-screen remote with a local PiP, and 3+ use a focused participant
// with a horizontally scrolling filmstrip. The controls live in CallOverlay.
export function CallStage({
	participants,
	audioOnly,
	localFront,
	preferredIds = [],
}: CallStageProps) {
	const isDesktop = useMediaQuery("(min-width: 48em)");
	const fullFit = isDesktop ? "contain" : "cover";
	const [focusedId, setFocusedId] = useState<string | null>(null);
	const focusedCardRef = useRef<HTMLDivElement | null>(null);
	const previousParticipantsRef = useRef<CallParticipant[]>([]);
	const participantIds = participants
		.map((participant) => participant.id)
		.join("|");
	const preferredKey = preferredIds.join("|");

	// biome-ignore lint/correctness/useExhaustiveDependencies: participantIds is the stable identity of the participant set.
	useEffect(() => {
		const previous = previousParticipantsRef.current;
		previousParticipantsRef.current = participants;

		setFocusedId((current) => {
			if (participants.length === 0) return null;
			const focused = participants.find(
				(participant) => participant.id === current,
			);
			if (focused !== undefined) {
				// A call that started alone must hand the screen to the first
				// remote participant once it connects: the two-person layout is
				// a full-screen peer with a local PiP.
				const hadRemote = previous.some((participant) => !participant.isLocal);
				if (!hadRemote && focused.isLocal) {
					const remote =
						participants.find(
							(participant) =>
								!participant.isLocal && preferredIds.includes(participant.id),
						) ?? participants.find((participant) => !participant.isLocal);
					if (remote !== undefined) return remote.id;
				}

				return current;
			}
			return (
				participants.find(
					(participant) =>
						!participant.isLocal && preferredIds.includes(participant.id),
				)?.id ??
				participants.find((participant) => !participant.isLocal)?.id ??
				participants[0].id
			);
		});
		// The ids string is the stable identity of the participant set; the
		// array is rebuilt on every render and would loop the effect.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [participantIds, preferredKey]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: focusedId is the scroll trigger.
	useEffect(() => {
		focusedCardRef.current?.scrollIntoView?.({
			behavior: "smooth",
			block: "nearest",
			inline: "center",
		});
	}, [focusedId]);

	if (participants.length === 0) {
		return <Box style={{ flex: 1, background: "black" }} />;
	}

	const focused =
		participants.find((participant) => participant.id === focusedId) ??
		participants.find((participant) => !participant.isLocal) ??
		participants[0];
	const fullTestId = focused.isLocal
		? LOCAL_VIDEO_TEST_ID
		: REMOTE_VIDEO_TEST_ID;
	const other = participants.find(
		(participant) => participant.id !== focused.id,
	);

	if (participants.length <= 2) {
		const local = participants.find((participant) => participant.isLocal);
		const pip = other ?? local;

		return (
			<Box
				style={{
					position: "relative",
					flex: 1,
					height: "100%",
					minHeight: 0,
					overflow: "hidden",
					background: "black",
				}}
			>
				<Box
					data-testid="call-stage-full"
					style={{ position: "absolute", inset: 0 }}
				>
					<ParticipantVisual
						participant={focused}
						audioOnly={audioOnly}
						muted
						mirrored={focused.isLocal && localFront}
						speaking={focused.isSpeaking}
						fit={fullFit}
						testId={fullTestId}
					/>
				</Box>
				{participants.length === 2 &&
					pip !== undefined &&
					pip.id !== focused.id && (
						<PiP
							participant={pip}
							audioOnly={audioOnly}
							mirrored={pip.isLocal && localFront}
							onFocus={() => setFocusedId(pip.id)}
							testId={pip.isLocal ? LOCAL_VIDEO_TEST_ID : REMOTE_VIDEO_TEST_ID}
						/>
					)}
			</Box>
		);
	}

	return (
		<Box
			style={{
				position: "relative",
				flex: 1,
				height: "100%",
				minHeight: 0,
				overflow: "hidden",
				background: "black",
			}}
		>
			<Box
				data-testid="call-stage-full"
				style={{ position: "absolute", inset: 0 }}
			>
				{/* The 3+ full stage is always contain on both platforms: with
				a filmstrip below, a cover crop would cut heads on narrow
				phones. The PiP and the filmstrip cards stay cover. */}
				<ParticipantVisual
					participant={focused}
					audioOnly={audioOnly}
					muted
					mirrored={focused.isLocal && localFront}
					speaking={focused.isSpeaking}
					fit="contain"
					testId={fullTestId}
				/>
			</Box>
			<Box
				style={{
					position: "absolute",
					left: 0,
					right: 0,
					bottom: 8,
					display: "flex",
					flexWrap: "nowrap",
					gap: 8,
					overflowX: "auto",
					padding: "0 12px",
					scrollbarWidth: "none",
				}}
			>
				{filmstripOrder(participants, preferredIds).map((participant) => {
					const selected = participant.id === focused.id;

					return (
						<FilmstripCard
							key={participant.id}
							participant={participant}
							audioOnly={audioOnly}
							mirrored={participant.isLocal && localFront}
							selected={selected}
							onFocus={() => setFocusedId(participant.id)}
							testId={
								participant.isLocal
									? focused.isLocal
										? undefined
										: LOCAL_VIDEO_TEST_ID
									: focused.isLocal &&
											participant.id ===
												participants.find((p) => !p.isLocal)?.id
										? REMOTE_VIDEO_TEST_ID
										: undefined
							}
							cardRef={
								selected
									? (element) => {
											focusedCardRef.current = element;
										}
									: undefined
							}
						/>
					);
				})}
			</Box>
		</Box>
	);
}
