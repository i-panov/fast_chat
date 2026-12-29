/* eslint-disable max-lines -- markdown block parser and inline renderer share one AST; splitting them would duplicate types and helpers. */
import { useState } from "react";
import {
	Image,
	Linking,
	Pressable,
	ScrollView,
	Text,
	View,
} from "react-native";
import { useI18n } from "../../../../i18n/store.ts";
import { styles } from "./messageText.styles.ts";

const SAFE_SCHEME_RE = /^(https?:|mailto:)/i;
const REMOTE_IMAGE_RE = /^https?:\/\//i;
const INLINE_RE =
	/`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|!\[[^\]\n]*\]\([^)\s]+\)|\[[^\]\n]+\]\([^)\s]+\)|https?:\/\/[^\s<>()]+|@[A-Za-z0-9_.-]+/g;
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const QUOTE_RE = /^\s*>\s?(.*)$/;
const LIST_RE = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/;
const RULE_RE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const IMAGE_ONLY_RE = /^!\[([^\]]*)\]\(([^)\s]+)\)$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const MAX_INLINE_IMAGE_CHARS = 200_000;

type Translate = ReturnType<typeof useI18n>["t"];

type MdBlock =
	| { kind: "paragraph"; text: string }
	| { kind: "heading"; level: number; text: string }
	| { kind: "list"; ordered: boolean; items: string[] }
	| { kind: "quote"; text: string }
	| { kind: "table"; header: string[]; rows: string[][] }
	| { kind: "image"; alt: string; src: string }
	| { kind: "rule" };

function isSafeUrl(url: string): boolean {
	return SAFE_SCHEME_RE.test(url.trim());
}

function openUrl(url: string): void {
	if (isSafeUrl(url)) void Linking.openURL(url.trim());
}

function MarkdownImage({
	alt,
	src,
	testKey,
}: {
	alt: string;
	src: string;
	testKey: string;
}) {
	const { t } = useI18n();
	const [loaded, setLoaded] = useState(false);
	const trimmed = src.trim();
	const isInlineData = trimmed.toLowerCase().startsWith("data:");
	const isRemote = REMOTE_IMAGE_RE.test(trimmed);
	if (isInlineData) {
		if (trimmed.length > MAX_INLINE_IMAGE_CHARS) {
			return <Text style={styles.text}>{alt}</Text>;
		}
		return (
			<Image
				testID={`markdown-image-${testKey}`}
				source={{ uri: trimmed }}
				style={styles.image}
				resizeMode="contain"
			/>
		);
	}
	if (!isRemote) return <Text style={styles.text}>{alt}</Text>;
	if (!loaded) {
		return (
			<Pressable
				testID={`markdown-image-load-${testKey}`}
				onPress={() => setLoaded(true)}
			>
				<Text style={styles.imageLoad}>
					{t("message.loadExternalImage", { alt })}
				</Text>
			</Pressable>
		);
	}
	return (
		<Image
			testID={`markdown-image-${testKey}`}
			source={{ uri: trimmed }}
			style={styles.image}
			resizeMode="contain"
		/>
	);
}

function renderInline(
	text: string,
	keyPrefix: string,
	t: Translate,
): React.ReactNode[] {
	const out: React.ReactNode[] = [];
	let last = 0;
	let match: RegExpExecArray | null = INLINE_RE.exec(text);
	let index = 0;
	while (match !== null) {
		if (match.index > last) {
			out.push(text.slice(last, match.index));
		}
		const token = match[0];
		const key = `${keyPrefix}-${index}`;
		index += 1;
		out.push(renderInlineToken(token, key, t));
		last = match.index + token.length;
		match = INLINE_RE.exec(text);
	}
	if (last < text.length) out.push(text.slice(last));
	return out;
}

function renderInlineToken(
	token: string,
	key: string,
	t: Translate,
): React.ReactNode {
	if (token.startsWith("@")) {
		return (
			<Text key={key} style={styles.mention}>
				{token}
			</Text>
		);
	}
	if (token.startsWith("`") && token.endsWith("`")) {
		return (
			<Text key={key} style={styles.inlineCode}>
				{token.slice(1, -1)}
			</Text>
		);
	}
	if (token.startsWith("**") && token.endsWith("**")) {
		return (
			<Text key={key} style={styles.bold}>
				{token.slice(2, -2)}
			</Text>
		);
	}
	if (token.startsWith("~~") && token.endsWith("~~")) {
		return (
			<Text key={key} style={styles.strike}>
				{token.slice(2, -2)}
			</Text>
		);
	}
	if (token.startsWith("![")) {
		return renderImageToken(token, key, t);
	}
	if (token.startsWith("[")) {
		return renderLinkToken(token, key);
	}
	if (isSafeUrl(token)) {
		return renderUrlToken(token, key);
	}
	return token;
}

function renderImageToken(
	token: string,
	key: string,
	t: Translate,
): React.ReactNode {
	const match = IMAGE_ONLY_RE.exec(token);
	const alt = match?.[1] ?? "";
	const url = match?.[2] ?? "";
	return (
		<Text
			key={key}
			style={styles.link}
			onPress={() => {
				openUrl(url);
			}}
		>
			{t("message.loadExternalImage", { alt: alt || url })}
		</Text>
	);
}

function renderLinkToken(token: string, key: string): React.ReactNode {
	const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
	const label = linkMatch?.[1] ?? token;
	const url = linkMatch?.[2] ?? "";
	return isSafeUrl(url) ? (
		<Text
			key={key}
			style={styles.link}
			onPress={() => {
				openUrl(url);
			}}
		>
			{label}
		</Text>
	) : (
		label
	);
}

function renderUrlToken(token: string, key: string): React.ReactNode {
	let url = token;
	let suffix = "";
	while (/[.,;:!?]$/.test(url)) {
		suffix = url.slice(-1) + suffix;
		url = url.slice(0, -1);
	}
	return (
		<Text key={key} style={styles.link} onPress={() => openUrl(url)}>
			{url}
			{suffix}
		</Text>
	);
}

function parseHeading(line: string): MdBlock | null {
	const match = HEADING_RE.exec(line);
	if (match === null) return null;
	return {
		kind: "heading",
		level: match[1]?.length ?? 1,
		text: match[2] ?? "",
	};
}

function parseListMarker(
	line: string,
): { ordered: boolean; content: string } | null {
	const match = LIST_RE.exec(line);
	if (match === null) return null;
	return {
		ordered: match[2] !== undefined,
		content: match[3] ?? "",
	};
}

function splitTableRow(line: string): string[] {
	return line
		.trim()
		.replace(/^\|/, "")
		.replace(/\|$/, "")
		.split("|")
		.map((cell) => cell.trim());
}

function isTableStart(lines: string[], index: number): boolean {
	if (index + 1 >= lines.length) return false;
	const header = lines[index] ?? "";
	const sep = lines[index + 1] ?? "";
	return header.includes("|") && TABLE_SEP_RE.test(sep);
}

function startsBlock(lines: string[], index: number): boolean {
	const line = lines[index] ?? "";
	if (line.trim() === "") return true;
	if (HEADING_RE.test(line) || RULE_RE.test(line) || QUOTE_RE.test(line)) {
		return true;
	}
	if (IMAGE_ONLY_RE.test(line.trim())) return true;
	if (parseListMarker(line) !== null) return true;
	return isTableStart(lines, index);
}

function parseBlocks(chunk: string): MdBlock[] {
	const lines = chunk.split(/\r?\n/);
	const blocks: MdBlock[] = [];
	let i = 0;
	while (i < lines.length) {
		const line = lines[i] ?? "";
		if (line.trim() === "") {
			i += 1;
			continue;
		}
		const heading = parseHeading(line);
		if (heading !== null) {
			blocks.push(heading);
			i += 1;
			continue;
		}
		if (RULE_RE.test(line)) {
			blocks.push({ kind: "rule" });
			i += 1;
			continue;
		}
		if (IMAGE_ONLY_RE.test(line.trim())) {
			const match = IMAGE_ONLY_RE.exec(line.trim());
			blocks.push({
				kind: "image",
				alt: match?.[1] ?? "",
				src: match?.[2] ?? "",
			});
			i += 1;
			continue;
		}
		if (isTableStart(lines, i)) {
			const header = splitTableRow(line);
			const rows: string[][] = [];
			i += 2;
			while (i < lines.length && (lines[i] ?? "").includes("|")) {
				rows.push(splitTableRow(lines[i] ?? ""));
				i += 1;
			}
			blocks.push({ kind: "table", header, rows });
			continue;
		}
		const list = parseListMarker(line);
		if (list !== null) {
			const items = [list.content];
			i += 1;
			while (i < lines.length) {
				const next = parseListMarker(lines[i] ?? "");
				if (next === null) break;
				items.push(next.content);
				i += 1;
			}
			blocks.push({ kind: "list", ordered: list.ordered, items });
			continue;
		}
		if (QUOTE_RE.test(line)) {
			const quoted: string[] = [];
			while (i < lines.length && QUOTE_RE.test(lines[i] ?? "")) {
				quoted.push(QUOTE_RE.exec(lines[i] ?? "")?.[1] ?? "");
				i += 1;
			}
			blocks.push({ kind: "quote", text: quoted.join("\n") });
			continue;
		}
		const paragraph = [line];
		i += 1;
		while (i < lines.length && !startsBlock(lines, i)) {
			paragraph.push(lines[i] ?? "");
			i += 1;
		}
		blocks.push({ kind: "paragraph", text: paragraph.join("\n") });
	}
	return blocks;
}

function InlineLine({
	text,
	textKey,
	style,
	t,
}: {
	text: string;
	textKey: string;
	style?: object;
	t: Translate;
}) {
	return (
		<Text style={[styles.text, style]}>{renderInline(text, textKey, t)}</Text>
	);
}

function InlineLines({
	text,
	textKey,
	style,
	t,
}: {
	text: string;
	textKey: string;
	style?: object;
	t: Translate;
}) {
	const lines = text.split("\n");
	if (lines.length === 1) {
		return <InlineLine text={text} textKey={textKey} style={style} t={t} />;
	}
	const seen = new Map<string, number>();
	const keyedLines = lines.map((line) => {
		const occurrence = seen.get(line) ?? 0;
		seen.set(line, occurrence + 1);
		return { line, key: `${textKey}-${line}-${occurrence}` };
	});
	return (
		<View>
			{keyedLines.map(({ line, key }) => (
				<InlineLine key={key} text={line} textKey={key} style={style} t={t} />
			))}
		</View>
	);
}

function MarkdownTable({
	header,
	rows,
	blockKey,
	t,
}: {
	header: string[];
	rows: string[][];
	blockKey: string;
	t: Translate;
}) {
	const nodes: React.ReactNode[] = [];
	const headerCells: React.ReactNode[] = [];
	let headerIndex = 0;
	for (const cell of header) {
		headerIndex += 1;
		headerCells.push(
			<Text key={`h-${headerIndex}`} style={[styles.tableCell, styles.bold]}>
				{renderInline(cell, `${blockKey}-h-${headerIndex}`, t)}
			</Text>,
		);
	}
	let rowIndex = 0;
	for (const row of rows) {
		rowIndex += 1;
		const cells: React.ReactNode[] = [];
		let cellIndex = 0;
		for (const cell of row) {
			cellIndex += 1;
			cells.push(
				<Text key={`c-${cellIndex}`} style={styles.tableCell}>
					{renderInline(cell, `${blockKey}-r${rowIndex}-c${cellIndex}`, t)}
				</Text>,
			);
		}
		nodes.push(
			<View key={`row-${rowIndex}`} style={styles.tableRow}>
				{cells}
			</View>,
		);
	}
	return (
		<ScrollView
			horizontal
			nestedScrollEnabled
			showsHorizontalScrollIndicator
			style={styles.tableScroll}
			testID="markdown-table-scroll"
		>
			<View onStartShouldSetResponder={() => true} style={styles.table}>
				<View style={styles.tableRow}>{headerCells}</View>
				{nodes}
			</View>
		</ScrollView>
	);
}

function MarkdownBlock({
	block,
	blockKey,
	t,
}: {
	block: MdBlock;
	blockKey: string;
	t: Translate;
}) {
	if (block.kind === "heading") {
		const headingStyle =
			block.level <= 1 ? styles.h1 : block.level === 2 ? styles.h2 : styles.h3;
		return (
			<InlineLine
				text={block.text}
				textKey={`${blockKey}-h`}
				style={headingStyle}
				t={t}
			/>
		);
	}
	if (block.kind === "list") {
		const rows: React.ReactNode[] = [];
		let rowIndex = 0;
		for (const item of block.items) {
			rowIndex += 1;
			rows.push(
				<Text key={`li-${rowIndex}`} style={styles.listItem}>
					<Text style={styles.listMarker}>
						{block.ordered ? `${rowIndex}. ` : "• "}
					</Text>
					{renderInline(item, `${blockKey}-li-${rowIndex}`, t)}
				</Text>,
			);
		}
		return <View style={styles.list}>{rows}</View>;
	}
	if (block.kind === "quote") {
		return (
			<View style={styles.quote}>
				<InlineLines
					text={block.text}
					textKey={`${blockKey}-q`}
					style={styles.quoteText}
					t={t}
				/>
			</View>
		);
	}
	if (block.kind === "table") {
		return (
			<MarkdownTable
				header={block.header}
				rows={block.rows}
				blockKey={blockKey}
				t={t}
			/>
		);
	}
	if (block.kind === "image") {
		return <MarkdownImage alt={block.alt} src={block.src} testKey={blockKey} />;
	}
	if (block.kind === "rule") {
		return <View style={styles.rule} />;
	}
	return <InlineLines text={block.text} textKey={`${blockKey}-p`} t={t} />;
}

export function MarkdownChunk({
	text,
	chunkKey,
	t,
}: {
	text: string;
	chunkKey: string;
	t: Translate;
}) {
	const blocks = parseBlocks(text);
	const nodes: React.ReactNode[] = [];
	let index = 0;
	for (const block of blocks) {
		index += 1;
		nodes.push(
			<MarkdownBlock
				key={`${chunkKey}-${block.kind}-${index}`}
				block={block}
				blockKey={`${chunkKey}-${index}`}
				t={t}
			/>,
		);
	}
	return <>{nodes}</>;
}
