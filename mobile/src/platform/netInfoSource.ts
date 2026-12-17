import NetInfo from "@react-native-community/netinfo";
import type { NetworkSource } from "./network.ts";

export const netInfoSource: NetworkSource = {
	async fetchOnline() {
		const state = await NetInfo.fetch();
		return state.isConnected === true && state.isInternetReachable !== false;
	},
	subscribe(listener) {
		let first = true;
		let last = true;
		return NetInfo.addEventListener((state) => {
			const online =
				state.isConnected === true && state.isInternetReachable !== false;
			if (first) {
				first = false;
				last = online;
				return;
			}
			if (online === last) return;
			last = online;
			listener(online);
		});
	},
};
