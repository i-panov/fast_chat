export async function setStringAsync(_text: string): Promise<boolean> {
	return true;
}

export async function getStringAsync(): Promise<string> {
	return "";
}

export async function setImageAsync(_base64: string): Promise<void> {}

export async function hasImageAsync(): Promise<boolean> {
	return false;
}
