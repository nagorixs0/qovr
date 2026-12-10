# QOVR

[![License: MIT](https://img.shields.io/badge/license-MIT-c3f04e.svg)](LICENSE)
[![Open Source](https://img.shields.io/badge/open%20source-yes-7ee0ff.svg)](#license)
[![Platform: Windows](https://img.shields.io/badge/platform-Windows-0078d4.svg)](#run-it)

**Free and open source (MIT).** A local-first, plugin-native video editor for Windows — no
subscription, no watermark, and every frame stays on your machine.

> Status: **export MVP** — preview, editing and timeline I/O are working, and the timeline now renders
> to a real H.264/AAC MP4 through a local FFmpeg sidecar (progress, cancel, in/out range, layered video
> tracks, mixed audio). Captions, keyframes/transitions, speed ramps and the plugin runtime are still
> ahead; see [docs/roadmap.md](docs/roadmap.md).
>
> **Working today:** boot splash · CapCut-style home (new / import / continue / recents) ·
> native file import · multi‑track timeline playback (V1/V2 + linked A1) ·
> drag‑in/out trimming with snapping · split at playhead · delete / ripple delete · undo–redo ·
> multi-select + group move · timeline thumbnails and waveforms ·
> save / open / autosave–restore · WebGPU preview at 1080p60 ·
> **MP4 export** (1080p60/1080p30/720p60/720p30/vertical 9:16, topmost-track compositing,
> audio mix, in/out range, live progress + ETA, cancel, overwrite-safe temp file).

## Run it

```powershell
cd D:\Opencode\cutline
pnpm install
powershell -ExecutionPolicy Bypass -File scripts/fetch-ffmpeg.ps1   # LGPL sidecar (once)
pnpm tauri dev          # real target: WebView2
pnpm dev                # browser-only UI at http://127.0.0.1:1420
```

The sidecar download is required for export; the binaries are gitignored. Run the
same script before `pnpm tauri build` — the app bundles `ffmpeg.exe` / `ffprobe.exe`
as resources so an installed build can export without extra setup. See
[sidecars/README.md](sidecars/README.md) for the exact build and licensing notes.

Preview results on this machine (GTX 1050 Ti, 855 MB 1080p60 clip): see
[docs/spike-1-preview.md](docs/spike-1-preview.md). Export currently uses the LGPL
OpenH264 software encoder (≈5× realtime at 1080p30 here); hardware encode is a later
optimization.

## Why this exists

- CapCut is fast to use but cloud/subscription-locked, watermarked on some paths, and not extensible.
- DaVinci Resolve is extremely capable but heavy, slow to learn, and its free tier is a funnel into paid hardware/Studio.
- QOVR targets the gap: **fast short-form/YouTube editing, local files only, no subscription, no watermark, a transparent project format, and a real plugin API.**

"Better" here means better *for a focused workflow*, not a feature-for-feature Resolve clone. See [non-goals](#non-goals-for-v1).

## Decided stack

| Layer | Choice | Why |
|---|---|---|
| Shell | **Tauri 2** | Small binary, low RAM, WebView2 already installed, native Rust core |
| UI | **React 19 + TypeScript + Vite** | Fast iteration, huge ecosystem, easy plugin panels |
| Document | TypeScript store (authoritative) + Immer command bus | Instant UI, clean undo/redo, diffable snapshots |
| Preview | **WebCodecs + WebGPU** (WebGL2 fallback) | GPU compositing inside WebView2, no native window plumbing |
| Media/export | **Rust** (`wgpu`, `tokio`, `serde`) | Frame-accurate compositing, hardware encode, crash isolation |
| Codecs | **FFmpeg sidecar** (LGPL build) | No C linking, easy updates, clean license boundary |
| Captions | **whisper.cpp** sidecar | MIT, CPU-friendly, word-level timestamps |
| Plugins | **WGSL** (GPU), **WASM/wasmtime** (CPU), sandboxed iframe (UI) | Safe, portable, deterministic |

Full rationale and rejected alternatives: [docs/decisions.md](docs/decisions.md).

## Docs

| Doc | Contents |
|---|---|
| [docs/architecture.md](docs/architecture.md) | System design, pipelines, IPC, performance budgets, packaging |
| [docs/data-model.md](docs/data-model.md) | Time model, project schema, commands, render graph |
| [docs/plugin-api.md](docs/plugin-api.md) | Manifest, capabilities, GPU/WASM/UI runtime contracts |
| [docs/roadmap.md](docs/roadmap.md) | Phases, estimates, exit criteria, risks |
| [docs/decisions.md](docs/decisions.md) | ADR log (why each major choice was made) |

## Non-goals for v1

- HDR/ACES color management, broadcast loudness, IMF/DCP delivery
- Multicam sync, 8K RAW, ProRes RAW
- Collaborative/cloud editing, mobile apps
- Being a DAW (no full Fairlight-style audio post)
- Running other people's native binaries as plugins

## Prerequisites for Phase 0

Already present on this machine:

- Node `24.21.0`, npm `11.19.0`
- WebView2 Runtime `158.0.4370.61`
- .NET 8 (not required by QOVR)
- winget `1.30.310`

Still to install (one-time, ~1–2 GB):

```powershell
winget install --id Git.Git -e --source winget
winget install --id Rustlang.Rustup -e --source winget
winget install --id Microsoft.VisualStudio.2022.BuildTools -e --source winget `
  --override "--wait --quiet --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```

Then open a new terminal and verify:

```powershell
rustup default stable-msvc
cargo --version
git --version
```

## Planned repository layout

```
qovr/
  apps/desktop/            # Tauri app (Rust bin + React UI)
  crates/
    core/                  # project I/O, settings, migrations
    media/                 # probe, proxy, waveform, thumbnails
    render/                # wgpu compositor + export
    audio/                 # mixdown, resample, fades
    jobs/                  # queue, priorities, cancellation
    plugins/               # wasmtime host, WGSL validation
  packages/
    ui/                    # React components (timeline, viewer, inspector)
    document/              # schema, commands, undo, render-graph builder
    plugin-sdk/            # TypeScript types + helpers for plugin authors
  plugins/examples/        # vignette (WGSL), waveform-color (panel)
  docs/
  sidecars/                # ffmpeg.exe, whisper-cli.exe (not in git)
```

## License

QOVR is released under the [MIT License](LICENSE).

### Licensing intent

- App + SDK: MIT.
- FFmpeg: LGPL build distributed as a separate sidecar with license text and source offer. No GPL components (x264) in the default bundle.
- Codec patents (H.264/AAC) are a distribution decision, not a coding one — default to OS/hardware encoders, offer VP9/Opus, and document the trade-off. Revisit with counsel before shipping paid binaries.
- The name QOVR was checked for collisions before this repo was created; re-check trademarks before a public release.

This App was created with help of AI
