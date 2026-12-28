// Prepares photos, PDFs and videos for Claude. Claude takes only images and PDFs, so a video becomes its sharpest frames.
import { AppError } from "./claude.js";

// The largest image Claude looks at without shrinking it: long side and number of 28 px squares.
export const MAX_SIDE = 2576;
export const MAX_TOKENS = 4784;
export const MAX_PDF_BYTES = 10 * 1024 * 1024;
export const MAX_VIDEO_SECONDS = 60;
export const MAX_FRAMES = 12;
const THUMB_SIDE = 360;
const FRAME_SIDE = 1920;
const QUALITY = 0.88;

const tokens = (w, h) => Math.ceil(w / 28) * Math.ceil(h / 28);

export function fitSize(w, h, maxSide = MAX_SIDE, maxTokens = MAX_TOKENS) {
  let scale = Math.min(1, maxSide / Math.max(w, h));
  const size = () => ({ w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) });
  while (tokens(size().w, size().h) > maxTokens) scale *= 0.98;
  return size();
}

// A long receipt or a long screenshot would shrink until its text is unreadable, so it is cut into overlapping pieces.
// With detail, an ordinary photo is cut too: this is the second, closer look.
export function slices(w, h, { detail = false } = {}) {
  const long = Math.max(w, h);
  const short = Math.min(w, h);
  const ratio = long / short;
  let count = ratio > 2 ? Math.ceil(ratio / 1.4) : 1;
  if (detail) count = Math.max(count + 1, 2);
  count = Math.min(count, 10);
  if (count === 1) return [{ x: 0, y: 0, w, h }];
  const step = long / count;
  const overlap = step * 0.08;
  return Array.from({ length: count }, (_, i) => {
    const from = Math.max(0, Math.round(i * step - overlap));
    const to = Math.min(long, Math.round((i + 1) * step + overlap));
    return h >= w ? { x: 0, y: from, w, h: to - from } : { x: from, y: 0, w: to - from, h };
  });
}

export function frameCount(seconds) {
  return Math.min(MAX_FRAMES, Math.max(3, Math.ceil(seconds)));
}

// Variance of the Laplacian: high for a sharp picture, low for a blurred one.
export function sharpness(gray, w, h) {
  let sum = 0;
  let squares = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y += 1) {
    for (let x = 1; x < w - 1; x += 1) {
      const i = y * w + x;
      const v = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - w] - gray[i + w];
      sum += v;
      squares += v * v;
      n += 1;
    }
  }
  return n ? squares / n - (sum / n) ** 2 : 0;
}

export function kindOf(file) {
  const type = file.type ?? "";
  if (type === "application/pdf" || /\.pdf$/i.test(file.name ?? "")) return "pdf";
  if (type.startsWith("video/") || /\.(mp4|mov|webm|m4v)$/i.test(file.name ?? "")) return "video";
  if (type.startsWith("image/") || /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name ?? "")) return "image";
  return null;
}

// Files from a paste or a drop. Some browsers put a copied image only in `items`.
export function pickFiles(data) {
  if (!data) return [];
  const files = Array.from(data.files ?? []).filter(kindOf);
  if (files.length) return files;
  return Array.from(data.items ?? []).filter((i) => i.kind === "file").map((i) => i.getAsFile()).filter((f) => f && kindOf(f));
}

function jpeg(source, rect, size, quality = QUALITY) {
  const canvas = document.createElement("canvas");
  canvas.width = size.w;
  canvas.height = size.h;
  canvas.getContext("2d").drawImage(source, rect.x, rect.y, rect.w, rect.h, 0, 0, size.w, size.h);
  const url = canvas.toDataURL("image/jpeg", quality);
  canvas.width = 0; // iPhone frees canvas memory only this way
  return url;
}

const base64Of = (dataUrl) => dataUrl.split(",")[1];

async function openImage(blob) {
  try {
    return await createImageBitmap(blob, { imageOrientation: "from-image" });
  } catch {
    throw new AppError("bad_image");
  }
}

async function imageParts(blob, label, options) {
  const image = await openImage(blob);
  const rects = slices(image.width, image.height, options);
  const parts = rects.map((rect, i) => ({
    kind: "image",
    label: rects.length > 1 ? `${label}, piece ${i + 1} of ${rects.length}` : label,
    base64: base64Of(jpeg(image, rect, fitSize(rect.w, rect.h))),
  }));
  image.close?.();
  return parts;
}

