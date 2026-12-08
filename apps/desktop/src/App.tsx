import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import "./App.css";
import { probeCapabilities, type Capabilities } from "./spike/capabilities";
import {
  PreviewRenderer,
  type PreviewMode,
  type PreviewParams,
  type PreviewStats,
} from "./spike/renderer";
import { Splash } from "./ui/Splash";
import { MenuBar, type MenuDef } from "./ui/MenuBar";
import { MediaPanel } from "./ui/MediaPanel";
import { Inspector } from "./ui/Inspector";
import { Timeline } from "./ui/Timeline";
import { AboutDialog, ExportDialog, ShortcutsDialog } from "./ui/Dialogs";
import { Icon, LogoMark } from "./ui/icons";
import { formatDuration, formatTimecode } from "./lib/format";
import type {
  InspectorTab,
  LibraryTab,
  MediaAsset,
  TimelineClip,
  Track,
} from "./types";

const DEFAULT_PARAMS: PreviewParams = {
  saturation: 0.12,
  vignette: 0.22,
  grain: 0.02,
  effect: true,
};

const FRAME = 1 / 60;
const PROJECT_NAME = "Untitled Project";

let uidCounter = 0;
function uid(prefix: string): string {
  uidCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${uidCounter.toString(36)}`;
}

const INITIAL_TRACKS: Track[] = [
  { id: "V2", name: "V2", kind: "video", muted: false, locked: false, clips: [] },
  { id: "V1", name: "V1", kind: "video", muted: false, locked: false, clips: [] },
  { id: "A1", name: "A1", kind: "audio", muted: false, locked: false, clips: [] },
  { id: "A2", name: "A2", kind: "audio", muted: false, locked: false, clips: [] },
];

function probeMedia(url: string): Promise<{ duration: number; width: number; height: number } | null> {
  return new Promise((resolve) => {
    const probe = document.createElement("video");
    probe.preload = "metadata";
    probe.muted = true;
    let settled = false;

    const finish = (value: { duration: number; width: number; height: number } | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      probe.removeAttribute("src");
      probe.load();
      resolve(value);
    };

    const timer = window.setTimeout(() => finish(null), 10000);
    probe.onloadedmetadata = () =>
      finish({
        duration: Number.isFinite(probe.duration) ? probe.duration : 0,
        width: probe.videoWidth,
        height: probe.videoHeight,
      });
    probe.onerror = () => finish(null);
    probe.src = url;
  });
}

function appendAsset(tracks: Track[], asset: MediaAsset): Track[] {
  const videoTrack = tracks.find((track) => track.id === "V1") ?? tracks.find((t) => t.kind === "video");
  if (!videoTrack) return tracks;
  const start = videoTrack.clips.reduce((end, clip) => Math.max(end, clip.start + clip.duration), 0);
  const audioTrack = tracks.find((track) => track.id === "A1");

  return tracks.map((track) => {
    if (track.id === videoTrack.id) {
      return {
        ...track,
        clips: [
          ...track.clips,
          {
            id: uid("clip"),
            assetId: asset.id,
            label: asset.name,
            start,
            duration: asset.duration,
            kind: "video" as const,
          },
        ],
      };
    }
    if (audioTrack && track.id === audioTrack.id) {
      return {
        ...track,
        clips: [
          ...track.clips,
          {
            id: uid("clip"),
            assetId: asset.id,
            label: asset.name,
            start,
            duration: asset.duration,
            kind: "audio" as const,
          },
        ],
      };
    }
    return track;
  });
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
  const objectUrlsRef = useRef<string[]>([]);
  const seekStartRef = useRef<number | null>(null);
  const activeAssetRef = useRef<string | null>(null);
  const reportSavedRef = useRef(false);

  const [gpuState, setGpuState] = useState<"init" | "ready" | "error">("init");
  const [gpuError, setGpuError] = useState("");
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [stats, setStats] = useState<PreviewStats | null>(null);
  const [mode, setMode] = useState<PreviewMode>("pattern");
  const [params, setParams] = useState<PreviewParams>(DEFAULT_PARAMS);
  const paramsRef = useRef(params);

  const [assets, setAssets] = useState<MediaAsset[]>([]);
  const [activeAssetId, setActiveAssetId] = useState<string | null>(null);
  const [tracks, setTracks] = useState<Track[]>(INITIAL_TRACKS);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [seekMs, setSeekMs] = useState<number | null>(null);
  const [volume, setVolume] = useState(0.8);
  const [muted, setMuted] = useState(true);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [loop, setLoop] = useState(false);

  const [splashDone, setSplashDone] = useState(false);
  const [dialog, setDialog] = useState<"export" | "shortcuts" | "about" | null>(null);
  const [panels, setPanels] = useState({ media: true, inspector: true, timeline: true });
  const [libraryTab, setLibraryTab] = useState<LibraryTab>("media");
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("video");
  const [pps, setPps] = useState(14);
  const [snapping, setSnapping] = useState(true);
  const [inPoint, setInPoint] = useState<number | null>(null);
  const [outPoint, setOutPoint] = useState<number | null>(null);
  const [showSafe, setShowSafe] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [copied, setCopied] = useState(false);

  const activeAsset = useMemo(
    () => assets.find((asset) => asset.id === activeAssetId) ?? null,
    [assets, activeAssetId],
  );

  const timelineDuration = useMemo(() => {
    const end = tracks.reduce(
      (max, track) =>
        track.clips.reduce((inner, clip) => Math.max(inner, clip.start + clip.duration), max),
      0,
    );
    return Math.max(30, end);
  }, [tracks]);

  const clipCount = useMemo(
    () => tracks.reduce((count, track) => count + track.clips.length, 0),
    [tracks],
  );

  const hasMedia = Boolean(activeAsset);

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

    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    probeCapabilities()
      .then((next) => {
        if (!disposed) setCapabilities(next);
      })
      .catch(() => {
        // Diagnostic only; the renderer surfaces the actionable error.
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
      app: "qovr",
      spike: "spike-1-preview",
      runtime: "tauri-webview2",
      timestamp: new Date().toISOString(),
      project: PROJECT_NAME,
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
      for (const url of objectUrlsRef.current) URL.revokeObjectURL(url);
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

  useEffect(() => {
    document.title = `${PROJECT_NAME} · QOVR`;
  }, []);

  const seekTo = useCallback((value: number) => {
    const video = videoRef.current;
    if (!video) return;
    const target = Math.max(0, Math.min(video.duration || 0, value));
    seekStartRef.current = performance.now();
    video.currentTime = target;
    setCurrentTime(target);
  }, []);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video || !activeAssetRef.current) return;
    if (video.paused) {
      void video.play().catch(() => undefined);
    } else {
      video.pause();
    }
  }, []);

  const stepFrame = useCallback(
    (direction: number) => {
      seekTo((videoRef.current?.currentTime ?? 0) + direction * FRAME);
    },
    [seekTo],
  );

  const activateAsset = useCallback((asset: MediaAsset) => {
    const video = videoRef.current;
    if (!video) return;
    activeAssetRef.current = asset.id;
    setActiveAssetId(asset.id);
    setMode("video");
    rendererRef.current?.setMode("video");
    if (video.src !== asset.url) {
      video.src = asset.url;
      video.load();
    }
    setCurrentTime(0);
    setDuration(asset.duration);
    setSeekMs(null);
    video.currentTime = 0;
    void video.play().catch(() => undefined);
  }, []);

  const importFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      setImporting(true);
      const created: MediaAsset[] = [];
      for (const file of files) {
        const looksLikeVideo =
          file.type.startsWith("video/") || /\.(mp4|m4v|mov|webm|mkv|avi)$/i.test(file.name);
        if (!looksLikeVideo) continue;

        const url = URL.createObjectURL(file);
        const info = await probeMedia(url);
        if (!info) {
          URL.revokeObjectURL(url);
          continue;
        }
        objectUrlsRef.current.push(url);
        created.push({
          id: uid("asset"),
          name: file.name,
          url,
          duration: info.duration,
          width: info.width,
          height: info.height,
          sizeBytes: file.size,
          addedAt: Date.now(),
        });
      }

      if (created.length > 0) {
        setAssets((previous) => [...previous, ...created]);
        setTracks((previous) => created.reduce((next, asset) => appendAsset(next, asset), previous));
        if (!activeAssetRef.current) {
          const span = Math.max(created[0].duration, 1);
          const width = Math.max(window.innerWidth - 220, 480);
          setPps(Math.max(0.4, Math.min(60, width / span)));
          activateAsset(created[0]);
        }
      }
      setImporting(false);
    },
    [activateAsset],
  );

  const addAssetToTimeline = useCallback((asset: MediaAsset) => {
    setTracks((previous) => appendAsset(previous, asset));
  }, []);

  const handleVideoMetadata = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    setDuration(Number.isFinite(video.duration) ? video.duration : 0);
    const renderer = rendererRef.current;
    renderer?.setVideo(video);
    renderer?.setMode("video");
    renderer?.markDirty();
    renderer?.resetStats();
  }, []);

  const handleSeeked = useCallback(() => {
    if (seekStartRef.current !== null) {
      setSeekMs(performance.now() - seekStartRef.current);
      seekStartRef.current = null;
    }
    rendererRef.current?.markDirty();
  }, []);

  const showPattern = useCallback(() => {
    videoRef.current?.pause();
    rendererRef.current?.setMode("pattern");
    setMode("pattern");
  }, []);

  const showVideo = useCallback(() => {
    if (!activeAssetRef.current) return;
    rendererRef.current?.setMode("video");
    setMode("video");
    rendererRef.current?.markDirty();
  }, []);

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      setDragging(false);
      const files = Array.from(event.dataTransfer.files ?? []);
      if (files.length > 0) void importFiles(files);
    },
    [importFiles],
  );

  const moveClip = useCallback((clipId: string, start: number) => {
    setTracks((previous) =>
      previous.map((track) => ({
        ...track,
        clips: track.clips.map((clip) =>
          clip.id === clipId ? { ...clip, start: Math.max(0, start) } : clip,
        ),
      })),
    );
  }, []);

  const splitClip = useCallback((clipId: string) => {
    const video = videoRef.current;
    const cut = video?.currentTime ?? 0;

    setTracks((previous) => {
      let assetId: string | null = null;
      let origin = 0;
      let linkAudio = false;
      for (const track of previous) {
        const found = track.clips.find((clip) => clip.id === clipId);
        if (found) {
          assetId = found.assetId;
          origin = found.start;
          linkAudio = found.kind === "video";
          break;
        }
      }
      if (!assetId) return previous;

      return previous.map((track) => {
        const nextClips: TimelineClip[] = [];
        for (const clip of track.clips) {
          const isTarget = clip.id === clipId;
          const isLinkedTwin =
            linkAudio && clip.assetId === assetId && Math.abs(clip.start - origin) < 0.01;
          const inside = cut > clip.start + 0.02 && cut < clip.start + clip.duration - 0.02;
          if ((isTarget || isLinkedTwin) && inside) {
            nextClips.push({ ...clip, duration: cut - clip.start });
            nextClips.push({
              ...clip,
              id: uid("clip"),
              start: cut,
              duration: clip.start + clip.duration - cut,
            });
          } else {
            nextClips.push(clip);
          }
        }
        return { ...track, clips: nextClips };
      });
    });
  }, []);

  const deleteClip = useCallback(() => {
    if (!selectedClipId) return;
    setTracks((previous) => {
      const target = previous
        .flatMap((track) => track.clips)
        .find((clip) => clip.id === selectedClipId);
      return previous.map((track) => ({
        ...track,
        clips: track.clips.filter((clip) => {
          if (clip.id === selectedClipId) return false;
          // Split twins share the source asset and start; delete them together.
          if (
            target &&
            clip.assetId === target.assetId &&
            Math.abs(clip.start - target.start) < 0.01
          ) {
            return false;
          }
          return true;
        }),
      }));
    });
    setSelectedClipId(null);
  }, [selectedClipId]);

  const splitAtPlayhead = useCallback(() => {
    const time = videoRef.current?.currentTime ?? currentTime;
    for (const track of tracks) {
      for (const clip of track.clips) {
        if (clip.id === selectedClipId) {
          splitClip(clip.id);
          return;
        }
        if (time > clip.start + 0.02 && time < clip.start + clip.duration - 0.02) {
          splitClip(clip.id);
          return;
        }
      }
    }
  }, [currentTime, selectedClipId, splitClip, tracks]);

  const addTrack = useCallback(() => {
    setTracks((previous) => {
      const videoTracks = previous.filter((track) => track.kind === "video");
      const name = `V${videoTracks.length + 1}`;
      return [
        { id: name, name, kind: "video", muted: false, locked: false, clips: [] },
        ...previous,
      ];
    });
  }, []);

  const toggleTrack = useCallback((trackId: string, field: "muted" | "locked") => {
    setTracks((previous) =>
      previous.map((track) =>
        track.id === trackId ? { ...track, [field]: !track[field] } : track,
      ),
    );
  }, []);

  const handleVolume = useCallback((value: number) => {
    const video = videoRef.current;
    setVolume(value);
    if (video) video.volume = value;
  }, []);

  const handleMuted = useCallback((value: boolean) => {
    const video = videoRef.current;
    setMuted(value);
    if (video) video.muted = value;
  }, []);

  const handleRate = useCallback((rate: number) => {
    const video = videoRef.current;
    setPlaybackRate(rate);
    if (video) video.playbackRate = rate;
  }, []);

  const clearRange = useCallback(() => {
    setInPoint(null);
    setOutPoint(null);
  }, []);

  const copyReport = useCallback(async () => {
    const report = {
      app: "qovr",
      spike: "spike-1-preview",
      timestamp: new Date().toISOString(),
      gpuState,
      gpuError: gpuError || undefined,
      mode,
      activeAsset: activeAsset?.name,
      seekMs: seekMs ?? undefined,
      capabilities,
      stats,
      userAgent: navigator.userAgent,
    };
    const ok = await copyText(JSON.stringify(report, null, 2));
    setCopied(ok);
    if (ok) window.setTimeout(() => setCopied(false), 2000);
  }, [activeAsset, capabilities, gpuError, gpuState, mode, seekMs, stats]);

  const openExport = useCallback(() => setDialog("export"), []);
  const ensureInspector = useCallback(() => setPanels((p) => ({ ...p, inspector: true })), []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && target.closest("input, textarea, select, button, [contenteditable='true']")) return;
      if (!splashDone) return;

      if (event.key === "Escape") {
        setDialog(null);
        setSelectedClipId(null);
        return;
      }
      if (event.key === "?") {
        event.preventDefault();
        setDialog("shortcuts");
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "e") {
        event.preventDefault();
        setDialog("export");
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "i") {
        event.preventDefault();
        fileInputRef.current?.click();
        return;
      }

      switch (event.key) {
        case " ":
          event.preventDefault();
          togglePlay();
          break;
        case "ArrowLeft":
          event.preventDefault();
          if (event.shiftKey) seekTo((videoRef.current?.currentTime ?? 0) - 1);
          else stepFrame(-1);
          break;
        case "ArrowRight":
          event.preventDefault();
          if (event.shiftKey) seekTo((videoRef.current?.currentTime ?? 0) + 1);
          else stepFrame(1);
          break;
        case "Home":
          event.preventDefault();
          seekTo(0);
          break;
        case "End":
          event.preventDefault();
          seekTo(videoRef.current?.duration ?? 0);
          break;
        case "i":
        case "I":
          setInPoint(videoRef.current?.currentTime ?? 0);
          break;
        case "o":
        case "O":
          setOutPoint(videoRef.current?.currentTime ?? 0);
          break;
        case "x":
        case "X":
          clearRange();
          break;
        case "s":
        case "S":
          splitAtPlayhead();
          break;
        case "Delete":
        case "Backspace":
          deleteClip();
          break;
        default:
          break;
      }
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [clearRange, deleteClip, seekTo, splashDone, splitAtPlayhead, stepFrame, togglePlay]);

  const onSplashDone = useCallback(() => setSplashDone(true), []);

  const statusLabel =
    gpuState === "ready"
      ? "WebGPU ready"
      : gpuState === "init"
        ? "Starting GPU…"
        : "WebGPU unavailable";

  const menus: MenuDef[] = [
    {
      label: "File",
      items: [
        { label: "New Project", shortcut: "Ctrl+N", disabled: true },
        { label: "Open Project…", shortcut: "Ctrl+O", disabled: true },
        { separator: true },
        { label: "Import Media…", shortcut: "Ctrl+I", onSelect: () => fileInputRef.current?.click() },
        { label: "Export…", shortcut: "Ctrl+E", onSelect: openExport },
        { separator: true },
        { label: "Project Settings", disabled: true },
      ],
    },
    {
      label: "Edit",
      items: [
        { label: "Undo", shortcut: "Ctrl+Z", disabled: true },
        { label: "Redo", shortcut: "Ctrl+Shift+Z", disabled: true },
        { separator: true },
        { label: "Split at Playhead", shortcut: "S", onSelect: splitAtPlayhead },
        {
          label: "Delete Clip",
          shortcut: "Del",
          onSelect: deleteClip,
          disabled: !selectedClipId,
        },
        { separator: true },
        {
          label: "Deselect",
          shortcut: "Esc",
          onSelect: () => setSelectedClipId(null),
          disabled: !selectedClipId,
        },
      ],
    },
    {
      label: "Clip",
      items: [
        { label: "Set In", shortcut: "I", onSelect: () => setInPoint(videoRef.current?.currentTime ?? 0) },
        { label: "Set Out", shortcut: "O", onSelect: () => setOutPoint(videoRef.current?.currentTime ?? 0) },
        { label: "Clear In/Out", shortcut: "X", onSelect: clearRange },
        { separator: true },
        {
          label: "Add Source to Timeline",
          onSelect: () => activeAsset && addAssetToTimeline(activeAsset),
          disabled: !activeAsset,
        },
        { label: "Add Video Track", onSelect: addTrack },
      ],
    },
    {
      label: "Timeline",
      items: [
        { label: "Snapping", checked: snapping, onSelect: () => setSnapping(!snapping) },
        { separator: true },
        { label: "Zoom In", onSelect: () => setPps((value) => Math.min(240, value * 1.3)) },
        { label: "Zoom Out", onSelect: () => setPps((value) => Math.max(2, value / 1.3)) },
        {
          label: "Show Timeline",
          checked: panels.timeline,
          onSelect: () => setPanels((p) => ({ ...p, timeline: !p.timeline })),
        },
      ],
    },
    {
      label: "View",
      items: [
        {
          label: "Media Library",
          checked: panels.media,
          onSelect: () => setPanels((p) => ({ ...p, media: !p.media })),
        },
        {
          label: "Inspector",
          checked: panels.inspector,
          onSelect: () => setPanels((p) => ({ ...p, inspector: !p.inspector })),
        },
        { separator: true },
        { label: "Safe Margins", checked: showSafe, onSelect: () => setShowSafe((value) => !value) },
        { label: "Loop Playback", checked: loop, onSelect: () => setLoop((value) => !value) },
        { separator: true },
        { label: "Test Pattern", checked: mode === "pattern", onSelect: showPattern },
        {
          label: "Media Source",
          checked: mode === "video",
          onSelect: showVideo,
          disabled: !hasMedia,
        },
        { separator: true },
        {
          label: "Performance Diagnostics",
          onSelect: () => {
            ensureInspector();
            setInspectorTab("diagnostics");
          },
        },
      ],
    },
    {
      label: "Help",
      items: [
        { label: "Keyboard Shortcuts", shortcut: "?", onSelect: () => setDialog("shortcuts") },
        { label: "Documentation", disabled: true },
        { separator: true },
        { label: "About QOVR", onSelect: () => setDialog("about") },
      ],
    },
  ];

  return (
    <div className="app">
      {!splashDone && <Splash onDone={onSplashDone} />}

      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">
            <LogoMark size={20} />
          </span>
          <span className="brand-name">QOVR</span>
        </div>

        <MenuBar menus={menus} />

        <div className="topbar-center">
          <span className="proj-dot" aria-hidden="true" />
          <span className="proj-name">{PROJECT_NAME}</span>
          <span className="proj-tag">spike 1</span>
        </div>

        <div className="topbar-right">
          <span
            className={`pill ${gpuState === "ready" ? "ok" : gpuState === "error" ? "bad" : ""}`}
            title={gpuError || statusLabel}
          >
            <span className="dot" />
            {statusLabel}
          </span>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setDialog("shortcuts")}
            title="Keyboard shortcuts"
          >
            <Icon name="keyboard" size={16} />
          </button>
          <button type="button" className="btn primary" onClick={openExport}>
            <Icon name="export" size={15} />
            Export
          </button>
        </div>
      </header>

      <div
        className="workbench"
        style={{
          gridTemplateColumns: `${panels.media ? "268px " : ""}minmax(0, 1fr)${
            panels.inspector ? " 300px" : ""
          }`,
        }}
      >
        {panels.media && (
          <MediaPanel
            tab={libraryTab}
            onTab={setLibraryTab}
            assets={assets}
            activeAssetId={activeAssetId}
            onActivate={activateAsset}
            onAddToTimeline={addAssetToTimeline}
            onImport={() => fileInputRef.current?.click()}
            importing={importing}
            onOpenColor={() => {
              ensureInspector();
              setInspectorTab("color");
            }}
            effectOn={params.effect}
          />
        )}

        <main className="stage">
          <div className="stage-head">
            <div className="stage-title">
              <Icon name="film" size={14} />
              <span className="stage-clip" title={activeAsset?.name}>
                {activeAsset?.name ?? PROJECT_NAME}
              </span>
              {activeAsset && (
                <span className="badge">
                  {activeAsset.width} × {activeAsset.height}
                </span>
              )}
              <span className={`source-mode ${mode}`}>
                {mode === "pattern" ? "pattern" : "media"}
              </span>
            </div>
            <div className="stage-actions">
              <button
                type="button"
                className={`tool ${showSafe ? "active" : ""}`}
                onClick={() => setShowSafe((value) => !value)}
                title="Safe margins"
              >
                <Icon name="frame" size={15} />
              </button>
              <button
                type="button"
                className={`tool ${loop ? "active" : ""}`}
                onClick={() => setLoop((value) => !value)}
                title="Loop playback"
              >
                <Icon name="loop" size={15} />
              </button>
              <span className="stage-zoom">Fit</span>
            </div>
          </div>

          <div
            className={`stage-body ${dragging ? "dragging" : ""} ${showSafe ? "safe" : ""}`}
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
              loop={loop}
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

            {gpuState === "ready" && mode === "video" && !hasMedia && (
              <div className="stage-empty">
                <div className="empty-ring">
                  <Icon name="import" size={22} />
                </div>
                <strong>Drop media to begin</strong>
                <span>MP4 · MOV · MKV · WebM — stays on this machine</span>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => fileInputRef.current?.click()}
                >
                  Import media
                </button>
              </div>
            )}

            {showSafe && <div className="safe-frame" aria-hidden="true" />}

            <div className="stage-hud">
              <span>{mode === "pattern" ? "procedural test pattern" : "GPU preview"}</span>
              <span>{stats ? `${stats.width}×${stats.height} · ${stats.fps.toFixed(0)} fps` : "—"}</span>
            </div>

            {dragging && <div className="drop-veil">Release to import</div>}
          </div>

          <div className="transport">
            <div className="tc-block">
              <span className="tc">{formatTimecode(currentTime)}</span>
              <span className="tc-sub">
                {formatTimecode(duration)} · {playing ? "playing" : "paused"}
              </span>
            </div>

            <div className="transport-center">
              <button type="button" className="tbtn" onClick={() => seekTo(0)} title="Start">
                <Icon name="toStart" size={15} />
              </button>
              <button type="button" className="tbtn" onClick={() => stepFrame(-1)} title="Previous frame">
                <Icon name="stepBack" size={15} />
              </button>
              <button
                type="button"
                className="play-btn"
                onClick={togglePlay}
                disabled={!hasMedia}
                title="Play / pause (Space)"
              >
                <Icon name={playing ? "pause" : "play"} size={19} />
              </button>
              <button type="button" className="tbtn" onClick={() => stepFrame(1)} title="Next frame">
                <Icon name="stepForward" size={15} />
              </button>
              <button
                type="button"
                className="tbtn"
                onClick={() => seekTo(videoRef.current?.duration ?? 0)}
                title="End"
              >
                <Icon name="toEnd" size={15} />
              </button>
            </div>

            <div className="transport-right">
              <button
                type="button"
                className={`tbtn ${inPoint !== null ? "lit" : ""}`}
                onClick={() => setInPoint(currentTime)}
                title="Mark in (I)"
              >
                <Icon name="markerIn" size={15} />
              </button>
              <button
                type="button"
                className={`tbtn ${outPoint !== null ? "lit" : ""}`}
                onClick={() => setOutPoint(currentTime)}
                title="Mark out (O)"
              >
                <Icon name="markerOut" size={15} />
              </button>
              <span className="speed-chip" title="Playback rate">
                {playbackRate.toFixed(playbackRate < 1 ? 2 : 1)}×
              </span>
              <button
                type="button"
                className={`tbtn ${muted ? "lit" : ""}`}
                onClick={() => handleMuted(!muted)}
                title={muted ? "Unmute" : "Mute"}
              >
                <Icon name={muted ? "mute" : "volume"} size={15} />
              </button>
              <input
                className="vol"
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={volume}
                onChange={(event) => handleVolume(Number(event.currentTarget.value))}
                aria-label="Master volume"
              />
            </div>
          </div>
        </main>

        {panels.inspector && (
          <Inspector
            tab={inspectorTab}
            onTab={setInspectorTab}
            asset={activeAsset}
            stats={stats}
            capabilities={capabilities}
            gpuState={gpuState}
            gpuError={gpuError}
            params={params}
            onParams={setParams}
            mode={mode}
            onMode={(next) => (next === "pattern" ? showPattern() : showVideo())}
            volume={volume}
            onVolume={handleVolume}
            muted={muted}
            onMuted={handleMuted}
            playbackRate={playbackRate}
            onRate={handleRate}
            seekMs={seekMs}
            onCopyReport={() => void copyReport()}
            copied={copied}
          />
        )}
      </div>

      {panels.timeline && (
        <Timeline
          tracks={tracks}
          playhead={currentTime}
          duration={timelineDuration}
          pps={pps}
          onPps={setPps}
          selectedClipId={selectedClipId}
          onSelectClip={(clipId) => setSelectedClipId(clipId)}
          onMoveClip={moveClip}
          onSplitClip={splitClip}
          onSeek={seekTo}
          playing={playing}
          inPoint={inPoint}
          outPoint={outPoint}
          snapping={snapping}
          onSnap={setSnapping}
          onAddTrack={addTrack}
          onDeleteClip={deleteClip}
          canDelete={Boolean(selectedClipId)}
          onToggleMute={(trackId) => toggleTrack(trackId, "muted")}
          onToggleLock={(trackId) => toggleTrack(trackId, "locked")}
        />
      )}

      <footer className="statusbar">
        <span className="status-item live">
          <span className="live-dot" />
          {gpuState === "ready" ? "preview live" : gpuState}
        </span>
        <span className="status-item">
          {assets.length} media · {clipCount} clips
        </span>
        <span className="status-item">{formatDuration(timelineDuration)} timeline</span>
        <span className="status-item">{stats ? `${stats.fps.toFixed(0)} fps` : "— fps"}</span>
        <span className="status-spacer" />
        <span className="status-item truncate" title={stats?.adapter ?? ""}>
          {stats?.adapter ?? "gpu —"}
        </span>
        <span className="status-item">local · no telemetry</span>
        <span className="status-item">QOVR 0.1.0</span>
      </footer>

      <input
        ref={fileInputRef}
        type="file"
        accept="video/*,.mkv,.mov"
        multiple
        hidden
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          void importFiles(files);
        }}
      />

      {dialog === "export" && (
        <ExportDialog
          onClose={() => setDialog(null)}
          projectName={PROJECT_NAME}
          duration={timelineDuration}
          range={{ in: inPoint, out: outPoint }}
          sourceWidth={activeAsset?.width ?? 1920}
          sourceHeight={activeAsset?.height ?? 1080}
        />
      )}
      {dialog === "shortcuts" && <ShortcutsDialog onClose={() => setDialog(null)} />}
      {dialog === "about" && (
        <AboutDialog onClose={() => setDialog(null)} adapter={stats?.adapter ?? ""} />
      )}
    </div>
  );
}

export default App;
