// Finds and removes hidden data in photos without re-compressing them.
// An image file is a row of labelled blocks. Only blocks needed to show the
// picture are kept, so anything unknown is removed by default.

export class CleanError extends Error {}

const DAMAGED = "This image is damaged and could not be cleaned safely.";
const ORIENTATION = 0x0112;

// TextDecoder("latin1") really means Windows-1252, which changes some bytes.
const text = (bytes) => Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const same = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);

export function join(parts) {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let position = 0;
  for (const part of parts) {
    out.set(part, position);
    position += part.length;
  }
  return out;
}

/** Reads a photo and returns its blocks, what they reveal, and a clean copy. */
export function clean(data) {
  const kind = detect(data);
  if (!kind) throw new CleanError("This is not a JPEG, PNG, WebP or GIF image.");
  let blocks;
  try {
    blocks = PARSERS[kind](data);
  } catch (error) {
    if (error instanceof RangeError) throw new CleanError(DAMAGED);
    throw error;
  }

  const result = { kind, blocks, facts: [], location: null, hidden: [] };
  let rotation = 1;
  for (const block of blocks) {
    if (block.exif) {
      const exif = readExif(block.exif);
      if (exif.rotation >= 2 && exif.rotation <= 8) rotation = exif.rotation;
      // A block holding nothing but the rotation is what this tool writes, so leave it alone.
      if (same(block.exif, rotationExif(exif.rotation))) {
        block.keep = true;
        block.label = "Rotation";
        continue;
      }
      result.facts.push(...exif.facts);
      result.location ??= exif.location;
      if (exif.thumbnail) result.hidden.push({ label: "Thumbnail", bytes: exif.thumbnail });
    }
    if (block.fact) result.facts.push(block.fact);
    if (block.trailing) {
      const start = findJpeg(block.trailing);
      if (start >= 0) result.hidden.push({ label: "Second picture", bytes: block.trailing.subarray(start) });
    }
  }

  const alreadyRotated = blocks.some((block) => block.keep && block.exif);
  const exif = rotation > 1 && !alreadyRotated ? rotationExif(rotation) : null;
  result.cleaned = WRITERS[kind](data, blocks, exif);
  return result;
}

/** The compressed picture itself, used to prove that cleaning did not change it. */
export const pictureData = (blocks) => join(blocks.filter((block) => block.picture).map((block) => block.bytes));

function detect(data) {
  const start = text(data.subarray(0, 12));
  if (start.startsWith("\xff\xd8\xff")) return "JPEG";
  if (start.startsWith("\x89PNG\r\n\x1a\n")) return "PNG";
  if (start.startsWith("RIFF") && start.endsWith("WEBP")) return "WebP";
  if (start.startsWith("GIF87a") || start.startsWith("GIF89a")) return "GIF";
  return null;
}

function slice(data, start, end) {
  if (start < 0 || end < start || end > data.length) throw new RangeError();
  return data.subarray(start, end);
}

function trailing(data, offset) {
  const bytes = data.subarray(offset);
  if (!bytes.some((byte) => byte !== 0)) return [];
  return [{ label: "Data after the end", offset, bytes, keep: false, trailing: bytes }];
}

function findJpeg(bytes) {
  for (let i = 0; i + 2 < bytes.length; i++) {
    if (bytes[i] === 0xff && bytes[i + 1] === 0xd8 && bytes[i + 2] === 0xff) return i;
  }
  return -1;
}

const comment = (label, value) => {
  const clear = value.replace(/[\p{C}\s]+/gu, " ").trim();
  return clear ? { label, value: clear.slice(0, 300) } : undefined;
};

// ---- JPEG ----

function parseJpeg(data) {
  const numbers = view(data);
  const blocks = [{ label: "Start", offset: 0, bytes: slice(data, 0, 2), keep: true }];
  let position = 2;
  for (;;) {
    const offset = position;
    if (numbers.getUint8(position) !== 0xff) throw new CleanError(DAMAGED);
    while (numbers.getUint8(position) === 0xff) position++;
    const marker = data[position++];
    if (marker === 0xd9) {
      blocks.push({ label: "End", offset, bytes: slice(data, offset, position), keep: true });
      return [...blocks, ...trailing(data, position)];
    }
    const size = numbers.getUint16(position);
    if (size < 2) throw new CleanError(DAMAGED);
    const body = slice(data, position + 2, position + size);
    position += size;
    if (marker === 0xda) {
      // Picture data runs until the next real marker.
      while (numbers.getUint8(position) !== 0xff || isPictureByte(numbers.getUint8(position + 1))) position++;
      blocks.push({ label: "Picture", offset, bytes: slice(data, offset, position), keep: true, picture: true });
    } else {
      blocks.push({ offset, bytes: slice(data, offset, position), ...describeJpeg(marker, body) });
    }
  }
}

