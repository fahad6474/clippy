// Browser stand-in for the Electron preload API, so Recordly's real editor runs on the
// web. Only the pieces the editor needs for "open a recording, edit it, export or
// share it" are implemented; everything else resolves to a harmless "unavailable".

const DB = "reelo-studio";
const STORE = "pending";

export type PendingRecording = {
	blob: Blob;
	title?: string;
	cursorSamples?: unknown[];
};

function openDb(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open(DB, 1);
		request.onupgradeneeded = () => request.result.createObjectStore(STORE);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

export async function savePendingRecording(recording: PendingRecording) {
	const db = await openDb();
	await new Promise<void>((resolve, reject) => {
		const tx = db.transaction(STORE, "readwrite");
		tx.objectStore(STORE).put(recording, "current");
		tx.oncomplete = () => resolve();
		tx.onerror = () => reject(tx.error);
	});
	db.close();
}

async function loadPendingRecording(): Promise<PendingRecording | null> {
	const db = await openDb();
	const value = await new Promise<PendingRecording | null>((resolve, reject) => {
		const request = db.transaction(STORE).objectStore(STORE).get("current");
		request.onsuccess = () => resolve((request.result as PendingRecording) ?? null);
		request.onerror = () => reject(request.error);
	});
	db.close();
	return value;
}

const SETTINGS_PREFIX = "reelo.setting.";

function downloadBlob(blob: Blob, name: string) {
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = name;
	document.body.append(link);
	link.click();
	link.remove();
	window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function installWebBridge() {
	// Share the dashboard's sign-in with the editor (same origin, same Supabase project).
	try {
		const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
		if (supabaseUrl) {
			const key = `sb-${new URL(supabaseUrl).hostname.split(".")[0]}-auth-token`;
			const dashboardSession = localStorage.getItem("recordly-cloud-auth");
			if (dashboardSession) localStorage.setItem(key, dashboardSession);
		}
	} catch {
		// Signed-out editing still works.
	}

	const pending = await loadPendingRecording();
	const videoUrl = pending ? URL.createObjectURL(pending.blob) : null;
	const exportChunks: Uint8Array[] = [];
	const ok = async () => ({ success: true });
	const unsubscribe = () => () => undefined;

	const api: Record<string, unknown> = {
		getPlatform: async () => "web",
		getAppVersion: async () => "web",
		getWindowChrome: async () => ({ trafficLightsVisible: false }),
		onWindowChromeChanged: unsubscribe,
		getAppSetting: (key: string) => {
			try {
				const raw = localStorage.getItem(SETTINGS_PREFIX + key);
				return raw === null ? null : JSON.parse(raw);
			} catch {
				return null;
			}
		},
		getAppSettingWithStatus: (key: string) => {
			const raw = localStorage.getItem(SETTINGS_PREFIX + key);
			return { success: true, found: raw !== null, value: raw === null ? null : JSON.parse(raw) };
		},
		setAppSetting: (key: string, value: unknown) => {
			localStorage.setItem(SETTINGS_PREFIX + key, JSON.stringify(value));
			return true;
		},
		getEditorMode: async () => false,
		onEditorModeChanged: unsubscribe,
		getCurrentRecordingSession: async () => ({
			success: true,
			session: videoUrl
				? { videoPath: videoUrl, captureSourceKind: "screen", timeOffsetMs: 0 }
				: null,
		}),
		getCurrentVideoPath: async () =>
			videoUrl ? { success: true, path: videoUrl } : { success: false },
		getLocalMediaUrl: async (path: string) => ({ success: true, url: path }),
		getCursorTelemetry: async () => ({
			success: true,
			samples: (pending?.cursorSamples as unknown[]) ?? [],
		}),
		getVideoAudioFallbackPaths: async () => ({ success: true, paths: [] }),
		getRecordingsDirectory: async () => ({ success: true, path: "" }),
		getProjectsDirectory: async () => ({ success: true, path: "" }),
		listProjectFiles: async () => ({ success: true, projects: [], entries: [] }),
		loadCurrentProjectFile: async () => ({ success: false }),
		getCaptionModelStatus: async () => ({ success: true, exists: false, path: null }),
		getWhisperSmallModelStatus: async () => ({ success: true, exists: false }),
		getParakeetModelStatus: async () => ({ success: true, exists: false }),
		getAnnouncements: async () => ({ success: true, announcements: [] }),
		getUpdateStatusSummary: async () => ({
			status: "idle",
			currentVersion: "web",
			availableVersion: null,
		}),
		getExperimentalUpdatesEnabled: async () => false,
		getAutomaticUpdateDownloadsEnabled: async () => false,
		getHudOverlayCaptureProtection: async () => ({ success: true, enabled: false, supported: false }),
		createProjectFile: async () => ({ success: true, path: "web-project", projectId: "web" }),
		saveProjectFile: async (_data: unknown, _name: string, projectPath: string) => ({
			success: true,
			path: projectPath || "web-project",
			projectId: "web",
		}),
		setHasUnsavedChanges: ok,
		setCurrentVideoPath: ok,
		setCurrentRecordingSession: ok,
		finishRecordingImport: ok,
		openExternalUrl: async (url: string) => {
			window.open(url, "_blank", "noopener");
			return { success: true };
		},
		// Exports are produced in the browser and handed to the user as a download.
		saveExportedVideo: async (data: ArrayBuffer, name: string) => {
			downloadBlob(new Blob([data], { type: "video/mp4" }), name || "reelo-export.mp4");
			return { success: true, path: name };
		},
		writeExportStreamChunk: async (_id: string, chunk: Uint8Array) => {
			exportChunks.push(chunk);
			return { success: true };
		},
		closeExportStream: async () => ({ success: true }),
		discardExportedTemp: ok,
		nativeVideoExportStart: async () => ({ success: false, error: "Not available on the web" }),
		probeNativeVideoMetadata: async () => ({ success: false }),
		getAssetBasePath: async () => null,
		listAssetDirectory: async (dir: string) => {
			try {
				const response = await fetch(`/studio/${dir}.json`);
				if (!response.ok) return { success: false, files: [] };
				return { success: true, files: (await response.json()) as string[] };
			} catch {
				return { success: false, files: [] };
			}
		},
		authStorageAvailable: async () => false,
		appendAppDiagnostics: ok,
		recordOperationDiagnostic: ok,
		getPendingAuthCallbackUrl: async () => null,
		ackAuthCallbackUrl: ok,
		setExportInProgress: ok,
		waitForRecordingEditor: ok,
		setAppLocale: ok,
		isOfficialRelease: async () => false,
		getShortcuts: async () => null,
		saveShortcuts: ok,
		getNativeExportCapabilities: async () => ({ success: false }),
		getCurrentUpdateToastPayload: async () => null,
	};

	// Any call we did not implement resolves to "unavailable"; on* hooks return a no-op unsubscribe.
	window.electronAPI = new Proxy(api, {
		get(target, prop: string) {
			if (prop in target) return target[prop];
			if (typeof prop !== "string" || prop === "then") return undefined;
			if (/^on[A-Z]/.test(prop)) return unsubscribe;
			return async (...args: unknown[]) => {
				console.warn("[reelo-web] unimplemented electronAPI." + prop, args);
				return { success: false, error: "Not available on the web" };
			};
		},
		has: () => true,
	}) as unknown as Window["electronAPI"];

	if (!new URLSearchParams(location.search).has("windowType")) {
		const url = new URL(location.href);
		url.searchParams.set("windowType", "editor");
		history.replaceState(null, "", url);
	}
}
