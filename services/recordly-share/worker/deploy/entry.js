// Free-tier deploy entry: wraps the Worker with an in-bundle ASSETS binding.
import worker from "../src/index.js";
import files from "./assets.generated.js";

const TYPES = {
	html: "text/html; charset=utf-8",
	css: "text/css; charset=utf-8",
	js: "text/javascript; charset=utf-8",
	svg: "image/svg+xml",
	png: "image/png",
	ttf: "font/ttf",
	txt: "text/plain; charset=utf-8",
	json: "application/json",
};
const cache = new Map();

function load(path) {
	const b64 = files[path];
	if (b64 === undefined) return null;
	let bytes = cache.get(path);
	if (!bytes) {
		const bin = atob(b64);
		bytes = new Uint8Array(bin.length);
		for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
		cache.set(path, bytes);
	}
	return bytes;
}

function resolve(pathname) {
	let p = decodeURIComponent(pathname);
	const candidates = p.endsWith("/")
		? [`${p}index.html`]
		: [p, `${p}.html`, `${p}/index.html`];
	for (const c of candidates) if (files[c] !== undefined) return c;
	return null;
}

const ASSETS = {
	async fetch(input) {
		const request = input instanceof Request ? input : new Request(input);
		if (request.method !== "GET" && request.method !== "HEAD")
			return new Response("Method Not Allowed", { status: 405 });
		const path = resolve(new URL(request.url).pathname);
		if (!path) return new Response("Not found", { status: 404 });
		const ext = path.split(".").pop();
		const headers = {
			"content-type": TYPES[ext] || "application/octet-stream",
			"cache-control": path.startsWith("/_astro/")
				? "public, max-age=31536000, immutable"
				: "public, max-age=0, must-revalidate",
		};
		const body = request.method === "HEAD" ? null : load(path);
		return new Response(body, { status: 200, headers });
	},
};

export default {
	fetch: (request, env, ctx) => worker.fetch(request, { ...env, ASSETS }, ctx),
	scheduled: (event, env, ctx) => worker.scheduled(event, { ...env, ASSETS }, ctx),
};
