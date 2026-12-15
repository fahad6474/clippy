import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { APIRoute } from "astro";

declare const __RECORDLY_PUBLIC_DIR__: string;

// Sign-in provider logos shared with the desktop app.
const assets = {
	"google-logo.png": ["auth/google-logo.png", "image/png"],
	"microsoft-logo.svg": ["auth/microsoft-logo.svg", "image/svg+xml"],
} as const;
export function getStaticPaths() {
	return Object.keys(assets).map((asset) => ({ params: { asset } }));
}
export const GET: APIRoute = async ({ params }) => {
	const asset = assets[params.asset as keyof typeof assets];
	if (!asset) return new Response(null, { status: 404 });
	const bytes = await readFile(join(__RECORDLY_PUBLIC_DIR__, asset[0]));
	return new Response(new Uint8Array(bytes), { headers: { "Content-Type": asset[1] } });
};
