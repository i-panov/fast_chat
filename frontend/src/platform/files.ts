import type { FilesPort } from "@fastchat/shared/ports/platform";

export const webFiles: FilesPort = {
	createFile(blob, name, mimeType) {
		return new File([blob], name, { type: mimeType });
	},
};
