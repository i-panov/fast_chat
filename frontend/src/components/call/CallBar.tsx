import { ActionIcon, Badge, Group, Paper, Text, Tooltip } from "@mantine/core";
import { Maximize2, Phone, PhoneOff } from "lucide-react";
import { useTranslation } from "react-i18next";

export interface CallBarProps {
	participants: number;
	inCall: boolean;
	joining?: boolean;
	label?: string;
	onRestore?: () => void;
	onJoin: () => void;
	onLeave: () => void;
}

// CallBar is the compact state of a call: the line above the composer and the
// persistent indicator shown while this device is in a call that is not on
// screen. Actions stay icon-only; the label names the peer or the group.
export function CallBar({
	participants,
	inCall,
	joining = false,
	label,
	onRestore,
	onJoin,
	onLeave,
}: CallBarProps) {
	const { t } = useTranslation();
	const actionLabel = inCall ? t("call.leave") : t("call.join");

	return (
		<Paper
			p="sm"
			withBorder
			radius={0}
			className="fc-call-bar"
			style={{
				background: "var(--fc-surface-raised)",
				borderColor: "var(--fc-border-soft)",
			}}
		>
			<Group justify="space-between" wrap="nowrap" gap="sm">
				<Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
					<Phone size={16} />
					<Text size="sm" fw={500} truncate>
						{label ?? t("call.inProgress")}
					</Text>
					<Badge size="sm" variant="light" color="green">
						{t("call.participants", { count: participants })}
					</Badge>
				</Group>
				<Group gap="xs" wrap="nowrap">
					{inCall && onRestore !== undefined && (
						<Tooltip label={t("call.return")}>
							<ActionIcon
								size="lg"
								radius="xl"
								variant="filled"
								aria-label={t("call.return")}
								onClick={onRestore}
							>
								<Maximize2 size={18} />
							</ActionIcon>
						</Tooltip>
					)}
					<Tooltip label={actionLabel}>
						<ActionIcon
							size="lg"
							radius="xl"
							variant={inCall ? "light" : "filled"}
							color={inCall ? "red" : "green"}
							loading={joining}
							aria-label={actionLabel}
							onClick={inCall ? onLeave : onJoin}
						>
							{inCall ? <PhoneOff size={18} /> : <Phone size={18} />}
						</ActionIcon>
					</Tooltip>
				</Group>
			</Group>
		</Paper>
	);
}
