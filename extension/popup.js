import { REELO_ORIGIN } from "./config.js";
import { accountEmail, getAccessToken, getSession, setSession } from "./shared.js";

const $ = (id) => document.getElementById(id);
const show = (name) => {
	for (const id of ["signedout", "idle", "recording"]) $(id).hidden = id !== name;
	if (name === "idle" || name === "recording") $(name).style.display = "grid";
};
const open = (path) => chrome.tabs.create({ url: `${REELO_ORIGIN}${path}` }).then(() => window.close());
const format = (ms) => {
	const s = Math.floor(ms / 1000);
	return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

async function render() {
	const { reeloRecording: rec } = await chrome.storage.local.get("reeloRecording");
	if (rec?.active) {
		show("recording");
		const elapsed = rec.accumulated + (rec.paused ? 0 : Date.now() - rec.startedAt);
		$("time").textContent = format(elapsed);
		$("pause").title = rec.paused ? "Resume" : "Pause";
		$("pause").innerHTML = rec.paused
			? '<svg viewBox="0 0 24 24"><path d="M7 5l12 7-12 7z" fill="currentColor"/></svg>'
			: '<svg viewBox="0 0 24 24"><path d="M9 5v14M15 5v14"/></svg>';
		return;
	}
	const token = await getAccessToken();
	if (!token) {
		show("signedout");
		return;
	}
	$("acct").textContent = `Connected as ${accountEmail(await getSession()) ?? "your account"}`;
	show("idle");
	const { reeloLast: last } = await chrome.storage.local.get("reeloLast");
	$("last").hidden = !last;
	if (last) $("last-title").textContent = last.title;
}

$("connect").onclick = async () => {
	await open("/library");
};
$("disconnect").onclick = async () => {
	await setSession(null);
	render();
};
$("last-copy").onclick = async () => {
	const { reeloLast: last } = await chrome.storage.local.get("reeloLast");
	if (!last) return;
	await navigator.clipboard.writeText(last.link).catch(() => undefined);
	$("last-copy").textContent = "Copied!";
	setTimeout(() => ($("last-copy").textContent = "Copy link"), 1400);
};
$("last-open").onclick = async () => {
	const { reeloLast: last } = await chrome.storage.local.get("reeloLast");
	if (last) chrome.tabs.create({ url: last.link }).then(() => window.close());
};
$("studio").onclick = () => open("/studio/");
$("library").onclick = () => open("/library");
for (const button of document.querySelectorAll(".mode"))
	button.onclick = async () => {
		const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
		await chrome.tabs.create({
			url: chrome.runtime.getURL(`recorder.html?mode=${button.dataset.mode}&tab=${tab?.id ?? ""}`),
		});
		window.close();
	};
for (const action of ["pause", "restart", "stop"])
	$(action).onclick = () => chrome.runtime.sendMessage({ type: "reelo-control", action });
$("focus").onclick = async () => {
	const tabs = await chrome.tabs.query({ url: chrome.runtime.getURL("recorder.html*") });
	if (tabs[0]) await chrome.tabs.update(tabs[0].id, { active: true });
	window.close();
};

chrome.storage.onChanged.addListener(render);
setInterval(render, 500);
void render();
$("connect-hint").textContent = "Sign in on the page that opens; this window will update by itself.";
