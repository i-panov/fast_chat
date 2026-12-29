import { File as ExpoFile } from "expo-file-system";
import { Share } from "react-native";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { putMockFile, resetMockFiles } from "../test/expoFileSystemMock.ts";

const nativeMock = vi.hoisted(() => ({
	openFile: vi.fn(async () => false),
	shareFiles: vi.fn(async () => false),
}));

vi.mock("../../modules/fastchat-unified-push/index.ts", () => ({
	FastChatDownloadsNative: nativeMock,
}));

const { openLocalFile, shareLocalFiles } = await import(
	"./localFileIntents.ts"
);

beforeEach(() => {
	vi.clearAllMocks();
	resetMockFiles();
	nativeMock.openFile.mockResolvedValue(false);
	nativeMock.shareFiles.mockResolvedValue(false);
});

describe("local file fallback after native refusal", () => {
	it("falls back to expo preview when the native intent bridge returns false", async () => {
		const uri = new ExpoFile("file:///tmp/cache/fast-chat.apk").uri;
		putMockFile(uri, new Uint8Array([1, 2, 3]));
		const preview = vi
			.spyOn(ExpoFile.prototype, "preview")
			.mockResolvedValue(undefined);

		await expect(openLocalFile(uri, "application/zip")).resolves.toBe(true);
		expect(nativeMock.openFile).toHaveBeenCalledWith(
			uri,
			"application/vnd.android.package-archive",
		);
		expect(preview).toHaveBeenCalledWith({
			mimeType: "application/vnd.android.package-archive",
		});
	});

	it("falls back to the RN share sheet when native sharing returns false", async () => {
		const uri = new ExpoFile("file:///tmp/cache/report.pdf").uri;
		const share = vi.spyOn(Share, "share");

		await expect(
			shareLocalFiles([uri], ["application/pdf"], "report.pdf"),
		).resolves.toBe(true);
		expect(nativeMock.shareFiles).toHaveBeenCalled();
		expect(share).toHaveBeenCalledWith({
			url: uri,
			message: "report.pdf",
		});
	});
});
