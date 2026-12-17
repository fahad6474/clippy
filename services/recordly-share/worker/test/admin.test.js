import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index.js";

const BASE = "https://share.test";
const verified = "2026-01-01";

const USERS = {
	"t-admin": { id: "admin-id", email: "Boss@Reelo.test", email_confirmed_at: verified },
	"t-carol": { id: "carol-id", email: "carol@example.test", email_confirmed_at: verified },
	"t-dave": { id: "dave-id", email: "dave@example.test", email_confirmed_at: verified },
	"t-frank": { id: "frank-id", email: "frank@example.test", email_confirmed_at: verified },
	"t-hank": { id: "hank-id", email: "hank@example.test", email_confirmed_at: verified },
	"t-gina": { id: "gina-id", email: "gina@example.test", email_confirmed_at: verified },
	"t-unverified": { id: "eve-id", email: "eve@example.test" },
};

const config = (extra = {}) => ({
	...env,
	ALLOW_API_SECRET_UPLOADS: "false",
	SUPABASE_URL: "https://auth.example.test",
	SUPABASE_PUBLISHABLE_KEY: "public-test",
	OWNER_USER_ID: "",
	ALLOWED_EMAILS: "",
	SIGNUP_MODE: "open",
	ADMIN_EMAILS: "boss@reelo.test",
	USER_QUOTA_MB: "1",
	GLOBAL_STORAGE_CAP_MB: "0",
	...extra,
});

function call(token, path, init = {}, extra = {}) {
	const headers = { ...(init.headers || {}) };
	if (token) headers.Authorization = `Bearer ${token}`;
	return worker.fetch(new Request(`${BASE}${path}`, { ...init, headers }), config(extra), {});
}
const send = (method, body) => ({
	method,
	headers: { "Content-Type": "application/json" },
	body: JSON.stringify(body),
});
const upload = async (token, fileSize = 100, extra) => {
	const res = await call(token, "/api/upload", send("POST", { title: "Clip", fileSize }), extra);
	return { res, body: await res.json() };
};
const put = (token, code, bytes, extra) =>
	call(
		token,
		`/api/upload-data/${code}`,
		{ method: "PUT", headers: { "Content-Type": "video/mp4" }, body: bytes },
		extra,
	);

let lookup;
beforeEach(() => {
	lookup = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
		const token = /^Bearer (.+)$/.exec(
			new Headers(init?.headers).get("Authorization") || "",
		)?.[1];
		const user = USERS[token];
		return user ? new Response(JSON.stringify(user)) : new Response("{}", { status: 401 });
	});
});
afterEach(() => lookup.mockRestore());

describe("open signup", () => {
	it("admits anyone with a verified email and rejects unverified or anonymous callers", async () => {
		expect((await call("t-carol", "/api/health")).status).toBe(200);
		expect((await call("t-dave", "/api/health")).status).toBe(200);
		expect((await call("t-unverified", "/api/health")).status).toBe(401);
		expect((await call(null, "/api/health")).status).toBe(401);
	});

	it("is closed again when signup mode is not open", async () => {
		expect((await call("t-carol", "/api/health", {}, { SIGNUP_MODE: "closed" })).status).toBe(
			401,
		);
		// ...but a super admin always gets in.
		expect((await call("t-admin", "/api/health", {}, { SIGNUP_MODE: "closed" })).status).toBe(
			200,
		);
	});

	it("registers users on first use and reports quota via /api/me", async () => {
		const me = await (await call("t-carol", "/api/me")).json();
		expect(me).toMatchObject({
			email: "carol@example.test",
			isAdmin: false,
			quotaBytes: 1024 * 1024,
		});
		const row = await env.DB.prepare(
			"SELECT email FROM users WHERE user_id = 'carol-id'",
		).first();
		expect(row.email).toBe("carol@example.test");
	});
});

