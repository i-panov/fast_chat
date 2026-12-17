import { describe, expect, it } from "vitest";
import { createMobileFileCache } from "./fileCache.ts";
import { createMobileFileLifecycle } from "./fileLifecycle.ts";
import { mobileFiles, resolveMobileObjectUrl } from "./files.ts";

describe("mobile files and caches", () => {
	it("creates named files and resolves in-memory object URLs", () => {
		const file = mobileFiles.createFile(
			new Blob(["hello"]),
			"a.txt",
			"text/plain",
		);
		expect(file.name).toBe("a.txt");
		expect(file.type).toBe("text/plain");

		const url = mobileFiles.createObjectUrl(file);
		expect(url.startsWith("blob:fastchat-mobile/")).toBe(true);
		expect(resolveMobileObjectUrl(url)).toBe(file);
		mobileFiles.revokeObjectUrl(url);
		expect(resolveMobileObjectUrl(url)).toBeUndefined();
	});

	it("tracks decrypted cache entries and releases them", async () => {
		const cache = createMobileFileCache(mobileFiles);
		await cache.cacheDecryptedFile(
			"decrypted:u1:k1",
			new Blob(["plain"]),
			"alice:test",
		);
		cache.rememberDecryptedUrl("decrypted:hash:abc:k1", new Blob(["plain"]));
		cache.dropForFileUrl("u1");
		await cache.clearDecryptedFileCache("alice:test");
		expect(cache.decryptedHashCacheKey("abc", { key: "k1" })).toBe(
			"decrypted:hash:abc:k1",
		);
	});

	it("revokes dropped local previews", () => {
		const cache = createMobileFileCache(mobileFiles);
		const lifecycle = createMobileFileLifecycle(mobileFiles, cache);
		const url = mobileFiles.createObjectUrl(new Blob(["x"]));
		lifecycle.releaseLocalFileUrls([
			{
				id: "f1",
				mimeType: "image/png",
				size: 1,
				originalName: "a.png",
				fileType: "photo",
				url,
			},
		]);
		expect(resolveMobileObjectUrl(url)).toBeUndefined();
	});
});
