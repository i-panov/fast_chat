import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
	oxc: {
		jsx: {
			runtime: "automatic",
		},
	},
	resolve: {
		alias: [
			{
				find: /^react$/,
				replacement: resolve(import.meta.dirname, "../node_modules/react"),
			},
			{
				find: /^react-native$/,
				replacement: resolve(import.meta.dirname, "src/test/reactNativeMock.tsx"),
			},
			{
				find: /^expo-crypto$/,
				replacement: resolve(import.meta.dirname, "src/test/expoMock.ts"),
			},
			{
				find: /^expo-notifications$/,
				replacement: resolve(import.meta.dirname, "src/test/expoNotificationsMock.ts"),
			},
			{
				find: /^expo-file-system$/,
				replacement: resolve(import.meta.dirname, "src/test/expoFileSystemMock.ts"),
			},
			{
				find: /^expo-audio$/,
				replacement: resolve(import.meta.dirname, "src/test/expoAudioMock.ts"),
			},
			{
				find: /^expo-video$/,
				replacement: resolve(import.meta.dirname, "src/test/expoVideoMock.ts"),
			},
			{
				find: /^expo-image$/,
				replacement: resolve(import.meta.dirname, "src/test/expoImageMock.ts"),
			},
			{
				find: /^expo-clipboard$/,
				replacement: resolve(
					import.meta.dirname,
					"src/test/expoClipboardMock.ts",
				),
			},
			{
				find: /^expo-camera$/,
				replacement: resolve(import.meta.dirname, "src/test/expoCameraMock.ts"),
			},
			{
				find: /^@expo\/vector-icons$/,
				replacement: resolve(
					import.meta.dirname,
					"src/test/expoVectorIconsMock.ts",
				),
			},
			{
				find: /^@livekit\/react-native-webrtc$/,
				replacement: resolve(
					import.meta.dirname,
					"src/test/reactNativeWebrtcMock.ts",
				),
			},
			{
				find: /^@livekit\/react-native$/,
				replacement: resolve(
					import.meta.dirname,
					"src/test/livekitReactNativeMock.ts",
				),
			},
			{
				find: /^livekit-client$/,
				replacement: resolve(
					import.meta.dirname,
					"src/test/livekitClientMock.ts",
				),
			},
			{
				find: /^expo-secure-store$/,
				replacement: resolve(import.meta.dirname, "src/test/expoSecureStoreMock.ts"),
			},
			{
				find: /^expo$/,
				replacement: resolve(import.meta.dirname, "src/test/expoMock.ts"),
			},
		],
	},
	test: {
		environment: "node",
		include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
		setupFiles: ["./vitest.setup.ts"],
	},
});
