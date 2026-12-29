import React from "react";

function host(name: string) {
	const component = (props: Record<string, unknown>) => {
		const { children, ...rest } = props as {
			children?: React.ReactNode;
		} & Record<string, unknown>;
		return React.createElement(name, rest, children);
	};
	component.displayName = name;
	return component;
}

function PressableHost(props: {
	testID?: string;
	onPress?: () => void;
	disabled?: boolean;
	style?: unknown;
	children?:
		| React.ReactNode
		| ((state: { pressed: boolean }) => React.ReactNode);
}) {
	const { children, ...rest } = props;
	const content =
		typeof children === "function" ? children({ pressed: false }) : children;
	return React.createElement("Pressable", rest, content);
}
PressableHost.displayName = "Pressable";

function TextInputHost(props: Record<string, unknown>) {
	const { value, onChangeText, ...rest } = props as {
		value?: string;
		onChangeText?: (text: string) => void;
	} & Record<string, unknown>;
	return React.createElement("TextInput", {
		...rest,
		value: value ?? "",
		onChangeText: onChangeText ?? (() => undefined),
	});
}
TextInputHost.displayName = "TextInput";

const StyleSheet = {
	create: <T,>(styles: T): T => styles,
	flatten: (style: unknown) => style,
	hairlineWidth: 1,
	absoluteFill: {},
	absoluteFillObject: {},
};

export const AccessibilityInfo = {
	isReduceMotionEnabled: async () => false,
	addEventListener: () => ({ remove: () => undefined }),
};

export const ActivityIndicator = host("ActivityIndicator");
export const Alert = { alert: () => undefined, prompt: () => undefined };
export const Animated = {
	View: host("AnimatedView"),
	Text: host("AnimatedText"),
	Value: class {
		setValue(): void {}
		interpolate() {
			return this;
		}
	},
	timing: () => ({ start: (cb?: () => void) => cb?.() }),
	spring: () => ({ start: (cb?: () => void) => cb?.() }),
	parallel: () => ({ start: (cb?: () => void) => cb?.() }),
};
export const AppState = {
	currentState: "active",
	addEventListener: () => ({ remove: () => undefined }),
};
export const BackHandler = {
	addEventListener: () => ({ remove: () => undefined }),
	exitApp: () => undefined,
};
export const Button = host("Button");
export const Dimensions = {
	get: () => ({ width: 390, height: 844, scale: 2, fontScale: 1 }),
	addEventListener: () => ({ remove: () => undefined }),
};
export const Easing = { linear: (x: number) => x, ease: (x: number) => x };
export const FlatList = host("FlatList");

interface TestFlatListProps {
	testID?: string;
	data?: unknown[];
	keyExtractor?: (item: unknown, index: number) => string;
	renderItem?: (info: { item: unknown; index: number }) => React.ReactNode;
	ListEmptyComponent?: React.ReactNode;
	ListFooterComponent?: React.ReactNode;
	ListHeaderComponent?: React.ReactNode;
}

function renderFlatListSlot(
	slot: React.ReactNode | (() => React.ReactNode) | undefined,
) {
	return typeof slot === "function" ? slot() : slot;
}

// Screens that need to assert list rows, empty states or footers swap this in
// instead of the default inert host above.
export function TestFlatList(props: TestFlatListProps) {
	const data = props.data ?? [];
	const rows =
		data.length === 0
			? renderFlatListSlot(props.ListEmptyComponent)
			: data.map((item, index) =>
					React.createElement(
						React.Fragment,
						{
							key: props.keyExtractor?.(item, index) ?? String(index),
						},
						props.renderItem?.({ item, index }),
					),
				);
	return React.createElement(
		"FlatList",
		{ testID: props.testID },
		renderFlatListSlot(props.ListHeaderComponent),
		rows,
		renderFlatListSlot(props.ListFooterComponent),
	);
}
export function findNodeHandle(): number {
	return 1;
}
export const I18nManager = {
	isRTL: false,
	allowRTL: () => undefined,
	forceRTL: () => undefined,
};
export const Image = host("Image");
type KeyboardListener = (event: unknown) => void;
const keyboardListeners = new Map<string, Set<KeyboardListener>>();

export const Keyboard = {
	dismiss: () => undefined,
	addListener: (event: string, listener: KeyboardListener) => {
		let listeners = keyboardListeners.get(event);
		if (listeners === undefined) {
			listeners = new Set();
			keyboardListeners.set(event, listeners);
		}
		listeners.add(listener);
		return {
			remove: () => {
				listeners.delete(listener);
			},
		};
	},
	emit: (event: string, payload: unknown) => {
		for (const listener of [...(keyboardListeners.get(event) ?? [])]) {
			listener(payload);
		}
	},
	removeAllListeners: () => {
		keyboardListeners.clear();
	},
};
export const KeyboardAvoidingView = host("KeyboardAvoidingView");
export const Linking = {
	getInitialURL: async () => null,
	addEventListener: () => ({ remove: () => undefined }),
	openURL: async () => undefined,
	canOpenURL: async () => false,
};
export const Modal = host("Modal");
export const Vibration = {
	vibrate: () => undefined,
	cancel: () => undefined,
};
export const NativeEventEmitter = class {
	addListener() {
		return { remove: () => undefined };
	}
	removeAllListeners(): void {}
	removeSubscription(): void {}
};
export const NativeModules: Record<string, unknown> = {};
export const PanResponder = { create: () => ({ panHandlers: {} }) };
export const PixelRatio = {
	get: () => 2,
	getFontScale: () => 1,
	getPixelSizeForLayoutSize: (n: number) => n * 2,
	roundToNearestPixel: (n: number) => Math.round(n),
};
export const Platform = {
	OS: "android",
	Version: 34,
	select: (options: Record<string, unknown>) =>
		options.android ?? options.default ?? Object.values(options)[0],
};
export const Pressable = PressableHost;
export const RefreshControl = host("RefreshControl");
export const SafeAreaView = host("SafeAreaView");
export const ScrollView = host("ScrollView");
export const SectionList = host("SectionList");
export const Share = {
	share: async () => ({ action: "sharedAction", activityType: null }),
};
export const StatusBar = host("StatusBar");
export const StyleSheetExport = StyleSheet;
export { StyleSheet };
export const Switch = host("Switch");
export const Text = host("Text");
export const TextInput = TextInputHost;
export const TouchableOpacity = host("TouchableOpacity");
export const View = host("View");
export const VirtualizedList = host("VirtualizedList");
