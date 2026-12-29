import { CleanError, clean, pictureData } from "./cleaner.js";
import { sample } from "./sample.js";

const $ = (id) => document.getElementById(id);
const TYPES = { JPEG: ["jpg", "image/jpeg"], PNG: ["png", "image/png"], WebP: ["webp", "image/webp"], GIF: ["gif", "image/gif"] };
let links = [];
let report;
let latest = 0;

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

function describe({ facts, location, hidden, blocks }) {
  const fact = (label) => facts.find((item) => item.label === label)?.value;
  const parts = [];
  const taken = fact("Taken on")?.match(/^(\d{4})-(\d\d)-(\d\d) (\d\d:\d\d)/);
  if (taken) {
    const day = new Date(Date.UTC(taken[1], taken[2] - 1, taken[3]));
    parts.push(`on ${day.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })} at ${taken[4]}`);
  }
  if (location) parts.push(`at ${location.latitude}, ${location.longitude}`);
  const camera = fact("Camera model") ? `The camera was ${fact("Camera model")}.` : "";
  if (parts.length) return `This photo says it was taken ${parts.join(", ")}. ${camera}`.trim();
  if (camera) return camera;
  if (hidden.length) return "This photo has another picture hidden inside it.";
  const dropped = [...new Set(blocks.filter((block) => !block.keep).map((block) => block.label))];
  return dropped.length ? `This photo carries hidden data: ${list.format(dropped)}.` : "This photo has no hidden data.";
}

async function open(bytes, name) {
  const turn = ++latest;
  $("error").textContent = "";
  $("result").hidden = true;
  try {
    const result = clean(bytes);
    const [extension, type] = TYPES[result.kind];
    const after = clean(result.cleaned);
    await createImageBitmap(new Blob([result.cleaned], { type })).then((image) => image.close(), () => {
      throw new CleanError("This image is damaged and could not be cleaned safely.");
    });
    const [before, cleaned, pictureBefore, pictureAfter] = await Promise.all(
      [bytes, result.cleaned, pictureData(result.blocks), pictureData(after.blocks)].map(sha256));
    if (turn !== latest) return;
    if (pictureBefore !== pictureAfter || after.blocks.some((block) => !block.keep)) {
      throw new CleanError("The clean copy did not pass its checks, so it was not saved.");
    }
    show(result, { name, bytes, type, before, cleaned, cleanName: `${name.replace(/\.[^.]*$/, "") || "photo"}-clean.${extension}` });
  } catch (error) {
    if (turn !== latest) return;
    if (!(error instanceof CleanError)) console.error(error);
    $("error").textContent = error instanceof CleanError ? error.message : "Something went wrong with this photo. Please try another.";
  }
}

function show(result, file) {
  links.forEach((url) => URL.revokeObjectURL(url));
  links = [];
  const { blocks, facts, location, hidden, cleaned } = result;
  const removed = blocks.filter((block) => !block.keep);

  $("preview").src = link(cleaned, file.type);
  $("name").textContent = file.name;
  $("statement").textContent = describe(result);
  $("map").hidden = $("map-note").hidden = !location;
  if (location) {
    $("map").href = `https://www.openstreetmap.org/?mlat=${location.latitude}&mlon=${location.longitude}#map=17/${location.latitude}/${location.longitude}`;
  }
  $("download").href = link(cleaned, file.type);
  $("download").download = file.cleanName;

  $("recovered").hidden = !hidden.length;
  $("hidden").replaceChildren(...hidden.map(({ label, bytes }) => {
    const figure = element("figure");
    const image = element("img");
    image.alt = `${label} recovered from the photo`;
    image.src = link(bytes, "image/jpeg");
    image.addEventListener("error", () => image.remove());
    figure.append(image, element("figcaption", `${label}, ${size(bytes.length)}`));
    return figure;
  }));

  $("details").hidden = !facts.length;
  $("facts").replaceChildren(...facts.flatMap(({ label, value }) => [element("dt", label), element("dd", value)]));

  $("strip").replaceChildren(...blocks.map((block) => {
    const part = element("i", undefined, block.keep ? "keep" : "drop");
    part.style.flexGrow = Math.sqrt(block.bytes.length);
    part.title = `${block.label}, ${size(block.bytes.length)}`;
    return part;
  }));
  $("strip").setAttribute("aria-label", `${blocks.length} blocks, ${removed.length} removed`);
  $("blocks").replaceChildren(...blocks.map((block) => {
    const row = element("tr", undefined, block.keep ? "" : "drop");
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
  $("result").hidden = false;
  $("result").focus({ preventScroll: true });
  $("result").scrollIntoView({ block: "start" });
}

const openFile = async (file) => open(new Uint8Array(await file.arrayBuffer()), file.name);

$("photo").addEventListener("change", ({ target }) => {
  if (target.files[0]) openFile(target.files[0]);
  target.value = "";
});
$("try").addEventListener("click", () => open(sample, "balcony.jpg"));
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
    $("drop").classList.toggle("over", type === "dragover");
    if (type === "drop" && event.dataTransfer.files[0]) openFile(event.dataTransfer.files[0]);
  });
}
