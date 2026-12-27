import {
	createPendingFileEntries,
	type LargeFileHandler,
	MAX_PENDING_FILES,
	PendingFileUrlTracker,
} from "@fastchat/shared/chat/pendingFiles";
import { getNotifications } from "@fastchat/shared/runtime";
import { useCallback, useEffect, useRef, useState } from "react";
import type { PendingFile } from "../types/api.ts";

export type { LargeFileHandler } from "@fastchat/shared/chat/pendingFiles";

interface UsePendingFilesReturn {
	pendingFiles: PendingFile[];
	setPendingFiles: React.Dispatch<React.SetStateAction<PendingFile[]>>;
	handleAttachFiles: (files: File[]) => Promise<void>;
	handleRemoveFile: (fileId: string) => void;
	clearAllPendingFiles: (keepObjectUrls?: boolean) => void;
	removePendingFiles: (fileIds: string[], keepObjectUrls?: boolean) => void;
}

export function usePendingFiles(
	onLargeFile?: LargeFileHandler,
	maxFileBytes?: number,
): UsePendingFilesReturn {
	const [pendingFiles, setPendingFilesState] = useState<PendingFile[]>([]);
	const trackerRef = useRef<PendingFileUrlTracker | null>(null);
	if (trackerRef.current === null) {
		trackerRef.current = new PendingFileUrlTracker();
	}
	const filesRef = useRef(pendingFiles);
	useEffect(() => {
		filesRef.current = pendingFiles;
	}, [pendingFiles]);

	useEffect(() => {
		const tracker = trackerRef.current;
		return () => tracker?.dispose();
	}, []);

	const handleAttachFiles = useCallback(
		async (files: File[]) => {
			const entries = await createPendingFileEntries({
				files,
				existingCount: filesRef.current.length,
				onLargeFile,
				maxFileBytes,
				onFileTooLarge: (file) => {
					getNotifications().notify("error.fileTooLarge", {
						name: file.name,
					});
				},
				onFilesLimit: () => {
					getNotifications().notify("error.tooManyFiles", {
						max: MAX_PENDING_FILES,
					});
				},
			});
			const tracker = trackerRef.current;
			for (const entry of entries) tracker?.track(entry.blobUrl);
			setPendingFilesState((prev) => [...prev, ...entries]);
		},
		[onLargeFile, maxFileBytes],
	);

	const handleRemoveFile = useCallback((fileId: string) => {
		const removed = filesRef.current.find((f) => f.id === fileId);
		if (removed) trackerRef.current?.revoke(removed.blobUrl);
		setPendingFilesState((prev) => prev.filter((f) => f.id !== fileId));
	}, []);

	const clearAllPendingFiles = useCallback((keepObjectUrls = false) => {
		for (const f of filesRef.current) {
			if (keepObjectUrls) trackerRef.current?.forget(f.blobUrl);
			else trackerRef.current?.revoke(f.blobUrl);
		}
		setPendingFilesState([]);
	}, []);

	const removePendingFiles = useCallback(
		(fileIds: string[], keepObjectUrls = false) => {
			const ids = new Set(fileIds);
			for (const f of filesRef.current) {
				if (!ids.has(f.id)) continue;
				if (keepObjectUrls) trackerRef.current?.forget(f.blobUrl);
				else trackerRef.current?.revoke(f.blobUrl);
			}
			setPendingFilesState((prev) => prev.filter((f) => !ids.has(f.id)));
		},
		[],
	);

	const setPendingFiles = useCallback<
		React.Dispatch<React.SetStateAction<PendingFile[]>>
	>((action) => {
		const prev = filesRef.current;
		const next = typeof action === "function" ? action(prev) : action;
		trackerRef.current?.sync(prev, next);
		setPendingFilesState(next);
	}, []);

	return {
		pendingFiles,
		setPendingFiles,
		handleAttachFiles,
		handleRemoveFile,
		clearAllPendingFiles,
		removePendingFiles,
	};
}
