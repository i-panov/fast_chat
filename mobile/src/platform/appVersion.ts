import { Platform } from "react-native";
import appJson from "../../app.json";

// Client build identity shown to the user (mirrors the web VersionFooter:
// client version + server build from /api/config). The mobile client
// version is the Expo app version baked at build time — it is not a
// monotonic counter like backend/frontend VERSION, so bump `version` in
// app.json (and android versionName) for each release.
export function mobileClientVersion(): string {
	const expo = (appJson as { expo?: { version?: string } }).expo;
	const version = expo?.version;
	return typeof version === "string" && version.trim() !== ""
		? version.trim()
		: "0.1.0";
}

export function mobilePlatformLabel(): string {
	return Platform.OS === "ios" ? "iOS" : "Android";
}

export function formatVersionFooter(
	clientVersion: string,
	serverBuild: string | null | undefined,
): string {
	const server =
		typeof serverBuild === "string" && serverBuild.trim() !== ""
			? serverBuild.trim()
			: "?";
	return `client v${clientVersion} · server v${server}`;
}
