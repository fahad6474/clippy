const ID_INFO = [21, 73, 169, 102];
const ID_SEGMENT = [24, 83, 128, 103];
const ID_DURATION = [68, 137];
function vintLength(first) {
  for (let i = 0; i < 8; i++) if (first & 128 >> i) return i + 1;
  return 0;
}
function readVint(bytes, offset) {
  const length = vintLength(bytes[offset]);
  if (!length) throw new Error("Invalid EBML size");
  let value = bytes[offset] & 255 >> length;
  let allOnes = value === 255 >> length;
  for (let i = 1; i < length; i++) {
    value = value * 256 + bytes[offset + i];
    if (bytes[offset + i] !== 255) allOnes = false;
  }
  return { length, value, unknown: allOnes };
}
function writeVint(value, length) {
  if (value >= 2 ** (7 * length) - 1) throw new Error("Size does not fit");
  const out = new Uint8Array(length);
  let rest = value;
  for (let i = length - 1; i >= 0; i--) {
    out[i] = rest % 256;
    rest = Math.floor(rest / 256);
  }
  out[0] |= 128 >> length - 1;
  return out;
}
function matches(bytes, offset, id) {
  return id.every((b, i) => bytes[offset + i] === b);
}
function patchWebmHeaderDuration(header, durationMs) {
  if (!(durationMs > 0)) return null;
  if (!matches(header, 0, [26, 69, 223, 163])) return null;
  const ebmlSize = readVint(header, 4);
  let offset = 4 + ebmlSize.length + ebmlSize.value;
  if (!matches(header, offset, ID_SEGMENT)) return null;
  const segmentSize = readVint(header, offset + 4);
  const segmentDataStart = offset + 4 + segmentSize.length;
  let pos = segmentDataStart;
  while (pos + 4 < header.length) {
    const idLength = vintLength(header[pos]);
    const sizeAt = pos + idLength;
    const size = readVint(header, sizeAt);
    const dataStart = sizeAt + size.length;
    if (matches(header, pos, ID_INFO)) {
      if (size.unknown) return null;
      const infoEnd = dataStart + size.value;
      for (let i = dataStart; i < infoEnd - 1; i++) {
        if (header[i] === ID_DURATION[0] && header[i + 1] === ID_DURATION[1]) return null;
      }
      const duration = new Uint8Array(11);
      duration.set(ID_DURATION, 0);
      duration[2] = 136;
      new DataView(duration.buffer).setFloat64(3, durationMs, false);
      const newSize = writeVint(size.value + duration.length, size.length);
      const out = new Uint8Array(infoEnd + duration.length);
      out.set(header.subarray(0, sizeAt), 0);
      out.set(newSize, sizeAt);
      out.set(header.subarray(dataStart, infoEnd), dataStart);
      out.set(duration, infoEnd);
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
async function fixWebmDuration(blob, durationMs) {
  const head = new Uint8Array(await blob.slice(0, 4096).arrayBuffer());
  const result = patchWebmHeaderDuration(head, durationMs);
  if (!result) return blob;
  return new Blob([result.patched, blob.slice(result.consumed)], { type: blob.type });
}
export {
  fixWebmDuration,
  patchWebmHeaderDuration
};
