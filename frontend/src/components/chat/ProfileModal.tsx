import {
	Alert,
	Avatar,
	Button,
	FileButton,
	Group,
	Modal,
	Stack,
	Text,
	TextInput,
} from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	ApiError,
	updateProfile,
	uploadFile,
	uploadUserAvatar,
} from "../../api.ts";
import { useAuth } from "../../hooks/useAuth.tsx";
import { useFileUrl } from "../../hooks/useFileUrl.ts";
import { emitNotification } from "../../utils/notify.ts";

const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
// Mirrors the rune limit of normalizeDisplayName on the server
// (backend/service/users.go), which counts code points, not UTF-16 units.
const MAX_DISPLAY_NAME = 64;

// Control characters, line/paragraph separators and bidi overrides have no
// glyph: a display name carrying them can break the bubble layout or make
// its label read as another line of the UI. The server rejects them too;
// dropping them as they are typed keeps the field equal to what can be
// saved.
function isControlChar(char: string): boolean {
	const code = char.codePointAt(0) ?? 0;

	return (
		code <= 0x1f ||
		(code >= 0x7f && code <= 0x9f) ||
		code === 0x2028 ||
		code === 0x2029 ||
		(code >= 0x202a && code <= 0x202e) ||
		(code >= 0x2066 && code <= 0x2069)
	);
}

function stripControlChars(value: string): string {
	return [...value].filter((char) => !isControlChar(char)).join("");
}

// The server counts runes: 33 emoji are 33, not 66 UTF-16 code units.
function displayNameLength(value: string): number {
	return [...value].length;
}

interface Props {
	open: boolean;
	onClose: () => void;
	token: string | undefined;
	user: { id: string; nick: string; avatarUrl?: string } | null;
}

function avatarErrorKey(error: unknown): string {
	if (error instanceof ApiError && error.status === 413) {
		return "error.imageTooLarge";
	}
	if (error instanceof ApiError && error.status === 403) {
		return "error.forbidden";
	}

	return "error.requestFailed";
}

function displayNameErrorKey(error: unknown): string {
	if (error instanceof ApiError && error.status === 400) {
		return "profile.displayNameInvalid";
	}

	return "error.requestFailed";
}

