import { Ionicons } from "@expo/vector-icons";
import type { Location as GeoLocation } from "@fastchat/shared/types/api";
import { useCallback, useEffect, useRef, useState } from "react";
import {
	Image,
	PanResponder,
	Pressable,
	StyleSheet,
	Text,
	View,
} from "react-native";
import {
	getTileUri,
	latLngToTile,
	tileToLatLng,
} from "../../platform/tileCache.ts";

interface OsmMapProps {
	center: GeoLocation;
	zoom?: number;
	interactive?: boolean;
	onPick?: (loc: GeoLocation) => void;
	height?: number;
}

const TILE = 256;

function clampZoom(z: number): number {
	return Math.max(10, Math.min(18, z));
}

// Minimal OSM viewer: 3x3 tile mosaic around the center, drag to pan,
// tap sets the point, +/- buttons zoom. Deliberately no routing/search —
// location sending only needs pick-a-point, mirroring the web Leaflet map.
export function OsmMap({
	center,
	zoom: initialZoom = 13,
	interactive = true,
	onPick,
	height = 280,
}: OsmMapProps) {
	const [zoom, setZoom] = useState(clampZoom(initialZoom));
	const [offset, setOffset] = useState({ x: 0, y: 0 });
	const [tiles, setTiles] = useState<Map<string, string | null>>(new Map());
	const dragStart = useRef<{
		x: number;
		y: number;
		ox: number;
		oy: number;
	} | null>(null);

	const centerTile = latLngToTile(center.lat, center.lng, zoom);

	const loadTiles = useCallback(async () => {
		const keys: Array<{ z: number; x: number; y: number }> = [];
		for (let dy = -1; dy <= 1; dy += 1) {
			for (let dx = -1; dx <= 1; dx += 1) {
				keys.push({ z: zoom, x: centerTile.x + dx, y: centerTile.y + dy });
			}
		}
		const results = await Promise.all(
			keys.map(async (k) => [k, await getTileUri(k.z, k.x, k.y)] as const),
		);
		setTiles(new Map(results.map(([k, uri]) => [`${k.z}-${k.x}-${k.y}`, uri])));
	}, [centerTile.x, centerTile.y, zoom]);

	useEffect(() => {
		void loadTiles();
	}, [loadTiles]);

	const panResponder = useRef(
		PanResponder.create({
			onStartShouldSetPanResponder: () => interactive,
			onMoveShouldSetPanResponder: () => interactive,
			onPanResponderGrant: (event) => {
				dragStart.current = {
					x: event.nativeEvent.pageX,
					y: event.nativeEvent.pageY,
					ox: offset.x,
					oy: offset.y,
				};
			},
			onPanResponderMove: (event) => {
				const start = dragStart.current;
				if (start === null) return;
				setOffset({
					x: start.ox + (event.nativeEvent.pageX - start.x),
					y: start.oy + (event.nativeEvent.pageY - start.y),
				});
			},
			onPanResponderRelease: (event) => {
				const start = dragStart.current;
				dragStart.current = null;
				if (start === null || onPick === undefined) return;
				const moved =
					Math.abs(event.nativeEvent.pageX - start.x) +
					Math.abs(event.nativeEvent.pageY - start.y);
				if (moved < 6) {
					// Treat as tap: convert center+offset delta to coords.
					const tileX = centerTile.x + offset.x / TILE;
					const tileY = centerTile.y + offset.y / TILE;
					onPick(tileToLatLng(tileX, tileY, zoom));
				}
			},
		}),
	).current;

	// Re-create responder when offset/zoom change so closures stay fresh.
	const responder = PanResponder.create({
		onStartShouldSetPanResponder: () => interactive,
		onMoveShouldSetPanResponder: () => interactive,
		onPanResponderGrant: (event) => {
			dragStart.current = {
				x: event.nativeEvent.pageX,
				y: event.nativeEvent.pageY,
				ox: offset.x,
				oy: offset.y,
			};
		},
		onPanResponderMove: (event) => {
			const start = dragStart.current;
			if (start === null) return;
			setOffset({
				x: start.ox + (event.nativeEvent.pageX - start.x),
				y: start.oy + (event.nativeEvent.pageY - start.y),
			});
		},
		onPanResponderRelease: (event) => {
			const start = dragStart.current;
			dragStart.current = null;
			if (start === null || onPick === undefined) return;
			const moved =
				Math.abs(event.nativeEvent.pageX - start.x) +
				Math.abs(event.nativeEvent.pageY - start.y);
			if (moved < 6) {
				onPick(
					tileToLatLng(
						centerTile.x + offset.x / TILE,
						centerTile.y + offset.y / TILE,
						zoom,
					),
				);
			}
		},
	});
	void panResponder;

	const mosaic: Array<{ key: string; uri: string | null }> = [];
	for (let dy = -1; dy <= 1; dy += 1) {
		for (let dx = -1; dx <= 1; dx += 1) {
			const key = `${zoom}-${centerTile.x + dx}-${centerTile.y + dy}`;
			mosaic.push({ key, uri: tiles.get(key) ?? null });
		}
	}

	return (
		<View style={[styles.wrap, { height }]} {...responder.panHandlers}>
			<View
				style={[
					styles.mosaic,
					{
						transform: [
							{ translateX: -TILE / 2 - centerTile.px + offset.x },
							{ translateY: -TILE / 2 - centerTile.py + offset.y },
						],
					},
				]}
			>
				{mosaic.map((tile) =>
					tile.uri !== null ? (
						<Image
							key={tile.key}
							source={{ uri: tile.uri }}
							style={styles.tile}
							resizeMode="cover"
						/>
					) : (
						<View key={tile.key} style={[styles.tile, styles.tileEmpty]} />
					),
				)}
			</View>
			<View style={styles.marker} pointerEvents="none">
				<Ionicons name="location" size={26} color="#e03131" />
			</View>
			{interactive ? (
				<View style={styles.zoomRow}>
					<Pressable
						style={styles.zoomButton}
						onPress={() => {
							setZoom((z) => clampZoom(z + 1));
							setOffset({ x: 0, y: 0 });
						}}
					>
						<Text style={styles.zoomText}>+</Text>
					</Pressable>
					<Pressable
						style={styles.zoomButton}
						onPress={() => {
							setZoom((z) => clampZoom(z - 1));
							setOffset({ x: 0, y: 0 });
						}}
					>
						<Text style={styles.zoomText}>−</Text>
					</Pressable>
				</View>
			) : null}
			<Text style={styles.attribution}>© OpenStreetMap contributors</Text>
		</View>
	);
}

