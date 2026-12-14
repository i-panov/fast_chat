import { Button, Center, Loader, Paper, Stack, Text } from "@mantine/core";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { joinInvite, previewInvite } from "../api/chats.ts";
import type { InvitePreview } from "../types/api.ts";
import { readActiveToken } from "../utils/activeToken.ts";

export const Route = createFileRoute("/join/$token")({
	beforeLoad: () => {
		if (readActiveToken() === null) {
			// eslint-disable-next-line @typescript-eslint/only-throw-error
			throw redirect({ to: "/login", search: { add: undefined } });
		}
	},
	component: JoinPage,
});

function JoinPage() {
	// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
	const params = Route.useParams() as { token: string };
	const token = params.token;
	const { t } = useTranslation();
	const navigate = useNavigate();
	const authToken = readActiveToken() ?? "";

	const [preview, setPreview] = useState<InvitePreview | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [joining, setJoining] = useState(false);

	useEffect(() => {
		let cancelled = false;
		setLoading(true);
		previewInvite(token)
			.then((res) => {
				if (!cancelled) setPreview(res.preview);
			})
			.catch((e: unknown) => {
				if (!cancelled) setError(e instanceof Error ? e.message : String(e));
			})
			.finally(() => {
				if (!cancelled) setLoading(false);
			});
		return () => {
			cancelled = true;
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [token]);

	if (loading) {
		return (
			<Center h="100vh">
				<Loader />
			</Center>
		);
	}

	return (
		<Center h="100vh" p="md">
			<Paper withBorder p="lg" radius="md" maw={420} w="100%">
				<Stack gap="md">
					<Text fw={700} size="lg">
						{preview?.name ?? t("channel.joinTitle")}
					</Text>
					{preview?.description && (
						<Text size="sm" c="dimmed">
							{preview.description}
						</Text>
					)}
					{preview && (
						<Text size="sm" c="dimmed">
							{t("channel.subscribers", { count: preview.memberCount })}
						</Text>
					)}
					{error && (
						<Text size="sm" c="red">
							{error}
						</Text>
					)}
					<Button
						loading={joining}
						disabled={!preview}
						onClick={() => {
							void (async () => {
								setJoining(true);
								try {
									const { chat } = await joinInvite(token, authToken);
									await navigate({
										to: "/chat/$chatRef",
										params: { chatRef: chat.id },
										search: {},
									} as never);
								} catch (e: unknown) {
									setError(e instanceof Error ? e.message : String(e));
								} finally {
									setJoining(false);
								}
							})();
						}}
					>
						{t("channel.join")}
					</Button>
				</Stack>
			</Paper>
		</Center>
	);
}
