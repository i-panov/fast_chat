import { SseTransportController } from "@fastchat/shared/realtime/sseTransport";
import { useEffect, useRef } from "react";

type EventHandler = (event: string, data: unknown) => void | Promise<void>;

export function useSse(token: string, onEvent: EventHandler) {
	const onEventRef = useRef<EventHandler>(onEvent);
	useEffect(() => {
		onEventRef.current = onEvent;
	}, [onEvent]);

	const controllerRef = useRef<SseTransportController | null>(null);

	useEffect(() => {
		let controller = controllerRef.current;
		if (controller === null) {
			controller = new SseTransportController((event: string, data: unknown) =>
				onEventRef.current(event, data),
			);
			controllerRef.current = controller;
		}
		controller.start(token);
		return () => controller.stop();
	}, [token]);
}
