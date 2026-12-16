// Browsers cannot see the cursor inside a screen recording, so recordings made in Studio or imported
// as files arrive without cursor data. This estimates "where the action is" from the picture itself:
// it compares frames, finds where pixels change (typing, clicks, menus opening, pages updating) and
// turns bursts of change into click-like events, which is what auto-zoom needs. The cursor overlay is
// hidden for estimated data because the points are not a real pointer path.

export type EstimatedCursorSample = {
	timeMs: number;
	cx: number;
	cy: number;
	interactionType?: "move" | "click";
	cursorVisible?: boolean;
};

const cache = new Map<string, Promise<EstimatedCursorSample[]>>();

function seek(video: HTMLVideoElement, time: number) {
	return new Promise<void>((resolve) => {
		const done = () => {
			video.removeEventListener("seeked", done);
			// The picture is only ready to read once the browser has presented the new frame.
			const rvfc = (video as HTMLVideoElement & {
				requestVideoFrameCallback?: (cb: () => void) => number;
			}).requestVideoFrameCallback;
			const timer = window.setTimeout(resolve, 150);
			if (rvfc)
				rvfc.call(video, () => {
					window.clearTimeout(timer);
					resolve();
				});
		};
		video.addEventListener("seeked", done);
		video.currentTime = time;
	});
}

async function analyse(url: string): Promise<EstimatedCursorSample[]> {
	const video = document.createElement("video");
	video.muted = true;
	video.preload = "auto";
	video.src = url;
	await new Promise<void>((resolve, reject) => {
		video.onloadeddata = () => resolve();
		video.onerror = () => reject(new Error("unreadable"));
	});
	if (!Number.isFinite(video.duration)) {
		// Some WebM files carry no duration; seeking far past the end makes the browser work it out.
		await seek(video, 1e101);
		await seek(video, 0);
	}
	const duration = video.duration;
	if (!Number.isFinite(duration) || duration < 0.5) return [];
	const W = 128;
	const H = Math.max(36, Math.round((W * (video.videoHeight || 9)) / (video.videoWidth || 16)));
	const canvas = document.createElement("canvas");
	canvas.width = W;
	canvas.height = H;
	const ctx = canvas.getContext("2d", { willReadFrequently: true });
	if (!ctx) return [];
	const gray = () => {
		ctx.drawImage(video, 0, 0, W, H);
		const { data } = ctx.getImageData(0, 0, W, H);
		const out = new Uint8Array(W * H);
		for (let i = 0; i < out.length; i++)
			out[i] = (data[i * 4] * 77 + data[i * 4 + 1] * 150 + data[i * 4 + 2] * 29) >> 8;
		return out;
	};
	const step = Math.max(0.25, duration / 180);
	const points: { t: number; frac: number; cx: number; cy: number }[] = [];
	for (let t = 0.2; t < duration - 0.05; t += step) {
		await seek(video, Math.max(0, t - 0.15));
		const before = gray();
		await seek(video, t);
		const after = gray();
		let count = 0;
		let sx = 0;
		let sy = 0;
		for (let i = 0; i < before.length; i++) {
			if (Math.abs(before[i] - after[i]) > 26) {
				count++;
				sx += i % W;
				sy += Math.floor(i / W);
			}
		}
		points.push({
			t,
			frac: count / before.length,
			cx: count ? sx / count / W : 0.5,
			cy: count ? sy / count / H : 0.5,
		});
	}
	(globalThis as { __reeloActivity?: unknown }).__reeloActivity = points;
	video.removeAttribute("src");
	video.load();

	// "Busy" means clearly above the recording's usual background change (75th percentile).
	const all = points.map((p) => p.frac).sort((a, b) => a - b);
	const background = all.length ? all[Math.floor(all.length * 0.75)] : 0;
	const threshold = Math.max(0.004, background * 2);
	const samples: EstimatedCursorSample[] = [
		{ timeMs: 0, cx: 0.5, cy: 0.5, interactionType: "move", cursorVisible: false },
	];
	let lastClick = -10;
	let lastCx = 0.5;
	let lastCy = 0.5;
	for (const p of points) {
		// Whole-screen changes (scene cut, fullscreen video) say nothing about where to look.
		if (p.frac < 0.0005 || p.frac > 0.6) continue;
		// Smooth the focus point so zoom targets do not jump around.
		lastCx = lastCx * 0.4 + p.cx * 0.6;
		lastCy = lastCy * 0.4 + p.cy * 0.6;
		const isClick = p.frac >= threshold && p.t - lastClick >= 1.2;
		if (isClick) lastClick = p.t;
		samples.push({
			timeMs: Math.round(p.t * 1000),
			cx: Math.min(1, Math.max(0, isClick ? p.cx : lastCx)),
			cy: Math.min(1, Math.max(0, isClick ? p.cy : lastCy)),
			interactionType: isClick ? "click" : "move",
		});
	}
	return samples.length > 1 ? samples : [];
}

export function estimateCursorActivity(url: string): Promise<EstimatedCursorSample[]> {
	let job = cache.get(url);
	if (!job) {
		job = analyse(url).catch(() => []);
		cache.set(url, job);
	}
	return job;
}
