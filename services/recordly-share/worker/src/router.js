import { AVAILABLE_RECORDING_SQL } from "./video.js";

// Adapted from Voom (MIT), Copyright (c) 2026 Aritro Paul.
// See ../../LICENSE and ../../../../THIRD_PARTY_NOTICES.md for attribution.

import {
	commentViewer,
	handleCommentLogin,
	handleCommentLogout,
	handleCommentRegister,
} from "./accounts.js";
import {
	checkLoginRateLimit,
	clearLoginRateLimit,
	dashboardCookieAuthed,
	dashboardPassword,
	expectedSessionToken,
	handleVerifyPassword,
	isDashboardAuthed,
	resolveApiPrincipal,
	verifyPasswordAuth,
} from "./auth.js";
import { timingSafeEqual } from "./crypto.js";
import {
	handleComment,
	handleGetComments,
	handleGetReactions,
	handleManageComment,
	handleReact,
} from "./feedback.js";
import { errorResponse, jsonResponse } from "./http.js";
import { actorOf, handleAdminAudit } from "./audit.js";
import {
	handleCheckViews,
	handleDelete,
	handleDesktopRelease,
	handleLibrarySearch,
	handleListVideos,
	handleRenew,
} from "./library.js";
import {
	handleOGImage,
	handleOGPage,
	handleShareData,
	handleVideoStream,
	handleVTT,
} from "./media.js";
import { handleReport } from "./moderation.js";
import { ensureSchema } from "./schema.js";
import {
	decodeUploadId,
	handleMetadata,
	handleMultipartAbort,
	handleMultipartComplete,
	handleMultipartPart,
	handleMultipartStart,
	handleUpload,
	handleUploadData,
	handleDownloadOption,
	handleEditRecording,
	handleOwnerModeration,
	handleOwnerDownload,
	handleUploadLow,
	handleUploadThumbnail,
} from "./uploads.js";
import {
	handleAdminListUsers,
	handleAdminOverview,
	handleAdminTerminateUser,
	handleAdminUpdateUser,
	handleMe,
	ownerUsageBytes,
	quotaBytesFor,
	registerUser,
	handleAdminStats,
	handleAdminPurgeStuck,
	handleAdminListComments,
	handleAdminDeleteComment,
	handleAdminListVideos,
} from "./users.js";

