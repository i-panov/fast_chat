import { View } from "react-native";
import { useI18n } from "../../../../i18n/store.ts";
import { CodeBlock } from "./CodeBlock.tsx";
import { MarkdownChunk } from "./MessageMarkdown.tsx";
import { styles } from "./messageText.styles.ts";

const FENCE_RE = /```([A-Za-z0-9_+-]*)\r?\n([\s\S]*?)```/g;

// MessageText renders the GFM subset the web client renders (react-markdown +
// remark-gfm): fenced code blocks, headings, lists, blockquotes, tables,
// rules, inline code, bold/strikethrough, safe links and markdown images.
// Remote images load only after an explicit tap, matching the web client's
// read-receipt protection.
export function MessageText({ text }: { text: string }) {
	const { t } = useI18n();
	if (text === "") return null;
	const blocks: React.ReactNode[] = [];
	let last = 0;
	let match: RegExpExecArray | null = FENCE_RE.exec(text);
	let index = 0;
	while (match !== null) {
		if (match.index > last) {
			const chunk = text.slice(last, match.index);
			blocks.push(
				<MarkdownChunk
					key={`text-${index}`}
					text={chunk}
					chunkKey={`t-${index}`}
					t={t}
				/>,
			);
		}
		const code = match[2] ?? "";
		const lang = match[1] ?? "";
		blocks.push(
			<View key={`code-${index}`} style={styles.codeBlockContainer}>
				<CodeBlock code={code} lang={lang} />
			</View>,
		);
		last = match.index + match[0].length;
		index += 1;
		match = FENCE_RE.exec(text);
	}
	if (last < text.length) {
		blocks.push(
			<MarkdownChunk
				key="text-tail"
				text={text.slice(last)}
				chunkKey="tail"
				t={t}
			/>,
		);
	}
	return <View style={styles.wrap}>{blocks}</View>;
}
