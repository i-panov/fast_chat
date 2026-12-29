export interface ZoomTransform {
	scale: number;
	x: number;
	y: number;
}

export interface ZoomPoint {
	x: number;
	y: number;
}

export const IDENTITY_ZOOM: ZoomTransform = { scale: 1, x: 0, y: 0 };
export const MAX_PHOTO_ZOOM = 5;
export const MIN_PHOTO_ZOOM = 1;

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

export function zoomDistance(first: ZoomPoint, second: ZoomPoint): number {
	return Math.hypot(second.x - first.x, second.y - first.y);
}

export function zoomMidpoint(first: ZoomPoint, second: ZoomPoint): ZoomPoint {
	return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
}

export function clampPhotoZoom(
	transform: ZoomTransform,
	width: number,
	height: number,
): ZoomTransform {
	const maxX = ((transform.scale - 1) * width) / 2;
	const maxY = ((transform.scale - 1) * height) / 2;
	return {
		scale: transform.scale,
		x: clamp(transform.x, -maxX, maxX),
		y: clamp(transform.y, -maxY, maxY),
	};
}

export function pinchZoomTransform(params: {
	start: ZoomTransform;
	startDistance: number;
	startMidpoint: ZoomPoint;
	first: ZoomPoint;
	second: ZoomPoint;
	width: number;
	height: number;
}): ZoomTransform {
	const { start, startDistance, startMidpoint, first, second, width, height } =
		params;
	const currentDistance = Math.max(zoomDistance(first, second), 1);
	const scale = clamp(
		start.scale * (currentDistance / Math.max(startDistance, 1)),
		MIN_PHOTO_ZOOM,
		MAX_PHOTO_ZOOM,
	);
	const ratio = scale / start.scale;
	const centerX = width / 2;
	const centerY = height / 2;
	const currentMidpoint = zoomMidpoint(first, second);
	const relativeX = currentMidpoint.x - centerX;
	const relativeY = currentMidpoint.y - centerY;
	const startX = startMidpoint.x - centerX;
	const startY = startMidpoint.y - centerY;
	return clampPhotoZoom(
		{
			scale,
			x: relativeX - ratio * (startX - start.x),
			y: relativeY - ratio * (startY - start.y),
		},
		width,
		height,
	);
}
