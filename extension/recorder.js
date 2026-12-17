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
let extraStreams = [];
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
	tickWorker?.terminate();
	tickWorker = compositor = null;
	extraStreams.forEach((s) => s.getTracks().forEach((track) => track.stop()));
	extraStreams = [];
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
	recorder = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 5_000_000 });
	recorder.ondataavailable = (event) => event.data.size && chunks.push(event.data);
	recorder.start(1000);
	Object.assign(clock, { startedAt: Date.now(), accumulated: 0, paused: false, active: true });
	publishState();
}

const ICONS = {
	pause: '<svg viewBox="0 0 24 24"><path d="M9 5v14M15 5v14"/></svg>',
	play: '<svg viewBox="0 0 24 24"><path d="M7 5l12 7-12 7z" fill="currentColor"/></svg>',
	restart: '<svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 3-6.7M3 4v5h5"/></svg>',
	mic: '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
	micOff: '<svg viewBox="0 0 24 24"><path d="M3 3l18 18M9 9v2a3 3 0 0 0 5 2.2M15 9.3V6a3 3 0 0 0-5.9-.8M5 11a7 7 0 0 0 11 5.7M19 11a7 7 0 0 1-.6 2.8M12 18v3"/></svg>',
	cam: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/></svg>',
	camOff: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M4 4l16 16"/></svg>',
	trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
	stop: '<svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>',
};
const setIcon = (id, name) => ($(id).innerHTML = ICONS[name]);
setIcon("pause", "pause");
setIcon("restart", "restart");
setIcon("mute", "mic");
setIcon("bubble", "cam");
setIcon("discard", "trash");
setIcon("stop", "stop");

let mode = new URLSearchParams(location.search).get("mode") || "screen";
if (!["screen", "camera", "both"].includes(mode)) mode = "screen";
let camStream = null; // live camera used for the setup preview and for recording
let bubbleOn = true;
let tickWorker = null;
let compositor = null;

function selectMode(next) {
	mode = next;
	for (const button of document.querySelectorAll(".mode")) button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
	$("camwrap").hidden = mode === "screen";
	if (mode === "screen") stopCamPreview();
	else void startCamPreview();
	$("setup-error").textContent = "";
}
for (const button of document.querySelectorAll(".mode")) button.onclick = () => selectMode(button.dataset.mode);

async function fillDevices() {
	const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
	const fill = (id, kind, none) => {
		const select = $(id);
		const previous = select.value;
		select.innerHTML = "";
		if (none) select.add(new Option(none, ""));
		for (const device of devices.filter((d) => d.kind === kind && d.deviceId))
			select.add(new Option(device.label || `${kind === "videoinput" ? "Camera" : "Microphone"} ${select.length + 1}`, device.deviceId));
		if ([...select.options].some((o) => o.value === previous)) select.value = previous;
	};
	fill("camera", "videoinput");
	const micWas = $("mic").value;
	fill("mic", "audioinput", "Default microphone");
	$("mic").add(new Option("No microphone", "none"));
	if ([...$("mic").options].some((o) => o.value === micWas)) $("mic").value = micWas;
}
async function startCamPreview() {
	try {
		stopCamPreview();
		camStream = await navigator.mediaDevices.getUserMedia({
			video: { ...($("camera").value ? { deviceId: { exact: $("camera").value } } : {}), width: { ideal: 1280 }, height: { ideal: 720 } },
			audio: false,
		});
		$("campreview").srcObject = camStream;
		$("campreview").hidden = false;
		await fillDevices();
	} catch {
		$("setup-error").textContent = "Camera permission is needed for this mode.";
	}
}
function stopCamPreview() {
	camStream?.getTracks().forEach((track) => track.stop());
	camStream = null;
	$("campreview").hidden = true;
	$("campreview").srcObject = null;
}
$("camera").onchange = () => void startCamPreview();

