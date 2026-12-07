# Cutline — Architecture

Status: draft v0.1 · Scope: Windows 11 first · Related: [data-model](data-model.md), [plugin-api](plugin-api.md), [decisions](decisions.md), [roadmap](roadmap.md)

## 1. Goals

1. **Interactive at 60 fps** on a 6-core CPU / GTX 1050 Ti class machine while editing 1080p proxies.
2. **Frame-accurate, deterministic export** that matches the preview (within compression noise).
3. **Local-first**: no account, no upload, no telemetry unless explicitly opted in.
4. **Extensible**: effects and panels are plugins, not forks.
5. **Recoverable**: autosave + journal so a crash never costs more than seconds.

## 2. Constraints

- Windows 11 Home, i5-9400F (6C/6T), GTX 1050 Ti (4 GB, Pascal: NVENC H.264/HEVC, no AV1 encode), 48 GB free disk.
- WebView2 158 (Chromium-based): WebCodecs and WebGPU available.
- No Rust/MSVC toolchain yet — Phase 0 installs it.
- Windows-first. macOS/Linux are a later, separate evaluation (WebKitGTK/WKWebView gaps make the preview strategy platform-specific).

## 3. System map

```
┌────────────────────────────── WebView2 (React + TS) ──────────────────────────────┐
│  Shell UI: media bin · timeline · viewer · inspector · plugin panels              │
│                                                                                   │
│  Document store (authoritative) ──► command bus ──► undo/redo (Immer patches)      │
│                                                                                   │
│  Preview:  WebCodecs decoders ──► frame pool ──► WebGPU compositor ──► <canvas>    │
│  Audio:    WebAudio graph + AudioWorklet ◄── PCM ring buffer ◄── Rust decode       │
│  Plugins:  sandboxed iframes (panels/commands) · WASM workers · WGSL effects       │
└───────────────▲──────────────────────────────────────────────┬────────────────────┘
                │ Tauri IPC: invoke(command) / events(progress,  │ render-graph snapshot
                │ log, done, error) / cancellation                │ (JSON)
┌───────────────┴──────────────────────────────────────────────▼────────────────────┐
│                                  Rust core                                         │
│  job queue (priority + cancel)   project I/O + migrations   settings              │
│  media: probe · proxy · waveform · thumbnails · scene detect                       │
│  export: decode (FFmpeg pipe) → wgpu composite → encode (FFmpeg pipe)              │
│  audio: sample-accurate mixdown · resample (rubato)                                │
│  captions: whisper.cpp bridge · silence/VAD analysis                               │
│  plugins: wasmtime runtime · WGSL validation (naga)                                │
└───────┬──────────────────────┬──────────────────────┬──────────────────────────────┘
        │                      │                      │
   ffmpeg.exe (LGPL)     whisper-cli.exe        cache/ (proxies, peaks,
   sidecar, JSON I/O     optional, downloaded   thumbs, autosave, logs)
```

### Responsibility split

| Concern | Owner | Rationale |
|---|---|---|
| Project document, undo | TS | Interactive edits must not cross IPC |
| Render-graph construction | TS | Single source of truth for what to draw |
| Preview decode/composite | TS (WebCodecs/WebGPU) | Realtime, no IPC frame copies |
| Export decode/composite/encode | Rust | Throughput, determinism, crash isolation |
| Media analysis | Rust + FFmpeg | Batch work, must survive UI reloads |
| Audio mixdown | Rust | Sample accuracy, same code for export |
| Plugin execution | Rust host + WebView sandbox | Capability control |

## 4. Process and threading model

- **Main process (Rust)**: window, IPC, job queue, project file I/O. No long CPU work on the main thread.
- **Job workers**: `tokio` tasks with a bounded semaphore (`min(4, cores-1)`) for CPU-bound media jobs; FFmpeg and whisper are child processes.
- **WebView renderer**: UI thread + Web Workers. Decoding and compositing happen off the UI thread (`VideoDecoder` callbacks → `createImageBitmap`/`VideoFrame` → GPU queue). Timeline redraw uses `requestAnimationFrame`, never layout thrash.
- **Cancellation**: every job takes a `CancellationToken`; child processes get killed on cancel. Export and proxy jobs are pausable between frames.
- **Crash isolation**: a panicking media job must not take down the app — jobs run in `spawn_blocking`/child processes and report errors as values.

## 5. Document authority and the render graph

The TypeScript document store is authoritative. Rust never mutates the document; it receives a **render graph snapshot**:

```
Document (TS) ──buildRenderGraph()──► RenderGraph (versioned JSON) ──► Rust export
                                      └────────────────────────────► TS preview (in-memory)
```

Why TS-authoritative:

