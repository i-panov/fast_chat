import { createHmac } from "node:crypto";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import type { RotationMode, Stats } from "./spike/types";

// Gate 0 spike: prove or disprove LiveKit E2EE key rotation on a live
// connection. Requires a local LiveKit server started from
// deploy/livekit/docker-compose.dev.yml with the development keys below.
//
// Observed on Playwright 1.65.1 WebKit 27.2 (Linux WPE): the build exposes
// neither RTCRtpScriptTransform nor RTCRtpSender.createEncodedStreams, so
// livekit-client throws DeviceUnsupportedError before connecting. That is an
// environment gap, not a rotation result: real Safari 15.4+ has not been
// verified by this file.

const LIVEKIT_URL = process.env.LIVEKIT_URL ?? "ws://127.0.0.1:7880";
const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY ?? "devkey";
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET ?? "secret";

const b64 = (value: string) => Buffer.from(value).toString("base64url");

// The biome config forbids console output; the spike still has to print its
// measurements for the Gate 0 report.
const report = (line: string) => process.stdout.write(`${line}\n`);

function joinToken(identity: string, room: string): string {
	const now = Math.floor(Date.now() / 1000);
	const header = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
	const payload = b64(
		JSON.stringify({
			exp: now + 3600,
			nbf: now - 10,
			iss: LIVEKIT_API_KEY,
			sub: identity,
			video: { room, roomJoin: true, canPublish: true, canSubscribe: true },
		}),
	);
	const signature = createHmac("sha256", LIVEKIT_API_SECRET)
		// LiveKit mandates HS256 JWTs minted with the API secret: the secret
		// is a high-entropy HMAC key, not a human password, so slow salted
		// password hashes do not apply to this keyed MAC.
		// codeql[js/insufficient-password-hash]
		.update(`${header}.${payload}`)
		.digest("base64url");
	return `${header}.${payload}.${signature}`;
}

interface Session {
	context: BrowserContext;
	page: Page;
	consoleLines: string[];
}

async function openSession(
	context: BrowserContext,
	identity: string,
	room: string,
	mode: RotationMode,
): Promise<Session> {
	const page = await context.newPage();
	const consoleLines: string[] = [];
	page.on("console", (message) => {
		consoleLines.push(`${message.type()}: ${message.text()}`);
	});
	page.on("pageerror", (error) => {
		consoleLines.push(`pageerror: ${error.message}`);
	});
	await page.goto("/");
	await page.waitForFunction(() => typeof window.spike !== "undefined");
	const stats = await page.evaluate(
		(options) => window.spike.connect(options),
		{ url: LIVEKIT_URL, token: joinToken(identity, room), mode },
	);
	consoleLines.push(`connected: ${JSON.stringify(stats)}`);
	return { context, page, consoleLines };
}

const readStats = (session: Session): Promise<Stats> =>
	session.page.evaluate(() => window.spike.stats());

async function waitForMedia(session: Session): Promise<void> {
	await expect
		.poll(() => readStats(session).then((stats) => stats.remoteFrames), {
			timeout: 30_000,
			message: "remote video frames arrive",
		})
		.toBeGreaterThan(15);
	await expect
		.poll(() => readStats(session).then((stats) => stats.remoteWidth), {
			timeout: 15_000,
			message: "remote video is decoded",
		})
		.toBeGreaterThan(0);
}

async function framesOver(session: Session, ms: number): Promise<number> {
	const before = await readStats(session);
	await session.page.waitForTimeout(ms);
	const after = await readStats(session);
	return after.remoteFrames - before.remoteFrames;
}

/** Returns how long the receiver needed to present `count` more frames, or -1. */
async function waitForNewFrames(
	session: Session,
	count: number,
	timeoutMs: number,
): Promise<number> {
	const started = Date.now();
	const before = (await readStats(session)).remoteFrames;
	while (Date.now() - started < timeoutMs) {
		await session.page.waitForTimeout(100);
		const now = (await readStats(session)).remoteFrames;
		if (now - before >= count) return Date.now() - started;
	}
	return -1;
}

function printReport(label: string, stats: Stats): void {
	const samples = stats.samples;
	const colours = {
		green: samples.filter((sample) => sample.kind === "green").length,
		red: samples.filter((sample) => sample.kind === "red").length,
		other: samples.filter((sample) => sample.kind === "other").length,
	};
	const errors = stats.events.filter(
		(event) => event.type === "encryptionError",
	);
	const breaks = stats.events.filter(
		(event) => event.type === "disconnected" || event.type === "reconnecting",
	);
	report(
		`[${label}] state=${stats.connectionState} e2ee=${stats.e2eeEnabled} encrypted=${stats.encrypted} frames=${stats.remoteFrames} video=${stats.remoteWidth}x${stats.remoteHeight} samples=${JSON.stringify(colours)} encryptionErrors=${errors.length} connectionBreaks=${breaks.length}`,
	);
	for (const event of stats.events) {
		report(`[${label}] ${event.t}ms ${event.type} ${event.detail ?? ""}`);
	}
}

async function rotate(session: Session, version: number): Promise<void> {
	await session.page.evaluate(async (next) => {
		await window.spike.rotate(next);
	}, version);
}

