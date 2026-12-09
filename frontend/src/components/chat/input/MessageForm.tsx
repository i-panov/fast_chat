// The composer form: textarea, attach toolbar, send button and voice input.
import { ActionIcon, Textarea, Tooltip } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { Check, Send } from "lucide-react";
import type React from "react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { FileInfo, Location, PendingFile } from "../../../types/api.ts";
import { AttachToolbar } from "./AttachToolbar.tsx";
import { VoiceRecorderButton } from "./VoiceRecorderButton.tsx";

function collectClipboardFiles(
	items: DataTransferItemList | undefined,
): File[] {
	if (!items) return [];
	const files: File[] = [];
	let idx = 0;
	for (const item of Array.from(items)) {
		if (item.kind !== "file") continue;
		const f = item.getAsFile();
		if (!f) continue;
		const ext = f.type.split("/")[1]?.replace("jpeg", "jpg") || "";
		const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
		const base =
			idx === 0 ? `clipboard-${stamp}` : `clipboard-${stamp}-${idx + 1}`;
		const name = ext ? `${base}.${ext}` : base;
		files.push(new File([f], name, { type: f.type }));
		idx++;
	}
	return files;
}

function isSendDisabled(
	text: string,
	pendingFiles: PendingFile[] | undefined,
	existingFiles: FileInfo[] | undefined,
	pendingLocation: Location | null | undefined,
	hasExistingLocation: boolean,
) {
	return (
		text.trim().length === 0 &&
		(pendingFiles ?? []).length === 0 &&
		(existingFiles ?? []).length === 0 &&
		pendingLocation == null &&
		!hasExistingLocation
	);
}

function SendButton({
	editing,
	text,
	pendingFiles,
	existingFiles,
	pendingLocation,
	hasExistingLocation,
}: {
	editing: boolean;
	text: string;
	pendingFiles: PendingFile[] | undefined;
	existingFiles: FileInfo[] | undefined;
	pendingLocation: Location | null | undefined;
	hasExistingLocation: boolean;
}) {
	const { t } = useTranslation();
	const label = editing ? t("input.save") : t("input.send");
	const disabled = isSendDisabled(
		text,
		pendingFiles,
		existingFiles,
		pendingLocation,
		hasExistingLocation,
	);

	return (
		<Tooltip label={label}>
			<ActionIcon
				type="submit"
				size="lg"
				variant="filled"
				disabled={disabled}
				aria-label={label}
			>
				{editing ? <Check size={18} /> : <Send size={18} />}
			</ActionIcon>
		</Tooltip>
	);
}

function MessageForm({
	text,
	onTextChange,
	onTypingStart,
	onTypingStop,
	onSubmit,
	editing,
	hasAttachments,
	pendingFiles,
	existingFiles,
	pendingLocation,
	hasExistingLocation,
	onAttachFiles,
	onOpenLocationPicker,
	onCancelEdit,
}: {
	text: string;
	onTextChange: (value: string) => void;
	onTypingStart?: () => void;
	onTypingStop?: () => void;
	onSubmit: (e: React.FormEvent<HTMLFormElement>) => void;
	editing: boolean;
	hasAttachments: boolean;
	pendingFiles: PendingFile[] | undefined;
	existingFiles: FileInfo[] | undefined;
	pendingLocation: Location | null | undefined;
	hasExistingLocation: boolean;
	onAttachFiles?: (files: File[]) => void | Promise<void>;
	onOpenLocationPicker?: () => void;
	onCancelEdit: () => void;
}) {
	const { t } = useTranslation();
	const isMobile = useMediaQuery("(max-width: 48em)") === true;
	const [recording, setRecording] = useState(false);
	const canSend = !isSendDisabled(
		text,
		pendingFiles,
		existingFiles,
		pendingLocation,
		hasExistingLocation,
	);

	return (
		<form
			style={{
				display: "flex",
				alignItems: "flex-end",
				gap: isMobile ? 4 : 8,
				// The gesture bar of a phone overlaps the last row otherwise.
				padding: isMobile
					? "8px 8px calc(8px + env(safe-area-inset-bottom))"
					: 12,
				borderTop:
					editing || hasAttachments
						? undefined
						: "1px solid var(--mantine-color-dark-4)",
				background: "var(--mantine-color-dark-8)",
			}}
			onSubmit={(e) => {
				onTypingStop?.();
				onSubmit(e);
			}}
		>
			<div style={{ display: recording ? "none" : "flex" }}>
				<AttachToolbar
					onAttachFiles={onAttachFiles}
					onOpenLocationPicker={onOpenLocationPicker}
				/>
			</div>
			<Textarea
				placeholder={t("input.placeholder")}
				value={text}
				onChange={(e) => {
					onTextChange(e.target.value);
					onTypingStart?.();
				}}
				style={{
					flex: 1,
					minWidth: 0,
					display: recording ? "none" : undefined,
				}}
				size="sm"
				styles={isMobile ? { input: { fontSize: 16 } } : undefined}
				autosize
				minRows={1}
				maxRows={6}
				onPaste={(e) => {
					const files = collectClipboardFiles(e.clipboardData?.items);
					if (files.length === 0) return;
					// Attach files but keep the default text paste so
					// clipboard text is not lost when files are present.
					void onAttachFiles?.(files);
				}}
				onKeyDown={(e) => {
					if (e.nativeEvent.isComposing || e.keyCode === 229) return;
					const coarsePointer =
						typeof window !== "undefined" &&
						window.matchMedia?.("(pointer: coarse)").matches === true;
					if (e.key === "Enter" && !e.shiftKey && !coarsePointer) {
						e.preventDefault();
						e.currentTarget.form?.requestSubmit();
					}
					if (e.key === "Escape" && editing) {
						onCancelEdit();
					}
				}}
			/>
			{!recording && canSend && (
				<SendButton
					editing={editing}
					text={text}
					pendingFiles={pendingFiles}
					existingFiles={existingFiles}
					pendingLocation={pendingLocation}
					hasExistingLocation={hasExistingLocation}
				/>
			)}
			<VoiceRecorderButton
				onAttachFiles={onAttachFiles}
				onRecordingChange={setRecording}
				hidden={canSend}
			/>
		</form>
	);
}

export { MessageForm };
