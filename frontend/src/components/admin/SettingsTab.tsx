import {
	Alert,
	Button,
	Group,
	Loader,
	Select,
	Stack,
	TextInput,
	Title,
} from "@mantine/core";
import type { TFunction } from "i18next";
import { useEffect, useState } from "react";
import {
	adminGetServerSettings,
	adminSetServerSettings,
} from "../../api/admin.ts";
import { errorKey } from "./shared.tsx";

// Mirrors backend config.MaxMessageTTLSeconds: a client-side guard against
// sending values the server would reject anyway.
const MAX_MESSAGE_TTL_SECONDS = 10 * 365 * 24 * 60 * 60;

type TtlMode = "limited" | "unlimited" | "forbidden";

interface TtlValue {
	mode: TtlMode;
	seconds: string;
}

function fromTTL(ttl: number): TtlValue {
	if (ttl < 0) return { mode: "forbidden", seconds: "300" };
	if (ttl === 0) return { mode: "unlimited", seconds: "300" };
	return { mode: "limited", seconds: String(ttl) };
}

function toTTL(value: TtlValue): number | null {
	if (value.mode === "forbidden") return -1;
	if (value.mode === "unlimited") return 0;
	const seconds = Number(value.seconds);
	if (
		!Number.isInteger(seconds) ||
		seconds <= 0 ||
		seconds > MAX_MESSAGE_TTL_SECONDS
	) {
		return null;
	}
	return seconds;
}

function TtlField({
	label,
	value,
	onChange,
	t,
}: {
	label: string;
	value: TtlValue;
	onChange: (next: TtlValue) => void;
	t: TFunction;
}) {
	return (
		<Stack gap="xs">
			<Title order={5}>{label}</Title>
			<Select
				label={t("admin.settingsMode")}
				data={[
					{ value: "limited", label: t("admin.settingsLimited") },
					{ value: "unlimited", label: t("admin.settingsUnlimited") },
					{ value: "forbidden", label: t("admin.settingsForbidden") },
				]}
				value={value.mode}
				onChange={(mode) => {
					if (
						mode === "limited" ||
						mode === "unlimited" ||
						mode === "forbidden"
					) {
						onChange({ ...value, mode });
					}
				}}
			/>
			{value.mode === "limited" && (
				<TextInput
					type="number"
					min={1}
					step={1}
					label={t("admin.settingsSeconds")}
					description={t("admin.settingsSecondsHint")}
					value={value.seconds}
					onChange={(event) =>
						onChange({ ...value, seconds: event.currentTarget.value })
					}
				/>
			)}
		</Stack>
	);
}

export function SettingsTab({ token, t }: { token: string; t: TFunction }) {
	const [edit, setEdit] = useState<TtlValue>(fromTTL(300));
	const [del, setDel] = useState<TtlValue>(fromTTL(300));
	const [loading, setLoading] = useState(true);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);

	useEffect(() => {
		let alive = true;
		setLoading(true);
		setError(null);
		adminGetServerSettings(token)
			.then(({ settings }) => {
				if (!alive) return;
				setEdit(fromTTL(settings.messageEditTTL));
				setDel(fromTTL(settings.messageDeleteTTL));
			})
			.catch((err: unknown) => {
				if (alive) setError(t(errorKey(err)));
			})
			.finally(() => {
				if (alive) setLoading(false);
			});
		return () => {
			alive = false;
		};
	}, [token, t]);

	const save = () => {
		const editTTL = toTTL(edit);
		const deleteTTL = toTTL(del);
		if (editTTL === null || deleteTTL === null) {
			setError(t("admin.settingsInvalid"));
			return;
		}
		setSaving(true);
		setError(null);
		setNotice(null);
		adminSetServerSettings(token, {
			messageEditTTL: editTTL,
			messageDeleteTTL: deleteTTL,
		})
			.then(() => {
				setNotice(t("admin.settingsSaved"));
			})
			.catch((err: unknown) => {
				setError(t(errorKey(err)));
			})
			.finally(() => {
				setSaving(false);
			});
	};

	return (
		<Stack gap="lg" maw={520}>
			<Title order={4}>{t("admin.settingsMessageActions")}</Title>
			{error !== null && <Alert color="red">{error}</Alert>}
			{notice !== null && <Alert color="teal">{notice}</Alert>}
			{loading ? (
				<Loader size="sm" />
			) : (
				<>
					<TtlField
						label={t("admin.settingsEditWindow")}
						value={edit}
						onChange={setEdit}
						t={t}
					/>
					<TtlField
						label={t("admin.settingsDeleteWindow")}
						value={del}
						onChange={setDel}
						t={t}
					/>
					<Group>
						<Button loading={saving} onClick={save}>
							{t("admin.settingsSave")}
						</Button>
					</Group>
				</>
			)}
		</Stack>
	);
}
