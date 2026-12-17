import { randomUUID } from "expo-crypto";
import { Platform } from "react-native";
import type { SecureValueStore } from "./authStorage.ts";
import { expoSecureValueStore } from "./expoSecureStore.ts";

const DEVICE_ID_KEY = "fastchat.deviceId";

// Device payload is optional for auth, but a stable id lets a re-login on the
// same phone replace the previous session instead of piling up devices.
export async function getMobileDeviceInfo(
	store: SecureValueStore = expoSecureValueStore,
): Promise<{ deviceId: string; deviceName: string }> {
	let deviceId: string | null = null;
	try {
		deviceId = await store.getItem(DEVICE_ID_KEY);
		if (deviceId === null || deviceId === "" || deviceId.length > 128) {
			deviceId = randomUUID();
			await store.setItem(DEVICE_ID_KEY, deviceId);
		}
	} catch {
		deviceId = deviceId ?? randomUUID();
	}
	return {
		deviceId,
		deviceName: Platform.OS === "ios" ? "Fast Chat iOS" : "Fast Chat Android",
	};
}
