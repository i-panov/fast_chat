import { ActionIcon, Group, Stack, Text } from "@mantine/core";
import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { identityFingerprint } from "../../e2ee/crypto.ts";
import { getIdentityKeyPair } from "../../e2ee/keys.ts";
import { emitNotification } from "../../utils/notify.ts";

// IdentityFingerprint shows the account's own signing identity. Contacts compare
// it out of band before confirming an unsigned identity replacement; without
// this value their "compare the fingerprints" dialog has nothing to compare to.
export function IdentityFingerprint() {
	const { t } = useTranslation();
	const [fingerprint, setFingerprint] = useState<string | null>(null);
	const [copied, setCopied] = useState(false);

	useEffect(() => {
		let alive = true;
		void getIdentityKeyPair()
			.then((pair) =>
				pair === null ? null : identityFingerprint(pair.publicKey),
			)
			.then((value) => {
				if (alive && value !== null) setFingerprint(value);
			})
			.catch(() => {
				// No local identity yet (fresh account or closed lock): the
				// section simply stays hidden.
			});
		return () => {
			alive = false;
		};
	}, []);

	async function copyFingerprint() {
		if (fingerprint === null || navigator.clipboard === undefined) return;
		try {
			await navigator.clipboard.writeText(fingerprint);
			setCopied(true);
		} catch {
			emitNotification(t("identityFingerprint.copyFailed"));
		}
	}

	if (fingerprint === null) return null;

	return (
		<Stack gap={4}>
			<Text size="sm" fw={500}>
				{t("identityFingerprint.title")}
			</Text>
			<Text size="xs" c="dimmed">
				{t("identityFingerprint.hint")}
			</Text>
			<Group gap="xs" wrap="nowrap">
				<Text size="sm" ff="monospace">
					{fingerprint}
				</Text>
				<ActionIcon
					variant="subtle"
					size="sm"
					color="gray"
					onClick={() => {
						void copyFingerprint();
					}}
					aria-label={
						copied
							? t("identityFingerprint.copied")
							: t("identityFingerprint.copy")
					}
				>
					{copied ? <Check size={14} /> : <Copy size={14} />}
				</ActionIcon>
			</Group>
		</Stack>
	);
}
