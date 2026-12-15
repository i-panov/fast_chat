import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, request } from "./client.ts";
import { configureApi, resetApiConfig } from "./runtime.ts";

function fetchWithHeaders(headers: Record<string, string>) {
	return vi.fn((_input: unknown, init?: RequestInit) => {
		// Normalize the headers argument the same way fetch does, then return
		// them through a response-like envelope for assertions.
		const normalized = new Headers(init?.headers);
		normalized.forEach((value, key) => {
			headers[key] = value;
		});
		return Promise.resolve({
			status: 200,
			ok: true,
			headers: { get: () => null },
			json: () => Promise.resolve({ ok: true }),
		} as unknown as Response);
	});
}

afterEach(() => {
	resetApiConfig();
});

describe("api request headers", () => {
	it("adds bearer token and JSON content type by default", async () => {
		const seen: Record<string, string> = {};
		configureApi({ fetch: fetchWithHeaders(seen) });
		await request("/api/x", "tok");
		expect(seen.authorization).toBe("Bearer tok");
		expect(seen["content-type"]).toBe("application/json");
	});

	it("lets explicit caller headers win without duplicating them", async () => {
		const seen: Record<string, string> = {};
		configureApi({ fetch: fetchWithHeaders(seen) });
		await request("/api/x", "tok", {
			method: "POST",
			headers: {
				authorization: "Custom abc",
				"Content-Type": "text/plain",
			},
		});
		expect(seen.authorization).toBe("Custom abc");
		expect(seen["content-type"]).toBe("text/plain");
	});

	it("keeps FormData boundary handling free of a JSON content type", async () => {
		const seen: Record<string, string> = {};
		configureApi({ fetch: fetchWithHeaders(seen) });
		const body = new FormData();
		body.append("field", "value");
		await request("/api/upload", "tok", { method: "POST", body });
		expect(seen.authorization).toBe("Bearer tok");
		// fetch itself adds the multipart Content-Type boundary; we only must
		// not force a JSON content type onto the FormData request.
		expect(seen["content-type"]).toBeUndefined();
	});

	it("resolves the configured base URL", async () => {
		const seen: string[] = [];
		configureApi({
			baseUrl: () => "https://chat.example/",
			fetch: (input: unknown) => {
				seen.push(String(input));
				return Promise.resolve({
					status: 200,
					ok: true,
					headers: { get: () => null },
					json: () => Promise.resolve({}),
				} as unknown as Response);
			},
		});
		await request("/api/x", undefined);
		expect(seen).toEqual(["https://chat.example/api/x"]);
	});

	it("keeps ApiError status and code", async () => {
		configureApi({
			fetch: () =>
				Promise.resolve({
					status: 409,
					ok: false,
					headers: { get: () => null },
					json: () => Promise.resolve({ error: "busy", code: "call_busy" }),
				} as unknown as Response),
		});
		await expect(request("/api/x", "tok")).rejects.toMatchObject({
			name: "ApiError",
			status: 409,
			code: "call_busy",
		});
		await expect(request("/api/x", "tok")).rejects.toBeInstanceOf(ApiError);
	});
});
