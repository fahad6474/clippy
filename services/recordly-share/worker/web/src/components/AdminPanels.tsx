import { useCallback, useEffect, useState } from "react";

type Api = (path: string, init?: RequestInit) => Promise<any>;
type Point = {
	day: string;
	signups: number;
	uploads: number;
	uploadedBytes: number;
	comments: number;
	storageBytes: number;
};

function fmtBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
	const mb = bytes / 1048576;
	if (mb < 1) return `${(bytes / 1024).toFixed(0)} KB`;
	if (mb < 1024) return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
	return `${(mb / 1024).toFixed(2)} GB`;
}

// Small dependency-free SVG chart: bars or a filled line.
function Chart({
	title,
	values,
	days,
	kind,
	format,
	color = "#5b67d6",
}: {
	title: string;
	values: number[];
	days: string[];
	kind: "bars" | "line";
	format: (n: number) => string;
	color?: string;
}) {
	const [hover, setHover] = useState<number | null>(null);
	const W = 520;
	const H = 150;
	const max = Math.max(1, ...values);
	const step = W / Math.max(1, values.length);
	const y = (v: number) => H - 8 - (v / max) * (H - 24);
	const total = kind === "bars" ? values.reduce((a, b) => a + b, 0) : (values.at(-1) ?? 0);
	const line = values.map((v, i) => `${(i + 0.5) * step},${y(v)}`).join(" ");
	return (
		<div className="chart-card">
			<div className="chart-head">
				<span>{title}</span>
				<strong>{hover !== null ? `${format(values[hover])} · ${days[hover]}` : format(total)}</strong>
			</div>
			<svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title} onMouseLeave={() => setHover(null)}>
				{[0.25, 0.5, 0.75].map((f) => (
					<line key={f} x1="0" x2={W} y1={H - 8 - f * (H - 24)} y2={H - 8 - f * (H - 24)} stroke="currentColor" opacity=".08" />
				))}
				{kind === "bars" ? (
					values.map((v, i) => (
						<rect
							key={days[i]}
							x={i * step + step * 0.15}
							width={step * 0.7}
							y={y(v)}
							height={Math.max(v ? 2 : 0, H - 8 - y(v))}
							rx="3"
							fill={color}
							opacity={hover === null || hover === i ? 1 : 0.45}
							onMouseEnter={() => setHover(i)}
						/>
					))
				) : (
					<>
						<polygon points={`${0.5 * step},${H - 8} ${line} ${(values.length - 0.5) * step},${H - 8}`} fill={color} opacity=".15" />
						<polyline points={line} fill="none" stroke={color} strokeWidth="2.5" strokeLinejoin="round" />
						{values.map((_, i) => (
							<rect key={days[i]} x={i * step} width={step} y="0" height={H} fill="transparent" onMouseEnter={() => setHover(i)} />
						))}
						{hover !== null && <circle cx={(hover + 0.5) * step} cy={y(values[hover])} r="4.5" fill={color} />}
					</>
				)}
			</svg>
			<div className="chart-axis">
				<span>{days[0]?.slice(5)}</span>
				<span>{days.at(-1)?.slice(5)}</span>
			</div>
		</div>
	);
}

