import { ApiError } from "@fastchat/shared/api";
import { describe, expect, it } from "vitest";
import {
	callErrorKey,
	directCallSession,
	fromDirectCall,
	fromGroupCall,
	type GroupCallUiSource,
	groupCallSession,
	toUiPhase,
} from "./callUi.ts";

describe("callErrorKey", () => {
	it("maps a busy caller to the self-busy message", () => {
		expect(callErrorKey(new ApiError(409, "busy", "busy-caller"))).toBe(
			"call.selfBusy",
		);
	});

	it("maps a busy peer to the busy message", () => {
		expect(callErrorKey(new ApiError(409, "busy"))).toBe("call.busy");
	});

	it("maps a federation refusal to the remote message", () => {
		expect(
			callErrorKey(new ApiError(403, "unavailable", "federation-unavailable")),
		).toBe("call.remote");
	});

	it("maps any other failure to the generic message", () => {
		expect(callErrorKey(new Error("boom"))).toBe("call.failed");
		expect(callErrorKey(new ApiError(500, "boom"))).toBe("call.failed");
		expect(callErrorKey(new ApiError(403, "forbidden"))).toBe("call.failed");
	});

	it("maps a known group-call error code to its key", () => {
		expect(callErrorKey("full")).toBe("call.error.full");
		expect(callErrorKey("livekitDown")).toBe("call.error.livekitDown");
		expect(callErrorKey("keyUnavailable")).toBe("call.error.keyUnavailable");
		expect(callErrorKey("notFederated")).toBe("call.error.notFederated");
		expect(callErrorKey("botMember")).toBe("call.error.botMember");
	});

	it("maps the shared busy codes to the direct-call messages", () => {
		expect(callErrorKey("selfBusy")).toBe("call.selfBusy");
		expect(callErrorKey("busy")).toBe("call.busy");
	});

	it("maps an unknown group-call error code to the generic group error", () => {
		expect(callErrorKey("somethingNew")).toBe("call.error.failed");
	});
});

describe("fromDirectCall", () => {
	it("describes an active call with transport encryption", () => {
		const ui = fromDirectCall({
			phase: "active",
			peerNick: "bob",
			muted: true,
			cameraOn: false,
			localStream: videoStream(),
		});

		expect(ui).toEqual({
			kind: "direct",
			phase: "active",
			peerLabel: "bob",
			participantCount: 2,
			micEnabled: false,
			cameraEnabled: false,
			canToggleCamera: true,
			encryption: "transport",
		});
	});

	it("hides the camera control without a video track", () => {
		const ui = fromDirectCall({
			phase: "active",
			muted: false,
			cameraOn: true,
		});

		expect(ui.canToggleCamera).toBe(false);
	});
});

describe("fromGroupCall", () => {
	it("describes an active group call with E2EE", () => {
		const ui = fromGroupCall({
			phase: "active",
			call: { participantCount: 3 },
			participants: [
				{ identity: "bob", isMicrophoneEnabled: true },
				{ identity: "carol", isMicrophoneEnabled: false },
			],
			micEnabled: true,
			cameraEnabled: false,
			encrypted: true,
		});

		expect(ui.kind).toBe("group");
		expect(ui.phase).toBe("active");
		expect(ui.participantCount).toBe(3);
		expect(ui.micEnabled).toBe(true);
		expect(ui.cameraEnabled).toBe(false);
		expect(ui.canToggleCamera).toBe(true);
		expect(ui.encryption).toBe("e2ee");
	});

	it("takes the participant count from the live room when it is larger", () => {
		const ui = fromGroupCall({
			...groupSource,
			participants: [
				{ identity: "bob", isMicrophoneEnabled: true },
				{ identity: "carol", isMicrophoneEnabled: true },
			],
		});

		expect(ui.participantCount).toBe(2);
	});

	it("marks a call without E2EE", () => {
		const ui = fromGroupCall({ ...groupSource, encrypted: false });

		expect(ui.encryption).toBe("none");
	});
});

function videoStream(): MediaStream {
	return {
		getVideoTracks: () => [{ kind: "video" }],
	} as unknown as MediaStream;
}

describe("callSession", () => {
	it("counts a ringing direct call as busy", () => {
		expect(
			directCallSession({ phase: "incoming", muted: false, cameraOn: true })
				.busy,
		).toBe(true);
		expect(
			directCallSession({ phase: "ended", muted: false, cameraOn: true }).busy,
		).toBe(false);
	});

	it("counts joining and active group calls as busy", () => {
		expect(groupCallSession({ ...groupSource, phase: "joining" }).busy).toBe(
			true,
		);
		expect(groupCallSession({ ...groupSource, phase: "moved" }).busy).toBe(
			false,
		);
	});
});

const groupSource: GroupCallUiSource = {
	phase: "active",
	call: null,
	participants: [],
	micEnabled: true,
	cameraEnabled: true,
	encrypted: true,
};

describe("toUiPhase", () => {
	it("maps every direct phase onto the shared union", () => {
		expect(toUiPhase("idle")).toBe("idle");
		expect(toUiPhase("outgoing")).toBe("outgoing");
		expect(toUiPhase("incoming")).toBe("incoming");
		expect(toUiPhase("active")).toBe("active");
		expect(toUiPhase("ended")).toBe("ended");
	});

	it("maps every group phase onto the shared union", () => {
		expect(toUiPhase("idle")).toBe("idle");
		expect(toUiPhase("joining")).toBe("joining");
		expect(toUiPhase("active")).toBe("active");
		expect(toUiPhase("moved")).toBe("moved");
		expect(toUiPhase("ended")).toBe("ended");
		expect(toUiPhase("error")).toBe("error");
	});
});
