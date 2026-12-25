import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

// Shared visual tokens for the mobile client. Keep surfaces and semantic
// colours in one place so screens stop drifting through one-off hex values.
export const colors = {
	bg: "#0f1115",
	surface: "#1a1d24",
	surfaceRaised: "#1f2430",
	input: "#25262b",
	border: "#2c2e33",
	borderSoft: "#222632",
	text: "#f4f6fb",
	textStrong: "#f1f3f5",
	muted: "#9aa5b8",
	mutedSoft: "#8f98ab",
	accent: "#7aa2ff",
	accentStrong: "#228be6",
	ownBubble: "#2b4f8b",
	success: "#2f9e44",
	successSurface: "rgba(47,158,68,0.16)",
	danger: "#e03131",
	dangerSoft: "#ff8a8a",
	dangerSurface: "rgba(224,49,49,0.14)",
	warning: "#f3b562",
	recording: "#fa5252",
	overlay: "rgba(0,0,0,0.55)",
} as const;

export const spacing = {
	xs: 4,
	sm: 8,
	md: 12,
	lg: 16,
	xl: 24,
} as const;

export const radii = {
	sm: 8,
	md: 12,
	lg: 16,
	sheet: 22,
	pill: 999,
} as const;

export const fontSizes = {
	xs: 11,
	sm: 13,
	md: 15,
	lg: 17,
	title: 24,
} as const;

export const motion = {
	fast: 120,
	standard: 180,
	sheet: 240,
} as const;

export function useReducedMotion(): boolean {
	const [reduced, setReduced] = useState(false);
	useEffect(() => {
		let active = true;
		void AccessibilityInfo.isReduceMotionEnabled()
			.then((value) => {
				if (active) setReduced(value);
			})
			.catch(() => undefined);
		const subscription = AccessibilityInfo.addEventListener(
			"reduceMotionChanged",
			(value) => {
				if (active) setReduced(value);
			},
		);
		return () => {
			active = false;
			subscription.remove();
		};
	}, []);
	return reduced;
}
