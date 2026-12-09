// The strips above the composer textarea: the reply/edit banners and the
// attachments strip share bannerStyle.
import { ActionIcon, Paper, Text } from "@mantine/core";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { FileInfo, Location, PendingFile } from "../../../types/api.ts";
import { ExistingFilePreview } from "./ExistingFilePreview.tsx";
import { LocationPreview } from "./LocationPreview.tsx";
import { PendingFilePreview } from "./PendingFilePreview.tsx";
import { ReplyFilePreviewInline } from "./ReplyFilePreviewInline.tsx";

const bannerStyle = {
	padding: "8px 12px",
	borderRadius: 0,
	borderTop: "1px solid var(--mantine-color-dark-4)",
	background: "var(--mantine-color-dark-7)",
};

function ReplyBanner({
	nick,
	text,
	files,
	photoBlobUrl,
	onCancel,
}: {
	nick: string;
	text: string | undefined;
	files: FileInfo[];
	photoBlobUrl: string | null;
	onCancel: (() => void) | undefined;
}) {
	const { t } = useTranslation();
	return (
		<Paper style={bannerStyle}>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					gap: 8,
				}}
			>
				<div style={{ flex: 1, overflow: "hidden", minWidth: 0 }}>
					<Text size="xs" c="blue" truncate="end">
						{t("input.replyingTo", { nick })}
					</Text>
					{(text ?? "").length > 0 ? (
						<Text size="xs" c="dimmed" truncate="end">
							{text}
						</Text>
					) : (
						files.length > 0 && (
							<ReplyFilePreviewInline
								files={files}
								photoBlobUrl={photoBlobUrl}
							/>
						)
					)}
				</div>
				<ActionIcon
					variant="subtle"
					color="gray"
					size="sm"
					onClick={onCancel}
					aria-label={t("input.cancelReply")}
				>
					<X size={16} />
				</ActionIcon>
			</div>
		</Paper>
	);
}

function EditBanner({ onCancel }: { onCancel: () => void }) {
	const { t } = useTranslation();
	return (
		<Paper
			style={{
				...bannerStyle,
				display: "flex",
				alignItems: "center",
				justifyContent: "space-between",
			}}
		>
			<Text size="sm" c="blue">
				{t("input.editBanner")}
			</Text>
			<ActionIcon
				variant="subtle"
				color="gray"
				size="sm"
				onClick={onCancel}
				aria-label={t("input.cancelEdit")}
			>
				<X size={16} />
			</ActionIcon>
		</Paper>
	);
}

function AttachmentsBar({
	existingFiles,
	onRemoveExistingFile,
	pendingFiles,
	onRemoveFile,
	existingLocation,
	onRemoveExistingLocation,
	pendingLocation,
	onRemovePendingLocation,
}: {
	existingFiles: FileInfo[] | undefined;
	onRemoveExistingFile?: (fileId: string) => void;
	pendingFiles: PendingFile[] | undefined;
	onRemoveFile?: (fileId: string) => void;
	existingLocation: Location | null | undefined;
	onRemoveExistingLocation?: () => void;
	pendingLocation: Location | null | undefined;
	onRemovePendingLocation?: () => void;
}) {
	const hasExisting = existingFiles !== undefined && existingFiles.length > 0;
	const hasPending = pendingFiles !== undefined && pendingFiles.length > 0;
	const hasExistingLocation =
		existingLocation !== undefined && existingLocation !== null;
	const hasPendingLocation =
		pendingLocation !== undefined && pendingLocation !== null;
	if (!(hasExisting || hasPending || hasExistingLocation || hasPendingLocation))
		return null;
	return (
		<Paper style={bannerStyle}>
			<div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
				{(existingFiles ?? []).map((file) => (
					<ExistingFilePreview
						key={file.id}
						file={file}
						onRemove={() => onRemoveExistingFile?.(file.id)}
					/>
				))}
				{(pendingFiles ?? []).map((file) => (
					<PendingFilePreview
						key={file.id}
						file={file}
						onRemove={() => onRemoveFile?.(file.id)}
					/>
				))}
				{hasExistingLocation && existingLocation !== null && (
					<LocationPreview
						location={existingLocation}
						dimmed
						onRemove={() => onRemoveExistingLocation?.()}
					/>
				)}
				{hasPendingLocation && pendingLocation !== null && (
					<LocationPreview
						location={pendingLocation}
						dimmed={false}
						onRemove={() => onRemovePendingLocation?.()}
					/>
				)}
			</div>
		</Paper>
	);
}

export { AttachmentsBar, EditBanner, ReplyBanner };
