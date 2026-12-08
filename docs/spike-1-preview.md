# Spike 1 — preview pipeline (WebCodecs + WebGPU)

Goal: prove that the target machine can decode video and composite frames on the GPU fast
enough for a real editing preview, before any editor code is written.

## What it exercises

| Stage | Implementation |
|---|---|
| Decode / demux | `<video>` element (WebView2 / Chromium media stack) |
| Frame handoff | `requestVideoFrameCallback` → `copyExternalImageToTexture` |
| Composite | WGSL fragment shader (video texture or procedural pattern, colour/vignette/grain) |
| Present | `webgpu` canvas context |
| Instrumentation | render fps, CPU ms/frame, upload ms, dropped frames, seek latency |
| Diagnostics | `VideoDecoder.isConfigSupported` probe for H.264/HEVC/VP9/AV1, WebGL2 renderer string |

The app also writes `%TEMP%\qovr-spike-report.json` when running under Tauri, so a run can
be verified without opening WebView2 devtools.

## Run it

```powershell
cd D:\Opencode\qovr
pnpm install
pnpm tauri dev        # real target: WebView2
# or, for a browser-only comparison:
pnpm dev              # http://127.0.0.1:1420
```

Drop an MP4/MOV/WebM onto the stage, or use **Load video**. The right-hand panel shows live
numbers; **Copy report** puts the full JSON on the clipboard.

## How to read the numbers

- **render fps** — rAF loop rate. It is capped by the display and can exceed the video's frame
  rate; it is not a decode benchmark.
- **cpu ms/frame** — time spent on the JS side of a frame (upload + uniform write + submit).
  GPU completion is asynchronous and is not included.
- **upload ms** — `copyExternalImageToTexture` call time. This is the number that scales with
  resolution; it should stay well under 16.6 ms at 1080p.
- **dropped / total** — from `getVideoPlaybackQuality()`. Only meaningful while the tab/window
  is visible; background throttling inflates it.
- **seek ms** — wall time from slider input to the `seeked` event. Under ~120 ms feels instant
  for scrubbing.

## Results

Fill this in per machine. Keep the raw JSON in `docs/spike-results/` when a result matters.

| Machine | Runtime | Adapter | Render target | render fps | cpu ms/frame | upload ms | seek ms | Notes |
|---|---|---|---|---|---|---|---|---|
| i5-9400F / GTX 1050 Ti 4 GB | Chromium 152 (in-app) | nvidia · pascal | 1280×720 | ~57–200 (rAF) | 0.10–0.40 | 0.30–0.40 | 7 | pattern + 720p H.264 clip, all codecs probe OK |
| i5-9400F / GTX 1050 Ti 4 GB | **WebView2 158** | nvidia · pascal | 1280×720 | ~155 | 0.15 | — | — | pattern only; `hvc1` probe **false** |
| i5-9400F / GTX 1050 Ti 4 GB | **WebView2 158** | nvidia · pascal | 1920×1080 | 60.0 (locked to source) | 0.11–0.28 | 0.9–1.6 | 67–160 | 855.7 MB / 31:27 1080p60 H.264 clip; see below |

Raw WebView2 report: `%TEMP%\qovr-spike-report.json` after a `pnpm tauri dev` run.

### Large-file run (855 MB, 31:27)

Test file: `E:\OBS\5gamesfata.mp4` — 1920×1080, 60p, H.264 High, AAC, 855.7 MB. Driven over the
CDP harness while the window was visible.

| Measurement | Result |
|---|---|
| First frame after import | 4.6 s (file read + demux + first texture upload) |
| Steady-state playback | 60.0 fps sustained, 0 dropped frames |
| Seek (warm) | 67–160 ms, lands on the exact frame |
| Seek (cold, first jump to 10 min) | 493 ms |
| 40 full-timeline seeks | 2.5 s total, 0 dropped |
| 2-minute soak (12 × 10 s plays) | 60.0 fps, **0 dropped** |
| JS heap | 7.5–8.1 MB (flat) |
| Process working set | 566–568 MB (flat) |
| GPU utilization | ~39 %; GPU process ~53 % of one core, renderer ~25 % |
| End of file | pauses cleanly, play button resets, no crash |

