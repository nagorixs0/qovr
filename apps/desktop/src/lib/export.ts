import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { save } from "@tauri-apps/plugin-dialog";
import { isTauri } from "./project";
import type { MediaAsset, TimelineClip, Track } from "../types";

/** One visible stretch of the composited timeline. `path: null` means black. */
export interface ExportSegment {
  path: string | null;
  inPoint: number;
  duration: number;
}

/** One audio clip placed at its timeline offset (seconds from the range start). */
export interface ExportAudioClip {
  path: string;
  inPoint: number;
  duration: number;
  delay: number;
}

export interface ExportPlan {
  outputPath: string;
  width: number;
  height: number;
  fps: number;
  segments: ExportSegment[];
  audio: ExportAudioClip[];
}

export interface ExportProgress {
  jobId: string;
  phase: "starting" | "encoding" | "finishing" | "done" | "cancelled" | "error" | string;
  progress: number;
  outTimeSec: number;
  fps: number;
  speed: string;
  message: string;
}

export interface FfmpegInfo {
  path: string;
  version: string;
  ok: boolean;
}

export interface ExportPreset {
  id: string;
  label: string;
  width: number;
  height: number;
  fps: number;
}

export const EXPORT_PRESETS: ExportPreset[] = [
  { id: "1080p60", label: "1080p · 60 fps", width: 1920, height: 1080, fps: 60 },
  { id: "1080p30", label: "1080p · 30 fps", width: 1920, height: 1080, fps: 30 },
  { id: "720p60", label: "720p · 60 fps", width: 1280, height: 720, fps: 60 },
  { id: "720p30", label: "720p · 30 fps", width: 1280, height: 720, fps: 30 },
  { id: "vertical", label: "Vertical 1080×1920 · 30 fps", width: 1080, height: 1920, fps: 30 },
];

export interface BuiltExportPlan {
  segments: ExportSegment[];
  audio: ExportAudioClip[];
  error: string | null;
  /** True when every visible clip in range resolves online. */
  ready: boolean;
}

const EPS = 0.001;

/**
 * Composite the visible video tracks into an ordered list of segments the same
 * way the preview picks a frame: the topmost unmuted track wins. Returns gaps
 * as black so clip gaps on the timeline are preserved length-for-length.
 */
export function buildVideoSegments(
  tracks: Track[],
  assetsById: Map<string, MediaAsset>,
  rangeStart: number,
  rangeEnd: number,
): { segments: ExportSegment[]; error: string | null } {
  const range = Math.max(0, rangeEnd - rangeStart);
  if (range <= 0.01) return { segments: [], error: "Export range is empty." };

  // Tracks are stored top-to-bottom (V2 before V1), so the first match wins.
  const visible = tracks.filter((track) => track.kind === "video" && !track.muted);

  const boundaries = new Set<number>([rangeStart, rangeEnd]);
  for (const track of visible) {
    for (const clip of track.clips) {
      if (clip.duration <= 0) continue;
      const start = Math.max(clip.start, rangeStart);
      const end = Math.min(clip.start + clip.duration, rangeEnd);
      if (end - start <= EPS) continue;
      boundaries.add(start);
      boundaries.add(end);
    }
  }

  const points = [...boundaries].sort((a, b) => a - b);
  const raw: ExportSegment[] = [];

  for (let i = 0; i < points.length - 1; i += 1) {
    const from = points[i];
    const to = points[i + 1];
    if (to - from <= EPS) continue;

    let picked: { track: Track; clip: TimelineClip } | null = null;
    for (const track of visible) {
      for (const clip of track.clips) {
        if (clip.duration <= 0) continue;
        if (from >= clip.start - EPS && to <= clip.start + clip.duration + EPS) {
          picked = { track, clip };
          break;
        }
      }
      if (picked) break;
    }

    if (!picked) {
      raw.push({ path: null, inPoint: 0, duration: to - from });
      continue;
    }

    const { clip } = picked;
    const asset = assetsById.get(clip.assetId);
    if (!asset || !asset.path) {
      return {
        segments: [],
        error: `Clip "${clip.label}" is offline or has no source path. Re-link the media before exporting.`,
      };
    }

    const inPoint = clip.inPoint + Math.max(0, from - clip.start);
    const last = raw[raw.length - 1];
    if (
      last &&
      last.path === asset.path &&
      Math.abs(last.inPoint + last.duration - inPoint) < 0.05
    ) {
      last.duration += to - from;
    } else {
      raw.push({ path: asset.path, inPoint, duration: to - from });
    }
  }

  // Merge adjacent black gaps.
  const segments: ExportSegment[] = [];
  for (const seg of raw) {
    const last = segments[segments.length - 1];
    if (last && last.path === null && seg.path === null) {
      last.duration += seg.duration;
    } else {
      segments.push({ ...seg });
    }
  }

  if (segments.length === 0) {
    segments.push({ path: null, inPoint: 0, duration: range });
  }

  return { segments, error: null };
}

/** Every audible clip on the unmuted audio tracks, placed on the timeline. */
export function buildAudioClips(
  tracks: Track[],
  assetsById: Map<string, MediaAsset>,
  rangeStart: number,
  rangeEnd: number,
): { audio: ExportAudioClip[]; error: string | null } {
  const audio: ExportAudioClip[] = [];

  for (const track of tracks) {
    if (track.kind !== "audio" || track.muted) continue;
    for (const clip of track.clips) {
      if (clip.duration <= 0) continue;
      const from = Math.max(clip.start, rangeStart);
      const to = Math.min(clip.start + clip.duration, rangeEnd);
      if (to - from <= EPS) continue;

      const asset = assetsById.get(clip.assetId);
      if (!asset || !asset.path) {
        return {
          audio: [],
          error: `Audio clip "${clip.label}" is offline or has no source path. Re-link the media before exporting.`,
        };
      }

      audio.push({
        path: asset.path,
        inPoint: clip.inPoint + Math.max(0, from - clip.start),
        duration: to - from,
        delay: Math.max(0, from - rangeStart),
      });
    }
  }

  return { audio, error: null };
}

export function buildExportPlan(
  tracks: Track[],
  assetsById: Map<string, MediaAsset>,
  rangeStart: number,
  rangeEnd: number,
): BuiltExportPlan {
  const video = buildVideoSegments(tracks, assetsById, rangeStart, rangeEnd);
  if (video.error) return { segments: [], audio: [], error: video.error, ready: false };

  const sound = buildAudioClips(tracks, assetsById, rangeStart, rangeEnd);
  if (sound.error) return { segments: [], audio: [], error: sound.error, ready: false };

  return { segments: video.segments, audio: sound.audio, error: null, ready: true };
}

export async function pickExportPath(defaultName: string): Promise<string | null> {
  if (!isTauri()) return null;
  const base = defaultName.replace(/\.qovr$/i, "").trim() || "Untitled Project";
  const picked = await save({
    title: "Export video",
    defaultPath: `${base}.mp4`,
    filters: [{ name: "MP4 video", extensions: ["mp4"] }],
  });
  return picked ?? null;
}

export async function probeFfmpeg(): Promise<FfmpegInfo> {
  return await invoke<FfmpegInfo>("probe_ffmpeg");
}

export async function startExport(plan: ExportPlan): Promise<string> {
  return await invoke<string>("export_video", { plan });
}

export async function cancelExport(): Promise<boolean> {
  return await invoke<boolean>("cancel_export");
}

export async function onExportProgress(handler: (p: ExportProgress) => void): Promise<UnlistenFn> {
  return await listen<ExportProgress>("export-progress", (event) => handler(event.payload));
}
