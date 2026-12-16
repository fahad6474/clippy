import { Button } from "@heroui/react";
// The Studio and the website bundle different copies of supabase-js, so accept any client shape.
// biome-ignore lint/suspicious/noExplicitAny: structural client type.
type AuthClient = { auth: any };
import { useState } from "react";

// Reelo sign-in / sign-up. Accounts live in Supabase Auth.
//  - Sign in: email + password, or an emailed 8-digit code.
//  - Sign up: first name, last name, email, password -> an 8-digit code is emailed right away;
//    the account only becomes usable once that code proves the address. The password and the
//    name are saved after the code is accepted.
//  - Forgot password: same code step, then a new password.

type Mode = "signin" | "signup" | "forgot" | "code";
type CodeIntent = "signup" | "signin" | "forgot";
const CODE_LENGTH = 8;
const MIN_PASSWORD = 8;

const input =
	"w-full rounded-xl border border-black/15 bg-transparent px-3.5 py-2.5 text-sm outline-none transition focus:border-[#5b67d6] focus:ring-2 focus:ring-[#5b67d6]/25 dark:border-white/20";
const link = "text-[#5b67d6] underline-offset-2 hover:underline dark:text-[#9aa3f0]";

function message(cause: unknown) {
	const text = cause instanceof Error ? cause.message : String(cause || "");
	if (/invalid login credentials/i.test(text)) return "Wrong email or password.";
	if (/token has expired|invalid/i.test(text) && /token|otp|code/i.test(text))
		return "That code is wrong or has expired. Request a new one.";
	if (/rate limit|too many|security purposes/i.test(text))
		return "Too many attempts. Please wait a minute and try again.";
	return text || "Something went wrong. Please try again.";
}

