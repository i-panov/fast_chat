import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	encryptFileStream,
	type FileKey,
	generateFileKey,
} from "../../e2ee/file-crypto.ts";
import { AuthProvider } from "../../hooks/useAuth.tsx";
import type { FileInfo } from "../../types/api.ts";
import { ImageLightbox } from "./ImageLightbox.tsx";

const LOAD_FAILED = /Failed to load image|media\.loadImageFailed/;
const SCALE_RE = /scale\(([^)]+)\)/;
const createObjectURL = vi.fn((_blob: Blob): string => "blob:mock");

function seedAccount() {
	localStorage.setItem(
		"accounts",
		JSON.stringify([
			{
				token: "tok",
				user: { id: "alice:test", nick: "alice" },
				email: "a@example.com",
				expiresAt: "2027-01-01T00:00:00Z",
			},
		]),
	);
	sessionStorage.setItem("activeToken", "tok");
}

function image(id: string, name: string): FileInfo {
	return {
		id,
		mimeType: "image/png",
		size: 10,
		originalName: name,
		fileType: "photo",
		url: `https://srv/${id}`,
	};
}

function renderLightbox(props: {
	images: FileInfo[];
	startIndex?: number;
	onClose?: () => void;
	fileKeys?: Record<string, FileKey>;
}) {
	return render(
		<MantineProvider>
			<AuthProvider>
				<ImageLightbox
					images={props.images}
					startIndex={props.startIndex ?? 0}
					fileKeys={props.fileKeys}
					onClose={props.onClose ?? (() => {})}
				/>
			</AuthProvider>
		</MantineProvider>,
	);
}

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	seedAccount();
	URL.createObjectURL = createObjectURL;
	createObjectURL.mockClear();
	URL.revokeObjectURL = vi.fn();
	vi.stubGlobal(
		"fetch",
		vi.fn(() => Promise.resolve(new Response(new Blob(["pic"])))),
	);
});

describe("image lightbox", () => {
	it("renders nothing without images", () => {
		const { container } = renderLightbox({ images: [] });

		expect(container.querySelector("img")).toBeNull();
	});

	it("shows the starting image and counters", async () => {
		renderLightbox({ images: [image("a", "a.png"), image("b", "b.png")] });

		expect(await screen.findByAltText("a.png")).toBeTruthy();
		expect(screen.getByText("1 / 2")).toBeTruthy();
		vi.unstubAllGlobals();
	});

	it("navigates with buttons and keys", async () => {
		const onClose = vi.fn();
		renderLightbox({
			images: [image("a", "a.png"), image("b", "b.png")],
			onClose,
		});

		await screen.findByAltText("a.png");

		fireEvent.click(screen.getByLabelText("Next image"));
		expect(await screen.findByAltText("b.png")).toBeTruthy();
		expect(screen.getByText("2 / 2")).toBeTruthy();

		fireEvent.keyDown(document.body, { key: "ArrowLeft" });
		expect(await screen.findByAltText("a.png")).toBeTruthy();

		fireEvent.keyDown(document.body, { key: "ArrowRight" });
		expect(await screen.findByAltText("b.png")).toBeTruthy();

		fireEvent.keyDown(document.body, { key: "Escape" });
		// Both the lightbox handler and Mantine's Modal react to Escape.
		expect(onClose).toHaveBeenCalled();
		vi.unstubAllGlobals();
	});

	it("decrypts an encrypted photo instead of showing ciphertext", async () => {
		// The server stores ciphertext for an encrypted chat: the lightbox has
		// to use the key that travelled inside the message, otherwise it
		// renders a broken image (and an error once the fetch fails).
		const fileKey = await generateFileKey();
		const ciphertext = await encryptFileStream(
			new Blob(["real image"]),
			fileKey,
		);
		vi.stubGlobal(
			"fetch",
			vi.fn(() =>
				Promise.resolve(new Response(ciphertext.buffer as ArrayBuffer)),
			),
		);

		renderLightbox({
			images: [{ ...image("a", "secret.png"), hash: "h1" }],
			fileKeys: { h1: fileKey },
		});

		const img = await screen.findByAltText("secret.png");
		expect(screen.queryByText(LOAD_FAILED)).toBeNull();

		const src = img.getAttribute("src");
		expect(src).toBe("blob:mock");
		// The first URL is the fetched ciphertext; the lightbox must hand the
		// decrypted bytes to the image.
		const decrypted = createObjectURL.mock.calls.at(-1)?.[0];
		if (decrypted === undefined) throw new Error("no decrypted blob");
		expect(await decrypted.text()).toBe("real image");
		vi.unstubAllGlobals();
	});

	it("wraps around the gallery", async () => {
		renderLightbox({ images: [image("a", "a.png"), image("b", "b.png")] });

		await screen.findByAltText("a.png");
		fireEvent.click(screen.getByLabelText("Previous image"));

		expect(await screen.findByAltText("b.png")).toBeTruthy();
		vi.unstubAllGlobals();
	});

	it("closes from the corner button", async () => {
		const onClose = vi.fn();
		renderLightbox({
			images: [image("a", "a.png")],
			onClose,
		});

		await screen.findByAltText("a.png");
		fireEvent.click(screen.getByTestId("lightbox-close"));

		expect(onClose).toHaveBeenCalledTimes(1);
		vi.unstubAllGlobals();
	});

	it("pinch-zooms the image and resets on double click", async () => {
		renderLightbox({ images: [image("a", "a.png")] });

		const img = await screen.findByAltText("a.png");
		const stage = screen.getByTestId("lightbox-zoom-stage");
		fireEvent.pointerDown(stage, {
			pointerId: 1,
			pointerType: "touch",
			clientX: 100,
			clientY: 100,
		});
		fireEvent.pointerDown(stage, {
			pointerId: 2,
			pointerType: "touch",
			clientX: 200,
			clientY: 100,
		});
		fireEvent.pointerMove(stage, {
			pointerId: 2,
			pointerType: "touch",
			clientX: 300,
			clientY: 100,
		});
		const pinchedScale = Number(SCALE_RE.exec(img.style.transform)?.[1]);
		expect(pinchedScale).toBeGreaterThan(1.5);

		fireEvent.doubleClick(stage, { clientX: 100, clientY: 100 });
		expect(img.style.transform).toContain("scale(1)");
		fireEvent.doubleClick(stage, { clientX: 100, clientY: 100 });
		expect(Number(SCALE_RE.exec(img.style.transform)?.[1])).toBeGreaterThan(
			1.5,
		);
		vi.unstubAllGlobals();
	});

	it("shows an error when loading fails", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(() => Promise.reject(new Error("down"))),
		);
		renderLightbox({ images: [image("z", "z.png")] });

		await screen.findByText(LOAD_FAILED);
		vi.unstubAllGlobals();
	});
});
