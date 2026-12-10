import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import type {
  MediaAsset,
  ProjectFile,
  ProjectLook,
  StoredAsset,
  TimelineClip,
  Track,
} from "../types";

export const PROJECT_VERSION = 1;
export const PROJECT_EXTENSION = "qovr";

const VIDEO_EXTENSIONS = ["mp4", "m4v", "mov", "mkv", "webm", "avi"];

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function mediaUrlForPath(path: string): string {
  return isTauri() ? convertFileSrc(path) : "";
}

export function fileStem(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  return name.replace(/\.qovr$/i, "") || "Untitled Project";
}

export function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

function toStoredAsset(asset: MediaAsset): StoredAsset {
  return {
    id: asset.id,
    name: asset.name,
    path: asset.path,
    duration: asset.duration,
    width: asset.width,
    height: asset.height,
    sizeBytes: asset.sizeBytes,
    addedAt: asset.addedAt,
  };
}

function normalizeClip(raw: TimelineClip): TimelineClip {
  return {
    id: String(raw.id),
    assetId: String(raw.assetId),
    label: String(raw.label ?? "clip"),
    start: Math.max(0, Number(raw.start) || 0),
    duration: Math.max(0.01, Number(raw.duration) || 0.01),
    inPoint: Math.max(0, Number(raw.inPoint) || 0),
    kind: raw.kind === "audio" ? "audio" : "video",
  };
}

export function serializeProject(
  name: string,
  assets: MediaAsset[],
  tracks: Track[],
  look: ProjectLook,
): string {
  const file: ProjectFile = {
    app: "qovr",
    version: PROJECT_VERSION,
    name,
    savedAt: Date.now(),
    assets: assets.map(toStoredAsset),
    tracks,
    look,
  };
  return JSON.stringify(file, null, 2);
}

function signatureOf(name: string, assets: MediaAsset[], tracks: Track[], look: ProjectLook): string {
  return JSON.stringify({
    name,
    assets: assets.map(toStoredAsset),
    tracks,
    look,
  });
}

/** Stable identity of the editable document, used for the dirty marker and autosave. */
export function projectSignature(
  name: string,
  assets: MediaAsset[],
  tracks: Track[],
  look: ProjectLook,
): string {
  return signatureOf(name, assets, tracks, look);
}

export interface LoadedProject {
  name: string;
  assets: MediaAsset[];
  tracks: Track[];
  look: ProjectLook;
  savedAt: number;
}

/**
 * Parses a `.qovr` payload and resolves runtime URLs. Native assets are checked
 * for existence so a project opened after moving a source still opens, offline.
 */
export async function hydrateProject(raw: string): Promise<LoadedProject | null> {
  let parsed: unknown;
  try {
    // Tolerate a UTF-8 BOM from hand-edited or PowerShell-written files.
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const file = parsed as Partial<ProjectFile>;
  if (file.app !== "qovr" || !Array.isArray(file.assets) || !Array.isArray(file.tracks)) {
    return null;
  }

  const assets: MediaAsset[] = [];
  for (const stored of file.assets) {
    if (!stored || typeof stored !== "object") continue;
    const path = typeof stored.path === "string" && stored.path.length > 0 ? stored.path : null;
    const online = path ? await pathExists(path) : false;
    assets.push({
      id: String(stored.id),
      name: String(stored.name ?? "media"),
      url: path ? mediaUrlForPath(path) : "",
      path,
      online,
      duration: Math.max(0, Number(stored.duration) || 0),
      width: Math.max(0, Number(stored.width) || 0),
      height: Math.max(0, Number(stored.height) || 0),
      sizeBytes: Math.max(0, Number(stored.sizeBytes) || 0),
      addedAt: Number(stored.addedAt) || Date.now(),
    });
  }

  const known = new Set(assets.map((asset) => asset.id));
  const tracks: Track[] = file.tracks
    .filter((track): track is Track => Boolean(track) && Array.isArray(track.clips))
    .map((track) => ({
      id: String(track.id),
      name: String(track.name ?? track.id),
      kind: track.kind === "audio" ? "audio" : "video",
      muted: Boolean(track.muted),
      locked: Boolean(track.locked),
      clips: track.clips
        .filter((clip) => clip && known.has(String(clip.assetId)))
        .map(normalizeClip),
    }));

  const look: ProjectLook = {
    saturation: Number(file.look?.saturation ?? 0.12),
    vignette: Number(file.look?.vignette ?? 0.22),
    grain: Number(file.look?.grain ?? 0.02),
    effect: file.look?.effect !== false,
  };

  return {
    name: typeof file.name === "string" && file.name ? file.name : "Untitled Project",
    assets,
    tracks,
    look,
    savedAt: Number(file.savedAt) || Date.now(),
  };
}

export async function pathExists(path: string): Promise<boolean> {
  if (!isTauri()) return false;
  try {
    return await invoke<boolean>("path_exists", { path });
  } catch {
    return false;
  }
}

export interface MediaPick {
  path: string;
  name: string;
  sizeBytes: number;
}

/** Native media picker. Returns absolute paths plus sizes (0 when stat fails). */
export async function pickMediaPaths(): Promise<MediaPick[]> {
  if (!isTauri()) return [];
  const selection = await open({
    multiple: true,
    directory: false,
    title: "Import media",
    filters: [{ name: "Video", extensions: VIDEO_EXTENSIONS }],
  });
  const paths = Array.isArray(selection) ? selection : selection ? [selection] : [];
  const picks: MediaPick[] = [];
  for (const path of paths) {
    let sizeBytes = 0;
    try {
      sizeBytes = await invoke<number>("file_size", { path });
    } catch {
      // Display-only; the asset imports regardless.
    }
    picks.push({ path, name: baseName(path), sizeBytes });
  }
  return picks;
}

export async function pickProjectPath(): Promise<string | null> {
  if (!isTauri()) return null;
  const selection = await open({
    multiple: false,
    directory: false,
    title: "Open project",
    filters: [{ name: "QOVR project", extensions: [PROJECT_EXTENSION] }],
  });
  return typeof selection === "string" ? selection : null;
}

export function downloadText(name: string, contents: string): void {
  const blob = new Blob([contents], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function pickTextFile(accept: string): Promise<{ name: string; text: string } | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.style.position = "fixed";
    input.style.opacity = "0";

    let settled = false;
    const finish = (value: { name: string; text: string } | null) => {
      if (settled) return;
      settled = true;
      window.removeEventListener("focus", onFocus);
      input.remove();
      resolve(value);
    };
    const onFocus = () => {
      // The OS picker takes focus; if it comes back with no file, treat as cancel.
      window.setTimeout(() => {
        if (!input.files || input.files.length === 0) finish(null);
      }, 400);
    };

    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) {
        finish(null);
        return;
      }
      finish({ name: file.name, text: await file.text() });
    };
    window.addEventListener("focus", onFocus);
    document.body.appendChild(input);
    input.click();
  });
}

