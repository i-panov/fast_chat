import {
	extractRetryAfterMs as extractRetryAfterMsFromPolicy,
	type OutboxResult,
	outbox,
} from "./outbox.ts";

// Thin runner (3C.2): the queue policy lives in Outbox (./outbox.ts). This
// module keeps the existing import paths working — syncEngine and
// useMessageReadStatuses import from here.
export type { OutboxResult };

export function extractRetryAfterMs(err: unknown): number | null {
	return extractRetryAfterMsFromPolicy(err);
}

export function processOutbox(token: string): Promise<OutboxResult> {
	return outbox.drain(token);
}
