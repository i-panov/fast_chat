import { useCallback, useRef, useState } from "react";
import {
	Dimensions,
	type GestureResponderEvent,
	Image,
	StyleSheet,
	View,
} from "react-native";
import {
	clampPhotoZoom,
	IDENTITY_ZOOM,
	pinchZoomTransform,
	type ZoomPoint,
	type ZoomTransform,
	zoomDistance,
	zoomMidpoint,
} from "./imageZoom.ts";

interface ZoomablePhotoProps {
	id: string;
	uri: string;
	canSwipePrev: boolean;
	canSwipeNext: boolean;
	onNavigate: (direction: -1 | 1) => void;
}

interface PinchGesture {
	kind: "pinch";
	start: ZoomTransform;
	startDistance: number;
	startMidpoint: ZoomPoint;
}

interface PanGesture {
	kind: "pan";
	lastPoint: ZoomPoint;
	transform: ZoomTransform;
}

interface SwipeGesture {
	kind: "swipe";
	startPoint: ZoomPoint;
	dx: number;
	dy: number;
}

type PhotoGesture = PinchGesture | PanGesture | SwipeGesture;

const { width: SCREEN_WIDTH, height: SCREEN_HEIGHT } = Dimensions.get("window");
const ZOOM_EPSILON = 1.01;
const SWIPE_THRESHOLD = 60;

function touchesOf(event: GestureResponderEvent): ZoomPoint[] {
	return event.nativeEvent.touches.map((touch) => ({
		x: touch.pageX,
		y: touch.pageY,
	}));
}

export function ZoomablePhoto({
	id,
	uri,
	canSwipePrev,
	canSwipeNext,
	onNavigate,
}: ZoomablePhotoProps) {
	const [transform, setTransform] = useState<ZoomTransform>(IDENTITY_ZOOM);
	const [swipeOffset, setSwipeOffset] = useState(0);
	const transformRef = useRef<ZoomTransform>(IDENTITY_ZOOM);
	const swipeOffsetRef = useRef(0);
	const gestureRef = useRef<PhotoGesture | null>(null);

	const applyTransform = useCallback((next: ZoomTransform) => {
		transformRef.current = next;
		setTransform(next);
	}, []);

	const applySwipeOffset = useCallback((next: number) => {
		swipeOffsetRef.current = next;
		setSwipeOffset(next);
	}, []);

	const beginPinch = (first: ZoomPoint, second: ZoomPoint): PinchGesture => ({
		kind: "pinch",
		start: transformRef.current,
		startDistance: Math.max(zoomDistance(first, second), 1),
		startMidpoint: zoomMidpoint(first, second),
	});

	const handleTouches = (event: GestureResponderEvent) => {
		const points = touchesOf(event);
		const [first, second] = points;
		if (first !== undefined && second !== undefined) {
			if (swipeOffsetRef.current !== 0) applySwipeOffset(0);
			const activeGesture = gestureRef.current;
			const gesture =
				activeGesture?.kind === "pinch"
					? activeGesture
					: beginPinch(first, second);
			gestureRef.current = gesture;
			applyTransform(
				pinchZoomTransform({
					start: gesture.start,
					startDistance: gesture.startDistance,
					startMidpoint: gesture.startMidpoint,
					first,
					second,
					width: SCREEN_WIDTH,
					height: SCREEN_HEIGHT,
				}),
			);
			return;
		}

		if (first === undefined) return;
		if (transformRef.current.scale > ZOOM_EPSILON) {
			if (swipeOffsetRef.current !== 0) applySwipeOffset(0);
			const gesture = gestureRef.current;
			if (gesture?.kind !== "pan") {
				gestureRef.current = {
					kind: "pan",
					lastPoint: first,
					transform: transformRef.current,
				};
				return;
			}
			const next = clampPhotoZoom(
				{
					scale: gesture.transform.scale,
					x: gesture.transform.x + first.x - gesture.lastPoint.x,
					y: gesture.transform.y + first.y - gesture.lastPoint.y,
				},
				SCREEN_WIDTH,
				SCREEN_HEIGHT,
			);
			gestureRef.current = { kind: "pan", lastPoint: first, transform: next };
			applyTransform(next);
			return;
		}

		let gesture = gestureRef.current;
		if (gesture?.kind !== "swipe") {
			gesture = { kind: "swipe", startPoint: first, dx: 0, dy: 0 };
			gestureRef.current = gesture;
			return;
		}
		const dx = first.x - gesture.startPoint.x;
		const dy = first.y - gesture.startPoint.y;
		gestureRef.current = { ...gesture, dx, dy };
		const horizontalDx = Math.abs(dx) >= Math.abs(dy) ? dx : 0;
		const resisted =
			(horizontalDx < 0 && !canSwipeNext) || (horizontalDx > 0 && !canSwipePrev)
				? horizontalDx * 0.25
				: horizontalDx;
		applySwipeOffset(resisted);
	};

	const finishGesture = () => {
		const gesture = gestureRef.current;
		gestureRef.current = null;
		if (gesture?.kind === "swipe") {
			const { dx, dy } = gesture;
			if (Math.abs(dx) > SWIPE_THRESHOLD && Math.abs(dx) > Math.abs(dy)) {
				if (dx < 0 && canSwipeNext) {
					applySwipeOffset(0);
					onNavigate(1);
					return;
				}
				if (dx > 0 && canSwipePrev) {
					applySwipeOffset(0);
					onNavigate(-1);
					return;
				}
			}
			applySwipeOffset(0);
		}
		if (transformRef.current.scale <= ZOOM_EPSILON) {
			applyTransform(IDENTITY_ZOOM);
		}
	};

	const handleTouchEnd = (event: GestureResponderEvent) => {
		if (touchesOf(event).length > 0) {
			handleTouches(event);
			return;
		}
		finishGesture();
	};

	return (
		<View
			testID={`lightbox-photo-${id}`}
			style={styles.stage}
			onStartShouldSetResponderCapture={() => true}
			onMoveShouldSetResponderCapture={() => true}
			onStartShouldSetResponder={() => true}
			onMoveShouldSetResponder={() => true}
			onResponderGrant={handleTouches}
			onResponderMove={handleTouches}
			onResponderEnd={handleTouchEnd}
			onResponderRelease={finishGesture}
			onResponderTerminate={finishGesture}
			onResponderTerminationRequest={() => false}
		>
			<Image
				testID={`lightbox-photo-image-${id}`}
				source={{ uri }}
				style={[
					styles.image,
					{
						transform: [
							{ translateX: transform.x + swipeOffset },
							{ translateY: transform.y },
							{ scale: transform.scale },
						],
					},
				]}
				resizeMode="contain"
			/>
		</View>
	);
}

const styles = StyleSheet.create({
	stage: {
		flex: 1,
		width: "100%",
		alignItems: "center",
		justifyContent: "center",
		overflow: "hidden",
	},
	image: { width: "100%", height: "80%" },
});
