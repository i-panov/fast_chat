export function requireOptionalNativeModule<T = unknown>(
	_name: string,
): T | null {
	return null;
}
export function requireNativeModule<T = unknown>(_name: string): T {
	throw new Error("native module not available in tests");
}
export class NativeModule {}
export const Platform = { OS: "android" };
export const randomUUID = () => "00000000-0000-4000-8000-000000000001";
export function getRandomBytes(length: number): Uint8Array {
	return new Uint8Array(length);
}
export async function getRandomBytesAsync(length: number): Promise<Uint8Array> {
	return new Uint8Array(length);
}
export const Crypto = { randomUUID, getRandomBytes, getRandomBytesAsync };
