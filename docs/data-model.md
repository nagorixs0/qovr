# QOVR — Data Model

Status: draft v0.1 · Related: [architecture](architecture.md), [plugin-api](plugin-api.md)

## 1. Time

All timeline positions are **exact rationals**, never floats.

```ts
/** Normalized: d > 0, gcd(|n|, d) = 1. JSON: {"n": 1001, "d": 30000} */
type Rational = { n: number; d: number }; // JS-safe integers (<= 2^53)
```

Why rationals:

- 29.97 fps is exactly `30000/1001`; floats accumulate visible drift over an hour.
- Audio at 48 kHz is exactly `1/48000`; 44.1 kHz is `1/44100`.
- Frame snapping, sample rounding, and cross-rate trimming all stay deterministic.

Rules:

- Project fps is a rational (`30000/1001`, `30/1`, `60/1`, ...).
- Timeline times are compared/added via integer cross-multiplication; helpers live in `packages/document/time.ts`.
- A clip's timeline range must land on frame boundaries; source in/out may land on samples.
- Conversion to samples rounds half-to-even, once, at the boundary where samples are needed.
- UI displays `HH:MM:SS:FF` using the project fps; never derives time from accumulated floats.

## 2. IDs

- UUIDv7 (time-ordered) for project, assets, tracks, clips, effects, keyframes, jobs.
- Stable across save/load; used by plugins and the command log.
- Human-readable slugs are never identifiers.

## 3. Document schema (TypeScript, authoritative)

```ts
export interface Project {
  schemaVersion: 1;
  id: string;                    // uuidv7
  name: string;
  createdAt: string;             // ISO 8601
  modifiedAt: string;
  settings: ProjectSettings;
  assets: Record<string, Asset>; // keyed by id
  tracks: Track[];               // bottom-to-top paint order for video
  markers: Marker[];
  captions: CaptionTrack[];
}

export interface ProjectSettings {
  width: number;                 // e.g. 1920
  height: number;                // e.g. 1080
  fps: Rational;                 // e.g. {n:30000,d:1001}
  sampleRate: 44100 | 48000 | 96000;
  background: string;            // "#000000"
  colorSpace: 'rec709';          // SDR only in v1
  proxyMode: 'auto' | 'off' | 'always';
}

export interface Asset {
  id: string;
  kind: 'video' | 'audio' | 'image';
  path: string;                  // relative to project dir when possible
  hash: string;                  // sha256
  probe: ProbeInfo;              // codec, size, duration, rotation, fps, VFR flag...
  proxy?: { path: string; width: number; height: number; keyframeSec: number };
  waveform?: string;             // cache key
  thumbnailSheet?: string;       // cache key
}

export interface Track {
  id: string;
  kind: 'video' | 'audio' | 'caption';
  name: string;
  muted: boolean;
  locked: boolean;
  solo: boolean;
  height: number;                // px, 40..200
  clips: Clip[];                 // sorted by range.start
}

export interface Clip {
  id: string;
  assetId: string;
  range: TimeRange;              // position + duration on the timeline
  sourceIn: Rational;            // offset into the asset
  speed: Animatable<number>;     // 1.0 = normal; see §6
  effects: Effect[];
  transform: Animatable<Transform>;
  opacity: Animatable<number>;   // 0..1
  volume: Animatable<number>;    // linear gain, 0..4
  fadeIn: Rational;
  fadeOut: Rational;
  transitionIn?: Transition;     // overlaps previous clip
  transitionOut?: Transition;
}

export interface TimeRange { start: Rational; duration: Rational }

export interface Transform {
  x: number;      // normalized -1..1, 0 = center
  y: number;
  scale: number;  // 1 = fit
  rotation: number; // degrees
  anchorX: number;  // 0..1
  anchorY: number;
}

export interface Effect {
  id: string;
  type: string;                 // "builtin.blur" | plugin id
  enabled: boolean;
  params: Record<string, Animatable<ParamValue>>;
  seed?: number;                // deterministic effects only
}

export type ParamValue = number | boolean | string | [number, number, number, number];

export interface Transition {
  type: string;                 // "builtin.crossfade" | "builtin.dip" | plugin id
  duration: Rational;
  params: Record<string, ParamValue>;
  audioMode: 'crossfade' | 'cut' | 'duck';
}

export interface Keyframe<T = number> {
  time: Rational;               // relative to the clip's start
  value: T;
  interp: 'linear' | 'hold' | 'ease'; // ease = cubic-bezier(.42,0,.58,1)
}

export interface Animatable<T = number> {
  value: T;                     // used when keyframes is empty
  keyframes?: Keyframe<T>[];
}

export interface Marker { id: string; time: Rational; label: string; color: string }

export interface CaptionTrack {
  id: string;
  language: string;
  cues: CaptionCue[];
  style: CaptionStyle;
  burnIn: boolean;
}

export interface CaptionCue {
  id: string;
  start: Rational;
  end: Rational;
  text: string;
  words?: { start: Rational; end: Rational; text: string; confidence: number }[];
}
```

