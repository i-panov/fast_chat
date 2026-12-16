export type {
	GroupCallEnvelope,
	GroupCallKeyOwner,
	GroupCallKeyRecipient,
} from "@fastchat/shared/calls/groupCallKeys";
export {
	GROUP_CALL_KEY_BYTES,
	generateGroupCallKey,
	nextGroupCallKeyVersion,
	openGroupCallKey,
	sealGroupCallKey,
} from "@fastchat/shared/calls/groupCallKeys";

// supportsEncodedTransforms reports whether the browser can run the LiveKit
// E2EE worker. This stays a host capability probe.
export function supportsEncodedTransforms(): boolean {
	if (typeof window === "undefined") return false;
	if ("RTCRtpScriptTransform" in window) return true;
	return (
		typeof RTCRtpSender !== "undefined" &&
		"createEncodedStreams" in RTCRtpSender.prototype
	);
}
