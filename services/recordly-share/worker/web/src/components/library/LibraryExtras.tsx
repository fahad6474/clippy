import { useEffect, useState } from "react";

const auth = (token?: string) => (token ? { headers: { Authorization: `Bearer ${token}` } } : {});
const mb = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.round(n / 1024 ** 2)} MB`);
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export function UsageMeter({ token, count }: { token?: string; count: number }) {
	const [u, setU] = useState<{ usedBytes: number | null; quotaBytes: number; unlimited: boolean } | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: refresh when the recording count changes.
	useEffect(() => {
		if (!token) return;
		fetch("/api/usage", auth(token))
			.then((r) => (r.ok ? r.json() : null))
			.then(setU)
			.catch(() => undefined);
	}, [token, count]);
	if (!u || u.usedBytes === null) return null;
	const pct = u.unlimited ? 0 : Math.min(100, (u.usedBytes / Math.max(1, u.quotaBytes)) * 100);
	return (
		<div className="usage-meter" title="Storage used by your recordings">
			<div className="usage-row">
				<span>Storage</span>
				<span>
					{mb(u.usedBytes)}
					{u.unlimited ? "" : ` of ${mb(u.quotaBytes)}`}
				</span>
			</div>
			<div className="usage-bar">
				<i style={{ width: `${pct}%` }} className={pct > 90 ? "hot" : ""} />
			</div>
		</div>
	);
}

type Match = { shareCode: string; title: string; start: number; text: string };

export function TranscriptMatches({ token, query }: { token?: string; query: string }) {
	const [matches, setMatches] = useState<Match[]>([]);
	const q = query.trim();
	useEffect(() => {
		if (q.length < 2) {
			setMatches([]);
			return;
		}
		const ctl = new AbortController();
		const timer = setTimeout(() => {
			fetch(`/api/library/search?q=${encodeURIComponent(q)}`, { ...auth(token), signal: ctl.signal, credentials: "include" })
				.then((r) => (r.ok ? r.json() : { matches: [] }))
				.then((d) => setMatches(d.matches || []))
				.catch(() => undefined);
		}, 250);
		return () => {
			clearTimeout(timer);
			ctl.abort();
		};
	}, [q, token]);
	if (!matches.length) return null;
	const lower = q.toLowerCase();
	return (
		<section className="tmatches" aria-label="Matches in transcripts">
			<h2>Found in transcripts</h2>
			<ul>
				{matches.map((m, i) => {
					const at = m.text.toLowerCase().indexOf(lower);
					return (
						<li key={`${m.shareCode}-${m.start}-${i}`}>
							<a href={`/s/${m.shareCode}?t=${Math.floor(m.start)}`} target="_blank" rel="noopener noreferrer">
								<span className="tm-time">{clock(m.start)}</span>
								<span className="tm-body">
									<b>{m.title}</b>
									<span>
										{at < 0 ? (
											m.text
										) : (
											<>
												{m.text.slice(0, at)}
												<mark>{m.text.slice(at, at + q.length)}</mark>
												{m.text.slice(at + q.length)}
											</>
										)}
									</span>
								</span>
							</a>
						</li>
					);
				})}
			</ul>
		</section>
	);
}

type Rel = {
	available: boolean;
	version?: string;
	windows?: { url: string; size: number } | null;
	macArm?: { url: string; size: number } | null;
	macIntel?: { url: string; size: number } | null;
	linux?: { url: string; size: number } | null;
};

const Ico = ({ d }: { d: string }) => (
	<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
		<path d={d} />
	</svg>
);

export function AppsPanel() {
	const [rel, setRel] = useState<Rel | null>(null);
	useEffect(() => {
		fetch("/api/desktop-release")
			.then((r) => r.json())
			.then(setRel)
			.catch(() => setRel({ available: false }));
	}, []);
	const dl = (label: string, f?: { url: string; size: number } | null) =>
		f ? (
			<a className="rbtn rbtn-primary rbtn-sm" href={f.url}>
				{label} · {mb(f.size)}
			</a>
		) : null;
	const any = rel?.available && (rel.windows || rel.macArm || rel.macIntel || rel.linux);
	return (
		<div className="apps-panel">
			<h1>Get Reelo everywhere</h1>
			<p className="apps-sub">Record from the browser, the Chrome extension or the desktop app. Everything lands in this library.</p>
			<div className="apps-grid">
				<section className="app-card">
					<Ico d="M3 5h18v11H3zM8 20h8M12 16v4" />
					<h2>Desktop app {rel?.version ? <small>{rel.version}</small> : null}</h2>
					<p>Record your whole screen with auto-zoom and cursor effects. Sign in with your Reelo account and Publish sends the recording straight to this library.</p>
					{any ? (
						<div className="app-actions">
							{dl("Windows", rel?.windows)}
							{dl("macOS (Apple silicon)", rel?.macArm)}
							{dl("macOS (Intel)", rel?.macIntel)}
							{dl("Linux", rel?.linux)}
						</div>
					) : (
						<p className="app-note">{rel ? "Installers are being prepared and will appear here once the first release is published." : "Checking for the latest release…"}</p>
					)}
				</section>
				<section className="app-card">
					<Ico d="M12 3a9 9 0 100 18 9 9 0 000-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" />
					<h2>Chrome extension</h2>
					<p>Record a tab, your screen or your camera in one click and get a share link when you stop. Load it from chrome://extensions with Developer mode on.</p>
					<div className="app-actions">
						<a className="rbtn rbtn-primary rbtn-sm" href="/reelo-extension.zip" download>Download extension</a>
					</div>
				</section>
				<section className="app-card">
					<Ico d="M4 5h16v14H4zM9 9l6 3-6 3z" />
					<h2>Reelo Studio (browser)</h2>
					<p>The full editor with zoom, cursor, wallpapers and captions, right in your browser. Nothing to install.</p>
					<div className="app-actions">
						<a className="rbtn rbtn-primary rbtn-sm" href="/studio/?record=1">Open Studio</a>
					</div>
				</section>
			</div>
		</div>
	);
}
