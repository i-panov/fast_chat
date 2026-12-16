import "./platform/runtime.ts";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import i18n from "./i18n.ts";
import { setWebTranslator } from "./platform/notifications.ts";
import { getRouter } from "./router.tsx";
import "./styles.css";
import "leaflet/dist/leaflet.css";

setWebTranslator((key, options) => {
	const translated: unknown = i18n.t(key, options as never);
	return typeof translated === "string" ? translated : key;
});

const router = getRouter();

const rootEl = document.getElementById("root");
if (rootEl === null) {
	throw new Error("Root element not found");
}

createRoot(rootEl).render(
	<StrictMode>
		<RouterProvider router={router} />
	</StrictMode>,
);
