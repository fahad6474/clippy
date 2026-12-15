import { createPortal } from "react-dom";
import { useCallback, useEffect, useRef, useState } from "react";
import { savePendingRecording } from "./webBridge";
import { fixWebmDuration } from "./webmDuration";

export const RECORD_EVENT = "reelo:record";

type Phase = "closed" | "setup" | "recording" | "paused" | "saving";

const font = "system-ui, -apple-system, Segoe UI, sans-serif";
const accent = "#5b67d6";

const card: React.CSSProperties = {
	position: "fixed",
	zIndex: 2147483000,
	fontFamily: font,
	color: "#f4f4f8",
	background: "rgba(24,25,33,0.96)",
	border: "1px solid rgba(255,255,255,0.12)",
	borderRadius: 14,
	boxShadow: "0 12px 40px rgba(0,0,0,0.45)",
};

const btn = (primary = false, danger = false): React.CSSProperties => ({
	display: "inline-flex",
	alignItems: "center",
	gap: 6,
	height: 34,
	padding: "0 14px",
	borderRadius: 9,
	border: primary || danger ? "none" : "1px solid rgba(255,255,255,0.16)",
	background: danger ? "#e5484d" : primary ? accent : "transparent",
	color: "#fff",
	fontSize: 13,
	fontWeight: 600,
	cursor: "pointer",
});

