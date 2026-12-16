// Adapted from Voom (MIT), Copyright (c) 2026 Aritro Paul.
// See ../../LICENSE and ../../../../THIRD_PARTY_NOTICES.md for attribution.

import { errorResponse, jsonResponse } from "./http.js";
import { audit } from "./audit.js";
import { EXPIRY_DAYS } from "./video.js";

export async function handleRenew(env, shareCode, ownerId = null) {
	const newExpiry = new Date(Date.now() + EXPIRY_DAYS * 24 * 60 * 60 * 1000).toISOString();

	const result = await env.DB.prepare(
		"UPDATE videos SET expires_at = ? WHERE share_code = ? AND (? IS NULL OR owner_id = ?)",
	)
		.bind(newExpiry, shareCode, ownerId, ownerId)
		.run();

	if (result.meta.changes === 0) return errorResponse("Video not found", 404);

	return jsonResponse({ expiresAt: newExpiry });
}

export async function handleDelete(env, shareCode, ownerId = null, actor = null) {
	const video = await env.DB.prepare(
		`SELECT v.id, v.title, v.file_size, u.email AS owner_email FROM videos v
		 LEFT JOIN users u ON u.user_id = v.owner_id
		 WHERE v.share_code = ? AND (? IS NULL OR v.owner_id = ?)`,
	)
		.bind(shareCode, ownerId, ownerId)
		.first();
	if (!video) return errorResponse("Video not found", 404);

	await Promise.all([
		env.VIDEOS_BUCKET.delete(`videos/${shareCode}.mp4`),
		env.VIDEOS_BUCKET.delete(`thumbnails/${shareCode}.jpg`),
		env.VIDEOS_BUCKET.delete(`videos/${shareCode}-low.mp4`),
	]);
	await env.DB.batch(deleteVideoStatements(env, video.id));
	await audit(
		env,
		actor,
		"delete-recording",
		shareCode,
		`"${String(video.title || "Untitled").slice(0, 80)}"${
			video.owner_email ? ` owned by ${video.owner_email}` : ""
		} (${Math.round(Number(video.file_size || 0) / 1024 / 1024)} MB)`,
	);

	return jsonResponse({ ok: true });
}

// One round-trip delete of a video and all child rows. Explicit child deletes
// rather than relying on ON DELETE CASCADE: legacy self-host databases were
// created from a base schema without cascade on every table.
function deleteVideoStatements(env, videoId) {
	return [
		env.DB.prepare("DELETE FROM chapters WHERE video_id = ?").bind(videoId),
		env.DB.prepare("DELETE FROM reactions WHERE video_id = ?").bind(videoId),
		env.DB.prepare("DELETE FROM comments WHERE video_id = ?").bind(videoId),
		env.DB.prepare("DELETE FROM transcript_segments WHERE video_id = ?").bind(videoId),
		env.DB.prepare("DELETE FROM password_attempts WHERE video_id = ?").bind(videoId),
		env.DB.prepare(
			"DELETE FROM recording_controls WHERE share_code = (SELECT share_code FROM videos WHERE id = ?)",
		).bind(videoId),
		env.DB.prepare("DELETE FROM videos WHERE id = ?").bind(videoId),
	];
}

// --- Cron Cleanup ---

