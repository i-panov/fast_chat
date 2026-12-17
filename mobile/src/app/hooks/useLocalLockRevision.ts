import { onLocalLockChanged } from "@fastchat/shared/e2ee/localLock";
import { useEffect, useState } from "react";

// Screens bump this revision when the local key material is locked or
// unlocked so decrypted views recompute instead of staying stale.
export function useLocalLockRevision(): number {
	const [revision, setRevision] = useState(0);
	useEffect(
		() => onLocalLockChanged(() => setRevision((value) => value + 1)),
		[],
	);
	return revision;
}