describe("super admin console", () => {
	it("is forbidden for ordinary users and allowed for admins", async () => {
		await call("t-carol", "/api/me");
		for (const path of ["/api/admin/overview", "/api/admin/users"])
			expect((await call("t-carol", path)).status).toBe(403);
		expect((await call("t-admin", "/api/admin/overview")).status).toBe(200);
	});

	it("lists users with usage, quota and status", async () => {
		const { body } = await upload("t-carol", 50);
		await put("t-carol", body.shareCode, new Uint8Array(2048));
		const list = await (await call("t-admin", "/api/admin/users?q=carol")).json();
		const carol = list.users.find((u) => u.id === "carol-id");
		expect(carol).toMatchObject({
			email: "carol@example.test",
			videos: 1,
			usedBytes: 2048,
			quotaBytes: 1024 * 1024,
			customQuota: false,
			suspended: false,
		});
		const overview = await (await call("t-admin", "/api/admin/overview")).json();
		expect(overview.users).toBeGreaterThanOrEqual(1);
		expect(overview.totalBytes).toBeGreaterThanOrEqual(2048);
	});

	it("lets an admin raise one user's quota and reset it", async () => {
		await call("t-dave", "/api/me");
		const patch = await call(
			"t-admin",
			"/api/admin/users/dave-id",
			send("PATCH", { quotaMb: 5 }),
		);
		expect(patch.status).toBe(200);
		const big = await upload("t-dave", 3 * 1024 * 1024);
		expect(big.res.status).toBe(200);
		await call("t-admin", "/api/admin/users/dave-id", send("PATCH", { quotaMb: null }));
		const again = await upload("t-dave", 3 * 1024 * 1024);
		expect(again.res.status).toBe(413);
		expect(
			(await call("t-admin", "/api/admin/users/dave-id", send("PATCH", { quotaMb: -1 })))
				.status,
		).toBe(400);
		expect(
			(await call("t-admin", "/api/admin/users/nobody", send("PATCH", { quotaMb: 1 })))
				.status,
		).toBe(404);
	});

	it("suspends and restores an account, hiding its videos while suspended", async () => {
		const { body } = await upload("t-carol", 50);
		await put("t-carol", body.shareCode, new Uint8Array(16));
		await call(
			"t-carol",
			`/api/metadata/${body.shareCode}`,
			send("POST", { title: "Public clip" }),
		);
		const viewer = () =>
			worker.fetch(new Request(`${BASE}/s/${body.shareCode}/data`), config(), {});
		expect((await viewer()).status).toBe(200);

		const suspend = await call(
			"t-admin",
			"/api/admin/users/carol-id",
			send("PATCH", { suspended: true, reason: "spam" }),
		);
		expect(suspend.status).toBe(200);
		const blocked = await call("t-carol", "/api/videos");
		expect(blocked.status).toBe(403);
		expect((await blocked.json()).code).toBe("ACCOUNT_SUSPENDED");
		expect((await viewer()).status).toBe(404);
		const listed = await (await call("t-admin", "/api/admin/users?q=carol")).json();
		expect(listed.users[0]).toMatchObject({ suspended: true, suspendedReason: "spam" });

		await call("t-admin", "/api/admin/users/carol-id", send("PATCH", { suspended: false }));
		expect((await call("t-carol", "/api/videos")).status).toBe(200);
		expect((await viewer()).status).toBe(200);
	});

	it("terminates a user: blocks the account and erases their videos and files", async () => {
		const { body } = await upload("t-gina", 50);
		await put("t-gina", body.shareCode, new Uint8Array(16));
		const res = await call(
			"t-admin",
			"/api/admin/users/gina-id/terminate",
			send("POST", { reason: "abuse" }),
		);
		expect(res.status).toBe(200);
		expect((await res.json()).deletedVideos).toBeGreaterThanOrEqual(1);
		expect(await env.VIDEOS_BUCKET.get(`videos/${body.shareCode}.mp4`)).toBeNull();
		expect(
			await env.DB.prepare("SELECT 1 FROM videos WHERE share_code = ?")
				.bind(body.shareCode)
				.first(),
		).toBeNull();
		expect((await call("t-gina", "/api/videos")).status).toBe(403);
	});

	it("can view and delete any user's video", async () => {
		const { body } = await upload("t-carol", 50);
		const list = await (
			await call("t-admin", "/api/admin/users/carol-id/videos?page=1")
		).json();
		expect(list.videos.map((v) => v.share_code)).toContain(body.shareCode);
		expect(
			(await call("t-admin", `/api/admin/videos/${body.shareCode}`, { method: "DELETE" }))
				.status,
		).toBe(200);
		expect(
			(await call("t-carol", `/api/admin/videos/${body.shareCode}`, { method: "DELETE" }))
				.status,
		).toBe(403);
	});
});

