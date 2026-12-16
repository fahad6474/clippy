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
		$("pause").textContent = rec.paused ? "Resume" : "Pause";
		return;
	}
	const token = await getAccessToken();
	if (!token) {
		show("signedout");
		return;
	}
	$("acct").textContent = `Connected as ${accountEmail(await getSession()) ?? "your account"}`;
	show("idle");
}

$("connect").onclick = async () => {
	await open("/library");
};
$("disconnect").onclick = async () => {
	await setSession(null);
	render();
};
$("studio").onclick = () => open("/studio/");
$("library").onclick = () => open("/library");
$("record").onclick = async () => {
	const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
	await chrome.tabs.create({ url: chrome.runtime.getURL(`recorder.html?tab=${tab?.id ?? ""}`) });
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
