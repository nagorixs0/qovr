import type { MediaAsset } from "../types";

export interface Thumb {
  /** Source-second this frame was captured at. */
  t: number;
  /** Object URL of a small JPEG. */
  url: string;
}

const WAVE_SAMPLES = 256;
// Bound both source size and duration: decodeAudioData allocates full PCM for
// the whole file, so a long recording can exhaust memory even at a small file
// size. Larger sources fall back to the synthetic waveform.
const MAX_DECODE_BYTES = 32 * 1024 * 1024;
const MAX_DECODE_SECONDS = 480;

function hashSeed(seed: string): number {
  let state = 0;
  for (let index = 0; index < seed.length; index += 1) {
    state = (state * 31 + seed.charCodeAt(index)) >>> 0;
  }
  return state >>> 0;
}

export function syntheticPeaks(seed: string, count = WAVE_SAMPLES): number[] {
  let state = hashSeed(seed);
  const values: number[] = [];
  for (let index = 0; index < count; index += 1) {
    state = (state * 1664525 + 1013904223) >>> 0;
    const noise = (state >>> 8) / 16777216;
    const envelope = 0.35 + 0.65 * Math.abs(Math.sin(index / 9.5 + (state % 7)));
    values.push(Math.max(0.08, Math.min(1, noise * envelope + 0.18)));
  }
  return values;
}

function normalizePeaks(values: number[]): number[] {
  let max = 0;
  for (const value of values) if (value > max) max = value;
  if (max <= 0) return values.map(() => 0.12);
  return values.map((value) => Math.max(0.06, value / max));
}

export async function extractAudioPeaks(
  asset: MediaAsset,
  count = WAVE_SAMPLES,
): Promise<number[]> {
  if (
    !asset.online ||
    !asset.path ||
    asset.sizeBytes > MAX_DECODE_BYTES ||
    asset.duration > MAX_DECODE_SECONDS
  ) {
    return syntheticPeaks(asset.id, count);
  }
  try {
    const response = await fetch(asset.url);
    if (!response.ok) return syntheticPeaks(asset.id, count);
    const buffer = await response.arrayBuffer();
    const context = new AudioContext();
    try {
      const decoded = await context.decodeAudioData(buffer.slice(0));
      const channels = decoded.numberOfChannels;
      const length = decoded.length;
      const buckets = new Array<number>(count).fill(0);
      for (let channel = 0; channel < channels; channel += 1) {
        const data = decoded.getChannelData(channel);
        for (let index = 0; index < count; index += 1) {
          const start = Math.floor((index / count) * length);
          const end = Math.max(start + 1, Math.floor(((index + 1) / count) * length));
          let peak = 0;
          // Sample up to 256 points per bucket to keep this cheap.
          const step = Math.max(1, Math.floor((end - start) / 256));
          for (let cursor = start; cursor < end; cursor += step) {
            const value = Math.abs(data[cursor] ?? 0);
            if (value > peak) peak = value;
          }
          buckets[index] += peak / channels;
        }
      }
      return normalizePeaks(buckets);
    } finally {
      await context.close().catch(() => undefined);
    }
  } catch {
    return syntheticPeaks(asset.id, count);
  }
}

function waitForEvent(target: HTMLVideoElement, name: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error(`${name} timeout`));
    }, timeoutMs);
    const onEvent = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error(`${name} error`));
    };
    const cleanup = () => {
      window.clearTimeout(timer);
      target.removeEventListener(name, onEvent);
      target.removeEventListener("error", onError);
    };
    target.addEventListener(name, onEvent, { once: true });
    target.addEventListener("error", onError, { once: true });
  });
}

async function seekVideo(video: HTMLVideoElement, time: number): Promise<void> {
  const target = Math.max(0, Math.min(time, Math.max(0, (video.duration || time) - 0.05)));
  if (Math.abs(video.currentTime - target) < 0.05 && video.readyState >= 2) return;
  const seeked = waitForEvent(video, "seeked", 5000);
  video.currentTime = target;
  await seeked;
  // Some decoders report seeked before the frame is actually ready.
  if (video.readyState < 2) {
    await waitForEvent(video, "loadeddata", 3000).catch(() => undefined);
  }
}

/**
 * Extracts a small set of poster frames from the source. Uses a real video
 * decode (so frames match the clip), not a synthetic placeholder.
 */
export async function extractThumbnails(
  asset: MediaAsset,
  options: { count?: number; width?: number } = {},
): Promise<Thumb[]> {
  if (!asset.online || !asset.url) return [];
  const count = Math.max(1, Math.min(options.count ?? 10, 24));
  const targetWidth = options.width ?? 160;
  const video = document.createElement("video");
  video.muted = true;
  video.preload = "auto";
  video.playsInline = true;
  video.crossOrigin = "anonymous";
  video.src = asset.url;

  try {
    await waitForEvent(video, "loadedmetadata", 10000);
    const duration = Number.isFinite(video.duration) ? video.duration : asset.duration;
    if (!duration || duration <= 0) return [];

    const aspect = video.videoWidth > 0 && video.videoHeight > 0 ? video.videoHeight / video.videoWidth : 9 / 16;
    const canvas = document.createElement("canvas");
    canvas.width = targetWidth;
    canvas.height = Math.max(40, Math.round(targetWidth * aspect));
    const ctx = canvas.getContext("2d");
    if (!ctx) return [];

    const thumbs: Thumb[] = [];
    for (let index = 0; index < count; index += 1) {
      // Sample inside the clip so the first/last frames are representative.
      const ratio = count === 1 ? 0.5 : index / (count - 1);
      const t = Math.min(duration - 0.05, Math.max(0.05, ratio * duration));
      try {
        await seekVideo(video, t);
      } catch {
        continue;
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.72),
      );
      if (!blob) continue;
      thumbs.push({ t, url: URL.createObjectURL(blob) });
    }
    return thumbs;
  } catch {
    return [];
  } finally {
    video.removeAttribute("src");
    video.load();
  }
}

export function revokeThumbs(thumbs: Thumb[]): void {
  for (const thumb of thumbs) URL.revokeObjectURL(thumb.url);
}