`ProbeInfo`, `CaptionStyle`, and effect param schemas are defined in `packages/document/schema.ts` and validated with Zod (TS) / serde (Rust) from one JSON Schema source.

## 4. Invariants

Enforced by every command, checked in dev builds, and property-tested:

1. `range.duration > 0`; `sourceIn >= 0`; source range within asset duration.
2. Clips on a track never overlap; `clips` stays sorted by start.
3. A transition only exists if the adjacent clip is long enough; otherwise it is dropped with a warning.
4. Track indices and IDs are unique; asset references resolve.
5. Speed > 0 and ≤ 16; keyframes sorted by time.
6. Caption cues are monotonic and non-overlapping.
7. All timeline values are frame-aligned after the command returns.

Overlap policy: dragging a clip into another **clips/ripples** (magnetic) or **refuses** (free mode) based on a user setting. There is no implicit crossfade; transitions are explicit objects.

## 5. Commands

Every mutation is a serializable command; the store applies it with Immer and records inverse patches.

```ts
type Command =
  | { t: 'clip/add';    trackId: string; clip: Clip }
  | { t: 'clip/remove'; trackId: string; clipId: string }
  | { t: 'clip/move';   clipId: string; trackId: string; start: Rational }
  | { t: 'clip/trim';   clipId: string; edge: 'in'|'out'; delta: Rational }
  | { t: 'clip/split';  clipId: string; at: Rational }
  | { t: 'clip/rippleDelete'; clipId: string }
  | { t: 'clip/setSpeed'; clipId: string; speed: Animatable<number> }
  | { t: 'effect/add' | 'effect/remove' | 'effect/update'; ... }
  | { t: 'keyframe/add' | 'keyframe/remove' | 'keyframe/move'; ... }
  | { t: 'transition/set'; clipId: string; side: 'in'|'out'; transition: Transition | null }
  | { t: 'track/add' | 'track/remove' | 'track/update'; ... }
  | { t: 'caption/update'; cueId: string; patch: Partial<CaptionCue> }
  | { t: 'marker/add' | 'marker/remove'; ... }
  | { t: 'project/updateSettings'; patch: Partial<ProjectSettings> };
```

- Drag gestures emit **preview state** locally, then one command on pointer-up (with coalesced undo).
- Each command has `apply(doc) -> doc` and `invert(doc) -> Command[]` (or relies on Immer patches).
- The command log is not persisted in v1 (project snapshots are); it is the input for future collaboration/undo-depth replay.

## 6. Keyframes and speed

- Property evaluation at time `t`: binary search the keyframe list; `hold` returns the left value; `linear` and `ease` lerp/spline between neighbors; before the first keyframe use `value` (or first keyframe — choose **first keyframe** for predictability), after the last use the last.
- Speed is an `Animatable<number>` evaluated in **source time**. Mapping:
  - `source(t) = sourceIn + ∫ speed(τ)dτ` from clip start to `t`.
  - Piecewise-linear speed is integrated exactly; ease uses a fixed-step integration (1 ms) with the same table in TS and Rust.
- v1 speed is constant per clip (`speed.value`, no keyframes) but the model is ramps-ready. UI exposes ramps in Phase 4.
- Audio: varispeed (pitch follows speed). Preserve-pitch is post-v1; when added, it must use the same time-stretch algorithm in preview and export.

## 7. Render graph (export + conformance IR)

Built from the document at export time; versioned independently.

```ts
export interface RenderGraph {
  version: 1;
  width: number; height: number;
  fps: Rational;
  duration: Rational;
  background: string;
  layers: RenderLayer[];      // back-to-front
  audio: AudioGraph;
}

export interface RenderLayer {
  kind: 'video' | 'text' | 'caption';
  clipId: string;
  asset?: { path: string; sourceIn: Rational; duration: Rational; speed: Animatable<number> };
  effects: RenderEffect[];    // resolved, plugin shaders referenced by hash
  transform: Animatable<Transform>;
  opacity: Animatable<number>;
  transition?: { type: string; progressAt: (t: Rational) => number };
}

export interface AudioGraph {
  sampleRate: number;
  tracks: {
    mute: boolean; solo: boolean;
    clips: {
      path: string; range: TimeRange; sourceIn: Rational;
      speed: Animatable<number>; volume: Animatable<number>;
      fadeIn: Rational; fadeOut: Rational;
    }[];
  }[];
}
```

Rust validates: paths exist and are inside allowed roots, effect IDs resolve to known shaders, rational denominators are positive, duration sums match.

## 8. Project file

