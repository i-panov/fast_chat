import { describe, expect, it } from "vitest";
import { renderScreen } from "../../../test/renderScreen.tsx";
import { VideoAttachment } from "./VideoAttachment.tsx";

function findView(container: unknown): Record<string, unknown> | null {
	const node = container as {
		type?: unknown;
		props?: Record<string, unknown>;
		children?: unknown[];
	} & Record<string, unknown>;
	if (node !== null && typeof node === "object") {
		if (node.type === "VideoView") return node.props ?? {};
		for (const child of node.children ?? []) {
			const found = findView(child);
			if (found !== null) return found;
		}
	}
	return null;
}

describe("VideoAttachment", () => {
	it("plays the local file through VideoView with controls", async () => {
		const rendered = await renderScreen(
			<VideoAttachment uri="file:///cache/movie.mp4" />,
		);
		try {
			const props = findView(rendered.container);
			expect(props).not.toBeNull();
			expect(props?.contentFit).toBe("contain");
			expect(props?.nativeControls).toBe(true);
			expect(props?.player).toBeDefined();
		} finally {
			await rendered.unmount();
		}
	});
});
