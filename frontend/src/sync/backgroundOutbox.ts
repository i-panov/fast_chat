import { Outbox } from "./outbox.ts";

// Thin runner (3C.2): the background policy (serialization, account lock,
// transient rethrow for the browser backoff, expired-session drop) lives in
// Outbox.runInBackground (./outbox.ts). This module keeps the existing
// import path working — sw.ts imports from here.

export function runBackgroundOutbox(): Promise<void> {
	return Outbox.runInBackground();
}
