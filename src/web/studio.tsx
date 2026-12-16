import React from "react";
import ReactDOM from "react-dom/client";
import { installWebBridge, savePendingRecording } from "./webBridge";
import { StudioRecorder } from "./StudioRecorder";

// A recording sent from the Reelo browser extension arrives by postMessage before the editor loads.
if (new URLSearchParams(location.search).get("from") === "extension" && window.opener) {
	await new Promise<void>((resolve) => {
		const timer = window.setTimeout(resolve, 20000);
		window.addEventListener("message", async function receive(event) {
			if (!event.origin.startsWith("chrome-extension://")) return;
			if (event.data?.type !== "reelo-recording" || !(event.data.blob instanceof Blob))
				return;
			window.removeEventListener("message", receive);
			window.clearTimeout(timer);
			try {
				await savePendingRecording({
					blob: event.data.blob,
					title: String(event.data.title ?? "").slice(0, 200),
					cursorSamples: Array.isArray(event.data.cursorSamples)
						? event.data.cursorSamples
						: [],
				});
			} finally {
				history.replaceState(null, "", "/studio/");
				resolve();
			}
		});
		window.opener.postMessage({ type: "reelo-studio-ready" }, "*");
	});
}

// The bridge must exist before any editor module reads window.electronAPI.
await installWebBridge();
const [{ default: App }, { AppErrorBoundary }, { I18nProvider }, { ThemeProvider }] =
	await Promise.all([
		import("../App.tsx"),
		import("../components/feedback/AppErrorBoundary"),
		import("../contexts/I18nContext.tsx"),
		import("../contexts/ThemeContext.tsx"),
	]);
await import("../index.css");

document.documentElement.dataset.platform = "other";
ReactDOM.createRoot(document.getElementById("root")!).render(
	<React.StrictMode>
		<ThemeProvider>
			<I18nProvider>
				<AppErrorBoundary>
					<App />
					<StudioRecorder />
				</AppErrorBoundary>
			</I18nProvider>
		</ThemeProvider>
	</React.StrictMode>,
);
