// biome-ignore-all lint/security/noSecrets: common-password denylist contains well-known weak strings, not secrets.
// Backup passwords protect the only portable copy of the account's E2EE
// master key. The server stores an offline-crackable PBKDF2 blob, so weak
// and common passwords need to be rejected at the point where they are set,
// consistently across web and mobile.
export const MIN_BACKUP_PASSWORD_LENGTH = 12;

// A compact list of passwords that top every leaked-password corpus. It is
// deliberately small: the length and variety rules carry most of the weight,
// and this catches the predictable choices users type under pressure.
const COMMON_PASSWORDS = new Set([
	"password",
	"password1",
	"password12",
	"password123",
	"password1234",
	"passwordpassword",
	"qwerty",
	"qwerty123",
	"qwerty1234",
	"qwertyuiop",
	"123456",
	"1234567",
	"12345678",
	"123456789",
	"1234567890",
	"123456789012",
	"111111",
	"11111111",
	"111111111111",
	"000000",
	"000000000000",
	"abc123",
	"abc123456",
	"abcdefghijkl",
	"letmein",
	"letmein1234",
	"welcome",
	"welcome1234",
	"iloveyou",
	"iloveyou1234",
	"admin",
	"adminadmin",
	"admin123456",
	"changeme",
	"changeme1234",
	"correcthorsebatterystaple",
	"trustno1",
	"monkey",
	"dragon",
	"football",
	"baseball",
	"master",
	"sunshine",
	"princess",
	"shadow",
	"superman",
	"qwertyuiop123",
	"passw0rd",
	"p@ssw0rd",
	"p@ssword1234",
]);

export type BackupPasswordVerdict =
	"ok" | "empty" | "too-short" | "common" | "too-simple";

const LOWERCASE_RE = /[a-z]/;
const UPPERCASE_RE = /[A-Z]/;
const DIGIT_RE = /[0-9]/;
const SYMBOL_RE = /[^a-zA-Z0-9\s]/;

function characterClasses(password: string): number {
	const classes = [
		LOWERCASE_RE.test(password),
		UPPERCASE_RE.test(password),
		DIGIT_RE.test(password),
		SYMBOL_RE.test(password),
	];
	return classes.filter(Boolean).length;
}

export function evaluateBackupPassword(
	password: string,
): BackupPasswordVerdict {
	if (password === "") return "empty";
	if ([...password].length < MIN_BACKUP_PASSWORD_LENGTH) return "too-short";
	const normalized = password.trim().toLowerCase();
	if (COMMON_PASSWORDS.has(normalized)) return "common";
	// A single repeated character or a tiny alphabet is trivially brute-forced
	// even when it meets the length rule.
	if (new Set(password).size < 4) return "too-simple";
	// Long passphrases are fine even with only lowercase and spaces; shorter
	// ones need at least three character classes.
	if ([...password].length < 16 && characterClasses(password) < 3) {
		return "too-simple";
	}
	return "ok";
}

export function isStrongBackupPassword(password: string): boolean {
	return evaluateBackupPassword(password) === "ok";
}
