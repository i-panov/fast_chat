import { configureApi } from "@fastchat/shared/api/runtime";
import { emitUnauthorized, replacementToken } from "../utils/authEvents.ts";

// Web host: same-origin relative URLs, token-rotation map and window events.
configureApi({
	baseUrl: "",
	onUnauthorized: emitUnauthorized,
	replacementToken,
});