async function pdfPart(blob, label) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { kind: "pdf", label, base64: btoa(binary) };
}

function waitFor(target, event, ms = 10_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new AppError("bad_video")), ms);
    const ok = () => finish();
    const bad = () => finish(new AppError("bad_video"));
    function finish(err) {
      clearTimeout(timer);
      target.removeEventListener(event, ok);
      target.removeEventListener("error", bad);
      if (err) reject(err);
      else resolve();
    }
    target.addEventListener(event, ok);
    target.addEventListener("error", bad);
  });
}

async function withVideo(blob, work) {
  const video = document.createElement("video");
  const url = URL.createObjectURL(blob);
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  try {
    const ready = waitFor(video, "loadeddata", 20_000);
    video.src = url;
    video.load();
    await ready;
    return await work(video);
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

async function seek(video, time) {
  const done = waitFor(video, "seeked");
  video.currentTime = time;
  await done;
}

function measure(video) {
  const { w, h } = fitSize(video.videoWidth, video.videoHeight, 320);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(video, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  const gray = new Float32Array(w * h);
  for (let i = 0; i < gray.length; i += 1) gray[i] = 0.3 * data[i * 4] + 0.59 * data[i * 4 + 1] + 0.11 * data[i * 4 + 2];
  return sharpness(gray, w, h);
}

// The video is split into equal stretches; from each one the sharpest of four moments is taken.
function videoParts(blob, label) {
  return withVideo(blob, async (video) => {
    const seconds = video.duration;
    if (!Number.isFinite(seconds) || seconds <= 0) throw new AppError("bad_video");
    if (seconds > MAX_VIDEO_SECONDS) throw new AppError("long_video");
    const count = frameCount(seconds);
    const size = fitSize(video.videoWidth, video.videoHeight, FRAME_SIDE);
    const rect = { x: 0, y: 0, w: video.videoWidth, h: video.videoHeight };
    const parts = [];
    for (let i = 0; i < count; i += 1) {
      let best = { score: -1, url: "" };
      for (let k = 0; k < 4; k += 1) {
        await seek(video, Math.min(seconds - 0.05, ((i + (k + 0.5) / 4) * seconds) / count));
        const score = measure(video);
        if (score > best.score) best = { score, url: jpeg(video, rect, size) };
      }
      parts.push({ kind: "image", label: `${label}, frame ${i + 1} of ${count}`, base64: base64Of(best.url) });
    }
    return parts;
  });
}

export async function prepareFiles(files, { detail = false } = {}) {
  const parts = [];
  for (const [i, file] of files.entries()) {
    const label = `File ${i + 1}`;
    if (file.kind === "pdf") parts.push(await pdfPart(file.blob, label));
    else if (file.kind === "video") parts.push(...(await videoParts(file.blob, label)));
    else parts.push(...(await imageParts(file.blob, label, { detail })));
  }
  return parts;
}

// Copies the file into memory: the phone may delete a camera shot as soon as the picker closes.
export async function takeFile(file) {
  const kind = kindOf(file);
  if (!kind) throw new AppError("file_type");
  if (kind === "pdf" && file.size > MAX_PDF_BYTES) throw new AppError("pdf_too_big");
  const blob = new Blob([await file.arrayBuffer()], { type: file.type || "application/octet-stream" });
  return { kind, name: file.name ?? "", blob, thumb: await thumbnail(kind, blob).catch(() => "") };
}

async function thumbnail(kind, blob) {
  if (kind === "pdf") return "";
  const whole = (w, h) => ({ x: 0, y: 0, w, h });
  if (kind === "video") {
    return withVideo(blob, async (v) => {
      await seek(v, Math.min(0.5, v.duration / 2));
      return jpeg(v, whole(v.videoWidth, v.videoHeight), fitSize(v.videoWidth, v.videoHeight, THUMB_SIDE), 0.8);
    });
  }
  const image = await openImage(blob);
  const url = jpeg(image, whole(image.width, image.height), fitSize(image.width, image.height, THUMB_SIDE), 0.8);
  image.close?.();
  return url;
}
