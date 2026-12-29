import { ActionIcon, Modal } from "@mantine/core";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { FileKey } from "../../e2ee/file-crypto.ts";
import { useAuth } from "../../hooks/useAuth.tsx";
import { useDecryptedFileUrl } from "../../hooks/useDecryptedFileUrl.ts";
import type { FileInfo } from "../../types/api.ts";
import { ZoomableImage } from "./ZoomableImage.tsx";

interface Props {
	images: FileInfo[];
	startIndex: number;
	// Keys travel with the message: an encrypted photo is ciphertext on the
	// server, so the lightbox has to decrypt it exactly like the bubble.
	fileKeys?: Record<string, FileKey>;
	onClose: () => void;
}

export function ImageLightbox({
	images,
	startIndex,
	fileKeys,
	onClose,
}: Props) {
	const [index, setIndex] = useState(startIndex);
	const { t } = useTranslation();
	const { activeAccount } = useAuth();

	const current = images[index];
	const { blobUrl, loading, error } = useDecryptedFileUrl(
		current,
		fileKeys,
		activeAccount?.token,
	);

	const goPrev = useCallback(() => {
		setIndex((i) => (i - 1 + images.length) % images.length);
	}, [images.length]);

	const goNext = useCallback(() => {
		setIndex((i) => (i + 1) % images.length);
	}, [images.length]);

	useEffect(() => {
		function onKey(e: KeyboardEvent) {
			if (e.key === "Escape") {
				onClose();
			} else if (e.key === "ArrowLeft" && images.length > 1) {
				goPrev();
			} else if (e.key === "ArrowRight" && images.length > 1) {
				goNext();
			}
		}
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [images.length, onClose, goPrev, goNext]);

	if (images.length === 0) return null;

	return (
		<Modal
			opened={images.length > 0}
			onClose={onClose}
			fullScreen
			withCloseButton={false}
			styles={{
				content: {
					background: "rgba(0, 0, 0, 0.9)",
				},
				body: {
					display: "flex",
					alignItems: "center",
					justifyContent: "center",
					height: "100vh",
					padding: 0,
				},
			}}
		>
			<ActionIcon
				variant="subtle"
				color="gray"
				size="xl"
				onClick={onClose}
				aria-label={t("common.close")}
				data-testid="lightbox-close"
				style={{
					position: "absolute",
					top: 16,
					right: 16,
					color: "white",
					zIndex: 1,
				}}
			>
				<X size={24} />
			</ActionIcon>

			{images.length > 1 && (
				<ActionIcon
					variant="subtle"
					color="gray"
					size="xl"
					onClick={(e) => {
						e.stopPropagation();
						goPrev();
					}}
					aria-label="Previous image"
					style={{
						position: "absolute",
						left: 16,
						top: "50%",
						transform: "translateY(-50%)",
						color: "white",
						zIndex: 1,
					}}
				>
					<ChevronLeft size={32} />
				</ActionIcon>
			)}

			{loading ? (
				<ActionIcon variant="subtle" color="gray" size="xl" loading />
			) : error || !blobUrl ? (
				<p style={{ color: "white" }}>{t("media.loadImageFailed")}</p>
			) : (
				<ZoomableImage
					key={current.id}
					src={blobUrl}
					alt={current.originalName}
				/>
			)}

			{images.length > 1 && (
				<ActionIcon
					variant="subtle"
					color="gray"
					size="xl"
					onClick={(e) => {
						e.stopPropagation();
						goNext();
					}}
					aria-label="Next image"
					style={{
						position: "absolute",
						right: 16,
						top: "50%",
						transform: "translateY(-50%)",
						color: "white",
						zIndex: 1,
					}}
				>
					<ChevronRight size={32} />
				</ActionIcon>
			)}

			{images.length > 1 && (
				<div
					style={{
						position: "absolute",
						bottom: 16,
						left: "50%",
						transform: "translateX(-50%)",
						color: "white",
						fontSize: 14,
						background: "rgba(0, 0, 0, 0.5)",
						padding: "4px 12px",
						borderRadius: 4,
						pointerEvents: "none",
						zIndex: 1,
					}}
				>
					{index + 1} / {images.length}
				</div>
			)}
		</Modal>
	);
}
