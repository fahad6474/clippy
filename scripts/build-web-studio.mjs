// Builds the browser version of the Recordly editor ("Reelo Studio") into
// services/recordly-share/worker/studio-dist/studio, ready to publish to R2.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const env = {
	...process.env,
	VITE_REELO_WEB: "1",
	VITE_SUPABASE_URL: process.env.VITE_SUPABASE_URL ?? "https://nbnaqgiaxbbxpchbycyk.supabase.co",
	VITE_SUPABASE_PUBLISHABLE_KEY:
		process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "sb_publishable_Ww7oxnAYOXg_jL3JEiIWuA_nnoq4C5f",
	VITE_CLOUD_SHARE_ENDPOINT:
		process.env.VITE_CLOUD_SHARE_ENDPOINT ??
		"https://reelo.fahadmansoor6474.workers.dev/api/upload",
};
execFileSync("npx", ["vite", "build", "--config", "vite.web.config.ts"], {
	cwd: root,
	env,
	stdio: "inherit",
});
const out = join(root, "services/recordly-share/worker/studio-dist/studio");
// Desktop-only demo media is not needed on the web.
for (const dir of ["auth", "payments", "social", "announcements"])
	rmSync(join(out, dir), { recursive: true, force: true });
renameSync(join(out, "studio.html"), join(out, "index.html"));
// The editor lists bundled wallpapers through this manifest (the desktop app reads the folder).
writeFileSync(
	join(out, "wallpapers.json"),
	JSON.stringify(readdirSync(join(out, "wallpapers")).filter((f) => !f.startsWith("."))),
);
let bytes = 0;
(function walk(d) {
	for (const n of readdirSync(d)) {
		const p = join(d, n);
		statSync(p).isDirectory() ? walk(p) : (bytes += statSync(p).size);
	}
})(out);
console.log(`studio build: ${(bytes / 1048576).toFixed(1)} MB at ${out}`, existsSync(out));
