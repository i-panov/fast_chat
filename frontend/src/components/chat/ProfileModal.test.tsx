import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProfileModal } from "./ProfileModal.tsx";

vi.mock("@fastchat/shared/api", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@fastchat/shared/api")>();

	return {
		...actual,
		uploadFile: vi.fn(),
		uploadUserAvatar: vi.fn(),
		updateProfile: vi.fn(),
	};
});

vi.mock("../../hooks/useFileUrl.ts", () => ({
	useFileUrl: () => ({ blobUrl: null, loading: false, error: null }),
}));

const updateAccountUser = vi.fn();
vi.mock("../../hooks/useAuth.tsx", () => ({
	useAuth: () => ({ updateAccountUser }),
}));

const { uploadFile, uploadUserAvatar, updateProfile } = await import(
	"@fastchat/shared/api"
);

const SAVE_LABEL_RE = /profile\.save|^Save$|^Сохранить$/;

function fileInput(): HTMLInputElement {
	// biome-ignore lint/security/noSecrets: a DOM selector, not a secret.
	const input = document.querySelector('input[type="file"]');
	if (!(input instanceof HTMLInputElement)) throw new Error("no file input");

	return input;
}

function buttonByText(pattern: RegExp): HTMLButtonElement {
	const btn = [...document.querySelectorAll("button")].find((b) =>
		pattern.test((b.textContent ?? "").trim()),
	);
	if (!(btn instanceof HTMLButtonElement)) {
		throw new Error(`no button matching ${pattern}`);
	}

	return btn;
}

