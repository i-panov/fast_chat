import { useCallback, useEffect, useRef, useState } from "react";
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
	active: boolean;
	onZoomChange: (id: string, zoomed: boolean) => void;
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

type PhotoGesture = PinchGesture | PanGesture;

const { width: SCREEN_WIDTH, height: SCREEN_HEIGHT } = Dimensions.get("window");
const ZOOM_EPSILON = 1.01;

function touchesOf(event: GestureResponderEvent): ZoomPoint[] {
	return event.nativeEvent.touches.map((touch) => ({
		x: touch.pageX,
		y: touch.pageY,
	}));
}

export function ZoomablePhoto({
	id,
	uri,
	active,
	onZoomChange,
}: ZoomablePhotoProps) {
	const [transform, setTransform] = useState<ZoomTransform>(IDENTITY_ZOOM);
	const transformRef = useRef<ZoomTransform>(IDENTITY_ZOOM);
	const gestureRef = useRef<PhotoGesture | null>(null);

	const applyTransform = useCallback(
		(next: ZoomTransform) => {
			transformRef.current = next;
			setTransform(next);
			onZoomChange(id, next.scale > ZOOM_EPSILON);
		},
		[id, onZoomChange],
	);

	useEffect(() => {
		if (active) return;
		transformRef.current = IDENTITY_ZOOM;
		setTransform(IDENTITY_ZOOM);
		gestureRef.current = null;
		onZoomChange(id, false);
	}, [active, id, onZoomChange]);

	const beginPinch = useCallback((points: ZoomPoint[]): PinchGesture | null => {
		const [first, second] = points;
		if (first === undefined || second === undefined) return null;
		return {
			kind: "pinch",
			start: transformRef.current,
			startDistance: Math.max(zoomDistance(first, second), 1),
			startMidpoint: zoomMidpoint(first, second),
		};
	}, []);

	const beginGesture = (event: GestureResponderEvent) => {
		const points = touchesOf(event);
		if (points.length >= 2) {
			gestureRef.current = beginPinch(points);
			return;
		}
		const point = points[0];
		if (point !== undefined && transformRef.current.scale > ZOOM_EPSILON) {
			gestureRef.current = {
				kind: "pan",
				lastPoint: point,
				transform: transformRef.current,
			};
		} else {
			gestureRef.current = null;
		}
	};

	const handleMove = (event: GestureResponderEvent) => {
		const points = touchesOf(event);
		if (points.length >= 2) {
			const [first, second] = points;
			if (first === undefined || second === undefined) return;
			const activeGesture = gestureRef.current;
			const gesture =
				activeGesture?.kind === "pinch" ? activeGesture : beginPinch(points);
			if (gesture === null) return;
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

		const point = points[0];
		if (point === undefined || transformRef.current.scale <= ZOOM_EPSILON) {
			return;
		}
		let gesture = gestureRef.current;
		if (gesture?.kind !== "pan") {
			gesture = {
				kind: "pan",
				lastPoint: point,
				transform: transformRef.current,
			};
			gestureRef.current = gesture;
			return;
		}
		const next = clampPhotoZoom(
			{
				scale: gesture.transform.scale,
				x: gesture.transform.x + point.x - gesture.lastPoint.x,
				y: gesture.transform.y + point.y - gesture.lastPoint.y,
			},
			SCREEN_WIDTH,
			SCREEN_HEIGHT,
		);
		gestureRef.current = { kind: "pan", lastPoint: point, transform: next };
		applyTransform(next);
	};

	const handleTouchEnd = (event: GestureResponderEvent) => {
		const points = touchesOf(event);
		if (points.length >= 2) {
			gestureRef.current = beginPinch(points);
			return;
		}
		const point = points[0];
		if (point !== undefined && transformRef.current.scale > ZOOM_EPSILON) {
			gestureRef.current = {
				kind: "pan",
				lastPoint: point,
				transform: transformRef.current,
			};
			return;
		}
		gestureRef.current = null;
	};

	const finishGesture = () => {
		gestureRef.current = null;
	};

	const shouldClaim = (event: GestureResponderEvent): boolean => {
		const count = touchesOf(event).length;
		return (
			count >= 2 || (count >= 1 && transformRef.current.scale > ZOOM_EPSILON)
		);
	};

	return (
		<View
			testID={`lightbox-photo-${id}`}
			style={styles.stage}
			onStartShouldSetResponder={shouldClaim}
			onStartShouldSetResponderCapture={shouldClaim}
			onMoveShouldSetResponder={shouldClaim}
			onMoveShouldSetResponderCapture={shouldClaim}
			onResponderGrant={beginGesture}
			onResponderMove={handleMove}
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
							{ translateX: transform.x },
							{ translateY: transform.y },
							{ scale: transform.scale },
						],
					},
				]}
				resizeMode="contain"
				resizeMethod="resize"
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
