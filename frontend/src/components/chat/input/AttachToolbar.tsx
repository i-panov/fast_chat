// The composer attach menu: the hidden file input plus the paperclip menu.
import { ActionIcon, Menu, Tooltip } from "@mantine/core";
import { FileText, Image, MapPin, Music, Paperclip, Video } from "lucide-react";
import type React from "react";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { useReducedMotion } from "../../../hooks/useReducedMotion.ts";

const ATTACH_FILE_KEY = "input.attachFile";
const MENU_FILE_KEY = "input.menuFile";
const MENU_LOCATION_KEY = "input.menuLocation";

function AttachToolbar({
	onAttachFiles,
	onOpenLocationPicker,
}: {
	onAttachFiles?: (files: File[]) => void | Promise<void>;
	onOpenLocationPicker?: () => void;
}) {
	const { t } = useTranslation();
	const reducedMotion = useReducedMotion();
	const fileInputRef = useRef<HTMLInputElement>(null);

	function pickFiles(accept?: string) {
		const input = fileInputRef.current;
		if (input === null) return;
		// The accept attribute is set per menu item: a photo picker should
		// not offer PDFs, and the attachment preview depends on the MIME
		// type the browser reports.
		input.accept = accept ?? "";
		input.click();
	}

	function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
		if (e.target.files && e.target.files.length > 0 && onAttachFiles) {
			void onAttachFiles(Array.from(e.target.files));
		}
		e.target.value = "";
	}

	return (
		<>
			<input
				ref={fileInputRef}
				type="file"
				multiple
				style={{ display: "none" }}
				onChange={handleFileChange}
			/>
			<Menu
				position="top-start"
				withArrow
				shadow="md"
				transitionProps={{
					transition: "pop",
					duration: reducedMotion ? 0 : 120,
				}}
			>
				<Menu.Target>
					<Tooltip label={t(ATTACH_FILE_KEY)}>
						<ActionIcon
							variant="subtle"
							color="gray"
							size="lg"
							style={{ marginBottom: 2 }}
							aria-label={t(ATTACH_FILE_KEY)}
						>
							<Paperclip size={20} />
						</ActionIcon>
					</Tooltip>
				</Menu.Target>
				<Menu.Dropdown className="fc-context-menu">
					<Menu.Item
						leftSection={<FileText size={16} />}
						onClick={() => pickFiles()}
					>
						{t(MENU_FILE_KEY)}
					</Menu.Item>
					<Menu.Item
						leftSection={<Image size={16} />}
						onClick={() => pickFiles("image/*")}
					>
						{t("input.attachPhoto")}
					</Menu.Item>
					<Menu.Item
						leftSection={<Video size={16} />}
						onClick={() => pickFiles("video/*")}
					>
						{t("input.attachVideo")}
					</Menu.Item>
					<Menu.Item
						leftSection={<Music size={16} />}
						onClick={() => pickFiles("audio/*")}
					>
						{t("input.attachAudio")}
					</Menu.Item>
					{onOpenLocationPicker !== undefined && (
						<Menu.Item
							leftSection={<MapPin size={16} />}
							onClick={onOpenLocationPicker}
						>
							{t(MENU_LOCATION_KEY)}
						</Menu.Item>
					)}
				</Menu.Dropdown>
			</Menu>
		</>
	);
}

export { AttachToolbar };
