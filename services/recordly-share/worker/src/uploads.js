// Adapted from Voom (MIT), Copyright (c) 2026 Aritro Paul.
// See ../../LICENSE and ../../../../THIRD_PARTY_NOTICES.md for attribution.

import { generateSalt, hashRecordingPassword } from "./crypto.js";
import { errorResponse, jsonResponse } from "./http.js";
import { limitedJson } from "./requestBody.js";
import {
	globalCapBytes,
	maxVideosFor,
	ownerUsageBytes,
	ownerVideoCount,
	quotaBytesFor,
	totalUsageBytes,
} from "./users.js";
import { EXPIRY_DAYS, finiteNonnegative } from "./video.js";

export function generateShareCode() {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function serviceFull() {
	return jsonResponse(
		{ error: "Reelo is out of storage right now. Try again later.", code: "SERVICE_FULL" },
		507,
	);
}

function quotaExceeded(usedBytes, quotaBytes) {
	return jsonResponse(
		{ error: "Storage quota exceeded", code: "QUOTA_EXCEEDED", usedBytes, quotaBytes },
		413,
	);
}

// Ownership gate: admins (ownerId === null) may touch any recording; a user may
// only touch their own. Missing and foreign recordings look identical (404).
async function findVideo(env, shareCode, ownerId) {
	return env.DB.prepare(
		"SELECT id FROM videos WHERE share_code = ? AND (? IS NULL OR owner_id = ?)",
	)
		.bind(shareCode, ownerId, ownerId)
		.first();
}

// Record the real stored size (a client-declared size cannot be trusted) and
// enforce the quota against it. On overflow the object and its row are removed.
async function settleStoredSize(env, shareCode, ownerId, size) {
	if (typeof size !== "number" || !Number.isFinite(size)) return null;
	await env.DB.prepare("UPDATE videos SET file_size = ? WHERE share_code = ?")
		.bind(size, shareCode)
		.run();
	const cap = globalCapBytes(env);
	const quota = ownerId === null ? 0 : await quotaBytesFor(env, ownerId);
	const used = ownerId === null ? 0 : await ownerUsageBytes(env, ownerId);
	const overUser = quota > 0 && used > quota;
	const overService = cap > 0 && (await totalUsageBytes(env)) > cap;
	if (!overUser && !overService) return null;
	await env.VIDEOS_BUCKET.delete(`videos/${shareCode}.mp4`);
	await env.DB.prepare("UPDATE videos SET file_size = 0 WHERE share_code = ?")
		.bind(shareCode)
		.run();
	return overUser ? quotaExceeded(used - size, quota) : serviceFull();
}

export async function handleUpload(request, env, ownerId = null) {
	const body = await limitedJson(request, 16384);
	const {
		title,
		duration,
		width,
		height,
		hasWebcam,
		fileSize,
		password_hash,
		cta_url,
		cta_text,
	} = body;
	if (typeof title !== "string" || !title.trim() || title.length > 200)
		return errorResponse("Title must be between 1 and 200 characters");
	if (password_hash && !env.API_SECRET)
		return errorResponse("Password protection is not configured", 503);
	if (cta_url && !/^https?:\/\//i.test(cta_url))
		return errorResponse("cta_url must be an http(s) URL");
	if (ownerId !== null) {
		const maxVideos = await maxVideosFor(env, ownerId);
		if (maxVideos > 0 && (await ownerVideoCount(env, ownerId)) >= maxVideos)
			return jsonResponse(
				{
					error: `Recording limit reached (${maxVideos}). Delete a recording to add a new one.`,
					code: "VIDEO_LIMIT",
					maxVideos,
				},
				413,
			);
		const quota = await quotaBytesFor(env, ownerId);
		if (quota > 0) {
			const used = await ownerUsageBytes(env, ownerId);
			if (used + finiteNonnegative(fileSize) > quota) return quotaExceeded(used, quota);
		}
	}
	const cap = globalCapBytes(env);
	if (cap > 0 && (await totalUsageBytes(env)) + finiteNonnegative(fileSize) > cap)
		return serviceFull();
	const shareCode = generateShareCode();
	const expiresAt = new Date(Date.now() + EXPIRY_DAYS * 86400000).toISOString();
	const salt = password_hash ? generateSalt() : null;
	const storedHash = password_hash ? await hashRecordingPassword(password_hash, salt) : null;
	await env.DB.prepare(
		`INSERT INTO videos (share_code, title, duration, width, height, has_webcam,
		 file_size, expires_at, password_hash, password_salt, cta_url, cta_text, owner_id)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	)
		.bind(
			shareCode,
			title,
			finiteNonnegative(duration),
			finiteNonnegative(width),
			finiteNonnegative(height),
			hasWebcam ? 1 : 0,
			finiteNonnegative(fileSize),
			expiresAt,
			storedHash,
			salt,
			cta_url || null,
			cta_text || null,
			ownerId,
		)
		.run();
	const baseUrl = new URL(request.url).origin;
	return jsonResponse({
		shareCode,
		progressiveUpload: false,
		parallelUploads: true,
		reservationBytes: finiteNonnegative(fileSize),
		uploadURL: `${baseUrl}/api/upload-data/${shareCode}`,
		shareURL: `${baseUrl}/s/${shareCode}`,
		expiresAt,
	});
}

export async function handleUploadData(request, env, shareCode, ownerId = null) {
	const video = await findVideo(env, shareCode, ownerId);
	if (!video) return errorResponse("Video not found", 404);

	const contentType = request.headers.get("Content-Type") || "video/mp4";

	const stored = await env.VIDEOS_BUCKET.put(`videos/${shareCode}.mp4`, request.body, {
		httpMetadata: { contentType },
	});
	const overQuota = await settleStoredSize(env, shareCode, ownerId, stored?.size);
	if (overQuota) return overQuota;

	return jsonResponse({ ok: true });
}

export async function handleUploadThumbnail(request, env, shareCode, ownerId = null) {
	const video = await findVideo(env, shareCode, ownerId);
	if (!video) return errorResponse("Video not found", 404);

	const contentType = request.headers.get("Content-Type") || "image/jpeg";

	await env.VIDEOS_BUCKET.put(`thumbnails/${shareCode}.jpg`, request.body, {
		httpMetadata: { contentType },
	});

	return jsonResponse({ ok: true });
}

// Optional smaller copy for slow connections, made by the recorder.
export async function handleUploadLow(request, env, shareCode, ownerId = null) {
	const video = await env.DB.prepare(
		"SELECT file_size FROM videos WHERE share_code = ? AND (? IS NULL OR owner_id = ?)",
	)
		.bind(shareCode, ownerId, ownerId)
		.first();
	if (!video) return errorResponse("Video not found", 404);
	const declared = Number(request.headers.get("Content-Length") || 0);
	const cap = Math.min(95 * 1024 * 1024, Math.max(1, Number(video.file_size) || 0));
	if (!declared || declared > cap) return errorResponse("Low-quality copy is too large", 413);
	const object = await env.VIDEOS_BUCKET.put(`videos/${shareCode}-low.mp4`, request.body, {
		httpMetadata: { contentType: request.headers.get("Content-Type") || "video/mp4" },
	});
	await env.DB.prepare("UPDATE videos SET low_size = ? WHERE share_code = ?")
		.bind(object.size, shareCode)
		.run();
	return jsonResponse({ ok: true });
}

export async function handleMultipartStart(request, env, shareCode, ownerId = null) {
	const video = await findVideo(env, shareCode, ownerId);
	if (!video) return errorResponse("Video not found", 404);

	const key = `videos/${shareCode}.mp4`;
	const multipartUpload = await env.VIDEOS_BUCKET.createMultipartUpload(key, {
		httpMetadata: { contentType: "video/mp4" },
	});

	return jsonResponse({ uploadId: multipartUpload.uploadId });
}

export function decodeUploadId(value) {
	try {
		const decoded = decodeURIComponent(value);
		return decoded && decoded.length <= 2048 ? decoded : null;
	} catch {
		return null;
	}
}

export async function handleMultipartPart(
	request,
	env,
	shareCode,
	uploadId,
	partNumber,
	ownerId = null,
) {
	const video = await findVideo(env, shareCode, ownerId);
	if (!video) return errorResponse("Video not found", 404);
	if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) {
		return errorResponse("Invalid multipart part number");
	}

	const key = `videos/${shareCode}.mp4`;
	const multipartUpload = env.VIDEOS_BUCKET.resumeMultipartUpload(key, uploadId);

	const part = await multipartUpload.uploadPart(partNumber, request.body);

	return jsonResponse({ partNumber: part.partNumber, etag: part.etag });
}

export async function handleMultipartAbort(request, env, shareCode, uploadId, ownerId = null) {
	if (!(await findVideo(env, shareCode, ownerId))) return errorResponse("Video not found", 404);
	const key = `videos/${shareCode}.mp4`;
	try {
		const multipartUpload = env.VIDEOS_BUCKET.resumeMultipartUpload(key, uploadId);
		await multipartUpload.abort();
	} catch (_e) {
		// Ignore errors — upload may already be completed or expired
	}
	return jsonResponse({ ok: true });
}

export async function handleMultipartComplete(request, env, shareCode, uploadId, ownerId = null) {
	const video = await findVideo(env, shareCode, ownerId);
	if (!video) return errorResponse("Video not found", 404);

	const key = `videos/${shareCode}.mp4`;
	const multipartUpload = env.VIDEOS_BUCKET.resumeMultipartUpload(key, uploadId);

	const body = await request.json();
	const parts = body.parts; // [{ partNumber, etag }, ...]
	if (!Array.isArray(parts) || parts.length === 0 || parts.length > 10000) {
		return errorResponse("Invalid multipart parts");
	}
	if (
		parts.some(
			(part) =>
				!part ||
				!Number.isInteger(part.partNumber) ||
				part.partNumber < 1 ||
				part.partNumber > 10000 ||
				typeof part.etag !== "string" ||
				!part.etag,
		)
	) {
		return errorResponse("Invalid multipart parts");
	}

	const stored = await multipartUpload.complete(parts);
	const overQuota = await settleStoredSize(env, shareCode, ownerId, stored?.size);
	if (overQuota) return overQuota;

	return jsonResponse({ ok: true });
}

export async function handleMetadata(request, env, shareCode, ownerId = null) {
	const video = await findVideo(env, shareCode, ownerId);
	if (!video) return errorResponse("Video not found", 404);

	const body = await request.json();
	const { title, summary, chapters, isMeeting } = body;
	// Bound what a client can store, and let a re-publish replace the old transcript.
	const segments = Array.isArray(body.segments)
		? body.segments
				.slice(0, 5000)
				.filter(
					(seg) =>
						seg &&
						Number.isFinite(seg.startTime) &&
						Number.isFinite(seg.endTime) &&
						typeof seg.text === "string",
				)
				.map((seg) => ({ ...seg, text: seg.text.slice(0, 2000) }))
		: body.segments;
	if (Array.isArray(segments) && segments.length > 0) {
		await env.DB.prepare("DELETE FROM transcript_segments WHERE video_id = ?")
			.bind(video.id)
			.run();
	}

	// Chunk inserts so a multi-hour transcript can't exceed D1 batch limits.
	const BATCH_CHUNK = 100;
	if (segments && segments.length > 0) {
		const stmt = env.DB.prepare(
			"INSERT INTO transcript_segments (video_id, start_time, end_time, text, speaker) VALUES (?, ?, ?, ?, ?)",
		);
		const batch = segments.map((seg) =>
			stmt.bind(video.id, seg.startTime, seg.endTime, seg.text, seg.speaker || null),
		);
		for (let i = 0; i < batch.length; i += BATCH_CHUNK) {
			await env.DB.batch(batch.slice(i, i + BATCH_CHUNK));
		}
	}

	if (chapters && chapters.length > 0) {
		const stmt = env.DB.prepare(
			"INSERT INTO chapters (video_id, timestamp, title) VALUES (?, ?, ?)",
		);
		const batch = chapters.map((ch) => stmt.bind(video.id, ch.timestamp, ch.title));
		for (let i = 0; i < batch.length; i += BATCH_CHUNK) {
			await env.DB.batch(batch.slice(i, i + BATCH_CHUNK));
		}
	}

	// Update title, summary, is_meeting, and mark upload complete
	const updateFields = ["upload_completed = 1"];
	const updateBinds = [];
	if (title) {
		updateFields.push("title = ?");
		updateBinds.push(title);
	}
	if (summary !== undefined) {
		updateFields.push("summary = ?");
		updateBinds.push(summary || null);
	}
	if (isMeeting !== undefined) {
		updateFields.push("is_meeting = ?");
		updateBinds.push(isMeeting ? 1 : 0);
	}
	updateBinds.push(shareCode);
	await env.DB.prepare(`UPDATE videos SET ${updateFields.join(", ")} WHERE share_code = ?`)
		.bind(...updateBinds)
		.run();

	return jsonResponse({ ok: true });
}

// Owner-controlled option: may viewers download the original file?
export async function handleDownloadOption(request, env, shareCode, ownerId = null) {
	const video = await env.DB.prepare(
		"SELECT allow_download FROM videos WHERE share_code = ? AND (? IS NULL OR owner_id = ?)",
	)
		.bind(shareCode, ownerId, ownerId)
		.first();
	if (!video) return errorResponse("Video not found", 404);
	if (request.method === "POST") {
		const body = await request.json().catch(() => ({}));
		if (typeof body.allowDownload !== "boolean") return errorResponse("allowDownload must be true or false");
		await env.DB.prepare("UPDATE videos SET allow_download = ? WHERE share_code = ?")
			.bind(body.allowDownload ? 1 : 0, shareCode)
			.run();
		return jsonResponse({ allowDownload: body.allowDownload });
	}
	return jsonResponse({ allowDownload: video.allow_download === 1 });
}

// Owner-only original file download (used to copy a recording to the owner's own Google Drive).
export async function handleOwnerDownload(env, shareCode, ownerId) {
	if (ownerId === null) return errorResponse("Sign in with your account", 403);
	const video = await env.DB.prepare(
		"SELECT title FROM videos WHERE share_code = ? AND owner_id = ? AND upload_completed = 1",
	)
		.bind(shareCode, ownerId)
		.first();
	if (!video) return errorResponse("Video not found", 404);
	const object = await env.VIDEOS_BUCKET.get(`videos/${shareCode}.mp4`);
	if (!object) return errorResponse("Video not found", 404);
	return new Response(object.body, {
		headers: {
			"Content-Type": object.httpMetadata?.contentType || "video/mp4",
			"Content-Length": String(object.size),
			"Cache-Control": "private, no-store",
		},
	});
}

// Owner edits: rename and call-to-action button on the share page.
export async function handleEditRecording(request, env, shareCode, ownerId) {
	if (ownerId === null) return errorResponse("Sign in with your account", 403);
	const video = await env.DB.prepare(
		"SELECT title, cta_url, cta_text FROM videos WHERE share_code = ? AND owner_id = ?",
	)
		.bind(shareCode, ownerId)
		.first();
	if (!video) return errorResponse("Video not found", 404);
	if (request.method === "GET")
		return jsonResponse({ title: video.title, ctaUrl: video.cta_url || "", ctaText: video.cta_text || "" });
	const body = await request.json().catch(() => ({}));
	let title = video.title;
	let ctaUrl = video.cta_url;
	let ctaText = video.cta_text;
	if ("title" in body) {
		const t = String(body.title || "").trim().slice(0, 200);
		if (!t) return errorResponse("Title cannot be empty");
		title = t;
	}
	if ("ctaUrl" in body) {
		const u = String(body.ctaUrl || "").trim().slice(0, 500);
		if (u && !/^https?:\/\//i.test(u)) return errorResponse("The button link must start with http:// or https://");
		ctaUrl = u || null;
	}
	if ("ctaText" in body) ctaText = String(body.ctaText || "").trim().slice(0, 40) || null;
	await env.DB.prepare("UPDATE videos SET title = ?, cta_url = ?, cta_text = ? WHERE share_code = ?")
		.bind(title, ctaUrl, ctaText, shareCode)
		.run();
	return jsonResponse({ ok: true, title });
}

// ---------- Owner moderation (Manage sharing dialog) ----------
export async function handleOwnerModeration(request, env, shareCode, ownerId, rest) {
	if (ownerId === null) return errorResponse("Sign in with your account", 403);
	const video = await env.DB.prepare(
		"SELECT id FROM videos WHERE share_code = ? AND owner_id = ?",
	)
		.bind(shareCode, ownerId)
		.first();
	if (!video) return errorResponse("Video not found", 404);
	const readControls = async () => {
		const c = await env.DB.prepare(
			"SELECT feedback_disabled, sharing_disabled, operator_blocked FROM recording_controls WHERE share_code = ?",
		)
			.bind(shareCode)
			.first();
		return {
			feedbackEnabled: c?.feedback_disabled !== 1,
			sharingEnabled: c?.sharing_disabled !== 1,
			sharingBlocked: c?.operator_blocked === 1,
		};
	};
	if (rest === "") {
		if (request.method === "GET") return jsonResponse(await readControls());
		if (request.method === "PATCH") {
			const body = await request.json().catch(() => ({}));
			await env.DB.prepare(
				"INSERT OR IGNORE INTO recording_controls (share_code) VALUES (?)",
			)
				.bind(shareCode)
				.run();
			if (typeof body.feedbackEnabled === "boolean")
				await env.DB.prepare("UPDATE recording_controls SET feedback_disabled = ? WHERE share_code = ?")
					.bind(body.feedbackEnabled ? 0 : 1, shareCode)
					.run();
			if (typeof body.sharingEnabled === "boolean")
				await env.DB.prepare("UPDATE recording_controls SET sharing_disabled = ? WHERE share_code = ?")
					.bind(body.sharingEnabled ? 0 : 1, shareCode)
					.run();
			return jsonResponse(await readControls());
		}
	}
	if (rest === "/comments" && request.method === "GET") {
		const url = new URL(request.url);
		const page = Math.max(1, parseInt(url.searchParams.get("page") || "1", 10) || 1);
		const limit = Math.max(1, Math.min(100, parseInt(url.searchParams.get("limit") || "50", 10) || 50));
		const total = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM comments WHERE video_id = ?")
			.bind(video.id)
			.first();
		const rows = await env.DB.prepare(
			"SELECT id, timestamp, author_name, text, created_at FROM comments WHERE video_id = ? ORDER BY timestamp ASC, id ASC LIMIT ? OFFSET ?",
		)
			.bind(video.id, limit, (page - 1) * limit)
			.all();
		return jsonResponse({
			comments: (rows.results || []).map((c) => ({ ...c, can_manage: true })),
			total: total?.cnt || 0,
			page,
			limit,
		});
	}
	const del = rest.match(/^\/comments\/(\d{1,12})$/);
	if (del && request.method === "DELETE") {
		await env.DB.prepare("DELETE FROM comments WHERE id = ? AND video_id = ?")
			.bind(Number(del[1]), video.id)
			.run();
		return new Response(null, { status: 204 });
	}
	return errorResponse("Not found", 404);
}
