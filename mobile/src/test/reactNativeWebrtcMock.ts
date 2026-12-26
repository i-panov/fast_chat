import React from "react";

export class RTCPeerConnection {
	connectionState = "new";
	onicecandidate: unknown = null;
	ontrack: unknown = null;
	onconnectionstatechange: unknown = null;
	addTrack(): void {}
	createOffer(): Promise<{ type: string; sdp: string }> {
		return Promise.resolve({ type: "offer", sdp: "v=0\r\n" });
	}
	createAnswer(): Promise<{ type: string; sdp: string }> {
		return Promise.resolve({ type: "answer", sdp: "v=0\r\n" });
	}
	setLocalDescription(_description: unknown): Promise<void> {
		return Promise.resolve();
	}
	setRemoteDescription(_description: unknown): Promise<void> {
		return Promise.resolve();
	}
	addIceCandidate(_candidate: unknown): Promise<void> {
		return Promise.resolve();
	}
	close(): void {}
}

export class RTCSessionDescription {
	type: string;
	sdp: string;
	constructor(init: { type: string; sdp: string }) {
		this.type = init.type;
		this.sdp = init.sdp;
	}
}

export class RTCIceCandidate {
	candidate = "";
	sdpMLineIndex: number | null = null;
	sdpMid: string | null = null;
	constructor(init: {
		candidate?: string;
		sdpMLineIndex?: number | null;
		sdpMid?: string | null;
	}) {
		this.candidate = init.candidate ?? "";
		this.sdpMLineIndex = init.sdpMLineIndex ?? null;
		this.sdpMid = init.sdpMid ?? null;
	}
	toJSON() {
		return {
			candidate: this.candidate,
			sdpMLineIndex: this.sdpMLineIndex,
			sdpMid: this.sdpMid,
		};
	}
}

class MockTrack {
	enabled = true;
	readyState = "live";
	kind = "audio";
	stop(): void {
		this.readyState = "ended";
	}
	_switchCamera(): void {}
}

export class MediaStream {
	private tracks: MockTrack[] = [new MockTrack()];
	getTracks(): MockTrack[] {
		return this.tracks;
	}
	getAudioTracks(): MockTrack[] {
		return this.tracks.filter((track) => track.kind === "audio");
	}
	getVideoTracks(): MockTrack[] {
		return this.tracks.filter((track) => track.kind === "video");
	}
	addTrack(track: MockTrack): void {
		this.tracks.push(track);
	}
	removeTrack(track: MockTrack): void {
		this.tracks = this.tracks.filter((item) => item !== track);
	}
	toURL(): string {
		return "mock://stream";
	}
}

export const mediaDevices = {
	getUserMedia: async (_constraints: unknown) => new MediaStream(),
	getDisplayMedia: async (_constraints: unknown) => new MediaStream(),
	enumerateDevices: async () => [],
};

export const permissions = {
	requestPermission: async () => "granted",
};

export function registerGlobals(): void {}

export function RTCView(props: Record<string, unknown>) {
	return React.createElement("RTCView", props);
}

export function ScreenCapturePickerView(props: Record<string, unknown>) {
	return React.createElement("ScreenCapturePickerView", props);
}
