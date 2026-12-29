import { CleanError, clean, pictureData } from "./cleaner.js";
import { sample } from "./sample.js";

const $ = (id) => document.getElementById(id);
const TYPES = { JPEG: ["jpg", "image/jpeg"], PNG: ["png", "image/png"], WebP: ["webp", "image/webp"], GIF: ["gif", "image/gif"] };
let links = [];
let report;
let latest = 0;
let turning;

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function link(bytes, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  links.push(url);
  return url;
}

const sha256 = async (bytes) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (byte) => byte.toString(16).padStart(2, "0")).join("");

const size = (bytes) => (bytes < 1024 ? `${bytes} bytes` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`);
const list = new Intl.ListFormat("en", { type: "conjunction" });

function readableDate(value) {
  const [, year, month, day, time] = value?.match(/^(\d{4})-(\d\d)-(\d\d) (\d\d:\d\d)/) ?? [];
  if (!year) return value;
  const date = new Date(Date.UTC(year, month - 1, day));
  return `${date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}, ${time}`;
}

/** Writes what the photo reveals on the back of the print, most personal things first. */
function writeBack({ facts, location, hidden, blocks }) {
  const lead = [];
  const rest = element("div", undefined, "rest");
  const entry = (label, value) => {
    const pair = element("div");
    pair.append(element("dt", label), element("dd", value));
    return pair;
  };
  if (location) {
    const place = entry("Taken at", `${location.latitude}, ${location.longitude}`);
    place.lastChild.className = "lead";
    const map = element("a", "Open on OpenStreetMap");
    map.href = `https://www.openstreetmap.org/?mlat=${location.latitude}&mlon=${location.longitude}#map=17/${location.latitude}/${location.longitude}`;
    map.target = "_blank";
    map.rel = "noopener noreferrer";
    place.lastChild.append(map);
    lead.push(place);
  }
  for (const { label, value } of facts) {
    if (label === "Taken on") {
      const date = entry(label, readableDate(value));
      date.lastChild.className = "lead";
      lead.push(date);
    } else {
      rest.append(entry(label, value));
    }
  }
  $("facts").replaceChildren(...lead, rest);

  const dropped = [...new Set(blocks.filter((block) => !block.keep).map((block) => block.label))];
  let empty = "";
  if (!lead.length && !facts.length) {
    if (hidden.length) empty = "Nothing is written here, but another picture is hidden inside.";
    else if (dropped.length) empty = `No place or date, but it carries hidden data: ${list.format(dropped)}.`;
    else empty = "Nothing is written here. This photo has no hidden data.";
  }
  $("empty").textContent = empty;
}

function turn(over) {
  $("card").classList.toggle("turned", over);
  $("front").inert = over;
  $("back").inert = !over;
  $("turn").textContent = over ? "See the front" : "Turn it over";
}

async function open(bytes, name, title = name) {
  const attempt = ++latest;
  $("error").textContent = "";
  try {
    const result = clean(bytes);
    const [extension, type] = TYPES[result.kind];
    const after = clean(result.cleaned);
    await createImageBitmap(new Blob([result.cleaned], { type })).then((image) => image.close(), () => {
      throw new CleanError("This image is damaged and could not be cleaned safely.");
    });
    const [before, cleaned, pictureBefore, pictureAfter] = await Promise.all(
      [bytes, result.cleaned, pictureData(result.blocks), pictureData(after.blocks)].map(sha256));
    if (attempt !== latest) return;
    if (pictureBefore !== pictureAfter || after.blocks.some((block) => !block.keep)) {
      throw new CleanError("The clean copy did not pass its checks, so it was not saved.");
    }
    await show(result, { name, title, bytes, type, before, cleaned, cleanName: `${name.replace(/\.[^.]*$/, "") || "photo"}-clean.${extension}` });
  } catch (error) {
    if (attempt !== latest) return;
    if (!(error instanceof CleanError)) console.error(error);
    $("error").textContent = error instanceof CleanError ? error.message : "Something went wrong with this photo. Please try another.";
  }
}

