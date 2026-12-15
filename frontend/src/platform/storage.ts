import type { StoragePort } from "@fastchat/shared/ports/storage";
import { getActiveAccountKey } from "../db/init.ts";
import { metaRepo } from "../db/metaRepo.ts";

export const webStorage: StoragePort = {
	meta: metaRepo,
	getActiveAccountKey,
};
