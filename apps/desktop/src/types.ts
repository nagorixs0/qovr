export interface MediaAsset {
  id: string;
  name: string;
  url: string;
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
  duration: number;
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

export type InspectorTab = "video" | "color" | "audio" | "speed" | "diagnostics";
export type LibraryTab = "media" | "effects" | "captions" | "audio";
