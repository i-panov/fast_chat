import type { ReactionSummary } from "@fastchat/shared/types/api";

export function optimisticReactions(
	current: ReactionSummary[],
	emoji: string,
	mine: boolean,
): ReactionSummary[] {
	if (mine) {
		return current
			.map((reaction) =>
				reaction.emoji === emoji
					? { ...reaction, count: reaction.count - 1, me: false }
					: reaction,
			)
			.filter((reaction) => reaction.count > 0);
	}
	if (current.some((reaction) => reaction.emoji === emoji)) {
		return current.map((reaction) =>
			reaction.emoji === emoji
				? { ...reaction, count: reaction.count + 1, me: true }
				: reaction,
		);
	}
	return [...current, { emoji, count: 1, me: true }];
}
