import { Badge } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { CallUiEncryption } from "../../calls/callUi.ts";

// CallEncryptionBadge names the protection of the media in the same place on
// both surfaces: E2EE for a group call with a key, DTLS-SRTP for a direct
// call, and a red warning when a group call is not encrypted at all.
export function CallEncryptionBadge({
	encryption,
}: {
	encryption: CallUiEncryption;
}) {
	const { t } = useTranslation();

	if (encryption === "e2ee") {
		return (
			<Badge color="green" variant="light">
				E2EE
			</Badge>
		);
	}

	if (encryption === "transport") {
		return (
			<Badge color="blue" variant="light">
				{t("call.transportEncrypted")}
			</Badge>
		);
	}

	return (
		<Badge color="red" variant="light">
			{t("call.notEncrypted")}
		</Badge>
	);
}
