import { Button, CopyButton, Group, Text } from "@mantine/core";
import { Check, Copy } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Chat } from "../../types/api.ts";

export function ChannelIdSection({ chat }: { chat: Chat }) {
	const { t } = useTranslation();

	return (
		<div>
			<Text size="sm" fw={500} mb={4}>
				{t("channel.id")}
			</Text>
			<Group justify="space-between" wrap="nowrap" gap="xs">
				<Text size="sm" ff="monospace" style={{ wordBreak: "break-all" }}>
					{chat.id}
				</Text>
				<CopyButton value={chat.id}>
					{({ copied, copy }) => (
						<Button
							size="xs"
							variant="default"
							onClick={copy}
							aria-label={t("channel.copyId")}
						>
							{copied ? <Check size={14} /> : <Copy size={14} />}
						</Button>
					)}
				</CopyButton>
			</Group>
			<Text size="xs" c="dimmed" mt={4}>
				{t("channel.idHint")}
			</Text>
		</div>
	);
}
