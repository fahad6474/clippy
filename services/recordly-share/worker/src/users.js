// Reelo accounts: registry, per-user quota overrides, suspension, super-admin ops.
// Accounts themselves live in Supabase Auth; this table is Reelo's own record of
// who has used the service, how much space they may use and whether they are blocked.

import { audit } from "./audit.js";
import { errorResponse, jsonResponse } from "./http.js";
import { limitedJson } from "./requestBody.js";

const MB = 1024 * 1024;
const DEFAULT_USER_QUOTA_MB = 500;
// Stay inside Cloudflare R2's free 10 GB with headroom unless the operator raises it.
const DEFAULT_GLOBAL_CAP_MB = 9000;

function megabytes(raw, fallback) {
	const value = raw === undefined || raw === "" ? fallback : Number(raw);
	return Number.isFinite(value) && value >= 0 ? value : fallback;
}

// Default allowance for a user with no personal override. 0 = unlimited.
export function defaultQuotaBytes(env) {
	return Math.floor(megabytes(env.USER_QUOTA_MB, DEFAULT_USER_QUOTA_MB) * MB);
}

// Whole-service ceiling on stored video. 0 = unlimited.
export function globalCapBytes(env) {
	return Math.floor(megabytes(env.GLOBAL_STORAGE_CAP_MB, DEFAULT_GLOBAL_CAP_MB) * MB);
}

// Default cap on how many recordings a user may keep. 0 = unlimited.
export function defaultMaxVideos(env) {
	const value = env.USER_MAX_VIDEOS === undefined || env.USER_MAX_VIDEOS === "" ? 100 : Number(env.USER_MAX_VIDEOS);
	return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 100;
}

export async function maxVideosFor(env, ownerId) {
	const row = await env.DB.prepare("SELECT max_videos FROM users WHERE user_id = ?")
		.bind(ownerId)
		.first();
	return row && row.max_videos !== null && row.max_videos !== undefined
		? Number(row.max_videos)
		: defaultMaxVideos(env);
}

export async function ownerVideoCount(env, ownerId) {
	const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM videos WHERE owner_id = ? AND (upload_completed = 1 OR datetime(created_at) >= datetime('now', '-2 hours'))")
		.bind(ownerId)
		.first();
	return Number(row?.n || 0);
}

export async function quotaBytesFor(env, ownerId) {
	const row = await env.DB.prepare("SELECT quota_bytes FROM users WHERE user_id = ?")
		.bind(ownerId)
		.first();
	return row && row.quota_bytes !== null && row.quota_bytes !== undefined
		? Number(row.quota_bytes)
		: defaultQuotaBytes(env);
}

export async function ownerUsageBytes(env, ownerId) {
	const row = await env.DB.prepare(
		"SELECT COALESCE(SUM(file_size + COALESCE(low_size, 0)), 0) AS used FROM videos WHERE owner_id = ? AND (upload_completed = 1 OR datetime(created_at) >= datetime('now', '-2 hours'))",
	)
		.bind(ownerId)
		.first();
	return Number(row?.used || 0);
}

export async function totalUsageBytes(env) {
	const row = await env.DB.prepare(
		"SELECT COALESCE(SUM(file_size + COALESCE(low_size, 0)), 0) AS used FROM videos WHERE (upload_completed = 1 OR datetime(created_at) >= datetime('now', '-2 hours'))",
	).first();
	return Number(row?.used || 0);
}

// Records a signed-in user on first sight and refreshes last_seen at most hourly.
// Returns the account's suspension state so callers can refuse blocked users.
export async function registerUser(env, principal) {
	const id = principal.ownerId;
	const email = principal.email || null;
	await env.DB.prepare(
		`INSERT INTO users (user_id, email, last_seen_at) VALUES (?, ?, datetime('now'))
		 ON CONFLICT(user_id) DO UPDATE SET
		   email = COALESCE(excluded.email, users.email),
		   last_seen_at = datetime('now')
		 WHERE users.last_seen_at IS NULL OR users.last_seen_at < datetime('now', '-1 hour')
		    OR users.email IS NOT COALESCE(excluded.email, users.email)`,
	)
		.bind(id, email)
		.run();
	if (principal.name) {
		await env.DB.prepare(
			`INSERT INTO creator_profiles (owner_id, display_name) VALUES (?, ?)
			 ON CONFLICT(owner_id) DO UPDATE SET display_name = excluded.display_name
			 WHERE creator_profiles.display_name IS NOT excluded.display_name`,
		)
			.bind(id, principal.name)
			.run();
	}
	const restriction = await env.DB.prepare(
		"SELECT suspended, reason FROM account_restrictions WHERE owner_id = ?",
	)
		.bind(id)
		.first();
	return { suspended: restriction?.suspended === 1, reason: restriction?.reason || "" };
}

