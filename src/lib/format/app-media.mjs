// COPY of agentivity_marketplace_content/scripts/lib/app-media.mjs: the rules of a VibeApp's sheet, applied here to what a person sends from
// their workspace. Change both together (test/format-copy.test.mjs in the content repo checks it).
// What a media file of an App is: its format, its size in pixels and, for a video, how long it lasts. Read from the bytes themselves
// (the headers of PNG, JPEG, WebP and GIF; the boxes of an MP4), so a picture cannot claim a ratio it does not have. Zero dependencies.

/** The formats an App's media may have, by file extension. */
export const MEDIA_FORMATS = {
  mp4: 'video/mp4',
  gif: 'image/gif',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

/** The format of a file name, as stored (`jpg` is written `jpeg`), or undefined when it is not one of them. */
export function formatOf(name) {
  const extension = /\.([a-z0-9]+)$/i.exec(name ?? '')?.[1]?.toLowerCase();
  if (!extension || !(extension in MEDIA_FORMATS)) return undefined;
  return extension === 'jpg' ? 'jpeg' : extension;
}

/**
 * What the bytes say: `{ format, width, height, durationS? }`, or undefined when they are not a file of `expected` (a `.png` that is
 * not a PNG, a damaged MP4).
 */
export function probeMedia(bytes, expected) {
  switch (expected) {
    case 'png':
      return png(bytes);
    case 'jpeg':
      return jpeg(bytes);
    case 'webp':
      return webp(bytes);
    case 'gif':
      return gif(bytes);
    case 'mp4':
      return mp4(bytes);
    default:
      return undefined;
  }
}

function png(b) {
  if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47 || b.toString('ascii', 12, 16) !== 'IHDR') return undefined;
  return { format: 'png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

function gif(b) {
  if (b.length < 10 || !['GIF87a', 'GIF89a'].includes(b.toString('ascii', 0, 6))) return undefined;
  return { format: 'gif', width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
}

function jpeg(b) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return undefined;
  let at = 2;
  while (at + 9 < b.length) {
    if (b[at] !== 0xff) return undefined;
    const marker = b[at + 1];
    const length = b.readUInt16BE(at + 2);
    // The frame headers (SOF0..SOF15, but not DHT C4, JPG C8 or DAC CC) hold the size.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { format: 'jpeg', width: b.readUInt16BE(at + 7), height: b.readUInt16BE(at + 5) };
    }
    at += 2 + length;
  }
  return undefined;
}

function webp(b) {
  if (b.length < 30 || b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WEBP') return undefined;
  const chunk = b.toString('ascii', 12, 16);
  if (chunk === 'VP8X') return { format: 'webp', width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
  if (chunk === 'VP8 ') return { format: 'webp', width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  if (chunk === 'VP8L') {
    const bits = b.readUInt32LE(21);
    return { format: 'webp', width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
  }
  return undefined;
}

/** The boxes of an MP4 between `start` and `end`: `[{ type, start, end }]` (start of the content, after the header). */
function boxes(b, start, end) {
  const found = [];
  let at = start;
  while (at + 8 <= end) {
    let size = b.readUInt32BE(at);
    const type = b.toString('ascii', at + 4, at + 8);
    let header = 8;
    if (size === 1) {
      if (at + 16 > end) break;
      size = Number(b.readBigUInt64BE(at + 8));
      header = 16;
    } else if (size === 0) {
      size = end - at;
    }
    if (size < header || at + size > end) break;
    found.push({ type, start: at + header, end: at + size });
    at += size;
  }
  return found;
}

function mp4(b) {
  if (b.length < 12 || b.toString('ascii', 4, 8) !== 'ftyp') return undefined;
  const moov = boxes(b, 0, b.length).find((box) => box.type === 'moov');
  if (!moov) return undefined;
  const inside = boxes(b, moov.start, moov.end);

  // How long: the movie header (version 0 has 32-bit times, version 1 64-bit ones).
  const mvhd = inside.find((box) => box.type === 'mvhd');
  let durationS;
  if (mvhd) {
    const version = b[mvhd.start];
    const timescale = version === 1 ? b.readUInt32BE(mvhd.start + 20) : b.readUInt32BE(mvhd.start + 12);
    const duration = version === 1 ? Number(b.readBigUInt64BE(mvhd.start + 24)) : b.readUInt32BE(mvhd.start + 16);
    if (timescale > 0) durationS = Math.round((duration / timescale) * 100) / 100;
  }

  // How large: the track header of the first track that has a size (the video; sound has none), in 16.16 fixed point.
  for (const trak of inside.filter((box) => box.type === 'trak')) {
    const tkhd = boxes(b, trak.start, trak.end).find((box) => box.type === 'tkhd');
    if (!tkhd) continue;
    const version = b[tkhd.start];
    const sizeAt = tkhd.start + (version === 1 ? 88 : 76);
    if (sizeAt + 8 > tkhd.end) continue;
    const width = Math.round(b.readUInt32BE(sizeAt) / 65536);
    const height = Math.round(b.readUInt32BE(sizeAt + 4) / 65536);
    if (width > 0 && height > 0) return { format: 'mp4', width, height, ...(durationS !== undefined ? { durationS } : {}) };
  }
  return undefined;
}

/** The ratios an App's promo comes in, as width / height. */
export const RATIOS = { '16:9': 16 / 9, '1:1': 1, '9:16': 9 / 16 };

/** Whether a size is of a ratio, give or take 2 % (an encoder rounds to even pixels). */
export function isOfRatio(width, height, ratio) {
  const target = RATIOS[ratio];
  return target !== undefined && width > 0 && height > 0 && Math.abs(width / height - target) / target <= 0.02;
}
