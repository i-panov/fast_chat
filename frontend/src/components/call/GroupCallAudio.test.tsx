import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { GroupCallAudio } from "./GroupCallAudio.tsx";

function participant(
	identity: string,
	isLocal: boolean,
	audioTrack?: {
		attach: (element: HTMLMediaElement) => unknown;
		detach: () => unknown;
	},
) {
	return {
		identity,
		isLocal,
		getTrackPublication: (source: string) =>
			source === "microphone" && audioTrack !== undefined
				? { audioTrack }
				: undefined,
	};
}

describe("GroupCallAudio", () => {
	it("attaches remote microphones and skips the local one", () => {
		const attach = vi.fn();
		const detach = vi.fn();
		const track = { attach, detach };
		const { container } = render(
			<GroupCallAudio
				participants={
					[
						participant("me", true, track),
						participant("bob", false, track),
					] as never
				}
			/>,
		);

		const players = container.querySelectorAll("audio");

		expect(players).toHaveLength(1);
		expect(attach).toHaveBeenCalledWith(players[0]);
	});

	it("keeps a participant without a microphone silent", () => {
		const { container } = render(
			<GroupCallAudio participants={[participant("bob", false)] as never} />,
		);

		expect(container.querySelectorAll("audio")).toHaveLength(1);
	});
});
