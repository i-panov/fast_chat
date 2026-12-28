import { useSystemBack } from "../../../../app/navigation/useSystemBack.ts";
import type { useMessageSelection } from "./useMessageSelection.ts";

export function useChatLocalBack(params: {
	settingsOpen: boolean;
	onCloseSettings: () => void;
	threadOpen: boolean;
	onCloseThread: () => void;
	selection: ReturnType<typeof useMessageSelection>;
	selectedId: string | null;
	onCloseSelected: () => void;
	pinsOpen: boolean;
	onClosePins: () => void;
	infoOpen?: boolean;
	onCloseInfo?: () => void;
}): void {
	useSystemBack(true, () => {
		if (params.settingsOpen) {
			params.onCloseSettings();
			return true;
		}
		if (params.threadOpen) {
			params.onCloseThread();
			return true;
		}
		if (params.selection.selectionMode) {
			params.selection.clearSelection();
			return true;
		}
		if (params.selectedId !== null) {
			params.onCloseSelected();
			return true;
		}
		if (params.pinsOpen) {
			params.onClosePins();
			return true;
		}
		if (params.infoOpen === true) {
			params.onCloseInfo?.();
			return true;
		}
		return false;
	});
}
