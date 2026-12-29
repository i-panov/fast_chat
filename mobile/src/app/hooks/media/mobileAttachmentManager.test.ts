import type { FileInfo, Message } from "@fastchat/shared/types/api";
import { Directory, File as ExpoFile, Paths } from "expo-file-system";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { translate } from "../../../i18n/store.ts";
import {
	putMockFile,
	resetMockFiles,
} from "../../../test/expoFileSystemMock.ts";
import {
	attachmentCacheKey,
	attachmentFile,
	clearAttachmentCache,
	ensureAttachment,
	getStoredSnapshot,
} from "./mobileAttachmentManager.ts";

const fileMocks = vi.hoisted(() => ({
	show: vi.fn(),
	complete: vi.fn(),
	hide: vi.fn(),
}));

const cryptoMocks = vi.hoisted(() => ({
	decrypt: vi.fn(),
}));

vi.mock("../../../platform/streamingFileCrypto.ts", () => ({
	decryptFileToFile: cryptoMocks.decrypt,
}));

vi.mock("../../../platform/localFileIntents.ts", () => ({
	showDownloadNotificationProgress: fileMocks.show,
	completeDownloadNotification: fileMocks.complete,
	hideDownloadNotification: fileMocks.hide,
	openLocalFile: vi.fn(async () => true),
	shareLocalFiles: vi.fn(async () => true),
}));

const file = {
	id: "f1",
	mimeType: "application/pdf",
	size: 4,
	originalName: "report.pdf",
	fileType: "file",
	url: "/api/files/f1/content",
} as FileInfo;

const message = {
	id: "m1",
	chatId: "c1",
	fromId: "u1",
	fromNick: "alice",
	text: "",
	createdAt: "2026-01-01T00:00:00Z",
	status: "sent",
	files: [file],
} as unknown as Message;

const params = { token: "tok", userId: "u1", message, file };

beforeEach(() => {
	vi.restoreAllMocks();
	clearAttachmentCache();
	resetMockFiles();
	vi.clearAllMocks();
});

describe("mobile attachment manager", () => {
	it("downloads a file, reports progress and completes the notification", async () => {
		const download = vi
			.spyOn(ExpoFile, "downloadFileAsync")
			.mockImplementation(async (_url, destination, options) => {
				const onProgress = (
					options as {
						onProgress?: (data: {
							bytesWritten: number;
							totalBytes: number;
						}) => void;
					}
				)?.onProgress;
				onProgress?.({ bytesWritten: 2, totalBytes: 4 });
				putMockFile(destination.uri, new Uint8Array([1, 2, 3, 4]));
				onProgress?.({ bytesWritten: 4, totalBytes: 4 });
				return destination as ExpoFile;
			});

		const uri = await ensureAttachment(params, { notify: true });

		const key = attachmentCacheKey(params);
		const target = attachmentFile(params);
		expect(uri).toBe(target.uri);
		expect(target.exists).toBe(true);
		expect(target.size).toBe(4);
		expect(download).toHaveBeenCalledTimes(1);
		expect(fileMocks.show).toHaveBeenCalled();
		expect(fileMocks.complete).toHaveBeenCalledWith(
			key,
			"report.pdf",
			"File downloaded",
			target.uri,
			"application/pdf",
		);
		expect(getStoredSnapshot(key)).toMatchObject({
			status: "ready",
			uri: target.uri,
			progress: 1,
			error: null,
		});
	});

	it("reuses a complete cached file without downloading again", async () => {
		const key = attachmentCacheKey(params);
		const target = attachmentFile(params);
		putMockFile(target.uri, new Uint8Array([1, 2, 3, 4]));
		const download = vi.spyOn(ExpoFile, "downloadFileAsync");

		const uri = await ensureAttachment(params, { notify: true });

		expect(uri).toBe(target.uri);
		expect(download).not.toHaveBeenCalled();
		expect(fileMocks.complete).not.toHaveBeenCalled();
		expect(getStoredSnapshot(key).status).toBe("ready");
	});

	it("replaces a partial cached file instead of opening it", async () => {
		const target = attachmentFile(params);
		putMockFile(target.uri, new Uint8Array([9, 9]));
		vi.spyOn(ExpoFile, "downloadFileAsync").mockImplementation(
			async (_url, destination) => {
				putMockFile(destination.uri, new Uint8Array([1, 2, 3, 4]));
				return destination as ExpoFile;
			},
		);

		const uri = await ensureAttachment(params);

		expect(uri).toBe(target.uri);
		expect(target.size).toBe(4);
	});

	it("opens an encrypted attachment even when file.size describes the ciphertext", async () => {
		const encryptedFile = { ...file, size: 6 };
		const encryptedMessage = {
			...message,
			files: [encryptedFile],
			fileKeys: {
				f1: { key: "a2V5", nonce: "bm9uY2U=" },
			},
		} as unknown as Message;
		const encryptedParams = {
			token: "tok",
			userId: "u1",
			message: encryptedMessage,
			file: encryptedFile,
		};
		vi.spyOn(ExpoFile, "downloadFileAsync").mockImplementation(
			async (_url, destination) => {
				putMockFile(destination.uri, new Uint8Array([1, 2, 3, 4, 5, 6]));
				return destination as ExpoFile;
			},
		);
		cryptoMocks.decrypt.mockImplementation(
			async (_source, target: ExpoFile) => {
				await target.write(new Uint8Array([1, 2, 3, 4]));
			},
		);

		const uri = await ensureAttachment(encryptedParams);

		expect(uri).toBe(attachmentFile(encryptedParams).uri);
		expect(getStoredSnapshot(attachmentCacheKey(encryptedParams)).status).toBe(
			"ready",
		);
	});

	it("retries a transient background socket abort and completes the download", async () => {
		let attempts = 0;
		const download = vi
			.spyOn(ExpoFile, "downloadFileAsync")
			.mockImplementation(async (_url, destination) => {
				attempts += 1;
				if (attempts === 1) {
					throw new Error(
						"Call to function 'FileSystem.downloadFileAsync' has been rejected. Caused by: java.net.SocketException: Software caused connection abort",
					);
				}
				putMockFile(destination.uri, new Uint8Array([1, 2, 3, 4]));
				return destination as ExpoFile;
			});

		const uri = await ensureAttachment(params, { notify: true });

		expect(uri).toBe(attachmentFile(params).uri);
		expect(download).toHaveBeenCalledTimes(2);
		expect(getStoredSnapshot(attachmentCacheKey(params)).status).toBe("ready");
	});

	it("cleans partial files and stores a localized error when download fails", async () => {
		const key = attachmentCacheKey(params);
		const download = vi
			.spyOn(ExpoFile, "downloadFileAsync")
			.mockImplementation(async (_url, destination) => {
				putMockFile(destination.uri, new Uint8Array([1]));
				throw new Error("network down");
			});

		await expect(ensureAttachment(params, { notify: true })).rejects.toThrow(
			translate("media.downloadFailed"),
		);
		expect(download).toHaveBeenCalledTimes(3);

		expect(getStoredSnapshot(key)).toMatchObject({
			status: "error",
			error: translate("media.downloadFailed"),
			uri: null,
		});
		expect(fileMocks.hide).toHaveBeenCalledWith(key);
		const part = new ExpoFile(new Directory(Paths.cache), `${key}.part`);
		expect(part.exists).toBe(false);
		const target = attachmentFile(params);
		expect(target.exists).toBe(false);
	});
});
