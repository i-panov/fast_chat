import { useEffect, useState } from "react";
import { subscribeIdentityTrust } from "../e2ee/identityTrust.ts";

// useIdentityTrustRevision bumps when a peer identity is confirmed in this tab
// or in another tab of the same account. Decryption caches include it in their
// revision signature so messages rejected before the confirmation are retried.
export function useIdentityTrustRevision(): number {
	const [revision, setRevision] = useState(0);

	useEffect(
		() => subscribeIdentityTrust(() => setRevision((value) => value + 1)),
		[],
	);

	return revision;
}
