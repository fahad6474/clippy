import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index.js";

const BASE = "https://share.test";

// Fake Supabase: the bearer token names the user.
const USERS = {
	"token-alice": {
		id: "alice-id",
		email: "alice@example.test",
		email_confirmed_at: "2026-01-01",
	},
	"token-bob": { id: "bob-id", email: "Bob@Example.test", email_confirmed_at: "2026-01-01" },
	"token-unverified": { id: "eve-id", email: "alice@example.test" },
	"token-stranger": {
		id: "stranger-id",
		email: "stranger@example.test",
		email_confirmed_at: "x",
	},
};

const config = (extra = {}) => ({
	...env,
	ALLOW_API_SECRET_UPLOADS: "false",
	SUPABASE_URL: "https://auth.example.test",
	SUPABASE_PUBLISHABLE_KEY: "public-test",
	OWNER_USER_ID: "",
	ALLOWED_EMAILS: "alice@example.test, bob@example.test",
	USER_QUOTA_MB: "1",
	...extra,
});

function call(token, path, init = {}, extra = {}) {
	const headers = { ...(init.headers || {}) };
	if (token) headers.Authorization = `Bearer ${token}`;
	return worker.fetch(new Request(`${BASE}${path}`, { ...init, headers }), config(extra), {});
}

const json = (body) => ({
	method: "POST",
	headers: { "Content-Type": "application/json" },
	body: JSON.stringify(body),
});

async function createFor(token, fileSize = 1000, extra) {
	const res = await call(token, "/api/upload", json({ title: "Clip", fileSize }), extra);
	return {
		res,
		body: res.status === 200 ? await res.json() : await res.json().catch(() => ({})),
	};
}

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

describe("who may sign in", () => {
	it("admits allow-listed friends case-insensitively and rejects everyone else", async () => {
		expect((await call("token-alice", "/api/health")).status).toBe(200);
		expect((await call("token-bob", "/api/health")).status).toBe(200);
		expect((await call("token-stranger", "/api/health")).status).toBe(401);
		expect((await call("not-a-token", "/api/health")).status).toBe(401);
		expect((await call(null, "/api/health")).status).toBe(401);
	});

	it("rejects an allow-listed email that is not verified", async () => {
		expect((await call("token-unverified", "/api/health")).status).toBe(401);
	});

	it("admits nobody when neither an owner nor an allow-list is configured", async () => {
		lookup.mockClear();
		expect((await call("token-alice", "/api/health", {}, { ALLOWED_EMAILS: "" })).status).toBe(
			401,
		);
		expect(lookup).not.toHaveBeenCalled();
	});
});

describe("library isolation", () => {
	it("stores the owner and shows each friend only their own videos", async () => {
		const a = await createFor("token-alice");
		const b = await createFor("token-bob");
		expect(a.res.status).toBe(200);
		expect(b.res.status).toBe(200);

		const row = await env.DB.prepare("SELECT owner_id FROM videos WHERE share_code = ?")
			.bind(a.body.shareCode)
			.first();
		expect(row.owner_id).toBe("alice-id");

		const listA = await (await call("token-alice", "/api/videos?page=1")).json();
		const listB = await (await call("token-bob", "/api/videos?page=1")).json();
		const codesA = listA.videos.map((v) => v.share_code);
		const codesB = listB.videos.map((v) => v.share_code);
		expect(codesA).toContain(a.body.shareCode);
		expect(codesA).not.toContain(b.body.shareCode);
		expect(codesB).toContain(b.body.shareCode);
		expect(codesB).not.toContain(a.body.shareCode);
	});

	it("blocks every write against someone else's recording as not found", async () => {
		const { body } = await createFor("token-alice");
		const code = body.shareCode;
		const mp4 = { "Content-Type": "video/mp4" };
		const attempts = [
			call("token-bob", `/api/upload-data/${code}`, {
				method: "PUT",
				headers: mp4,
				body: "x",
			}),
			call("token-bob", `/api/upload-thumbnail/${code}`, { method: "PUT", body: "x" }),
			call("token-bob", `/api/upload-multipart/${code}`, { method: "POST" }),
			call("token-bob", `/api/upload-abort/${code}/someid`, { method: "POST" }),
			call("token-bob", `/api/metadata/${code}`, json({ title: "hijacked" })),
			call("token-bob", `/api/renew/${code}`, { method: "POST" }),
			call("token-bob", `/api/delete/${code}`, { method: "DELETE" }),
		];
		for (const res of await Promise.all(attempts)) expect(res.status).toBe(404);

		// Alice's recording is untouched and still hers.
		const still = await env.DB.prepare(
			"SELECT title, owner_id FROM videos WHERE share_code = ?",
		)
			.bind(code)
			.first();
		expect(still).toEqual({ title: "Clip", owner_id: "alice-id" });
		expect(
			(await call("token-alice", `/api/delete/${code}`, { method: "DELETE" })).status,
		).toBe(200);
	});

	it("keeps another friend's views private", async () => {
		const { body } = await createFor("token-alice");
		const views = await (
			await call("token-bob", "/api/check-views", json({ shareCodes: [body.shareCode] }))
		).json();
		expect(views.views).toEqual({});
	});
});

describe("storage quota", () => {
	it("refuses an upload whose declared size would exceed the quota", async () => {
		const { res, body } = await createFor("token-alice", 2 * 1024 * 1024);
		expect(res.status).toBe(413);
		expect(body.code).toBe("QUOTA_EXCEEDED");
		expect(body.quotaBytes).toBe(1024 * 1024);
	});

	it("catches a client that declares a small size but uploads more", async () => {
		const { body } = await createFor("token-bob", 10);
		const big = new Uint8Array(1024 * 1024 + 512);
		const put = await call("token-bob", `/api/upload-data/${body.shareCode}`, {
			method: "PUT",
			headers: { "Content-Type": "video/mp4" },
			body: big,
		});
		expect(put.status).toBe(413);
		expect(await env.VIDEOS_BUCKET.get(`videos/${body.shareCode}.mp4`)).toBeNull();
		const row = await env.DB.prepare("SELECT file_size FROM videos WHERE share_code = ?")
			.bind(body.shareCode)
			.first();
		expect(row.file_size).toBe(0);
	});

	it("records the real stored size and reports usage", async () => {
		const { body } = await createFor("token-alice", 10);
		const put = await call("token-alice", `/api/upload-data/${body.shareCode}`, {
			method: "PUT",
			headers: { "Content-Type": "video/mp4" },
			body: new Uint8Array(4096),
		});
		expect(put.status).toBe(200);
		const usage = await (await call("token-alice", "/api/usage")).json();
		expect(usage.quotaBytes).toBe(1024 * 1024);
		expect(usage.usedBytes).toBeGreaterThanOrEqual(4096);
		expect(usage.unlimited).toBe(false);
	});

	it("treats USER_QUOTA_MB=0 as unlimited", async () => {
		const { res } = await createFor("token-bob", 50 * 1024 * 1024, { USER_QUOTA_MB: "0" });
		expect(res.status).toBe(200);
	});
});
