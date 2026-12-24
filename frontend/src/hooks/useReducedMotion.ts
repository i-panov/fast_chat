import { useEffect, useState } from "react";

// Returns the user's reduced-motion preference and keeps it in sync with
// the media query while the app stays open.
export function useReducedMotion(): boolean {
	const [reduced, setReduced] = useState(() => {
		if (typeof window === "undefined" || !window.matchMedia) return false;
		return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	});

	useEffect(() => {
		if (typeof window === "undefined" || !window.matchMedia) return;
		const media = window.matchMedia("(prefers-reduced-motion: reduce)");
		const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
		setReduced(media.matches);
		media.addEventListener("change", onChange);
		return () => media.removeEventListener("change", onChange);
	}, []);

	return reduced;
}
