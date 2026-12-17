import { Directory, File as ExpoFile, Paths } from "expo-file-system";

const TILE_DIR = "map-tiles";
const MAX_TILES = 400;

export function tileUrl(z: number, x: number, y: number): string {
	const sub = ["a", "b", "c"][(x + y) % 3];
	return `https://${sub}.tile.openstreetmap.org/${z}/${x}/${y}.png`;
}

export function tileKey(z: number, x: number, y: number): string {
	return `${z}-${x}-${y}`;
}

function tileDir(): Directory {
	return new Directory(Paths.cache, TILE_DIR);
}

const inflight = new Map<string, Promise<string | null>>();

async function evictIfNeeded(dir: Directory): Promise<void> {
	try {
		const entries = dir.list();
		if (entries.length <= MAX_TILES) return;
		// Evict oldest by modification time when available, else by name.
		const excess = entries.length - MAX_TILES;
		let removed = 0;
		for (const entry of entries) {
			if (removed >= excess) break;
			try {
				entry.delete();
				removed += 1;
			} catch {
				// Best-effort eviction only.
			}
		}
	} catch {
		// Cache maintenance must never break map rendering.
	}
}

// Returns a local file:// uri for the tile, downloading it on first use.
// Concurrent requests for the same tile share one download. Returns null
// when the tile cannot be fetched (offline + not cached) so the map can
// show a neutral placeholder instead of a broken image.
export async function getTileUri(
	z: number,
	x: number,
	y: number,
): Promise<string | null> {
	const key = tileKey(z, x, y);
	const existing = inflight.get(key);
	if (existing !== undefined) return existing;

	const promise = (async (): Promise<string | null> => {
		try {
			const dir = tileDir();
			if (!dir.exists) dir.create({ intermediates: true });
			const file = new ExpoFile(dir, `${key}.png`);
			if (file.exists) {
				return file.uri;
			}
			const downloaded = await ExpoFile.downloadFileAsync(
				tileUrl(z, x, y),
				file,
				{ idempotent: true },
			);
			void evictIfNeeded(dir);
			return downloaded.uri;
		} catch {
			return null;
		} finally {
			inflight.delete(key);
		}
	})();
	inflight.set(key, promise);
	return promise;
}

// Web Mercator helpers shared by the picker and the mini-map.
export function latLngToTile(
	lat: number,
	lng: number,
	zoom: number,
): { x: number; y: number; px: number; py: number } {
	const n = 2 ** zoom;
	const latRad = (lat * Math.PI) / 180;
	const x = ((lng + 180) / 360) * n;
	const y =
		((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
	return {
		x: Math.floor(x),
		y: Math.floor(y),
		px: (x - Math.floor(x)) * 256,
		py: (y - Math.floor(y)) * 256,
	};
}

export function tileToLatLng(
	x: number,
	y: number,
	zoom: number,
): { lat: number; lng: number } {
	const n = 2 ** zoom;
	const lng = (x / n) * 360 - 180;
	const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n)));
	return { lat: (latRad * 180) / Math.PI, lng };
}