Takeaways:

- The preview holds 60 fps on a 1080p60 source on the 1050 Ti, with flat memory over two minutes.
  This is a viable preview path; it does not need a proxy for 1080p H.264.
- The rAF loop redraws ~200 fps against a 60 fps source — about 3.3× redundant full-frame uploads.
  Spike 2 must drive redraw from `requestVideoFrameCallback` (already wired in the shell) instead
  of a free-running rAF.
- The clamp at 60 fps is the source rate, not a ceiling: the renderer itself still reports ~150+
  fps on the 1080p texture.

### Second file (1.96 GB, 19:25) and multi-import

Second file: `E:\Edited Vid\5gamesfataedit\5gamesfataedit.mp4` — 1920×1080, 60p, ~14 Mbps,
1.96 GB, imported alongside the first clip in the same session.

| Measurement | Result |
|---|---|
| Metadata + bin entry | instant; two assets, four timeline clips |
| Switching preview source | works, renderer reconfigures to the new 1080p texture |
| Render rate | 192–196 fps |
| Seek to 5 min / 16 min | 73 ms / 53 ms, exact frames |
| 2-minute soak | 0 dropped out of 10,658 frames |
| WebView2 working set | 1.10 → 1.11 GB over 60 s (flat) |

The 1.1 GB figure is the whole WebView2 process group (GPU + renderer + media cache) with a 2 GB
source mounted; the JS heap itself stayed around 23 MB. Long-session memory work belongs in
spike 2 when frame ring buffers replace `<video>`.

## Exit criteria

- WebGPU device acquired in WebView2, no device-lost events during a 5-minute session.
- 1080p H.264 upload + composite under 4 ms CPU per frame.
- Seek-to-frame under 120 ms on a typical phone clip.
- No video frame leaks: `VideoFrame.close()` discipline validated later, once WebCodecs
  decoding replaces the `<video>` element in spike 2.

## Follow-ups this spike implies

1. `powerPreference: "high-performance"` is ignored on Windows (Chromium bug 369219127); the
   adapter comes from the OS default. Do not rely on it to pick the discrete GPU.
2. The 1050 Ti reports AV1 decode support, but it has no AV1 hardware decoder — the support
   comes from software (dav1d). Treat AV1 as "import only, proxy for preview".
3. **HEVC is the odd one out.** The bundled Chromium reported `hvc1` as supported; WebView2 158
   reports it as **unsupported** (and `<video>` says `no`). Import must therefore decode through
   the FFmpeg sidecar and build proxies, never rely on the OS codec pack.
4. Spike 2 should swap `<video>` for `VideoDecoder` + a frame ring buffer, because `<video>`
   gives no frame-accurate seeking or multi-track compositing.
5. Adapter info in WebView2 only exposes `vendor` and `architecture` (`device`/`description`
   are empty), so the GPU picker must fall back to the WebGL2 renderer string for a label.

## Failure modes found while testing

- Passing a React state updater that reads `event.currentTarget` (for example
  `setParams((prev) => ({ ...prev, saturation: Number(event.currentTarget.value) }))`) crashes the
  tree, because the updater runs during the next render, when `currentTarget` is already `null`.
  Read the value first, then call the setter.
- An uncaught render error in WebView2 leaves a blank black window: there is no default error
  page. `src/ErrorBoundary.tsx` now catches these and offers retry/reload.
- `drawImage(webgpuCanvas)` returns transparent black in WebView2, so in-page pixel probes
  (canvas `getImageData`, luma sampling) lie. Verify output with an OS-level screenshot instead
  (`scripts/cdp.mjs shot` writes a PNG, then inspect the canvas rectangle).
