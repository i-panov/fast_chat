// Web-only staged attachment shape: File and object-URL preview live in the UI.
export interface PendingFile {
	id: string;
	file: File;
	blobUrl: string;
	originalName: string;
	size: number;
	mimeType: string;
	fileType: "photo" | "video" | "audio" | "file";
	// encrypted defaults to true. For large files the user may opt out of
	// encryption (faster upload, less CPU). When false, the file is uploaded
	// as-is and the server deduplicates by its own content hash.
	encrypted?: boolean;
}
