# Cutline — Decision Log (ADRs)

Format: context → decision → consequences. Status: accepted unless noted.

---

## ADR-001 — Tauri 2 instead of Electron

**Context**: Need a desktop shell with GPU preview, native media jobs, small footprint, and a plugin sandbox.

**Decision**: Tauri 2 + WebView2 + Rust core.

**Consequences**
- + ~10–20 MB shell, low idle RAM, native Rust for media/export, strong sandboxing for jobs.
- + WebView2 is already installed and evergreen; WebCodecs/WebGPU available.
- − Rust + MSVC toolchain required; Rust learning curve.
- − WebView2 ties the app to Windows (mac/Linux need a different shell/preview strategy).
- − Debugging spans JS and Rust; needs good IPC tracing.

---

## ADR-002 — TypeScript-authoritative document, Rust as render service

**Context**: Editing interactions must be instant; export must be deterministic and fast. Who owns truth?

**Decision**: The React/TS store owns the project document; Rust receives immutable render-graph snapshots for heavy jobs. Rust never mutates the document.

**Consequences**
- + Pointer-speed edits, simple undo/redo (Immer patches), easy autosave.
- + Rust jobs are stateless and retryable.
- − Two evaluators (TS preview, Rust export) → divergence risk.
- Mitigation: shared WGSL, spec'd interpolation with golden vectors, conformance renders, versioned IR.

---

## ADR-003 — WebCodecs + WebGPU for preview

**Context**: Options were native preview compositing streamed to the window, or in-WebView decoding/compositing.

**Decision**: Decode with WebCodecs and composite with WebGPU inside WebView2; WebGL2 fallback; native still-frame fallback for unsupported codecs.

**Consequences**
- + No per-frame IPC, no native window embedding, UI and preview share timing.
- + Same WGSL shaders as export.
- − Depends on WebView2 codec/driver behavior; HEVC/AV1 gaps.
- − SharedArrayBuffer/COOP/COEP needed for the audio ring buffer; fallback required.
- − GPU memory pressure on 4 GB cards → strict frame pools and `VideoFrame.close()` discipline.

*Status: provisional until P0 Spike 1 passes.*

---

## ADR-004 — FFmpeg as a sidecar process, not linked libav

**Context**: Linking FFmpeg means shipping dev headers, C ABI pain, LGPL static-link questions, and a crash takes down the app.

**Decision**: Bundle an LGPL FFmpeg build as an external binary; communicate via CLI args + raw pipes, JSON logs.

**Consequences**
- + Clean license boundary (separate program, mere aggregation), easy updates, crash isolation.
- + No build-time FFmpeg dependency for contributors.
- − Process spawn latency (~50–200 ms) per job; must pool/keep processes alive for export.
- − Raw frame bandwidth over pipes (yuv420p at 1080p ≈ 3.1 MB/frame).
- Mitigation: decode YUV and convert on GPU; long-lived decode processes per clip segment; batch jobs.

---

## ADR-005 — One render-graph IR, two evaluators, conformance tests

**Context**: ADR-002 creates a real risk that preview and export look different.

**Decision**: Freeze a versioned `RenderGraph`; implement evaluation twice (TS + Rust) against one spec; test with golden frames and PSNR thresholds in CI.

**Consequences**
- + Preview/export parity is measurable, not aspirational.
- + IR doubles as a plugin ABI for effects.
- − Duplicate work for every effect/transition/easing change.
- − CI needs GPU or tolerant software rendering (WARP).

---

## ADR-006 — Rational time everywhere

**Context**: 29.97/23.976 fps and 44.1 kHz audio make float seconds drift.

**Decision**: `{n,d}` rationals, normalized, integers only; frame snapping at edit boundaries; single rounding step at sample boundaries.

**Consequences**
- + Exact frame/sample math, deterministic export, no cumulative drift over hours.
- − Slightly more code; cross-multiplication overflow care (JS 2^53, Rust i64/i128).
- − Every serialization boundary must normalize and validate.

---

## ADR-007 — Project = folder with pretty JSON (not SQLite/protobuf)

**Context**: Projects are edited constantly, autosaved, and ideally diffable/recoverable.

**Decision**: `.cutline/` folder with `project.json`, `.bak`, `autosave/`, and a `cache/` subtree; zip variant for sharing.

**Consequences**
- + Human-readable, diffable, easy recovery, trivial fixtures for tests.
- + Cache can be deleted independently of the project.
- − Large JSON for huge projects; mitigate with atomic writes, debounced saves, eventual binary sidecar if needed.
- − No transactional multi-file updates; mitigate with rename-based atomicity and validation.

---

## ADR-008 — WGSL as the effect language

**Context**: Effects must run identically in preview (WebGPU) and export (wgpu), and be authorable by third parties.

**Decision**: Effects are WGSL passes with a fixed uniform/texture contract, validated by naga, packed params from a JSON schema.

**Consequences**
- + One shader, two runtimes; safe (no arbitrary code); auto-generated param UI.
- + Portable to future Metal/Vulkan backends via wgpu.
- − WGSL expressiveness < HLSL/GLSL ecosystem; no compute-heavy effects in v1.
- − WebGL2 fallback can't run WGSL effects (feature gap on old GPUs).

---

## ADR-009 — WASM (wasmtime) for CPU plugins

**Context**: Some effects/commands need real code, but native DLLs are a security and stability hazard.

**Decision**: WASM modules with a fixed frame ABI, memory/fuel quotas, no WASI, no threads in v1.

**Consequences**
- + Sandboxed, deterministic, language-agnostic (Rust/C/C++/Zig via WASM).
- + Crash/timeout isolation.
- − Slower than native SIMD for heavy pixel math; bridge copies.
- − ABI versioning burden; limited debugging for plugin authors.

---

## ADR-010 — whisper.cpp sidecar for captions

**Context**: Captions are the key CapCut differentiator; cloud ASR contradicts local-first.

**Decision**: `whisper-cli` with downloaded ggml models; word-level timestamps; transcript stored in the project.

**Consequences**
- + Offline, MIT-licensed, CPU-friendly (base model on 6 cores), no per-minute cost.
- − Model download UX and disk usage; slower than GPU/cloud for long media.
- − Word timing quality varies by language/model; editing UI is mandatory.
- Future: optional GPU build and VAD (Silero) for silence detection.

---

## ADR-011 — Hardware-first encoding, LGPL FFmpeg boundary

**Context**: Users expect H.264/AAC MP4; bundling GPL x264 creates licensing obligations; software x264 is slower.

**Decision**: Prefer NVENC → QSV → AMF → Media Foundation → libopenh264, with VP9/Opus as a clean fallback. Do not bundle GPL components by default. Offer a "bring your own FFmpeg" path for power users.

**Consequences**
- + Fast exports on the reference GTX 1050 Ti; simpler distribution.
- + Avoids GPL contamination of the app binary.
- − Hardware encoder quality/availability varies; need capability detection and fallbacks.
- − H.264/AAC patent licensing remains a business decision; document it and revisit before paid distribution.

---

## ADR-012 — Local-first, no telemetry by default

**Context**: "Free" editors often monetize telemetry/cloud; this project's pitch is trust.

**Decision**: No network calls unless the user explicitly triggers them (caption model download, update check, optional crash report).

**Consequences**
- + Clear privacy story; works offline.
- − No automatic crash/usage data; QA relies on opt-in reports and manual testing.
- − Update checks must be explicit and rate-limited.
