import { identityFingerprint } from "@fastchat/shared/e2ee/crypto";
import { getIdentityKeyPair } from "@fastchat/shared/e2ee/keys";
import { useEffect, useState } from "react";
import { Share, StyleSheet, Text, View } from "react-native";
import { useLocalLockRevision } from "../../../app/hooks/useLocalLockRevision.ts";
import { useI18n } from "../../../i18n/store.ts";

export function IdentitySection() {
	const { t } = useI18n();
	const [fingerprint, setFingerprint] = useState<string | null>(null);
	const lockRevision = useLocalLockRevision();

	useEffect(() => {
		void lockRevision;
		let alive = true;
		void getIdentityKeyPair()
			.then((pair) =>
				pair === null ? null : identityFingerprint(pair.publicKey),
			)
			.then((value) => {
				if (alive && value !== null) setFingerprint(value);
			})
			.catch(() => undefined);
		return () => {
			alive = false;
		};
	}, [lockRevision]);

	return (
		<View style={styles.card}>
			<Text style={styles.cardTitle}>{t("Identity fingerprint")}</Text>
			<Text style={styles.meta}>
				{t(
					"Compare this fingerprint out of band to verify the account identity.",
				)}
			</Text>
			{fingerprint !== null ? (
				<Text
					style={styles.fingerprint}
					onPress={() => {
						void Share.share({ message: fingerprint });
					}}
				>
					{t("{{fingerprint}} (tap to share)", { fingerprint })}
				</Text>
			) : (
				<Text style={styles.meta}>{t("No local identity key available.")}</Text>
			)}
		</View>
	);
}

const styles = StyleSheet.create({
	card: {
		marginHorizontal: 12,
		backgroundColor: "#1a1d24",
		borderRadius: 14,
		padding: 16,
		gap: 8,
	},
	cardTitle: { color: "#f4f6fb", fontSize: 16, fontWeight: "700" },
	meta: { color: "#8f98ab", fontSize: 12 },
	fingerprint: { color: "#b9c6de", fontSize: 12, fontFamily: "monospace" },
});
