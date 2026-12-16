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
	const put = (url, body, type, base) =>
		new Promise((resolve, reject) => {
			const xhr = new XMLHttpRequest();
			xhr.open("PUT", url);
			xhr.setRequestHeader("Authorization", headers.Authorization);
			xhr.setRequestHeader("Content-Type", type);
			xhr.upload.onprogress = (event) => onProgress?.((base + event.loaded) / blob.size);
			xhr.onload = () =>
				xhr.status >= 200 && xhr.status < 300
					? resolve(xhr.responseText)
					: reject(new Error((() => { try { return JSON.parse(xhr.responseText).error; } catch { return null; } })() || "Upload failed."));
			xhr.onerror = () => reject(new Error("Upload failed. Check your connection."));
			xhr.send(body);
		});
	try {
		// Cloudflare's free plan rejects request bodies over 100 MB, so long recordings go up in parts.
		if (blob.size <= 64 * 1024 * 1024) {
			await put(ticket.uploadURL, blob, blob.type || "video/webm", 0);
		} else {
			const PART = 32 * 1024 * 1024;
			const started = await fetch(`${REELO_ORIGIN}/api/upload-multipart/${ticket.shareCode}`, { method: "POST", headers });
			const { uploadId } = await started.json().catch(() => ({}));
			if (!started.ok || !uploadId) throw new Error("Could not start the upload.");
			const encoded = encodeURIComponent(uploadId);
			const parts = [];
			try {
				for (let offset = 0, n = 1; offset < blob.size; offset += PART, n++) {
					const part = JSON.parse(
						await put(`${REELO_ORIGIN}/api/upload-part/${ticket.shareCode}/${encoded}/${n}`, blob.slice(offset, offset + PART), "application/octet-stream", offset),
					);
					parts.push({ partNumber: part.partNumber, etag: part.etag });
				}
				const finished = await fetch(`${REELO_ORIGIN}/api/upload-complete/${ticket.shareCode}/${encoded}`, {
					method: "POST",
					headers: { ...headers, "Content-Type": "application/json" },
					body: JSON.stringify({ parts }),
				});
				if (!finished.ok) throw new Error((await finished.json().catch(() => ({}))).error || "Could not finish the upload.");
			} catch (error) {
				await fetch(`${REELO_ORIGIN}/api/upload-abort/${ticket.shareCode}/${encoded}`, { method: "POST", headers }).catch(() => undefined);
				throw error;
			}
		}
	} catch (error) {
		// Don't leave a half-finished recording counting against the user's storage.
		await fetch(`${REELO_ORIGIN}/api/delete/${ticket.shareCode}`, { method: "DELETE", headers }).catch(() => undefined);
		throw error;
	}
	if (thumbnail)
		await fetch(`${REELO_ORIGIN}/api/upload-thumbnail/${ticket.shareCode}`, {
			method: "PUT",
			headers: { ...headers, "Content-Type": "image/jpeg" },
			body: thumbnail,
		}).catch(() => undefined);
	// A smaller copy lets viewers on slow connections switch to "Low data". Never blocks publishing.
	try {
		const { uploadLowRendition } = await import("./lowrender.js");
		await uploadLowRendition(REELO_ORIGIN, ticket.shareCode, (await getAccessToken()) || token, blob, height);
	} catch {
		/* optional */
	}
	const done = await fetch(`${REELO_ORIGIN}/api/metadata/${ticket.shareCode}`, {
		method: "POST",
		headers: { ...headers, "Content-Type": "application/json" },
		body: JSON.stringify({ title: title || undefined }),
	});
	if (!done.ok) throw new Error("Could not finish the upload.");
	return ticket.shareURL || `${REELO_ORIGIN}/s/${ticket.shareCode}`;
}
