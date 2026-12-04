import { Badge, Button, Group, Paper, Text } from "@mantine/core";
import { Phone, PhoneOff } from "lucide-react";
import { useTranslation } from "react-i18next";

export interface CallBarProps {
	participants: number;
	inCall: boolean;
	joining?: boolean;
	onRestore?: () => void;
	onJoin: () => void;
	onLeave: () => void;
}

// CallBar is the compact state of a group call: the line above the composer
// and the persistent indicator shown while this device is in a call that is
// not on screen. It never ends the call for everyone; the red button leaves.
export function CallBar({
	participants,
	inCall,
	joining = false,
	onRestore,
	onJoin,
	onLeave,
}: CallBarProps) {
	const { t } = useTranslation();

	return (
		<Paper p="xs" withBorder radius={0}>
			<Group justify="space-between" wrap="nowrap" gap="sm">
				<Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
					<Phone size={16} />
					<Text size="sm" fw={500} truncate>
						{t("call.inProgress")}
					</Text>
					<Badge size="sm" variant="light" color="green">
						{t("call.participants", { count: participants })}
					</Badge>
				</Group>
				<Group gap="xs" wrap="nowrap">
					{inCall && onRestore !== undefined && (
						<Button
							size="compact-sm"
							variant="filled"
							leftSection={<Phone size={14} />}
							onClick={onRestore}
						>
							{t("call.return")}
						</Button>
					)}
					<Button
						size="compact-sm"
						variant={inCall ? "light" : "filled"}
						color={inCall ? "red" : "green"}
						loading={joining}
						leftSection={inCall ? <PhoneOff size={14} /> : <Phone size={14} />}
						onClick={inCall ? onLeave : onJoin}
					>
						{inCall ? t("call.leave") : t("call.join")}
					</Button>
				</Group>
			</Group>
		</Paper>
	);
}