const isPictureByte = (next) => next === 0x00 || (next >= 0xd0 && next <= 0xd7);

function describeJpeg(marker, body) {
  const start = text(body.subarray(0, 40));
  if (marker === 0xfe) {
    return { label: "Comment", keep: false, fact: comment("Comment", new TextDecoder().decode(body)) };
  }
  if (marker < 0xe0 || marker > 0xef) return { label: "Picture settings", keep: true, picture: true };
  if (marker === 0xe0 && start.startsWith("JFIF\0")) return { label: "Format", keep: true, jfif: true, body };
  if (marker === 0xe2 && start.startsWith("ICC_PROFILE\0")) return { label: "Colour profile", keep: true };
  if (marker === 0xee && start.startsWith("Adobe")) return { label: "Colour settings", keep: true };
  if (marker === 0xe1 && start.startsWith("Exif\0")) return { label: "EXIF", keep: false, exif: body.subarray(6) };
  if (start.startsWith("http://ns.adobe.com/")) return { label: "XMP editing data", keep: false };
  if (start.startsWith("Photoshop")) return { label: "Photoshop or IPTC data", keep: false };
  if (marker === 0xeb && text(body).includes("c2pa")) return { label: "Content credentials", keep: false };
  return { label: "Other hidden data", keep: false };
}

function writeJpeg(_data, blocks, exif) {
  const parts = blocks.filter((block) => block.keep).map((block) => {
    if (!block.jfif) return block.bytes;
    // This block can carry its own thumbnail, so keep only its first 12 bytes.
    const body = block.body.slice(0, 14);
    body.set([0, 0], 12);
    return join([[0xff, 0xe0, 0, 16], body]);
  });
  if (exif) parts.splice(1, 0, join([[0xff, 0xe1, 0, exif.length + 8], ascii("Exif\0\0"), exif]));
  return join(parts);
}

// ---- PNG ----

const PNG_KEEP = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "sBIT",
  "bKGD", "pHYs", "acTL", "fcTL", "fdAT", "cICP", "mDCV", "cLLI"]);
const PNG_PICTURE = new Set(["IHDR", "PLTE", "IDAT", "fdAT", "tRNS"]);

function parsePng(data) {
  const numbers = view(data);
  const blocks = [{ label: "Start", offset: 0, bytes: slice(data, 0, 8), keep: true }];
  let position = 8;
  for (;;) {
    const offset = position;
    const name = text(slice(data, offset + 4, offset + 8));
    position = offset + 12 + numbers.getUint32(offset);
    const bytes = slice(data, offset, position);
    const body = bytes.subarray(8, -4);
    blocks.push({ offset, bytes, name, ...describePng(name, body) });
    if (name === "IEND") return [...blocks, ...trailing(data, position)];
  }
}

function describePng(name, body) {
  if (PNG_KEEP.has(name)) {
    const picture = PNG_PICTURE.has(name);
    const label = { iCCP: "Colour profile", IEND: "End" }[name] ?? (name === "IDAT" || name === "fdAT" ? "Picture" : "Picture settings");
    return { label, keep: true, picture };
  }
  if (name === "eXIf") return { label: "EXIF", keep: false, exif: body };
  if (name === "tIME") return { label: "File date", keep: false };
  if (name === "tEXt" || name === "zTXt" || name === "iTXt") {
    const split = body.indexOf(0);
    const key = text(body.subarray(0, split));
    if (key === "XML:com.adobe.xmp") return { label: "XMP editing data", keep: false };
    let value = "Compressed text";
    if (name === "tEXt") value = text(body.subarray(split + 1));
    if (name === "iTXt" && body[split + 1] === 0) {
      const language = body.indexOf(0, split + 3);
      value = new TextDecoder().decode(body.subarray(body.indexOf(0, language + 1) + 1));
    }
    return { label: "Text", keep: false, fact: comment(key || "Text", value) };
  }
  return { label: "Other hidden data", keep: false };
}

function writePng(_data, blocks, exif) {
  const parts = [];
  for (const block of blocks) {
    if (block.keep) parts.push(block.bytes);
    if (block.name === "IHDR" && exif) {
      const body = join([ascii("eXIf"), exif]);
      parts.push(join([uint32(exif.length), body, uint32(crc32(body))]));
    }
  }
  return join(parts);
}

