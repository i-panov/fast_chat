import {
	Button,
	Group,
	Loader,
	Modal,
	ScrollArea,
	Stack,
	Text,
	TextInput,
} from "@mantine/core";
import { Search } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useLocalMessageSearch } from "../../hooks/useLocalMessageSearch.ts";
import type { Chat, Message } from "../../types/api.ts";
import { buildAuthorNames } from "./bubble/MessageAuthor.tsx";

interface Props {
	open: boolean;
	onClose: () => void;
	userId: string;
	// chats feed the author names of every result: the search spans all
	// chats, so a single map of the active chat would label authors of other
	// chats with the nickname captured in the message.
	chats: Chat[];
	onSelect: (chatId: string, messageId: string) => void;
}

function resultAuthor(
	namesByChat: Map<string, Record<string, string>>,
	result: { chatId: string; message: Message },
): string {
	return (
		namesByChat.get(result.chatId)?.[result.message.fromId] ??
		result.message.fromNick
	);
}

export function MessageSearchModal({
	open,
	onClose,
	userId,
	chats,
	onSelect,
}: Props) {
	const { t } = useTranslation();
	const { query, setQuery, results, loading } = useLocalMessageSearch(
		open ? userId : undefined,
	);
	// The names are only needed while the modal is open: building them for
	// every chat list notification would scan every member of every chat.
	const namesByChat = useMemo(() => {
		const names = new Map<string, Record<string, string>>();
		if (!open) return names;
		for (const chat of chats) {
			names.set(chat.id, buildAuthorNames(chat.members));
		}

		return names;
	}, [open, chats]);

	return (
		<Modal
			opened={open}
			onClose={onClose}
			title={t("messageSearch.title")}
			size="md"
			centered
		>
			<Stack gap="sm">
				<TextInput
					leftSection={<Search size={16} />}
					placeholder={t("messageSearch.placeholder")}
					aria-label={t("messageSearch.title")}
					value={query}
					onChange={(event) => setQuery(event.currentTarget.value)}
					autoFocus
				/>
				{loading ? (
					<Group justify="center">
						<Loader size="sm" />
					</Group>
				) : results.length === 0 ? (
					<Text size="sm" c="dimmed">
						{query.trim().length < 2
							? t("messageSearch.hint")
							: t("messageSearch.empty")}
					</Text>
				) : (
					<ScrollArea.Autosize mah={420}>
						<Stack gap="xs">
							{results.map((result) => (
								<Button
									key={`${result.chatId}:${result.message.id}`}
									variant="subtle"
									color="gray"
									fullWidth
									justify="flex-start"
									onClick={() => {
										onSelect(result.chatId, result.message.id);
										onClose();
									}}
								>
									<div style={{ minWidth: 0, textAlign: "left" }}>
										<Text size="xs" c="dimmed">
											{result.chatTitle} · {resultAuthor(namesByChat, result)}
										</Text>
										<Text size="sm" truncate="end">
											{result.message.text}
										</Text>
									</div>
								</Button>
							))}
						</Stack>
					</ScrollArea.Autosize>
				)}
			</Stack>
		</Modal>
	);
}