/**
 * Saves the project. Native builds use a real Save-As dialog; the browser
 * fallback downloads the JSON so the flow stays testable in `pnpm dev`.
 */
export async function saveProjectFile(
  contents: string,
  path: string | null,
  defaultName: string,
): Promise<string | null> {
  if (!isTauri()) {
    const name = `${defaultName.replace(/\.qovr$/i, "")}.qovr`;
    downloadText(name, contents);
    return name;
  }
  let target = path;
  if (!target) {
    target = await save({
      title: "Save project",
      defaultPath: `${defaultName.replace(/\.qovr$/i, "")}.qovr`,
      filters: [{ name: "QOVR project", extensions: [PROJECT_EXTENSION] }],
    });
  }
  if (!target) return null;
  await invoke("save_project", { path: target, contents });
  return target;
}

export async function openProjectFile(): Promise<{ path: string | null; text: string } | null> {
  if (!isTauri()) {
    const picked = await pickTextFile(`.${PROJECT_EXTENSION},application/json`);
    return picked ? { path: null, text: picked.text } : null;
  }
  const path = await pickProjectPath();
  if (!path) return null;
  const text = await invoke<string>("load_project", { path });
  return { path, text };
}

/** Loads a project straight from a known path (recent-project list). */
export async function loadProjectAt(path: string): Promise<{ path: string; text: string }> {
  const text = await invoke<string>("load_project", { path });
  return { path, text };
}

export interface AutosaveEnvelope {
  kind: "qovr-autosave";
  savedAt: number;
  filePath: string | null;
  dirty: boolean;
  project: string;
}

export function wrapAutosave(project: string, filePath: string | null, dirty: boolean): string {
  const envelope: AutosaveEnvelope = {
    kind: "qovr-autosave",
    savedAt: Date.now(),
    filePath,
    dirty,
    project,
  };
  return JSON.stringify(envelope);
}

export function parseAutosave(raw: string): {
  project: string;
  filePath: string | null;
  dirty: boolean;
  savedAt: number;
} | null {
  try {
    const parsed = JSON.parse(raw) as Partial<AutosaveEnvelope> & Partial<ProjectFile>;
    if (parsed.kind === "qovr-autosave" && typeof parsed.project === "string") {
      return {
        project: parsed.project,
        filePath: typeof parsed.filePath === "string" ? parsed.filePath : null,
        dirty: parsed.dirty !== false,
        savedAt: Number(parsed.savedAt) || Date.now(),
      };
    }
    // Tolerate a raw project file left behind by an older build.
    if (parsed.app === "qovr") {
      return { project: raw, filePath: null, dirty: true, savedAt: Date.now() };
    }
    return null;
  } catch {
    return null;
  }
}

const BROWSER_AUTOSAVE_KEY = "qovr.autosave.v1";

export async function readAutosave(): Promise<string | null> {
  if (!isTauri()) {
    try {
      return window.localStorage.getItem(BROWSER_AUTOSAVE_KEY);
    } catch {
      return null;
    }
  }
  try {
    return await invoke<string | null>("read_autosave");
  } catch {
    return null;
  }
}

export async function writeAutosave(contents: string): Promise<void> {
  if (!isTauri()) {
    try {
      window.localStorage.setItem(BROWSER_AUTOSAVE_KEY, contents);
    } catch {
      // Quota/unavailable storage is not fatal.
    }
    return;
  }
  await invoke("write_autosave", { contents });
}

export async function clearAutosave(): Promise<void> {
  if (!isTauri()) {
    try {
      window.localStorage.removeItem(BROWSER_AUTOSAVE_KEY);
    } catch {
      // ignore
    }
    return;
  }
  try {
    await invoke("clear_autosave");
  } catch {
    // ignore
  }
}
