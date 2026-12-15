import { Button, ScrollArea, Stack, Text, TextInput } from "@mantine/core";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { searchUsers } from "../../api.ts";
import type { Chat, User } from "../../types/api.ts";

interface Props {
	chat: Chat;
	token: string | undefined;
	busy: boolean;
	onAddBot: (userId: string) => void;
}

// Bot search for channel admins: bots are the only accounts that can be
// added directly to a channel and promoted to admin by the server.
export function ChannelBotAdminsSection({
	chat,
	token,
	busy,
	onAddBot,
}: Props) {
	const { t } = useTranslation();
	const [query, setQuery] = useState("");
	const [results, setResults] = useState<User[]>([]);
	const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const seqRef = useRef(0);
	const chatRef = useRef(chat);
	const tokenRef = useRef(token);
	useEffect(() => {
		chatRef.current = chat;
		tokenRef.current = token;
	});

	// biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the dialog switches chats.
	useEffect(() => {
		setQuery("");
		setResults([]);
		seqRef.current++;
		clearTimeout(timerRef.current);
	}, [chat.id]);

	useEffect(() => {
		return () => clearTimeout(timerRef.current);
	}, []);

	function handleQueryChange(value: string) {
		setQuery(value);
		clearTimeout(timerRef.current);
		const trimmed = value.trim();
		if (trimmed === "") {
			seqRef.current++;
			setResults([]);
			return;
		}
		const tokenForSearch = tokenRef.current;
		if (tokenForSearch === undefined) return;
		const seq = ++seqRef.current;
		timerRef.current = setTimeout(() => {
			searchUsers(tokenForSearch, trimmed)
				.then(({ users }) => {
					if (seqRef.current !== seq) return;
					const latestChat = chatRef.current;
					setResults(
						users.filter(
							(user) =>
								user.isBot === true &&
								!latestChat.members.some((member) => member.id === user.id),
						),
					);
				})
				.catch(() => {
					if (seqRef.current === seq) setResults([]);
				});
		}, 300);
	}

	function addBot(userId: string) {
		setQuery("");
		setResults([]);
		seqRef.current++;
		clearTimeout(timerRef.current);
		onAddBot(userId);
	}

	return (
		<div>
			<Text size="sm" fw={500} mb={4}>
				{t("channel.addBot")}
			</Text>
			<TextInput
				placeholder={t("channel.botSearchPlaceholder")}
				aria-label={t("channel.botSearchPlaceholder")}
				value={query}
				onChange={(event) => handleQueryChange(event.currentTarget.value)}
			/>
			{results.length > 0 && (
				<ScrollArea
					style={{
						maxHeight: 140,
						border: "1px solid var(--mantine-color-dark-4)",
						borderRadius: 4,
						marginTop: 4,
					}}
				>
					<Stack gap={0}>
						{results.map((user) => (
							<Button
								key={user.id}
								variant="subtle"
								color="gray"
								fullWidth
								justify="flex-start"
								style={{ borderRadius: 0 }}
								loading={busy}
								onClick={() => addBot(user.id)}
							>
								<Text size="sm">@{user.username ?? user.nick}</Text>
							</Button>
						))}
					</Stack>
				</ScrollArea>
			)}
		</div>
	);
}