function crc32(bytes) {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

// ---- WebP ----

const WEBP_KEEP = { "VP8 ": "Picture", VP8L: "Picture", ALPH: "Picture", ANMF: "Picture", ANIM: "Picture settings", VP8X: "Picture settings", ICCP: "Colour profile" };

function parseWebp(data) {
  const numbers = view(data);
  const end = 8 + numbers.getUint32(4, true);
  const blocks = [];
  slice(data, 0, end);
  let position = 12;
  while (position + 8 <= end) {
    const offset = position;
    const name = text(data.subarray(offset, offset + 4));
    const size = numbers.getUint32(offset + 4, true);
    const body = slice(data, offset + 8, offset + 8 + size);
    position = Math.min(offset + 8 + size + (size % 2), end);
    const block = { offset, bytes: data.subarray(offset, position), name, body, keep: name in WEBP_KEEP, label: WEBP_KEEP[name] ?? "Other hidden data" };
    block.picture = block.label === "Picture";
    if (name === "EXIF") Object.assign(block, { label: "EXIF", exif: text(body.subarray(0, 6)) === "Exif\0\0" ? body.subarray(6) : body });
    if (name === "XMP ") block.label = "XMP editing data";
    blocks.push(block);
  }
  if (!blocks.some((block) => block.picture)) throw new CleanError(DAMAGED);
  return [...blocks, ...trailing(data, end)];
}

function writeWebp(_data, blocks, exif) {
  const kept = blocks.filter((block) => block.keep);
  const hasExif = Boolean(exif) || kept.some((block) => block.exif);
  const parts = kept.map(({ name, body }) => {
    if (name !== "VP8X") return riff(name, body);
    const settings = body.slice();
    // Two bits say whether EXIF and XMP blocks follow.
    settings[0] = (settings[0] & ~0x0c) | (hasExif ? 0x08 : 0);
    return riff(name, settings);
  });
  if (exif && kept[0].name === "VP8X") parts.push(riff("EXIF", exif));
  const content = join([ascii("WEBP"), ...parts]);
  return join([ascii("RIFF"), uint32(content.length, true), content]);
}

const riff = (name, body) => join([ascii(name), uint32(body.length, true), body, new Uint8Array(body.length % 2)]);

// ---- GIF ----

function parseGif(data) {
  const numbers = view(data);
  const colours = (flags) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  const skipParts = (position) => {
    while (numbers.getUint8(position)) position += numbers.getUint8(position) + 1;
    return position + 1;
  };
  let position = 13 + colours(numbers.getUint8(10));
  const blocks = [{ label: "Picture settings", offset: 0, bytes: slice(data, 0, position), keep: true, picture: true }];
  for (;;) {
    const offset = position;
    const type = numbers.getUint8(position);
    if (type === 0x3b) {
      blocks.push({ label: "End", offset, bytes: slice(data, offset, offset + 1), keep: true });
      return [...blocks, ...trailing(data, offset + 1)];
    }
    if (type === 0x2c) {
      position = skipParts(offset + 11 + colours(numbers.getUint8(offset + 9)));
      blocks.push({ label: "Picture", offset, bytes: slice(data, offset, position), keep: true, picture: true });
    } else if (type === 0x21) {
      const label = numbers.getUint8(offset + 1);
      position = skipParts(offset + 2);
      const bytes = slice(data, offset, position);
      const app = text(bytes.subarray(3, 14));
      if (label === 0xf9 || label === 0x01 || (label === 0xff && (app === "NETSCAPE2.0" || app === "ANIMEXTS1.0"))) {
        blocks.push({ label: "Animation settings", offset, bytes, keep: true });
      } else if (label === 0xfe) {
        blocks.push({ label: "Comment", offset, bytes, keep: false, fact: comment("Comment", text(bytes.subarray(3, -1))) });
      } else {
        blocks.push({ label: app.startsWith("XMP") ? "XMP editing data" : "Other hidden data", offset, bytes, keep: false });
      }
    } else {
      throw new CleanError(DAMAGED);
    }
  }
}

const writeGif = (_data, blocks) => join(blocks.filter((block) => block.keep).map((block) => block.bytes));

const PARSERS = { JPEG: parseJpeg, PNG: parsePng, WebP: parseWebp, GIF: parseGif };
const WRITERS = { JPEG: writeJpeg, PNG: writePng, WebP: writeWebp, GIF: writeGif };

// ---- EXIF ----

const EXIF_LABELS = [
  [0x9003, "Taken on"], [0x010f, "Camera make"], [0x0110, "Camera model"], [0xa434, "Lens"],
  [0xa431, "Camera serial number"], [0xa430, "Camera owner"], [0x013b, "Artist"], [0x8298, "Copyright"],
  [0x0131, "Software"], [0x0132, "File date"], [0x010e, "Description"], [0x9286, "Comment"],
];
const TYPE_SIZES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];

