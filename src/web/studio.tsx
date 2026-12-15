import React from "react";
import ReactDOM from "react-dom/client";
import { installWebBridge } from "./webBridge";
import { StudioRecorder } from "./StudioRecorder";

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
