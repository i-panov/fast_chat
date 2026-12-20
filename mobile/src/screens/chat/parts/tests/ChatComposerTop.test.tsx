import { describe, expect, it, vi } from "vitest";
import {
	findAllByText,
	pressByTestId,
	renderScreen,
} from "../../../../test/renderScreen.tsx";
import { ChatComposer } from "../../ChatComposer.tsx";

describe("ChatComposer editing attachments", () => {
	it("shows existing files and location and lets the user remove them", async () => {
		const onRemoveEditingFile = vi.fn();
		const onRemoveEditingLocation = vi.fn();
		const rendered = await renderScreen(
			<ChatComposer
				text="caption"
				onChangeText={vi.fn()}
				onSend={vi.fn()}
				sending={false}
				placeholder="msg"
				editing
				onCancelEdit={vi.fn()}
				replyTo={null}
				onCancelReply={vi.fn()}
				editingFiles={[
					{
						id: "f1",
						originalName: "report.pdf",
						fileType: "file",
						mimeType: "application/pdf",
						size: 100,
						url: "/api/files/f1",
					},
				]}
				editingLocation={{ lat: 1, lng: 2 }}
				onRemoveEditingFile={onRemoveEditingFile}
				onRemoveEditingLocation={onRemoveEditingLocation}
				canSend
			/>,
		);
		try {
			expect(
				findAllByText(rendered.container, "report.pdf").length,
			).toBeGreaterThan(0);
			await pressByTestId(rendered.container, "editing-file-remove-f1");
			expect(onRemoveEditingFile).toHaveBeenCalledWith("f1");
			await pressByTestId(rendered.container, "editing-location-remove");
			expect(onRemoveEditingLocation).toHaveBeenCalledTimes(1);
		} finally {
			await rendered.unmount();
		}
	});
});
