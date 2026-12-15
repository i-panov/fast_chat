import { Alert, Button, Group, Modal, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	clearPendingKeyConfirmations,
	confirmIdentityReplacement,
	createNewKey,
	onIdentityReplacementNeeded,
	onNewKeyConfirmationNeeded,
} from "../../e2ee/keys.ts";

interface Props {
	activeToken: string | null;
	// activeScope is the account the token belongs to. A token rotation
	// changes activeToken while the key prompt still belongs to the same
	// account; the scope keeps the prompt visible across that rotation.
	activeScope?: string;
}

type AskMode = "new" | "replace-identity";

// NewKeyConfirmationModal asks before generating the first key on an account:
// old messages cannot be read with it, so the choice must be explicit. When
// the server still publishes an identity, a new key also replaces it and a
// second, stronger warning is required.
export function MultiDeviceKeyModal({ activeToken, activeScope }: Props) {
	const { t } = useTranslation();
	const [modalToken, setModalToken] = useState<string | null>(null);
	const [mode, setMode] = useState<AskMode>("new");
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		setModalToken(null);
		setMode("new");
		setBusy(false);
		// A rotated token still belongs to the same account. Use the current
		// token for the action, but let the event through by its scope.
		const acceptedToken = (token: string, scope?: string): string | null => {
			if (activeToken === null) return null;
			if (activeScope !== undefined) {
				return scope === activeScope ? activeToken : null;
			}

			return token === activeToken ? activeToken : null;
		};
		const offNew = onNewKeyConfirmationNeeded((token, scope) => {
			const accepted = acceptedToken(token, scope);
			if (accepted !== null) setModalToken(accepted);
		});
		const offIdentity = onIdentityReplacementNeeded((token, scope) => {
			const accepted = acceptedToken(token, scope);
			if (accepted !== null) {
				setMode("replace-identity");
				setModalToken(accepted);
			}
		});
		return () => {
			offNew();
			offIdentity();
		};
	}, [activeToken, activeScope]);

	const close = () => {
		clearPendingKeyConfirmations(activeScope);
		setModalToken(null);
		setMode("new");
	};

	if (modalToken === null) return null;

	const replacing = mode === "replace-identity";

	return (
		<Modal
			opened
			onClose={close}
			title={t(
				replacing ? "backup.identityReplaceTitle" : "backup.newKeyTitle",
			)}
			size="sm"
			centered
		>
			<Stack gap="md">
				<Alert
					color={replacing ? "red" : "orange"}
					title={t(
						replacing
							? "backup.identityReplaceAlertTitle"
							: "backup.newKeyAlertTitle",
					)}
				>
					<Text size="sm">
						{t(
							replacing
								? "backup.identityReplacePrompt"
								: "backup.newKeyPrompt",
						)}
					</Text>
					<Text size="sm" mt="xs">
						{t(
							replacing
								? "backup.identityReplaceWarning"
								: "backup.newKeyWarning",
						)}
					</Text>
				</Alert>
				<Text size="sm">
					{t(
						replacing ? "backup.identityReplaceAdvice" : "backup.newKeyAdvice",
					)}
				</Text>
				<Group justify="flex-end" gap="xs">
					<Button variant="default" onClick={close}>
						{t("backup.close")}
					</Button>
					<Button
						color={replacing ? "red" : "orange"}
						loading={busy}
						onClick={() => {
							if (activeToken === null || modalToken !== activeToken) {
								notifications.show({
									message: t("error.newKeyFailed"),
									color: "red",
								});
								return;
							}
							setBusy(true);
							if (replacing) confirmIdentityReplacement();
							void createNewKey(activeToken)
								.then(() => {
									// Key material changes notify every hook via
									// useLocalLockRevision, so the backup gate opens on
									// its own. Reloading here would race it and wipe
									// whatever the user already typed there.
									setModalToken(null);
								})
								.catch(() => {
									notifications.show({
										message: t("error.newKeyFailed"),
										color: "red",
									});
								})
								.finally(() => setBusy(false));
						}}
					>
						{t(
							replacing
								? "backup.identityReplaceConfirm"
								: "backup.newKeyConfirm",
						)}
					</Button>
				</Group>
			</Stack>
		</Modal>
	);
}
