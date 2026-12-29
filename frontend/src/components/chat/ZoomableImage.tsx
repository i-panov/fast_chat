import {
	type MouseEvent as ReactMouseEvent,
	type PointerEvent as ReactPointerEvent,
	type RefObject,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";

export interface ZoomState {
	scale: number;
	x: number;
	y: number;
}

interface Point {
	x: number;
	y: number;
}

interface Bounds {
	center: Point;
	width: number;
	height: number;
}

interface PinchGesture {
	kind: "pinch";
	start: ZoomState;
	startDistance: number;
	startMidpoint: Point;
	center: Point;
	width: number;
	height: number;
}

interface DragGesture {
	kind: "drag";
	lastPoint: Point;
	zoom: ZoomState;
}

type Gesture = PinchGesture | DragGesture;

const MIN_SCALE = 1;
const MAX_SCALE = 5;
const DOUBLE_CLICK_SCALE = 2.5;
const ZOOM_STEP = 1.15;
const IDENTITY: ZoomState = { scale: 1, x: 0, y: 0 };
const FALLBACK_WIDTH = 1024;
const FALLBACK_HEIGHT = 768;

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

function distance(first: Point, second: Point): number {
	return Math.hypot(second.x - first.x, second.y - first.y);
}

function midpoint(first: Point, second: Point): Point {
	return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
}

function clampTranslation(
	zoom: ZoomState,
	width: number,
	height: number,
): ZoomState {
	const maxX = ((zoom.scale - 1) * width) / 2;
	const maxY = ((zoom.scale - 1) * height) / 2;
	return {
		scale: zoom.scale,
		x: clamp(zoom.x, -maxX, maxX),
		y: clamp(zoom.y, -maxY, maxY),
	};
}

/**
 * Computes the transform that keeps the content under the pinch/zoom anchor
 * stationary while scaling. Coordinates are relative to the stage center,
 * matching CSS transform-origin: center.
 */
export function anchoredZoom(
	start: ZoomState,
	anchor: Point,
	nextScale: number,
	center: Point,
	width: number,
	height: number,
): ZoomState {
	const scale = clamp(nextScale, MIN_SCALE, MAX_SCALE);
	const ratio = scale / start.scale;
	const relativeX = anchor.x - center.x;
	const relativeY = anchor.y - center.y;
	const x = relativeX - ratio * (relativeX - start.x);
	const y = relativeY - ratio * (relativeY - start.y);
	return clampTranslation({ scale, x, y }, width, height);
}

function useWheelZoom(
	stageRef: RefObject<HTMLButtonElement | null>,
	applyZoom: (next: ZoomState) => void,
	getZoom: () => ZoomState,
	getBounds: () => Bounds,
): void {
	useEffect(() => {
		const stage = stageRef.current;
		if (stage === null) return;

		function onWheel(event: WheelEvent) {
			event.preventDefault();
			const current = getZoom();
			const bounds = getBounds();
			const direction = event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP;
			applyZoom(
				anchoredZoom(
					current,
					{ x: event.clientX, y: event.clientY },
					current.scale * direction,
					bounds.center,
					bounds.width,
					bounds.height,
				),
			);
		}

		stage.addEventListener("wheel", onWheel, { passive: false });
		return () => stage.removeEventListener("wheel", onWheel);
	}, [applyZoom, getBounds, getZoom, stageRef]);
}

export function ZoomableImage({ src, alt }: { src: string; alt: string }) {
	const [zoom, setZoom] = useState<ZoomState>(IDENTITY);
	const zoomRef = useRef<ZoomState>(IDENTITY);
	const stageRef = useRef<HTMLButtonElement>(null);
	const pointersRef = useRef<Map<number, Point>>(new Map());
	const gestureRef = useRef<Gesture | null>(null);

	const applyZoom = useCallback((next: ZoomState) => {
		zoomRef.current = next;
		setZoom(next);
	}, []);

	const getBounds = useCallback((): Bounds => {
		const rect = stageRef.current?.getBoundingClientRect();
		const width =
			rect !== undefined && rect.width > 0
				? rect.width
				: window.innerWidth || FALLBACK_WIDTH;
		const height =
			rect !== undefined && rect.height > 0
				? rect.height
				: window.innerHeight || FALLBACK_HEIGHT;
		const left = rect?.left ?? 0;
		const top = rect?.top ?? 0;
		return {
			center: { x: left + width / 2, y: top + height / 2 },
			width,
			height,
		};
	}, []);

	const startPinch = useCallback(() => {
		const points = [...pointersRef.current.values()];
		if (points.length < 2) return;
		const [first, second] = points;
		if (first === undefined || second === undefined) return;
		const bounds = getBounds();
		gestureRef.current = {
			kind: "pinch",
			start: zoomRef.current,
			startDistance: Math.max(distance(first, second), 1),
			startMidpoint: midpoint(first, second),
			center: bounds.center,
			width: bounds.width,
			height: bounds.height,
		};
	}, [getBounds]);

	const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
		if (event.pointerType === "mouse" && event.button !== 0) return;
		event.currentTarget.setPointerCapture?.(event.pointerId);
		const point = { x: event.clientX, y: event.clientY };
		pointersRef.current.set(event.pointerId, point);
		if (pointersRef.current.size >= 2) {
			startPinch();
		} else if (zoomRef.current.scale > MIN_SCALE) {
			gestureRef.current = {
				kind: "drag",
				lastPoint: point,
				zoom: zoomRef.current,
			};
		}
	};

	const handlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
		if (!pointersRef.current.has(event.pointerId)) return;
		const point = { x: event.clientX, y: event.clientY };
		pointersRef.current.set(event.pointerId, point);
		const points = [...pointersRef.current.values()];

		if (points.length >= 2) {
			if (gestureRef.current?.kind !== "pinch") startPinch();
			const gesture = gestureRef.current;
			if (gesture?.kind !== "pinch") return;
			const [first, second] = points;
			if (first === undefined || second === undefined) return;
			const scale = clamp(
				gesture.start.scale * (distance(first, second) / gesture.startDistance),
				MIN_SCALE,
				MAX_SCALE,
			);
			const currentMidpoint = midpoint(first, second);
			const ratio = scale / gesture.start.scale;
			const relativeX = currentMidpoint.x - gesture.center.x;
			const relativeY = currentMidpoint.y - gesture.center.y;
			const shiftedStartX = gesture.startMidpoint.x - gesture.center.x;
			const shiftedStartY = gesture.startMidpoint.y - gesture.center.y;
			const next = clampTranslation(
				{
					scale,
					x: relativeX - ratio * (shiftedStartX - gesture.start.x),
					y: relativeY - ratio * (shiftedStartY - gesture.start.y),
				},
				gesture.width,
				gesture.height,
			);
			applyZoom(next);
			return;
		}

		if (points.length === 1 && zoomRef.current.scale > MIN_SCALE) {
			if (gestureRef.current?.kind !== "drag") {
				gestureRef.current = {
					kind: "drag",
					lastPoint: point,
					zoom: zoomRef.current,
				};
				return;
			}
			const gesture = gestureRef.current;
			const bounds = getBounds();
			const next = clampTranslation(
				{
					scale: gesture.zoom.scale,
					x: gesture.zoom.x + point.x - gesture.lastPoint.x,
					y: gesture.zoom.y + point.y - gesture.lastPoint.y,
				},
				bounds.width,
				bounds.height,
			);
			gestureRef.current = { kind: "drag", lastPoint: point, zoom: next };
			applyZoom(next);
		}
	};

	const finishPointer = (event: ReactPointerEvent<HTMLButtonElement>) => {
		pointersRef.current.delete(event.pointerId);
		const points = [...pointersRef.current.values()];
		if (points.length >= 2) {
			startPinch();
			return;
		}
		if (points.length === 1 && zoomRef.current.scale > MIN_SCALE) {
			const remaining = points[0];
			if (remaining !== undefined) {
				gestureRef.current = {
					kind: "drag",
					lastPoint: remaining,
					zoom: zoomRef.current,
				};
				return;
			}
		}
		gestureRef.current = null;
	};

	const handleDoubleClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
		const bounds = getBounds();
		const anchor = { x: event.clientX, y: event.clientY };
		applyZoom(
			anchoredZoom(
				zoomRef.current,
				anchor,
				zoomRef.current.scale > MIN_SCALE ? MIN_SCALE : DOUBLE_CLICK_SCALE,
				bounds.center,
				bounds.width,
				bounds.height,
			),
		);
	};

	const getZoom = useCallback(() => zoomRef.current, []);
	useWheelZoom(stageRef, applyZoom, getZoom, getBounds);

	return (
		<button
			ref={stageRef}
			type="button"
			aria-label={alt}
			data-testid="lightbox-zoom-stage"
			onPointerDown={handlePointerDown}
			onPointerMove={handlePointerMove}
			onPointerUp={finishPointer}
			onPointerCancel={finishPointer}
			onDoubleClick={handleDoubleClick}
			style={{
				display: "flex",
				alignItems: "center",
				justifyContent: "center",
				width: "100%",
				height: "100%",
				padding: 0,
				border: 0,
				background: "transparent",
				overflow: "hidden",
				touchAction: "none",
				cursor: zoom.scale > MIN_SCALE ? "grab" : "zoom-in",
				userSelect: "none",
			}}
		>
			<img
				src={src}
				alt={alt}
				draggable={false}
				style={{
					maxWidth: "95vw",
					maxHeight: "90vh",
					objectFit: "contain",
					transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})`,
					transformOrigin: "center",
					willChange: "transform",
					pointerEvents: "none",
				}}
			/>
		</button>
	);
}