function format(ms: number) {
	const s = Math.floor(ms / 1000);
	return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** Puts the recorder in the browser top layer so it stays above the editor's modal dashboard. */
function TopLayer({ children }: { children: React.ReactNode }) {
	const ref = useCallback((node: HTMLDivElement | null) => {
		if (!node) return;
		// The modal dashboard marks everything outside it inert; undo that for the recorder.
		const unlock = () => {
			node.removeAttribute("inert");
			node.removeAttribute("aria-hidden");
		};
		unlock();
		new MutationObserver(unlock).observe(node, {
			attributes: true,
			attributeFilter: ["inert", "aria-hidden"],
		});
		try {
			(node as HTMLElement & { showPopover?: () => void }).showPopover?.();
		} catch {
			// Already open.
		}
	}, []);
	return createPortal(
		<div
			ref={ref}
			data-reelo-recorder=""
			popover="manual"
			style={{
				position: "fixed",
				inset: 0,
				width: "100%",
				height: "100%",
				margin: 0,
				padding: 0,
				border: 0,
				background: "transparent",
				overflow: "visible",
				pointerEvents: "none",
				color: "inherit",
			}}
		>
			<div style={{ pointerEvents: "auto", display: "contents" }}>{children}</div>
		</div>,
		document.body,
	);
}

/** Recorder for Reelo Studio: setup card, live preview, and a control bar (pause / restart / stop). */
export function StudioRecorder() {
	const [phase, setPhase] = useState<Phase>("closed");
	const [mic, setMic] = useState(true);
	const [error, setError] = useState("");
	const [elapsed, setElapsed] = useState(0);
	const stream = useRef<MediaStream | null>(null);
	const recorder = useRef<MediaRecorder | null>(null);
	const chunks = useRef<Blob[]>([]);
	const audioCtx = useRef<AudioContext | null>(null);
	const micStream = useRef<MediaStream | null>(null);
	const preview = useRef<HTMLVideoElement | null>(null);
	const clock = useRef({ startedAt: 0, accumulated: 0 });
	const phaseRef = useRef<Phase>("closed");
	phaseRef.current = phase;

	const cleanup = useCallback(() => {
		stream.current?.getTracks().forEach((track) => track.stop());
		micStream.current?.getTracks().forEach((track) => track.stop());
		void audioCtx.current?.close().catch(() => undefined);
		stream.current = null;
		micStream.current = null;
		audioCtx.current = null;
		recorder.current = null;
		chunks.current = [];
	}, []);

	useEffect(() => {
		const open = () => {
			if (phaseRef.current === "closed") {
				setError("");
				setPhase("setup");
			}
		};
		window.addEventListener(RECORD_EVENT, open);
		if (new URLSearchParams(location.search).get("record") === "1") open();
		return () => window.removeEventListener(RECORD_EVENT, open);
	}, []);

	useEffect(() => {
		if (phase !== "recording") return;
		const timer = window.setInterval(
			() => setElapsed(clock.current.accumulated + (Date.now() - clock.current.startedAt)),
			250,
		);
		return () => window.clearInterval(timer);
	}, [phase]);

	useEffect(() => {
		if (preview.current && stream.current) preview.current.srcObject = stream.current;
	});

	const beginRecorder = useCallback(() => {
		const source = stream.current;
		if (!source) return;
		chunks.current = [];
		const mime = [
			"video/webm;codecs=vp9,opus",
			"video/webm;codecs=vp8,opus",
			"video/webm",
		].find((type) => MediaRecorder.isTypeSupported(type));
		const next = new MediaRecorder(source, {
			...(mime ? { mimeType: mime } : {}),
			videoBitsPerSecond: 6_000_000,
		});
		next.ondataavailable = (event) => {
			if (event.data.size) chunks.current.push(event.data);
		};
		next.start(1000);
		recorder.current = next;
		clock.current = { startedAt: Date.now(), accumulated: 0 };
		setElapsed(0);
		setPhase("recording");
	}, []);

	const start = async () => {
		setError("");
		try {
			const screen = await navigator.mediaDevices.getDisplayMedia({
				video: { frameRate: 30 },
				audio: true,
			});
			const tracks: MediaStreamTrack[] = [...screen.getVideoTracks()];
			let micAudio: MediaStream | null = null;
			if (mic) {
				try {
					micAudio = await navigator.mediaDevices.getUserMedia({
						audio: { echoCancellation: true, noiseSuppression: true },
					});
				} catch {
					setError("Microphone unavailable, recording without it.");
				}
			}
			const ctx = new AudioContext();
			const destination = ctx.createMediaStreamDestination();
			if (screen.getAudioTracks().length)
				ctx.createMediaStreamSource(new MediaStream(screen.getAudioTracks())).connect(
					destination,
				);
			if (micAudio) ctx.createMediaStreamSource(micAudio).connect(destination);
			tracks.push(...destination.stream.getAudioTracks());
			stream.current = new MediaStream(tracks);
			micStream.current = micAudio;
			audioCtx.current = ctx;
			screen.getVideoTracks()[0].addEventListener("ended", () => void stop());
			beginRecorder();
		} catch (err) {
			cleanup();
			setError(
				err instanceof Error && err.name === "NotAllowedError"
					? "Screen sharing was cancelled."
					: "Could not start recording.",
			);
		}
	};

	const togglePause = () => {
		const rec = recorder.current;
		if (!rec) return;
		if (rec.state === "recording") {
			rec.pause();
			clock.current.accumulated += Date.now() - clock.current.startedAt;
			setPhase("paused");
		} else if (rec.state === "paused") {
			rec.resume();
			clock.current.startedAt = Date.now();
			setPhase("recording");
		}
	};

	const restart = () => {
		const rec = recorder.current;
		if (rec) {
			rec.ondataavailable = null;
			if (rec.state !== "inactive") rec.stop();
		}
		beginRecorder();
	};

	const stop = async () => {
		const rec = recorder.current;
		if (!rec || phaseRef.current === "saving") return;
		setPhase("saving");
		const total =
			clock.current.accumulated +
			(rec.state === "recording" ? Date.now() - clock.current.startedAt : 0);
		await new Promise<void>((resolve) => {
			rec.onstop = () => resolve();
			if (rec.state !== "inactive") rec.stop();
			else resolve();
		});
		const raw = new Blob(chunks.current, { type: "video/webm" });
		cleanup();
		try {
			const blob = await fixWebmDuration(raw, total).catch(() => raw);
			await savePendingRecording({ blob, title: `Recording ${new Date().toLocaleString()}` });
			window.location.href = "/studio/";
		} catch {
			setError("Could not save the recording.");
			setPhase("closed");
		}
	};

	const cancel = () => {
		const rec = recorder.current;
		if (rec) {
			rec.ondataavailable = null;
			if (rec.state !== "inactive") rec.stop();
		}
		cleanup();
		setPhase("closed");
	};

	// The editor's modal swallows clicks and treats them as "outside"; handle ours at window level.
	const actions = useRef<Record<string, (el: HTMLElement) => void>>({});
	actions.current = {
		cancel,
		start: () => void start(),
		pause: togglePause,
		restart,
		stop: () => void stop(),
		mic: (el) => setMic((el as HTMLInputElement).checked),
	};
	useEffect(() => {
		const inside = (e: Event) =>
			e.target instanceof Element && e.target.closest("[data-reelo-recorder]");
		const guard = (e: Event) => {
			if (inside(e)) e.stopPropagation();
		};
		const click = (e: Event) => {
			if (!inside(e)) return;
			e.stopPropagation();
			const el = (e.target as Element).closest("[data-act]") as HTMLElement | null;
			if (el && !(el as HTMLButtonElement).disabled) actions.current[el.dataset.act!]?.(el);
		};
		const guarded = [
			"pointerdown",
			"pointerup",
			"mousedown",
			"mouseup",
			"touchstart",
			"touchend",
		];
		for (const type of guarded) window.addEventListener(type, guard, true);
		window.addEventListener("click", click, true);
		return () => {
			for (const type of guarded) window.removeEventListener(type, guard, true);
			window.removeEventListener("click", click, true);
		};
	}, []);

	if (phase === "closed") return null;

	if (phase === "setup")
		return (
			<TopLayer>
				<div
					style={{
						position: "fixed",
						inset: 0,
						zIndex: 2147483000,
						background: "rgba(0,0,0,0.55)",
						display: "grid",
						placeItems: "center",
						fontFamily: font,
					}}
				>
					<div style={{ ...card, position: "static", width: 360, padding: 22 }}>
						<div style={{ fontSize: 17, fontWeight: 700 }}>Record your screen</div>
						<p
							style={{
								fontSize: 13,
								opacity: 0.7,
								lineHeight: 1.5,
								margin: "8px 0 14px",
							}}
						>
							Pick a tab, window or screen. You can pause, restart and watch a live
							preview while recording, then edit it right here.
						</p>
						<label
							style={{
								display: "flex",
								gap: 8,
								alignItems: "center",
								fontSize: 13,
								marginBottom: 14,
							}}
						>
							<input type="checkbox" defaultChecked={mic} data-act="mic" />
							Record microphone
						</label>
						{error && (
							<div style={{ color: "#ff8a8e", fontSize: 12, marginBottom: 10 }}>
								{error}
							</div>
						)}
						<div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
							<button type="button" style={btn()} data-act="cancel">
								Cancel
							</button>
							<button type="button" style={btn(true)} data-act="start">
								Choose screen &amp; start
							</button>
						</div>
					</div>
				</div>
			</TopLayer>
		);

	return (
		<TopLayer>
			<div style={{ ...card, right: 20, top: 20, width: 260, padding: 8 }}>
				<div style={{ fontSize: 11, opacity: 0.6, margin: "2px 4px 6px" }}>
					Live preview
				</div>
				<video
					ref={preview}
					autoPlay
					muted
					playsInline
					style={{ width: "100%", borderRadius: 8, background: "#000", display: "block" }}
				/>
			</div>
			<div
				style={{
					...card,
					left: "50%",
					bottom: 24,
					transform: "translateX(-50%)",
					display: "flex",
					alignItems: "center",
					gap: 10,
					padding: "10px 14px",
				}}
			>
				<span
					style={{
						width: 10,
						height: 10,
						borderRadius: 99,
						background: phase === "recording" ? "#e5484d" : "#888",
					}}
				/>
				<span style={{ fontVariantNumeric: "tabular-nums", fontWeight: 700, minWidth: 48 }}>
					{format(elapsed)}
				</span>
				<button type="button" style={btn()} data-act="pause" disabled={phase === "saving"}>
					{phase === "paused" ? "Resume" : "Pause"}
				</button>
				<button
					type="button"
					style={btn()}
					data-act="restart"
					disabled={phase === "saving"}
				>
					Restart
				</button>
				<button type="button" style={btn()} data-act="cancel" disabled={phase === "saving"}>
					Discard
				</button>
				<button type="button" style={btn(false, true)} data-act="stop">
					{phase === "saving" ? "Saving…" : "Stop & edit"}
				</button>
			</div>
		</TopLayer>
	);
}
