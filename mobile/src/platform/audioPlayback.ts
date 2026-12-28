import { useSyncExternalStore } from "react";

export interface ActiveAudioPlayback {
	id: string;
	name: string;
	playing: boolean;
	play: () => void;
	pause: () => void;
	stop: () => void;
}

let active: ActiveAudioPlayback | null = null;
const listeners = new Set<() => void>();

function emit(): void {
	for (const listener of listeners) listener();
}

export function setActiveAudioPlayback(next: ActiveAudioPlayback): void {
	if (active !== null && active.id !== next.id && active.playing) {
		active.pause();
	}
	active = next;
	emit();
}

export function updateActiveAudioPlayback(
	id: string,
	patch: Partial<Pick<ActiveAudioPlayback, "playing" | "name">>,
): void {
	if (active === null || active.id !== id) return;
	active = { ...active, ...patch };
	emit();
}

export function pauseOtherAudioPlayback(id: string): void {
	if (active !== null && active.id !== id && active.playing) {
		active.pause();
	}
}

export function clearActiveAudioPlayback(id: string): void {
	if (active === null || active.id !== id) return;
	active = null;
	emit();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

function snapshot(): ActiveAudioPlayback | null {
	return active;
}

export function useActiveAudioPlayback(): ActiveAudioPlayback | null {
	return useSyncExternalStore(subscribe, snapshot, snapshot);
}
