// Builds deploy/assets.generated.js: the viewer's static files embedded in the Worker
// bundle. Used by wrangler.free.jsonc to deploy with a plain Workers script upload
// (no Workers Assets upload session), e.g. from CI or sandboxes where only the
// script upload endpoint is reachable.
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const root = new URL("../web/dist", import.meta.url).pathname;
const files = {};
(function walk(dir) {
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) walk(p);
		else files[`/${relative(root, p).split("\\").join("/")}`] = readFileSync(p).toString("base64");
	}
})(root);
writeFileSync(
	new URL("../deploy/assets.generated.js", import.meta.url),
	`export default ${JSON.stringify(files)};\n`,
);
console.log(`embedded ${Object.keys(files).length} files`);
