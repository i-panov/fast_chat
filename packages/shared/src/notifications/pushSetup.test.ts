import { describe, expect, it } from "vitest";
import { decodeVapidPublicKey, parsePushSubscription } from "./pushSetup.ts";

describe("pushSetup helpers", () => {
	it("parses a complete push subscription", () => {
		expect(
			parsePushSubscription({
				endpoint: "https://push/1",
				keys: { p256dh: "p", auth: "a" },
			}),
		).toEqual({ endpoint: "https://push/1", p256dh: "p", auth: "a" });
	});

	it("rejects incomplete subscriptions", () => {
		expect(parsePushSubscription(null)).toBeNull();
		expect(parsePushSubscription({ endpoint: "https://push/1" })).toBeNull();
		expect(
			parsePushSubscription({
				endpoint: "",
				keys: { p256dh: "p", auth: "a" },
			}),
		).toBeNull();
	});

	it("parses an endpoint-only Unified Push subscription", () => {
		expect(
			parsePushSubscription(
				{ endpoint: "https://ntfy.example.com/topic1" },
				{ requireKeys: false },
			),
		).toEqual({
			endpoint: "https://ntfy.example.com/topic1",
			p256dh: "",
			auth: "",
		});
	});

	it("decodes URL-safe VAPID keys", () => {
		expect([...decodeVapidPublicKey("AQID")]).toEqual([1, 2, 3]);
	});
});