export function ProfileModal({ open, onClose, token, user }: Props) {
	const { t } = useTranslation();
	const { updateAccountUser } = useAuth();
	const fullScreen = useMediaQuery("(max-width: 48em)") === true;
	const { blobUrl, loading } = useFileUrl(user?.avatarUrl, token);
	const [busy, setBusy] = useState<"upload" | "remove" | "save" | null>(null);
	const [error, setError] = useState<string | null>(null);
	// The draft is bound to the account it was typed for: switching the
	// account while the modal stays mounted must not carry the previous
	// name into the new profile.
	const [draft, setDraft] = useState<{ userId: string; value: string } | null>(
		null,
	);

	// A closed modal must not keep what was abandoned: Cancel followed by a
	// reopen shows the saved name again instead of the discarded draft.
	useEffect(() => {
		if (open) return;
		setDraft(null);
		setError(null);
	}, [open]);

	async function upload(file: File | null) {
		if (file === null || token === undefined || user === null || busy) return;
		// The server rejects non-images after the whole file was uploaded:
		// validate locally so nothing is stored and the error is localized.
		if (!file.type.startsWith("image/")) {
			setError(t("error.imageType"));
			return;
		}
		if (file.size > MAX_AVATAR_BYTES) {
			setError(t("error.imageTooLarge"));
			return;
		}
		setBusy("upload");
		setError(null);
		try {
			const uploaded = await uploadFile(token, file);
			const result = await uploadUserAvatar(token, uploaded.file.id);
			updateAccountUser({
				id: user.id,
				nick: result.user.nick,
				avatarUrl: result.user.avatarUrl,
			});
		} catch (err) {
			setError(t(avatarErrorKey(err)));
		} finally {
			setBusy(null);
		}
	}

	async function remove() {
		if (token === undefined || user === null || busy) return;
		setBusy("remove");
		setError(null);
		try {
			const result = await uploadUserAvatar(token, "");
			updateAccountUser({
				id: user.id,
				nick: result.user.nick,
				avatarUrl: result.user.avatarUrl,
			});
		} catch (err) {
			setError(t(avatarErrorKey(err)));
		} finally {
			setBusy(null);
		}
	}

	const displayNameValue =
		draft !== null && draft.userId === user?.id
			? draft.value
			: (user?.nick ?? "");
	const displayName = displayNameValue.trim();
	const displayNameValid =
		displayNameLength(displayName) >= 1 &&
		displayNameLength(displayName) <= MAX_DISPLAY_NAME;

	async function saveDisplayName() {
		if (token === undefined || user === null || busy) return;
		if (!displayNameValid) {
			setError(t("profile.displayNameInvalid"));
			return;
		}
		setBusy("save");
		setError(null);
		try {
			const result = await updateProfile(token, displayName);
			const saved = result.user.displayName ?? displayName;
			// The account row is the only place the UI reads the profile
			// from; the avatar must not be dropped when the server does not
			// echo it back.
			updateAccountUser({
				id: user.id,
				nick: saved,
				...(result.user.avatarUrl === undefined
					? {}
					: { avatarUrl: result.user.avatarUrl }),
			});
			// The saved value arrives through the account context; dropping
			// the draft keeps the input in sync with the server response.
			setDraft(null);
			emitNotification(t("profile.displayNameSaved"), "info");
		} catch (err) {
			setError(t(displayNameErrorKey(err)));
		} finally {
			setBusy(null);
		}
	}

	return (
		<Modal
			opened={open}
			onClose={onClose}
			title={t("profile.title")}
			size="sm"
			fullScreen={fullScreen}
			centered
		>
			<Stack gap="md">
				<Group justify="center">
					{blobUrl === null ? (
						<Avatar size={96} radius="xl" color="blue">
							{loading
								? ""
								: (Array.from(user?.nick ?? "?")[0] ?? "?").toUpperCase()}
						</Avatar>
					) : (
						<img
							src={blobUrl}
							alt={t("profile.avatarAlt")}
							style={{
								width: 96,
								height: 96,
								borderRadius: "50%",
								objectFit: "cover",
							}}
						/>
					)}
				</Group>

				<Text size="sm" c="dimmed" ta="center">
					{user?.nick}
				</Text>

				{error !== null && (
					<Alert color="red" title={t("profile.errorTitle")}>
						{error}
					</Alert>
				)}

				<form
					onSubmit={(e) => {
						e.preventDefault();
						void saveDisplayName();
					}}
				>
					<Stack gap="xs">
						<TextInput
							label={t("profile.displayName")}
							description={t("profile.displayNameHint")}
							value={displayNameValue}
							disabled={busy !== null}
							onChange={(e) => {
								if (user === null) return;
								setDraft({
									userId: user.id,
									value: stripControlChars(e.currentTarget.value),
								});
							}}
						/>
						<Button
							type="submit"
							loading={busy === "save"}
							disabled={busy !== null}
							style={{ alignSelf: "flex-end" }}
						>
							{t("profile.save")}
						</Button>
					</Stack>
				</form>

				<Group justify="center">
					<FileButton
						accept="image/*"
						onChange={(file) => {
							void upload(file);
						}}
					>
						{(props) => (
							<Button
								onClick={props.onClick}
								loading={busy === "upload"}
								disabled={busy !== null}
								variant="default"
							>
								{t("profile.upload")}
							</Button>
						)}
					</FileButton>
					{user?.avatarUrl !== undefined && user.avatarUrl !== "" && (
						<Button
							color="red"
							variant="outline"
							loading={busy === "remove"}
							disabled={busy !== null}
							onClick={() => {
								if (!window.confirm(t("profile.removeConfirm"))) return;
								void remove();
							}}
						>
							{t("profile.remove")}
						</Button>
					)}
				</Group>
			</Stack>
		</Modal>
	);
}
