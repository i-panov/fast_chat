// The key-rotation operations live in focused modules; this module only
// re-exports the public surface so existing importers keep working.

export { rotateEncryptionKey } from "./keyRotationEncryption.ts";
export { ensureAccountKeys } from "./keyRotationEnsure.ts";
export {
	createNewKey,
	discardRecoveryAndGenerate,
} from "./keyRotationRecovery.ts";
export { rotateSigningKey } from "./keyRotationSigning.ts";
