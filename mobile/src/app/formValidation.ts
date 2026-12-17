export const MAX_DISPLAY_NAME = 64;
export const MAX_GROUP_NAME = 60;

export function runeLength(value: string): number {
	return Array.from(value).length;
}

function isControlChar(char: string): boolean {
	const code = char.codePointAt(0) ?? 0;
	return (
		code <= 0x1f ||
		(code >= 0x7f && code <= 0x9f) ||
		code === 0x2028 ||
		code === 0x2029 ||
		(code >= 0x202a && code <= 0x202e) ||
		(code >= 0x2066 && code <= 0x2069)
	);
}

export function stripControlChars(value: string): string {
	return [...value].filter((char) => !isControlChar(char)).join("");
}

export function validateDisplayName(value: string): string | null {
	const trimmed = value.trim();
	const length = runeLength(trimmed);
	if (length < 1 || length > MAX_DISPLAY_NAME) {
		return `Display name must be 1..${MAX_DISPLAY_NAME} characters`;
	}
	return null;
}

export function validateGroupName(value: string): string | null {
	const trimmed = value.trim();
	const length = runeLength(trimmed);
	if (length < 1 || length > MAX_GROUP_NAME) {
		return `Group name must be 1..${MAX_GROUP_NAME} characters`;
	}
	return null;
}