export async function handleMe(env, principal) {
	const quotaBytes = await quotaBytesFor(env, principal.ownerId);
	return jsonResponse({
		email: principal.email,
		isAdmin: Boolean(principal.isSuperAdmin),
		usedBytes: await ownerUsageBytes(env, principal.ownerId),
		quotaBytes,
		unlimited: quotaBytes === 0,
		maxVideos: await maxVideosFor(env, principal.ownerId),
		videoCount: await ownerVideoCount(env, principal.ownerId),
	});
}

// ---------- Super-admin ----------

export async function handleAdminOverview(env) {
	const [users, videos, suspended, recent, views] = await Promise.all([
		env.DB.prepare("SELECT COUNT(*) AS n FROM users").first(),
		env.DB.prepare("SELECT COUNT(*) AS n FROM videos WHERE upload_completed = 1").first(),
		env.DB.prepare(
			"SELECT COUNT(*) AS n FROM account_restrictions WHERE suspended = 1",
		).first(),
		env.DB.prepare(
			"SELECT COUNT(*) AS n FROM users WHERE created_at >= datetime('now', '-7 days')",
		).first(),
		env.DB.prepare("SELECT COALESCE(SUM(view_count), 0) AS n FROM videos").first(),
	]);
	return jsonResponse({
		newUsers7d: recent.n,
		totalViews: Number(views.n || 0),
		users: users.n,
		videos: videos.n,
		suspendedUsers: suspended.n,
		totalBytes: await totalUsageBytes(env),
		globalCapBytes: globalCapBytes(env),
		defaultQuotaBytes: defaultQuotaBytes(env),
		defaultMaxVideos: defaultMaxVideos(env),
	});
}

export async function handleAdminListUsers(env, request) {
	const url = new URL(request.url);
	const search = (url.searchParams.get("q") || "").trim().toLowerCase().slice(0, 100);
	const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 100, 1), 200);
	const offset = Math.max(Number(url.searchParams.get("offset")) || 0, 0);
	const rows = await env.DB.prepare(
		`SELECT u.user_id, u.email, cp.display_name AS name, u.quota_bytes, u.max_videos,
		        COALESCE(v.views, 0) AS views, u.created_at, u.last_seen_at,
		        COALESCE(v.used, 0) AS used_bytes, COALESCE(v.n, 0) AS videos,
		        COALESCE(ar.suspended, 0) AS suspended, COALESCE(ar.reason, '') AS suspended_reason
		 FROM users u
		 LEFT JOIN (SELECT owner_id, SUM(file_size + COALESCE(low_size, 0)) AS used, COUNT(*) AS n, SUM(view_count) AS views FROM videos WHERE (upload_completed = 1 OR datetime(created_at) >= datetime('now', '-2 hours')) GROUP BY owner_id) v
		   ON v.owner_id = u.user_id
		 LEFT JOIN account_restrictions ar ON ar.owner_id = u.user_id
		 LEFT JOIN creator_profiles cp ON cp.owner_id = u.user_id
		 WHERE (? = '' OR (lower(COALESCE(u.email, '')) LIKE '%' || ? || '%' OR lower(COALESCE(cp.display_name, '')) LIKE '%' || ? || '%'))
		 ORDER BY used_bytes DESC, u.created_at DESC
		 LIMIT ? OFFSET ?`,
	)
		.bind(search, search, search, limit, offset)
		.all();
	const fallback = defaultQuotaBytes(env);
	return jsonResponse({
		users: (rows.results || []).map((row) => ({
			id: row.user_id,
			email: row.email,
			name: row.name || null,
			views: Number(row.views || 0),
			usedBytes: Number(row.used_bytes),
			videos: Number(row.videos),
			quotaBytes: row.quota_bytes === null ? fallback : Number(row.quota_bytes),
			customQuota: row.quota_bytes !== null,
			maxVideos: row.max_videos === null || row.max_videos === undefined ? defaultMaxVideos(env) : Number(row.max_videos),
			customMaxVideos: row.max_videos !== null && row.max_videos !== undefined,
			suspended: row.suspended === 1,
			suspendedReason: row.suspended_reason,
			createdAt: row.created_at,
			lastSeenAt: row.last_seen_at,
		})),
	});
}

async function recordModeration(env, action, target, reason) {
	await env.DB.prepare("INSERT INTO moderation_actions (action, target, reason) VALUES (?, ?, ?)")
		.bind(action, target, reason)
		.run();
}

async function userExists(env, userId) {
	return env.DB.prepare("SELECT user_id, email FROM users WHERE user_id = ?").bind(userId).first();
}

