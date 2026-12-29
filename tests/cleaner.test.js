import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CleanError, clean, join, pictureData } from "../cleaner.js";
import { sample } from "../sample.js";

const load = (name) => new Uint8Array(readFileSync(new URL(`fixtures/${name}`, import.meta.url)));
const has = (bytes, words) => Buffer.from(bytes).includes(words);
const segment = (marker, body) => join([[0xff, marker, 0, body.length + 2], body]);
const secret = Buffer.from("SECRET-MARK");
const names = ["jpg", "png", "webp", "gif"];
const hidden = [...names.map((name) => `hidden.${name}`), "hidden-progressive.jpg"];

for (const name of hidden) {
  test(`${name}: removes hidden data and keeps the picture`, () => {
    const original = load(name);
    assert.ok(has(original, "SECRET-MARK"));
    const result = clean(original);
    assert.ok(!has(result.cleaned, "SECRET-MARK"));
    assert.deepEqual(pictureData(clean(result.cleaned).blocks), pictureData(result.blocks));
    // Apart from WebP, whose layout differs, the result matches a photo that never had hidden data.
    if (!name.endsWith("webp")) assert.deepEqual(result.cleaned, load(name.replace("hidden", "plain")));
  });

  test(`${name}: cleaning twice changes nothing`, () => {
    const once = clean(load(name)).cleaned;
    const twice = clean(once);
    assert.deepEqual(twice.cleaned, once);
    assert.ok(twice.blocks.every((block) => block.keep));
    assert.deepEqual([twice.facts, twice.hidden, twice.location], [[], [], null]);
  });

  test(`${name}: removes and recovers a picture attached after the end`, () => {
    const second = load("plain.jpg");
    const result = clean(join([load(name), second]));
    assert.deepEqual(result.cleaned, clean(load(name)).cleaned);
    assert.deepEqual(result.hidden.at(-1), { label: "Second picture", bytes: second });
  });

  test(`${name}: refuses damaged files instead of crashing`, () => {
    const original = load(name);
    for (let length = 0; length < original.length; length += Math.ceil(original.length / 400)) {
      try { clean(original.slice(0, length)); } catch (error) { assert.ok(error instanceof CleanError, error.stack); }
    }
    for (let i = 0; i < original.length; i += Math.ceil(original.length / 1500)) {
      const broken = original.slice();
      broken[i] ^= 0xff;
      try { clean(broken); } catch (error) { assert.ok(error instanceof CleanError, error.stack); }
    }
  });
}

test("reports what the photo reveals", () => {
  const { facts, location } = clean(sample);
  const value = (label) => facts.find((fact) => fact.label === label)?.value;
  assert.deepEqual(location, { latitude: 25.1972, longitude: 55.2744 });
  assert.equal(value("Taken on"), "2026-12-01 18:04:00");
  assert.equal(value("Camera model"), "Example Phone 12");
  assert.equal(value("Camera serial number"), "EX-000214");
  assert.equal(value("Comment"), "Balcony at home");
});

test("reads locations stored in the odd ways some phones use", () => {
  const rational = 5;
  const signed = 10;
  for (const [type, seconds, expected] of [[signed, [36, 1], 25.51], [rational, [0, 0], 25.5]]) {
    const exif = Buffer.alloc(128);
    exif.write("MM\0*\0\0\0\x08", "latin1");
    exif.set([0, 1, 0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 26], 8); // Points to the location tags.
    exif.writeUInt16BE(4, 26);
    const entry = (i, tag, kind, count, value) => {
      exif.writeUInt16BE(tag, 28 + i * 12);
      exif.writeUInt16BE(kind, 30 + i * 12);
      exif.writeUInt32BE(count, 32 + i * 12);
      exif.writeUInt32BE(value, 36 + i * 12);
    };
    entry(0, 1, 2, 2, 0x4e000000);
    entry(1, 2, type, 3, 80);
    entry(2, 3, 2, 2, 0x57000000);
    entry(3, 4, type, 3, 80);
    [25, 1, 30, 1, ...seconds].forEach((number, i) => exif.writeUInt32BE(number, 80 + i * 4));
    const plain = load("plain.jpg");
    const photo = join([plain.slice(0, 2), segment(0xe1, join([Buffer.from("Exif\0\0"), exif])), plain.slice(2)]);
    assert.deepEqual(clean(photo).location, { latitude: expected, longitude: -expected });
  }
});

test("recovers the thumbnail", () => {
  const [thumbnail] = clean(sample).hidden;
  assert.equal(thumbnail.label, "Thumbnail");
  assert.equal(clean(thumbnail.bytes).kind, "JPEG");
});

for (const name of ["sideways.jpg", "sideways.png", "sideways.webp"]) {
  test(`${name}: keeps only the rotation`, () => {
    const { cleaned } = clean(load(name));
    assert.ok(!has(cleaned, "SECRET-MARK"));
    const again = clean(cleaned);
    assert.equal(again.blocks.filter((block) => block.label === "Rotation").length, 1);
    assert.deepEqual(again.cleaned, cleaned);
  });
}

test("removes every JPEG block the picture does not need", () => {
  const plain = load("plain.jpg");
  const markers = [...Array.from({ length: 16 }, (_, i) => 0xe0 + i), 0xfe];
  const extras = markers.map((marker) => segment(marker, secret));
  assert.deepEqual(clean(join([plain.slice(0, 2), ...extras, plain.slice(2)])).cleaned, plain);
});

test("removes the thumbnail some JPEGs keep in the format block", () => {
  const plain = load("plain-progressive.jpg");
  const block = join([Buffer.from("JFIF\0"), [1, 1, 0, 0, 1, 0, 1, 1, 1], [9, 9, 9]]);
  const { cleaned } = clean(join([plain.slice(0, 2), segment(0xe0, block), plain.slice(20)]));
  assert.deepEqual(cleaned, plain);
});

test("refuses files that are not photos", () => {
  for (const words of ["", "not a photo", "<svg onload=alert(1)>", "%PDF-1.7"]) {
    assert.throws(() => clean(new Uint8Array(Buffer.from(words))), CleanError);
  }
});
