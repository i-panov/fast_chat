import type { Location } from "../types/api.ts";

export interface LocationPickerState {
	pendingLocation: Location | null;
	locationPickerOpen: boolean;
}

export const INITIAL_LOCATION_PICKER_STATE: LocationPickerState = {
	pendingLocation: null,
	locationPickerOpen: false,
};

export type LocationPickerAction =
	| { type: "open" }
	| { type: "setOpen"; open: boolean }
	| { type: "confirm"; location: Location }
	| { type: "clear" };

export function locationPickerReducer(
	state: LocationPickerState,
	action: LocationPickerAction,
): LocationPickerState {
	switch (action.type) {
		case "open":
			return { ...state, locationPickerOpen: true };
		case "setOpen":
			return { ...state, locationPickerOpen: action.open };
		case "confirm":
			return {
				pendingLocation: action.location,
				locationPickerOpen: false,
			};
		case "clear":
			return { ...state, pendingLocation: null };
	}
}
