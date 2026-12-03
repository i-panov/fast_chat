import { defineConfig, devices } from "@playwright/test";

// Standalone config for the Gate 0 E2EE spike. It serves only the spike page
// and does not start the application backend, so the regular e2e suite never
// picks these files up: run it explicitly with
//   npx playwright test --config=playwright.spike.config.ts
// after starting deploy/livekit/docker-compose.dev.yml.
export default defineConfig({
	testDir: "./e2e",
	testMatch: "**/*.spike.ts",
	timeout: 180_000,
	expect: { timeout: 20_000 },
	workers: 1,
	fullyParallel: false,
	reporter: "list",
	use: {
		baseURL: "http://127.0.0.1:5175",
		locale: "en-US",
		trace: "retain-on-failure",
	},
	projects: [
		{ name: "chromium", use: { ...devices["Desktop Chrome"] } },
		{ name: "webkit", use: { ...devices["Desktop Safari"] } },
	],
	webServer: {
		command: "npx vite --config vite.spike.config.ts",
		url: "http://127.0.0.1:5175",
		reuseExistingServer: process.env.CI === undefined,
		timeout: 60_000,
	},
});
