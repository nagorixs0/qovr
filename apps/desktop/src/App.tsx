import { useEffect, useRef, useState, type DragEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import "./App.css";
import { probeCapabilities, type Capabilities } from "./spike/capabilities";
import {
  PreviewRenderer,
  type PreviewMode,
  type PreviewParams,
  type PreviewStats,
} from "./spike/renderer";

const DEFAULT_PARAMS: PreviewParams = {
  saturation: 0.12,
  vignette: 0.22,
  grain: 0.02,
  effect: true,
};

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00.00";
  const minutes = Math.floor(seconds / 60);
  const whole = Math.floor(seconds % 60);
  const hundredths = Math.floor((seconds % 1) * 100);
  return `${minutes}:${String(whole).padStart(2, "0")}.${String(hundredths).padStart(2, "0")}`;
}

function round(value: number, digits = 1): string {
  if (!Number.isFinite(value)) return "—";
  return value.toFixed(digits);
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the textarea fallback
  }

  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const rendererRef = useRef<PreviewRenderer | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const seekStartRef = useRef<number | null>(null);

  const [gpuState, setGpuState] = useState<"init" | "ready" | "error">("init");
  const [gpuError, setGpuError] = useState("");
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [stats, setStats] = useState<PreviewStats | null>(null);
  const [mode, setMode] = useState<PreviewMode>("pattern");
  const [params, setParams] = useState<PreviewParams>(DEFAULT_PARAMS);
  const paramsRef = useRef(params);

  const [videoName, setVideoName] = useState("");
  const [hasVideo, setHasVideo] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [seekMs, setSeekMs] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [copied, setCopied] = useState(false);
  const reportSavedRef = useRef(false);

  useEffect(() => {
    paramsRef.current = params;
    rendererRef.current?.setParams(params);
  }, [params]);

  useEffect(() => {
    let disposed = false;
    const canvas = canvasRef.current;
    if (!canvas) return;

    PreviewRenderer.create(
      canvas,
      (next) => {
        if (!disposed) setStats(next);
      },
      (message) => {
        if (!disposed) setGpuError(message);
      },
    )
      .then((renderer) => {
        if (disposed) {
          renderer.destroy();
          return;
        }
        rendererRef.current = renderer;
        renderer.setParams(paramsRef.current);
        renderer.start();
        setGpuState("ready");
      })
      .catch((error: unknown) => {
        if (disposed) return;
        setGpuState("error");
        setGpuError(error instanceof Error ? error.message : String(error));
      });
  }, []);

  useEffect(() => {
    let disposed = false;
    probeCapabilities()
      .then((next) => {
        if (!disposed) setCapabilities(next);
      })
      .catch(() => {
        // Capability probing is diagnostic only; the renderer reports the actionable error.
      });
    return () => {
      disposed = true;
    };
  }, []);

  // Inside Tauri, persist a one-shot diagnostics report so a spike run can be
  // inspected without opening WebView2 devtools.
  useEffect(() => {
    if (reportSavedRef.current) return;
    if (gpuState !== "ready" || !capabilities || !stats) return;
    if (!("__TAURI_INTERNALS__" in window)) return;
    reportSavedRef.current = true;
    const report = {
      app: "cutline",
      spike: "spike-1-preview",
      runtime: "tauri-webview2",
      timestamp: new Date().toISOString(),
      userAgent: navigator.userAgent,
      renderTarget: `${stats.width}x${stats.height}`,
      adapter: stats.adapter,
      fps: stats.fps,
      cpuMs: stats.cpuMs,
      uploadMs: stats.uploadMs,
      capabilities,
    };
    void invoke("save_report", { contents: JSON.stringify(report, null, 2) })
      .then((path) => console.info("spike report saved to", path))
      .catch((error) => console.warn("could not save spike report", error));
  }, [capabilities, gpuState, stats]);

  useEffect(() => {
    return () => {
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
      rendererRef.current?.destroy();
      rendererRef.current = null;
    };
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let cancelled = false;
    let handle = 0;

    const onFrame = () => {
      rendererRef.current?.markDirty();
      if (!cancelled) handle = video.requestVideoFrameCallback(onFrame);
    };
    handle = video.requestVideoFrameCallback(onFrame);

    return () => {
      cancelled = true;
      video.cancelVideoFrameCallback(handle);
    };
  }, []);

  function loadFile(file: File): void {
    const looksLikeVideo =
      file.type.startsWith("video/") || /\.(mp4|m4v|mov|webm|mkv|avi)$/i.test(file.name);
    if (!looksLikeVideo) return;

    const video = videoRef.current;
    if (!video) return;

    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    const url = URL.createObjectURL(file);
    objectUrlRef.current = url;

    setVideoName(file.name);
    setCurrentTime(0);
    setDuration(0);
    setSeekMs(null);
    setStats(null);
    setMode("video");

    video.src = url;
    video.load();
    video.play().catch(() => {
      // Autoplay can be blocked; the Play button still works.
    });
    video.currentTime = 0;
  }

  function handleVideoMetadata(): void {
    const video = videoRef.current;
    if (!video) return;
    setDuration(Number.isFinite(video.duration) ? video.duration : 0);
    setHasVideo(video.videoWidth > 0 && video.videoHeight > 0);

    const renderer = rendererRef.current;
    renderer?.setVideo(video);
    renderer?.setMode("video");
    renderer?.markDirty();
    renderer?.resetStats();
  }

  function togglePlay(): void {
    const video = videoRef.current;
    if (!video || !hasVideo) return;
    if (video.paused) {
      void video.play().catch(() => undefined);
    } else {
      video.pause();
    }
  }

  function showPattern(): void {
    videoRef.current?.pause();
    rendererRef.current?.setMode("pattern");
    setMode("pattern");
  }

  function showVideo(): void {
    if (!hasVideo) return;
    rendererRef.current?.setMode("video");
    setMode("video");
  }

  function seekTo(value: number): void {
    const video = videoRef.current;
    if (!video || !hasVideo) return;
    seekStartRef.current = performance.now();
    video.currentTime = value;
    setCurrentTime(value);
  }

  function handleSeeked(): void {
    if (seekStartRef.current !== null) {
      setSeekMs(performance.now() - seekStartRef.current);
      seekStartRef.current = null;
    }
    rendererRef.current?.markDirty();
  }

  function handleDrop(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) loadFile(file);
  }

  async function copyReport(): Promise<void> {
    const report = {
      app: "cutline",
      spike: "spike-1-preview",
      timestamp: new Date().toISOString(),
      gpuState,
      gpuError: gpuError || undefined,
      mode,
      media: videoName || undefined,
      seekMs: seekMs ?? undefined,
      capabilities,
      stats,
      userAgent: navigator.userAgent,
    };
    const ok = await copyText(JSON.stringify(report, null, 2));
    setCopied(ok);
    if (ok) window.setTimeout(() => setCopied(false), 2000);
  }

  const statusLabel =
    gpuState === "ready"
      ? "WebGPU ready"
      : gpuState === "init"
        ? "Initializing GPU…"
        : "WebGPU unavailable";

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          <span className="brand-name">CUTLINE</span>
          <span className="brand-sub">Spike 1 · preview pipeline</span>
        </div>
        <div className={`pill ${gpuState === "ready" ? "ok" : gpuState === "error" ? "bad" : ""}`}>
          <span className="dot" />
          {statusLabel}
        </div>
      </header>

      <main className="workspace">
        <section className="stage-column">
          <div
            className={`stage ${dragging ? "dragging" : ""}`}
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
          >
            <canvas ref={canvasRef} className="preview-canvas" />
            <video
              ref={videoRef}
              className="source-video"
              playsInline
              muted
              onLoadedMetadata={handleVideoMetadata}
              onLoadedData={() => rendererRef.current?.markDirty()}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onEnded={() => setPlaying(false)}
              onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
              onSeeking={() => {
                if (seekStartRef.current === null) seekStartRef.current = performance.now();
              }}
              onSeeked={handleSeeked}
            />

            {gpuState === "init" && (
              <div className="stage-overlay">
                <div className="spinner" />
                <span>Requesting GPU adapter…</span>
              </div>
            )}

            {gpuState === "error" && (
              <div className="stage-overlay error">
                <strong>WebGPU could not start</strong>
                <span>{gpuError}</span>
              </div>
            )}

            {gpuState === "ready" && mode === "pattern" && (
              <div className="stage-note">
                Procedural test pattern · drop an MP4/MOV/WebM to test decode + upload
              </div>
            )}

            {gpuState === "ready" && mode === "video" && !hasVideo && (
              <div className="stage-overlay">
                <span>Drop a video file here</span>
              </div>
            )}
          </div>

          <div className="transport">
            <button className="btn primary" onClick={() => fileInputRef.current?.click()}>
              Load video
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="video/*,.mkv,.mov"
              hidden
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                if (file) loadFile(file);
                event.currentTarget.value = "";
              }}
            />

            <button
              className="btn"
              onClick={togglePlay}
              disabled={!hasVideo || mode !== "video"}
            >
              {playing ? "Pause" : "Play"}
            </button>

            <div className="segmented" role="group" aria-label="Preview source">
              <button
                className={`seg ${mode === "pattern" ? "active" : ""}`}
                onClick={showPattern}
              >
                Test pattern
              </button>
              <button
                className={`seg ${mode === "video" ? "active" : ""}`}
                onClick={showVideo}
                disabled={!hasVideo}
              >
                Video
              </button>
            </div>

            <div className="timecode">
              <span>{formatTime(currentTime)}</span>
              <span className="muted">/ {formatTime(duration)}</span>
            </div>

            <span className="file-name" title={videoName}>
              {videoName || "no media loaded"}
            </span>
          </div>

          <div className="seek-row">
            <input
              className="seek"
              type="range"
              min={0}
              max={duration || 1}
              step={0.01}
              value={Math.min(currentTime, duration || 0)}
              onChange={(event) => seekTo(Number(event.currentTarget.value))}
              disabled={!hasVideo}
            />
          </div>

          <div className="tuning">
            <label>
              <span>Saturation</span>
              <input
                type="range"
                min={-1}
                max={1}
                step={0.01}
                value={params.saturation}
                onChange={(event) => {
                  const saturation = Number(event.currentTarget.value);
                  setParams((prev) => ({ ...prev, saturation }));
                }}
              />
              <code>{params.saturation.toFixed(2)}</code>
            </label>
            <label>
              <span>Vignette</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={params.vignette}
                onChange={(event) => {
                  const vignette = Number(event.currentTarget.value);
                  setParams((prev) => ({ ...prev, vignette }));
                }}
              />
              <code>{params.vignette.toFixed(2)}</code>
            </label>
            <label>
              <span>Grain</span>
              <input
                type="range"
                min={0}
                max={0.15}
                step={0.005}
                value={params.grain}
                onChange={(event) => {
                  const grain = Number(event.currentTarget.value);
                  setParams((prev) => ({ ...prev, grain }));
                }}
              />
              <code>{params.grain.toFixed(3)}</code>
            </label>
            <label className="toggle">
              <input
                type="checkbox"
                checked={params.effect}
                onChange={(event) => {
                  const effect = event.currentTarget.checked;
                  setParams((prev) => ({ ...prev, effect }));
                }}
              />
              <span>Effect on</span>
            </label>
          </div>
        </section>

        <aside className="sidebar">
          <section className="card">
            <h2>GPU</h2>
            <dl className="kv">
              <dt>Adapter</dt>
              <dd title={stats?.adapter}>{stats?.adapter ?? "—"}</dd>
              <dt>Render target</dt>
              <dd>{stats ? `${stats.width} × ${stats.height}` : "—"}</dd>
              <dt>Source</dt>
              <dd>{stats?.mode ?? mode}</dd>
            </dl>
          </section>

          <section className="card">
            <h2>Live stats</h2>
            <div className="stat-grid">
              <div className="stat">
                <span className="stat-value">{stats ? round(stats.fps) : "—"}</span>
                <span className="stat-label">render fps</span>
              </div>
              <div className="stat">
                <span className="stat-value">{stats ? round(stats.cpuMs, 2) : "—"}</span>
                <span className="stat-label">cpu ms/frame</span>
              </div>
              <div className="stat">
                <span className="stat-value">{stats ? round(stats.uploadMs, 2) : "—"}</span>
                <span className="stat-label">upload ms</span>
              </div>
              <div className="stat">
                <span className="stat-value">{seekMs === null ? "—" : round(seekMs, 0)}</span>
                <span className="stat-label">seek ms</span>
              </div>
              <div className="stat">
                <span className="stat-value">{stats?.rendered ?? 0}</span>
                <span className="stat-label">frames drawn</span>
              </div>
              <div className="stat">
                <span className="stat-value">
                  {stats ? `${stats.dropped}/${stats.totalFrames}` : "—"}
                </span>
                <span className="stat-label">dropped / total</span>
              </div>
            </div>
            <p className="hint">
              CPU time excludes asynchronous GPU completion. Dropped/total comes from the
              browser's playback quality counter.
            </p>
          </section>

          <section className="card">
            <h2>Media support</h2>
            <dl className="kv">
              <dt>WebCodecs</dt>
              <dd>{capabilities ? (capabilities.videoDecoder ? "available" : "missing") : "probing…"}</dd>
              <dt>WebGL2</dt>
              <dd className="truncate" title={capabilities?.webgl2 ?? ""}>
                {capabilities?.webgl2 ?? "—"}
              </dd>
            </dl>
            <div className="chips">
              {(capabilities?.codecs ?? []).map((codec) => (
                <span
                  key={codec.codec}
                  className={`chip ${codec.supported ? "ok" : "no"}`}
                  title={codec.detail ?? codec.codec}
                >
                  {codec.label}
                </span>
              ))}
              {!capabilities && <span className="chip">probing codecs…</span>}
            </div>
            <p className="hint">
              Codec support is what <code>VideoDecoder.isConfigSupported()</code> reports. The
              editor will also generate proxies for anything the webview can't decode.
            </p>
          </section>

          <section className="card">
            <h2>Session report</h2>
            <p className="hint">
              Copy a JSON snapshot of the adapter, codec probes, render stats, and seek latency.
            </p>
            <button className="btn wide" onClick={() => void copyReport()}>
              {copied ? "Copied to clipboard" : "Copy report"}
            </button>
          </section>
        </aside>
      </main>
    </div>
  );
}

export default App;