export function Analytics({ api }: { api: Api }) {
	const [days, setDays] = useState(30);
	const [data, setData] = useState<any>(null);
	const [error, setError] = useState("");
	useEffect(() => {
		let active = true;
		setData(null);
		api(`/api/admin/stats?days=${days}`)
			.then((r) => active && setData(r))
			.catch((e) => active && setError(e.message));
		return () => {
			active = false;
		};
	}, [api, days]);
	if (error) return <div className="admin-note">{error}</div>;
	if (!data) return <p className="muted">Loading charts…</p>;
	const series: Point[] = data.series;
	const labels = series.map((p) => p.day);
	return (
		<>
			<div className="tools" style={{ gap: 8 }}>
				{[7, 30, 90].map((d) => (
					<button key={d} type="button" className={`rbtn rbtn-sm ${days === d ? "rbtn-primary" : "rbtn-ghost"}`} onClick={() => setDays(d)}>
						{d} days
					</button>
				))}
			</div>
			<div className="chart-grid">
				<Chart title="New users" kind="bars" days={labels} values={series.map((p) => p.signups)} format={(n) => String(n)} />
				<Chart title="New recordings" kind="bars" days={labels} values={series.map((p) => p.uploads)} format={(n) => String(n)} color="#3fa7a0" />
				<Chart title="Storage used" kind="line" days={labels} values={series.map((p) => p.storageBytes)} format={fmtBytes} color="#d6885b" />
				<Chart title="Comments" kind="bars" days={labels} values={series.map((p) => p.comments)} format={(n) => String(n)} color="#a45bd6" />
			</div>
			<div className="chart-grid">
				<div className="chart-card">
					<div className="chart-head"><span>Top users by storage</span></div>
					{data.topUsers.length === 0 && <p className="muted">No recordings yet.</p>}
					{data.topUsers.map((u: any) => (
						<div key={u.email} className="toprow">
							<span>{u.name || u.email}<small className="muted"> · {u.videos} rec.</small></span>
							<strong>{fmtBytes(u.bytes)}</strong>
						</div>
					))}
				</div>
				<div className="chart-card">
					<div className="chart-head"><span>Content</span></div>
					<div className="toprow"><span>Recorded minutes</span><strong>{data.totalMinutes}</strong></div>
					<div className="toprow"><span>Recordings with a transcript</span><strong>{data.videosWithTranscript} / {data.totalVideos}</strong></div>
				</div>
			</div>
		</>
	);
}