function renderModal(props: Partial<Parameters<typeof ProfileModal>[0]> = {}) {
	return render(
		<MantineProvider>
			<ProfileModal
				open
				onClose={() => {}}
				token="tok"
				user={{ id: "a:test", nick: "alice" }}
				{...props}
			/>
		</MantineProvider>,
	);
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("ProfileModal", () => {
	it("uploads an avatar and updates the account", async () => {
		vi.mocked(uploadFile).mockResolvedValue({ file: { id: "f1" } } as never);
		vi.mocked(uploadUserAvatar).mockResolvedValue({
			user: {
				id: "a:test",
				nick: "alice",
				online: true,
				avatarUrl: "/api/files/f1",
			},
		});

		renderModal();

		const file = new File(["x"], "a.png", { type: "image/png" });
		fireEvent.change(fileInput(), { target: { files: [file] } });

		await waitFor(() => {
			expect(uploadFile).toHaveBeenCalledWith("tok", file);
			expect(uploadUserAvatar).toHaveBeenCalledWith("tok", "f1");
			expect(updateAccountUser).toHaveBeenCalledWith({
				id: "a:test",
				nick: "alice",
				avatarUrl: "/api/files/f1",
			});
		});
	});

	it("rejects a non-image file before uploading it", async () => {
		renderModal();

		const file = new File(["x"], "notes.txt", { type: "text/plain" });
		fireEvent.change(fileInput(), { target: { files: [file] } });

		expect(await screen.findByRole("alert")).toBeTruthy();
		expect(uploadFile).not.toHaveBeenCalled();
	});

	it("rejects an oversized avatar before uploading it", async () => {
		renderModal();

		const file = new File(["x"], "big.png", { type: "image/png" });
		Object.defineProperty(file, "size", { value: 6 * 1024 * 1024 });
		fireEvent.change(fileInput(), { target: { files: [file] } });

		expect(await screen.findByRole("alert")).toBeTruthy();
		expect(uploadFile).not.toHaveBeenCalled();
	});

	it("shows a localized error when the server rejects the avatar", async () => {
		vi.mocked(uploadFile).mockRejectedValue(new Error("http 413"));
		renderModal();

		const file = new File(["x"], "a.png", { type: "image/png" });
		fireEvent.change(fileInput(), { target: { files: [file] } });

		expect(await screen.findByRole("alert")).toBeTruthy();
	});

	it("saves the display name and updates the account", async () => {
		vi.mocked(updateProfile).mockResolvedValue({
			user: {
				id: "a:test",
				nick: "alice",
				displayName: "Alice A.",
				online: true,
			},
		});
		renderModal();

		fireEvent.change(screen.getByRole("textbox"), {
			target: { value: "  Alice A.  " },
		});
		fireEvent.click(buttonByText(SAVE_LABEL_RE));

		await waitFor(() => {
			expect(updateProfile).toHaveBeenCalledWith("tok", "Alice A.");
			expect(updateAccountUser).toHaveBeenCalledWith({
				id: "a:test",
				nick: "Alice A.",
			});
		});
	});

	it("rejects an empty display name before calling the server", async () => {
		renderModal();

		fireEvent.change(screen.getByRole("textbox"), {
			target: { value: "   " },
		});
		fireEvent.click(buttonByText(SAVE_LABEL_RE));

		expect(await screen.findByRole("alert")).toBeTruthy();
		expect(updateProfile).not.toHaveBeenCalled();
	});

	it("shows a localized error when the server rejects the display name", async () => {
		vi.mocked(updateProfile).mockRejectedValue(new Error("http 400"));
		renderModal();

		fireEvent.change(screen.getByRole("textbox"), {
			target: { value: "Alice A." },
		});
		fireEvent.click(buttonByText(SAVE_LABEL_RE));

		expect(await screen.findByRole("alert")).toBeTruthy();
	});

	// The server counts runes: 33 emoji are 66 UTF-16 code units, which a
	// .length check rejected even though the server accepts the name.
	it("counts the display name in code points, not UTF-16 units", async () => {
		const emoji = "🙂".repeat(33);
		vi.mocked(updateProfile).mockResolvedValue({
			user: { id: "a:test", nick: emoji, displayName: emoji, online: true },
		});
		renderModal();

		fireEvent.change(screen.getByRole("textbox"), { target: { value: emoji } });
		fireEvent.click(buttonByText(SAVE_LABEL_RE));

		await waitFor(() => {
			expect(updateProfile).toHaveBeenCalledWith("tok", emoji);
		});
	});

	it("rejects a display name over 64 code points", async () => {
		const tooLong = "🙂".repeat(65);
		renderModal();

		fireEvent.change(screen.getByRole("textbox"), {
			target: { value: tooLong },
		});
		fireEvent.click(buttonByText(SAVE_LABEL_RE));

		expect(await screen.findByRole("alert")).toBeTruthy();
		expect(updateProfile).not.toHaveBeenCalled();
	});

	it("drops control characters while typing", async () => {
		vi.mocked(updateProfile).mockResolvedValue({
			user: { id: "a:test", nick: "Alice", displayName: "Alice", online: true },
		});
		renderModal();

		const input = screen.getByRole("textbox");
		// Built from code points: a literal bidi override in the source would
		// trip the secret scanner and is invisible in review.
		const lineFeed = String.fromCodePoint(0x0a);
		const rtlOverride = String.fromCodePoint(0x202e);
		fireEvent.change(input, {
			target: { value: `Ali${lineFeed}ce${rtlOverride}` },
		});

		expect(screen.getByRole<HTMLInputElement>("textbox").value).toBe("Alice");
		fireEvent.click(buttonByText(SAVE_LABEL_RE));

		await waitFor(() => {
			expect(updateProfile).toHaveBeenCalledWith("tok", "Alice");
		});
	});

	it("drops the abandoned draft when the modal closes", () => {
		const { rerender } = renderModal();

		fireEvent.change(screen.getByRole("textbox"), {
			target: { value: "Abandoned" },
		});

		const closed = (open: boolean) => (
			<MantineProvider>
				<ProfileModal
					open={open}
					onClose={() => {}}
					token="tok"
					user={{ id: "a:test", nick: "alice" }}
				/>
			</MantineProvider>
		);
		rerender(closed(false));
		rerender(closed(true));

		expect(screen.getByRole<HTMLInputElement>("textbox").value).toBe("alice");
	});
});
