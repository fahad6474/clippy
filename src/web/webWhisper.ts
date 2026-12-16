// In-browser speech-to-text for Reelo Studio (Whisper via transformers.js).
// The model downloads once from Hugging Face and is cached by the browser.

const MODEL = "onnx-community/whisper-base";
const READY_KEY = "reelo.whisper.ready";

export type WhisperProgress = (percent: number) => void;
export type WhisperCue = {
	id: string;
	startMs: number;
	endMs: number;
	text: string;
	words: { text: string; startMs: number; endMs: number; leadingSpace?: boolean }[];
};

// biome-ignore lint/suspicious/noExplicitAny: transformers.js pipeline types are very broad.
let pipelinePromise: Promise<any> | null = null;

// Test seam: lets automated checks run the editor flow without downloading the model.
type Override = { transcribe: (url: string) => Promise<WhisperCue[]> };
const override = () => (globalThis as { __reeloWhisper?: Override }).__reeloWhisper;

export function isWhisperReady() {
	if (override()) return true;
	try {
		return localStorage.getItem(READY_KEY) === "1";
	} catch {
		return false;
	}
}

export function loadWhisper(onProgress?: WhisperProgress) {
	if (override()) return Promise.resolve(null);
	if (!pipelinePromise) {
		pipelinePromise = (async () => {
			const { pipeline, env } = await import("@huggingface/transformers");
			env.allowLocalModels = false;
			const files = new Map<string, { loaded: number; total: number }>();
			const progress_callback = (event: {
				status: string;
				file?: string;
				loaded?: number;
				total?: number;
			}) => {
				if (event.status === "progress" && event.file && event.total) {
					files.set(event.file, { loaded: event.loaded ?? 0, total: event.total });
					let loaded = 0;
					let total = 0;
					for (const file of files.values()) {
						loaded += file.loaded;
						total += file.total;
					}
					onProgress?.(total ? Math.min(99, Math.round((loaded / total) * 100)) : 0);
				}
			};
			// WebGPU is faster but only usable when the browser can really hand out a GPU adapter.
			let gpuUsable = false;
			try {
				const gpu = (
					navigator as Navigator & {
						gpu?: { requestAdapter: () => Promise<unknown> };
					}
				).gpu;
				gpuUsable = Boolean(gpu && (await gpu.requestAdapter()));
			} catch {
				gpuUsable = false;
			}
			let asr: unknown = null;
			let lastError: unknown = null;
			for (const device of gpuUsable ? (["webgpu", "wasm"] as const) : (["wasm"] as const)) {
				try {
					files.clear();
					asr = await pipeline("automatic-speech-recognition", MODEL, {
						device,
						dtype:
							device === "webgpu"
								? { encoder_model: "fp32", decoder_model_merged: "q4" }
								: { encoder_model: "q8", decoder_model_merged: "q8" },
						progress_callback,
					});
					break;
				} catch (error) {
					lastError = error;
				}
			}
			if (!asr) throw lastError ?? new Error("The speech model could not be started.");
			try {
				localStorage.setItem(READY_KEY, "1");
			} catch {
				// Private mode: the model is simply re-checked next time.
			}
			onProgress?.(100);
			// biome-ignore lint/suspicious/noExplicitAny: pipeline type is broad.
			return asr as any;
		})().catch((error) => {
			pipelinePromise = null;
			throw error;
		});
	}
	return pipelinePromise;
}

async function decodeAudio16k(url: string): Promise<Float32Array> {
	const data = await (await fetch(url)).arrayBuffer();
	const context = new AudioContext({ sampleRate: 16000 });
	try {
		const buffer = await context.decodeAudioData(data);
		if (buffer.numberOfChannels === 1) return buffer.getChannelData(0).slice();
		const mixed = new Float32Array(buffer.length);
		for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
			const samples = buffer.getChannelData(channel);
			for (let i = 0; i < mixed.length; i++) mixed[i] += samples[i] / buffer.numberOfChannels;
		}
		return mixed;
	} finally {
		void context.close().catch(() => undefined);
	}
}

/** Splits a segment into evenly timed words so the editor's word-by-word caption styles work. */
export function cueFromSegment(index: number, startMs: number, endMs: number, raw: string) {
	const text = raw.trim();
	const parts = text.split(/\s+/).filter(Boolean);
	const span = Math.max(1, endMs - startMs);
	const words = parts.map((word, i) => ({
		text: word,
		startMs: Math.round(startMs + (span * i) / parts.length),
		endMs: Math.round(startMs + (span * (i + 1)) / parts.length),
		leadingSpace: i > 0,
	}));
	return { id: `web-caption-${index}`, startMs, endMs, text, words } satisfies WhisperCue;
}

export async function transcribeUrl(
	url: string,
	onProgress?: WhisperProgress,
): Promise<WhisperCue[]> {
	const fake = override();
	if (fake) return fake.transcribe(url);
	const [asr, audio] = await Promise.all([loadWhisper(onProgress), decodeAudio16k(url)]);
	if (!audio.some((sample) => Math.abs(sample) > 0.002))
		throw new Error("This video has no audible speech to transcribe.");
	const output = await asr(audio, {
		return_timestamps: true,
		chunk_length_s: 30,
		stride_length_s: 5,
		language: null,
		task: "transcribe",
	});
	const chunks = (Array.isArray(output) ? output[0] : output).chunks as
		| { text: string; timestamp: [number, number | null] }[]
		| undefined;
	const durationMs = (audio.length / 16000) * 1000;
	return (chunks ?? [])
		.filter((chunk) => chunk.text.trim())
		.map((chunk, index) => {
			const start = Math.round(chunk.timestamp[0] * 1000);
			const end = Math.round((chunk.timestamp[1] ?? durationMs / 1000) * 1000);
			return cueFromSegment(index, start, Math.max(end, start + 300), chunk.text);
		});
}
