export const documentDirectory = "file:///tmp/";
export const cacheDirectory = "file:///tmp/cache/";
export async function getInfoAsync(): Promise<{
	exists: boolean;
	size?: number;
}> {
	return { exists: false };
}
export async function readAsStringAsync(): Promise<string> {
	return "";
}
export async function writeAsStringAsync(): Promise<void> {}
export async function deleteAsync(): Promise<void> {}
export async function makeDirectoryAsync(): Promise<void> {}
export const FileSystem = {
	documentDirectory,
	cacheDirectory,
	getInfoAsync,
	readAsStringAsync,
	writeAsStringAsync,
	deleteAsync,
	makeDirectoryAsync,
};
export default FileSystem;
