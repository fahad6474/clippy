// Uploads studio-dist/studio/** to the R2 bucket under studio/ (served by the worker at /studio/*).
// Needs CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID, like wrangler.
import { execFile } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const bucket = process.env.R2_BUCKET ?? "reelo-videos";
const root = new URL("../studio-dist/studio", import.meta.url).pathname;
const TYPES = {
	".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8", ".json": "application/json", ".wasm": "application/wasm",
	".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
	".webp": "image/webp", ".ico": "image/x-icon", ".ttf": "font/ttf", ".woff": "font/woff",
	".woff2": "font/woff2", ".mp4": "video/mp4", ".txt": "text/plain; charset=utf-8",
};
const files = [];
(function walk(d) {
	for (const n of readdirSync(d)) {
		const p = join(d, n);
		statSync(p).isDirectory() ? walk(p) : files.push(p);
	}
})(root);
let done = 0;
const queue = [...files];
async function worker() {
	while (queue.length) {
		const file = queue.pop();
		const key = `studio/${relative(root, file).split("\\").join("/")}`;
		for (let attempt = 1; ; attempt++) {
			try {
				await run("npx", ["wrangler", "r2", "object", "put", `${bucket}/${key}`,
					"--file", file, "--content-type", TYPES[extname(file).toLowerCase()] ?? "application/octet-stream", "--remote"]);
				break;
			} catch (e) {
				if (attempt >= 3) throw e;
			}
		}
		if (++done % 20 === 0) console.log(`${done}/${files.length}`);
	}
}
await Promise.all(Array.from({ length: 8 }, worker));
console.log(`uploaded ${done} files`);
