import * as Clipboard from "expo-clipboard";
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useI18n } from "../../../../i18n/store.ts";
import { styles } from "./messageText.styles.ts";

export function CodeBlock({
	code,
	lang = "",
}: {
	code: string;
	lang?: string;
}) {
	const { t } = useI18n();
	const [copied, setCopied] = useState(false);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		return () => {
			if (timerRef.current !== null) clearTimeout(timerRef.current);
		};
	}, []);

	const copy = async (): Promise<void> => {
		try {
			await Clipboard.setStringAsync(code);
			setCopied(true);
			if (timerRef.current !== null) clearTimeout(timerRef.current);
			timerRef.current = setTimeout(() => setCopied(false), 2000);
		} catch {
			// Clipboard access denied: leave the button state unchanged.
		}
	};

	return (
		<View style={styles.codeWrap} testID="code-block">
			<View style={styles.codeHeader}>
				<Text style={styles.codeLang}>{lang || "code"}</Text>
				<Pressable
					testID="code-copy"
					style={styles.codeCopyButton}
					onPress={() => {
						void copy();
					}}
					accessibilityRole="button"
				>
					<Text style={styles.codeCopy}>
						{copied ? t("Copied") : t("message.copy")}
					</Text>
				</Pressable>
			</View>
			<ScrollView
				horizontal
				nestedScrollEnabled
				showsHorizontalScrollIndicator
				style={styles.codeScrollX}
				contentContainerStyle={styles.codeScrollContent}
				testID="code-scroll-x"
			>
				{/* The inner responder lets ScrollView take over from the
				    bubble Pressable on Android; without it horizontal pans are
				    claimed by the message press handler. */}
				<View
					onStartShouldSetResponder={() => true}
					style={styles.codeTextWrap}
				>
					<Text style={styles.codeText}>{code}</Text>
				</View>
			</ScrollView>
		</View>
	);
}
