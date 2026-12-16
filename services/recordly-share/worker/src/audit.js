// Audit trail for sensitive actions: who did what, to what, and when.
// Logging never blocks or fails the action it describes.
import { jsonResponse } from "./http.js";

export const AUDIT_SCHEMA = [
	`CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  actor_id TEXT, actor_email TEXT, actor_role TEXT NOT NULL DEFAULT 'user',
  action TEXT NOT NULL, target TEXT, detail TEXT)`,
	`CREATE INDEX IF NOT EXISTS idx_audit_log_at ON audit_log(id DESC)`,
];

export function actorOf(principal) {
	if (!principal) return { id: null, email: null, role: "system" };
	if (principal.ownerId === null || principal.ownerId === undefined)
		return { id: null, email: null, role: "api-key" };
	return {
		id: principal.ownerId,
		email: principal.email || null,
		role: principal.isSuperAdmin ? "admin" : "user",
	};
}

export async function audit(env, actor, action, target, detail) {
	try {
		const a = actor || { id: null, email: null, role: "system" };
		await env.DB.prepare(
			"INSERT INTO audit_log (actor_id, actor_email, actor_role, action, target, detail) VALUES (?, ?, ?, ?, ?, ?)",
		)
			.bind(
				a.id,
				a.email,
				a.role || "user",
				action,
				target ? String(target).slice(0, 200) : null,
				detail ? String(detail).slice(0, 500) : null,
			)
			.run();
	} catch {
		// The audit trail must never break the action itself.
	}
}

export async function handleAdminAudit(env, request) {
	const url = new URL(request.url);
	const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 50, 1), 200);
	const before = Number(url.searchParams.get("before")) || 0;
	const action = (url.searchParams.get("action") || "").slice(0, 60);
	const q = (url.searchParams.get("q") || "").trim().slice(0, 100);
	const where = [];
	const binds = [];
	if (before) {
		where.push("id < ?");
		binds.push(before);
	}
	if (action) {
		where.push("action = ?");
		binds.push(action);
	}
	if (q) {
		where.push("(actor_email LIKE ? OR target LIKE ? OR detail LIKE ?)");
		const like = `%${q.replace(/[%_]/g, "")}%`;
		binds.push(like, like, like);
	}
	binds.push(limit + 1);
	const rows = await env.DB.prepare(
		`SELECT id, at, actor_id, actor_email, actor_role, action, target, detail FROM audit_log
		 ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`,
	)
		.bind(...binds)
		.all();
	const list = rows.results || [];
	const page = list.slice(0, limit);
	return jsonResponse({
		entries: page.map((r) => ({
			id: r.id,
			at: r.at,
			actor: r.actor_email || (r.actor_role === "system" ? "System" : r.actor_role),
			actorId: r.actor_id,
			role: r.actor_role,
			action: r.action,
			target: r.target,
			detail: r.detail,
		})),
		next: list.length > limit ? page[page.length - 1].id : null,
	});
}
