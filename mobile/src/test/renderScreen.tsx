import { act, type ReactElement } from "react";
import { createRoot } from "test-renderer";

export interface RenderedScreen {
	container: unknown;
	unmount(): Promise<void>;
}

export async function renderScreen(
	element: ReactElement,
): Promise<RenderedScreen> {
	const root = createRoot();
	await act(async () => {
		root.render(element);
	});
	return {
		container: root.container,
		async unmount() {
			await act(async () => {
				root.unmount();
			});
		},
	};
}

type TestInstanceLike = {
	type: unknown;
	props: Record<string, unknown>;
	children: unknown[];
	parent: TestInstanceLike | null;
};

function walk(
	instance: unknown,
	visit: (node: TestInstanceLike) => void,
): void {
	if (instance === null || typeof instance !== "object") return;
	const node = instance as TestInstanceLike;
	visit(node);
	for (const child of node.children ?? []) walk(child, visit);
}

export function findAllByTestId(
	container: unknown,
	testID: string,
): TestInstanceLike[] {
	const found: TestInstanceLike[] = [];
	walk(container, (node) => {
		if (node.props.testID === testID) found.push(node);
	});
	return found;
}

export function findByTestId(
	container: unknown,
	testID: string,
): TestInstanceLike {
	const found = findAllByTestId(container, testID);
	const first = found[0];
	if (first === undefined) {
		throw new Error(`No element with testID ${testID}`);
	}
	return first;
}

export function textContent(node: unknown): string {
	if (typeof node === "string" || typeof node === "number") {
		return String(node);
	}
	if (Array.isArray(node)) return node.map(textContent).join("");
	if (node !== null && typeof node === "object") {
		const record = node as TestInstanceLike;
		return (record.children ?? []).map(textContent).join("");
	}
	return "";
}

export function findAllByText(
	container: unknown,
	text: string,
): TestInstanceLike[] {
	const found: TestInstanceLike[] = [];
	walk(container, (node) => {
		if (textContent(node) === text) found.push(node);
	});
	// Prefer the deepest matches (leaf text hosts) to avoid ancestors.
	return found.filter(
		(node) => !found.some((other) => other !== node && other.parent === node),
	);
}

export async function pressByTestId(
	container: unknown,
	testID: string,
): Promise<void> {
	const node = findByTestId(container, testID);
	const onPress = node.props.onPress;
	if (typeof onPress !== "function") {
		throw new Error(`Element ${testID} has no onPress`);
	}
	await act(async () => {
		(onPress as () => void)();
	});
}

export async function changeTextByTestId(
	container: unknown,
	testID: string,
	value: string,
): Promise<void> {
	const node = findByTestId(container, testID);
	const onChangeText = node.props.onChangeText;
	if (typeof onChangeText !== "function") {
		throw new Error(`Element ${testID} has no onChangeText`);
	}
	await act(async () => {
		(onChangeText as (text: string) => void)(value);
	});
}