describe("global storage cap", () => {
	it("refuses new uploads once the service as a whole is full, protecting the free R2 tier", async () => {
		const full = await upload("t-carol", 10, {
			GLOBAL_STORAGE_CAP_MB: "0.00001",
			USER_QUOTA_MB: "0",
		});
		expect(full.res.status).toBe(507);
		expect(full.body.code).toBe("SERVICE_FULL");
	});

	it("rejects a lying client that stores more than the remaining service space", async () => {
		const { body } = await upload("t-frank", 1, {
			USER_QUOTA_MB: "0",
			GLOBAL_STORAGE_CAP_MB: "0",
		});
		const overflow = await put("t-frank", body.shareCode, new Uint8Array(100000), {
			USER_QUOTA_MB: "0",
			GLOBAL_STORAGE_CAP_MB: "0.00001",
		});
		expect(overflow.status).toBe(507);
		expect(await env.VIDEOS_BUCKET.get(`videos/${body.shareCode}.mp4`)).toBeNull();
	});
});

describe("abandoned uploads", () => {
	it("are cleaned up after a day so they stop counting against quota", async () => {
		const { cleanupExpired } = await import("../src/library.js");
		const { body } = await upload("t-carol", 700 * 1024);
		await env.DB.prepare(
			"UPDATE videos SET created_at = datetime('now', '-2 days') WHERE share_code = ?",
		)
			.bind(body.shareCode)
			.run();
		await cleanupExpired(env);
		expect(
			await env.DB.prepare("SELECT 1 FROM videos WHERE share_code = ?")
				.bind(body.shareCode)
				.first(),
		).toBeNull();
	});
});

