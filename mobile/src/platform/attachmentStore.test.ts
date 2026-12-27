import type { FileInfo } from "@fastchat/shared/types/api";
import { beforeEach, describe, expect, it } from "vitest";
import { putMockFile, resetMockFiles } from "../test/expoFileSystemMock.ts";
import {
	attachmentFileFor,
	clearAttachmentDiskCache,
	dropAttachmentFiles,
} from "./attachmentStore.ts";

const file = {
	id: "f1",
	mimeType: "application/pdf",
	size: 4,
	originalName: "report.pdf",
	fileType: "file",
	url: "/api/files/f1/content",
} as FileInfo;

beforeEach(() => {
	resetMockFiles();
});

describe("attachment disk cache", () => {
	it("drops cached plaintext for the deleted file", async () => {
		const target = attachmentFileFor({
			userId: "u1",
			file,
			keyPresent: true,
			name: "report.pdf",
		});
		putMockFile(target.uri, new Uint8Array([1, 2, 3, 4]));
		expect(target.exists).toBe(true);
		await dropAttachmentFiles([file]);
		expect(target.exists).toBe(false);
	});

	it("clears every cached attachment on lock or logout", () => {
		const first = attachmentFileFor({
			userId: "u1",
			file,
			keyPresent: true,
			name: "report.pdf",
		});
		const second = attachmentFileFor({
			userId: "u2",
			file: { ...file, id: "f2" },
			keyPresent: false,
			name: "photo.jpg",
		});
		putMockFile(first.uri, new Uint8Array([1]));
		putMockFile(second.uri, new Uint8Array([2]));
		clearAttachmentDiskCache();
		expect(first.exists).toBe(false);
		expect(second.exists).toBe(false);
	});
});
