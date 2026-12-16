import {
	INITIAL_LOCATION_PICKER_STATE,
	locationPickerReducer,
} from "@fastchat/shared/chat/locationPicker";
import { useCallback, useReducer } from "react";
import type { Location } from "../types/api.ts";

export interface UseLocationPickerReturn {
	pendingLocation: Location | null;
	locationPickerOpen: boolean;
	setLocationPickerOpen: (v: boolean) => void;
	openLocationPicker: () => void;
	handleLocationConfirm: (loc: Location) => void;
	clearPendingLocation: () => void;
}

export function useLocationPicker(): UseLocationPickerReturn {
	const [state, dispatch] = useReducer(
		locationPickerReducer,
		INITIAL_LOCATION_PICKER_STATE,
	);
	const setLocationPickerOpen = useCallback((open: boolean) => {
		dispatch({ type: "setOpen", open });
	}, []);
	const openLocationPicker = useCallback(() => {
		dispatch({ type: "open" });
	}, []);
	const handleLocationConfirm = useCallback((location: Location) => {
		dispatch({ type: "confirm", location });
	}, []);
	const clearPendingLocation = useCallback(() => {
		dispatch({ type: "clear" });
	}, []);

	return {
		pendingLocation: state.pendingLocation,
		locationPickerOpen: state.locationPickerOpen,
		setLocationPickerOpen,
		openLocationPicker,
		handleLocationConfirm,
		clearPendingLocation,
	};
}
