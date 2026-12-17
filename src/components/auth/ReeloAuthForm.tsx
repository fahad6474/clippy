import { Button } from "@heroui/react";
// The Studio and the website bundle different copies of supabase-js, so accept any client shape.
// biome-ignore lint/suspicious/noExplicitAny: structural client type.
type AuthClient = { auth: any };
import { type ClipboardEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";

// Reelo sign-in / sign-up. Accounts live in Supabase Auth.
// One screen per task so nothing is ever confusing:
//   signin   email + password            (link: use a code instead, forgot password)
//   code     email only -> verify        (passwordless sign in)
//   signup   name, email, password -> verify
//   forgot   email -> verify -> new password
//   verify   8-digit code boxes (auto-submits, paste friendly, resend timer)
//   newpass  choose a new password

type Screen = "signin" | "signup" | "code" | "forgot" | "verify" | "newpass";
type Intent = "signup" | "signin" | "forgot";
const CODE_LENGTH = 8;
const MIN_PASSWORD = 8;
const RESEND_SECONDS = 30;

const fieldClass =
	"w-full rounded-xl border border-black/15 bg-transparent px-3.5 py-2.5 text-sm outline-none transition placeholder:text-black/35 focus:border-[#5b67d6] focus:ring-2 focus:ring-[#5b67d6]/25 dark:border-white/20 dark:placeholder:text-white/35";
const linkClass =
	"text-sm font-medium text-[#5b67d6] underline-offset-2 hover:underline dark:text-[#9aa3f0]";

function friendly(cause: unknown) {
	const text = cause instanceof Error ? cause.message : String(cause || "");
	if (/invalid login credentials/i.test(text)) return "That email and password don't match. Try again, or use a code instead.";
	if (/token has expired|invalid/i.test(text) && /token|otp|code/i.test(text))
		return "That code is wrong or has expired. Request a new one.";
	if (/rate limit|too many|security purposes/i.test(text))
		return "Too many attempts. Please wait a minute and try again.";
	if (/signups? not allowed|user not found/i.test(text))
		return "We couldn't find an account with that email. Create one first.";
	if (/failed to fetch|network/i.test(text)) return "Can't reach Reelo. Check your connection and try again.";
	return text || "Something went wrong. Please try again.";
}

function strength(password: string) {
	let score = 0;
	if (password.length >= MIN_PASSWORD) score++;
	if (password.length >= 12) score++;
	if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score++;
	if (/\d/.test(password) && /[^A-Za-z0-9]/.test(password)) score++;
	return score;
}

function Field({
	label,
	hint,
	children,
}: {
	label: string;
	hint?: React.ReactNode;
	children: React.ReactNode;
}) {
	return (
		<label className="block space-y-1.5">
			<span className="text-[13px] font-medium">{label}</span>
			{children}
			{hint}
		</label>
	);
}

function PasswordInput({
	value,
	onChange,
	autoComplete,
	placeholder,
	autoFocus,
}: {
	value: string;
	onChange: (value: string) => void;
	autoComplete: string;
	placeholder?: string;
	autoFocus?: boolean;
}) {
	const [shown, setShown] = useState(false);
	return (
		<div className="relative">
			<input
				className={`${fieldClass} pr-16`}
				type={shown ? "text" : "password"}
				autoComplete={autoComplete}
				placeholder={placeholder}
				autoFocus={autoFocus}
				value={value}
				onChange={(event) => onChange(event.target.value)}
			/>
			<button
				type="button"
				tabIndex={-1}
				className="absolute inset-y-0 right-2 my-auto h-7 rounded-md px-2 text-xs font-medium text-black/55 hover:bg-black/5 dark:text-white/60 dark:hover:bg-white/10"
				onClick={() => setShown(!shown)}
				aria-label={shown ? "Hide password" : "Show password"}
			>
				{shown ? "Hide" : "Show"}
			</button>
		</div>
	);
}

function CodeBoxes({
	value,
	onChange,
	onComplete,
	disabled,
}: {
	value: string;
	onChange: (value: string) => void;
	onComplete: (value: string) => void;
	disabled?: boolean;
}) {
	const refs = useRef<(HTMLInputElement | null)[]>([]);
	const digits = value.padEnd(CODE_LENGTH, " ").split("");
	function commit(next: string) {
		const clean = next.replace(/\D/g, "").slice(0, CODE_LENGTH);
		onChange(clean);
		if (clean.length === CODE_LENGTH) onComplete(clean);
		return clean;
	}
	function onPaste(event: ClipboardEvent<HTMLInputElement>) {
		event.preventDefault();
		const clean = commit(event.clipboardData.getData("text"));
		refs.current[Math.min(clean.length, CODE_LENGTH - 1)]?.focus();
	}
	function onKey(index: number, event: KeyboardEvent<HTMLInputElement>) {
		if (event.key === "Backspace" && !digits[index].trim() && index > 0) {
			event.preventDefault();
			commit(value.slice(0, index - 1));
			refs.current[index - 1]?.focus();
		} else if (event.key === "ArrowLeft" && index > 0) refs.current[index - 1]?.focus();
		else if (event.key === "ArrowRight" && index < CODE_LENGTH - 1) refs.current[index + 1]?.focus();
	}
	return (
		<div className="flex justify-between gap-1.5" role="group" aria-label="Verification code">
			{digits.map((digit, index) => (
				<input
					// biome-ignore lint/suspicious/noArrayIndexKey: fixed positions.
					key={index}
					ref={(node) => {
						refs.current[index] = node;
					}}
					className="h-12 w-0 min-w-0 flex-1 rounded-xl border border-black/15 bg-transparent text-center text-lg font-semibold outline-none transition focus:border-[#5b67d6] focus:ring-2 focus:ring-[#5b67d6]/25 dark:border-white/20"
					inputMode="numeric"
					autoComplete={index === 0 ? "one-time-code" : "off"}
					autoFocus={index === 0}
					maxLength={1}
					disabled={disabled}
					aria-label={`Digit ${index + 1}`}
					value={digit.trim()}
					onPaste={onPaste}
					onKeyDown={(event) => onKey(index, event)}
					onChange={(event) => {
						const typed = event.target.value.replace(/\D/g, "");
						if (!typed) return;
						const next = commit(value.slice(0, index) + typed + value.slice(index + 1));
						refs.current[Math.min(next.length, CODE_LENGTH - 1)]?.focus();
					}}
					onFocus={(event) => event.target.select()}
				/>
			))}
		</div>
	);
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
	const [screen, setScreen] = useState<Screen>(initialMode);
	const [intent, setIntent] = useState<Intent>("signin");
	const [firstName, setFirstName] = useState("");
	const [lastName, setLastName] = useState("");
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [code, setCode] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [notice, setNotice] = useState("");
	const [cooldown, setCooldown] = useState(0);

	useEffect(() => {
		if (cooldown <= 0) return;
		const timer = setTimeout(() => setCooldown(cooldown - 1), 1000);
		return () => clearTimeout(timer);
	}, [cooldown]);

	const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

	function go(next: Screen) {
		setScreen(next);
		setError("");
		onError("");
	}
	function openSignup() {
		if (signupUrl) {
			const api = (window as unknown as { electronAPI?: { openExternalUrl?: (url: string) => unknown } }).electronAPI;
			if (api?.openExternalUrl) void api.openExternalUrl(signupUrl);
			else window.open(signupUrl, "_blank", "noopener");
			setNotice("Finish creating your account in the browser window that just opened, then come back and sign in.");
			go("signin");
			return;
		}
		setNotice("");
		go("signup");
	}
	async function guard(work: () => Promise<void>) {
		if (!client || busy) return;
		setBusy(true);
		setError("");
		onError("");
		try {
			await work();
		} catch (cause) {
			setError(friendly(cause));
		} finally {
			setBusy(false);
		}
	}

	function sendCode(next: Intent) {
		return guard(async () => {
			if (!emailOk) throw new Error("Enter a valid email address.");
			const { error: otpError } = await client!.auth.signInWithOtp({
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
			if (otpError) throw otpError;
			setIntent(next);
			setCode("");
			setCooldown(RESEND_SECONDS);
			setNotice("");
			setScreen("verify");
		});
	}

	function signIn() {
		return guard(async () => {
			if (!emailOk) throw new Error("Enter a valid email address.");
			if (!password) throw new Error("Enter your password.");
			const { error: signInError } = await client!.auth.signInWithPassword({
				email: email.trim(),
				password,
			});
			if (signInError) throw signInError;
			onSignedIn?.();
		});
	}

	function submitSignup() {
		if (!firstName.trim() || !lastName.trim()) return setError("Enter your first and last name.");
		if (!emailOk) return setError("Enter a valid email address.");
		if (password.length < MIN_PASSWORD)
			return setError(`Choose a password with at least ${MIN_PASSWORD} characters.`);
		return sendCode("signup");
	}

	function verify(token: string) {
		return guard(async () => {
			if (token.length !== CODE_LENGTH) throw new Error(`Enter the ${CODE_LENGTH}-digit code.`);
			const { data, error: verifyError } = await client!.auth.verifyOtp({
				email: email.trim(),
				token,
				type: "email",
			});
			if (verifyError) throw verifyError;
			if (!data.session || !data.user) throw new Error("That code is wrong or has expired.");
			if (intent === "forgot") {
				setPassword("");
				go("newpass");
				return;
			}
			if (intent === "signup") {
				const { error: updateError } = await client!.auth.updateUser({
					password,
					data: {
						first_name: firstName.trim(),
						last_name: lastName.trim(),
						full_name: `${firstName.trim()} ${lastName.trim()}`.trim(),
					},
				});
				if (updateError) throw updateError;
			}
			onSignedIn?.();
		});
	}

	function saveNewPassword() {
		return guard(async () => {
			if (password.length < MIN_PASSWORD)
				throw new Error(`Choose a password with at least ${MIN_PASSWORD} characters.`);
			const { error: updateError } = await client!.auth.updateUser({ password });
			if (updateError) throw updateError;
			onSignedIn?.();
		});
	}

	const Header = ({ title, subtitle, back }: { title: string; subtitle?: React.ReactNode; back?: Screen }) => (
		<div className="space-y-1 text-center">
			{back && (
				<button
					type="button"
					className="absolute left-0 top-0 rounded-lg px-2 py-1 text-sm text-black/55 hover:bg-black/5 dark:text-white/60 dark:hover:bg-white/10"
					onClick={() => go(back)}
					aria-label="Back"
				>
					← Back
				</button>
			)}
			<h2 className="text-lg font-semibold tracking-tight">{title}</h2>
			{subtitle && <p className="text-sm text-black/60 dark:text-white/60">{subtitle}</p>}
		</div>
	);

	const errorBox = error ? (
		<p role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-300">
			{error}
		</p>
	) : null;
	const noticeBox =
		notice && !error ? (
			<p className="rounded-xl border border-[#5b67d6]/25 bg-[#5b67d6]/10 px-3 py-2 text-sm">{notice}</p>
		) : null;

	const tabs = (
		<div className="grid grid-cols-2 rounded-xl bg-black/5 p-1 text-sm dark:bg-white/10" role="tablist">
			{(["signin", "signup"] as const).map((tab) => (
				<button
					key={tab}
					type="button"
					role="tab"
					aria-selected={screen === tab}
					className={`rounded-lg py-2 font-medium transition ${
						screen === tab ? "bg-white text-black shadow dark:bg-white/20 dark:text-white" : "text-black/55 dark:text-white/60"
					}`}
					onClick={() => (tab === "signup" ? openSignup() : go("signin"))}
				>
					{tab === "signin" ? "Sign in" : "Create account"}
				</button>
			))}
		</div>
	);

	const social = providers.includes("google") && (
		<>
			<Button fullWidth variant="secondary" isDisabled={busy} onPress={() => onProvider("google")}>
				Continue with Google
			</Button>
			<div className="flex items-center gap-3 text-xs text-black/50 dark:text-white/50">
				<span className="h-px flex-1 bg-black/10 dark:bg-white/15" />
				or
				<span className="h-px flex-1 bg-black/10 dark:bg-white/15" />
			</div>
		</>
	);

	const emailField = (autoFocus = false) => (
		<Field label="Email">
			<input
				className={fieldClass}
				type="email"
				autoComplete="email"
				placeholder="you@example.com"
				autoFocus={autoFocus}
				value={email}
				onChange={(event) => setEmail(event.target.value)}
			/>
		</Field>
	);

	const wrap = (content: React.ReactNode) => <div className="relative space-y-4">{content}</div>;

	if (screen === "verify")
		return wrap(
			<>
				<Header
					title="Check your email"
					back={intent === "signup" ? "signup" : intent === "forgot" ? "forgot" : "code"}
					subtitle={
						<>
							We sent an {CODE_LENGTH}-digit code to <b className="font-semibold">{email.trim()}</b>.
						</>
					}
				/>
				<div className="pt-2">
					<CodeBoxes value={code} onChange={setCode} onComplete={(token) => void verify(token)} disabled={busy} />
				</div>
				{errorBox}
				<Button fullWidth isPending={busy} onPress={() => void verify(code)} isDisabled={code.length !== CODE_LENGTH}>
					{intent === "signup" ? "Verify and create account" : intent === "forgot" ? "Continue" : "Sign in"}
				</Button>
				<p className="text-center text-sm text-black/60 dark:text-white/60">
					Didn't get it? Check spam, or{" "}
					{cooldown > 0 ? (
						<span>resend in {cooldown}s</span>
					) : (
						<button type="button" className={linkClass} onClick={() => void sendCode(intent)}>
							send a new code
						</button>
					)}
					.
				</p>
			</>,
		);

	if (screen === "newpass")
		return wrap(
			<>
				<Header title="Choose a new password" subtitle="Your email is verified. Pick something you haven't used before." />
				<form
					className="space-y-3"
					onSubmit={(event) => {
						event.preventDefault();
						void saveNewPassword();
					}}
				>
					<Field label="New password" hint={<StrengthMeter password={password} />}>
						<PasswordInput value={password} onChange={setPassword} autoComplete="new-password" autoFocus />
					</Field>
					{errorBox}
					<Button type="submit" fullWidth isPending={busy}>
						Save password and sign in
					</Button>
				</form>
			</>,
		);

	if (screen === "forgot")
		return wrap(
			<>
				<Header title="Reset your password" back="signin" subtitle="We'll email you a code to prove it's you, then you can choose a new password." />
				<form
					className="space-y-3"
					onSubmit={(event) => {
						event.preventDefault();
						void sendCode("forgot");
					}}
				>
					{emailField(true)}
					{errorBox}
					<Button type="submit" fullWidth isPending={busy}>
						Send reset code
					</Button>
				</form>
			</>,
		);

	if (screen === "code")
		return wrap(
			<>
				<Header title="Sign in with a code" back="signin" subtitle="No password needed. We'll email you a one-time code." />
				<form
					className="space-y-3"
					onSubmit={(event) => {
						event.preventDefault();
						void sendCode("signin");
					}}
				>
					{emailField(true)}
					{errorBox}
					<Button type="submit" fullWidth isPending={busy}>
						Email me a code
					</Button>
				</form>
				<p className="text-center text-sm">
					<button type="button" className={linkClass} onClick={() => go("signin")}>
						Use my password instead
					</button>
				</p>
			</>,
		);

	if (screen === "signup")
		return wrap(
			<>
				{tabs}
				<Header title="Create your account" subtitle="Free to start. We'll verify your email with a code." />
				{social}
				<form
					className="space-y-3"
					onSubmit={(event) => {
						event.preventDefault();
						void submitSignup();
					}}
				>
					<div className="grid grid-cols-2 gap-3">
						<Field label="First name">
							<input className={fieldClass} autoComplete="given-name" autoFocus value={firstName} onChange={(event) => setFirstName(event.target.value)} />
						</Field>
						<Field label="Last name">
							<input className={fieldClass} autoComplete="family-name" value={lastName} onChange={(event) => setLastName(event.target.value)} />
						</Field>
					</div>
					{emailField()}
					<Field label="Password" hint={<StrengthMeter password={password} />}>
						<PasswordInput value={password} onChange={setPassword} autoComplete="new-password" placeholder={`At least ${MIN_PASSWORD} characters`} />
					</Field>
					{errorBox}
					<Button type="submit" fullWidth isPending={busy}>
						Create account
					</Button>
				</form>
			</>,
		);

	return wrap(
		<>
			{tabs}
			<Header title="Welcome back" subtitle="Sign in to your Reelo library." />
			{social}
			{noticeBox}
			<form
				className="space-y-3"
				onSubmit={(event) => {
					event.preventDefault();
					void signIn();
				}}
			>
				{emailField()}
				<Field
					label="Password"
					hint={
						<div className="text-right">
							<button type="button" className={linkClass} onClick={() => go("forgot")}>
								Forgot password?
							</button>
						</div>
					}
				>
					<PasswordInput value={password} onChange={setPassword} autoComplete="current-password" />
				</Field>
				{errorBox}
				<Button type="submit" fullWidth isPending={busy}>
					Sign in
				</Button>
			</form>
			<div className="flex items-center gap-3 text-xs text-black/50 dark:text-white/50">
				<span className="h-px flex-1 bg-black/10 dark:bg-white/15" />
				or
				<span className="h-px flex-1 bg-black/10 dark:bg-white/15" />
			</div>
			<Button fullWidth variant="secondary" isDisabled={busy} onPress={() => go("code")}>
				Email me a sign-in code
			</Button>
		</>,
	);
}

function StrengthMeter({ password }: { password: string }) {
	if (!password) return null;
	const score = strength(password);
	const labels = ["Too short", "Okay", "Good", "Strong", "Very strong"];
	const colors = ["bg-red-500", "bg-orange-500", "bg-yellow-500", "bg-green-500", "bg-green-600"];
	return (
		<div className="space-y-1" aria-live="polite">
			<div className="flex gap-1">
				{[0, 1, 2, 3].map((i) => (
					<span key={i} className={`h-1 flex-1 rounded-full ${i < Math.max(score, 1) ? colors[score] : "bg-black/10 dark:bg-white/15"}`} />
				))}
			</div>
			<p className="text-xs text-black/55 dark:text-white/55">{labels[score]}</p>
		</div>
	);
}
