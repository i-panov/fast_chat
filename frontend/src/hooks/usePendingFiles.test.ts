import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LargeFileThreshold } from "../types/api.ts";
import { usePendingFiles } from "./usePendingFiles.ts";

const revokeObjectURL = vi.fn();

function smallFile(name = "a.txt", type = "text/plain") {
	return new File(["data"], name, { type });
}

function largeFile(): File {
	return {
		name: "big.bin",
		size: LargeFileThreshold + 1,
		type: "application/octet-stream",
	} as File;
}

beforeEach(() => {
	let n = 0;
	URL.createObjectURL = vi.fn(() => `blob:mock-${n++}`);
	revokeObjectURL.mockClear();
	URL.revokeObjectURL = revokeObjectURL;
});

afterEach(() => {
	vi.restoreAllMocks();
});

function captureNotifications(): {
	notifications: Array<{ message: string; type: string }>;
	dispose: () => void;
} {
	const notifications: Array<{ message: string; type: string }> = [];
	const listener = (event: Event) => {
		notifications.push(
			(event as CustomEvent<{ message: string; type: string }>).detail,
		);
	};
	window.addEventListener("app:notification", listener);
	return {
		notifications,
		dispose: () => window.removeEventListener("app:notification", listener),
	};
}

describe("usePendingFiles", () => {
	it("attaches small files encrypted", async () => {
		const { result } = renderHook(() => usePendingFiles());

		await act(async () => {
			await result.current.handleAttachFiles([
				smallFile("a.txt", "text/plain"),
				smallFile("b.png", "image/png"),
			]);
		});

		expect(result.current.pendingFiles).toHaveLength(2);
		expect(result.current.pendingFiles[0]).toMatchObject({
			originalName: "a.txt",
			mimeType: "text/plain",
			fileType: "file",
			encrypted: true,
		});
		expect(result.current.pendingFiles[1].fileType).toBe("photo");
	});

	it("attaches at most ten files and tells the user about dropped ones", async () => {
		// The server rejects more than ten attachments per message; encrypting
		// and uploading the extras first only produces a terminal 400 and
		// orphaned blobs.
		const captured = captureNotifications();
		try {
			const { result } = renderHook(() => usePendingFiles());

			await act(async () => {
				await result.current.handleAttachFiles(
					Array.from({ length: 12 }, (_, i) => smallFile(`f${i}.txt`)),
				);
			});

			expect(result.current.pendingFiles).toHaveLength(10);
			expect(captured.notifications.some((n) => n.type === "error")).toBe(true);
		} finally {
			captured.dispose();
		}
	});

	it("encrypts large files by default", async () => {
		const { result } = renderHook(() => usePendingFiles());

		await act(async () => {
			await result.current.handleAttachFiles([largeFile()]);
		});

		expect(result.current.pendingFiles[0].encrypted).toBe(true);
	});

	it("asks before adding large files", async () => {
		const onLargeFile = vi.fn(
			(_file: File, resolve: (encrypt: boolean) => void) => {
				resolve(false);
			},
		);
		const { result } = renderHook(() => usePendingFiles(onLargeFile));

		await act(async () => {
			await result.current.handleAttachFiles([largeFile()]);
		});

		expect(onLargeFile).toHaveBeenCalledTimes(1);
		expect(result.current.pendingFiles[0].encrypted).toBe(false);
	});

	it("rejects files above maxFileBytes before previewing or prompting", async () => {
		const captured = captureNotifications();
		const onLargeFile = vi.fn();
		try {
			const { result } = renderHook(() => usePendingFiles(onLargeFile, 4));

			await act(async () => {
				await result.current.handleAttachFiles([
					new File(["12345"], "too-big.bin"),
					new File(["1234"], "fits.bin"),
				]);
			});

			expect(result.current.pendingFiles.map((f) => f.originalName)).toEqual([
				"fits.bin",
			]);
			expect(onLargeFile).not.toHaveBeenCalled();
			expect(captured.notifications.some((n) => n.type === "error")).toBe(true);
		} finally {
			captured.dispose();
		}
	});

	it("removes a file and revokes its URL", async () => {
		const { result } = renderHook(() => usePendingFiles());

		await act(async () => {
			await result.current.handleAttachFiles([smallFile()]);
		});
		const [entry] = result.current.pendingFiles;

		act(() => {
			result.current.handleRemoveFile(entry.id);
		});

		expect(result.current.pendingFiles).toEqual([]);
		expect(revokeObjectURL).toHaveBeenCalledWith(entry.blobUrl);
	});

	it("clears everything at once", async () => {
		const { result } = renderHook(() => usePendingFiles());

		await act(async () => {
			await result.current.handleAttachFiles([smallFile("a"), smallFile("b")]);
		});

		act(() => {
			result.current.clearAllPendingFiles();
		});

		expect(result.current.pendingFiles).toEqual([]);
		expect(revokeObjectURL).toHaveBeenCalledTimes(2);
	});

	it("keeps the preview URL for a sent message until the row releases it", async () => {
		// After a successful send the stored row renders the picked file from
		// this URL; revoking it here would break the bubble for the whole
		// upload. Ownership moves to the row, including on unmount.
		const { result, unmount } = renderHook(() => usePendingFiles());

		await act(async () => {
			await result.current.handleAttachFiles([smallFile()]);
		});
		const [entry] = result.current.pendingFiles;

		act(() => {
			result.current.clearAllPendingFiles(true);
		});

		expect(result.current.pendingFiles).toEqual([]);
		expect(revokeObjectURL).not.toHaveBeenCalledWith(entry.blobUrl);

		unmount();
		expect(revokeObjectURL).not.toHaveBeenCalledWith(entry.blobUrl);
	});

	it("revokes remaining URLs on unmount", async () => {
		const { result, unmount } = renderHook(() => usePendingFiles());

		await act(async () => {
			await result.current.handleAttachFiles([smallFile()]);
		});
		const [entry] = result.current.pendingFiles;

		unmount();

		expect(revokeObjectURL).toHaveBeenCalledWith(entry.blobUrl);
	});
});
