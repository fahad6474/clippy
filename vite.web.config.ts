import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Builds the Recordly editor as a plain web app ("Reelo Studio"), served by the share worker.
export default defineConfig({
	base: "/studio/",
	plugins: [react()],
	resolve: { alias: { "@": path.resolve(__dirname, "src") } },
	build: {
		target: "es2022",
		outDir: path.resolve(
			__dirname,
			"services/recordly-share/worker/studio-dist/studio",
		),
		emptyOutDir: true,
		rollupOptions: { input: path.resolve(__dirname, "studio.html") },
	},
});
