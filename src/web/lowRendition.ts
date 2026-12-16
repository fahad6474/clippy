import {
	ALL_FORMATS,
	BlobSource,
	BufferTarget,
	Conversion,
	Input,
	Mp4OutputFormat,
	Output,
} from "mediabunny";

/** Makes a small 480p copy of a video in the browser. Returns null if it isn't worth it or can't be made. */
export async function makeLowRendition(blob: Blob, sourceHeight: number): Promise<Blob | null> {
	if (blob.size < 3 * 1024 * 1024 || sourceHeight <= 540) return null;
	try {
		const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
		const target = new BufferTarget();
		const output = new Output({ format: new Mp4OutputFormat(), target });
		const conversion = await Conversion.init({
			input,
			output,
			video: { height: 480, bitrate: 800_000, forceTranscode: true },
			audio: { bitrate: 64_000 },
			showWarnings: false,
		});
		if (!conversion.isValid) return null;
		await conversion.execute();
		const buffer = target.buffer;
		if (!buffer) return null;
		const low = new Blob([buffer], { type: "video/mp4" });
		// Only keep it when it is meaningfully smaller than the original.
		return low.size < blob.size * 0.8 ? low : null;
	} catch {
		return null;
	}
}

export async function uploadLowRendition(
	origin: string,
	shareCode: string,
	token: string,
	blob: Blob,
	sourceHeight: number,
): Promise<boolean> {
	const low = await makeLowRendition(blob, sourceHeight);
	if (!low || low.size > 95 * 1024 * 1024) return false;
	const res = await fetch(`${origin}/api/upload-low/${shareCode}`, {
		method: "PUT",
		headers: { Authorization: `Bearer ${token}`, "Content-Type": "video/mp4" },
		body: low,
	}).catch(() => null);
	return !!res?.ok;
}
