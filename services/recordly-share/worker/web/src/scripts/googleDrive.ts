// Saves a copy of a recording to the user's own Google Drive, straight from their browser.
// Only the narrow "drive.file" permission is requested (files this app creates).
const GSI = "https://accounts.google.com/gsi/client";
const SCOPE = "https://www.googleapis.com/auth/drive.file";

declare global {
	interface Window {
		google?: any;
	}
}

let clientIdCache: string | null | undefined = undefined;
export async function driveClientId(): Promise<string | null> {
	if (clientIdCache !== undefined) return clientIdCache ?? null;
	try {
		const r = await fetch("/api/public-config");
		clientIdCache = r.ok ? ((await r.json()).googleClientId ?? null) : null;
	} catch {
		clientIdCache = null;
	}
	return clientIdCache ?? null;
}

function loadGsi(): Promise<void> {
	return new Promise((resolve, reject) => {
		if (window.google?.accounts?.oauth2) return resolve();
		const s = document.createElement("script");
		s.src = GSI;
		s.async = true;
		s.onload = () => resolve();
		s.onerror = () => reject(new Error("Could not load Google sign-in."));
		document.head.appendChild(s);
	});
}

function getToken(clientId: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const client = window.google.accounts.oauth2.initTokenClient({
			client_id: clientId,
			scope: SCOPE,
			callback: (resp: { access_token?: string; error?: string }) =>
				resp.access_token ? resolve(resp.access_token) : reject(new Error(resp.error || "Google access was not granted.")),
			error_callback: () => reject(new Error("Google sign-in was cancelled.")),
		});
		client.requestAccessToken();
	});
}

export async function saveToDrive(
	shareCode: string,
	title: string,
	reeloToken: string,
	clientId: string,
	onStatus: (text: string) => void,
): Promise<string> {
	await loadGsi();
	onStatus("Connecting to Google…");
	const token = await getToken(clientId);
	onStatus("Fetching your recording…");
	const src = await fetch(`/api/download/${shareCode}`, { headers: { Authorization: `Bearer ${reeloToken}` } });
	if (!src.ok) throw new Error("Could not read the recording.");
	const blob = await src.blob();
	onStatus("Uploading to Google Drive…");
	const name = `${title.replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 100) || "Reelo recording"}.mp4`;
	const start = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,webViewLink", {
		method: "POST",
		headers: {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json; charset=UTF-8",
			"X-Upload-Content-Type": "video/mp4",
			"X-Upload-Content-Length": String(blob.size),
		},
		body: JSON.stringify({ name, mimeType: "video/mp4", description: `Recorded with Reelo: ${location.origin}/s/${shareCode}` }),
	});
	const session = start.headers.get("Location");
	if (!start.ok || !session) throw new Error("Google Drive refused the upload.");
	const done = await fetch(session, { method: "PUT", headers: { "Content-Type": "video/mp4" }, body: blob });
	if (!done.ok) throw new Error("The upload to Google Drive failed.");
	const file = await done.json();
	return file.webViewLink || `https://drive.google.com/file/d/${file.id}/view`;
}