export async function handleRequest(request, env) {
	const url = new URL(request.url);
	const path = url.pathname;
	// Never let a stale hosted configuration fall back to single-owner access.
	if (env.HOSTED_MODE === "true")
		return errorResponse("Hosted deployments require the separate private service", 503);
	if (
		path === "/api/billing" ||
		path.startsWith("/api/billing/") ||
		(path.startsWith("/billing/") && path !== "/billing/")
	)
		return errorResponse("Not found", 404);

	// Public policies must remain reachable during database outages.
	if (
		["/privacy", "/terms", "/billing", "/contact"].includes(path.replace(/\/$/, "")) &&
		["GET", "HEAD"].includes(request.method) &&
		env.ASSETS
	)
		return env.ASSETS.fetch(request);

	await ensureSchema(env);

	// Public Supabase settings for the web sign-in (the publishable key is public by design).
	if (path === "/cloud/config" && request.method === "GET") {
		if (!env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY)
			return errorResponse("Sign-in is not configured", 503);
		return new Response(
			JSON.stringify({
				url: env.SUPABASE_URL,
				publishableKey: env.SUPABASE_PUBLISHABLE_KEY,
				authCaptcha: { enabled: false },
			}),
			{
				headers: {
					"Content-Type": "application/json",
					"Cache-Control": "public, max-age=300",
				},
			},
		);
	}

	// Super-admin console page; the data behind it is protected by /api/admin/*.
	if (path === "/admin" && request.method === "GET") {
		return env.ASSETS.fetch(new Request(new URL("/admin", url), request));
	}

	if (path === "/auth/session" && request.method === "GET") {
		const viewer = await commentViewer(request, env);
		return jsonResponse({
			user: viewer ? { email: viewer.email, displayName: viewer.display_name } : null,
		});
	}
	if (path === "/auth/register" && request.method === "POST") {
		return handleCommentRegister(request, env);
	}
	if (path === "/auth/login" && request.method === "POST") {
		return handleCommentLogin(request, env);
	}
	if (path === "/auth/logout" && request.method === "POST") {
		return handleCommentLogout(request, env);
	}

	// Library login (public — no bearer required; form POST)
	if (path === "/library/login" && request.method === "POST") {
		const ip = request.headers.get("CF-Connecting-IP") || "unknown";
		if (!checkLoginRateLimit(ip)) {
			return new Response("Too many attempts — try again later", { status: 429 });
		}
		const form = await request.formData();
		const password = form.get("password") || "";
		if (timingSafeEqual(password, dashboardPassword(env))) {
			clearLoginRateLimit(ip);
			const token = await expectedSessionToken(env);
			return new Response(null, {
				status: 302,
				headers: {
					Location: "/library",
					"Set-Cookie": `voom_session=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=604800`,
				},
			});
		}
		return new Response(null, { status: 302, headers: { Location: "/library/login?error=1" } });
	}

	// Library logout
	if (path === "/library/logout" && request.method === "GET") {
		return new Response(null, {
			status: 302,
			headers: {
				Location: "/library/login",
				"Set-Cookie": "voom_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0",
			},
		});
	}

	// Library dashboard (auth-gated)
	// Internal asset is /lib.html (not /library.html) so the ASSETS binding
	// does not auto-serve it before the worker runs (no run_worker_first needed).
	if (path === "/library" && request.method === "GET") {
		// Operators with the library password get the all-recordings dashboard.
		// Everyone else gets the account app: sign in, then their own library.
		const page = (await isDashboardAuthed(request, env)) ? "/lib" : "/cloud-home";
		return env.ASSETS.fetch(new Request(new URL(page, url), request));
	}

	// Library login page (public)
	if (path === "/library/login" && request.method === "GET") {
		return env.ASSETS.fetch(new Request(new URL("/lib-login", url), request));
	}

	// API routes (authenticated)
	if (path.startsWith("/api/")) {
		if (request.method === "OPTIONS") {
			return new Response(null, {
				headers: {
					"Access-Control-Allow-Origin": "*",
					"Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
					"Access-Control-Allow-Headers": "Authorization, Content-Type",
				},
			});
		}

		if (path === "/api/public-config" && request.method === "GET")
			return jsonResponse({ googleClientId: env.GOOGLE_CLIENT_ID || null });
		if (path === "/api/desktop-release" && request.method === "GET")
			return handleDesktopRelease(env);

		// Signed-in users act only on their own recordings (ownerId); the API
		// secret / library password act as admin (ownerId === null, no filter).
		const principal = await resolveApiPrincipal(request, env);
		if (!principal) return errorResponse("Unauthorized", 401);
		const ownerId = principal.ownerId;

		// Keep a record of every signed-in user and refuse suspended accounts.
		// Super admins are never locked out of their own service.
		if (ownerId !== null) {
			const state = await registerUser(env, principal);
			if (state.suspended && !principal.isSuperAdmin) {
				return jsonResponse(
					{
						error: "This account has been suspended.",
						code: "ACCOUNT_SUSPENDED",
						reason: state.reason,
					},
					403,
				);
			}
		}

		if (path === "/api/library/search" && request.method === "GET")
			return handleLibrarySearch(env, ownerId, request);

		// Connection check used by the desktop app to validate a worker URL + secret.
		if (path === "/api/health" && request.method === "GET") {
			return jsonResponse({ ok: true, app: "recordly" });
		}

		// Storage used vs. allowance, for the app and library UI.
		if (path === "/api/usage" && request.method === "GET") {
			if (ownerId === null)
				return jsonResponse({ usedBytes: null, quotaBytes: 0, unlimited: true });
			const quotaBytes = await quotaBytesFor(env, ownerId);
			return jsonResponse({
				usedBytes: await ownerUsageBytes(env, ownerId),
				quotaBytes,
				unlimited: quotaBytes === 0,
			});
		}

		if (path === "/api/me" && request.method === "GET") {
			if (ownerId === null)
				return jsonResponse({ email: null, isAdmin: true, unlimited: true });
			return handleMe(env, principal);
		}

		// Super-admin console API.
		if (path.startsWith("/api/admin/")) {
			if (!principal.isSuperAdmin) return errorResponse("Forbidden", 403);
			if (path === "/api/admin/overview" && request.method === "GET")
				return handleAdminOverview(env);
			if (path === "/api/admin/purge-stuck" && request.method === "POST")
				return handleAdminPurgeStuck(env, handleDelete, actorOf(principal));
			if (path === "/api/admin/audit" && request.method === "GET")
				return handleAdminAudit(env, request);
			if (path === "/api/admin/stats" && request.method === "GET")
				return handleAdminStats(env, request);
			if (path === "/api/admin/comments" && request.method === "GET")
				return handleAdminListComments(env, request);
			const adminComment = path.match(/^\/api\/admin\/comments\/(\d{1,12})$/);
			if (adminComment && request.method === "DELETE")
				return handleAdminDeleteComment(env, Number(adminComment[1]), actorOf(principal));
			if (path === "/api/admin/videos" && request.method === "GET")
				return handleAdminListVideos(env, request);
			if (path === "/api/admin/users" && request.method === "GET")
				return handleAdminListUsers(env, request);
			const adminUser = path.match(/^\/api\/admin\/users\/([A-Za-z0-9_-]{1,128})$/);
			if (adminUser && request.method === "PATCH")
				return handleAdminUpdateUser(request, env, adminUser[1], actorOf(principal));
			const adminTerminate = path.match(
				/^\/api\/admin\/users\/([A-Za-z0-9_-]{1,128})\/terminate$/,
			);
			if (adminTerminate && request.method === "POST")
				return handleAdminTerminateUser(request, env, adminTerminate[1], handleDelete, actorOf(principal));
			const adminVideos = path.match(/^\/api\/admin\/users\/([A-Za-z0-9_-]{1,128})\/videos$/);
			if (adminVideos && request.method === "GET")
				return handleListVideos(env, adminVideos[1], request);
			const adminDelete = path.match(/^\/api\/admin\/videos\/([a-z0-9]+)$/);
			if (adminDelete && request.method === "DELETE")
				return handleDelete(env, adminDelete[1], null, actorOf(principal));
			return errorResponse("Not found", 404);
		}

		if (path === "/api/videos" && request.method === "GET") {
			return handleListVideos(env, ownerId, request);
		}

		if (path === "/api/upload" && request.method === "POST") {
			return handleUpload(request, env, ownerId);
		}

		const uploadDataMatch = path.match(/^\/api\/upload-data\/([a-z0-9]+)$/);
		if (uploadDataMatch && request.method === "PUT") {
			return handleUploadData(request, env, uploadDataMatch[1], ownerId);
		}

		const modMatch = path.match(/^\/api\/moderation\/([a-z0-9]+)(\/comments(?:\/\d+)?)?$/);
		if (modMatch) return handleOwnerModeration(request, env, modMatch[1], ownerId, modMatch[2] || "");

		const editRec = path.match(/^\/api\/recording\/([a-z0-9]+)$/);
		if (editRec && (request.method === "GET" || request.method === "POST"))
			return handleEditRecording(request, env, editRec[1], ownerId);
		const ownDl = path.match(/^\/api\/download\/([a-z0-9]+)$/);
		if (ownDl && request.method === "GET") return handleOwnerDownload(env, ownDl[1], ownerId);
		const dlOpt = path.match(/^\/api\/download-option\/([a-z0-9]+)$/);
		if (dlOpt && (request.method === "GET" || request.method === "POST"))
			return handleDownloadOption(request, env, dlOpt[1], ownerId);
		const lowMatch = path.match(/^\/api\/upload-low\/([a-z0-9]+)$/);
		if (lowMatch && request.method === "PUT")
			return handleUploadLow(request, env, lowMatch[1], ownerId);
		const thumbnailMatch = path.match(/^\/api\/upload-thumbnail\/([a-z0-9]+)$/);
		if (thumbnailMatch && request.method === "PUT") {
			return handleUploadThumbnail(request, env, thumbnailMatch[1], ownerId);
		}

		const multipartStartMatch = path.match(/^\/api\/upload-multipart\/([a-z0-9]+)$/);
		if (multipartStartMatch && request.method === "POST") {
			return handleMultipartStart(request, env, multipartStartMatch[1], ownerId);
		}

		const multipartPartMatch = path.match(/^\/api\/upload-part\/([a-z0-9]+)\/(.+?)\/(\d+)$/);
		if (multipartPartMatch && request.method === "PUT") {
			const multipartUploadId = decodeUploadId(multipartPartMatch[2]);
			if (!multipartUploadId) return errorResponse("Invalid multipart upload ID");
			return handleMultipartPart(
				request,
				env,
				multipartPartMatch[1],
				multipartUploadId,
				parseInt(multipartPartMatch[3], 10),
				ownerId,
			);
		}

		const multipartCompleteMatch = path.match(/^\/api\/upload-complete\/([a-z0-9]+)\/(.+)$/);
		if (multipartCompleteMatch && request.method === "POST") {
			const multipartUploadId = decodeUploadId(multipartCompleteMatch[2]);
			if (!multipartUploadId) return errorResponse("Invalid multipart upload ID");
			return handleMultipartComplete(
				request,
				env,
				multipartCompleteMatch[1],
				multipartUploadId,
				ownerId,
			);
		}

		const multipartAbortMatch = path.match(/^\/api\/upload-abort\/([a-z0-9]+)\/(.+)$/);
		if (multipartAbortMatch && request.method === "POST") {
			const multipartUploadId = decodeUploadId(multipartAbortMatch[2]);
			if (!multipartUploadId) return errorResponse("Invalid multipart upload ID");
			return handleMultipartAbort(
				request,
				env,
				multipartAbortMatch[1],
				multipartUploadId,
				ownerId,
			);
		}

		const metadataMatch = path.match(/^\/api\/metadata\/([a-z0-9]+)$/);
		if (metadataMatch && request.method === "POST") {
			return handleMetadata(request, env, metadataMatch[1], ownerId);
		}

		const renewMatch = path.match(/^\/api\/renew\/([a-z0-9]+)$/);
		if (renewMatch && request.method === "POST") {
			return handleRenew(env, renewMatch[1], ownerId);
		}

		const deleteMatch = path.match(/^\/api\/delete\/([a-z0-9]+)$/);
		if (deleteMatch && request.method === "DELETE") {
			return handleDelete(env, deleteMatch[1], ownerId, actorOf(principal));
		}

		if (path === "/api/check-views" && request.method === "POST") {
			return handleCheckViews(request, env, ownerId);
		}

		return errorResponse("Not found", 404);
	}

	// CORS preflight for public endpoints
	if (request.method === "OPTIONS") {
		return new Response(null, {
			headers: {
				"Access-Control-Allow-Origin": "*",
				"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
				"Access-Control-Allow-Headers": "Content-Type",
			},
		});
	}

	// Password verification (public)
	const reportMatch = path.match(/^\/s\/([a-z0-9]+)\/report$/);
	if (reportMatch && request.method === "POST") return handleReport(request, env, reportMatch[1]);

	const verifyMatch = path.match(/^\/s\/([a-z0-9]+)\/verify-password$/);
	if (verifyMatch && request.method === "POST") {
		return handleVerifyPassword(request, env, verifyMatch[1]);
	}

	// Share data endpoint (public, for SPA)
	const dataMatch = path.match(/^\/s\/([a-z0-9]+)\/data$/);
	if (dataMatch && request.method === "GET") {
		return handleShareData(request, env, dataMatch[1]);
	}

	// Reactions (public)
	const reactMatch = path.match(/^\/s\/([a-z0-9]+)\/react$/);
	if (reactMatch && request.method === "POST") {
		return handleReact(request, env, reactMatch[1]);
	}
	const reactGetMatch = path.match(/^\/s\/([a-z0-9]+)\/reactions$/);
	if (reactGetMatch && request.method === "GET") {
		return handleGetReactions(request, env, reactGetMatch[1]);
	}

	// Comments (public)
	const commentMatch = path.match(/^\/s\/([a-z0-9]+)\/comment$/);
	if (commentMatch && request.method === "POST") {
		return handleComment(request, env, commentMatch[1]);
	}
	const commentManageMatch = path.match(/^\/s\/([a-z0-9]+)\/comments\/([^/]+)$/);
	if (commentManageMatch) {
		if (!["PATCH", "DELETE"].includes(request.method)) return errorResponse("Not found", 404);
		return handleManageComment(request, env, commentManageMatch[1], commentManageMatch[2]);
	}
	const commentGetMatch = path.match(/^\/s\/([a-z0-9]+)\/comments$/);
	if (commentGetMatch && request.method === "GET") {
		return handleGetComments(request, env, commentGetMatch[1]);
	}

	// VTT captions
	const vttMatch = path.match(/^\/vtt\/([a-z0-9]+)$/);
	if (vttMatch && request.method === "GET") {
		return handleVTT(request, env, vttMatch[1]);
	}

	// Share page — serve Astro SPA or OG for bots
	const shareMatch = path.match(/^\/s\/([a-z0-9]+)$/);
	if (shareMatch && request.method === "GET") {
		const shareCode = shareMatch[1];
		const ua = request.headers.get("User-Agent") || "";
		if (
			/bot|crawl|spider|facebook|twitter|slack|discord|telegram|whatsapp|linkedin/i.test(ua)
		) {
			return handleOGPage(request, env, shareCode);
		}
		const appRequest = new Request(new URL("/share", url), request);
		// The static shell's validators do not describe per-recording metadata.
		appRequest.headers.delete("If-None-Match");
		appRequest.headers.delete("If-Modified-Since");
		const appResponse = await env.ASSETS.fetch(appRequest);
		return handleOGPage(request, env, shareCode, appResponse);
	}

	// Video streaming
	const videoMatch = path.match(/^\/v\/([a-z0-9]+)$/);
	if (videoMatch && request.method === "GET") {
		return handleVideoStream(request, env, videoMatch[1]);
	}

	// OG image
	const ogMatch = path.match(/^\/og\/([a-z0-9]+)$/);
	if (ogMatch && request.method === "GET") {
		return handleOGImage(env, ogMatch[1]);
	}

	// Embed player — serve Astro embed page
	const embedMatch = path.match(/^\/embed\/([a-z0-9]+)$/);
	if (embedMatch && request.method === "GET") {
		return env.ASSETS.fetch(new Request(new URL("/embed", url), request));
	}

	// Thumbnail (high-res poster) — gated like the OG image: the poster frame
	// of a password-protected or expired video may itself be sensitive.
	const thumbMatch = path.match(/^\/thumb\/([a-z0-9]+)$/);
	if (thumbMatch && request.method === "GET") {
		const video = await env.DB.prepare(
			`SELECT password_hash, expires_at, never_expires FROM videos WHERE share_code = ? AND upload_completed = 1 AND ${AVAILABLE_RECORDING_SQL}`,
		)
			.bind(thumbMatch[1])
			.first();
		if (!video) return new Response("Not found", { status: 404 });
		if (!(await verifyPasswordAuth(request, env, thumbMatch[1], video))) {
			return new Response("Not found", { status: 404 });
		}
		const thumb = await env.VIDEOS_BUCKET.get(`thumbnails/${thumbMatch[1]}.jpg`);
		if (thumb) {
			return new Response(thumb.body, {
				// Recheck the unlock cookie on every protected poster request.
				headers: {
					"Content-Type": "image/jpeg",
					"Cache-Control": "private, no-store",
				},
			});
		}
		return new Response("Not found", { status: 404 });
	}

	// Reelo Studio (the Recordly editor built for the web) is published to R2 under studio/.
	if (path === "/studio") return Response.redirect(`${url.origin}/studio/`, 301);
	// The editor also asks for its bundled media at the site root (/wallpapers/..., /wasm/...).
	const studioRoot = /^\/(wallpapers|wasm|app-icons)\//.test(path) || path === "/rec-button.png";
	if (
		(path.startsWith("/studio/") || studioRoot) &&
		(request.method === "GET" || request.method === "HEAD")
	) {
		const rest = studioRoot
			? decodeURIComponent(path.slice(1))
			: decodeURIComponent(path.slice("/studio/".length)) || "index.html";
		if (rest.includes("..")) return new Response("Not found", { status: 404 });
		const obj = await env.VIDEOS_BUCKET.get(`studio/${rest}`);
		if (!obj) return new Response("Not found", { status: 404 });
		const headers = new Headers();
		obj.writeHttpMetadata(headers);
		headers.set(
			"Cache-Control",
			rest.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache",
		);
		// The editor decodes video with WebCodecs and WASM; keep it same-origin only.
		headers.set("X-Content-Type-Options", "nosniff");
		return new Response(request.method === "HEAD" ? null : obj.body, { headers });
	}

	// Static assets from R2
	if (path === "/icon-64.png" && request.method === "GET") {
		const obj = await env.VIDEOS_BUCKET.get("static/icon-64.png");
		if (obj) {
			return new Response(obj.body, {
				headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=604800" },
			});
		}
	}

	// "/" falls through to the static landing page.

	// Fall through to static assets
	return env.ASSETS.fetch(request);
}