- Dragging a clip must update at pointer speed; round-tripping every edit through IPC adds jitter and complicates undo.
- Undo/redo via Immer patches is compact and easy to persist.
- Project files stay diffable.

The cost is **two evaluators** (TS preview, Rust export). Mitigations, in order of importance:

1. **Shared shaders**: all GPU effects are WGSL, run through WebGPU in preview and `wgpu` in export. No GLSL/HLSL forks.
2. **Specified evaluation**: keyframe interpolation, transitions, speed mapping, and text layout are written as a spec with golden vectors; both implementations must pass the same test vectors.
3. **Conformance renders**: a fixed test project is rendered at N timestamps by both paths; compare PSNR/SSIM. CI runs the CPU-only subset; local CI runs the GPU set.
4. **Versioned IR**: bump `RenderGraph.version` on breaking changes; export refuses unknown versions instead of guessing.

Accepted residual risk: text shaping and color rounding may differ slightly; document tolerances (PSNR ≥ 42 dB for SDR 8-bit).

## 6. Preview pipeline

### 6.1 Decode

- One `VideoDecoder` per *active* clip, plus a small pool. Never one per asset in the bin.
- Sources: proxy files by default (540p/720p, short GOP), original media when "use proxies" is off.
- Seek strategy: nearest keyframe index → decode forward to target → cache the GOP. Proxy keyframe interval ≤ 0.5 s bounds the work.
- Frame discipline: `VideoFrame.close()` in `finally`; pool caps at `~2 s × active clips` to avoid GPU memory spikes (4 GB VRAM).
- Unsupported codec in WebCodecs (e.g., some HEVC/AV1 profiles): fall back to the Rust "still frame" renderer at ~10–15 fps for scrubbing, and force proxy generation for playback.

### 6.2 Compositing

- WebGPU render pass per output frame, one pipeline per effect type (cached by shader hash).
- Layer order: background → video tracks bottom-up → overlays → captions → safe-area guides (guides not exported).
- Per layer: source texture → effect chain (ping-pong targets) → transform (position/scale/rotation/anchor) → opacity → transition mix with the neighboring clip.
- Color: decode to `rgba8unorm` or `rgba16float` working space; convert Rec.709 YUV→RGB in shader; blend in linear light; output sRGB. No HDR in v1.
- Text: rasterize at output resolution with `Canvas2D` into a texture, cache by (content, style, size); later upgrade to SDF for smooth scaling.

### 6.3 Clock and sync

- **Master clock is audio** (`AudioContext.currentTime` mapped to timeline time). Video presentation targets the nearest vsync to the audio time; drop or repeat frames rather than drift.
- When audio is muted/absent, use `performance.now()` with a monotonic timeline clock.
- Scrubbing: rAF-throttled, half-resolution, nearest decoded frame; skip effects that cost > 4 ms (configurable "scrub quality").
- Playback start: pre-roll 200 ms (decode + upload) before the clock starts, to avoid a first-frame stall.

### 6.4 Caches

| Cache | Contents | Budget |
|---|---|---|
| GOP cache | Decoded frames around playhead | ~1.5 s × active clips |
| Texture cache | Uploaded `GPUTexture` per frame | ~0.5 s × active clips |
| Text cache | Rasterized titles | 64 MB LRU |
| Thumbnails | Hover preview sprites | 256 MB LRU |
| Waveforms | Min/max/RMS peaks | 64 MB LRU |

## 7. Export pipeline

Frame-accurate path (always used; no "fast path" divergence in v1):

1. **Snapshot**: TS builds `RenderGraph`, sends JSON + output preset to Rust.
2. **Plan**: Rust resolves clip ranges, spawns one FFmpeg decode process per *clip segment* (not per asset), seeks with `-ss` before `-i`, and reads raw frames:
   - `-f rawvideo -pix_fmt yuv420p` (3.1 MB/frame at 1080p) — convert YUV→RGB on GPU, not CPU.
   - `-fps_mode passthrough` for CFR sources; VFR is conformed to project fps at import (see §8) so export math stays exact.
3. **Composite**: `wgpu` offscreen render target per frame, same shader set as preview; read back as `yuv420p` (or `nv12`) for the encoder.
4. **Encode**: pipe raw frames into FFmpeg:
   - `-f rawvideo -pix_fmt yuv420p -s WxH -r fps -i pipe:0`
   - Encoder choice: `h264_nvenc` → `h264_qsv` → `h264_amf` → `h264_mf` → `libopenh264` → VP9 (`libvpx-vp9`, WebM). Auto-detect once, cache capability.
   - Hardware encode is preferred for speed; quality presets map to CQ/bitrate ladders.
