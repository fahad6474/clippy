import { getLocalFilePathFromResource } from "@/lib/exporter/mediaResource";

type AutoCaptionSourceOptions = {
	videoSourcePath?: string | null;
	videoPath?: string | null;
	recordingSessionVideoPath?: string | null;
	currentVideoPath?: string | null;
};

const WEB = import.meta.env?.VITE_REELO_WEB === "1";
// Reelo Studio holds videos as in-memory blob: URLs rather than file paths.
const toSource = (resource: string) =>
	WEB && /^blob:/i.test(resource) ? resource : getLocalFilePathFromResource(resource);

export function resolveAutoCaptionSourcePath(options: AutoCaptionSourceOptions): string | null {
	if (options.videoSourcePath) {
		return toSource(options.videoSourcePath);
	}

	if (options.videoPath) {
		return toSource(options.videoPath);
	}

	if (options.recordingSessionVideoPath) {
		return toSource(options.recordingSessionVideoPath);
	}

	if (options.currentVideoPath) {
		return toSource(options.currentVideoPath);
	}

	return null;
}
