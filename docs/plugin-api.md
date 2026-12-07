# Cutline — Plugin API

Status: draft v0.1 · Related: [architecture](architecture.md), [data-model](data-model.md)

## 1. Goals

- Let third parties add **effects, panels, commands, and export destinations** without forking the app or touching native code.
- Keep the host safe: plugins get **capabilities**, not ambient filesystem/network/process access.
- Keep output deterministic: the same plugin + params must render the same frames in preview and export.
- Stay language-agnostic where practical: WGSL for pixels, WASM for CPU logic, TS/JS for UI.

Non-goals for v1: native DLL plugins, remote plugin marketplaces, plugins that replace core editing behavior.

## 2. Package layout

```
my-plugin/
  plugin.json
  dist/
    index.js          # UI/command entry (if any)
    effect.wgsl       # GPU effect (if any)
    effect.wasm       # CPU effect (if any)
  assets/
  README.md
  LICENSE
```

Installed under `%APPDATA%/Cutline/plugins/<id>/`. Dev mode can load from an arbitrary folder with hot reload.

## 3. Manifest

```json
{
  "id": "com.example.vignette",
  "name": "Vignette",
  "version": "1.0.0",
  "apiVersion": "0.1",
  "author": "Example",
  "description": "Soft optical vignette with adjustable falloff.",
  "license": "MIT",
  "type": ["gpu-effect"],
  "entry": { "gpu": "dist/effect.wgsl" },
  "capabilities": [],
  "params": {
    "amount":   { "type": "number",  "default": 0.5, "min": 0, "max": 1, "step": 0.01 },
    "radius":   { "type": "number",  "default": 0.7, "min": 0, "max": 1, "step": 0.01 },
    "softness": { "type": "number",  "default": 0.4, "min": 0, "max": 1, "step": 0.01 },
    "color":    { "type": "color",   "default": [0, 0, 0, 1] }
  },
  "passes": 1
}
```

Required fields: `id` (reverse-DNS), `name`, `version`, `apiVersion`, `type`, `entry`.
Semver is enforced; `apiVersion` is the host contract major.minor.

## 4. Capabilities

Declared in the manifest, granted on install with a plain-language prompt.

| Capability | Grants | Notes |
|---|---|---|
| `project.read` | Read-only project snapshot + selected clip metadata | No media bytes |
| `project.write` | Apply commands (e.g., add markers, effects) | Undoable like user edits |
| `media.read` | Read decoded frames/audio of specified clips | Host-mediated, per-call |
| `filesystem.read:<scope>` | Read files under a user-chosen folder | Scope pinned at grant time |
| `filesystem.write:<scope>` | Write inside project/export folder | Never outside |
| `network` | `fetch` to declared hosts | Off by default, per-host allowlist |
| `ui.panel` | Render a panel in the sidebar/tab area | Sandboxed iframe |
| `export.target` | Register an export destination | Receives encoded stream via host |
| `captions.provider` | Supply caption cues | Input to the caption track |

No capability implies another. No plugin can spawn processes, load native libraries, or access the host DOM.

## 5. Runtime A — GPU effects (WGSL)

Preferred for pixel work: runs on the GPU in preview and export, no copies to CPU.

Contract:

- One or more full-screen passes; each pass reads `texture_2d<f32>` + sampler, writes to an offscreen target.
- Bind group 0 is host-provided and stable:

```wgsl
struct Params {
  resolution: vec2<f32>,
  time: f32,
  progress: f32,          // 0..1 within the clip
  p0: vec4<f32>,          // packed user params, in manifest order
  p1: vec4<f32>,
  p2: vec4<f32>,
  p3: vec4<f32>,
};
@group(0) @binding(0) var<uniform> u: Params;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

@fragment
fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  let c = textureSample(src, samp, uv).rgb;
  let d = distance(uv, vec2<f32>(0.5));
  let v = smoothstep(u.p0.y, u.p0.y - u.p0.z, d) * u.p0.x;
  return vec4<f32>(mix(c, u.p1.rgb, v), 1.0);
}
```

- Params are packed by the host in manifest order into `p0..p3` (max 16 floats). Colors are linear RGB.
- Multi-pass effects list passes in the manifest; the host ping-pongs targets.
- WGSL is validated at install (`naga`); compile errors reject the plugin.
- Sampling: clamp-to-edge, linear; coordinates are top-left origin, 0..1.
- Determinism: `time` is timeline time, not wall clock; no random unless `seed` is declared.

## 6. Runtime B — CPU effects (WASM)

For algorithms that are awkward on the GPU (histograms, LUT building, OCR-adjacent work).

ABI (module exports):