5. **Audio**: Rust mixdown (see §9) → `-f f32le -ar 48000 -ac 2` pipe → native `aac` (LGPL) or `libopus`; mux in the same FFmpeg process as video when possible.
6. **Mux/verify**: write to a temp file, fsync, rename on success. On failure, keep the partial file and log the last good frame for debugging.
7. **Progress**: frames rendered / total, fps, ETA; cancel kills children and deletes temp.

Optimizations that do **not** change output: identity-effect elision, single-layer passthrough when no transform/transition applies, multiple decode processes on separate cores, GPU async readback.

### 7.1 Determinism rules

- No wall-clock time, no random seeds except explicit effect seeds, no frame-rate-dependent math.
- Audio and video evaluated at exact rational timestamps.
- Same input + same version = same frames (bit-exact before encoder, PSNR-stable after).

## 8. Import, proxy, and analysis pipeline

On import, for each asset (jobs run in background, import returns immediately):

1. **Probe** (`ffprobe -show_streams -show_format -of json`): codec, profile, pix_fmt, rotation, color tags, VFR flag, duration, audio layout.
2. **Hash**: streaming SHA-256 → asset identity; enables relink and duplicate detection.
3. **Conform** (v1): VFR sources normalized to project fps via FFmpeg `fps` filter into the proxy; original untouched. Record that conformance happened so export uses the same conformed timing.
4. **Proxy**: H.264 540p/720p, keyframe ≤ 0.5 s, AAC 192 kbps audio, faststart. Encoder auto-detected as in §7.
5. **Waveform**: decode audio → f32 → min/max/RMS at 100 Hz, 10 Hz, 1 Hz; binary peaks file per asset.
6. **Thumbnails**: 1 fps sprite sheet (e.g., 160×90 tiles, 10×10 grid) + filmstrip strips on demand.
7. **Scene hints**: FFmpeg `select='gt(scene,0.3)'` timestamps → "split at scenes" command (never auto-applied).

Job priorities: interactive requests (waveform for visible clip) > thumbnails > proxies > background analysis. Export pauses analysis but not itself.

**Disk policy**: cache root configurable; show usage; auto-evict proxies older than N days; never delete source media.

## 9. Audio architecture

### 9.1 Preview

- `AudioContext` at project sample rate (48 kHz default).
- Per-track `GainNode` → master `DynamicsCompressorNode` (limiter) → destination; per-clip gain/fades applied in the worklet or via `AudioParam` automation scheduled at exact times.
- PCM source: `AudioWorklet` pulls from a `SharedArrayBuffer` ring buffer filled by Rust decoders. Requires cross-origin isolation; Tauri's custom protocol sets COOP/COEP. Fallback for short projects (< 10 min): decode whole clips to `AudioBuffer` and use `AudioBufferSourceNode`.
- Speed changes: v1 uses **varispeed** (pitch follows speed) in both preview and export, so they match. "Preserve pitch" is a later feature using `rubato`/SoundTouch with a shared implementation.
- Latency: measure output latency, offset video presentation accordingly; expose a manual A/V offset (ms) for stubborn drivers.

### 9.2 Export

- Decode source audio (not proxy) → f32 → resample to 48 kHz (`rubato`) → apply speed map, gain, fades, track mute/solo, ducking → sum → limiter → interleaved stereo.
- Sample-accurate scheduling: every clip boundary is snapped to samples; accumulation uses integer sample counts, not float seconds.
- Conformance test: compare preview vs export mixdown RMS per second; tolerance ±0.1 dB.

## 10. Captions and silence

- **Transcription**: `whisper-cli` sidecar with a downloaded ggml model (base/small by default). Word-level timestamps via `--max-len 1 --split-on-word`.
- **Transcript model**: segments → words with `{start, end, text, confidence}`; editable in a caption panel; edits never re-run ASR.
- **Caption rendering**: one caption track = one styled text layer; burn-in through the same compositor as titles (preview and export), or export SRT/VTT sidecar.
- **Silence removal**: analyze RMS envelope + optional VAD (Silero via ONNX later); propose cuts for gaps > threshold with configurable padding; show a preview diff; apply as a single undoable command.
- **Privacy**: models are downloaded only on explicit action; audio never leaves the machine.

## 11. Plugins (summary)

Three runtimes, one manifest, capabilities enforced by the host:

- **GPU effects** — WGSL fragment/pass pipeline; runs in preview and export via the shared shader set.
- **CPU effects** — WASM modules with a fixed frame ABI, fuel/memory limits, no syscalls.
- **Panels/commands** — sandboxed iframes with a typed RPC API; no direct DOM, fs, or network.

Details: [plugin-api.md](plugin-api.md).

## 12. Persistence and recovery

Project is a folder:

```
MyProject.cutline/
  project.json          # schemaVersion + document
  project.json.bak      # previous good version
  autosave/             # rolling snapshots (last 20)
  cache/
    proxies/ waveforms/ thumbs/ scene/
  logs/
```

