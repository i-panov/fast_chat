/** biome-ignore-all lint/a11y/useMediaCaption: no subtitle tracks exist yet; the placeholder <track> was removed to avoid console warnings. */
import { Button, Loader, Text } from "@mantine/core";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { FileKey } from "../../e2ee/file-crypto.ts";
import { isFileCached, saveFileOffline } from "../../e2ee/fileCache.ts";
import { useAuth } from "../../hooks/useAuth.tsx";
import { useDecryptedFileUrl } from "../../hooks/useDecryptedFileUrl.ts";
import { useMediaUrl } from "../../hooks/useMediaUrl.ts";
import { useVideoThumbnail } from "../../hooks/useVideoThumbnail.ts";
import type { FileInfo } from "../../types/api.ts";
import { BORDER_RADIUS_SM } from "../../utils/constants.ts";
import { emitNotification } from "../../utils/notify.ts";

const FILE_ATTACHMENT_MAX_SIZE = 300;

interface Props {
	file: FileInfo;
	fileKeys?: Record<string, FileKey>;
}

export function VideoAttachment({ file, fileKeys }: Props) {
	const { t } = useTranslation();
	const { activeAccount } = useAuth();
	const [cached, setCached] = useState(false);
	const [saving, setSaving] = useState(false);
	const [decodeErrorSource, setDecodeErrorSource] = useState<string | null>(
		null,
	);

	useEffect(() => {
		let cancelled = false;
		void isFileCached(file.url).then((value) => {
			if (!cancelled) setCached(value);
		});
		return () => {
			cancelled = true;
		};
	}, [file.url]);

	// Encrypted iff a decryption key exists (by hash or by file id). A file
	// without a hash must not fall through to plaintext streaming when a key
	// is present — that would feed ciphertext into the player.
	// (useDecryptedFileUrl applies the same hash→id fallback internally.)
	const key =
		(file.hash !== undefined ? fileKeys?.[file.hash] : undefined) ??
		fileKeys?.[file.id];
	const decrypted = useDecryptedFileUrl(
		key !== undefined ? file : undefined,
		fileKeys,
		activeAccount?.token,
	);
	const streamed = useMediaUrl(
		key !== undefined ? undefined : file.url,
		activeAccount?.token,
	);

	const mediaUrl = decrypted.blobUrl ?? streamed.mediaUrl;
	const loading = key !== undefined ? decrypted.loading : streamed.loading;
	const error = key !== undefined ? decrypted.error : streamed.error;
	// A decrypted video is a complete blob: a frame can be captured for the
	// poster. A streamed MediaSource is left alone (seeking it would disturb
	// the live buffering).
	const poster = useVideoThumbnail(decrypted.blobUrl ?? undefined);

	// The error belongs to the source it was raised for: a new URL may play
	// even if the previous one did not decode.
	const decodeError =
		decodeErrorSource !== null && decodeErrorSource === mediaUrl;

	// A MediaSource only opens once a media element is attached to its object
	// URL. Hiding the player behind the loader therefore deadlocked streaming
	// videos: the source never opened, the loader never ended. Render the
	// player as soon as a URL exists and keep the loader for the empty case.
	if (loading && mediaUrl === null) return <Loader size="sm" />;
	if (error || decodeError || !mediaUrl)
		return (
			<Text size="xs" c="red">
				{t("media.loadVideoFailed")}
			</Text>
		);

	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
			<video
				src={mediaUrl}
				poster={poster ?? undefined}
				controls
				preload="metadata"
				onError={() => setDecodeErrorSource(mediaUrl)}
				style={{
					maxWidth: "100%",
					maxHeight: FILE_ATTACHMENT_MAX_SIZE,
					borderRadius: BORDER_RADIUS_SM,
					display: "block",
				}}
			/>
			<Button
				size="compact-xs"
				variant="subtle"
				loading={saving}
				onClick={() => {
					setSaving(true);
					void saveFileOffline(file.url, activeAccount?.token)
						.then(() => setCached(true))
						.catch(() => emitNotification(t("media.saveOfflineFailed")))
						.finally(() => setSaving(false));
				}}
			>
				{cached ? t("media.savedOffline") : t("media.saveOffline")}
			</Button>
		</div>
	);
}
