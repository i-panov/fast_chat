import { ActivityIndicator, StyleSheet, View } from "react-native";
import { colors } from "../../../platform/theme.ts";

// Pure-RN circular progress ring: two clipped halves of a 180° border arc
// rotated by the progress angle, so no react-native-svg dependency is needed.
export function FileProgressRing({
	progress,
	indeterminate = false,
	size = 48,
	stroke = 3,
}: {
	progress: number;
	indeterminate?: boolean;
	size?: number;
	stroke?: number;
}) {
	const clamped = Number.isFinite(progress)
		? Math.min(1, Math.max(0, progress))
		: 0;
	const angle = clamped * 360;
	const radius = size / 2;
	const circle = {
		width: size,
		height: size,
		borderRadius: radius,
		borderWidth: stroke,
	};

	if (indeterminate) {
		return (
			<View style={[styles.ring, { width: size, height: size }]}>
				<View style={[styles.track, circle]} />
				<ActivityIndicator size="small" color={colors.accent} />
			</View>
		);
	}

	return (
		<View style={[styles.ring, { width: size, height: size }]}>
			<View style={[styles.track, circle]} />
			{clamped > 0 ? (
				<>
					<View
						style={[styles.clip, { left: radius, width: radius, height: size }]}
					>
						<View
							style={[
								styles.arc,
								circle,
								styles.arcRight,
								{
									left: -radius,
									transform: [
										{
											rotate: `${clamped <= 0.5 ? -135 + angle : 45}deg`,
										},
									],
								},
							]}
						/>
					</View>
					{clamped > 0.5 ? (
						<View
							style={[styles.clip, { left: 0, width: radius, height: size }]}
						>
							<View
								style={[
									styles.arc,
									circle,
									styles.arcLeft,
									{
										left: 0,
										transform: [{ rotate: `${-135 + (angle - 180)}deg` }],
									},
								]}
							/>
						</View>
					) : null}
				</>
			) : null}
		</View>
	);
}

const styles = StyleSheet.create({
	ring: { alignItems: "center", justifyContent: "center" },
	track: {
		position: "absolute",
		borderColor: "rgba(122,162,255,0.24)",
	},
	clip: {
		position: "absolute",
		top: 0,
		overflow: "hidden",
	},
	arc: {
		position: "absolute",
		top: 0,
		borderColor: "transparent",
	},
	arcRight: {
		borderTopColor: colors.accent,
		borderRightColor: colors.accent,
	},
	arcLeft: {
		borderBottomColor: colors.accent,
		borderLeftColor: colors.accent,
	},
});