export function AllRecordings({ api, onDeleted }: { api: Api; onDeleted: () => void }) {
	const [rows, setRows] = useState<any[] | null>(null);
	const [error, setError] = useState("");
	const load = useCallback(() => api("/api/admin/videos?limit=100").then((r) => setRows(r.videos)).catch((e) => setError(e.message)), [api]);
	useEffect(() => void load(), [load]);
	if (error) return <div className="admin-note">{error}</div>;
	if (!rows) return <p className="muted">Loading…</p>;
	const stuck = rows.filter((v) => v.complete === false).length;
	return (
		<>
		{stuck > 0 && (
			<div className="admin-note">
				{stuck} unfinished upload{stuck === 1 ? "" : "s"} (failed or cancelled) still count toward storage for 2 hours.{" "}
				<button type="button" className="rbtn rbtn-primary rbtn-sm" onClick={async () => {
					await api("/api/admin/purge-stuck", { method: "POST" }).catch((e) => setError(e.message));
					await load();
					onDeleted();
				}}>Clean up now</button>
			</div>
		)}
		<div className="table-wrap">
			<table className="users">
				<thead><tr><th>Recording</th><th>Owner</th><th>Size</th><th>Views</th><th>Comments</th><th>Transcript</th><th>Created</th><th /></tr></thead>
				<tbody>
					{rows.length === 0 && <tr><td colSpan={8} className="muted">No recordings yet.</td></tr>}
					{rows.map((v) => (
						<tr key={v.shareCode}>
							<td><a href={`/s/${v.shareCode}`} target="_blank" rel="noreferrer">{v.title}</a>{v.complete === false && <span className="pill bad" style={{ marginLeft: 8 }}>Unfinished</span>}</td>
							<td className="muted">{v.owner || "—"}</td>
							<td>{fmtBytes(v.bytes)}</td>
							<td>{v.views}</td>
							<td>{v.comments}</td>
							<td>{v.hasTranscript ? <span className="pill ok">Yes</span> : <span className="muted">No</span>}</td>
							<td className="muted">{v.createdAt?.slice(0, 10)}</td>
							<td>
								<button type="button" className="rbtn rbtn-ghost rbtn-sm" onClick={async () => {
									if (!confirm(`Delete "${v.title}" permanently?`)) return;
									await api(`/api/admin/videos/${v.shareCode}`, { method: "DELETE" }).catch((e) => setError(e.message));
									await load();
									onDeleted();
								}}>Delete</button>
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
		</>
	);
}

export function AllComments({ api }: { api: Api }) {
	const [rows, setRows] = useState<any[] | null>(null);
	const [error, setError] = useState("");
	const load = useCallback(() => api("/api/admin/comments?limit=100").then((r) => setRows(r.comments)).catch((e) => setError(e.message)), [api]);
	useEffect(() => void load(), [load]);
	if (error) return <div className="admin-note">{error}</div>;
	if (!rows) return <p className="muted">Loading…</p>;
	return (
		<div className="table-wrap">
			<table className="users">
				<thead><tr><th>Comment</th><th>Author</th><th>On recording</th><th>Posted</th><th /></tr></thead>
				<tbody>
					{rows.length === 0 && <tr><td colSpan={5} className="muted">No comments yet.</td></tr>}
					{rows.map((c) => (
						<tr key={c.id}>
							<td style={{ maxWidth: 380, whiteSpace: "pre-wrap" }}>{c.text}</td>
							<td>{c.author}</td>
							<td><a href={`/s/${c.shareCode}`} target="_blank" rel="noreferrer">{c.videoTitle}</a></td>
							<td className="muted">{c.createdAt?.slice(0, 16).replace("T", " ")}</td>
							<td>
								<button type="button" className="rbtn rbtn-ghost rbtn-sm" onClick={async () => {
									if (!confirm("Delete this comment?")) return;
									await api(`/api/admin/comments/${c.id}`, { method: "DELETE" }).catch((e) => setError(e.message));
									await load();
								}}>Delete</button>
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

const ACTION_LABEL: Record<string, string> = {
	"delete-recording": "Deleted recording",
	"expire-recording": "Recording expired",
	"delete-comment": "Deleted comment",
	"set-quota": "Changed storage quota",
	"set-max-recordings": "Changed recording limit",
	"suspend-account": "Suspended account",
	"restore-account": "Restored account",
	"terminate-account": "Terminated account",
};

export function AuditLog({ api }: { api: Api }) {
	const [rows, setRows] = useState<any[] | null>(null);
	const [next, setNext] = useState<number | null>(null);
	const [action, setAction] = useState("");
	const [q, setQ] = useState("");
	const [error, setError] = useState("");
	const load = useCallback(
		(before?: number) => {
			const params = new URLSearchParams({ limit: "50" });
			if (action) params.set("action", action);
			if (q.trim()) params.set("q", q.trim());
			if (before) params.set("before", String(before));
			return api(`/api/admin/audit?${params}`)
				.then((r) => {
					setRows((cur) => (before && cur ? [...cur, ...r.entries] : r.entries));
					setNext(r.next);
				})
				.catch((e) => setError(e.message));
		},
		[api, action, q],
	);
	useEffect(() => {
		const t = setTimeout(() => void load(), 200);
		return () => clearTimeout(t);
	}, [load]);
	return (
		<>
			<div className="tools">
				<input type="search" placeholder="Search by person, recording or detail…" value={q} onChange={(e) => setQ(e.target.value)} />
				<select value={action} onChange={(e) => setAction(e.target.value)} aria-label="Filter by action">
					<option value="">All actions</option>
					{Object.entries(ACTION_LABEL).map(([k, v]) => (
						<option key={k} value={k}>{v}</option>
					))}
				</select>
			</div>
			{error && <div className="admin-note">{error}</div>}
			{!rows ? (
				<p className="muted">Loading…</p>
			) : (
				<div className="table-wrap">
					<table className="users">
						<thead><tr><th>When (UTC)</th><th>Who</th><th>What</th><th>Target</th><th>Details</th></tr></thead>
						<tbody>
							{rows.length === 0 && <tr><td colSpan={5} className="muted">Nothing logged yet. Deletions, quota changes, suspensions and comment removals appear here.</td></tr>}
							{rows.map((e) => (
								<tr key={e.id}>
									<td className="muted">{String(e.at).slice(0, 16).replace("T", " ")}</td>
									<td>{e.actor}{e.role === "admin" && <span className="pill"> admin</span>}</td>
									<td>{ACTION_LABEL[e.action] || e.action}</td>
									<td>{e.target}</td>
									<td className="muted" style={{ maxWidth: 360, whiteSpace: "pre-wrap" }}>{e.detail}</td>
								</tr>
							))}
						</tbody>
					</table>
					{next && <button type="button" className="rbtn rbtn-ghost rbtn-sm" onClick={() => void load(next)}>Load more</button>}
				</div>
			)}
		</>
	);
}