// Screen + camera: draw the screen and a round camera bubble onto a canvas and record that.
async function composeScreenAndCamera(screenTrack, camTrack) {
	const screenVideo = document.createElement("video");
	screenVideo.muted = true;
	screenVideo.srcObject = new MediaStream([screenTrack]);
	const camVideo = document.createElement("video");
	camVideo.muted = true;
	camVideo.srcObject = new MediaStream([camTrack]);
	await Promise.all([screenVideo.play(), camVideo.play()]);
	const canvas = document.createElement("canvas");
	const settings = screenTrack.getSettings();
	canvas.width = settings.width || screenVideo.videoWidth || 1920;
	canvas.height = settings.height || screenVideo.videoHeight || 1080;
	const ctx = canvas.getContext("2d");
	const draw = () => {
		if (screenVideo.videoWidth && (canvas.width !== screenVideo.videoWidth || canvas.height !== screenVideo.videoHeight)) {
			canvas.width = screenVideo.videoWidth;
			canvas.height = screenVideo.videoHeight;
		}
		ctx.drawImage(screenVideo, 0, 0, canvas.width, canvas.height);
		if (bubbleOn && camVideo.videoWidth) {
			const d = Math.round(canvas.height * 0.26);
			const x = Math.round(canvas.height * 0.04);
			const y = canvas.height - d - x;
			const side = Math.min(camVideo.videoWidth, camVideo.videoHeight);
			ctx.save();
			ctx.beginPath();
			ctx.arc(x + d / 2, y + d / 2, d / 2, 0, Math.PI * 2);
			ctx.clip();
			ctx.translate(x + d, y); // mirror like a mirror
			ctx.scale(-1, 1);
			ctx.drawImage(camVideo, (camVideo.videoWidth - side) / 2, (camVideo.videoHeight - side) / 2, side, side, 0, 0, d, d);
			ctx.restore();
			ctx.lineWidth = Math.max(3, d * 0.025);
			ctx.strokeStyle = "rgba(255,255,255,.9)";
			ctx.beginPath();
			ctx.arc(x + d / 2, y + d / 2, d / 2, 0, Math.PI * 2);
			ctx.stroke();
		}
	};
	draw();
	tickWorker = new Worker("ticker.js");
	tickWorker.onmessage = draw;
	compositor = { screenVideo, camVideo };
	return canvas.captureStream(30).getVideoTracks()[0];
}

$("start").onclick = async () => {
	$("setup-error").textContent = "";
	try {
		let screen = null;
		if (mode !== "camera") {
			screen = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: true });
			tabSurface = screen.getVideoTracks()[0].getSettings().displaySurface === "browser";
		} else {
			tabSurface = false;
		}
		let cam = null;
		if (mode !== "screen") {
			cam =
				camStream ||
				(await navigator.mediaDevices.getUserMedia({
					video: { ...($("camera").value ? { deviceId: { exact: $("camera").value } } : {}), width: { ideal: 1280 }, height: { ideal: 720 } },
					audio: false,
				}));
			camStream = null; // ownership moves to the recording
		}
		let mic = null;
		const micId = $("mic").value;
		if (micId !== "none") {
			try {
				mic = await navigator.mediaDevices.getUserMedia({
					audio: { ...(micId ? { deviceId: { exact: micId } } : {}), echoCancellation: true, noiseSuppression: true },
				});
			} catch {
				$("setup-error").textContent = "Microphone unavailable; recording without it.";
			}
		}
		audioCtx = new AudioContext();
		const destination = audioCtx.createMediaStreamDestination();
		if (screen?.getAudioTracks().length)
			audioCtx.createMediaStreamSource(new MediaStream(screen.getAudioTracks())).connect(destination);
		if (mic) audioCtx.createMediaStreamSource(mic).connect(destination);
		micStream = mic;
		let videoTrack;
		extraStreams = [screen, cam].filter(Boolean);
		if (mode === "screen") videoTrack = screen.getVideoTracks()[0];
		else if (mode === "camera") videoTrack = cam.getVideoTracks()[0];
		else videoTrack = await composeScreenAndCamera(screen.getVideoTracks()[0], cam.getVideoTracks()[0]);
		// Tell the encoder this is sharp screen/text content so it keeps edges clean at a lower bitrate.
		if (mode !== "camera") videoTrack.contentHint = "detail";
		stream = new MediaStream([videoTrack, ...destination.stream.getAudioTracks()]);
		(screen ? screen.getVideoTracks()[0] : cam.getVideoTracks()[0]).addEventListener("ended", () => void finish());
		$("preview").srcObject = stream;
		$("cursor-note").textContent =
			mode !== "screen" && mode !== "both"
				? ""
				: tabSurface
					? sourceTabId
						? "Recording a tab: your cursor is tracked there so Studio can auto-zoom."
						: "Recording a tab."
					: "Cursor tracking for auto-zoom works when you record a browser tab.";
		$("bubble").hidden = mode !== "both";
		$("mute").hidden = !mic;
		beginTake();
		section("live");
	} catch (error) {
		stopTracks();
		$("setup-error").textContent =
			error?.name === "NotAllowedError" ? "Permission was denied or cancelled." : "Could not start recording.";
	}
};

