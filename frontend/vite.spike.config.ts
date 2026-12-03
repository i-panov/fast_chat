import { defineConfig } from "vite";

// Minimal server for the Gate 0 E2EE spike: no app plugins, only the spike
// page and the livekit-client worker it imports.
export default defineConfig({
	root: "e2e/spike",
	server: {
		host: "127.0.0.1",
		port: 5175,
		strictPort: true,
	},
});
