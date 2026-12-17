import type { ReactNode } from "react";
import { KeyboardAvoidingView, Platform, StyleSheet } from "react-native";

// Android: windowSoftInputMode=adjustResize already resizes the window, but
// the content (often a centered ScrollView card) does not scroll the focused
// field above the keyboard. padding behavior + keyboardShouldPersistTaps
// on inner ScrollViews keeps inputs visible on both platforms.
export function KeyboardScreen({ children }: { children: ReactNode }) {
	return (
		<KeyboardAvoidingView
			style={styles.root}
			behavior={Platform.OS === "ios" ? "padding" : "padding"}
			keyboardVerticalOffset={Platform.OS === "ios" ? 0 : undefined}
		>
			{children}
		</KeyboardAvoidingView>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1 },
});