$("mute").onclick = () => {
	const track = micStream?.getAudioTracks()[0];
	if (!track) return;
	track.enabled = !track.enabled;
	$("mute").setAttribute("aria-pressed", String(!track.enabled));
	$("mute").dataset.tip = track.enabled ? "Mute microphone" : "Unmute microphone";
	setIcon("mute", track.enabled ? "mic" : "micOff");
};
$("bubble").onclick = () => {
	bubbleOn = !bubbleOn;
	$("bubble").setAttribute("aria-pressed", String(!bubbleOn));
	$("bubble").dataset.tip = bubbleOn ? "Hide camera" : "Show camera";
	setIcon("bubble", bubbleOn ? "cam" : "camOff");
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
	selectMode(mode);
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
	$("done").hidden = true;
	$("progress").hidden = true;
	$("meta").textContent = `${format(total)} · ${(blob.size / 1048576).toFixed(1)} MB`;
	section("review");
	$("title").focus();
	$("title").select();
}
$("pause").onclick = pauseResume;
$("restart").onclick = restart;
$("discard").onclick = discard;
$("stop").onclick = () => void finish();
$("again").onclick = () => {
	result = null;
	section("setup");
	selectMode(mode);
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
		const want = clock.paused ? "play" : "pause";
		if ($("pause").dataset.icon !== want) {
			$("pause").dataset.icon = want;
			setIcon("pause", want);
			$("pause").dataset.tip = clock.paused ? "Resume" : "Pause";
		}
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
	$("upload").textContent = "Uploading…";
	$("progress").hidden = false;
	$("done").hidden = true;
	try {
		const playback = $("playback");
		const link = await uploadRecording({
			blob: result.blob,
			title: $("title").value,
			duration: result.durationMs / 1000,
			width: playback.videoWidth,
			height: playback.videoHeight,
			thumbnail: await thumbnailOf(playback.src),
			onProgress: (fraction) => {
				msg.textContent = `Uploading… ${Math.round(fraction * 100)}%`;
				$("progress").firstElementChild.style.width = `${Math.round(fraction * 100)}%`;
			},
		});
		await navigator.clipboard.writeText(link).catch(() => undefined);
		msg.textContent = "";
		$("progress").hidden = true;
		$("done").hidden = false;
		$("done-link").value = link;
		await chrome.storage.local.set({ reeloLast: { link, title: $("title").value || "Untitled recording", at: Date.now() } }).catch(() => undefined);
	} catch (error) {
		msg.className = "msg err";
		msg.textContent = error?.message || "Upload failed.";
		$("progress").hidden = true;
	} finally {
		$("upload").disabled = false;
		$("upload").textContent = "Upload & copy link";
	}
};
$("done-copy").onclick = async () => {
	await navigator.clipboard.writeText($("done-link").value).catch(() => undefined);
	$("done-copy").textContent = "Copied!";
	setTimeout(() => ($("done-copy").textContent = "Copy link"), 1500);
};
$("done-open").onclick = () => window.open($("done-link").value, "_blank");
$("done-again").onclick = () => $("again").click();
$("done-link").onfocus = (event) => event.target.select();

// Device lists (labels appear once permission has been granted) and the starting mode.
void fillDevices().then(() => selectMode(mode));
