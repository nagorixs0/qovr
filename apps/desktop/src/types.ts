export interface MediaAsset {
  id: string;
  name: string;
  /** Playable URL — blob URL in the browser, asset-protocol URL in the desktop app. */
  url: string;
  /** Absolute source path on disk when imported natively; null for browser imports. */
  path: string | null;
  /** False when the saved source path no longer resolves; the clip still edits. */
  online: boolean;
  duration: number;
  width: number;
  height: number;
  sizeBytes: number;
  addedAt: number;
}

export interface TimelineClip {
  id: string;
  assetId: string;
  label: string;
  start: number;
  /** Timeline seconds occupied by the clip. */
  duration: number;
  /** Seconds into the source where this clip starts. */
  inPoint: number;
  kind: "video" | "audio";
}

export interface Track {
  id: string;
  name: string;
  kind: "video" | "audio";
  muted: boolean;
  locked: boolean;
  clips: TimelineClip[];
}

export interface ProjectLook {
  saturation: number;
  vignette: number;
  grain: number;
  effect: boolean;
}

/** Serialized shape written to `.qovr`; runtime URLs and online state are derived on load. */
export interface StoredAsset {
  id: string;
  name: string;
  path: string | null;
  duration: number;
  width: number;
  height: number;
  sizeBytes: number;
  addedAt: number;
}

export interface ProjectFile {
  app: "qovr";
  version: number;
  name: string;
  savedAt: number;
  assets: StoredAsset[];
  tracks: Track[];
  look: ProjectLook;
}

export type InspectorTab = "video" | "color" | "audio" | "speed" | "diagnostics";
export type LibraryTab = "media" | "effects" | "captions" | "audio";