- Atomic writes: write `project.json.tmp`, fsync, rename; keep `.bak`.
- Autosave: debounce 10 s after last edit, plus every 60 s during playback; snapshot rotation.
- Recovery: on open, if `project.json` is invalid, offer the newest autosave and show a diff summary.
- Media: relative paths preferred; absolute allowed with a "linked" badge; relink by hash if moved.
- Migrations: `schemaVersion` integer, sequential pure functions, tested with fixture files.

## 13. IPC and job system

- UI → Rust: `invoke` for **jobs only** (`media.import`, `media.proxy`, `export.start`, `captions.transcribe`, `project.save`, `plugins.install`).
- Rust → UI: events `job.progress`, `job.log`, `job.done`, `job.error`, `plugin.event`; payloads are small JSON.
- No frames over IPC. Preview frames never leave the WebView; export frames never enter it.
- Job IDs are UUIDv7; results are written to disk and referenced by path (avoids large JSON).
- Backpressure: bounded event channel; progress coalesced to ~10 Hz.

## 14. Performance budgets

| Metric | Target |
|---|---|
| App startup (cold) | < 2.0 s to usable shell |
| Timeline UI | 60 fps at 500 clips; input latency < 50 ms |
| Preview | 1080p30 proxy playback, < 1% dropped frames on target machine |
| Seek latency | < 120 ms to first correct frame (proxy) |
| Export | ≥ 1.0× realtime 1080p30 H.264 on GTX 1050 Ti (NVENC) |
| Import | probe < 300 ms; proxy ≈ 0.5–1.0× realtime |
| Memory | < 1.5 GB RSS, 30-min timeline, 3 active video tracks |
| Project save | < 100 ms for 1,000 clips |

## 15. Security and privacy

- CSP: no remote scripts; all UI assets bundled. Plugin iframes get `sandbox="allow-scripts"` only.
- File access only through scoped dialogs + an allowlist of project/cache roots; no ambient `fs` in plugins.
- Sidecars are fixed binaries with hashed paths; never execute user-supplied executables.
- No network by default. Caption model downloads and update checks are explicit, consent-gated.
- Update artifacts signed; verify before apply.
- Logs are local and redact home paths; crash reports opt-in.

## 16. Testing strategy

| Level | What | Tooling |
|---|---|---|
| Unit | time math, keyframe eval, command invariants, migrations | Vitest, `cargo test` |
| Property | random trim/move/split sequences keep invariants | fast-check, proptest |
| Conformance | preview vs export frames (PSNR/SSIM) | wgpu test harness + golden images |
| Audio | mixdown RMS vs reference | `cargo test` + fixture WAVs |
| Perf | timeline render, decode throughput, export fps | Criterion, Playwright traces |
| UI | core flows (import→trim→caption→export) | Playwright |
| Fuzz | project JSON parser | cargo-fuzz |
| Manual | codec/container matrix, VFR phone footage, rotation, 4K | checklist per release |

CI runs on Windows: lint, unit, property, CPU conformance. GPU conformance runs locally/nightly (WARP fallback with tolerant thresholds).

## 17. Build, packaging, updates

- Tauri v2 bundling → NSIS installer + portable zip; sidecars via `externalBin`.
- FFmpeg/whisper are **not** committed; a fetch script pins versions + SHA-256.
- Auto-update via Tauri updater with signed manifests; staged rollout flag.
- Crash reporting: local dump + opt-in upload later; no Sentry dependency in v1.
- Versioning: app semver; project `schemaVersion` independent; plugin `apiVersion` independent.

## 18. Platform strategy

- **Windows**: primary; WebView2 + WebCodecs + WebGPU verified.
- **macOS**: WebKit lacks full WebCodecs/WebGPU parity; likely needs a native preview path (wgpu in a child surface) or Electron. Evaluate after v1.
- **Linux**: WebKitGTK is not viable for this preview design; Electron or native GTK shell is the realistic path. Out of scope for v1.

## 19. Open questions

1. Is WebGPU stable enough in WebView2 158 on Pascal across driver versions? Phase 0 spike decides (fallback: WebGL2 preview, GPU effects disabled).
2. Can `SharedArrayBuffer` be enabled reliably for the audio worklet under Tauri's custom protocol? Fallback: `AudioBuffer` for short projects, MessagePort streaming otherwise.
3. Hardware encoder availability matrix (NVENC on 1050 Ti confirmed; QSV/AMF detection).
4. Text rendering parity between Canvas2D (preview) and Rust text raster (export) — may need to rasterize text in the WebView and pass textures to export.
5. Proxy storage for long footage: default 540p vs 720p; user-facing quota.
6. Whether to ship a bundled Whisper model or always download on demand.
