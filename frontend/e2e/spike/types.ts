export type RotationMode = "simple" | "versioned";

export type Sample = {
	t: number;
	r: number;
	g: number;
	b: number;
	kind: string;
};

export type SpikeEvent = { t: number; type: string; detail?: string };

export interface ConnectOptions {
	url: string;
	token: string;
	mode: RotationMode;
}

export interface Stats {
	e2eeSupported: boolean;
	e2eeEnabled: boolean;
	connectionState: string;
	remoteFrames: number;
	remoteCurrentTime: number;
	remoteWidth: number;
	remoteHeight: number;
	encrypted: boolean;
	participants: number;
	samples: Sample[];
	frameMarks: number[];
	events: SpikeEvent[];
}

export interface SpikeApi {
	connect(options: ConnectOptions): Promise<Stats>;
	rotate(version: number): Promise<Stats>;
	stats(): Stats;
	clearSamples(): void;
	now(): number;
}

declare global {
	interface Window {
		spike: SpikeApi;
	}
}