// PATCH body: { quotaMb?: number | null, suspended?: boolean, reason?: string }
export async function handleAdminUpdateUser(request, env, userId, actor = null) {
	const target = await userExists(env, userId);
	if (!target) return errorResponse("User not found", 404);
	const body = await limitedJson(request, 4096);
	const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : "";
	if ("quotaMb" in body) {
		if (body.quotaMb === null) {
			await env.DB.prepare("UPDATE users SET quota_bytes = NULL WHERE user_id = ?")
				.bind(userId)
				.run();
		} else if (
			typeof body.quotaMb === "number" &&
			Number.isFinite(body.quotaMb) &&
			body.quotaMb >= 0
		) {
			await env.DB.prepare("UPDATE users SET quota_bytes = ? WHERE user_id = ?")
				.bind(Math.floor(body.quotaMb * MB), userId)
				.run();
		} else {
			return errorResponse("quotaMb must be a non-negative number or null");
		}
	}
	if ("maxVideos" in body) {
		if (body.maxVideos === null) {
			await env.DB.prepare("UPDATE users SET max_videos = NULL WHERE user_id = ?")
				.bind(userId)
				.run();
		} else if (
			Number.isInteger(body.maxVideos) &&
			body.maxVideos >= 0 &&
			body.maxVideos <= 1000000
		) {
			await env.DB.prepare("UPDATE users SET max_videos = ? WHERE user_id = ?")
				.bind(body.maxVideos, userId)
				.run();
		} else {
			return errorResponse("maxVideos must be a whole number or null");
		}
	}
	if ("quotaMb" in body)
		await audit(env, actor, "set-quota", target.email || userId, body.quotaMb === null ? "reset to default" : `${body.quotaMb} MB`);
	if ("maxVideos" in body)
		await audit(env, actor, "set-max-recordings", target.email || userId, body.maxVideos === null ? "reset to default" : String(body.maxVideos));
	if ("suspended" in body) {
		if (typeof body.suspended !== "boolean")
			return errorResponse("suspended must be a boolean");
		await recordModeration(
			env,
			body.suspended ? "suspend-account" : "restore-account",
			userId,
			reason || (body.suspended ? "Suspended by admin" : "Restored by admin"),
		);
		await audit(env, actor, body.suspended ? "suspend-account" : "restore-account", target.email || userId, reason);
	}
	return jsonResponse({ ok: true });
}

// Terminate = block the account permanently and (optionally) erase its videos.
// The Supabase login itself is not deleted (that needs a service-role key the
// Worker deliberately does not hold); a suspended account can no longer use Reelo.
export async function handleAdminTerminateUser(request, env, userId, deleteVideo, actor = null) {
	const target = await userExists(env, userId);
	if (!target) return errorResponse("User not found", 404);
	const body = await limitedJson(request, 4096);
	const reason =
		typeof body.reason === "string" && body.reason.trim()
			? body.reason.trim().slice(0, 500)
			: "Terminated by admin";
	await recordModeration(env, "suspend-account", userId, reason);
	let deleted = 0;
	if (body.purge !== false) {
		const videos = await env.DB.prepare("SELECT share_code FROM videos WHERE owner_id = ?")
			.bind(userId)
			.all();
		for (const video of videos.results || []) {
			await deleteVideo(env, video.share_code, userId, actor);
			deleted++;
		}
	}
	await audit(env, actor, "terminate-account", target.email || userId, `${reason}; ${deleted} recordings removed`);
	return jsonResponse({ ok: true, deletedVideos: deleted });
}

// ---------- Admin analytics & moderation ----------

function dayList(days) {
	const out = [];
	const now = Date.now();
	for (let i = days - 1; i >= 0; i--) out.push(new Date(now - i * 86400000).toISOString().slice(0, 10));
	return out;
}

