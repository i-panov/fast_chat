import {
	getMyProfile,
	updateProfile,
	uploadFile,
	uploadUserAvatar,
} from "@fastchat/shared/api";
import * as Clipboard from "expo-clipboard";
import { useEffect, useState } from "react";
import { Keyboard } from "react-native";
import {
	stripControlChars,
	validateDisplayName,
} from "../../../app/formValidation.ts";
import type {
	MobileSessionController,
	MobileSessionSnapshot,
} from "../../../app/MobileSession.ts";
import { pickImageFile } from "../../../app/pickImage.ts";
import { persistLocalePreference } from "../../../i18n/persistence.ts";
import { useI18n } from "../../../i18n/store.ts";
import { expoSecureValueStore } from "../../../platform/expoSecureStore.ts";
import type { MobilePlatform } from "../../../platform/runtime.ts";

const REQUEST_FAILED_KEY = "Request failed";

export type ProfileBusy = "save" | "profile" | "avatar" | null;

export function useProfileController(
	platform: MobilePlatform,
	session: MobileSessionController,
	snapshot: MobileSessionSnapshot,
) {
	const { t, locale, setLocale } = useI18n();
	const activeAccount = snapshot.activeAccount;
	const token = activeAccount?.token ?? null;
	const userId = activeAccount?.user.id ?? null;
	const [draft, setDraft] = useState<string | null>(null);
	const [busy, setBusy] = useState<ProfileBusy>(null);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);

	useEffect(() => {
		if (token === null || userId === null) return;
		let cancelled = false;
		setBusy("profile");
		void getMyProfile(token)
			.then(({ user }) => {
				if (cancelled) return;
				session.updateAccountUser({
					id: userId,
					nick: user.displayName ?? user.nick,
					isAdmin: user.isAdmin === true,
					isBot: user.isBot === true,
					...(user.avatarUrl === undefined
						? {}
						: { avatarUrl: user.avatarUrl }),
				});
			})
			.catch(() => undefined)
			.finally(() => {
				if (!cancelled) setBusy(null);
			});
		return () => {
			cancelled = true;
		};
	}, [session, token, userId]);

	async function uploadAvatar(): Promise<void> {
		if (token === null || userId === null || busy !== null) return;
		setBusy("avatar");
		setError(null);
		setNotice(null);
		try {
			const file = await pickImageFile(platform);
			if (file === null) return;
			const uploaded = await uploadFile(token, file);
			const { user } = await uploadUserAvatar(token, uploaded.file.id);
			session.updateAccountUser({
				id: userId,
				nick: user.displayName ?? user.nick ?? activeAccount?.user.nick ?? "",
				...(user.avatarUrl === undefined ? {} : { avatarUrl: user.avatarUrl }),
			});
			setNotice(t("Avatar updated"));
		} catch (err) {
			setError(err instanceof Error ? err.message : t(REQUEST_FAILED_KEY));
		} finally {
			setBusy(null);
		}
	}

	async function removeAvatar(): Promise<void> {
		if (token === null || userId === null || busy !== null) return;
		setBusy("avatar");
		setError(null);
		setNotice(null);
		try {
			const { user } = await uploadUserAvatar(token, "");
			session.updateAccountUser({
				id: userId,
				nick: user.displayName ?? user.nick ?? activeAccount?.user.nick ?? "",
				...(user.avatarUrl === undefined ? {} : { avatarUrl: user.avatarUrl }),
			});
			setNotice(t("Avatar removed"));
		} catch (err) {
			setError(err instanceof Error ? err.message : t(REQUEST_FAILED_KEY));
		} finally {
			setBusy(null);
		}
	}

	async function saveDisplayName(): Promise<void> {
		if (token === null || userId === null || busy !== null || draft === null) {
			return;
		}
		const value = draft.trim();
		const validationError = validateDisplayName(value);
		if (validationError !== null) {
			setError(t(validationError));
			return;
		}
		setBusy("save");
		setError(null);
		setNotice(null);
		try {
			const { user } = await updateProfile(token, value);
			session.updateAccountUser({
				id: userId,
				nick: user.displayName ?? value,
				...(user.avatarUrl === undefined ? {} : { avatarUrl: user.avatarUrl }),
			});
			Keyboard.dismiss();
			setDraft(null);
			setNotice(t("Display name saved"));
		} catch (err) {
			setError(err instanceof Error ? err.message : t(REQUEST_FAILED_KEY));
		} finally {
			setBusy(null);
		}
	}

	async function copyUserId(): Promise<void> {
		if (userId === null) return;
		try {
			await Clipboard.setStringAsync(userId);
			setError(null);
			setNotice(t("Copied"));
		} catch {
			setError(t(REQUEST_FAILED_KEY));
		}
	}

	function startEdit(): void {
		if (busy !== null || activeAccount === null) return;
		setDraft(activeAccount.user.nick);
		setError(null);
		setNotice(null);
	}

	function cancelEdit(): void {
		if (busy === "save") return;
		Keyboard.dismiss();
		setDraft(null);
		setError(null);
	}

	function changeName(next: string): void {
		setDraft(stripControlChars(next));
		setError(null);
		setNotice(null);
	}

	function chooseLanguage(next: "en" | "ru"): void {
		setLocale(next);
		void persistLocalePreference(next, expoSecureValueStore);
	}

	return {
		activeAccount,
		token,
		draft,
		busy,
		error,
		notice,
		locale,
		uploadAvatar,
		removeAvatar,
		saveDisplayName,
		copyUserId,
		startEdit,
		cancelEdit,
		changeName,
		chooseLanguage,
	};
}
