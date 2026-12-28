import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MobileSessionController } from "../app/MobileSession.ts";
import { setLocale } from "../i18n/store.ts";
import {
	changeTextByTestId,
	findAllByTestId,
	findAllByText,
	pressByTestId,
	renderScreen,
} from "../test/renderScreen.tsx";
import { LoginScreen } from "./LoginScreen.tsx";

function fakeSession(
	overrides: {
		loginRequest?: (email: string) => Promise<{ debugCode?: string }>;
		verifyLogin?: (
			email: string,
			code: string,
			device: { deviceId: string; deviceName: string },
		) => Promise<{
			isNew: boolean;
			setupToken: string;
			token: string;
			user: { id: string; nick: string };
			expiresAt: string;
		}>;
		completeLogin?: (
			setupToken: string,
			nick: string,
			displayName: string,
			device: { deviceId: string; deviceName: string },
		) => Promise<{
			token: string;
			user: { id: string; nick: string };
			expiresAt: string;
		}>;
	} = {},
): MobileSessionController {
	return {
		loginRequest:
			overrides.loginRequest ?? vi.fn(async () => ({ debugCode: "123456" })),
		verifyLogin:
			overrides.verifyLogin ??
			vi.fn(async () => {
				throw new Error("not used");
			}),
		completeLogin:
			overrides.completeLogin ??
			vi.fn(async () => {
				throw new Error("not used");
			}),
	} as unknown as MobileSessionController;
}

beforeEach(() => {
	setLocale("en");
});

describe("LoginScreen", () => {
	it("renders the email step", async () => {
		const rendered = await renderScreen(
			<LoginScreen session={fakeSession()} onAccount={vi.fn()} />,
		);
		try {
			expect(
				findAllByText(rendered.container, "Sign in with your email").length,
			).toBeGreaterThan(0);
			expect(rendered.container).toBeTruthy();
		} finally {
			await rendered.unmount();
		}
	});

	it("switches language from a compact auth-screen button", async () => {
		const rendered = await renderScreen(
			<LoginScreen session={fakeSession()} onAccount={vi.fn()} />,
		);
		try {
			expect(findAllByTestId(rendered.container, "auth-language").length).toBe(
				1,
			);
			expect(findAllByText(rendered.container, "English").length).toBe(0);
			await pressByTestId(rendered.container, "auth-language");
			expect(
				findAllByTestId(rendered.container, "settings-action-sheet").length,
			).toBe(1);
			await pressByTestId(rendered.container, "settings-action-language-ru");
			expect(
				findAllByText(rendered.container, "Войдите по email").length,
			).toBeGreaterThan(0);
		} finally {
			setLocale("en");
			await rendered.unmount();
		}
	});

	it("sends a code and moves to the code step", async () => {
		const loginRequest = vi.fn(async () => ({ debugCode: "654321" }));
		const rendered = await renderScreen(
			<LoginScreen
				session={fakeSession({ loginRequest })}
				onAccount={vi.fn()}
			/>,
		);
		try {
			await changeTextByTestId(
				rendered.container,
				"login-email",
				"User@Example.COM",
			);
			await pressByTestId(rendered.container, "login-send-code");
			expect(loginRequest).toHaveBeenCalledWith("user@example.com");
			expect(
				findAllByText(rendered.container, "Dev code: 654321").length,
			).toBeGreaterThan(0);
		} finally {
			await rendered.unmount();
		}
	});

	it("does not complete login when the username is too short", async () => {
		const verifyLogin = vi.fn(async () => ({
			isNew: true,
			setupToken: "setup-token",
			token: "",
			user: { id: "", nick: "" },
			expiresAt: "",
		}));
		const completeLogin = vi.fn(async () => ({
			token: "tok",
			user: { id: "u1", nick: "ab" },
			expiresAt: "",
		}));
		const rendered = await renderScreen(
			<LoginScreen
				session={fakeSession({
					loginRequest: async () => ({}),
					verifyLogin,
					completeLogin,
				})}
				onAccount={vi.fn()}
			/>,
		);
		try {
			await changeTextByTestId(
				rendered.container,
				"login-email",
				"user@example.com",
			);
			await pressByTestId(rendered.container, "login-send-code");
			await changeTextByTestId(rendered.container, "login-code", "111222");
			await pressByTestId(rendered.container, "login-verify");
			expect(
				findAllByText(rendered.container, "Choose a username").length,
			).toBeGreaterThan(0);
			expect(completeLogin).not.toHaveBeenCalled();
		} finally {
			await rendered.unmount();
		}
	});
});