export async function cleanupExpired(env) {
	// Admission history outlives deletion/cancellation; only old days are pruned.
	await env.DB.prepare(
		"DELETE FROM upload_admissions WHERE created_at < datetime('now', '-30 days')",
	).run();

	// Drop stale password rate-limit rows so the table can't grow unboundedly.
	await env.DB.prepare(
		"DELETE FROM password_attempts WHERE datetime(attempted_at) < datetime('now', '-1 day')",
	).run();
	await env.DB.prepare(
		"DELETE FROM comment_sessions WHERE datetime(expires_at) < datetime('now')",
	).run();

	// Match handleReport's one-hour admission window; keep reports for moderation.
	await env.DB.prepare(
		"UPDATE abuse_reports SET client_ip = '' WHERE client_ip <> '' AND created_at <= datetime('now', '-1 hour')",
	).run();

	// Abandoned uploads (started but never finished) would otherwise keep their
	// declared size counted against a user's quota until the 30-day expiry.
	const abandoned = await env.DB.prepare(
		"SELECT id, share_code FROM videos WHERE upload_completed = 0 AND datetime(created_at) <= datetime('now', '-6 hours')",
	).all();
	for (const video of abandoned.results || []) {
		await Promise.all([
			env.VIDEOS_BUCKET.delete(`videos/${video.share_code}.mp4`),
			env.VIDEOS_BUCKET.delete(`thumbnails/${video.share_code}.jpg`),
			env.VIDEOS_BUCKET.delete(`videos/${video.share_code}-low.mp4`),
		]);
		await env.DB.batch(deleteVideoStatements(env, video.id));
	}

	const expired = await env.DB.prepare(
		"SELECT id, share_code FROM videos WHERE never_expires = 0 AND datetime(expires_at) <= datetime('now')",
	).all();

	for (const video of expired.results || []) {
		await Promise.all([
			env.VIDEOS_BUCKET.delete(`videos/${video.share_code}.mp4`),
			env.VIDEOS_BUCKET.delete(`thumbnails/${video.share_code}.jpg`),
			env.VIDEOS_BUCKET.delete(`videos/${video.share_code}-low.mp4`),
		]);
		await env.DB.batch(deleteVideoStatements(env, video.id));
		await audit(env, null, "expire-recording", video.share_code, "Link expired after 30 days");
	}
}

// --- Check Views (authenticated) ---

export async function handleCheckViews(request, env, ownerId = null) {
	const body = await request.json();
	const { shareCodes } = body;
	if (!Array.isArray(shareCodes) || shareCodes.length === 0)
		return errorResponse("shareCodes required");
	if (shareCodes.length > 90) return errorResponse("Too many shareCodes (max 90)");

	const placeholders = shareCodes.map(() => "?").join(",");
	const results = await env.DB.prepare(
		`SELECT share_code, view_count FROM videos WHERE share_code IN (${placeholders}) AND (? IS NULL OR owner_id = ?)`,
	)
		.bind(...shareCodes, ownerId, ownerId)
		.all();

	const views = {};
	for (const row of results.results || []) {
		views[row.share_code] = row.view_count || 0;
	}

	return jsonResponse({ views });
}

// --- Library: list all shared videos (dashboard) ---

const LIBRARY_PAGE_SIZE = 50;

function decodeLibraryCursor(value) {
	if (!/^[A-Za-z0-9_-]{1,512}$/.test(value)) throw new Error("Invalid library cursor");
	const decoded = JSON.parse(atob(value.replace(/-/g, "+").replace(/_/g, "/")));
	if (
		!decoded ||
		decoded.v !== 1 ||
		typeof decoded.createdAt !== "string" ||
		!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(decoded.createdAt) ||
		!Number.isSafeInteger(decoded.id) ||
		decoded.id < 1
	)
		throw new Error("Invalid library cursor");
	const timestamp = new Date(`${decoded.createdAt.replace(" ", "T")}Z`);
	if (
		!Number.isFinite(timestamp.getTime()) ||
		timestamp.toISOString().slice(0, 19).replace("T", " ") !== decoded.createdAt
	)
		throw new Error("Invalid library cursor");
	return decoded;
}

