import { Text } from "@mantine/core";
import { useMemo } from "react";
import type { MemberInfo } from "../../../types/api.ts";

interface Props {
	nick: string;
}

// The label prints a display name, not a handle: display names are free text
// (any group member can call themselves "alice" or "root_bot"), so an "@"
// prefix would read as a username and invite impersonation.
export function MessageAuthor({ nick }: Props) {
	return (
		<Text
			size="xs"
			c="dimmed"
			style={{
				alignSelf: "flex-start",
				marginLeft: 8,
				marginBottom: 2,
			}}
		>
			{nick}
		</Text>
	);
}

// memberName returns the name shown for a member. displayName is optional on
// the wire and may be empty for an account that never set one; `??` would
// keep the empty string and blank the author label.
function memberName(member: MemberInfo): string {
	return member.displayName === undefined || member.displayName === ""
		? member.nick
		: member.displayName;
}

// buildAuthorNames maps a chat member to the name shown in the UI. Every
// member gets two keys: the id (a message carries fromId) and the username
// (a reply preview stores only the nick the parent message was sent with,
// which is the username for humans). Bots send their display name as the
// nick, so they need no alias.
export function buildAuthorNames(
	members: MemberInfo[] | undefined,
): Record<string, string> {
	const names: Record<string, string> = {};
	for (const member of members ?? []) {
		const name = memberName(member);
		names[member.id] = name;
		if (member.username !== undefined && member.username !== "") {
			names[member.username] = name;
		}
	}

	return names;
}

// useAuthorNames keeps the map identity stable while unrelated member fields
// change (presence, avatar): the chat list hands out a new members array on
// every notification, and a fresh map would re-render every memoized
// MessageEntry of a large group.
export function useAuthorNames(
	members: MemberInfo[] | undefined,
): Record<string, string> {
	const signature = (members ?? [])
		.map(
			(member) =>
				`${member.id}\u0000${memberName(member)}\u0000${member.username ?? ""}`,
		)
		.join("|");
	// biome-ignore lint/correctness/useExhaustiveDependencies: the signature covers every field of the map
	return useMemo(() => buildAuthorNames(members), [signature]); // eslint-disable-line react-hooks/exhaustive-deps
}