export async function handleAdminStats(env, request) {
	const url = new URL(request.url);
	const days = [7, 30, 90].includes(Number(url.searchParams.get("days")))
		? Number(url.searchParams.get("days"))
		: 30;
	const since = `-${days - 1} days`;
	const [signups, uploads, comments, before, top, transcripts, withViews] = await Promise.all([
		env.DB.prepare(
			"SELECT date(created_at) AS d, COUNT(*) AS n FROM users WHERE date(created_at) >= date('now', ?) GROUP BY d",
		).bind(since).all(),
		env.DB.prepare(
			"SELECT date(created_at) AS d, COUNT(*) AS n, COALESCE(SUM(file_size), 0) AS bytes FROM videos WHERE upload_completed = 1 AND date(created_at) >= date('now', ?) GROUP BY d",
		).bind(since).all(),
		env.DB.prepare(
			"SELECT date(created_at) AS d, COUNT(*) AS n FROM comments WHERE date(created_at) >= date('now', ?) GROUP BY d",
		).bind(since).all(),
		env.DB.prepare(
			"SELECT COALESCE(SUM(file_size), 0) AS bytes FROM videos WHERE upload_completed = 1 AND date(created_at) < date('now', ?)",
		).bind(since).first(),
		env.DB.prepare(
			`SELECT u.email, COALESCE(cp.display_name, '') AS name, COUNT(v.id) AS videos, COALESCE(SUM(v.file_size), 0) AS bytes
			 FROM users u JOIN videos v ON v.owner_id = u.user_id AND v.upload_completed = 1 LEFT JOIN creator_profiles cp ON cp.owner_id = u.user_id
			 GROUP BY u.user_id ORDER BY bytes DESC LIMIT 5`,
		).all(),
		env.DB.prepare("SELECT COUNT(DISTINCT video_id) AS n FROM transcript_segments").first(),
		env.DB.prepare("SELECT COALESCE(SUM(duration), 0) AS secs, COUNT(*) AS n FROM videos WHERE upload_completed = 1").first(),
	]);
	const map = (res, key) => Object.fromEntries((res.results || []).map((r) => [r.d, Number(r[key])]));
	const su = map(signups, "n");
	const up = map(uploads, "n");
	const ub = map(uploads, "bytes");
	const cm = map(comments, "n");
	let running = Number(before?.bytes || 0);
	const series = dayList(days).map((day) => {
		running += ub[day] || 0;
		return {
			day,
			signups: su[day] || 0,
			uploads: up[day] || 0,
			uploadedBytes: ub[day] || 0,
			comments: cm[day] || 0,
			storageBytes: running,
		};
	});
	return jsonResponse({
		days,
		series,
		topUsers: (top.results || []).map((r) => ({
			email: r.email,
			name: r.name || null,
			videos: Number(r.videos),
			bytes: Number(r.bytes),
		})),
		videosWithTranscript: Number(transcripts?.n || 0),
		totalVideos: Number(withViews?.n || 0),
		totalMinutes: Math.round(Number(withViews?.secs || 0) / 60),
	});
}

export async function handleAdminListComments(env, request) {
	const url = new URL(request.url);
	const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 50, 1), 200);
	const offset = Math.max(Number(url.searchParams.get("offset")) || 0, 0);
	const rows = await env.DB.prepare(
		`SELECT c.id, c.text, c.author_name, c.created_at, c.timestamp, v.share_code, v.title
		 FROM comments c JOIN videos v ON v.id = c.video_id
		 ORDER BY c.id DESC LIMIT ? OFFSET ?`,
	).bind(limit, offset).all();
	return jsonResponse({
		comments: (rows.results || []).map((r) => ({
			id: r.id,
			text: r.text,
			author: r.author_name,
			createdAt: r.created_at,
			timestamp: r.timestamp,
			shareCode: r.share_code,
			videoTitle: r.title,
		})),
	});
}

export async function handleAdminDeleteComment(env, id, actor = null) {
	const result = await env.DB.prepare("DELETE FROM comments WHERE id = ?").bind(id).run();
	if (!result.meta?.changes) return errorResponse("Comment not found", 404);
	await recordModeration(env, "delete-comment", String(id), "Removed by admin");
	await audit(env, actor, "delete-comment", `comment ${id}`, "Removed by admin");
	return jsonResponse({ ok: true });
}

// All recordings across the service (admin view).
export async function handleAdminListVideos(env, request) {
	const url = new URL(request.url);
	const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 50, 1), 200);
	const offset = Math.max(Number(url.searchParams.get("offset")) || 0, 0);
	const rows = await env.DB.prepare(
		`SELECT v.share_code, v.title, v.upload_completed, v.file_size, v.duration, v.created_at, v.view_count, u.email,
		        (SELECT COUNT(*) FROM comments c WHERE c.video_id = v.id) AS comments,
		        (SELECT COUNT(*) FROM transcript_segments t WHERE t.video_id = v.id) AS segments
		 FROM videos v LEFT JOIN users u ON u.user_id = v.owner_id
		 ORDER BY v.id DESC LIMIT ? OFFSET ?`,
	).bind(limit, offset).all();
	return jsonResponse({
		videos: (rows.results || []).map((r) => ({
			shareCode: r.share_code,
			title: r.title,
			complete: r.upload_completed === 1,
			bytes: Number(r.file_size),
			duration: Number(r.duration),
			createdAt: r.created_at,
			views: Number(r.view_count),
			owner: r.email,
			comments: Number(r.comments),
			hasTranscript: Number(r.segments) > 0,
		})),
	});
}

// Uploads that started but never finished (failed or cancelled) free their space here.
export async function handleAdminPurgeStuck(env, deleteVideo, actor = null) {
	const stuck = await env.DB.prepare(
		"SELECT share_code FROM videos WHERE upload_completed = 0 AND datetime(created_at) <= datetime('now', '-2 hours')",
	).all();
	let purged = 0;
	for (const row of stuck.results || []) {
		await deleteVideo(env, row.share_code, null, actor);
		purged++;
	}
	return jsonResponse({ ok: true, purged });
}
