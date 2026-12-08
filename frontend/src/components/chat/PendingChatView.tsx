import { Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { ChatPageState } from "../../types/chat.ts";
import { ChatHeaderSlot } from "./ChatHeaderSlot.tsx";
import { ChatInputBar } from "./ChatInputBar.tsx";

export function PendingChatView({
	s,
	userId,
	onBack,
}: {
	s: ChatPageState;
	userId: string;
	onBack?: () => void;
}) {
	const { t } = useTranslation();

	return (
		<>
			<ChatHeaderSlot
				s={s}
				userId={userId}
				onBack={onBack}
				groupCallsSupported={false}
				onRequestDirectCall={() => undefined}
				onRequestGroupJoin={() => undefined}
			/>
			<div
				style={{
					flex: 1,
					display: "flex",
					alignItems: "center",
					justifyContent: "center",
				}}
			>
				<Text ta="center" c="dimmed" size="sm">
					{t("chat.sendTo", { nick: s.pendingChatNick ?? "" })}
				</Text>
			</div>
			<ChatInputBar s={s} />
		</>
	);
}
