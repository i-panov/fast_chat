import type { FileInfo, Location, Message } from "../types/api.ts";

export interface ChatInfoFile {
	messageId: string;
	createdAt: string;
	fromId: string;
	fromNick: string;
	file: FileInfo;
}

export interface ChatInfoLocation {
	messageId: string;
	createdAt: string;
	fromId: string;
	fromNick: string;
	location: Location;
}

export interface ChatInfoLink {
	messageId: string;
	createdAt: string;
	fromId: string;
	fromNick: string;
	url: string;
}

export interface ChatInfo {
	files: ChatInfoFile[];
	videos: ChatInfoFile[];
	audios: ChatInfoFile[];
	locations: ChatInfoLocation[];
	links: ChatInfoLink[];
}

const URL_RE = /https?:\/\/[^\s<>()]+/g;
// The bracket classes exclude `[` so a failed match stops at the next link
// start instead of rescanning the rest of the text (CodeQL js/polynomial-redos).
const MD_LINK_RE = /\[[^[\]]+\]\((https?:\/\/[^[\s)]+)\)/g;
const URL_TAIL_RE = /[.,;:!?]/;

function trimUrlTail(url: string): string {
	let end = url.length;
	while (end > 0 && URL_TAIL_RE.test(url[end - 1] ?? "")) end -= 1;
	return url.slice(0, end);
}

export function extractLinks(text: string): string[] {
	const found: string[] = [];
	const seen = new Set<string>();
	for (const match of text.matchAll(MD_LINK_RE)) {
		const url = trimUrlTail(match[1] ?? "");
		if (url !== "" && !seen.has(url)) {
			seen.add(url);
			found.push(url);
		}
	}
	const withoutMarkdown = text.replace(MD_LINK_RE, " ");
	for (const match of withoutMarkdown.matchAll(URL_RE)) {
		const url = trimUrlTail(match[0]);
		if (url !== "" && !seen.has(url)) {
			seen.add(url);
			found.push(url);
		}
	}
	return found;
}

function fileBucket(file: FileInfo): "files" | "videos" | "audios" {
	if (file.fileType === "video" || file.mimeType.startsWith("video/")) {
		return "videos";
	}
	if (file.fileType === "audio" || file.mimeType.startsWith("audio/")) {
		return "audios";
	}
	return "files";
}

export function collectChatInfo(
	messages: ReadonlyArray<
		Pick<
			Message,
			"id" | "createdAt" | "fromId" | "fromNick" | "text" | "files" | "location"
		>
	>,
): ChatInfo {
	const info: ChatInfo = {
		files: [],
		videos: [],
		audios: [],
		locations: [],
		links: [],
	};
	for (const message of messages) {
		const base = {
			messageId: message.id,
			createdAt: message.createdAt,
			fromId: message.fromId,
			fromNick: message.fromNick,
		};
		for (const file of message.files ?? []) {
			const entry: ChatInfoFile = { ...base, file };
			info[fileBucket(file)].push(entry);
		}
		if (message.location !== undefined) {
			info.locations.push({ ...base, location: message.location });
		}
		for (const url of extractLinks(message.text)) {
			info.links.push({ ...base, url });
		}
	}
	const byNewest = <T extends { createdAt: string }>(items: T[]): T[] =>
		items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	byNewest(info.files);
	byNewest(info.videos);
	byNewest(info.audios);
	byNewest(info.locations);
	byNewest(info.links);
	return info;
}
