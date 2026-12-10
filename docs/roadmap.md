# QOVR — Roadmap

Status: draft v0.1 · Related: [architecture](architecture.md), [decisions](decisions.md)

## Assumptions

- **Solo developer**, part-time ~20 h/week (full-time equivalents in parentheses).
- Design docs (this set) are Phase 0 input, not a finished spec; details get refined per phase.
- Estimates are ±40%. They assume the Phase 0 spikes pass; if they fail, the plan changes (see risks).
- Windows-only through v1.0.

## Strategy

**Vertical slice first.** Before building breadth, prove one thin end-to-end path:

> import a clip → trim it → add a title → preview with audio → export a playable MP4.

Every phase after that deepens a slice of that path rather than adding disconnected features. Plugins and captions come after the core edit/export loop is trustworthy, because both depend on the render-graph contract being stable.

## Progress

- **P0 spike 1 (preview): done** — WebGPU preview at 1080p60 on the GTX 1050 Ti ([spike-1-preview](spike-1-preview.md)).
- **P0 spike 2 (export): done, re-scoped** — NVENC is blocked on this driver (needs NVENC API 13.1 / driver 610+; found 13.0), so the MVP ships the LGPL **OpenH264** software encoder via the FFmpeg sidecar (~5× realtime at 1080p30 here). Hardware encode stays an optimization, not a dependency.
- **P1 shell + editing: done** — import, V1/V2 + A1 timeline, trim/split/ripple delete, group move, thumbnails, waveforms, save/open/autosave/undo.
- **P1 export: MVP done** — real MP4 output with topmost-track compositing, audio mix, in/out range, presets (1080p60/1080p30/720p60/720p30/vertical), progress + ETA, cancel, overwrite-safe rename. Titles, fades and transform/keyframe parity are still open.
- **Next:** transitions and richer audio (P2), then captions/silence (P3).

## Phase overview

| Phase | Goal | Part-time | Full-time |
|---|---|---|---|
| P0 | Toolchain + feasibility spikes | 2 wks | 1 wk |
| P1 | Vertical slice: import → trim → title → export | 6 wks | 3 wks |
| P2 | Multi-track, transitions, audio mixing | 4 wks | 2 wks |
| P3 | Captions + silence removal | 4 wks | 2 wks |
| P4 | Keyframes, speed ramps, effects | 4 wks | 2 wks |
| P5 | Plugin system | 5 wks | 2.5 wks |
| P6 | Beta polish, packaging, QA | 5 wks | 2.5 wks |
| **Total** | | **~30 wks (~7 mo)** | **~15 wks (~3.5 mo)** |

Add 20% schedule buffer before announcing a date.

## P0 — Foundations and spikes (1–2 weeks)

**Deliverables**

- Install Git, rustup (MSVC), VS Build Tools; verify `cargo`, Tauri doctor.
- Scaffold: pnpm workspace + Cargo workspace + Tauri 2 app + React/Vite, CI (lint/test/build).
- Spike 1 — **Preview**: WebCodecs decode of a 1080p H.264 proxy → WebGPU composite → canvas; measure fps and seek latency on the 1050 Ti.
- Spike 2 — **Export**: FFmpeg sidecar decode (rawvideo yuv420p) → wgpu pass-through → NVENC encode; measure export speed for 10 s of 1080p30.
- Spike 3 — **Plugin**: load a trivial WGSL effect and a WASM module; confirm preview/export share the shader.
- Spike 4 — **Audio clock**: WebAudio + worklet ring buffer, or AudioBuffer fallback; verify A/V sync over 5 minutes.

**Exit criteria**

