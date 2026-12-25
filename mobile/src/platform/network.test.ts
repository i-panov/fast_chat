import { describe, expect, it } from "vitest";
import { createMobileNetwork, type NetworkSource } from "./network.ts";

function fakeSource(initial: boolean): {
	source: NetworkSource;
	emit(online: boolean): void;
} {
	let subscriber: ((online: boolean) => void) | null = null;
	let current = initial;
	return {
		source: {
			async fetchOnline() {
				return current;
			},
			subscribe(listener) {
				subscriber = listener;
				return () => {
					subscriber = null;
				};
			},
		},
		emit(online) {
			current = online;
			subscriber?.(online);
		},
	};
}

describe("mobile network port", () => {
	it("refreshes online state and notifies status listeners", async () => {
		const fake = fakeSource(false);
		const network = createMobileNetwork(fake.source);
		expect(network.isOnline()).toBe(false);
		await network.refresh();
		expect(network.isOnline()).toBe(false);

		const status: number[] = [];
		const online: number[] = [];
		network.onStatusChange(() => status.push(1));
		network.onOnline(() => online.push(1));
		fake.emit(true);
		expect(status).toHaveLength(1);
		expect(online).toHaveLength(1);
		fake.emit(false);
		expect(status).toHaveLength(2);
		expect(network.isOnline()).toBe(false);
	});

	it("notifies status listeners when refresh discovers connectivity", async () => {
		const fake = fakeSource(true);
		const network = createMobileNetwork(fake.source);
		const status: boolean[] = [];
		network.onStatusChange(() => status.push(network.isOnline()));
		await network.refresh();
		expect(network.isOnline()).toBe(true);
		expect(status).toEqual([true]);
	});
});
