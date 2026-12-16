import { REELO_ORIGIN } from "./config.js";
import { getAccessToken, uploadRecording } from "./shared.js";
import { fixWebmDuration } from "./webmDuration.js";

const $ = (id) => document.getElementById(id);
const sourceTabId = Number(new URLSearchParams(location.search).get("tab")) || null;

let stream = null;
let recorder = null;
let chunks = [];
let micStream = null;
let audioCtx = null;
let tabSurface = false;
let samples = [];
const clock = { startedAt: 0, accumulated: 0, paused: false, active: false };
let result = null; // { blob, durationMs, samples }

const format = (ms) => {
	const s = Math.floor(ms / 1000);
	return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};
const elapsed = () => clock.accumulated + (clock.active && !clock.paused ? Date.now() - clock.startedAt : 0);
const section = (name) => {
	for (const id of ["setup", "live", "review"]) $(id).hidden = id !== name;
};
const publishState = () =>
	chrome.storage.local.set({
		reeloRecording: {
			active: clock.active,
			paused: clock.paused,
			startedAt: clock.startedAt,
			accumulated: clock.accumulated,
		},
	});

function stopTracks() {
	stream?.getTracks().forEach((track) => track.stop());
	micStream?.getTracks().forEach((track) => track.stop());
	void audioCtx?.close().catch(() => undefined);
	stream = micStream = audioCtx = recorder = null;
}

function beginTake() {
	chunks = [];
	samples = [];
	const mime = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"].find((type) =>
		MediaRecorder.isTypeSupported(type),
	);
	recorder = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 6_000_000 });
	recorder.ondataavailable = (event) => event.data.size && chunks.push(event.data);
	recorder.start(1000);
	Object.assign(clock, { startedAt: Date.now(), accumulated: 0, paused: false, active: true });
	publishState();
}

$("start").onclick = async () => {
	$("setup-error").textContent = "";
	try {
		const screen = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: true });
		tabSurface = screen.getVideoTracks()[0].getSettings().displaySurface === "browser";
		let mic = null;
		if ($("mic").checked) {
			try {
				mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
			} catch {
				$("setup-error").textContent = "Microphone unavailable; recording without it.";
			}
		}
		audioCtx = new AudioContext();
		const destination = audioCtx.createMediaStreamDestination();
		if (screen.getAudioTracks().length)
			audioCtx.createMediaStreamSource(new MediaStream(screen.getAudioTracks())).connect(destination);
		if (mic) audioCtx.createMediaStreamSource(mic).connect(destination);
		micStream = mic;
		stream = new MediaStream([...screen.getVideoTracks(), ...destination.stream.getAudioTracks()]);
		screen.getVideoTracks()[0].addEventListener("ended", () => void finish());
		$("preview").srcObject = stream;
		$("cursor-note").textContent = tabSurface
			? sourceTabId
				? "Recording a tab: your cursor is tracked there so Studio can auto-zoom."
				: "Recording a tab."
			: "Recording a window or screen: cursor tracking for auto-zoom is only available when you record a browser tab.";
		beginTake();
		section("live");
	} catch (error) {
		stopTracks();
		$("setup-error").textContent =
			error?.name === "NotAllowedError" ? "Screen sharing was cancelled." : "Could not start recording.";
	}
};

function pauseResume() {
	if (!recorder || !clock.active) return;
	if (!clock.paused) {
		recorder.pause();
		clock.accumulated += Date.now() - clock.startedAt;
		clock.paused = true;
	} else {
		recorder.resume();
		clock.startedAt = Date.now();
		clock.paused = false;
	}
	publishState();
}
function restart() {
	if (!recorder) return;
	recorder.ondataavailable = null;
	if (recorder.state !== "inactive") recorder.stop();
	beginTake();
}
function discard() {
	if (recorder) {
		recorder.ondataavailable = null;
		if (recorder.state !== "inactive") recorder.stop();
	}
	stopTracks();
	Object.assign(clock, { active: false, paused: false });
	publishState();
	section("setup");
}
async function finish() {
	if (!recorder || !clock.active) return;
	const total = elapsed();
	const rec = recorder;
	await new Promise((resolve) => {
		rec.onstop = resolve;
		if (rec.state !== "inactive") rec.stop();
		else resolve();
	});
	const raw = new Blob(chunks, { type: "video/webm" });
	const take = samples;
	stopTracks();
	Object.assign(clock, { active: false, paused: false });
	publishState();
	const blob = await fixWebmDuration(raw, total).catch(() => raw);
	result = { blob, durationMs: total, samples: tabSurface ? take : [] };
	$("playback").src = URL.createObjectURL(blob);
	$("title").value = `Recording ${new Date().toLocaleString()}`;
	$("review-msg").textContent = "";
	section("review");
}
$("pause").onclick = pauseResume;
$("restart").onclick = restart;
$("discard").onclick = discard;
$("stop").onclick = () => void finish();
$("again").onclick = () => {
	result = null;
	section("setup");
};