- 1080p proxy playback ≥ 30 fps with < 1% dropped frames; seek < 150 ms.
- 10 s export completes ≥ 1× realtime via NVENC.
- WebGPU + WASM + WGSL load in WebView2 158.
- Audio drift < 1 frame over 5 minutes.
- Go/no-go decision recorded for each open question in [architecture §19](architecture.md#19-open-questions).

**Kill criteria**: if WebGPU is unstable on Pascal, fall back to WebGL2 preview + CPU-effect-only plugins and re-scope; if WebCodecs can't decode the target codecs, the proxy pipeline becomes mandatory (already planned) and export stays native.

## P1 — Vertical slice (6 weeks)

- Document model v1: schema, rational time, commands, undo/redo, Zod validation.
- Project folder I/O: atomic save, autosave, recovery, settings.
- Media import: probe, hash, proxy, waveform, thumbnails, job queue with progress/cancel.
- Timeline UI: one video + one audio track, add/trim/move/split/ripple-delete, snapping, zoom, keyboard shortcuts.
- Viewer: play/pause/scrub, fit/zoom, safe margins, timecode.
- Inspector: transform, opacity, volume, fades.
- Title clip: text content/style, rendered through the compositor.
- Export: H.264/AAC MP4 preset (1080p/30), progress, cancel, temp-file safety.
- A/V sync via audio master clock.

**Exit criteria**

- Edit an imported 5-minute clip (trim, split, title, fade) and export a file that plays correctly in VLC, YouTube upload, and Windows Media Player.
- Project survives force-kill with ≤ 10 s of lost work.
- Timeline stays 60 fps with 200 clips.
- Preview and export pass the first conformance test at 3 timestamps (PSNR ≥ 42 dB).

## P2 — Multi-track, transitions, audio (4 weeks)

- Unlimited video/audio tracks; mute/solo/lock; track reordering.
- Compositing order, per-clip transform keyframes are still static here.
- Transitions: crossfade, dip-to-color, wipes (GPU); audio crossfade/duck.
- Audio: per-clip gain, fade handles, waveform display, master limiter, A/V offset calibration.
- Magnetic vs free timeline modes; ripple insert/delete across tracks.
- Proxy management UI: quota, delete, regenerate; "use proxies" toggle.
- Export presets: 1080p60, 720p, 9:16 1080×1920, audio-only.

**Exit criteria**

- 3 video tracks + 2 audio tracks play at ≥ 30 fps with proxies.
- Transition preview matches export within tolerance.
- Export with 3 tracks and audio ducking is sample-aligned (no drift at 10 minutes).

## P3 — Captions and silence (4 weeks)

- whisper.cpp sidecar integration, model manager (base/small), progress, cancel.
- Transcript panel: segments/words, edit text, timing nudge, speaker-less v1.
- Caption styles: font, size, color, outline, background, position, safe margins; burn-in toggle.
- Export SRT/VTT; burn-in parity preview/export.
- Silence detection: RMS envelope + threshold/padding UI, preview of proposed cuts, one-click ripple-delete (undoable).
- Auto-scene split (from import scene hints) as a separate command.

**Exit criteria**

- 5-minute talking-head clip: captions generated in < 2× duration on the i5-9400F (base model).
- Caption edits survive save/reopen; burn-in matches preview.
- Silence removal on a 10-minute clip proposes sane cuts, is undoable in one step.

## P4 — Keyframes, speed ramps, effects (4 weeks)

- Keyframe UI: add/remove/drag, linear/hold/ease, per-property lanes in the inspector.
- Speed: clip-level speed, then ramps with a curve editor; varispeed audio; retime UI.
- Effect stack UI: add/remove/reorder, param controls auto-generated from schema.
- Built-in effects: blur, sharpen, color (lift/gamma/gain, saturation, temperature), vignette, grain, chroma key (basic), LUT (.cube).
- Masking: rectangle/ellipse + feather (v1), animated.
- GPU effect framework hardened (multi-pass, params, validation) → ready for plugins.

**Exit criteria**

- Keyframed transform + speed ramp renders identically (within tolerance) in preview and export.
- 3 stacked effects on 1080p maintain ≥ 30 fps preview.
- Effect stack save/load round-trips; unknown effects degrade to passthrough.

## P5 — Plugin system (5 weeks)

- Manifest validation, local install/enable/disable/uninstall, capability prompts.
- GPU effect runtime (WGSL/naga validation, param packing, multi-pass).
- WASM CPU effect runtime (wasmtime, quotas, worker pool).
- Panel/command runtime (sandboxed iframe, typed RPC, storage).
- Dev mode + hot reload; `@qovr/plugin-sdk`; example plugins; tutorial docs.
- Plugin crash isolation and session disable.

**Exit criteria**

- Third-party-style example plugin installs from a zip, adds a GPU effect and a panel, survives reload.
- Malicious test plugin cannot read files, spawn processes, or access the DOM (red-team checklist).
- Plugin effect output matches between preview and export.

## P6 — Beta polish (5 weeks)

- Performance pass against budgets: startup, timeline, seek, memory, export.
- Crash handling: panic hook, local dump, recovery UX; telemetry opt-in (off by default).
- Installer (NSIS), portable zip, auto-update with signed manifests, code signing (if certificate available).
- Onboarding: sample project, shortcut cheat sheet, first-run tour.
- Accessibility: focus order, keyboard-only timeline ops, high-contrast theme, scalable UI.
- QA matrix: H.264/HEVC/VP9/AV1/ProRes inputs, VFR phone footage, rotation metadata, 4K proxies, 44.1/48/96 kHz audio, long (2 h) timeline.
- Docs: user guide, known limitations, codec support table.

**Exit criteria (v1.0)**

- All performance budgets met on the reference machine.
- No P0/P1 bugs open; crash-free session rate > 99% in a 20-session soak.
- Clean install → edit → export works on a fresh Windows 11 VM with no dev tools.
- License/notice files complete; FFmpeg LGPL obligations met.

## Critical path

`time model → document/commands → import+proxy → preview → export → conformance` is the spine. Multi-track, captions, keyframes, and plugins all sit on top of it. Any slip in the spine moves the whole schedule.

## What to cut if time runs out

1. LUTs and chroma key (P4) — keep transform/opacity keyframes.
2. Export targets and plugin signing (P5c).
3. Auto-scene split.
4. macOS/Linux planning (already out of v1).
5. Fancy caption animations — keep static styles + burn-in.

Never cut: autosave/recovery, export correctness, undo, proxy pipeline, A/V sync.

## Risk register

| Risk | L | I | Mitigation |
|---|---|---|---|
| Preview/export divergence | High | High | Shared WGSL, spec'd evaluators, conformance tests, versioned IR |
| WebGPU unstable on Pascal/WebView2 | Med | High | P0 spike; WebGL2 fallback; native still-frame fallback |
| WebCodecs codec gaps (HEVC/AV1) | Med | Med | Proxies mandatory for unsupported sources; document support matrix |
| Audio drift / SAB unavailable | Med | Med | Audio master clock; AudioBuffer fallback; manual A/V offset |
| FFmpeg/codec licensing | Med | High | LGPL sidecar, no x264 default, hardware encoders, VP9/Opus fallback, legal review before paid release |
| GPU driver TDR during export | Low | High | Chunked readback, device-loss recovery, resume from last frame |
| Proxy disk blow-up | Med | Med | Quota, 540p default, LRU eviction, usage UI |
| Scope creep ("Resolve parity") | High | High | Explicit non-goals, phase exit criteria, cut list |
| Plugin security incident | Low | High | Capability model, no native code, sandbox, red-team checklist, disable-on-crash |
| Solo-dev burnout | Med | High | Vertical slices, demoable milestones, buffer in schedule |

## Immediate next steps

1. Install toolchain (commands in [README](../README.md#prerequisites-for-phase-0)).
2. Run `cargo create-tauri-app` scaffold + pnpm workspace; commit baseline.
3. Execute Spike 1 (preview) — it is the highest-risk item; do it before writing UI.
4. Record spike results as ADR updates; adjust estimates.
5. Start P1 with the time model and command bus (they gate everything else).

## Release checklist (v1.0)

- [ ] Performance budgets verified on reference hardware
- [ ] Golden-frame conformance suite green (preview vs export)
- [ ] Codec/container matrix tested; limitations documented
- [ ] Autosave/recovery soak test (kill -9 at random points)
- [ ] Installer/uninstaller clean; update signature verified
- [ ] FFmpeg LGPL notices + source offer included
- [ ] Plugin red-team checklist passed
- [ ] Accessibility pass (keyboard-only edit + export)
- [ ] Privacy: no network calls without consent (packet capture check)
- [ ] Sample project + user guide shipped