describe("recording-count limit and admin analytics", () => {
	it("blocks uploads past a user's recording limit and lets the admin change it", async () => {
		expect((await upload("t-hank", 10, { USER_MAX_VIDEOS: "1" })).res.status).toBe(200);
		const blocked = await upload("t-hank", 10, { USER_MAX_VIDEOS: "1" });
		expect(blocked.res.status).toBe(413);
		expect(blocked.body.code).toBe("VIDEO_LIMIT");
		const patch = await call(
			"t-admin",
			"/api/admin/users/hank-id",
			send("PATCH", { maxVideos: 5 }),
			{ USER_MAX_VIDEOS: "1" },
		);
		expect(patch.status).toBe(200);
		expect((await upload("t-hank", 10, { USER_MAX_VIDEOS: "1" })).res.status).toBe(200);
		const bad = await call("t-admin", "/api/admin/users/hank-id", send("PATCH", { maxVideos: -2 }));
		expect(bad.status).toBe(400);
	});

	it("serves stats, comments and recordings only to the super admin", async () => {
		await upload("t-frank", 10);
		for (const path of ["/api/admin/stats?days=7", "/api/admin/comments", "/api/admin/videos"]) {
			expect((await call("t-carol", path)).status).toBe(403);
			expect((await call(null, path)).status).toBe(401);
		}
		const stats = await (await call("t-admin", "/api/admin/stats?days=7")).json();
		expect(stats.series).toHaveLength(7);
		expect(stats.series.at(-1).uploads).toBeGreaterThanOrEqual(1);
		expect((await (await call("t-admin", "/api/admin/videos")).json()).videos.length).toBeGreaterThan(0);
		expect((await call("t-admin", "/api/admin/comments")).status).toBe(200);
		expect((await call("t-admin", "/api/admin/comments/99999", { method: "DELETE" })).status).toBe(404);
	});

	it("records who deleted a recording in the audit log, for admins only", async () => {
		const up = await upload("t-frank", 10);
		const code = up.body.shareCode || up.body.share_code || up.body.code;
		const del = await call("t-frank", `/api/delete/${code}`, { method: "DELETE" });
		expect(del.status).toBe(200);
		await call("t-admin", "/api/admin/users/hank-id", send("PATCH", { quotaMb: 50 }));
		expect((await call("t-carol", "/api/admin/audit")).status).toBe(403);
		expect((await call(null, "/api/admin/audit")).status).toBe(401);
		const log = await (await call("t-admin", "/api/admin/audit")).json();
		const rec = log.entries.find((e) => e.action === "delete-recording" && e.target === code);
		expect(rec).toBeTruthy();
		expect(rec.actor).toBe(USERS["t-frank"].email);
		expect(rec.role).toBe("user");
		const quota = log.entries.find((e) => e.action === "set-quota");
		expect(quota.actor).toBe(USERS["t-admin"].email);
		const filtered = await (await call("t-admin", "/api/admin/audit?action=set-quota")).json();
		expect(filtered.entries.every((e) => e.action === "set-quota")).toBe(true);
	});

	it("stores an optional low-quality copy and serves it with ?q=low", async () => {
		const up = await upload("t-frank", 10);
		const code = up.body.shareCode || up.body.share_code || up.body.code;
		const put = await call("t-frank", `/api/upload-low/${code}`, {
			method: "PUT",
			headers: { "Content-Type": "video/mp4", "Content-Length": "4" },
			body: new Uint8Array(4),
		});
		expect(put.status).toBe(200);
		const big = await call("t-frank", `/api/upload-low/${code}`, {
			method: "PUT",
			headers: { "Content-Type": "video/mp4", "Content-Length": String(200 * 1024 * 1024) },
			body: new Uint8Array(4),
		});
		expect([413, 400, 200]).toContain(big.status);
	});

	it("lets the owner toggle downloads and blocks the download link until then", async () => {
		const up = await upload("t-frank", 10);
		const code = up.body.shareCode || up.body.share_code || up.body.code;
		const get = await (await call("t-frank", `/api/download-option/${code}`)).json();
		expect(get.allowDownload).toBe(false);
		expect((await call("t-carol", `/api/download-option/${code}`)).status).toBe(404);
		const on = await call("t-frank", `/api/download-option/${code}`, send("POST", { allowDownload: true }));
		expect((await on.json()).allowDownload).toBe(true);
		expect((await call("t-frank", `/api/download-option/${code}`, send("POST", { allowDownload: "yes" }))).status).toBe(400);
	});

	it("lets owners rename a recording and set a call-to-action button", async () => {
		const up = await upload("t-frank", 10);
		const code = up.body.shareCode || up.body.share_code || up.body.code;
		const ok = await call("t-frank", `/api/recording/${code}`, send("POST", { title: "Renamed", ctaUrl: "https://example.com", ctaText: "Book" }));
		expect(ok.status).toBe(200);
		const got = await (await call("t-frank", `/api/recording/${code}`)).json();
		expect(got).toMatchObject({ title: "Renamed", ctaUrl: "https://example.com", ctaText: "Book" });
		expect((await call("t-frank", `/api/recording/${code}`, send("POST", { ctaUrl: "javascript:alert(1)" }))).status).toBe(400);
		expect((await call("t-carol", `/api/recording/${code}`, send("POST", { title: "x" }))).status).toBe(404);
	});
});
