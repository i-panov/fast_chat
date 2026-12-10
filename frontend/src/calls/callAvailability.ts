import type { ChatPageState } from "../types/chat.ts";
import { directCallSession, groupCallSession, toUiPhase } from "./callUi.ts";

// callAvailability applies the exclusive media rule: one direct call or one
// group call per device. The header disables the button of the other
// transport; the server enforces the same rule on start, join and accept.
//
// It lives in `calls/` on purpose: both `components/` (the header) and
// `hooks/` (the chat page state) need it, so keeping it in either of them
// created a component <-> hook import cycle.
export function callAvailability(s: ChatPageState) {
	const direct = directCallSession(s.call);
	const group =
		s.groupCall === undefined ? null : groupCallSession(s.groupCall);
	// A join in progress has no call object yet. During that window the
	// active chat is the one being joined, so it must not look like a call
	// in another chat.
	const groupChatId =
		s.groupCall?.call?.chatId ??
		(s.groupCall !== undefined && toUiPhase(s.groupCall.phase) === "joining"
			? s.activeChatId
			: undefined);
	const groupBusyElsewhere =
		group?.busy === true && groupChatId !== s.activeChatId;
	const otherCall: "none" | "direct" | "group" = direct.busy
		? "direct"
		: groupBusyElsewhere
			? "group"
			: "none";

	return { directBusy: direct.busy, otherCall };
}
