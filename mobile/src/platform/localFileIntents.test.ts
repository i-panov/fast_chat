import { File as ExpoFile } from "expo-file-system";
import { Share } from "react-native";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { putMockFile, resetMockFiles } from "../test/expoFileSystemMock.ts";
import { openLocalFile, shareLocalFiles } from "./localFileIntents.ts";

beforeEach(() => {
	vi.restoreAllMocks();
	resetMockFiles();
});

describe("local file intents fallback", () => {
	it("opens through expo preview with a normalized MIME hint", async () => {
		const uri = new ExpoFile("file:///tmp/cache/report.html").uri;
		putMockFile(uri, new Uint8Array([1, 2, 3]));
		const preview = vi
			.spyOn(ExpoFile.prototype, "preview")
			.mockResolvedValue(undefined);

		await expect(openLocalFile(uri, "text/html; charset=utf-8")).resolves.toBe(
			true,
		);
		expect(preview).toHaveBeenCalledWith({ mimeType: "text/html" });
	});

	it("prefers the APK extension over a server-sniffed zip MIME", async () => {
		const uri = new ExpoFile("file:///tmp/cache/fast-chat.apk").uri;
		putMockFile(uri, new Uint8Array([1, 2, 3]));
		const preview = vi
			.spyOn(ExpoFile.prototype, "preview")
			.mockResolvedValue(undefined);

		await expect(openLocalFile(uri, "application/zip")).resolves.toBe(true);
		expect(preview).toHaveBeenCalledWith({
			mimeType: "application/vnd.android.package-archive",
		});
	});

	it("falls back to the React Native share sheet without native bridge", async () => {
		const uri = new ExpoFile("file:///tmp/cache/report.pdf").uri;
		const share = vi.spyOn(Share, "share");

		await expect(
			shareLocalFiles([uri], ["application/pdf"], "report.pdf"),
		).resolves.toBe(true);
		expect(share).toHaveBeenCalledWith({ url: uri, message: "report.pdf" });
	});
});