function readExif(bytes) {
  const result = { facts: [], location: null, rotation: 1, thumbnail: null };
  try {
    const numbers = view(bytes);
    const little = text(bytes.subarray(0, 2)) === "II";
    const main = readTags(bytes, numbers, little, numbers.getUint32(4, little));
    const rotation = main.tags.get(ORIENTATION);
    if (rotation) result.rotation = rotation[0];
    const all = new Map(main.tags);
    for (const [tag, value] of optional(bytes, numbers, little, main.tags.get(0x8769))) all.set(tag, value);
    for (const [tag, label] of EXIF_LABELS) {
      const value = all.get(tag);
      if (typeof value !== "string") continue;
      const fact = comment(label, tag === 0x9286 ? value.slice(8) : value);
      if (fact) result.facts.push({ ...fact, value: fact.value.replace(/^(\d{4}):(\d\d):(\d\d) /, "$1-$2-$3 ") });
    }
    result.location = readLocation(optional(bytes, numbers, little, main.tags.get(0x8825)));
    if (main.next) {
      const small = readTags(bytes, numbers, little, main.next).tags;
      const [start] = small.get(0x0201) ?? [];
      const [size] = small.get(0x0202) ?? [];
      if (start && size) result.thumbnail = slice(bytes, start, start + size);
    }
  } catch (error) {
    // Damaged EXIF is still removed. Report whatever could be read.
    if (!(error instanceof RangeError)) throw error;
  }
  return result;
}

const optional = (bytes, numbers, little, pointer) =>
  (pointer ? readTags(bytes, numbers, little, pointer[0]).tags : new Map());

function readTags(bytes, numbers, little, offset) {
  const tags = new Map();
  const count = numbers.getUint16(offset, little);
  for (let i = 0; i < count; i++) {
    const entry = offset + 2 + i * 12;
    const type = numbers.getUint16(entry + 2, little);
    const length = numbers.getUint32(entry + 4, little);
    const size = (TYPE_SIZES[type] ?? 0) * length;
    if (!size) continue;
    const start = size > 4 ? numbers.getUint32(entry + 8, little) : entry + 8;
    if (start + size > bytes.length) continue;
    tags.set(numbers.getUint16(entry, little), readValue(bytes, numbers, little, type, start, length));
  }
  const end = offset + 2 + count * 12;
  return { tags, next: end + 4 <= bytes.length ? numbers.getUint32(end, little) : 0 };
}

function readValue(bytes, numbers, little, type, start, length) {
  if (type === 2 || type === 7) return new TextDecoder().decode(bytes.subarray(start, start + length)).replace(/\0+$/, "");
  const read = {
    3: (i) => numbers.getUint16(start + i * 2, little),
    4: (i) => numbers.getUint32(start + i * 4, little),
    5: (i) => numbers.getUint32(start + i * 8, little) / numbers.getUint32(start + i * 8 + 4, little),
    10: (i) => numbers.getInt32(start + i * 8, little) / numbers.getInt32(start + i * 8 + 4, little),
  }[type];
  return read ? Array.from({ length: Math.min(length, 16) }, (_, i) => read(i)) : [];
}

function readLocation(tags) {
  const angle = (reference, value, negative) => {
    const [degrees, minutes = 0, seconds = 0] = tags.get(value) ?? [];
    // Some phones write 0/0 for minutes or seconds they left blank.
    const number = degrees + (minutes || 0) / 60 + (seconds || 0) / 3600;
    return tags.get(reference) === negative ? -number : number;
  };
  const latitude = angle(1, 2, "S");
  const longitude = angle(3, 4, "W");
  if (!(Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180)) return null;
  return { latitude: Number(latitude.toFixed(5)), longitude: Number(longitude.toFixed(5)) };
}

// Without the rotation, sideways phone photos would open the wrong way up.
const rotationExif = (value) => Uint8Array.from([
  0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, value, 0, 0, 0, 0, 0, 0,
]);

const ascii = (value) => Uint8Array.from(value, (letter) => letter.charCodeAt(0));
function uint32(value, little = false) {
  const out = new Uint8Array(4);
  view(out).setUint32(0, value, little);
  return out;
}
