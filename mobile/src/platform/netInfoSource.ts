import NetInfo from "@react-native-community/netinfo";
import type { NetworkSource } from "./network.ts";

export const netInfoSource: NetworkSource = {
	async fetchOnline() {
		const state = await NetInfo.fetch();
		return state.isConnected === true && state.isInternetReachable !== false;
	},
	subscribe(listener) {
		let last: boolean | null = null;
		return NetInfo.addEventListener((state) => {
			const online =
				state.isConnected === true && state.isInternetReachable !== false;
			if (last === online) return;
			last = online;
			listener(online);
		});
	},
};
