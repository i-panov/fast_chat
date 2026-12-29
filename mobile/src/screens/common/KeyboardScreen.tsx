import { type ReactNode, useEffect, useState } from "react";
import {
	Keyboard,
	KeyboardAvoidingView,
	Platform,
	StyleSheet,
	View,
} from "react-native";

// Android edge-to-edge no longer resizes the window for adjustResize, and
// React Native's KeyboardAvoidingView measures against a frame that already
// excludes the navigation-bar inset. Padding by the reported IME height (which
// already excludes the system bar) keeps the composer above the keyboard.
function AndroidKeyboardScreen({ children }: { children: ReactNode }) {
	const [keyboardHeight, setKeyboardHeight] = useState(0);

	useEffect(() => {
		const showSubscription = Keyboard.addListener(
			"keyboardDidShow",
			(event) => {
				setKeyboardHeight(Math.max(0, event.endCoordinates.height));
			},
		);
		const hideSubscription = Keyboard.addListener("keyboardDidHide", () => {
			setKeyboardHeight(0);
		});
		return () => {
			showSubscription.remove();
			hideSubscription.remove();
		};
	}, []);

	return (
		<View
			testID="keyboard-screen"
			style={[styles.root, { paddingBottom: keyboardHeight }]}
		>
			{children}
		</View>
	);
}

// iOS keeps the platform KeyboardAvoidingView; Android uses the measured IME
// height so the chat composer is never hidden behind the keyboard.
export function KeyboardScreen({ children }: { children: ReactNode }) {
	if (Platform.OS === "android") {
		return <AndroidKeyboardScreen>{children}</AndroidKeyboardScreen>;
	}
	return (
		<KeyboardAvoidingView
			testID="keyboard-screen"
			style={styles.root}
			behavior="padding"
			keyboardVerticalOffset={0}
		>
			{children}
		</KeyboardAvoidingView>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1 },
});
