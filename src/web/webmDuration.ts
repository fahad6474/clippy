// MediaRecorder writes WebM files without a Duration, so players report an infinite
// length and seeking/editing break. This inserts the real duration into the Info element.
// It only touches the Info header; media data is copied untouched.

const ID_INFO = [0x15, 0x49, 0xa9, 0x66];
const ID_SEGMENT = [0x18, 0x53, 0x80, 0x67];
const ID_DURATION = [0x44, 0x89];

function vintLength(first: number): number {
	for (let i = 0; i < 8; i++) if (first & (0x80 >> i)) return i + 1;
	return 0;
}

function readVint(
	bytes: Uint8Array,
	offset: number,
): { length: number; value: number; unknown: boolean } {
	const length = vintLength(bytes[offset]);
	if (!length) throw new Error("Invalid EBML size");
	let value = bytes[offset] & (0xff >> length);
	let allOnes = value === 0xff >> length;
	for (let i = 1; i < length; i++) {
		value = value * 256 + bytes[offset + i];
		if (bytes[offset + i] !== 0xff) allOnes = false;
	}
	return { length, value, unknown: allOnes };
}

function writeVint(value: number, length: number): Uint8Array {
	if (value >= 2 ** (7 * length) - 1) throw new Error("Size does not fit");
	const out = new Uint8Array(length);
	let rest = value;
	for (let i = length - 1; i >= 0; i--) {
		out[i] = rest % 256;
		rest = Math.floor(rest / 256);
	}
	out[0] |= 0x80 >> (length - 1);
	return out;
}

function matches(bytes: Uint8Array, offset: number, id: number[]) {
	return id.every((b, i) => bytes[offset + i] === b);
}

/** Returns a copy of `header` (the start of the file) with Duration set, or null if not applicable. */
export function patchWebmHeaderDuration(
	header: Uint8Array,
	durationMs: number,
): { patched: Uint8Array; consumed: number } | null {
	if (!(durationMs > 0)) return null;
	// EBML header
	if (!matches(header, 0, [0x1a, 0x45, 0xdf, 0xa3])) return null;
	const ebmlSize = readVint(header, 4);
	let offset = 4 + ebmlSize.length + ebmlSize.value;
	// Segment
	if (!matches(header, offset, ID_SEGMENT)) return null;
	const segmentSize = readVint(header, offset + 4);
	const segmentDataStart = offset + 4 + segmentSize.length;
	// Walk top-level segment children until Info
	let pos = segmentDataStart;
	while (pos + 4 < header.length) {
		const idLength = vintLength(header[pos]);
		const sizeAt = pos + idLength;
		const size = readVint(header, sizeAt);
		const dataStart = sizeAt + size.length;
		if (matches(header, pos, ID_INFO)) {
			if (size.unknown) return null;
			const infoEnd = dataStart + size.value;
			// Already has a Duration child? Leave it alone.
			for (let i = dataStart; i < infoEnd - 1; i++) {
				if (header[i] === ID_DURATION[0] && header[i + 1] === ID_DURATION[1]) return null;
			}
			const duration = new Uint8Array(11);
			duration.set(ID_DURATION, 0);
			duration[2] = 0x88; // 8-byte payload
			new DataView(duration.buffer).setFloat64(3, durationMs, false);
			const newSize = writeVint(size.value + duration.length, size.length);
			const out = new Uint8Array(infoEnd + duration.length);
			out.set(header.subarray(0, sizeAt), 0);
			out.set(newSize, sizeAt);
			out.set(header.subarray(dataStart, infoEnd), dataStart);
			out.set(duration, infoEnd);
			// Segment size grows by the same amount when it is known.
			if (!segmentSize.unknown) {
				const grown = writeVint(segmentSize.value + duration.length, segmentSize.length);
				out.set(grown, offset + 4);
			}
			return { patched: out, consumed: infoEnd };
		}
		if (size.unknown) return null;
		pos = dataStart + size.value;
	}
	return null;
}

export async function fixWebmDuration(blob: Blob, durationMs: number): Promise<Blob> {
	// Info always sits within the first few kilobytes.
	const head = new Uint8Array(await blob.slice(0, 4096).arrayBuffer());
	const result = patchWebmHeaderDuration(head, durationMs);
	if (!result) return blob;
	return new Blob([result.patched as BlobPart, blob.slice(result.consumed)], { type: blob.type });
}
