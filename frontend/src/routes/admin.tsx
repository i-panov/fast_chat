import { createFileRoute, redirect } from "@tanstack/react-router";
import i18n from "../i18n.ts";
import { AdminPage } from "../pages/AdminPage.tsx";
import { readActiveToken } from "../utils/activeToken.ts";

// Admin-only strings live outside the main locale bundle and are fetched with
// the /admin route chunk, so regular chat clients never download them.
async function loadAdminTranslations(): Promise<void> {
	const [en, ru] = await Promise.all([
		import("../locales/admin-en.json"),
		import("../locales/admin-ru.json"),
	]);
	i18n.addResourceBundle("en", "translation", en.default, true, true);
	i18n.addResourceBundle("ru", "translation", ru.default, true, true);
}

export const Route = createFileRoute("/admin")({
	beforeLoad: () => {
		if (readActiveToken() === null) {
			// TanStack Router requires throwing a redirect() object; this
			// is framework control flow, not an application error.
			// eslint-disable-next-line @typescript-eslint/only-throw-error
			throw redirect({ to: "/login", search: { add: undefined } });
		}
	},
	loader: loadAdminTranslations,
	component: AdminPage,
});
