import { defineConfig, devices } from "@playwright/test";

// Opt-in end-to-end suite for group calls. The default config stays free of a
// LiveKit requirement, so this file is only used explicitly. From frontend/:
//
//   docker compose -f e2e/group-calls.compose.yml up -d
//   npx playwright test --config=playwright.groupcalls.config.ts
//   docker compose -f e2e/group-calls.compose.yml down
//
// The suite fails with a precise message when the SFU is not answering; it
// never skips. See e2e/group-calls.e2e.ts for the scenarios.
const FRONTEND = "http://localhost:5176";
const BACKEND = "http://localhost:8082";
const DATABASE = "/tmp/fastchat-e2e-groupcalls.db";
const UPLOADS = "/tmp/fastchat-e2e-groupcalls-uploads";

// Development-only pair shared with e2e/group-calls.compose.yml. It signs
// short-lived join tokens for the local test SFU and protects nothing else.
const LIVEKIT_API_KEY = "devkey";
// biome-ignore lint/security/noSecrets: development-only pair for the local test SFU; not a deployed credential
const LIVEKIT_API_SECRET = "e2e-group-calls-secret-0123456789abcdef";

// process.env carries PATH: the commands find go and npm. The cast keeps the
// unset variables out of the typed record.
const environment = process.env as Record<string, string>;

export default defineConfig({
	testDir: "./e2e",
	// Only this file belongs to the opt-in suite. The LiveKit spike and the
	// group-call scenarios both exercise an SFU but need different servers.
	testMatch: "**/group-calls.e2e.ts",
	// Registration, key setup and two real WebRTC connections do not fit the
	// default budget.
	timeout: 180_000,
	expect: { timeout: 20_000 },
	// A test left as the only one of the file would silently skip the rest of
	// the suite.
	forbidOnly: process.env.CI !== undefined,
	// The tests share one backend: they must not run at the same time.
	workers: 1,
	fullyParallel: false,
	reporter: "list",
	use: {
		baseURL: FRONTEND,
		// The selectors of the test are the names of the English translation.
		locale: "en-US",
		trace: "retain-on-failure",
	},
	projects: [
		{
			name: "chromium",
			use: {
				...devices["Desktop Chrome"],
				launchOptions: {
					args: [
						// The browser takes the place of the camera and the
						// microphone: it answers with a test pattern and grants
						// the permission without asking.
						"--use-fake-ui-for-media-stream",
						"--use-fake-device-for-media-stream",
						// Chrome hides local IPs behind mDNS; the SFU runs on the
						// same host, so the loopback host candidate is required.
						// biome-ignore lint/security/noSecrets: Chromium feature name, not a credential
						"--disable-features=WebRtcHideLocalIpsWithMdns",
					],
				},
			},
		},
	],
	webServer: [
		{
			// The LiveKit section must reach the SFU, so an already running
			// development backend is not reusable: it would silently serve
			// group calls disabled.
			command: `rm -f ${DATABASE} && go run . --config=../config/dev.yaml`,
			cwd: "../backend",
			url: `${BACKEND}/api/config`,
			timeout: 180_000,
			reuseExistingServer: false,
			env: {
				...environment,
				// Bind loopback: the browser and the Vite proxy use
				// localhost:8082, and the webhook relay reaches the backend
				// from the container.
				FASTCHAT_HOST: "localhost",
				FASTCHAT_PORT: "8082",
				FASTCHAT_DB_PATH: DATABASE,
				FASTCHAT_UPLOADS_DIR: UPLOADS,
				FASTCHAT_CORS_ORIGIN: FRONTEND,
				// The suite registers several accounts from one address in a
				// minute; the production defaults would rate-limit it.
				FASTCHAT_SEND_CODE_LIMIT: "1000",
				FASTCHAT_VERIFY_CODE_LIMIT: "1000",
				FASTCHAT_REGISTER_LIMIT: "1000",
				FASTCHAT_GENERAL_RATE_LIMIT: "10000",
				// Match the production TTL so opening a test page does not
				// rotate the token inside the three-day refresh window.
				FASTCHAT_TOKEN_EXPIRY: "168h",
				// The SFU of e2e/group-calls.compose.yml. max_participants is
				// not an environment override; the config default (16) applies.
				FASTCHAT_LIVEKIT_ENABLED: "true",
				FASTCHAT_LIVEKIT_URL: "ws://localhost:7880",
				FASTCHAT_LIVEKIT_API_KEY: LIVEKIT_API_KEY,
				FASTCHAT_LIVEKIT_API_SECRET: LIVEKIT_API_SECRET,
			},
		},
		{
			// LiveKit reaches the host through the podman gateway, which
			// cannot connect to the loopback-bound backend; this relay
			// forwards the webhook without rebinding the application.
			command: "node e2e/livekit-webhook-proxy.mjs",
			url: "http://127.0.0.1:8099/__health",
			timeout: 30_000,
			reuseExistingServer: false,
			env: { ...environment, E2E_BACKEND: BACKEND },
		},
		{
			command: "npx vite --port 5176 --strictPort",
			url: FRONTEND,
			timeout: 120_000,
			reuseExistingServer: false,
			env: { ...environment, VITE_API_PROXY: BACKEND },
		},
	],
});
