import {
	Alert,
	Button,
	Group,
	Modal,
	Radio,
	Stack,
	Text,
	TextInput,
} from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../../api.ts";

// Mirrors the server limits (service/channels.go).
const MAX_CHANNEL_NAME_RUNES = 60;
const MAX_DESCRIPTION_RUNES = 255;
const HANDLE_RE = /^[a-z][a-z0-9_]{2,31}$/;

function runeLength(value: string): number {
	return Array.from(value).length;
}

interface Props {
	open: boolean;
	onClose: () => void;
	onCreate: (input: {
		name: string;
		description: string;
		encryptionMode: "server" | "e2ee";
		username: string;
	}) => void | Promise<void>;
}

export function CreateChannelModal({ open, onClose, onCreate }: Props) {
	const { t } = useTranslation();
	const fullScreen = useMediaQuery("(max-width: 48em)");
	const [name, setName] = useState("");
	const [description, setDescription] = useState("");
	const [mode, setMode] = useState<"server" | "e2ee">("server");
	const [handle, setHandle] = useState("");
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const trimmedName = name.trim();
	const trimmedDescription = description.trim();
	const trimmedHandle = handle.trim().toLowerCase();

	const nameTooLong = runeLength(trimmedName) > MAX_CHANNEL_NAME_RUNES;
	const descriptionTooLong =
		runeLength(trimmedDescription) > MAX_DESCRIPTION_RUNES;
	const handleInvalid = trimmedHandle !== "" && !HANDLE_RE.test(trimmedHandle);

	async function handleCreate() {
		if (submitting) return;
		if (trimmedName.length === 0) return;
		if (nameTooLong || descriptionTooLong || handleInvalid) return;
		setSubmitting(true);
		setError(null);
		try {
			await onCreate({
				name: trimmedName,
				description: trimmedDescription,
				encryptionMode: mode,
				username: mode === "server" ? trimmedHandle : "",
			});
			setName("");
			setDescription("");
			setHandle("");
			setMode("server");
		} catch (err) {
			// The server answers 409 when the handle is taken and 4xx for a
			// bad field; both are worth naming instead of a generic failure.
			if (err instanceof ApiError && err.status === 409) {
				setError(t("channel.handleTaken"));
			} else {
				setError(t("error.requestFailed"));
			}
		} finally {
			setSubmitting(false);
		}
	}

	return (
		<Modal
			opened={open}
			onClose={onClose}
			title={t("channel.create")}
			size="md"
			fullScreen={fullScreen}
			centered
		>
			<Stack gap="md">
				{error !== null && <Alert color="red">{error}</Alert>}
				<TextInput
					label={t("channel.name")}
					value={name}
					onChange={(e) => setName(e.currentTarget.value)}
					error={
						nameTooLong
							? t("channel.nameTooLong", { max: MAX_CHANNEL_NAME_RUNES })
							: undefined
					}
					required
				/>
				<TextInput
					label={t("channel.description")}
					value={description}
					onChange={(e) => setDescription(e.currentTarget.value)}
					error={
						descriptionTooLong
							? t("channel.descriptionTooLong", {
									max: MAX_DESCRIPTION_RUNES,
								})
							: undefined
					}
				/>
				<Radio.Group
					label={t("channel.visibility")}
					value={mode}
					onChange={(value) => setMode(value === "e2ee" ? "e2ee" : "server")}
				>
					<Stack gap={4} mt={4}>
						<Radio
							value="server"
							label={t("channel.public")}
							description={t("channel.publicHint")}
						/>
						<Radio
							value="e2ee"
							label={t("channel.private")}
							description={t("channel.privateHint")}
						/>
					</Stack>
				</Radio.Group>
				{mode === "server" && (
					<TextInput
						label={t("channel.handle")}
						description={t("channel.handleHint")}
						value={handle}
						onChange={(e) => setHandle(e.currentTarget.value)}
						error={handleInvalid ? t("channel.handleInvalid") : undefined}
						placeholder="news"
					/>
				)}
				<Text size="xs" c="dimmed">
					{t("channel.createHint")}
				</Text>
				<Group justify="flex-end" gap="xs">
					<Button variant="default" onClick={onClose}>
						{t("accounts.cancel")}
					</Button>
					<Button
						loading={submitting}
						disabled={
							trimmedName.length === 0 ||
							nameTooLong ||
							descriptionTooLong ||
							handleInvalid
						}
						onClick={() => {
							void handleCreate();
						}}
					>
						{t("channel.create")}
					</Button>
				</Group>
			</Stack>
		</Modal>
	);
}