// Controls from the extension popup, and cursor data from the recorded tab.
chrome.runtime.onMessage.addListener((message, sender) => {
	if (message?.type === "reelo-control") {
		if (message.action === "pause") pauseResume();
		else if (message.action === "restart") restart();
		else if (message.action === "stop") void finish();
	} else if (message?.type === "reelo-cursor") {
		if (!clock.active || clock.paused || !tabSurface || !sourceTabId || sender.tab?.id !== sourceTabId) return;
		const timeMs = clock.accumulated + (message.t - clock.startedAt);
		if (timeMs < 0 || !message.w || !message.h) return;
		samples.push({
			timeMs: Math.round(timeMs),
			cx: Math.min(1, Math.max(0, message.x / message.w)),
			cy: Math.min(1, Math.max(0, message.y / message.h)),
			interactionType: message.kind,
			cursorVisible: true,
		});
	}
});
setInterval(() => {
	if (clock.active) {
		$("timer").textContent = format(elapsed());
		$("dot").className = clock.paused ? "dot paused" : "dot";
		$("pause").textContent = clock.paused ? "Resume" : "Pause";
	}
}, 250);
addEventListener("beforeunload", () => {
	if (clock.active) {
		Object.assign(clock, { active: false });
		publishState();
	}
});

// Hand the recording to Studio running on the Reelo site.
$("studio").onclick = () => {
	if (!result) return;
	const url = `${REELO_ORIGIN}/studio/?from=extension`;
	const win = window.open(url, "_blank");
	if (!win) {
		$("review-msg").textContent = "Allow pop-ups for this page, then try again.";
		return;
	}
	const send = (event) => {
		if (event.source !== win || event.data?.type !== "reelo-studio-ready") return;
		removeEventListener("message", send);
		win.postMessage(
			{ type: "reelo-recording", blob: result.blob, title: $("title").value, cursorSamples: result.samples },
			REELO_ORIGIN,
		);
		$("review-msg").textContent = "Sent to Studio.";
	};
	addEventListener("message", send);
};

$("download").onclick = () => {
	if (!result) return;
	const link = document.createElement("a");
	link.href = URL.createObjectURL(result.blob);
	link.download = `${$("title").value || "reelo-recording"}.webm`;
	link.click();
};

function thumbnailOf(video) {
	return new Promise((resolve) => {
		const probe = document.createElement("video");
		probe.muted = true;
		probe.src = video;
		probe.onloadeddata = () => {
			probe.currentTime = Math.min(0.5, (probe.duration || 1) / 2);
		};
		probe.onseeked = () => {
			const canvas = document.createElement("canvas");
			canvas.width = 640;
			canvas.height = Math.round((640 * probe.videoHeight) / probe.videoWidth) || 360;
			canvas.getContext("2d").drawImage(probe, 0, 0, canvas.width, canvas.height);
			canvas.toBlob((blob) => resolve(blob), "image/jpeg", 0.8);
		};
		probe.onerror = () => resolve(null);
	});
}

$("upload").onclick = async () => {
	if (!result) return;
	const msg = $("review-msg");
	msg.className = "msg";
	if (!(await getAccessToken())) {
		msg.className = "msg err";
		msg.textContent = "Connect your Reelo account first (open the extension icon).";
		return;
	}
	$("upload").disabled = true;
	try {
		const playback = $("playback");
		const link = await uploadRecording({
			blob: result.blob,
			title: $("title").value,
			duration: result.durationMs / 1000,
			width: playback.videoWidth,
			height: playback.videoHeight,
			thumbnail: await thumbnailOf(playback.src),
			onProgress: (fraction) => (msg.textContent = `Uploading… ${Math.round(fraction * 100)}%`),
		});
		await navigator.clipboard.writeText(link).catch(() => undefined);
		msg.className = "msg ok";
		msg.innerHTML = `Link copied: <a href="${link}" target="_blank" rel="noreferrer">${link}</a>`;
	} catch (error) {
		msg.className = "msg err";
		msg.textContent = error?.message || "Upload failed.";
	} finally {
		$("upload").disabled = false;
	}
};
