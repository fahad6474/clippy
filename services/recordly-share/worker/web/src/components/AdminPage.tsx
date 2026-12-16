import { createClient, type Session, type SupabaseClient } from "@supabase/supabase-js";
import { useCallback, useEffect, useRef, useState } from "react";
import { ReeloAuthForm } from "../../../../../../src/components/auth/ReeloAuthForm";
import { Analytics, AllComments, AllRecordings, AuditLog } from "./AdminPanels";
import ThemeToggle from "./ThemeToggle";

type AdminUser = {
	id: string;
	email: string | null;
	name?: string | null;
	views?: number;
	usedBytes: number;
	videos: number;
	quotaBytes: number;
	customQuota: boolean;
	maxVideos?: number;
	customMaxVideos?: boolean;
	suspended: boolean;
	suspendedReason: string;
	createdAt: string;
	lastSeenAt: string | null;
};
type Overview = {
	users: number;
	videos: number;
	suspendedUsers: number;
	newUsers7d?: number;
	totalViews?: number;
	totalBytes: number;
	globalCapBytes: number;
	defaultQuotaBytes: number;
};
type AdminVideo = {
	share_code: string;
	title: string;
	file_size: number;
	created_at: string;
	view_count: number;
};

export function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
	const mb = bytes / 1048576;
	if (mb < 1) return `${(bytes / 1024).toFixed(0)} KB`;
	if (mb < 1024) return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
	return `${(mb / 1024).toFixed(2)} GB`;
}

function barClass(used: number, limit: number) {
	if (limit <= 0) return "bar";
	const ratio = used / limit;
	return ratio >= 1 ? "bar full" : ratio >= 0.85 ? "bar warn" : "bar";
}