async function show(result, file) {
  links.forEach((url) => URL.revokeObjectURL(url));
  links = [];
  const { blocks, facts, location, hidden, cleaned } = result;
  clearTimeout(turning);
  const removed = blocks.filter((block) => !block.keep);

  $("preview").src = link(cleaned, file.type);
  $("name").textContent = file.title;
  writeBack(result);
  $("download").href = link(cleaned, file.type);
  $("download").download = file.cleanName;
  // With only the example open, choosing a photo is the main action.
  $("download").classList.toggle("quiet", file.title !== file.name);

  $("recovered").hidden = !hidden.length;
  $("hidden").replaceChildren(...hidden.map(({ label, bytes }) => {
    const figure = element("figure");
    const image = element("img");
    image.alt = `${label} recovered from the photo`;
    image.src = link(bytes, "image/jpeg");
    image.addEventListener("error", () => image.remove());
    const caption = element("figcaption", label);
    caption.append(element("span", `Recovered from the file, ${size(bytes.length)}`));
    figure.append(image, caption);
    return figure;
  }));

  if (hidden.length) {
    const front = element("figure");
    const image = element("img");
    image.alt = "The photo as you see it";
    image.src = $("preview").src;
    const caption = element("figcaption", "What you see");
    caption.append(element("span", file.title));
    front.append(image, caption);
    $("hidden").prepend(front);
  }

  $("strip").replaceChildren(...blocks.map((block) => {
    const part = element("i", undefined, block.keep ? "keep" : "drop");
    part.style.flexGrow = Math.sqrt(block.bytes.length);
    part.title = `${block.label}, ${size(block.bytes.length)}`;
    return part;
  }));
  $("strip").setAttribute("aria-label", `${blocks.length} blocks, ${removed.length} removed`);
  $("blocks").replaceChildren(...blocks.map((block) => {
    const row = element("tr", undefined, block.keep ? "" : "gone");
    row.append(...[block.label, block.offset, size(block.bytes.length), block.keep ? "Kept" : "Removed"].map((cell) => element("td", cell)));
    return row;
  }));

  $("checks").replaceChildren(
    element("li", "The picture data is identical, byte for byte."),
    element("li", "The clean copy was checked again and has nothing left to remove."),
    element("li", `${removed.length} of ${blocks.length} blocks removed, ${size(file.bytes.length - cleaned.length)} smaller.`));
  $("hashes").replaceChildren(
    element("dt", "Original SHA-256"), element("dd", file.before), element("dt", "Clean SHA-256"), element("dd", file.cleaned));

  report = {
    tool: "ByeExif", checkedAt: new Date().toISOString(), format: result.kind,
    original: { name: file.name, bytes: file.bytes.length, sha256: file.before },
    clean: { name: file.cleanName, bytes: cleaned.length, sha256: file.cleaned },
    location, facts,
    hiddenPictures: hidden.map(({ label, bytes }) => ({ label, bytes: bytes.length })),
    blocks: blocks.map(({ label, offset, bytes, keep }) => ({ label, offset, bytes: bytes.length, result: keep ? "kept" : "removed" })),
  };
  $("print").hidden = $("more").hidden = false;
  await $("preview").decode().catch(() => {});
  turn(false);
  // Show the front for a moment, then turn the print over.
  turning = setTimeout(turn, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 1100, true);
}

async function openFile(file) {
  await open(new Uint8Array(await file.arrayBuffer()), file.name);
  // On a phone the print sits below the button, so bring it into view.
  const target = $("error").textContent ? $("error") : $("print");
  const { top, bottom } = target.getBoundingClientRect();
  if (top < 0 || bottom > innerHeight) target.scrollIntoView({ block: target === $("print") ? "start" : "center" });
}

$("photo").addEventListener("change", ({ target }) => {
  if (target.files[0]) openFile(target.files[0]);
  target.value = "";
});
$("turn").addEventListener("click", () => {
  clearTimeout(turning);
  turn(!$("card").classList.contains("turned"));
});
$("report").addEventListener("click", () => {
  const save = element("a");
  save.href = link(JSON.stringify(report, null, 2), "application/json");
  save.download = `${report.original.name}-report.json`;
  save.click();
});

// Accept a photo dropped anywhere, so a near miss does not open it in the browser.
for (const type of ["dragover", "dragleave", "drop"]) {
  document.addEventListener(type, (event) => {
    event.preventDefault();
    document.body.classList.toggle("over", type === "dragover");
    if (type === "drop" && event.dataTransfer.files[0]) openFile(event.dataTransfer.files[0]);
  });
}

// Start with the example, so there is something to look at straight away.
open(sample, "balcony.jpg", "Example photo");
