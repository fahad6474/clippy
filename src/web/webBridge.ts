// Browser stand-in for the Electron preload API, so Recordly's real editor runs on the
// web. Only the pieces the editor needs for "open a recording, edit it, export or
// share it" are implemented; everything else resolves to a harmless "unavailable".

import { uploadLowRendition } from "./lowRendition";
import { estimateCursorActivity } from "./activityTelemetry";
import { isWhisperReady, loadWhisper, transcribeUrl } from "./webWhisper";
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

function describeError(error: unknown) {
	if (error instanceof Error) return error.message;
	if (typeof error === "string") return error;
	if (typeof error === "number") return "the browser ran out of memory or could not start the speech engine";
	try {
		return JSON.stringify(error);
	} catch {
		return "unknown error";
	}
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

function probeVideo(blob: Blob): Promise<{ duration: number; width: number; height: number }> {
	return new Promise((resolve) => {
		const video = document.createElement("video");
		const url = URL.createObjectURL(blob);
		const finish = (value: { duration: number; width: number; height: number }) => {
			URL.revokeObjectURL(url);
			resolve(value);
		};
		video.preload = "metadata";
		video.onloadedmetadata = () =>
			finish({
				duration: Number.isFinite(video.duration) ? video.duration : 0,
				width: video.videoWidth,
				height: video.videoHeight,
			});
		video.onerror = () => finish({ duration: 0, width: 0, height: 0 });
		video.src = url;
	});
}

function videoThumbnail(blob: Blob): Promise<Blob | null> {
	return new Promise((resolve) => {
		const video = document.createElement("video");
		const url = URL.createObjectURL(blob);
		const done = (value: Blob | null) => {
			URL.revokeObjectURL(url);
			resolve(value);
		};
		video.muted = true;
		video.onloadeddata = () => {
			video.currentTime = Math.min(0.5, (video.duration || 1) / 2);
		};
		video.onseeked = () => {
			const canvas = document.createElement("canvas");
			canvas.width = 640;
			canvas.height = Math.round(640 * ((video.videoHeight || 9) / (video.videoWidth || 16)));
			canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
			canvas.toBlob((jpeg) => done(jpeg), "image/jpeg", 0.8);
		};
		video.onerror = () => done(null);
		window.setTimeout(() => done(null), 5000);
		video.src = url;
	});
}

export async function installWebBridge() {
	// Share the dashboard's sign-in with the editor (same origin, same Supabase project).
	try {
		const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
		if (supabaseUrl) {
			const key = `sb-${new URL(supabaseUrl).hostname.split(".")[0]}-auth-token`;
			const dashboardSession = localStorage.getItem("recordly-cloud-auth");
			if (dashboardSession) localStorage.setItem(`reelo-native:${key}`, dashboardSession);
		}
	} catch {
		// Signed-out editing still works.
	}

	const pending = await loadPendingRecording();
	let videoUrl: string | null = pending ? URL.createObjectURL(pending.blob) : null;
	// Exports live in memory under virtual paths, standing in for the desktop temp folder.
	const streams = new Map<
		string,
		{ chunks: { position: number; data: Uint8Array }[]; ext: string }
	>();
	const exportsByPath = new Map<string, Blob>();
	const progressListeners = new Set<(progress: unknown) => void>();
	const captionListeners = new Set<(state: unknown) => void>();
	let lastCaptionCues: { startMs: number; endMs: number; text: string }[] = [];
	const uploads = new Map<string, AbortController>();
	const ok = async () => ({ success: true });
	const unsubscribe = () => () => undefined;

	// One-time: earlier Studio builds saved 0% padding, which hides the wallpaper behind the video.
	try {
		if (localStorage.getItem("reelo.padding-reset.v1") === null) {
			for (const key of ["recordly.editor.preferences.v2"]) {
				for (const prefix of [SETTINGS_PREFIX, ""]) {
					const raw = localStorage.getItem(prefix + key);
					if (!raw) continue;
					const parsed = JSON.parse(raw);
					if (parsed && typeof parsed === "object") {
						delete parsed.padding;
						delete parsed.screenPadding;
						localStorage.setItem(prefix + key, JSON.stringify(parsed));
					}
				}
			}
			localStorage.setItem("reelo.padding-reset.v1", "1");
		}
	} catch {
		// Preferences are optional.
	}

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
			return {
				success: true,
				found: raw !== null,
				value: raw === null ? null : JSON.parse(raw),
			};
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
		getCursorTelemetry: async (path?: string) => {
			const real = (pending?.cursorSamples as unknown[]) ?? [];
			if (real.length) return { success: true, samples: real };
			// No recorded cursor path (Studio recorder / imported file): estimate from the picture.
			const source = typeof path === "string" && path ? path : videoUrl;
			return {
				success: true,
				samples: source ? await estimateCursorActivity(source) : [],
			};
		},
		getVideoAudioFallbackPaths: async () => ({ success: true, paths: [] }),
		getRecordingsDirectory: async () => ({ success: true, path: "" }),
		getProjectsDirectory: async () => ({ success: true, path: "" }),
		listProjectFiles: async () => ({ success: true, projects: [], entries: [] }),
		loadCurrentProjectFile: async () => ({ success: false }),
		getCaptionModelStatus: async () =>
			isWhisperReady()
				? { success: true, exists: true, path: "browser-whisper" }
				: { success: true, exists: false, path: null },
		downloadCaptionModel: async (modelId: string) => {
			const emit = (status: string, progress: number) => {
				for (const listener of captionListeners)
					listener({
						modelId,
						status,
						progress,
						path: status === "downloaded" ? "browser-whisper" : null,
					});
			};
			try {
				emit("downloading", 0);
				await loadWhisper((percent) => emit("downloading", percent));
				emit("downloaded", 100);
				return { success: true, path: "browser-whisper" };
			} catch (error) {
				emit("error", 0);
				return {
					success: false,
					error: `Could not download the speech model: ${describeError(error)}`,
				};
			}
		},
		onCaptionModelDownloadProgress: (callback: (state: unknown) => void) => {
			captionListeners.add(callback);
			return () => captionListeners.delete(callback);
		},
		deleteCaptionModel: ok,
		generateAutoCaptions: async (input: { videoPath: string }) => {
			try {
				const cues = await transcribeUrl(input.videoPath);
				lastCaptionCues = cues;
				return { success: true, cues };
			} catch (error) {
				return {
					success: false,
					error: error instanceof Error ? error.message : String(error),
				};
			}
		},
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
		getHudOverlayCaptureProtection: async () => ({
			success: true,
			enabled: false,
			supported: false,
		}),
		createProjectFile: async () => ({ success: true, path: "web-project", projectId: "web" }),
		saveProjectFile: async (_data: unknown, _name: string, projectPath: string) => ({
			success: true,
			path: projectPath || "web-project",
			projectId: "web",
		}),
		showRecordingHud: async () => {
			window.dispatchEvent(new Event("reelo:record"));
			return { success: true };
		},
		openVideoFilePicker: () =>
			new Promise((resolve) => {
				const input = document.createElement("input");
				input.type = "file";
				input.accept = "video/*,audio/*,.mp4,.mov,.webm,.mkv,.m4v";
				input.style.display = "none";
				input.addEventListener("cancel", () => resolve({ success: false, canceled: true }));
				input.addEventListener("change", () => {
					const file = input.files?.[0];
					input.remove();
					if (!file) return resolve({ success: false, canceled: true });
					const path = URL.createObjectURL(file);
					resolve({ success: true, path, kind: "video", name: file.name });
				});
				document.body.append(input);
				input.click();
			}),
		setHasUnsavedChanges: ok,
		setCurrentVideoPath: async (path: string) => {
			if (typeof path === "string" && path.startsWith("blob:") && path !== videoUrl) {
				videoUrl = path;
				lastCaptionCues = [];
			}
			return { success: true };
		},
		setCurrentRecordingSession: ok,
		finishRecordingImport: ok,
		openExternalUrl: async (url: string) => {
			window.open(url, "_blank", "noopener");
			return { success: true };
		},
		nativeVideoExportStart: async () => ({ success: false, error: "Not available on the web" }),
		probeNativeVideoMetadata: async () => ({ success: false }),
		openExportStream: async (options?: { extension?: string }) => {
			const id = crypto.randomUUID();
			const ext = options?.extension || "mp4";
			streams.set(id, { chunks: [], ext });
			return { success: true, streamId: id, tempPath: `virtual:/exports/${id}.${ext}` };
		},
		writeExportStreamChunk: async (streamId: string, position: number, chunk: Uint8Array) => {
			const stream = streams.get(streamId);
			if (!stream) return { success: false, error: "Export stream closed" };
			stream.chunks.push({ position, data: chunk });
			return { success: true };
		},
		closeExportStream: async (streamId: string, options?: { abort?: boolean }) => {
			const stream = streams.get(streamId);
			streams.delete(streamId);
			if (!stream || options?.abort) return { success: true };
			const parts = stream.chunks
				.sort((a, b) => a.position - b.position)
				.map((c) => c.data as BlobPart);
			const tempPath = `virtual:/exports/${streamId}.${stream.ext}`;
			exportsByPath.set(
				tempPath,
				new Blob(parts, { type: stream.ext === "gif" ? "image/gif" : "video/mp4" }),
			);
			return { success: true, tempPath };
		},
		finalizeExportedVideo: async (payload: { tempPath: string; fileName: string }) => {
			const blob = exportsByPath.get(payload.tempPath);
			if (!blob) return { success: false, error: "The exported file is gone. Export again." };
			downloadBlob(blob, payload.fileName || "reelo-export.mp4");
			return { success: true, path: payload.fileName };
		},
		saveExportedVideo: async (data: ArrayBuffer, name: string) => {
			downloadBlob(new Blob([data], { type: "video/mp4" }), name || "reelo-export.mp4");
			return { success: true, path: name };
		},
		writeExportedVideoToPath: async (data: ArrayBuffer, name: string) => {
			downloadBlob(new Blob([data], { type: "video/mp4" }), name || "reelo-export.mp4");
			return { success: true, path: name };
		},
		// No ffmpeg in the browser yet: hand the video back as-is (audio is not mixed in).
		muxExportedVideoAudioFromPath: async (tempPath: string) => ({ success: true, tempPath }),
		muxExportedVideoAudio: async (data: ArrayBuffer) => {
			const tempPath = `virtual:/exports/mux-${crypto.randomUUID()}.mp4`;
			exportsByPath.set(tempPath, new Blob([data], { type: "video/mp4" }));
			return { success: true, tempPath };
		},
		discardExportedTemp: async (path: string) => {
			exportsByPath.delete(path);
			return { success: true };
		},
		// Sharing talks to the Reelo worker directly from the browser.
		cloudBilling: async () => ({ success: false, httpStatus: 404 }),
		cloudBillingCancel: ok,
		cloudShareBeginExport: ok,
		cloudShareUpdateToken: ok,
		cloudShareCancel: async (uploadId: string) => {
			uploads.get(uploadId)?.abort();
			return { success: true };
		},
		onCloudShareProgress: (callback: (progress: unknown) => void) => {
			progressListeners.add(callback);
			return () => progressListeners.delete(callback);
		},
		cloudShareManage: async (input: {
			endpoint: string;
			token: string;
			action: "list" | "delete";
			shareCode?: string;
		}) => {
			try {
				const base = new URL(input.endpoint);
				const url =
					input.action === "list"
						? new URL("/api/videos", base)
						: new URL(`/api/delete/${input.shareCode}`, base);
				const response = await fetch(url, {
					method: input.action === "list" ? "GET" : "DELETE",
					headers: { Authorization: `Bearer ${input.token}` },
				});
				if (!response.ok)
					return {
						success: false,
						httpStatus: response.status,
						error: "Could not manage recordings",
					};
				if (input.action === "delete") return { success: true };
				const data = (await response.json()) as unknown;
				const list = Array.isArray(data)
					? data
					: ((data as { videos?: unknown[] }).videos ?? []);
				return {
					success: true,
					videos: (
						list as { share_code: string; title: string; created_at?: string }[]
					).map((video) => ({
						...video,
						shareCode: video.share_code,
						url: new URL(`/s/${video.share_code}`, base).href,
					})),
				};
			} catch (cause) {
				return {
					success: false,
					error: cause instanceof Error ? cause.message : String(cause),
				};
			}
		},
		cloudShareUpload: async (input: {
			filePath: string;
			endpoint: string;
			token?: string;
			title?: string;
			uploadId?: string;
		}) => {
			const blob = exportsByPath.get(input.filePath);
			if (!blob)
				return { success: false, error: "The exported video is gone. Export again." };
			const controller = new AbortController();
			if (input.uploadId) uploads.set(input.uploadId, controller);
			const headers = { Authorization: `Bearer ${input.token}` };
			let createdCode: string | null = null;
			try {
				const info = await probeVideo(blob);
				const create = await fetch(input.endpoint, {
					method: "POST",
					headers: { ...headers, "Content-Type": "application/json" },
					body: JSON.stringify({
						title: (input.title || "Untitled recording").slice(0, 200),
						duration: info.duration,
						width: info.width,
						height: info.height,
						hasWebcam: false,
						fileSize: blob.size,
					}),
					signal: controller.signal,
				});
				const ticket = await create.json().catch(() => ({}));
				if (!create.ok) throw new Error(ticket.error || "Could not start the upload");
				createdCode = ticket.shareCode;
				const origin = new URL(input.endpoint).origin;
				const progress = (loaded: number) => {
					for (const listener of progressListeners)
						listener({
							uploadId: input.uploadId,
							uploadedBytes: loaded,
							totalBytes: blob.size,
						});
				};
				const putBody = (url: string, body: Blob, type: string, base: number) =>
					new Promise<string | null>((resolve, reject) => {
						const xhr = new XMLHttpRequest();
						xhr.open("PUT", url);
						xhr.setRequestHeader("Authorization", headers.Authorization);
						xhr.setRequestHeader("Content-Type", type);
						xhr.upload.onprogress = (event) => progress(base + event.loaded);
						xhr.onload = () =>
							xhr.status >= 200 && xhr.status < 300
								? resolve(xhr.responseText)
								: reject(
										new Error(
											(() => {
												try {
													return JSON.parse(xhr.responseText || "{}").error;
												} catch {
													return null;
												}
											})() || `Upload failed (${xhr.status})`,
										),
									);
						xhr.onerror = () =>
							reject(new Error("Upload failed. Check your connection."));
						xhr.onabort = () => reject(new DOMException("Canceled", "AbortError"));
						controller.signal.addEventListener("abort", () => xhr.abort());
						xhr.send(body);
					});
				// Cloudflare's free plan rejects request bodies over 100 MB, so big videos go up in parts.
				const PART = 32 * 1024 * 1024;
				if (blob.size <= 64 * 1024 * 1024) {
					await putBody(ticket.uploadURL, blob, blob.type || "video/mp4", 0);
				} else {
					const started = await fetch(`${origin}/api/upload-multipart/${ticket.shareCode}`, {
						method: "POST",
						headers,
						signal: controller.signal,
					});
					const { uploadId: multipartId } = await started.json().catch(() => ({}));
					if (!started.ok || !multipartId) throw new Error("Could not start the upload");
					const encoded = encodeURIComponent(multipartId);
					const parts: { partNumber: number; etag: string }[] = [];
					try {
						for (let offset = 0, n = 1; offset < blob.size; offset += PART, n++) {
							const text = await putBody(
								`${origin}/api/upload-part/${ticket.shareCode}/${encoded}/${n}`,
								blob.slice(offset, offset + PART),
								"application/octet-stream",
								offset,
							);
							const part = JSON.parse(text || "{}");
							if (!part.etag) throw new Error("Upload failed");
							parts.push({ partNumber: part.partNumber, etag: part.etag });
						}
						const finished = await fetch(
							`${origin}/api/upload-complete/${ticket.shareCode}/${encoded}`,
							{
								method: "POST",
								headers: { ...headers, "Content-Type": "application/json" },
								body: JSON.stringify({ parts }),
								signal: controller.signal,
							},
						);
						if (!finished.ok) {
							const failure = await finished.json().catch(() => ({}));
							throw new Error(failure.error || "Could not finish the upload");
						}
					} catch (error) {
						await fetch(`${origin}/api/upload-abort/${ticket.shareCode}/${encoded}`, {
							method: "POST",
							headers,
						}).catch(() => undefined);
						throw error;
					}
				}
				// Smaller copy for viewers on slow connections; failure never blocks publishing.
				await uploadLowRendition(
					origin,
					ticket.shareCode,
					String(input.token),
					blob,
					info.height,
				).catch(() => false);
				const thumb = await videoThumbnail(blob);
				if (thumb)
					await fetch(
						`${new URL(input.endpoint).origin}/api/upload-thumbnail/${ticket.shareCode}`,
						{
							method: "PUT",
							headers: { ...headers, "Content-Type": "image/jpeg" },
							body: thumb,
						},
					).catch(() => undefined);
				const done = await fetch(
					`${new URL(input.endpoint).origin}/api/metadata/${ticket.shareCode}`,
					{
						method: "POST",
						headers: { ...headers, "Content-Type": "application/json" },
						body: JSON.stringify({
							title: input.title || undefined,
							// Share the transcript made in Studio so the share page can show it.
							segments: lastCaptionCues.map((cue) => ({
								startTime: cue.startMs / 1000,
								endTime: cue.endMs / 1000,
								text: cue.text,
							})),
						}),
					},
				);
				if (!done.ok) throw new Error("Could not finish the upload");
				return { success: true, shareUrl: ticket.shareURL };
			} catch (cause) {
				// Don't leave a half-finished recording counting against the user's storage.
				if (createdCode)
					await fetch(`${new URL(input.endpoint).origin}/api/delete/${createdCode}`, {
						method: "DELETE",
						headers,
					}).catch(() => undefined);
				if (cause instanceof DOMException && cause.name === "AbortError")
					return { success: false, canceled: true };
				return {
					success: false,
					error: cause instanceof Error ? cause.message : String(cause),
				};
			} finally {
				if (input.uploadId) uploads.delete(input.uploadId);
			}
		},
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
		// Share one browser session between the dashboard and the editor (same origin).
		authStorageAvailable: async () => true,
		// Editor code deletes plain sb-* keys after "migrating", so keep ours under a prefix.
		authStorageMigrate: async (snapshot: Record<string, string>) => {
			for (const [k, v] of Object.entries(snapshot ?? {}))
				if (localStorage.getItem(`reelo-native:${k}`) === null)
					localStorage.setItem(`reelo-native:${k}`, v);
			return { success: true };
		},
		authStorageGetItem: async (key: string) => localStorage.getItem(`reelo-native:${key}`),
		authStorageSetItem: async (key: string, value: string) => {
			localStorage.setItem(`reelo-native:${key}`, value);
			if (/^sb-.+-auth-token$/.test(key)) localStorage.setItem("recordly-cloud-auth", value);
			return true;
		},
		authStorageRemoveItem: async (key: string) => {
			localStorage.removeItem(`reelo-native:${key}`);
			if (/^sb-.+-auth-token$/.test(key)) localStorage.removeItem("recordly-cloud-auth");
		},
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
