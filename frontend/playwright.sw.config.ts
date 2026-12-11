import { defineConfig, devices } from "@playwright/test";

// Service-worker stand: the only suite that runs against the production
// build, because the worker (precache, navigation fallback, background
// outbox) does not exist on the dev server. The frontend is built once per
// run and served with `vite preview`; the proxy of the preview keeps the
// same-origin /api the built app expects.
//
// Ports and database are its own so this config runs while a dev instance
// or the main suite is up. Like the group-calls suite this config is opt-in —
// the default `make frontend:e2e` does not pay for a production build.
const FRONTEND = "http://localhost:5197";
const BACKEND = "http://localhost:8087";
const DATABASE = "/tmp/fastchat-e2e-sw.db";
const UPLOADS = "/tmp/fastchat-e2e-sw-uploads";

// process.env carries PATH: the commands find go and npm. The cast keeps the
// unset variables out of the typed record.
const environment = process.env as Record<string, string>;

export default defineConfig({
	testDir: "./e2e",
	testMatch: "**/*.sw.ts",
	timeout: 120_000,
	expect: { timeout: 15_000 },
	forbidOnly: process.env.CI !== undefined,
	workers: 1,
	fullyParallel: false,
	reporter: "list",
	use: {
		baseURL: FRONTEND,
		locale: "en-US",
		trace: "retain-on-failure",
	},
	projects: [
		{
			name: "chromium",
			use: { ...devices["Desktop Chrome"] },
		},
	],
	webServer: [
		{
			command: `rm -f ${DATABASE} && go run . --config=../config/dev.yaml`,
			cwd: "../backend",
			url: `${BACKEND}/api/config`,
			timeout: 180_000,
			reuseExistingServer: process.env.CI === undefined,
			env: {
				...environment,
				FASTCHAT_HOST: "localhost",
				FASTCHAT_PORT: "8087",
				FASTCHAT_DB_PATH: DATABASE,
				FASTCHAT_UPLOADS_DIR: UPLOADS,
				FASTCHAT_CORS_ORIGIN: FRONTEND,
				FASTCHAT_SEND_CODE_LIMIT: "1000",
				FASTCHAT_VERIFY_CODE_LIMIT: "1000",
				FASTCHAT_REGISTER_LIMIT: "1000",
				FASTCHAT_GENERAL_RATE_LIMIT: "10000",
				FASTCHAT_TOKEN_EXPIRY: "168h",
			},
		},
		{
			command: "npm run build && npx vite preview --port 5197 --strictPort",
			url: FRONTEND,
			timeout: 300_000,
			reuseExistingServer: process.env.CI === undefined,
			env: { ...environment, VITE_API_PROXY: BACKEND },
		},
	],
});