export default function AdminPage() {
	const [client, setClient] = useState<SupabaseClient | null>(null);
	const [session, setSession] = useState<Session | null>(null);
	const [phase, setPhase] = useState<"loading" | "signin" | "denied" | "ready" | "error">(
		"loading",
	);
	const [error, setError] = useState("");
	const [overview, setOverview] = useState<Overview | null>(null);
	const [users, setUsers] = useState<AdminUser[]>([]);
	const [query, setQuery] = useState("");
	const [busy, setBusy] = useState<string | null>(null);
	const [quotaDraft, setQuotaDraft] = useState<Record<string, string>>({});
	const [tab, setTab] = useState<"overview" | "users" | "recordings" | "comments" | "audit">("overview");
	const [videoDraft, setVideoDraft] = useState<Record<string, string>>({});
	const [openVideos, setOpenVideos] = useState<string | null>(null);
	const [videos, setVideos] = useState<AdminVideo[]>([]);
	const [terminate, setTerminate] = useState<AdminUser | null>(null);
	const [reason, setReason] = useState("");
	const [purge, setPurge] = useState(true);
	const tokenRef = useRef<string | null>(null);

	const api = useCallback(async (path: string, init: RequestInit = {}) => {
		const response = await fetch(path, {
			...init,
			headers: {
				...(init.headers || {}),
				Authorization: `Bearer ${tokenRef.current}`,
				...(init.body ? { "Content-Type": "application/json" } : {}),
			},
		});
		const body = await response.json().catch(() => ({}));
		if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
		return body;
	}, []);

	const loadAll = useCallback(
		async (search: string) => {
			const [ov, list] = await Promise.all([
				api("/api/admin/overview"),
				api(`/api/admin/users?q=${encodeURIComponent(search)}&limit=200`),
			]);
			setOverview(ov);
			setUsers(list.users);
		},
		[api],
	);

	useEffect(() => {
		let active = true;
		let unsubscribe = () => {};
		(async () => {
			try {
				const response = await fetch("/cloud/config");
				if (!response.ok) throw new Error("Sign-in is not configured.");
				const config = await response.json();
				const auth = createClient(config.url, config.publishableKey, {
					auth: {
						flowType: "pkce",
						storageKey: "recordly-cloud-auth",
						detectSessionInUrl: false,
					},
				});
				const { data } = auth.auth.onAuthStateChange((_event, next) => {
					if (active) setSession(next);
				});
				unsubscribe = () => data.subscription.unsubscribe();
				const result = await auth.auth.getSession();
				if (!active) return;
				setClient(auth);
				setSession(result.data.session);
				if (!result.data.session) setPhase("signin");
			} catch (cause) {
				if (active) {
					setError(cause instanceof Error ? cause.message : "Could not start.");
					setPhase("error");
				}
			}
		})();
		return () => {
			active = false;
			unsubscribe();
		};
	}, []);

	useEffect(() => {
		if (!session) return;
		tokenRef.current = session.access_token;
		let active = true;
		(async () => {
			try {
				const me = await api("/api/me");
				if (!active) return;
				if (!me.isAdmin) {
					setPhase("denied");
					return;
				}
				await loadAll("");
				if (active) setPhase("ready");
			} catch (cause) {
				if (!active) return;
				setError(cause instanceof Error ? cause.message : "Could not load admin data.");
				setPhase("error");
			}
		})();
		return () => {
			active = false;
		};
	}, [session, api, loadAll]);

	useEffect(() => {
		if (phase !== "ready") return;
		const timer = setTimeout(() => {
			loadAll(query).catch((cause) =>
				setError(cause instanceof Error ? cause.message : "Search failed."),
			);
		}, 250);
		return () => clearTimeout(timer);
	}, [query, phase, loadAll]);

	async function act(key: string, work: () => Promise<unknown>) {
		setBusy(key);
		setError("");
		try {
			await work();
			await loadAll(query);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "That did not work.");
		} finally {
			setBusy(null);
		}
	}

	async function toggleVideos(user: AdminUser) {
		if (openVideos === user.id) {
			setOpenVideos(null);
			return;
		}
		setOpenVideos(user.id);
		setVideos([]);
		try {
			const result = await api(`/api/admin/users/${encodeURIComponent(user.id)}/videos?page=1`);
			setVideos(result.videos || []);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Could not load videos.");
		}
	}

	const head = (
		<div className="admin-head">
			<a className="reelo-logo" href="/">
				<img src="/reelo-mark.svg" alt="" width="34" height="34" />
				Reelo <span className="muted" style={{ fontWeight: 500, fontSize: 15 }}>Admin</span>
			</a>
			<div style={{ display: "flex", gap: 10, alignItems: "center" }}>
				<a className="rbtn rbtn-ghost rbtn-sm" href="/library">
					My library
				</a>
				<ThemeToggle />
				{client && session && (
					<button
						type="button"
						className="rbtn rbtn-ghost rbtn-sm"
						onClick={() => void client.auth.signOut({ scope: "local" })}
					>
						Sign out
					</button>
				)}
			</div>
		</div>
	);

	if (phase === "loading")
		return (
			<main className="admin">
				{head}
				<p className="muted">Loading…</p>
			</main>
		);
	if (phase === "signin")
		return (
			<main className="admin">
				{head}
				<div className="admin-note">
					<p>Sign in with your Reelo admin account to continue.</p>
					{error && <p role="alert">{error}</p>}
					<div style={{ maxWidth: 380, margin: "16px auto 0", textAlign: "left" }}>
						<ReeloAuthForm
							client={client}
							providers={[]}
							onProvider={() => {}}
							onError={setError}
							signupMetadata={() => ({ source: "admin" })}
						/>
					</div>
				</div>
			</main>
		);
	if (phase === "denied")
		return (
			<main className="admin">
				{head}
				<div className="admin-note">This account is not a Reelo administrator.</div>
			</main>
		);
	if (phase === "error")
		return (
			<main className="admin">
				{head}
				<div className="admin-note" role="alert">
					{error}
				</div>
			</main>
		);

	const capRatio = overview?.globalCapBytes ? overview.totalBytes / overview.globalCapBytes : 0;

	return (
		<main className="admin">
			{head}
			{error && (
				<div className="admin-note" role="alert">
					{error}
				</div>
			)}
			{overview && (
				<div className="stat-grid">
					<div className="stat">
						<small>Users</small>
						<strong>{overview.users}</strong>
					</div>
					<div className="stat">
						<small>Recordings</small>
						<strong>{overview.videos}</strong>
					</div>
					<div className="stat">
						<small>New users (7 days)</small>
						<strong>{overview.newUsers7d ?? 0}</strong>
					</div>
					<div className="stat">
						<small>Total views</small>
						<strong>{overview.totalViews ?? 0}</strong>
					</div>
					<div className="stat">
						<small>Suspended</small>
						<strong>{overview.suspendedUsers}</strong>
					</div>
					<div className="stat">
						<small>Storage used</small>
						<strong>{formatBytes(overview.totalBytes)}</strong>
						{overview.globalCapBytes > 0 && (
							<>
								<div className={barClass(overview.totalBytes, overview.globalCapBytes)}>
									<span style={{ width: `${Math.min(100, capRatio * 100)}%` }} />
								</div>
								<small>
									of {formatBytes(overview.globalCapBytes)} service cap
								</small>
							</>
						)}
					</div>
					<div className="stat">
						<small>Default quota</small>
						<strong>
							{overview.defaultQuotaBytes ? formatBytes(overview.defaultQuotaBytes) : "Unlimited"}
						</strong>
					</div>
				</div>
			)}

			<div className="admin-tabs" role="tablist">
				{(["overview", "users", "recordings", "comments", "audit"] as const).map((name) => (
					<button key={name} type="button" role="tab" aria-selected={tab === name} className={tab === name ? "on" : ""} onClick={() => setTab(name)}>
						{name === "audit" ? "Audit log" : name[0].toUpperCase() + name.slice(1)}
					</button>
				))}
			</div>
			{tab === "overview" && <Analytics api={api} />}
			{tab === "recordings" && <AllRecordings api={api} onDeleted={() => void loadAll(query)} />}
			{tab === "comments" && <AllComments api={api} />}
			{tab === "audit" && <AuditLog api={api} />}
			{tab === "users" && (
			<>
			<div className="tools">
				<input
					type="search"
					placeholder="Search by name or email…"
					value={query}
					onChange={(event) => setQuery(event.target.value)}
					aria-label="Search users by email"
				/>
			</div>

			<div className="table-wrap">
				<table className="users">
					<thead>
						<tr>
							<th>User</th>
							<th>Recordings / views</th>
							<th>Storage</th>
							<th>Limits (MB / recordings)</th>
							<th>Status</th>
							<th>Last seen</th>
							<th>Actions</th>
						</tr>
					</thead>
					<tbody>
						{users.length === 0 && (
							<tr>
								<td colSpan={7} className="muted">
									No users found.
								</td>
							</tr>
						)}
						{users.map((user) => {
							const draft =
								quotaDraft[user.id] ??
								(user.quotaBytes ? String(Math.round(user.quotaBytes / 1048576)) : "0");
							return (
								<>
									<tr key={user.id}>
										<td>
											{user.name && <strong>{user.name}</strong>}
											<div>{user.email || <span className="muted">(no email)</span>}</div>
											<div className="muted" style={{ fontSize: 12 }}>
												Joined {user.createdAt?.slice(0, 10)}
											</div>
										</td>
										<td>
											{user.videos}
											<div className="muted" style={{ fontSize: 12 }}>{user.views ?? 0} views</div>
										</td>
										<td style={{ minWidth: 150 }}>
											{formatBytes(user.usedBytes)}
											<div className={barClass(user.usedBytes, user.quotaBytes)}>
												<span
													style={{
														width: `${user.quotaBytes ? Math.min(100, (user.usedBytes / user.quotaBytes) * 100) : 0}%`,
													}}
												/>
											</div>
										</td>
										<td>
											<div className="quota-edit">
												<input
													type="number"
													min={0}
													value={draft}
													onChange={(event) =>
														setQuotaDraft((current) => ({
															...current,
															[user.id]: event.target.value,
														}))
													}
													aria-label={`Quota in MB for ${user.email}`}
												/>
												<button
													type="button"
													className="rbtn rbtn-ghost rbtn-sm"
													disabled={busy === `q${user.id}`}
													onClick={() =>
														void act(`q${user.id}`, () =>
															api(`/api/admin/users/${encodeURIComponent(user.id)}`, {
																method: "PATCH",
																body: JSON.stringify({ quotaMb: Number(draft) }),
															}),
														)
													}
												>
													Save
												</button>
												{user.customQuota && (
													<button
														type="button"
														className="rbtn rbtn-ghost rbtn-sm"
														title="Back to the default quota"
														onClick={() =>
															void act(`q${user.id}`, async () => {
																setQuotaDraft((current) => {
																	const next = { ...current };
																	delete next[user.id];
																	return next;
																});
																await api(`/api/admin/users/${encodeURIComponent(user.id)}`, {
																	method: "PATCH",
																	body: JSON.stringify({ quotaMb: null }),
																});
															})
														}
													>
														Reset
													</button>
												)}
											</div>
											<div className="muted" style={{ fontSize: 12 }}>
												0 = unlimited{user.customQuota ? " · custom" : ""}
											</div>
											<div className="quota-edit" style={{ marginTop: 8 }}>
												<input
													type="number"
													min={0}
													value={videoDraft[user.id] ?? String(user.maxVideos ?? 0)}
													onChange={(event) =>
														setVideoDraft((current) => ({ ...current, [user.id]: event.target.value }))
													}
													aria-label={`Maximum recordings for ${user.email}`}
												/>
												<button
													type="button"
													className="rbtn rbtn-ghost rbtn-sm"
													onClick={() =>
														void act(`m${user.id}`, async () => {
															await api(`/api/admin/users/${encodeURIComponent(user.id)}`, {
																method: "PATCH",
																body: JSON.stringify({
																	maxVideos: Math.max(0, Math.floor(Number(videoDraft[user.id] ?? user.maxVideos ?? 0))),
																}),
															});
															setVideoDraft((current) => {
																const next = { ...current };
																delete next[user.id];
																return next;
															});
														})
													}
												>
													Save
												</button>
												{user.customMaxVideos && (
													<button
														type="button"
														className="rbtn rbtn-ghost rbtn-sm"
														title="Back to the default"
														onClick={() =>
															void act(`m${user.id}`, () =>
																api(`/api/admin/users/${encodeURIComponent(user.id)}`, {
																	method: "PATCH",
																	body: JSON.stringify({ maxVideos: null }),
																}),
															)
														}
													>
														Reset
													</button>
												)}
											</div>
											<div className="muted" style={{ fontSize: 12 }}>
												max recordings ({user.videos} used){user.customMaxVideos ? " · custom" : ""}
											</div>
										</td>
										<td>
											{user.suspended ? (
												<span className="pill bad" title={user.suspendedReason}>
													Suspended
												</span>
											) : (
												<span className="pill ok">Active</span>
											)}
										</td>
										<td className="muted">{user.lastSeenAt?.slice(0, 10) || "—"}</td>
										<td>
											<div className="actions">
												<button
													type="button"
													className="rbtn rbtn-ghost rbtn-sm"
													onClick={() => void toggleVideos(user)}
												>
													{openVideos === user.id ? "Hide" : "Videos"}
												</button>
												<button
													type="button"
													className="rbtn rbtn-ghost rbtn-sm"
													disabled={busy === `s${user.id}`}
													onClick={() =>
														void act(`s${user.id}`, () =>
															api(`/api/admin/users/${encodeURIComponent(user.id)}`, {
																method: "PATCH",
																body: JSON.stringify({
																	suspended: !user.suspended,
																	reason: user.suspended ? "" : "Suspended by admin",
																}),
															}),
														)
													}
												>
													{user.suspended ? "Restore" : "Suspend"}
												</button>
												<button
													type="button"
													className="rbtn rbtn-danger rbtn-sm"
													onClick={() => {
														setTerminate(user);
														setReason("");
														setPurge(true);
													}}
												>
													Terminate
												</button>
											</div>
										</td>
									</tr>
									{openVideos === user.id && (
										<tr key={`${user.id}-v`} className="admin-videos">
											<td colSpan={7}>
												{videos.length === 0 && <p className="muted">No recordings.</p>}
												{videos.map((video) => (
													<div className="vrow" key={video.share_code}>
														<span>
															<a href={`/s/${video.share_code}`} target="_blank" rel="noreferrer">
																{video.title}
															</a>{" "}
															<span className="muted">
																· {formatBytes(video.file_size)} · {video.view_count} views
															</span>
														</span>
														<button
															type="button"
															className="rbtn rbtn-ghost rbtn-sm"
															onClick={() =>
																void act(`v${video.share_code}`, async () => {
																	await api(`/api/admin/videos/${video.share_code}`, {
																		method: "DELETE",
																	});
																	setVideos((current) =>
																		current.filter((v) => v.share_code !== video.share_code),
																	);
																})
															}
														>
															Delete
														</button>
													</div>
												))}
											</td>
										</tr>
									)}
								</>
							);
						})}
					</tbody>
				</table>
			</div>
			</>
			)}

			{terminate && (
				<div className="dialog-backdrop" role="presentation">
					<div className="dialog" role="dialog" aria-modal="true" aria-labelledby="term-title">
						<h2 id="term-title">Terminate {terminate.email || "this user"}?</h2>
						<p className="muted">
							The account is blocked immediately and can no longer sign in to Reelo.
							This cannot be undone from this screen.
						</p>
						<textarea
							placeholder="Reason (kept in the moderation log)"
							value={reason}
							onChange={(event) => setReason(event.target.value)}
							maxLength={500}
						/>
						<label style={{ display: "flex", gap: 8, alignItems: "center" }}>
							<input
								type="checkbox"
								checked={purge}
								onChange={(event) => setPurge(event.target.checked)}
							/>
							Also permanently delete all of their recordings
						</label>
						<div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 18 }}>
							<button type="button" className="rbtn rbtn-ghost rbtn-sm" onClick={() => setTerminate(null)}>
								Cancel
							</button>
							<button
								type="button"
								className="rbtn rbtn-danger rbtn-sm"
								disabled={busy === `t${terminate.id}`}
								onClick={() => {
									const target = terminate;
									setTerminate(null);
									void act(`t${target.id}`, () =>
										api(`/api/admin/users/${encodeURIComponent(target.id)}/terminate`, {
											method: "POST",
											body: JSON.stringify({ reason: reason.trim(), purge }),
										}),
									);
								}}
							>
								Terminate account
							</button>
						</div>
					</div>
				</div>
			)}
		</main>
	);
}