export function OsmMiniMap({ location }: { location: GeoLocation }) {
	return (
		<OsmMap center={location} zoom={14} interactive={false} height={140} />
	);
}

const styles = StyleSheet.create({
	wrap: {
		overflow: "hidden",
		borderRadius: 12,
		backgroundColor: "#1a1d24",
		position: "relative",
	},
	mosaic: {
		position: "absolute",
		left: "50%",
		top: "50%",
		width: TILE * 3,
		height: TILE * 3,
		flexDirection: "row",
		flexWrap: "wrap",
	},
	tile: { width: TILE, height: TILE },
	tileEmpty: { backgroundColor: "#232936" },
	marker: {
		position: "absolute",
		left: 0,
		right: 0,
		top: 0,
		bottom: 0,
		alignItems: "center",
		justifyContent: "center",
	},
	zoomRow: { position: "absolute", right: 10, top: 10, gap: 6 },
	zoomButton: {
		backgroundColor: "rgba(15,17,21,0.85)",
		borderRadius: 8,
		width: 36,
		height: 36,
		alignItems: "center",
		justifyContent: "center",
	},
	zoomText: { color: "#f4f6fb", fontSize: 20, fontWeight: "700" },
	attribution: {
		position: "absolute",
		left: 8,
		bottom: 6,
		color: "#9aa5b8",
		fontSize: 10,
	},
});
