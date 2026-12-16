const ALL_CAPTION_MODELS = [
	{
		id: "parakeet-v3",
		label: "Parakeet v3",
		engine: "parakeet",
		downloadBytes: 670478772,
		languageDescription: "25 European languages",
		wordTimestamps: true,
	},
	{
		id: "whisper-base",
		label: "Whisper Base",
		engine: "whisper",
		downloadBytes: 147951465,
		languageDescription: "Multilingual · 99 languages",
		wordTimestamps: true,
	},
	{
		id: "whisper-small",
		label: "Whisper Small",
		engine: "whisper",
		downloadBytes: 487601967,
		languageDescription: "Multilingual · 99 languages",
		wordTimestamps: true,
	},
] as const;

// Reelo Studio (browser) only runs Whisper Base, in the page itself.
export const CAPTION_MODELS = ((import.meta as { env?: Record<string, string> }).env
	?.VITE_REELO_WEB === "1"
	? ALL_CAPTION_MODELS.filter((model) => model.id === "whisper-base")
	: ALL_CAPTION_MODELS) as unknown as typeof ALL_CAPTION_MODELS;

export type CaptionModelId = (typeof CAPTION_MODELS)[number]["id"];
export type CaptionModelDownloadProgress = {
	modelId: CaptionModelId;
	status: "idle" | "downloading" | "downloaded" | "error";
	progress: number;
	path?: string | null;
	error?: string;
};

export function isCaptionModelId(value: unknown): value is CaptionModelId {
	return CAPTION_MODELS.some((model) => model.id === value);
}

export function getCaptionModel(id: CaptionModelId) {
	return CAPTION_MODELS.find((model) => model.id === id)!;
}
