import { useState } from "react";
import {
	Linking,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	View,
} from "react-native";

const SAFE_SCHEME_RE = /^(https?:|mailto:)/i;
const FENCE_RE = /```([A-Za-z0-9_+-]*)\r?\n([\s\S]*?)```/g;
const INLINE_RE =
	/`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\[[^\]\n]+\]\([^)\s]+\)|https?:\/\/[^\s<>()]+/g;

function isSafeUrl(url: string): boolean {
	return SAFE_SCHEME_RE.test(url.trim());
}

function openUrl(url: string): void {
	if (isSafeUrl(url)) void Linking.openURL(url.trim());
}

function CodeBlock({ code }: { code: string }) {
	return (
		<View style={styles.codeWrap}>
			<ScrollView horizontal showsHorizontalScrollIndicator>
				<Text selectable style={styles.codeText}>
					{code}
				</Text>
			</ScrollView>
		</View>
	);
}

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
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
		if (token.startsWith("`") && token.endsWith("`")) {
			out.push(
				<Text key={key} style={styles.inlineCode}>
					{token.slice(1, -1)}
				</Text>,
			);
		} else if (token.startsWith("**") && token.endsWith("**")) {
			out.push(
				<Text key={key} style={styles.bold}>
					{token.slice(2, -2)}
				</Text>,
			);
		} else if (token.startsWith("~~") && token.endsWith("~~")) {
			out.push(
				<Text key={key} style={styles.strike}>
					{token.slice(2, -2)}
				</Text>,
			);
		} else if (token.startsWith("[")) {
			const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
			const label = linkMatch?.[1] ?? token;
			const url = linkMatch?.[2] ?? "";
			out.push(
				isSafeUrl(url) ? (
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
				),
			);
		} else if (isSafeUrl(token)) {
			let url = token;
			let suffix = "";
			while (/[.,;:!?]$/.test(url)) {
				suffix = url.slice(-1) + suffix;
				url = url.slice(0, -1);
			}
			out.push(
				<Text
					key={key}
					style={styles.link}
					onPress={() => {
						openUrl(url);
					}}
				>
					{url}
				</Text>,
			);
			if (suffix !== "") out.push(suffix);
		} else {
			out.push(token);
		}
		last = match.index + token.length;
		match = INLINE_RE.exec(text);
	}
	if (last < text.length) out.push(text.slice(last));
	return out;
}

// MessageText renders the GFM subset the mobile composer and bots rely on:
// fenced code blocks, inline code, bold/strikethrough and safe links. Remote
// markdown images are not fetched automatically (the web client asks for a
// tap too), so their alt text is shown as a plain link label.
export function MessageText({ text }: { text: string }) {
	const [expanded, setExpanded] = useState(false);
	if (text === "") return null;
	const blocks: React.ReactNode[] = [];
	let last = 0;
	let match: RegExpExecArray | null = FENCE_RE.exec(text);
	let index = 0;
	while (match !== null) {
		if (match.index > last) {
			const chunk = text.slice(last, match.index);
			blocks.push(
				<Text key={`text-${index}`} style={styles.text}>
					{renderInline(chunk, `i-${index}`)}
				</Text>,
			);
		}
		const code = match[2] ?? "";
		const lang = match[1] ?? "";
		const long = code.split("\n").length > 12;
		if (long && !expanded) {
			blocks.push(
				<Pressable
					key={`code-${index}`}
					testID={`message-code-collapsed-${index}`}
					onPress={() => setExpanded(true)}
				>
					<View style={styles.codeWrap}>
						<Text style={styles.codeLang}>{lang || "code"}</Text>
						<Text style={styles.codeMore}>…</Text>
					</View>
				</Pressable>,
			);
		} else {
			blocks.push(
				<View key={`code-${index}`}>
					{lang !== "" ? <Text style={styles.codeLang}>{lang}</Text> : null}
					<CodeBlock code={code} />
				</View>,
			);
		}
		last = match.index + match[0].length;
		index += 1;
		match = FENCE_RE.exec(text);
	}
	if (last < text.length) {
		blocks.push(
			<Text key="text-tail" style={styles.text}>
				{renderInline(text.slice(last), "tail")}
			</Text>,
		);
	}
	return <View style={styles.wrap}>{blocks}</View>;
}

const styles = StyleSheet.create({
	wrap: { gap: 4 },
	text: { color: "#f4f6fb", fontSize: 15 },
	bold: { fontWeight: "700" },
	strike: { textDecorationLine: "line-through" },
	link: { color: "#7aa2ff", textDecorationLine: "underline" },
	inlineCode: {
		color: "#e7edfa",
		fontFamily: "monospace",
		fontSize: 13,
		backgroundColor: "#1f2430",
		paddingHorizontal: 3,
		borderRadius: 3,
	},
	codeWrap: {
		backgroundColor: "#11141a",
		borderRadius: 8,
		padding: 8,
		marginTop: 2,
	},
	codeText: {
		color: "#e7edfa",
		fontFamily: "monospace",
		fontSize: 12,
	},
	codeLang: { color: "#9aa5b8", fontSize: 10, marginBottom: 2 },
	codeMore: { color: "#7aa2ff", fontSize: 12, marginTop: 4 },
});
