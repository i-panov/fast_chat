import type { FileInfo } from "@fastchat/shared/types/api";
import { Alert } from "react-native";
import {
	ensureAttachment,
	useAttachmentSnapshot,
} from "../../../../app/hooks/media/useMobileAttachment.ts";
import type { ChatMessage } from "../../../../app/hooks/useLiveData.ts";
import { useI18n } from "../../../../i18n/store.ts";
import {
	openLocalFile,
	shareLocalFiles,
} from "../../../../platform/localFileIntents.ts";

const DOWNLOAD_FAILED_KEY = "media.downloadFailed";

export interface MessageFileActions {
	canOpenFile: boolean;
	canSaveFileOffline: boolean;
	canShareFile: boolean;
	fileOpenLabel: string;
	fileSaveLabel: string;
	fileShareLabel: string;
	onOpenFile?: () => void;
	onSaveFileOffline: () => void;
	onShareFile: () => void;
}

export function useMessageFileActions(params: {
	message: ChatMessage | null;
	token: string;
	userId: string;
	onClose: () => void;
}): MessageFileActions {
	const { message, token, userId, onClose } = params;
	const { t } = useI18n();
	const files = message?.files ?? [];
	const singleFile = files.length === 1 ? files[0] : undefined;
	const snapshot = useAttachmentSnapshot(
		message !== null && singleFile !== undefined
			? { token, userId, message, file: singleFile }
			: null,
	);

	const errorMessage = (err: unknown) =>
		err instanceof Error ? err.message : t(DOWNLOAD_FAILED_KEY);

	async function openFile(file: FileInfo): Promise<void> {
		if (message === null) return;
		try {
			const ready = await ensureAttachment(
				{ token, userId, message, file },
				{ notify: true },
			);
			if (!(await openLocalFile(ready, file.mimeType))) {
				Alert.alert(t("media.noFileHandler"));
			}
		} catch (err) {
			Alert.alert(t("Could not open attachment"), errorMessage(err));
		}
	}

	async function saveFilesOffline(): Promise<void> {
		if (message === null || files.length === 0) return;
		for (const file of files) {
			try {
				await ensureAttachment(
					{ token, userId, message, file },
					{ notify: true },
				);
			} catch (err) {
				Alert.alert(t(DOWNLOAD_FAILED_KEY), errorMessage(err));
				return;
			}
		}
	}

	async function shareFiles(): Promise<void> {
		if (message === null || files.length === 0) return;
		try {
			const uris: string[] = [];
			const mimes: string[] = [];
			for (const file of files) {
				const ready = await ensureAttachment(
					{ token, userId, message, file },
					{ notify: true },
				);
				uris.push(ready);
				mimes.push(file.mimeType);
			}
			const title =
				files.length === 1
					? (singleFile?.originalName ?? t("Share"))
					: t("media.shareFiles");
			if (!(await shareLocalFiles(uris, mimes, title))) {
				Alert.alert(t("media.shareFailed"));
			}
		} catch (err) {
			Alert.alert(t(DOWNLOAD_FAILED_KEY), errorMessage(err));
		}
	}

	return {
		canOpenFile: singleFile !== undefined,
		canSaveFileOffline:
			files.length > 0 &&
			(singleFile === undefined || snapshot?.status !== "ready"),
		canShareFile: files.length > 0,
		fileOpenLabel: t("Open"),
		fileSaveLabel:
			files.length > 1 ? t("media.saveAllOffline") : t("media.saveOffline"),
		fileShareLabel: files.length > 1 ? t("media.shareFiles") : t("Share"),
		onOpenFile:
			singleFile === undefined
				? undefined
				: () => {
						onClose();
						void openFile(singleFile);
					},
		onSaveFileOffline: () => {
			onClose();
			void saveFilesOffline();
		},
		onShareFile: () => {
			onClose();
			void shareFiles();
		},
	};
}
