export interface CallAvailabilitySource {
	activeChatId: string | null;
	call: { phase: string };
	groupCall?:
		| {
				phase: string;
				call?: { chatId?: string } | null;
		  }
		| undefined;
}

// callAvailability applies the exclusive media rule: one direct call or one
// group call per device. A join in progress has no call object yet, so the
// active chat is treated as the one being joined.
export function callAvailability(s: CallAvailabilitySource) {
	const directBusy =
		s.call.phase === "outgoing" ||
		s.call.phase === "incoming" ||
		s.call.phase === "active";
	const groupPhase = s.groupCall?.phase;
	const groupBusy = groupPhase === "joining" || groupPhase === "active";
	const groupChatId =
		s.groupCall?.call?.chatId ??
		(groupPhase === "joining" ? s.activeChatId : undefined);
	const groupBusyElsewhere = groupBusy && groupChatId !== s.activeChatId;
	const otherCall: "none" | "direct" | "group" = directBusy
		? "direct"
		: groupBusyElsewhere
			? "group"
			: "none";

	return { directBusy, otherCall };
}
