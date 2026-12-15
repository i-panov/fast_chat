// Per-context id for ignoring our own cross-tab broadcasts. Not a secret:
// collisions only cost one duplicate refresh. Kept platform-neutral because
// Hermes may not expose crypto.randomUUID.
function makeTabId(): string {
	let out = "";
	for (let i = 0; i < 4; i += 1) {
		out += Math.floor(Math.random() * 0xffffffff)
			.toString(16)
			.padStart(8, "0");
	}
	return out;
}

export const KEY_TAB_ID = `${Date.now().toString(36)}-${makeTabId()}`;
