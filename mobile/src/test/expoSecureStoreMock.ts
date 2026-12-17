export async function getItemAsync(): Promise<string | null> {
	return null;
}
export async function setItemAsync(): Promise<void> {}
export async function deleteItemAsync(): Promise<void> {}
export function isAvailableAsync(): Promise<boolean> {
	return Promise.resolve(false);
}
export const SecureStore = {
	getItemAsync,
	setItemAsync,
	deleteItemAsync,
	isAvailableAsync,
};
export default SecureStore;
