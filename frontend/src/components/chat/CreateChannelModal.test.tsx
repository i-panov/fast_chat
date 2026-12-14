import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import "../../i18n.ts";
import { CreateChannelModal } from "./CreateChannelModal.tsx";

const CREATE_RE = /Create channel|Создать канал/i;
const NAME_RE = /Channel name|Название канала/i;
const PUBLIC_RE = /Public$|Публичный/i;
const PRIVATE_RE = /Private$|Приватный/i;
const HANDLE_RE = /^Handle$|^Ник$/i;

function setup(onCreate = vi.fn().mockResolvedValue(undefined)) {
	render(
		<MantineProvider>
			<CreateChannelModal open onClose={() => {}} onCreate={onCreate} />
		</MantineProvider>,
	);

	return onCreate;
}

describe("CreateChannelModal", () => {
	it("keeps the submit button disabled until a name is entered", () => {
		setup();

		const submit = screen.getByRole("button", { name: CREATE_RE });
		expect(submit).toBeDisabled();

		fireEvent.change(screen.getByLabelText(NAME_RE), {
			target: { value: "Release notes" },
		});

		expect(submit).toBeEnabled();
	});

	it("sends a public channel with its handle", async () => {
		const onCreate = setup();

		fireEvent.change(screen.getByLabelText(NAME_RE), {
			target: { value: "Release notes" },
		});
		fireEvent.change(screen.getByLabelText(HANDLE_RE), {
			target: { value: "releases" },
		});
		fireEvent.click(screen.getByRole("button", { name: CREATE_RE }));

		await waitFor(() => {
			expect(onCreate).toHaveBeenCalledWith({
				name: "Release notes",
				description: "",
				encryptionMode: "server",
				username: "releases",
			});
		});
	});

	it("hides the handle and drops it for a private channel", async () => {
		const onCreate = setup();

		fireEvent.click(screen.getByLabelText(PRIVATE_RE));

		expect(screen.queryByLabelText(HANDLE_RE)).toBeNull();

		fireEvent.change(screen.getByLabelText(NAME_RE), {
			target: { value: "Ops alerts" },
		});
		fireEvent.click(screen.getByRole("button", { name: CREATE_RE }));

		await waitFor(() => {
			expect(onCreate).toHaveBeenCalledWith({
				name: "Ops alerts",
				description: "",
				encryptionMode: "e2ee",
				username: "",
			});
		});
	});

	it("refuses a handle the server would reject", () => {
		setup();

		fireEvent.change(screen.getByLabelText(NAME_RE), {
			target: { value: "Release notes" },
		});
		// Uppercase and a leading digit are both invalid server-side.
		fireEvent.change(screen.getByLabelText(HANDLE_RE), {
			target: { value: "1Bad handle" },
		});

		expect(screen.getByRole("button", { name: CREATE_RE })).toBeDisabled();
	});
});