test.describe.configure({ mode: "serial" });

test("E2EE rotation keeps media flowing after both sides switch (simple setKey)", async ({
	browser,
	baseURL,
}) => {
	const room = `spike-simple-${Date.now()}`;
	const contextA = await browser.newContext({ baseURL });
	const contextB = await browser.newContext({ baseURL });
	const alice = await openSession(contextA, "alice", room, "simple");
	const bob = await openSession(contextB, "bob", room, "simple");
	try {
		await waitForMedia(alice);
		await waitForMedia(bob);
		report(`[simple] before rotation ${JSON.stringify(await readStats(bob))}`);

		const initial = await readStats(bob);
		expect(initial.e2eeSupported).toBe(true);
		expect(initial.e2eeEnabled).toBe(true);
		expect(initial.encrypted).toBe(true);
		expect(initial.participants).toBe(1);
		expect(await framesOver(bob, 1000)).toBeGreaterThan(5);

		await rotate(alice, 2);
		await bob.page.waitForTimeout(500);

		// The receiver still has key v1 in ring slot 0, so frames from the
		// rotated publisher cannot be decrypted: the picture must stall.
		const bobStalled = await framesOver(bob, 1500);
		const aliceStalled = await framesOver(alice, 1500);
		report(`[simple] stalled frames bob=${bobStalled} alice=${aliceStalled}`);
		expect(bobStalled).toBeLessThanOrEqual(3);
		expect(aliceStalled).toBeLessThanOrEqual(3);

		await rotate(bob, 2);
		const recovery = await waitForNewFrames(bob, 20, 20_000);
		report(`[simple] recovery after the receiver rotates: ${recovery}ms`);
		expect(recovery).toBeGreaterThan(0);

		await bob.page.waitForTimeout(2000);
		const resumed = await readStats(bob);
		printReport("simple/bob", resumed);
		printReport("simple/alice", await readStats(alice));

		expect(resumed.connectionState).toBe("connected");
		expect(resumed.encrypted).toBe(true);
		expect(resumed.e2eeEnabled).toBe(true);
		const breaks = [
			...resumed.events,
			...(await readStats(alice)).events,
		].filter(
			(event) => event.type === "disconnected" || event.type === "reconnecting",
		);
		expect(breaks).toEqual([]);

		// Whatever is on screen after recovery must be one of the two colours
		// the publisher draws, i.e. real decrypted pixels rather than garbage.
		const recent = resumed.samples.slice(-10);
		expect(recent.length).toBeGreaterThan(0);
		expect(recent.every((sample) => sample.kind !== "other")).toBe(true);
	} finally {
		const logs = [
			...alice.consoleLines.map((line) => `alice: ${line}`),
			...bob.consoleLines.map((line) => `bob: ${line}`),
		].join("\n");
		await test
			.info()
			.attach("browser-console", { body: logs, contentType: "text/plain" });
		await contextA.close();
		await contextB.close();
	}
});

test("E2EE rotation with a versioned key index keeps the previous key briefly", async ({
	browser,
	baseURL,
}) => {
	const room = `spike-versioned-${Date.now()}`;
	const contextA = await browser.newContext({ baseURL });
	const contextB = await browser.newContext({ baseURL });
	const alice = await openSession(contextA, "alice", room, "versioned");
	const bob = await openSession(contextB, "bob", room, "versioned");
	try {
		await waitForMedia(alice);
		await waitForMedia(bob);
		const initial = await readStats(bob);
		expect(initial.e2eeSupported).toBe(true);
		expect(initial.encrypted).toBe(true);

		await rotate(alice, 2);
		await bob.page.waitForTimeout(500);
		const bobStalled = await framesOver(bob, 1500);
		report(`[versioned] stalled frames bob=${bobStalled}`);
		expect(bobStalled).toBeLessThanOrEqual(3);

		// The publisher's old-key frames keep decrypting on the receiver while
		// it holds both ring slots: only the direction towards the rotated
		// publisher stalls.
		const aliceErrors = (await readStats(alice)).events.filter(
			(event) => event.type === "encryptionError",
		).length;
		report(`[versioned] publisher encryption errors: ${aliceErrors}`);
		expect(aliceErrors).toBe(0);

		await rotate(bob, 2);
		const recovery = await waitForNewFrames(bob, 20, 20_000);
		report(`[versioned] recovery after the receiver rotates: ${recovery}ms`);
		expect(recovery).toBeGreaterThan(0);

		await bob.page.waitForTimeout(2000);
		const resumed = await readStats(bob);
		printReport("versioned/bob", resumed);
		printReport("versioned/alice", await readStats(alice));
		expect(resumed.connectionState).toBe("connected");
		expect(resumed.encrypted).toBe(true);
		const recent = resumed.samples.slice(-10);
		expect(recent.every((sample) => sample.kind !== "other")).toBe(true);
	} finally {
		const logs = [
			...alice.consoleLines.map((line) => `alice: ${line}`),
			...bob.consoleLines.map((line) => `bob: ${line}`),
		].join("\n");
		await test
			.info()
			.attach("browser-console", { body: logs, contentType: "text/plain" });
		await contextA.close();
		await contextB.close();
	}
});
