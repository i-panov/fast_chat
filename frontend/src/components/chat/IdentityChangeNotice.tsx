import { Group, Paper, Text } from "@mantine/core";
import { KeyRound } from "lucide-react";
import { useTranslation } from "react-i18next";

interface Props {
	nick: string;
	time: string;
}

// IdentityChangeNotice is a compact system entry in the timeline: it stays
// between ordinary messages so the chat keeps a visible record that a signing
// key changed even after the confirmation banner is gone.
export function IdentityChangeNotice({ nick, time }: Props) {
	const { t } = useTranslation();
	return (
		<div
			style={{
				display: "flex",
				justifyContent: "center",
				padding: "4px 12px",
			}}
		>
			<Paper
				withBorder
				radius="xl"
				px="sm"
				py={4}
				data-testid="identity-change-notice"
				style={{ background: "var(--mantine-color-dark-7)" }}
			>
				<Group gap={6} wrap="nowrap" align="center">
					<KeyRound
						size={14}
						color="var(--mantine-color-yellow-6)"
						aria-hidden
					/>
					<Text size="xs" c="dimmed">
						{t("message.signingKeyChanged", { nick })}
					</Text>
					<Text size="xs" c="dimmed">
						{time}
					</Text>
				</Group>
			</Paper>
		</div>
	);
}
