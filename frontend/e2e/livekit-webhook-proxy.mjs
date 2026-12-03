import { Buffer } from "node:buffer";
import http from "node:http";
import process from "node:process";

// The LiveKit test container reaches the host through the podman gateway,
// which cannot connect to a backend bound to 127.0.0.1. Rebinding the whole
// application to 0.0.0.0 would demand a public domain and disable the debug
// e-mail the e2e suite uses. This test-only relay listens on the gateway side
// and forwards the webhook to the loopback backend unchanged.
const LISTEN_PORT = 8099;
const BACKEND = process.env.E2E_BACKEND ?? "http://127.0.0.1:8082";
const WEBHOOK_PATH = "/api/livekit/webhook";

const server = http.createServer((request, response) => {
	if (request.method === "GET" && request.url === "/__health") {
		response.writeHead(200, { "content-type": "text/plain" });
		response.end("ok");
		return;
	}

	if (request.method !== "POST" || request.url !== WEBHOOK_PATH) {
		response.writeHead(404);
		response.end();
		return;
	}

	const chunks = [];
	request.on("data", (chunk) => {
		chunks.push(chunk);
	});
	request.on("end", () => {
		const body = Buffer.concat(chunks);
		const forwarded = http.request(
			`${BACKEND}${WEBHOOK_PATH}`,
			{
				method: "POST",
				headers: {
					"content-type": request.headers["content-type"] ?? "",
					authorization: request.headers.authorization ?? "",
					"content-length": String(body.length),
				},
			},
			(upstream) => {
				response.writeHead(upstream.statusCode ?? 502, {
					"content-type": upstream.headers["content-type"] ?? "",
				});
				upstream.pipe(response);
			},
		);
		forwarded.on("error", () => {
			response.writeHead(502);
			response.end();
		});
		forwarded.end(body);
	});
});

server.listen(LISTEN_PORT, "0.0.0.0");
