import { Component, type ErrorInfo, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { translate } from "../i18n/store.ts";

interface ErrorBoundaryProps {
	children: ReactNode;
	onReset?: () => void;
	resetKey?: string | number | null;
	variant?: "screen" | "inline";
}

interface ErrorBoundaryState {
	error: Error | null;
	resetKey: string | number | null;
}

export class ErrorBoundary extends Component<
	ErrorBoundaryProps,
	ErrorBoundaryState
> {
	constructor(props: ErrorBoundaryProps) {
		super(props);
		this.state = { error: null, resetKey: props.resetKey ?? null };
	}

	static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
		return { error };
	}

	static getDerivedStateFromProps(
		props: ErrorBoundaryProps,
		state: ErrorBoundaryState,
	): Partial<ErrorBoundaryState> | null {
		const nextKey = props.resetKey ?? null;
		if (nextKey !== state.resetKey) {
			return { error: null, resetKey: nextKey };
		}
		return null;
	}

	componentDidCatch(error: Error, info: ErrorInfo): void {
		console.error("mobile screen error boundary", error, info.componentStack);
	}

	private reset = (): void => {
		this.setState({ error: null });
		this.props.onReset?.();
	};

	render(): ReactNode {
		if (this.state.error === null) return this.props.children;
		if (this.props.variant === "inline") {
			return (
				<View style={styles.inline}>
					<Text style={styles.inlineText}>
						{translate("error.boundaryTitle")}
					</Text>
				</View>
			);
		}
		return (
			<View style={styles.screen}>
				<Text style={styles.title}>{translate("error.boundaryTitle")}</Text>
				<Text style={styles.message}>{translate("error.boundaryMessage")}</Text>
				<Pressable style={styles.button} onPress={this.reset}>
					<Text style={styles.buttonText}>
						{translate("error.boundaryReset")}
					</Text>
				</Pressable>
			</View>
		);
	}
}

const styles = StyleSheet.create({
	screen: {
		flex: 1,
		backgroundColor: "#0f1115",
		justifyContent: "center",
		padding: 24,
		gap: 12,
	},
	title: { color: "#f4f6fb", fontSize: 22, fontWeight: "700" },
	message: { color: "#aeb6c8", fontSize: 14 },
	button: {
		backgroundColor: "#3b82f6",
		borderRadius: 10,
		paddingVertical: 12,
		alignItems: "center",
	},
	buttonText: { color: "#fff", fontSize: 15, fontWeight: "600" },
	inline: {
		backgroundColor: "#1a1d24",
		borderRadius: 10,
		padding: 10,
		marginVertical: 4,
	},
	inlineText: { color: "#ff8a8a", fontSize: 12 },
});