```json
{
  "schemaVersion": 1,
  "id": "0193a1b2-...",
  "name": "Demo",
  "settings": { "width": 1920, "height": 1080, "fps": { "n": 30000, "d": 1001 },
                "sampleRate": 48000, "background": "#000000",
                "colorSpace": "rec709", "proxyMode": "auto" },
  "assets": {
    "a1": { "id": "a1", "kind": "video", "path": "media/clip.mp4",
            "hash": "sha256:...", "probe": { "duration": { "n": 12345, "d": 1000 } } }
  },
  "tracks": [
    { "id": "t1", "kind": "video", "name": "V1", "muted": false, "locked": false,
      "solo": false, "height": 72, "clips": [
        { "id": "c1", "assetId": "a1",
          "range": { "start": { "n": 0, "d": 1 }, "duration": { "n": 5, "d": 1 } },
          "sourceIn": { "n": 0, "d": 1 },
          "speed": { "value": 1 },
          "effects": [], "transform": { "value": { "x": 0, "y": 0, "scale": 1,
             "rotation": 0, "anchorX": 0.5, "anchorY": 0.5 } },
          "opacity": { "value": 1 }, "volume": { "value": 1 },
          "fadeIn": { "n": 0, "d": 1 }, "fadeOut": { "n": 0, "d": 1 } }
      ] }
  ],
  "markers": [], "captions": []
}
```

Pretty-printed with stable key order for reviewable diffs. A `.qovrz` export wraps the folder in a zip for sharing.

## 9. Validation and migrations

- One JSON Schema (draft 2020-12) generated from TS types; Rust validates on export and on project load.
- Load path: validate → if `schemaVersion` < current, run migrations in order → validate again → open.
- Migrations are pure `(doc) => doc` functions with fixture tests (old file → expected new file).
- Unknown fields are preserved on load/save (forward compatibility), but unknown **effect types** render as passthrough and warn.
- Invalid project: offer newest autosave, show a field-level error report, never silently rewrite.

## 10. Undo/redo

- Store holds `{ present, past[], future[] }` where entries are Immer patch sets plus a label.
- Drags and sliders coalesce into one entry per gesture (200 ms quiet window or pointer-up).
- Undo restores exact rational time values; no recomputation.
- Depth: 200 entries or 64 MB, whichever comes first.
- Autosave never marks the document dirty; undo history survives save/open within a session only (v1).

## 11. Implemented v1 format (current build)

The build shipped so far uses a deliberately small, forward-compatible subset of the schema above so
that playback, trimming and save/load can be exercised end to end. Everything here is version `1`
and is written/read by `apps/desktop/src/lib/project.ts`.

```jsonc
{
  "app": "qovr",
  "version": 1,
  "name": "Demo",
  "savedAt": 1733673600000,
  "assets": [
    { "id": "asset-…", "name": "clip.mp4", "path": "E:\\clips\\clip.mp4",
      "duration": 123.45, "width": 1920, "height": 1080,
      "sizeBytes": 897302038, "addedAt": 1733670000000 }
  ],
  "tracks": [
    { "id": "V1", "name": "V1", "kind": "video", "muted": false, "locked": false,
      "clips": [
        { "id": "clip-…", "assetId": "asset-…", "label": "clip.mp4",
          "start": 0, "duration": 5, "inPoint": 2, "kind": "video" }
      ] }
  ],
  "look": { "saturation": 0.12, "vignette": 0.22, "grain": 0.02, "effect": true }
}
```

Differences from the aspirational schema, on purpose for now:

- **Time is `number` seconds**, not rationals. Fine until frame-exact export lands.
- **Assets store a host path**, not a relative path + hash. `online` and the playable URL are derived
  on load (`path_exists` + `convertFileSrc`), so moved sources open as *offline* instead of failing.
- **Clips store `inPoint` plus timeline `start`/`duration`.** Trimming left moves `start`, `duration`
  and `inPoint` together; trimming right only changes `duration`, clamped to the asset duration.
- **V1/A1 are linked by convention** (same `assetId`, same `start`): moving, trimming, splitting and
  deleting a clip also applies to its twin. One `<video>` per asset plays audio for the pair.
- No markers, captions, effects stack, keyframes or transitions in the file yet; those arrive with
  the effect/keyframe chunks. Unknown keys should be preserved once a real validator exists.

### Autosave envelope

Autosave is a small wrapper around the project so a restore can also recover the file path and
whether the document had unsaved edits:

```jsonc
{ "kind": "qovr-autosave", "savedAt": 1733673600000,
  "filePath": "E:\\projects\\Demo.qovr", "dirty": true,
  "project": "{ …serialized ProjectFile… }" }
```

On boot the app reads the latest autosave, hydrates it, and only restores when it contains assets or
clips. An empty autosave is treated as "no project" so a fresh launch is clean. Autosave never clears
the dirty marker; it only records it. Saving, New and Open clear it.

### Playback clock

Playback is wall-clock master: a `requestAnimationFrame` loop advances `playhead += dt * rate` and
maps timeline seconds to source seconds via `clip.inPoint + (t − clip.start)`. The `<video>` for the
topmost unmuted clip under the playhead is slaved to that clock (seek when drift exceeds 250 ms while
playing, 20 ms while paused). Gaps and offline clips render a cleared canvas. Rendering targets
(`V2`…`V1`) are chosen top-down, so the topmost track wins; per-track mute is respected in playback
and compositing.

