import { Button } from "@heroui/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { savePendingRecording } from "../../../../../../src/web/webBridge";
import { fixWebmDuration } from "../../../../../../src/web/webmDuration";

// Browser screen recorder. Records the screen (and optionally the microphone) with
// MediaRecorder, then uploads through the same /api/upload flow as the desktop app.
const MAX_SECONDS = 5 * 60; // keeps a recording well under the 100 MB request limit
const VIDEO_BPS = 2_000_000;

type Phase = "idle" | "recording" | "review" | "uploading" | "done";

function pickMime() {
	const options = [
		"video/webm;codecs=vp9,opus",
		"video/webm;codecs=vp8,opus",
		"video/webm",
		"video/mp4",
	];
	return options.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}

function fmt(seconds: number) {
	const m = Math.floor(seconds / 60);
	return `${m}:${String(seconds % 60).padStart(2, "0")}`;
}

export default function WebRecorder({
	accessToken,
	onClose,
	onUploaded,
}: {
	accessToken?: string;
	onClose: () => void;
	onUploaded: () => void;
}) {
	const [phase, setPhase] = useState<Phase>("idle");
	const [mic, setMic] = useState(true);
	const [elapsed, setElapsed] = useState(0);
	const [title, setTitle] = useState("");
	const [error, setError] = useState("");
	const [shareUrl, setShareUrl] = useState("");
	const [copied, setCopied] = useState(false);
	const [previewUrl, setPreviewUrl] = useState("");
	const recorder = useRef<MediaRecorder | null>(null);
	const chunks = useRef<Blob[]>([]);
	const streams = useRef<MediaStream[]>([]);
	const audioCtx = useRef<AudioContext | null>(null);
	const timer = useRef<number | null>(null);
	const startedAt = useRef(0);
	const blobRef = useRef<Blob | null>(null);
	const meta = useRef({ width: 0, height: 0, duration: 0 });
	const supported =
		typeof navigator !== "undefined" &&
		!!navigator.mediaDevices?.getDisplayMedia &&
		typeof MediaRecorder !== "undefined";

	const cleanup = useCallback(() => {
		if (timer.current) window.clearInterval(timer.current);
		timer.current = null;
		for (const stream of streams.current) for (const t of stream.getTracks()) t.stop();
		streams.current = [];
		void audioCtx.current?.close().catch(() => {});
		audioCtx.current = null;
	}, []);
	useEffect(
		() => () => {
			cleanup();
			if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
		},
		[cleanup],
	);
	useEffect(
		() => () => {
			if (previewUrl) URL.revokeObjectURL(previewUrl);
		},
		[previewUrl],
	);

	const stop = useCallback(() => {
		if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
	}, []);

	async function start() {
		setError("");
		try {
			const screen = await navigator.mediaDevices.getDisplayMedia({
				video: { frameRate: 30 },
				audio: true,
			});
			streams.current.push(screen);
			let micStream: MediaStream | null = null;
			if (mic) {
				try {
					micStream = await navigator.mediaDevices.getUserMedia({
						audio: { echoCancellation: true, noiseSuppression: true },
					});
					streams.current.push(micStream);
				} catch {
					setError("Microphone unavailable, recording without it.");
				}
			}
			const out = new MediaStream(screen.getVideoTracks());
			const audioSources = [screen, micStream].filter(
				(s): s is MediaStream => !!s && s.getAudioTracks().length > 0,
			);
			if (audioSources.length) {
				const ctx = new AudioContext();
				audioCtx.current = ctx;
				const dest = ctx.createMediaStreamDestination();
				for (const source of audioSources) ctx.createMediaStreamSource(source).connect(dest);
				for (const track of dest.stream.getAudioTracks()) out.addTrack(track);
			}
			const settings = screen.getVideoTracks()[0].getSettings();
			meta.current = { width: settings.width || 0, height: settings.height || 0, duration: 0 };
			const mimeType = pickMime();
			const rec = new MediaRecorder(out, {
				...(mimeType ? { mimeType } : {}),
				videoBitsPerSecond: VIDEO_BPS,
				audioBitsPerSecond: 96_000,
			});
			chunks.current = [];
			rec.ondataavailable = (event) => {
				if (event.data.size) chunks.current.push(event.data);
			};
			rec.onstop = async () => {
				const seconds = Math.max(1, Math.round((Date.now() - startedAt.current) / 1000));
				meta.current.duration = seconds;
				cleanup();
				let blob = new Blob(chunks.current, { type: rec.mimeType || "video/webm" });
				// MediaRecorder writes WebM without a duration, which breaks seeking and editing.
				if (blob.type.includes("webm")) {
					try {
						blob = await fixWebmDuration(blob, Date.now() - startedAt.current);
					} catch (cause) {
						console.warn("[reelo] could not patch WebM duration", cause);
					}
				}
				blobRef.current = blob;
				setPreviewUrl(URL.createObjectURL(blob));
				setTitle(`Recording ${new Date().toLocaleString()}`);
				setPhase("review");
			};
			// Stop when the user clicks the browser's own "Stop sharing" button.
			screen.getVideoTracks()[0].addEventListener("ended", stop);
			recorder.current = rec;
			startedAt.current = Date.now();
			rec.start(1000);
			setElapsed(0);
			setPhase("recording");
			timer.current = window.setInterval(() => {
				const s = Math.round((Date.now() - startedAt.current) / 1000);
				setElapsed(s);
				if (s >= MAX_SECONDS) stop();
			}, 500);
		} catch (cause) {
			cleanup();
			const denied = cause instanceof DOMException && cause.name === "NotAllowedError";
			if (!denied) setError("Could not start recording in this browser.");
		}
	}

	async function thumbnail(): Promise<Blob | null> {
		return new Promise((resolve) => {
			const video = document.createElement("video");
			video.muted = true;
			video.src = previewUrl;
			video.onloadeddata = () => {
				video.currentTime = Math.min(0.5, (video.duration || 1) / 2);
			};
			video.onseeked = () => {
				const canvas = document.createElement("canvas");
				canvas.width = 640;
				canvas.height = Math.round(640 * ((video.videoHeight || 9) / (video.videoWidth || 16)));
				canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
				canvas.toBlob((blob) => resolve(blob), "image/jpeg", 0.8);
			};
			video.onerror = () => resolve(null);
			window.setTimeout(() => resolve(null), 4000);
		});
	}

	async function upload() {
		const blob = blobRef.current;
		if (!blob || !accessToken) return;
		setError("");
		setPhase("uploading");
		const headers = { Authorization: `Bearer ${accessToken}` };
		try {
			const create = await fetch("/api/upload", {
				method: "POST",
				headers: { ...headers, "Content-Type": "application/json" },
				body: JSON.stringify({
					title: title.trim() || "Untitled recording",
					duration: meta.current.duration,
					width: meta.current.width,
					height: meta.current.height,
					hasWebcam: false,
					fileSize: blob.size,
				}),
			});
			const init = await create.json().catch(() => ({}));
			if (!create.ok) throw new Error(init.error || "Could not start upload");
			const put = await fetch(init.uploadURL, {
				method: "PUT",
				headers: { ...headers, "Content-Type": blob.type || "video/webm" },
				body: blob,
			});
			if (!put.ok) {
				const body = await put.json().catch(() => ({}));
				throw new Error(body.error || "Upload failed");
			}
			const thumb = await thumbnail();
			if (thumb)
				await fetch(`/api/upload-thumbnail/${init.shareCode}`, {
					method: "PUT",
					headers: { ...headers, "Content-Type": "image/jpeg" },
					body: thumb,
				}).catch(() => {});
			const done = await fetch(`/api/metadata/${init.shareCode}`, {
				method: "POST",
				headers: { ...headers, "Content-Type": "application/json" },
				body: JSON.stringify({ title: title.trim() || undefined }),
			});
			if (!done.ok) throw new Error("Could not finish upload");
			setShareUrl(init.shareURL);
			setPhase("done");
			onUploaded();
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Upload failed");
			setPhase("review");
		}
	}

	async function editInStudio() {
		const blob = blobRef.current;
		if (!blob) return;
		await savePendingRecording({ blob, title: title.trim() });
		window.location.href = "/studio/";
	}

	function discard() {
		blobRef.current = null;
		setPreviewUrl("");
		setPhase("idle");
	}

	return (
		<div
			role="dialog"
			aria-modal="true"
			aria-label="Record your screen"
			className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
		>
			<div className="w-full max-w-lg rounded-3xl bg-surface p-6 text-foreground shadow-2xl">
				<div className="mb-4 flex items-center justify-between">
					<h2 className="text-lg font-semibold">Record your screen</h2>
					{phase !== "recording" && phase !== "uploading" && (
						<Button size="sm" variant="ghost" onPress={onClose}>
							Close
						</Button>
					)}
				</div>

				{!supported && (
					<p className="text-sm text-muted">
						Screen recording is not supported in this browser. Use a recent version of
						Chrome, Edge or Firefox on a computer.
					</p>
				)}

				{supported && phase === "idle" && (
					<div className="space-y-4">
						<p className="text-sm text-muted">
							Pick a screen, window or browser tab. Add your voice with the microphone, then
							stop whenever you like. Recordings up to 5 minutes.
						</p>
						<label className="flex items-center gap-2 text-sm">
							<input
								type="checkbox"
								checked={mic}
								onChange={(event) => setMic(event.target.checked)}
							/>
							Record my microphone
						</label>
						<Button className="w-full" variant="primary" onPress={() => void start()}>
							Start recording
						</Button>
					</div>
				)}

				{phase === "recording" && (
					<div className="space-y-4 text-center">
						<div className="flex items-center justify-center gap-2 text-2xl font-semibold tabular-nums">
							<span className="size-3 animate-pulse rounded-full bg-red-500" />
							{fmt(elapsed)}
						</div>
						<p className="text-sm text-muted">Recording. Stops automatically at 5:00.</p>
						<Button className="w-full" variant="danger" onPress={stop}>
							Stop recording
						</Button>
					</div>
				)}

				{(phase === "review" || phase === "uploading") && (
					<div className="space-y-4">
						<video
							src={previewUrl}
							controls
							className="aspect-video w-full rounded-xl bg-black"
							playsInline
						/>
						<label className="block space-y-1 text-sm">
							<span className="text-muted">Title</span>
							<input
								value={title}
								maxLength={200}
								disabled={phase === "uploading"}
								onChange={(event) => setTitle(event.target.value)}
								className="w-full rounded-xl border border-border bg-background px-3 py-2"
							/>
						</label>
						<div className="flex flex-wrap gap-2">
							<Button
								className="flex-1"
								variant="primary"
								isDisabled={phase === "uploading"}
								onPress={() => void editInStudio()}
							>
								Edit in Studio
							</Button>
							<Button
								className="flex-1"
								variant="secondary"
								isDisabled={phase === "uploading" || !accessToken}
								onPress={() => void upload()}
							>
								{phase === "uploading" ? "Uploading…" : "Upload as is"}
							</Button>
							<Button variant="ghost" isDisabled={phase === "uploading"} onPress={discard}>
								Discard
							</Button>
						</div>
					</div>
				)}

				{phase === "done" && (
					<div className="space-y-4">
						<p className="text-sm">Your recording is ready. Share this link:</p>
						<input
							readOnly
							value={shareUrl}
							onFocus={(event) => event.currentTarget.select()}
							className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm"
						/>
						<div className="flex gap-2">
							<Button
								className="flex-1"
								variant="primary"
								onPress={() => {
									void navigator.clipboard?.writeText(shareUrl);
									setCopied(true);
								}}
							>
								{copied ? "Copied" : "Copy link"}
							</Button>
							<Button variant="secondary" onPress={() => window.open(shareUrl, "_blank")}>
								Open
							</Button>
							<Button variant="ghost" onPress={discard}>
								Record another
							</Button>
						</div>
					</div>
				)}

				{error && (
					<p role="alert" className="mt-3 text-sm text-danger">
						{error}
					</p>
				)}
			</div>
		</div>
	);
}
