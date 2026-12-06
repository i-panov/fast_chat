import { beforeEach, describe, expect, it, vi } from "vitest";
import { stubMedia } from "./callTestUtils.ts";

const switchActiveDevice = vi.fn();

vi.mock("livekit-client", () => {
	class Room {
		localParticipant = {
			getTrackPublication: () => ({
				track: {
					mediaStreamTrack: { getSettings: () => ({ deviceId: "front" }) },
				},
			}),
		};
		switchActiveDevice = switchActiveDevice;
		on() {
			return this;
		}
	}

	return {
		BaseKeyProvider: class {
			onSetEncryptionKey() {}
		},
		ConnectionQuality: {},
		Room,
		// The manager only needs distinct event keys in the fake room.
		RoomEvent: {
			Connected: 1,
			Reconnecting: 2,
			Reconnected: 3,
			Disconnected: 4,
			ParticipantConnected: 5,
			ParticipantDisconnected: 6,
			TrackPublished: 7,
			TrackUnpublished: 8,
			TrackSubscribed: 9,
			TrackUnsubscribed: 10,
			TrackMuted: 11,
			TrackUnmuted: 12,
			ActiveSpeakersChanged: 13,
			ConnectionQualityChanged: 14,
			ParticipantEncryptionStatusChanged: 15,
			EncryptionError: 16,
		},
		Track: { Source: { Camera: "camera", Microphone: "microphone" } },
		isE2EESupported: () => true,
	};
});

const { GroupCallManager } = await import("./groupCallManager.ts");

beforeEach(() => {
	vi.stubGlobal("Worker", class {});
	switchActiveDevice.mockReset();
	switchActiveDevice.mockResolvedValue(undefined);
	stubMedia();
});

describe("GroupCallManager camera switch", () => {
	it("asks LiveKit for the next video input", async () => {
		const manager = new GroupCallManager();

		await manager.switchCamera();

		expect(switchActiveDevice).toHaveBeenCalledWith("videoinput", "back");
	});

	it("does nothing when the device has a single camera", async () => {
		vi.stubGlobal("navigator", {
			mediaDevices: {
				enumerateDevices: vi
					.fn()
					.mockResolvedValue([{ kind: "videoinput", deviceId: "front" }]),
			},
		});
		const manager = new GroupCallManager();

		await manager.switchCamera();

		expect(switchActiveDevice).not.toHaveBeenCalled();
	});
});
