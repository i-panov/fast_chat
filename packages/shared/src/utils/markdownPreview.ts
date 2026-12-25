const FENCE_RE = /```[^\n]*\n?([\s\S]*?)```/g;
const NEWLINE_RE = /\r?\n/;
const HEADING_RE = /^#{1,6}\s+/;
const QUOTE_RE = /^(?:>\s?)+/;
const LIST_RE = /^(?:[-*+]|\d+[.)])\s+(.*)$/;
const RULE_RE = /^(?:-{3,}|\*{3,}|_{3,})$/;
const TABLE_SEP_RE = /^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?$/;
const TABLE_ROW_RE = /^\|.*\|$/;
const INLINE_CODE_RE = /`([^`]+)`/g;
const IMAGE_RE = /!\[([^\]]*)\]\(([^)\s]+)\)/g;
const LINK_RE = /\[([^\]]+)\]\([^)\s]+\)/g;
const AUTOLINK_RE = /<((?:https?:|mailto:)[^>\s]+)>/gi;
const BOLD_ITALIC_STAR_RE = /\*\*\*([^*]+)\*\*\*/g;
const BOLD_ITALIC_UNDERSCORE_RE = /___([^_]+)___/g;
const BOLD_STAR_RE = /\*\*([^*]+)\*\*/g;
const BOLD_UNDERSCORE_RE = /__([^_]+)__/g;
const STRIKE_RE = /~~([^~]+)~~/g;
const ITALIC_STAR_RE = /(^|[\s(])\*([^*\n]+)\*(?=$|[\s).,!?:;])/g;
const ITALIC_UNDERSCORE_RE = /(^|[\s(])_([^_\n]+)_(?=$|[\s).,!?:;])/g;
const ESCAPED_CHAR_RE = /\\([\\`*_{}[\]()#+\-.!>~|])/g;
const WHITESPACE_RE = /\s+/g;

// Render enough of the GFM subset used by MessageText as readable plain
// text for one-line surfaces such as the chat list preview.
export function markdownPreview(text: string): string {
	if (text.trim() === "") return "";
	const withoutFences = text.replace(FENCE_RE, "$1");
	const lines: string[] = [];
	for (const rawLine of withoutFences.split(NEWLINE_RE)) {
		const line = rawLine.trim();
		if (line === "" || RULE_RE.test(line) || TABLE_SEP_RE.test(line)) {
			continue;
		}
		if (TABLE_ROW_RE.test(line)) {
			lines.push(
				line
					.slice(1, -1)
					.split("|")
					.map((cell) => cell.trim())
					.join(" "),
			);
			continue;
		}
		const cleaned = line.replace(HEADING_RE, "").replace(QUOTE_RE, "");
		const list = LIST_RE.exec(cleaned);
		lines.push(list === null ? cleaned : `• ${list[1] ?? ""}`);
	}
	const joined = lines.join(" ");
	return joined
		.replace(INLINE_CODE_RE, "$1")
		.replace(IMAGE_RE, (_match, alt: string, url: string) => alt || url)
		.replace(LINK_RE, "$1")
		.replace(AUTOLINK_RE, "$1")
		.replace(BOLD_ITALIC_STAR_RE, "$1")
		.replace(BOLD_ITALIC_UNDERSCORE_RE, "$1")
		.replace(BOLD_STAR_RE, "$1")
		.replace(BOLD_UNDERSCORE_RE, "$1")
		.replace(STRIKE_RE, "$1")
		.replace(ITALIC_STAR_RE, "$1$2")
		.replace(ITALIC_UNDERSCORE_RE, "$1$2")
		.replace(ESCAPED_CHAR_RE, "$1")
		.replace(WHITESPACE_RE, " ")
		.trim();
}
