// Rebuilds a JPEG from only the parts needed to draw it. That leaves out where and when it was taken,
// the camera's details, previews, comments and anything added after the picture.
const TABLES_AND_FRAMES = new Set([0xdb, 0xc4, 0xdd, 0xc0, 0xc1, 0xc2, 0xda]);
const isAdobe = (marker, segment) => marker === 0xee && segment.length === 16; // says how the colors are stored

// Returns null unless it is a complete JPEG with sides of up to maxSide pixels.
function cleanJpeg(file, maxSide) {
  if (file.length < 4 || file.readUInt16BE(0) !== 0xffd8) return null;
  const parts = [file.subarray(0, 2)];
  let sized = false;
  let drawn = false;
  let at = 2;
  while (at + 1 < file.length) {
    if (file[at] !== 0xff) return null;
    const marker = file[at + 1];
    if (marker === 0xff) {
      at++; // padding
      continue;
    }
    if (marker === 0xd9) return sized && drawn ? Buffer.concat([...parts, file.subarray(at, at + 2)]) : null;
    if (at + 4 > file.length) return null;
    const length = file.readUInt16BE(at + 2);
    let end = at + 2 + length;
    if (length < 2 || end > file.length) return null;

    if (marker >= 0xc0 && marker <= 0xc2) {
      if (length < 8 || sized) return null;
      const [height, width] = [file.readUInt16BE(at + 5), file.readUInt16BE(at + 7)];
      if (!height || !width || Math.max(height, width) > maxSide) return null;
      sized = true;
    }
    if (marker === 0xda) {
      drawn = true;
      // The picture itself follows, up to the next marker that isn't part of it.
      while (end + 1 < file.length && (file[end] !== 0xff || file[end + 1] === 0 || (file[end + 1] >= 0xd0 && file[end + 1] <= 0xd7))) end++;
    }
    const segment = file.subarray(at, end);
    if (TABLES_AND_FRAMES.has(marker) || isAdobe(marker, segment)) parts.push(segment);
    at = end;
  }
  return null;
}

module.exports = { cleanJpeg };
