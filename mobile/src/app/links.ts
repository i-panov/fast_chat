export function inviteTokenFromUrl(url: string): string | null {
	const match = /(?:^|\/)join\/([A-Za-z0-9_-]+)/.exec(url);
	return match === null ? null : match[1];
}

export function chatIdFromUrl(url: string): string | null {
	const match = /(?:^|\/)chat\/([A-Za-z0-9_-]+)/.exec(url);
	return match === null ? null : match[1];
}
