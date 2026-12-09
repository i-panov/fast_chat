// The composer owns the toolbar, previews, banners and the submit action.
import type React from "react";
import { useAuth } from "../../hooks/useAuth.tsx";
import { useFileUrl } from "../../hooks/useFileUrl.ts";
import type { FileInfo, Location, PendingFile } from "../../types/api.ts";
import {
	AttachmentsBar,
	EditBanner,
	ReplyBanner,
} from "./input/ComposerBanners.tsx";
import { MessageForm } from "./input/MessageForm.tsx";

interface Props {
	text: string;
	onTextChange: (value: string) => void;
	onSubmit: (e: React.FormEvent<HTMLFormElement>) => void;
	editing: boolean;
	onCancelEdit: () => void;
	replyToNick?: string;
	replyToText?: string;
	replyToFiles?: FileInfo[];
	onCancelReply?: () => void;
	onTypingStart?: () => void;
	onTypingStop?: () => void;
	pendingFiles?: PendingFile[];
	onAttachFiles?: (files: File[]) => void | Promise<void>;
	onRemoveFile?: (fileId: string) => void;
	existingFiles?: FileInfo[];
	onRemoveExistingFile?: (fileId: string) => void;
	pendingLocation?: Location | null;
	onOpenLocationPicker?: () => void;
	onRemovePendingLocation?: () => void;
	existingLocation?: Location | null;
	onRemoveExistingLocation?: () => void;
}

export function InputBar({
	text,
	onTextChange,
	onSubmit,
	editing,
	onCancelEdit,
	replyToNick,
	replyToText,
	replyToFiles,
	onCancelReply,
	onTypingStart,
	onTypingStop,
	pendingFiles,
	onAttachFiles,
	onRemoveFile,
	existingFiles,
	onRemoveExistingFile,
	pendingLocation,
	onOpenLocationPicker,
	onRemovePendingLocation,
	existingLocation,
	onRemoveExistingLocation,
}: Props) {
	const { activeAccount } = useAuth();

	const replyPhotoFile = replyToFiles?.[0];
	const replyPhotoUrl =
		replyPhotoFile?.fileType === "photo" ? replyPhotoFile.url : undefined;
	const { blobUrl: replyPhotoBlobUrl } = useFileUrl(
		replyPhotoUrl,
		activeAccount?.token,
	);

	const hasExisting = existingFiles !== undefined && existingFiles.length > 0;
	const hasPending = pendingFiles !== undefined && pendingFiles.length > 0;
	const hasExistingLocation =
		existingLocation !== undefined && existingLocation !== null;
	const hasPendingLocation =
		pendingLocation !== undefined && pendingLocation !== null;
	const hasAttachments =
		hasExisting || hasPending || hasExistingLocation || hasPendingLocation;

	return (
		<div style={{ flex: "0 0 auto" }}>
			{replyToNick !== undefined && !editing && (
				<ReplyBanner
					nick={replyToNick}
					text={replyToText}
					files={replyToFiles ?? []}
					photoBlobUrl={replyPhotoBlobUrl}
					onCancel={onCancelReply}
				/>
			)}
			{editing && <EditBanner onCancel={onCancelEdit} />}
			<AttachmentsBar
				existingFiles={existingFiles}
				onRemoveExistingFile={onRemoveExistingFile}
				pendingFiles={pendingFiles}
				onRemoveFile={onRemoveFile}
				existingLocation={existingLocation}
				onRemoveExistingLocation={onRemoveExistingLocation}
				pendingLocation={pendingLocation}
				onRemovePendingLocation={onRemovePendingLocation}
			/>
			<MessageForm
				text={text}
				onTextChange={onTextChange}
				onTypingStart={onTypingStart}
				onTypingStop={onTypingStop}
				onSubmit={onSubmit}
				editing={editing}
				hasAttachments={hasAttachments}
				pendingFiles={pendingFiles}
				existingFiles={existingFiles}
				pendingLocation={pendingLocation}
				hasExistingLocation={hasExistingLocation}
				onAttachFiles={onAttachFiles}
				onOpenLocationPicker={onOpenLocationPicker}
				onCancelEdit={onCancelEdit}
			/>
		</div>
	);
}
