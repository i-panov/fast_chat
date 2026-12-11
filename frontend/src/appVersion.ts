// Baked build identity (see vite.config.ts `define`: the counter comes
// from frontend/VERSION, the commit from the CI build args). Import this
// module instead of touching the globals so tests can mock one place.
export const APP_VERSION: string =
	typeof __APP_VERSION__ === "string" && __APP_VERSION__ !== ""
		? __APP_VERSION__
		: "dev";

export const APP_COMMIT: string =
	typeof __APP_COMMIT__ === "string" && __APP_COMMIT__ !== ""
		? __APP_COMMIT__
		: "dev";