export function ReeloAuthForm({
	client,
	providers,
	onProvider,
	onError,
	signupMetadata,
	onSignedIn,
	initialMode = "signin",
	signupUrl,
}: {
	client: AuthClient | null;
	providers: string[];
	onProvider: (provider: "google") => void;
	onError: (text: string) => void;
	signupMetadata: () => Record<string, unknown>;
	onSignedIn?: () => void;
	initialMode?: "signin" | "signup";
	/** Desktop app: account creation happens on the website. */
	signupUrl?: string;
}) {
	const [mode, setMode] = useState<Mode>(initialMode);
	const [intent, setIntent] = useState<CodeIntent>("signin");
	const [firstName, setFirstName] = useState("");
	const [lastName, setLastName] = useState("");
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [code, setCode] = useState("");
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState("");

	function fail(cause: unknown) {
		onError(message(cause));
	}
	function go(next: Mode) {
		if (next === "signup" && signupUrl) {
			const api = (window as unknown as { electronAPI?: { openExternalUrl?: (url: string) => unknown } }).electronAPI;
			if (api?.openExternalUrl) void api.openExternalUrl(signupUrl);
			else window.open(signupUrl, "_blank", "noopener");
			setMode("signin");
			setNotice("Create your account in the browser window that just opened, then come back here and sign in.");
			onError("");
			return;
		}
		setMode(next);
		setNotice("");
		onError("");
	}
	async function guard(work: () => Promise<void>) {
		if (!client || busy) return;
		setBusy(true);
		onError("");
		try {
			await work();
		} catch (cause) {
			fail(cause);
		} finally {
			setBusy(false);
		}
	}

	const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

	function sendCode(next: CodeIntent) {
		return guard(async () => {
			if (!emailOk) throw new Error("Enter a valid email address.");
			const { error } = await client!.auth.signInWithOtp({
				email: email.trim(),
				options: {
					shouldCreateUser: next === "signup",
					emailRedirectTo: `${window.location.origin}/library`,
					data: {
						...signupMetadata(),
						...(next === "signup"
							? {
									first_name: firstName.trim(),
									last_name: lastName.trim(),
									full_name: `${firstName.trim()} ${lastName.trim()}`.trim(),
								}
							: {}),
					},
				},
			});
			if (error) throw error;
			setIntent(next);
			setCode("");
			setNotice(`We emailed an ${CODE_LENGTH}-digit code to ${email.trim()}.`);
			setMode("code");
		});
	}

	function signIn() {
		return guard(async () => {
			if (!emailOk) throw new Error("Enter a valid email address.");
			if (!password) throw new Error("Enter your password.");
			const { error } = await client!.auth.signInWithPassword({
				email: email.trim(),
				password,
			});
			if (error) throw error;
			onSignedIn?.();
		});
	}

	function submitSignup() {
		if (!firstName.trim() || !lastName.trim()) return onError("Enter your first and last name.");
		if (password.length < MIN_PASSWORD)
			return onError(`Choose a password with at least ${MIN_PASSWORD} characters.`);
		return sendCode("signup");
	}

	function verify() {
		return guard(async () => {
			const token = code.replace(/\s+/g, "");
			if (token.length !== CODE_LENGTH) throw new Error(`Enter the ${CODE_LENGTH}-digit code.`);
			const { data, error } = await client!.auth.verifyOtp({
				email: email.trim(),
				token,
				type: "email",
			});
			if (error) throw error;
			if (!data.session || !data.user) throw new Error("That code is wrong or has expired.");
			if (intent === "signup" || intent === "forgot") {
				if (password.length < MIN_PASSWORD)
					throw new Error(`Choose a password with at least ${MIN_PASSWORD} characters.`);
				const update: { password: string; data?: Record<string, string> } = { password };
				if (intent === "signup")
					update.data = {
						first_name: firstName.trim(),
						last_name: lastName.trim(),
						full_name: `${firstName.trim()} ${lastName.trim()}`.trim(),
					};
				const { error: updateError } = await client!.auth.updateUser(update);
				if (updateError) throw updateError;
			}
			onSignedIn?.();
		});
	}

	const tabs = (
		<div className="grid grid-cols-2 rounded-xl bg-black/5 p-1 text-sm dark:bg-white/10" role="tablist">
			{(["signin", "signup"] as const).map((tab) => (
				<button
					key={tab}
					type="button"
					role="tab"
					aria-selected={mode === tab}
					className={`rounded-lg py-2 font-medium transition ${
						mode === tab ? "bg-white text-black shadow dark:bg-white/20 dark:text-white" : "text-muted"
					}`}
					onClick={() => go(tab)}
				>
					{tab === "signin" ? "Sign in" : "Create account"}
				</button>
			))}
		</div>
	);

	const googleButton = providers.includes("google") && (
		<>
			<Button
				fullWidth
				variant="secondary"
				isDisabled={busy}
				onPress={() => onProvider("google")}
			>
				Continue with Google
			</Button>
			<div className="flex items-center gap-3 text-xs text-muted">
				<span className="h-px flex-1 bg-black/10 dark:bg-white/15" />
				or
				<span className="h-px flex-1 bg-black/10 dark:bg-white/15" />
			</div>
		</>
	);

	if (mode === "code")
		return (
			<form
				className="space-y-3"
				onSubmit={(event) => {
					event.preventDefault();
					void verify();
				}}
			>
				<p className="text-center text-sm text-muted">{notice}</p>
				<input
					className={`${input} text-center text-xl tracking-[0.4em]`}
					inputMode="numeric"
					autoComplete="one-time-code"
					autoFocus
					maxLength={CODE_LENGTH + 2}
					placeholder={"•".repeat(CODE_LENGTH)}
					aria-label="Verification code"
					value={code}
					onChange={(event) => setCode(event.target.value.replace(/[^\d\s]/g, ""))}
				/>
				{intent === "forgot" && (
					<input
						className={input}
						type="password"
						autoComplete="new-password"
						placeholder={`New password (min ${MIN_PASSWORD} characters)`}
						value={password}
						onChange={(event) => setPassword(event.target.value)}
					/>
				)}
				<Button type="submit" fullWidth isPending={busy}>
					{intent === "signup" ? "Verify email & create account" : intent === "forgot" ? "Set new password" : "Sign in"}
				</Button>
				<div className="flex justify-between text-sm">
					<button type="button" className={link} onClick={() => void sendCode(intent)}>
						Resend code
					</button>
					<button type="button" className={link} onClick={() => go(intent === "signup" ? "signup" : "signin")}>
						Back
					</button>
				</div>
			</form>
		);

	if (mode === "forgot")
		return (
			<form
				className="space-y-3"
				onSubmit={(event) => {
					event.preventDefault();
					void sendCode("forgot");
				}}
			>
				<p className="text-center text-sm text-muted">
					Enter your email and we will send a code so you can choose a new password.
				</p>
				<input
					className={input}
					type="email"
					autoComplete="email"
					placeholder="Email"
					value={email}
					onChange={(event) => setEmail(event.target.value)}
				/>
				<Button type="submit" fullWidth isPending={busy}>
					Email me a code
				</Button>
				<button type="button" className={`${link} block w-full text-center text-sm`} onClick={() => go("signin")}>
					Back to sign in
				</button>
			</form>
		);

	if (mode === "signup")
		return (
			<div className="space-y-3">
				{tabs}
				{googleButton}
				<form
					className="space-y-3"
					onSubmit={(event) => {
						event.preventDefault();
						void submitSignup();
					}}
				>
					<div className="grid grid-cols-2 gap-3">
						<input className={input} autoComplete="given-name" placeholder="First name" value={firstName} onChange={(event) => setFirstName(event.target.value)} />
						<input className={input} autoComplete="family-name" placeholder="Last name" value={lastName} onChange={(event) => setLastName(event.target.value)} />
					</div>
					<input className={input} type="email" autoComplete="email" placeholder="Email" value={email} onChange={(event) => setEmail(event.target.value)} />
					<input className={input} type="password" autoComplete="new-password" placeholder={`Password (min ${MIN_PASSWORD} characters)`} value={password} onChange={(event) => setPassword(event.target.value)} />
					<Button type="submit" fullWidth isPending={busy}>
						Create account
					</Button>
					<p className="text-center text-xs text-muted">
						We will email you a {CODE_LENGTH}-digit code to verify your address.
					</p>
				</form>
			</div>
		);

	return (
		<div className="space-y-3">
			{tabs}
			{googleButton}
			<form
				className="space-y-3"
				onSubmit={(event) => {
					event.preventDefault();
					void signIn();
				}}
			>
				<input className={input} type="email" autoComplete="email" placeholder="Email" value={email} onChange={(event) => setEmail(event.target.value)} />
				<input className={input} type="password" autoComplete="current-password" placeholder="Password" value={password} onChange={(event) => setPassword(event.target.value)} />
				<Button type="submit" fullWidth isPending={busy}>
					Sign in
				</Button>
			</form>
			{notice && <p className="text-center text-sm text-muted">{notice}</p>}
			<div className="flex justify-between text-sm">
				<button type="button" className={link} onClick={() => void sendCode("signin")}>
					Email me a code instead
				</button>
				<button type="button" className={link} onClick={() => go("forgot")}>
					Forgot password?
				</button>
			</div>
		</div>
	);
}