function encodeLibraryCursor(row) {
	return btoa(JSON.stringify({ v: 1, createdAt: row.cursor_created_at, id: row.id }))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

export async function handleListVideos(env, ownerId = null, request) {
	const url = request ? new URL(request.url) : null;
	const cursorValue = url?.searchParams.get("cursor");
	const paginated =
		url?.searchParams.get("page") === "1" ||
		(cursorValue !== null && cursorValue !== undefined);
	if (paginated) {
		let cursor;
		try {
			if (cursorValue !== null && cursorValue !== undefined)
				cursor = decodeLibraryCursor(cursorValue);
		} catch {
			return errorResponse("Invalid library cursor", 400);
		}
		// Omit large transcripts/summaries from pages. The desktop only needs card
		// metadata; a fixed row count and bounded titles keep every page small.
		// Fixed SQL branches let SQLite seek the owner/date index instead of
		// scanning all accounts or sorting a whole recording library for each page.
		const ownerFilter = ownerId !== null ? "owner_id = ?" : "upload_completed = 1";
		const cursorFilter = cursor
			? "AND datetime(created_at) <= ? AND (datetime(created_at), id) < (?, ?)"
			: "";
		const bindings = ownerId !== null ? [ownerId] : [];
		if (cursor) bindings.push(cursor.createdAt, cursor.createdAt, cursor.id);
		bindings.push(LIBRARY_PAGE_SIZE + 1);
		const rows = await env.DB.prepare(
			`SELECT id, share_code, substr(title, 1, 512) AS title, duration, width, height,
			 file_size, created_at, CASE WHEN never_expires = 1 THEN NULL ELSE expires_at END AS expires_at, view_count, is_meeting, upload_completed,
			 (password_hash IS NOT NULL) AS is_protected,
			 (EXISTS (SELECT 1 FROM transcript_segments t WHERE t.video_id = videos.id)) AS has_transcript,
			 datetime(created_at) AS cursor_created_at
			 FROM videos
			 WHERE ${ownerFilter} ${cursorFilter}
			 ORDER BY datetime(created_at) DESC, id DESC LIMIT ?`,
		)
			.bind(...bindings)
			.all();
		const page = (rows.results || []).slice(0, LIBRARY_PAGE_SIZE);
		const nextCursor =
			rows.results?.length > LIBRARY_PAGE_SIZE
				? encodeLibraryCursor(page[page.length - 1])
				: undefined;
		return jsonResponse({
			videos: page.map(({ id, cursor_created_at, ...video }) => video),
			nextCursor,
		});
	}
	// Preserve the self-host web dashboard's existing unpaginated contract.
	const rows = await env.DB.prepare(
		`SELECT share_code, title, duration, width, height, file_size, created_at,
            CASE WHEN never_expires = 1 THEN NULL ELSE expires_at END AS expires_at,
            view_count, is_meeting, summary, upload_completed, (password_hash IS NOT NULL) AS is_protected
     FROM videos
     WHERE (upload_completed = 1 OR ? IS NOT NULL) AND (? IS NULL OR owner_id = ?)
     ORDER BY datetime(created_at) DESC`,
	)
		.bind(ownerId, ownerId, ownerId)
		.all();
	return jsonResponse({ videos: rows.results || [] });
}

// Search the signed-in owner's transcripts (and titles) for a phrase.
export async function handleLibrarySearch(env, ownerId, request) {
	const q = (new URL(request.url).searchParams.get("q") || "").trim().slice(0, 80);
	if (q.length < 2) return jsonResponse({ matches: [] });
	const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
	const rows = await env.DB.prepare(
		`SELECT v.share_code, v.title, t.start_time, t.text
		 FROM transcript_segments t JOIN videos v ON v.id = t.video_id
		 WHERE (? IS NULL OR v.owner_id = ?) AND v.upload_completed = 1 AND t.text LIKE ? ESCAPE '\\'
		 ORDER BY v.id DESC, t.start_time LIMIT 40`,
	)
		.bind(ownerId, ownerId, like)
		.all();
	return jsonResponse({
		matches: (rows.results || []).map((r) => ({
			shareCode: r.share_code,
			title: r.title,
			start: Number(r.start_time),
			text: String(r.text).slice(0, 240),
		})),
	});
}

// Latest desktop installers, read from the project's GitHub releases.
export async function handleDesktopRelease(env) {
	const repo = env.DESKTOP_RELEASE_REPO || "fahad6474/clippy";
	try {
		const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
			headers: { "User-Agent": "reelo", Accept: "application/vnd.github+json" },
			cf: { cacheTtl: 600, cacheEverything: true },
		});
		if (!res.ok) return jsonResponse({ available: false });
		const rel = await res.json();
		const pick = (re) => (rel.assets || []).find((a) => re.test(a.name));
		const link = (a) => (a ? { name: a.name, url: a.browser_download_url, size: a.size } : null);
		return jsonResponse({
			available: true,
			version: rel.tag_name,
			windows: link(pick(/\.exe$/i)),
			macArm: link(pick(/(arm64|aarch64).*\.dmg$/i) || pick(/\.dmg$/i)),
			macIntel: link(pick(/(x64|x86_64|intel).*\.dmg$/i)),
			linux: link(pick(/\.AppImage$/i) || pick(/\.deb$/i)),
		});
	} catch {
		return jsonResponse({ available: false });
	}
}
