import { REELO_ORIGIN, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "./config.js";

const SESSION_KEY = "reeloSession";

export async function getSession() {
	const stored = await chrome.storage.local.get(SESSION_KEY);
	return stored[SESSION_KEY] ?? null;
}

export async function setSession(session) {
	if (session) await chrome.storage.local.set({ [SESSION_KEY]: session });
	else await chrome.storage.local.remove(SESSION_KEY);
}

/** Returns a valid access token for the connected account, refreshing it when needed. */
export async function getAccessToken() {
	const session = await getSession();
	if (!session?.access_token) return null;
	const now = Math.floor(Date.now() / 1000);
	if (!session.expires_at || session.expires_at - 60 > now) return session.access_token;
	if (!session.refresh_token) return null;
	try {
		const response = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
			method: "POST",
			headers: { apikey: SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json" },
			body: JSON.stringify({ refresh_token: session.refresh_token }),
		});
		if (!response.ok) return null;
		const next = await response.json();
		const merged = {
			...session,
			access_token: next.access_token,
			refresh_token: next.refresh_token ?? session.refresh_token,
			expires_at: next.expires_at ?? now + (next.expires_in ?? 3600),
			user: next.user ?? session.user,
		};
		await setSession(merged);
		return merged.access_token;
	} catch {
		return null;
	}
}

export function accountEmail(session) {
	return session?.user?.email ?? null;
}

export async function uploadRecording({ blob, title, duration, width, height, thumbnail, onProgress }) {
	const token = await getAccessToken();
	if (!token) throw new Error("Connect your Reelo account first.");
	const headers = { Authorization: `Bearer ${token}` };
	const create = await fetch(`${REELO_ORIGIN}/api/upload`, {
		method: "POST",
		headers: { ...headers, "Content-Type": "application/json" },
		body: JSON.stringify({
			title: (title || "Untitled recording").slice(0, 200),
			duration,
			width,
			height,
			hasWebcam: false,
			fileSize: blob.size,
		}),
	});
	const ticket = await create.json().catch(() => ({}));
	if (!create.ok) throw new Error(ticket.error || "Could not start the upload.");
	await new Promise((resolve, reject) => {
		const xhr = new XMLHttpRequest();
		xhr.open("PUT", ticket.uploadURL);
		xhr.setRequestHeader("Authorization", headers.Authorization);
		xhr.setRequestHeader("Content-Type", blob.type || "video/webm");
		xhr.upload.onprogress = (event) => onProgress?.(event.loaded / blob.size);
		xhr.onload = () =>
			xhr.status >= 200 && xhr.status < 300
				? resolve()
				: reject(new Error(JSON.parse(xhr.responseText || "{}").error || "Upload failed."));
		xhr.onerror = () => reject(new Error("Upload failed. Check your connection."));
		xhr.send(blob);
	});
	if (thumbnail)
		await fetch(`${REELO_ORIGIN}/api/upload-thumbnail/${ticket.shareCode}`, {
			method: "PUT",
			headers: { ...headers, "Content-Type": "image/jpeg" },
			body: thumbnail,
		}).catch(() => undefined);
	const done = await fetch(`${REELO_ORIGIN}/api/metadata/${ticket.shareCode}`, {
		method: "POST",
		headers: { ...headers, "Content-Type": "application/json" },
		body: JSON.stringify({ title: title || undefined }),
	});
	if (!done.ok) throw new Error("Could not finish the upload.");
	return ticket.shareURL || `${REELO_ORIGIN}/s/${ticket.shareCode}`;
}
