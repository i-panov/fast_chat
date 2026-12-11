import { readFileSync } from "node:fs";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import { configDefaults, defineConfig } from "vitest/config";

function readVersionFile(): string {
	try {
		return (
			readFileSync(new URL("./VERSION", import.meta.url), "utf-8").trim() ||
			"dev"
		);
	} catch {
		return "dev";
	}
}

export default defineConfig({
	define: {
		// Baked build identity for the "new version" banner and the footer:
		// the counter comes from frontend/VERSION (owned by the pre-commit
		// hook), the commit from the CI build args (dev fallback locally).
		__APP_VERSION__: JSON.stringify(readVersionFile()),
		__APP_COMMIT__: JSON.stringify(process.env.VITE_APP_COMMIT ?? "dev"),
	},
	plugins: [
		tanstackRouter({ target: "react", autoCodeSplitting: true }),
		react(),
		tailwindcss(),
		VitePWA({
			strategies: "injectManifest",
			srcDir: "src",
			filename: "sw.ts",
			includeAssets: ["favicon.ico"],
			manifest: {
				name: "Fast Chat",
				short_name: "FastChat",
				description: "Real-time messaging app",
				theme_color: "#1a1b1e",
				background_color: "#1a1b1e",
				display: "standalone",
				icons: [
					{
						src: "logo192.png",
						sizes: "192x192",
						type: "image/png",
					},
					{
						src: "logo512.png",
						sizes: "512x512",
						type: "image/png",
					},
				],
			},
			devOptions: {
				enabled: false,
			},
		}),
	],
	build: {
		// The app is a PWA that precaches the whole bundle, so large vendor
		// modules are split into named chunks for cache reuse instead of one
		// 900 kB entry chunk. Compressed budgets are enforced by
		// `npx size-limit`.
		rolldownOptions: {
			output: {
				codeSplitting: {
					groups: [
						{
							name: "vendor-sodium",
							test: /node_modules[\\/]libsodium/,
							priority: 40,
						},
						{
							name: "vendor-mantine",
							test: /node_modules[\\/]@mantine[\\/]/,
							priority: 30,
						},
						{
							name: "vendor-react",
							test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
							priority: 20,
						},
						{
							name: "vendor-leaflet",
							test: /node_modules[\\/](leaflet|react-leaflet|@react-leaflet)[\\/]/,
							priority: 10,
						},
					],
				},
			},
		},
	},
	server: {
		proxy: {
			"/api": process.env.VITE_API_PROXY ?? "http://localhost:8080",
		},
	},
	// The production build talks to the same relative /api paths, so `vite
	// preview` needs the same proxy for the opt-in service-worker e2e stand
	// (playwright.sw.config.ts): without it the built app has no backend.
	preview: {
		proxy: {
			"/api": process.env.VITE_API_PROXY ?? "http://localhost:8080",
		},
	},
	test: {
		environment: "jsdom",
		globals: true,
		setupFiles: ["./vitest.setup.ts"],
		// The end-to-end tests of Playwright run real browsers: they are not
		// unit tests and the runner of the unit tests must not collect them.
		exclude: [...configDefaults.exclude, "e2e/**"],
		coverage: {
			provider: "v8",
			reporter: ["text", "html"],
			reportsDirectory: "../coverage/frontend",
			include: ["src/**"],
			exclude: ["src/routeTree.gen.ts", "src/sw.ts", "src/main.tsx"],
		},
	},
});
