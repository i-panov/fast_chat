import { describe, expect, it } from "vitest";
import { collectChatInfo, extractLinks } from "./chatInfo.ts";

describe("chat info helpers", () => {
	it("extracts markdown and bare links without trailing punctuation", () => {
		expect(
			extractLinks(
				"see [docs](https://example.com/docs) and https://example.com/a, plus https://example.com/docs.",
			),
		).toEqual(["https://example.com/docs", "https://example.com/a"]);
	});

	it("groups files, videos, audios, locations and links newest first", () => {
		const base = {
			fromId: "u1",
			fromNick: "Alice",
		};
		const info = collectChatInfo([
			{
				...base,
				id: "m1",
				createdAt: "2026-01-01T10:00:00Z",
				text: "https://example.com/old",
				files: [
					{
						id: "f1",
						mimeType: "application/pdf",
						size: 10,
						originalName: "a.pdf",
						fileType: "file",
						url: "/f1",
					},
				],
			},
			{
				...base,
				id: "m2",
				createdAt: "2026-01-02T10:00:00Z",
				text: "look https://example.com/new",
				files: [
					{
						id: "f2",
						mimeType: "video/mp4",
						size: 20,
						originalName: "v.mp4",
						fileType: "video",
						url: "/f2",
					},
					{
						id: "f3",
						mimeType: "audio/mpeg",
						size: 30,
						originalName: "a.mp3",
						fileType: "audio",
						url: "/f3",
					},
				],
				location: { lat: 1, lng: 2 },
			},
		]);
		expect(info.files.map((f) => f.file.id)).toEqual(["f1"]);
		expect(info.videos.map((f) => f.file.id)).toEqual(["f2"]);
		expect(info.audios.map((f) => f.file.id)).toEqual(["f3"]);
		expect(info.locations[0]?.messageId).toBe("m2");
		expect(info.links.map((l) => l.url)).toEqual([
			"https://example.com/new",
			"https://example.com/old",
		]);
	});
});