```wat
;; required
(func (export "alloc") (param i32) (result i32))       ;; bytes -> ptr
(func (export "free")  (param i32) (param i32))
(func (export "process")
  (param $ptr i32) (param $w i32) (param $h i32) (param $stride i32)
  (param $params i32) (param $paramsLen i32) (result i32)) ;; 0 = ok
(func (export "abi_version") (result i32))                ;; 1
```

- Frame format: tightly packed RGBA8, sRGB, `stride = w * 4`.
- `params` is UTF-8 JSON matching the manifest schema.
- Limits: 256 MB linear memory, 50 ms CPU per 1080p frame (host aborts with an error, plugin disabled after 3 violations).
- No imports besides `env.log(level, ptr, len)`; no WASI, no threads in v1.
- Runs on a worker thread pool; results are copied back to GPU for compositing.

## 7. Runtime C — Panels and commands (sandboxed iframe)

- Rendered in an iframe with `sandbox="allow-scripts"`, a unique origin, and a strict CSP. No `allow-same-origin`, no top navigation, no popups.
- Host ↔ plugin over `MessageChannel` with a typed, versioned RPC:

```ts
// Host-provided global inside the sandbox
cutline.ready.then(async (api) => {
  const clip = await api.selection.getActiveClip();
  api.panels.setTitle('Waveform Color');
  api.commands.register('waveformColor.apply', async () => {
    await api.commands.execute({
      t: 'effect/add', clipId: clip.id,
      effect: { type: 'com.example.waveform-color', params: { hue: { value: 0.6 } } }
    });
  });
  api.events.on('selection.change', (sel) => redraw(sel));
});
```

API surface (v0.1): `selection`, `project.getSnapshot` (capability-gated), `commands.execute`, `panels.*`, `events.on`, `ui.toast`, `storage.get/set` (plugin-scoped KV, 1 MB), `log`.
No direct `window.parent` access, no `fetch` unless `network` is granted (host proxies it).

## 8. Other plugin types (post-1.0 unless noted)

| Type | Runtime | Notes |
|---|---|---|
| `export-target` | WASM | Host hands encoded bytes + metadata; destination writes via granted scope |
| `captions.provider` | WASM or sidecar | Must return cues with word timings |
| `media-import` | Wasm | Custom demux/normalize step before probe |
| `theme` | JSON/CSS tokens | Colors, radii, density; no scripts |

## 9. Lifecycle

1. **Install**: user picks a folder/zip → manifest validated → signature checked if present → capabilities shown → files copied to plugin dir → disabled by default until "Enable".
2. **Load**: host validates API version, compiles shaders/WASM lazily (first use), registers panels/commands.
3. **Update**: semver compare; capabilities diff shown; new capabilities require re-consent.
4. **Disable/uninstall**: running jobs cancelled; project effects referencing the plugin become passthrough with a visible badge (never silently dropped).
5. **Dev mode**: load from path, watch files, reload on save; errors streamed to a plugin console.

Signing (optional in v1): Ed25519 signature of the package hash; unsigned plugins allowed with a warning until a marketplace exists.

## 10. Versioning and compatibility

- Host exposes `apiVersion` `major.minor`; plugins declare the range they need (`"0.1"`).
- Minor = additive; major = breaking. Host keeps the last two majors of shims.
- Effect `type` IDs are permanent; renaming requires a new ID + migration map.
- Deprecated APIs log warnings for one major cycle.

## 11. Security model

- Least privilege: capabilities granted per plugin, revocable, visible in Settings.
- No native code, no process spawn, no ambient fs/network.
- Resource quotas: WASM memory/CPU, GPU pass count (≤ 8), texture size, panel memory.
- Plugins cannot read other plugins' storage or the project file directly.
- Project files never auto-execute plugin code on open; disabled plugins are inert.
- Crash in a plugin disables it for the session and preserves the user's project.

## 12. Developer workflow

```powershell
# scaffold (planned CLI)
pnpm create cutline-plugin my-effect --type gpu-effect
pnpm --dir my-effect dev        # links into the running app, hot reload
pnpm --dir my-effect test       # golden-image tests against the host harness
pnpm --dir my-effect pack       # zip + manifest hash (+ signature)
```

- SDK: `@cutline/plugin-sdk` (types, RPC client, param helpers), `@cutline/plugin-test` (headless wgpu renderer + golden images).
- Example plugins shipped in-repo: `vignette` (GPU), `waveform-color` (panel), `silence-cutter` (command + project.write).
- Docs include a 10-minute tutorial and the full effect param reference.

## 13. Rollout

| Phase | Scope |
|---|---|
| P5a | Local install, GPU + CPU effect runtimes, param UI, validation |
| P5b | Panels/commands, capabilities, storage, dev hot reload |
| P5c | Export targets, signing, example gallery, SDK docs |
