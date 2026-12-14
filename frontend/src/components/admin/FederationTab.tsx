import {
	Alert,
	Badge,
	Button,
	Group,
	Loader,
	Select,
	Stack,
	Table,
	Text,
	TextInput,
	Title,
} from "@mantine/core";
import type { TFunction } from "i18next";
import { useEffect, useState } from "react";
import {
	adminDeletePeerKey,
	adminGetFederationPolicy,
	adminListFederationPeers,
	adminListPeerKeys,
	adminRotatePeerKey,
	adminSetFederationPolicy,
	type FederationPolicy,
	type PeerKey,
} from "../../api.ts";
import { errorKey } from "./shared.tsx";

export function FederationTab({ token, t }: { token: string; t: TFunction }) {
	const [peers, setPeers] = useState<string[]>([]);
	const [policy, setPolicy] = useState<FederationPolicy | null>(null);
	const [keys, setKeys] = useState<PeerKey[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);

	const reload = () => {
		setLoading(true);
		setError(null);
		Promise.all([
			adminListFederationPeers(token),
			adminGetFederationPolicy(token),
			adminListPeerKeys(token),
		])
			.then(([peersResult, policyResult, keysResult]) => {
				setPeers(peersResult.peers);
				setPolicy(policyResult.policy);
				setKeys(keysResult.keys);
			})
			.catch((err: unknown) => setError(t(errorKey(err))))
			.finally(() => setLoading(false));
	};

	// biome-ignore lint/correctness/useExhaustiveDependencies: reload closes over t and must re-run only when the token changes.
	useEffect(reload, [token]);

	return (
		<Stack gap="lg">
			{error !== null && <Alert color="red">{error}</Alert>}
			{notice !== null && <Alert color="teal">{notice}</Alert>}
			{loading ? (
				<Loader size="sm" />
			) : (
				<>
					<Stack gap="sm">
						<Title order={4}>{t("admin.federationPolicy")}</Title>
						{policy !== null && (
							<>
								<Select
									label={t("admin.federationMode")}
									data={[
										{ value: "open", label: t("admin.federationOpen") },
										{
											value: "allowlist",
											label: t("admin.federationAllowlist"),
										},
										{
											value: "blocklist",
											label: t("admin.federationBlocklist"),
										},
									]}
									value={policy.mode}
									onChange={(mode) => {
										if (mode === null) return;
										setPolicy({
											...policy,
											mode,
										});
									}}
								/>
								{policy.mode === "allowlist" && (
									<TextInput
										label={t("admin.federationAllowlist")}
										description={t("admin.federationAllowlistHint")}
										value={policy.allowlist}
										onChange={(event) =>
											setPolicy({
												...policy,
												allowlist: event.currentTarget.value,
											})
										}
									/>
								)}
								{policy.mode === "blocklist" && (
									<TextInput
										label={t("admin.federationBlocklist")}
										description={t("admin.federationBlocklistHint")}
										value={policy.blocklist}
										onChange={(event) =>
											setPolicy({
												...policy,
												blocklist: event.currentTarget.value,
											})
										}
									/>
								)}
								<Group>
									<Button
										loading={saving}
										onClick={() => {
											setSaving(true);
											setNotice(null);
											adminSetFederationPolicy(token, policy)
												.then(() => {
													setNotice(t("admin.federationSaved"));
													reload();
												})
												.catch((err: unknown) => setError(t(errorKey(err))))
												.finally(() => setSaving(false));
										}}
									>
										{t("admin.federationSave")}
									</Button>
								</Group>
							</>
						)}
					</Stack>

					<Stack gap="xs">
						<Title order={4}>{t("admin.federation")}</Title>
						{peers.length === 0 ? (
							<Text size="sm" c="dimmed">
								{t("admin.empty")}
							</Text>
						) : (
							<Group gap="xs">
								{peers.map((peer) => (
									<Badge key={peer} variant="light" size="lg">
										{peer}
									</Badge>
								))}
							</Group>
						)}
					</Stack>

					<Stack gap="xs">
						<Title order={4}>{t("admin.peerKeys")}</Title>
						{keys.length === 0 ? (
							<Text size="sm" c="dimmed">
								{t("admin.empty")}
							</Text>
						) : (
							<Table.ScrollContainer minWidth={480}>
								<Table striped>
									<Table.Thead>
										<Table.Tr>
											<Table.Th>{t("admin.peerKeyDomain")}</Table.Th>
											<Table.Th>{t("admin.peerKeyFingerprint")}</Table.Th>
											<Table.Th />
										</Table.Tr>
									</Table.Thead>
									<Table.Tbody>
										{keys.map((peerKey) => (
											<Table.Tr key={peerKey.domain}>
												<Table.Td>{peerKey.domain}</Table.Td>
												<Table.Td>
													<Text size="xs" ff="monospace" truncate maw={240}>
														{peerKey.publicKey
															.replace(/\s+/g, " ")
															.slice(0, 48)}
													</Text>
												</Table.Td>
												<Table.Td>
													<Group gap="xs">
														<Button
															size="xs"
															variant="default"
															onClick={() => {
																const next = window.prompt(
																	t("admin.peerKeyRotatePrompt"),
																);
																if (next === null || next.trim() === "") return;
																adminRotatePeerKey(
																	token,
																	peerKey.domain,
																	next.trim(),
																)
																	.then(reload)
																	.catch((err: unknown) =>
																		setError(t(errorKey(err))),
																	);
															}}
														>
															{t("admin.peerKeyRotate")}
														</Button>
														<Button
															size="xs"
															color="red"
															variant="light"
															onClick={() => {
																adminDeletePeerKey(token, peerKey.domain)
																	.then(reload)
																	.catch((err: unknown) =>
																		setError(t(errorKey(err))),
																	);
															}}
														>
															{t("admin.peerKeyDelete")}
														</Button>
													</Group>
												</Table.Td>
											</Table.Tr>
										))}
									</Table.Tbody>
								</Table>
							</Table.ScrollContainer>
						)}
					</Stack>
				</>
			)}
		</Stack>
	);
}
