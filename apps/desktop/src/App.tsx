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
import { Home } from "./ui/Home";
import { MenuBar, type MenuDef } from "./ui/MenuBar";
import { MediaPanel } from "./ui/MediaPanel";
import { Inspector } from "./ui/Inspector";
import { Timeline, type TrimPatch } from "./ui/Timeline";
import { AboutDialog, ExportDialog, ShortcutsDialog } from "./ui/Dialogs";
import { Icon, LogoMark } from "./ui/icons";
import { formatClock, formatDuration, formatTimecode } from "./lib/format";
import { useHistory } from "./lib/history";
import { extractAudioPeaks, extractThumbnails, revokeThumbs, type Thumb } from "./lib/media";
import {
  clearAutosave,
  fileStem,
  hydrateProject,
  isTauri,
  loadProjectAt,
  mediaUrlForPath,
  openProjectFile,
  parseAutosave,
  pickMediaPaths,
  projectSignature,
  readAutosave,
  saveProjectFile,
  serializeProject,
  wrapAutosave,
  writeAutosave,
  type LoadedProject,
} from "./lib/project";
import {
  forgetRecentProject,
  readRecentProjects,
  rememberRecentProject,
  type RecentProject,
} from "./lib/recent";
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
const MIN_CLIP = 0.05;
const DEFAULT_PROJECT_NAME = "Untitled Project";
/** Sentinel signature: the document differs from any saved file. */
const UNSAVED_SIGNATURE = "\u0000unsaved";

let uidCounter = 0;
function uid(prefix: string): string {
  uidCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${uidCounter.toString(36)}`;
}

function initialTracks(): Track[] {
  return [
    { id: "V2", name: "V2", kind: "video", muted: false, locked: false, clips: [] },
    { id: "V1", name: "V1", kind: "video", muted: false, locked: false, clips: [] },
    { id: "A1", name: "A1", kind: "audio", muted: false, locked: false, clips: [] },
    { id: "A2", name: "A2", kind: "audio", muted: false, locked: false, clips: [] },
  ];
}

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
            inPoint: 0,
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
            inPoint: 0,
            kind: "audio" as const,
          },
        ],
      };
    }
    return track;
  });
}

function timelineEnd(tracks: Track[]): number {
  return tracks.reduce(
    (end, track) => track.clips.reduce((inner, clip) => Math.max(inner, clip.start + clip.duration), end),
    0,
  );
}

function findClip(tracks: Track[], clipId: string): { clip: TimelineClip; track: Track } | null {
  for (const track of tracks) {
    const clip = track.clips.find((entry) => entry.id === clipId);
    if (clip) return { clip, track };
  }
  return null;
}

/** Topmost unmuted video clip under the playhead — V2 wins over V1. */
function findActiveClip(tracks: Track[], time: number): { clip: TimelineClip; track: Track } | null {
  for (const track of tracks) {
    if (track.kind !== "video" || track.muted) continue;
    for (const clip of track.clips) {
      if (time >= clip.start - 1e-6 && time < clip.start + clip.duration) {
        return { clip, track };
      }
    }
  }
  return null;
}

function hasAudibleAudio(tracks: Track[], clip: TimelineClip): boolean {
  for (const track of tracks) {
    if (track.kind !== "audio" || track.muted) continue;
    for (const candidate of track.clips) {
      if (candidate.assetId === clip.assetId && Math.abs(candidate.start - clip.start) < 0.03) {
        return true;
      }
    }
  }
  return false;
}

function linkedTwinIds(tracks: Track[], target: TimelineClip): Set<string> {
  const ids = new Set<string>([target.id]);
  for (const track of tracks) {
    for (const clip of track.clips) {
      if (clip.id === target.id) continue;
      if (clip.assetId === target.assetId && Math.abs(clip.start - target.start) < 0.01) {
        ids.add(clip.id);
      }
    }
  }
  return ids;
}

function copyText(text: string): Promise<boolean> {
  return (async () => {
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
  })();
}

interface DocState {
  assets: MediaAsset[];
  tracks: Track[];
}

function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const poolHostRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const rendererRef = useRef<PreviewRenderer | null>(null);
  const objectUrlsRef = useRef<string[]>([]);
  const seekStartRef = useRef<number | null>(null);
  const reportSavedRef = useRef(false);

  const poolRef = useRef<Map<string, HTMLVideoElement>>(new Map());
  const activeVideoRef = useRef<string | null>(null);
  const playheadRef = useRef(0);
  const playingRef = useRef(false);
  const modeRef = useRef<PreviewMode>("video");
  const surfaceModeRef = useRef<PreviewMode>("blank");
  const volumeRef = useRef(0.8);
  const mutedRef = useRef(true);
  const rateRef = useRef(1);
  const loopRef = useRef(false);
  const inOutRef = useRef<{ in: number | null; out: number | null }>({ in: null, out: null });
  const projectPathRef = useRef<string | null>(null);
  const restoreAttemptedRef = useRef(false);

  const {
    state: doc,
    set: setDoc,
    undo,
    redo,
    reset: resetHistory,
    canUndo,
    canRedo,
  } = useHistory<DocState>({ assets: [], tracks: initialTracks() });
  const assets = doc.assets;
  const tracks = doc.tracks;
  const docRef = useRef(doc);
  docRef.current = doc;

  const [gpuState, setGpuState] = useState<"init" | "ready" | "error">("init");
  const [gpuError, setGpuError] = useState("");
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [stats, setStats] = useState<PreviewStats | null>(null);
  const [mode, setMode] = useState<PreviewMode>("video");
  const [params, setParams] = useState<PreviewParams>(DEFAULT_PARAMS);
  const paramsRef = useRef(params);

  const [activeAssetId, setActiveAssetId] = useState<string | null>(null);
  const [selectedClipIds, setSelectedClipIds] = useState<string[]>([]);
  const [importing, setImporting] = useState(false);

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [seekMs, setSeekMs] = useState<number | null>(null);
  const [volume, setVolume] = useState(0.8);
  const [muted, setMuted] = useState(true);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [loop, setLoop] = useState(false);

  const [projectName, setProjectName] = useState(DEFAULT_PROJECT_NAME);
  const [projectPath, setProjectPath] = useState<string | null>(null);
  const [savedSignature, setSavedSignature] = useState<string | null>(null);
  const [autosavedAt, setAutosavedAt] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [booted, setBooted] = useState(false);

  const [splashDone, setSplashDone] = useState(false);
  const [screen, setScreen] = useState<"home" | "editor">("home");
  const [recent, setRecent] = useState<RecentProject[]>([]);
  const [dialog, setDialog] = useState<"export" | "shortcuts" | "about" | null>(null);
  const [panels, setPanels] = useState({ media: true, inspector: true, timeline: true });
  const [libraryTab, setLibraryTab] = useState<LibraryTab>("media");
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("video");
  const [pps, setPps] = useState(14);
  const [snapping, setSnapping] = useState(true);
  const [follow, setFollow] = useState(true);
  const [thumbsByAsset, setThumbsByAsset] = useState<Record<string, Thumb[]>>({});
  const [peaksByAsset, setPeaksByAsset] = useState<Record<string, number[]>>({});
  const thumbsRef = useRef<Record<string, Thumb[]>>({});
  const peaksRef = useRef<Record<string, number[]>>({});
  const thumbsPendingRef = useRef<Set<string>>(new Set());
  const peaksPendingRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
  const [inPoint, setInPoint] = useState<number | null>(null);
  const [outPoint, setOutPoint] = useState<number | null>(null);
  const [showSafe, setShowSafe] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [copied, setCopied] = useState(false);

  const contentEnd = useMemo(() => timelineEnd(tracks), [tracks]);
  const timelineDuration = Math.max(30, contentEnd);

  const clipCount = useMemo(
    () => tracks.reduce((count, track) => count + track.clips.length, 0),
    [tracks],
  );

  const selectedClipId = selectedClipIds[selectedClipIds.length - 1] ?? null;
  const selectedClip = useMemo(
    () => (selectedClipId ? (findClip(tracks, selectedClipId)?.clip ?? null) : null),
    [selectedClipId, tracks],
  );

  const activeAsset = useMemo(() => {
    if (selectedClip) {
      const linked = assets.find((asset) => asset.id === selectedClip.assetId);
      if (linked) return linked;
    }
    return assets.find((asset) => asset.id === activeAssetId) ?? assets[0] ?? null;
  }, [activeAssetId, assets, selectedClip]);

  const activeClip = useMemo(() => findActiveClip(tracks, currentTime), [currentTime, tracks]);

  const signature = useMemo(
    () => projectSignature(projectName, assets, tracks, params),
    [projectName, assets, tracks, params],
  );
  const dirty = savedSignature !== null && signature !== savedSignature;

  useEffect(() => {
    paramsRef.current = params;
    rendererRef.current?.setParams(params);
  }, [params]);

  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  useEffect(() => {
    volumeRef.current = volume;
    for (const video of poolRef.current.values()) video.volume = volume;
  }, [volume]);

  useEffect(() => {
    loopRef.current = loop;
  }, [loop]);

  useEffect(() => {
    inOutRef.current = { in: inPoint, out: outPoint };
  }, [inPoint, outPoint]);

  useEffect(() => {
    document.title = `${projectName}${dirty ? " *" : ""} · QOVR`;
  }, [dirty, projectName]);

  useEffect(() => {
    if (!notice) return;
    const handle = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(handle);
  }, [notice]);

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
    if (!isTauri()) return;
    reportSavedRef.current = true;
    const report = {
      app: "qovr",
      spike: "timeline-playback",
      runtime: "tauri-webview2",
      timestamp: new Date().toISOString(),
      project: projectName,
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
  }, [capabilities, gpuState, projectName, stats]);

  useEffect(() => {
    return () => {
      for (const url of objectUrlsRef.current) URL.revokeObjectURL(url);
      for (const video of poolRef.current.values()) {
        video.pause();
        video.removeAttribute("src");
      }
      poolRef.current.clear();
      rendererRef.current?.destroy();
      rendererRef.current = null;
    };
  }, []);

  /**
   * Allocates/frees one `<video>` per online asset. Elements live off-screen and
   * only the element under the playhead plays; the rest hold their last frame.
   */
  useEffect(() => {
    const host = poolHostRef.current;
    if (!host) return;
    const seen = new Set<string>();

    const mark = (assetId: string) => {
      if (activeVideoRef.current === assetId) rendererRef.current?.markDirty();
    };
    const onReady = (assetId: string, video: HTMLVideoElement) => {
      if (activeVideoRef.current === assetId) {
        rendererRef.current?.setVideo(video);
        rendererRef.current?.markDirty();
      }
    };

    for (const asset of assets) {
      if (!asset.online || !asset.url) continue;
      seen.add(asset.id);
      let video = poolRef.current.get(asset.id);
      if (!video) {
        video = document.createElement("video");
        video.className = "source-video";
        video.playsInline = true;
        video.preload = "auto";
        video.muted = true;
        // The asset protocol is a separate origin from the app; requesting it
        // CORS-clean keeps WebGPU from rejecting the frames as tainted.
        video.crossOrigin = "anonymous";
        video.src = asset.url;
        video.addEventListener("loadedmetadata", () => onReady(asset.id, video!));
        video.addEventListener("loadeddata", () => mark(asset.id));
        video.addEventListener("seeked", () => {
          if (seekStartRef.current !== null) {
            setSeekMs(performance.now() - seekStartRef.current);
            seekStartRef.current = null;
          }
          mark(asset.id);
        });
        const frame = () => {
          if (!video!.isConnected) return;
          mark(asset.id);
          video!.requestVideoFrameCallback?.(frame);
        };
        video.requestVideoFrameCallback?.(frame);
        host.appendChild(video);
        poolRef.current.set(asset.id, video);
      } else if (video.src !== asset.url) {
        video.src = asset.url;
        video.load();
      }
    }

    for (const [id, video] of poolRef.current) {
      if (seen.has(id)) continue;
      video.pause();
      video.removeAttribute("src");
      video.load();
      video.remove();
      poolRef.current.delete(id);
      if (activeVideoRef.current === id) activeVideoRef.current = null;
    }
  }, [assets]);

  /**
   * Drives picture/audio from timeline time: choose the top clip, map timeline
   * seconds to source seconds through the clip's in-point, and keep the active
   * element within a quarter second of the master clock.
   */
  const syncPreview = useCallback((time: number, isPlaying: boolean) => {
    const renderer = rendererRef.current;
    const current = docRef.current;

    if (modeRef.current === "pattern") {
      for (const video of poolRef.current.values()) video.pause();
      activeVideoRef.current = null;
      if (surfaceModeRef.current !== "pattern") {
        surfaceModeRef.current = "pattern";
        renderer?.setMode("pattern");
      }
      return;
    }

    const hit = findActiveClip(current.tracks, time);
    const asset = hit ? current.assets.find((entry) => entry.id === hit.clip.assetId) : undefined;
    const video = asset && asset.online ? poolRef.current.get(asset.id) : undefined;

    if (!hit || !asset || !video) {
      if (activeVideoRef.current) {
        poolRef.current.get(activeVideoRef.current)?.pause();
        activeVideoRef.current = null;
      }
      if (surfaceModeRef.current !== "blank") {
        surfaceModeRef.current = "blank";
        renderer?.setMode("blank");
      }
      return;
    }

    const sourceTime = Math.max(0, hit.clip.inPoint + (time - hit.clip.start));
    const switched = activeVideoRef.current !== asset.id;
    const audible = !mutedRef.current && hasAudibleAudio(current.tracks, hit.clip);

    if (switched) {
      for (const [id, other] of poolRef.current) {
        if (id !== asset.id) other.pause();
      }
      activeVideoRef.current = asset.id;
      renderer?.setVideo(video);
      if (surfaceModeRef.current !== "video") {
        surfaceModeRef.current = "video";
        renderer?.setMode("video");
      }
      video.playbackRate = rateRef.current;
      video.volume = volumeRef.current;
      if (Math.abs(video.currentTime - sourceTime) > 0.04) {
        if (seekStartRef.current === null) seekStartRef.current = performance.now();
        video.currentTime = sourceTime;
      }
      if (isPlaying && video.readyState >= 2) {
        video.muted = true;
        void video
          .play()
          .then(() => {
            if (playingRef.current && activeVideoRef.current === asset.id) {
              video.muted = !(!mutedRef.current && hasAudibleAudio(docRef.current.tracks, hit.clip));
              video.volume = volumeRef.current;
            }
          })
          .catch(() => undefined);
      } else if (!isPlaying) {
        video.pause();
        video.muted = true;
      }
      renderer?.markDirty();
      return;
    }

    video.playbackRate = rateRef.current;
    video.volume = volumeRef.current;

    if (isPlaying) {
      if (video.paused && video.readyState >= 2) void video.play().catch(() => undefined);
      if (Math.abs(video.currentTime - sourceTime) > 0.25) {
        if (seekStartRef.current === null) seekStartRef.current = performance.now();
        video.currentTime = sourceTime;
      }
      video.muted = !audible;
    } else {
      if (!video.paused) video.pause();
      if (Math.abs(video.currentTime - sourceTime) > 0.02) {
        if (seekStartRef.current === null) seekStartRef.current = performance.now();
        video.currentTime = sourceTime;
      }
      video.muted = true;
      renderer?.markDirty();
    }
  }, []);

  // Re-resolve the frame whenever the edit under the playhead changes.
  useEffect(() => {
    syncPreview(playheadRef.current, playingRef.current);
  }, [assets, syncPreview, tracks]);

  useEffect(() => {
    setSelectedClipIds((current) => {
      const valid = current.filter((id) => Boolean(findClip(tracks, id)));
      return valid.length === current.length ? current : valid;
    });
  }, [tracks]);

  useEffect(() => {
    mutedRef.current = muted;
    syncPreview(playheadRef.current, playingRef.current);
  }, [muted, syncPreview]);

  useEffect(() => {
    rateRef.current = playbackRate;
    for (const video of poolRef.current.values()) video.playbackRate = playbackRate;
  }, [playbackRate]);

  // Timeline media analysis is runtime-only: real poster frames and decoded
  // waveform peaks (for sources small enough to decode). Nothing here is
  // persisted into the .qovr file.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      for (const thumbs of Object.values(thumbsRef.current)) revokeThumbs(thumbs);
      thumbsRef.current = {};
      peaksRef.current = {};
      thumbsPendingRef.current.clear();
      peaksPendingRef.current.clear();
    };
  }, []);

  useEffect(() => {
    const activeIds = new Set(assets.map((asset) => asset.id));
    for (const [id, thumbs] of Object.entries(thumbsRef.current)) {
      if (activeIds.has(id)) continue;
      revokeThumbs(thumbs);
      delete thumbsRef.current[id];
      setThumbsByAsset((current) => {
        if (!(id in current)) return current;
        const next = { ...current };
        delete next[id];
        return next;
      });
    }
    for (const id of Object.keys(peaksRef.current)) {
      if (activeIds.has(id)) continue;
      delete peaksRef.current[id];
      setPeaksByAsset((current) => {
        if (!(id in current)) return current;
        const next = { ...current };
        delete next[id];
        return next;
      });
    }

    for (const asset of assets) {
      if (!asset.online) continue;

      if (!(asset.id in thumbsRef.current) && !thumbsPendingRef.current.has(asset.id)) {
        thumbsPendingRef.current.add(asset.id);
        void extractThumbnails(asset, { count: 10, width: 160 }).then((thumbs) => {
          thumbsPendingRef.current.delete(asset.id);
          if (!mountedRef.current) {
            revokeThumbs(thumbs);
            return;
          }
          if (thumbs.length === 0) return;
          thumbsRef.current[asset.id] = thumbs;
          setThumbsByAsset((current) => ({ ...current, [asset.id]: thumbs }));
        });
      }

      if (!(asset.id in peaksRef.current) && !peaksPendingRef.current.has(asset.id)) {
        peaksPendingRef.current.add(asset.id);
        void extractAudioPeaks(asset).then((peaks) => {
          peaksPendingRef.current.delete(asset.id);
          if (!mountedRef.current) return;
          peaksRef.current[asset.id] = peaks;
          setPeaksByAsset((current) => ({ ...current, [asset.id]: peaks }));
        });
      }
    }
  }, [assets]);

  // Master clock. The active `<video>` is slaved to this clock, not the reverse,
  // so gaps and cuts advance at wall speed while a stalled decoder is corrected.
  useEffect(() => {
    if (!playing) {
      for (const video of poolRef.current.values()) video.pause();
      return;
    }

    let raf = 0;
    let last = performance.now();
    let lastUi = 0;

    const step = (now: number) => {
      const dt = Math.min(0.25, (now - last) / 1000);
      last = now;
      const current = docRef.current;
      const end = timelineEnd(current.tracks);
      let time = playheadRef.current + dt * rateRef.current;

      const range = inOutRef.current;
      if (
        loopRef.current &&
        range.in !== null &&
        range.out !== null &&
        range.out > range.in &&
        time >= range.out
      ) {
        time = range.in;
        playheadRef.current = time;
        syncPreview(time, true);
      } else if (time >= end) {
        time = end;
        playheadRef.current = time;
        setCurrentTime(time);
        playingRef.current = false;
        setPlaying(false);
        syncPreview(time, false);
        return;
      }

      playheadRef.current = time;
      syncPreview(time, true);
      if (now - lastUi > 50) {
        lastUi = now;
        setCurrentTime(time);
      }
      raf = requestAnimationFrame(step);
    };

    last = performance.now();
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, syncPreview]);

  // Autosave the document ~1 s after the last edit.
  useEffect(() => {
    if (!booted) return;
    const handle = window.setTimeout(() => {
      const contents = wrapAutosave(
        serializeProject(projectName, docRef.current.assets, docRef.current.tracks, paramsRef.current),
        projectPathRef.current,
        signature !== savedSignature,
      );
      void writeAutosave(contents)
        .then(() => setAutosavedAt(Date.now()))
        .catch(() => undefined);
    }, 900);
    return () => window.clearTimeout(handle);
  }, [booted, projectName, savedSignature, signature]);

  const seekTo = useCallback(
    (value: number) => {
      const end = timelineEnd(docRef.current.tracks);
      const target = Math.max(0, Math.min(end, value));
      playheadRef.current = target;
      setCurrentTime(target);
      syncPreview(target, playingRef.current);
    },
    [syncPreview],
  );

  const togglePlay = useCallback(() => {
    const end = timelineEnd(docRef.current.tracks);
    if (playingRef.current) {
      playingRef.current = false;
      setPlaying(false);
      for (const video of poolRef.current.values()) video.pause();
      return;
    }
    if (end <= 0) return;
    if (playheadRef.current >= end - 0.001) {
      const start = inOutRef.current.in ?? 0;
      playheadRef.current = start;
      setCurrentTime(start);
    }
    playingRef.current = true;
    setPlaying(true);
  }, []);

  const stepFrame = useCallback(
    (direction: number) => {
      seekTo(playheadRef.current + direction * FRAME);
    },
    [seekTo],
  );

  const showPattern = useCallback(() => {
    modeRef.current = "pattern";
    surfaceModeRef.current = "pattern";
    setMode("pattern");
    rendererRef.current?.setMode("pattern");
    for (const video of poolRef.current.values()) video.pause();
  }, []);

  const showTimeline = useCallback(() => {
    modeRef.current = "video";
    setMode("video");
    syncPreview(playheadRef.current, playingRef.current);
  }, [syncPreview]);

  const commitImport = useCallback(
    (created: MediaAsset[]) => {
      if (created.length === 0) return;
      const firstImport = docRef.current.assets.length === 0;
      const nextTracks = created.reduce((next, asset) => appendAsset(next, asset), docRef.current.tracks);
      setDoc(
        (current) => ({
          assets: [...current.assets, ...created],
          tracks: created.reduce((next, asset) => appendAsset(next, asset), current.tracks),
        }),
        `import:${created.map((asset) => asset.id).join(",")}`,
      );
      setActiveAssetId(created[0].id);

      if (firstImport) {
        const span = Math.max(created[0].duration, 1);
        const width = Math.max(window.innerWidth - 220, 480);
        setPps(Math.max(0.4, Math.min(60, width / span)));
        const firstClip = nextTracks
          .flatMap((track) => track.clips)
          .find((clip) => clip.assetId === created[0].id && clip.kind === "video");
        setSelectedClipIds(firstClip ? [firstClip.id] : []);
        playheadRef.current = 0;
        setCurrentTime(0);
        modeRef.current = "video";
        setMode("video");
        playingRef.current = true;
        setPlaying(true);
      }
    },
    [setDoc],
  );

  const importPaths = useCallback(async () => {
    if (!isTauri()) {
      fileInputRef.current?.click();
      return;
    }
    setImporting(true);
    try {
      const picks = await pickMediaPaths();
      const created: MediaAsset[] = [];
      for (const pick of picks) {
        const url = mediaUrlForPath(pick.path);
        const info = await probeMedia(url);
        if (!info) {
          setNotice(`Could not read ${pick.name}`);
          continue;
        }
        created.push({
          id: uid("asset"),
          name: pick.name,
          url,
          path: pick.path,
          online: true,
          duration: info.duration,
          width: info.width,
          height: info.height,
          sizeBytes: pick.sizeBytes,
          addedAt: Date.now(),
        });
      }
      commitImport(created);
    } catch (error) {
      setNotice(`Import failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setImporting(false);
    }
  }, [commitImport]);

  const importFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      setImporting(true);
      try {
        const created: MediaAsset[] = [];
        for (const file of files) {
          const looksLikeVideo =
            file.type.startsWith("video/") || /\.(mp4|m4v|mov|webm|mkv|avi)$/i.test(file.name);
          if (!looksLikeVideo) continue;

          const dropped = (file as File & { path?: string }).path ?? null;
          const path = dropped && isTauri() ? dropped : null;
          const url = path ? mediaUrlForPath(path) : URL.createObjectURL(file);
          const info = await probeMedia(url);
          if (!info) {
            if (!path) URL.revokeObjectURL(url);
            continue;
          }
          if (!path) objectUrlsRef.current.push(url);
          created.push({
            id: uid("asset"),
            name: file.name,
            url,
            path,
            online: true,
            duration: info.duration,
            width: info.width,
            height: info.height,
            sizeBytes: file.size,
            addedAt: Date.now(),
          });
        }
        commitImport(created);
      } finally {
        setImporting(false);
      }
    },
    [commitImport],
  );

  const addAssetToTimeline = useCallback(
    (asset: MediaAsset) => {
      setDoc(
        (current) => ({ ...current, tracks: appendAsset(current.tracks, asset) }),
        `append:${asset.id}:${Date.now()}`,
      );
    },
    [setDoc],
  );

  const activateAsset = useCallback(
    (asset: MediaAsset) => {
      setActiveAssetId(asset.id);
      for (const track of docRef.current.tracks) {
        const clip = track.clips.find((candidate) => candidate.assetId === asset.id);
        if (!clip) continue;
        setSelectedClipIds([clip.id]);
        playheadRef.current = clip.start;
        setCurrentTime(clip.start);
        modeRef.current = "video";
        setMode("video");
        syncPreview(clip.start, false);
        return;
      }
      if (!asset.online) setNotice(`${asset.name} is offline — source path missing`);
      else setNotice(`${asset.name} is not on the timeline yet`);
    },
    [syncPreview],
  );

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      setDragging(false);
      const files = Array.from(event.dataTransfer.files ?? []);
      if (files.length > 0) void importFiles(files);
    },
    [importFiles],
  );

  const selectClip = useCallback(
    (
      clipId: string | null,
      _trackId: string | null,
      modifiers?: { toggle?: boolean; range?: boolean },
    ) => {
      if (!clipId) {
        setSelectedClipIds([]);
        return;
      }
      setSelectedClipIds((current) => {
        if (modifiers?.toggle) {
          if (current.includes(clipId)) return current.filter((id) => id !== clipId);
          return [...current, clipId];
        }
        if (modifiers?.range) {
          const anchorId = current[current.length - 1];
          const anchor = anchorId ? findClip(docRef.current.tracks, anchorId) : null;
          const clicked = findClip(docRef.current.tracks, clipId);
          if (anchor && clicked && anchor.track.id === clicked.track.id) {
            const track = clicked.track;
            const from = track.clips.findIndex((clip) => clip.id === anchor.clip.id);
            const to = track.clips.findIndex((clip) => clip.id === clipId);
            if (from >= 0 && to >= 0) {
              const lo = Math.min(from, to);
              const hi = Math.max(from, to);
              const range = track.clips.slice(lo, hi + 1).map((clip) => clip.id);
              const merged = Array.from(new Set([...current, ...range]));
              return [...merged.filter((id) => id !== clipId), clipId];
            }
          }
          return current.includes(clipId)
            ? [...current.filter((id) => id !== clipId), clipId]
            : [...current, clipId];
        }
        return [clipId];
      });
    },
    [],
  );

  const moveClip = useCallback(
    (clipId: string, start: number, groupIds: string[] = []) => {
      setDoc((current) => {
        const target = findClip(current.tracks, clipId);
        if (!target) return current;
        const nextStart = Math.max(0, start);
        const delta = nextStart - target.clip.start;
        if (Math.abs(delta) < 0.0001) return current;

        // Expand the dragged group to include linked audio/video twins, then
        // clamp the whole group so nothing crosses zero.
        const movingIds = new Set<string>();
        const roots = groupIds.length > 0 ? groupIds : [clipId];
        for (const id of roots) {
          const found = findClip(current.tracks, id);
          if (!found) continue;
          for (const twin of linkedTwinIds(current.tracks, found.clip)) movingIds.add(twin);
        }
        if (movingIds.size === 0) return current;

        let minStart = Number.POSITIVE_INFINITY;
        for (const track of current.tracks) {
          for (const clip of track.clips) {
            if (movingIds.has(clip.id)) minStart = Math.min(minStart, clip.start);
          }
        }
        const applied = Number.isFinite(minStart) ? Math.max(delta, -minStart) : delta;
        if (Math.abs(applied) < 0.0001) return current;

        return {
          ...current,
          tracks: current.tracks.map((track) => ({
            ...track,
            clips: track.clips.map((clip) =>
              movingIds.has(clip.id) ? { ...clip, start: Math.max(0, clip.start + applied) } : clip,
            ),
          })),
        };
      }, `move:${clipId}`);
    },
    [setDoc],
  );

  const trimClip = useCallback(
    (clipId: string, patch: TrimPatch, edge: "left" | "right") => {
      setDoc((current) => {
        const target = findClip(current.tracks, clipId);
        if (!target) return current;
        const deltaIn = patch.inPoint - target.clip.inPoint;
        const targetStart = target.clip.start;
        return {
          ...current,
          tracks: current.tracks.map((track) => ({
            ...track,
            clips: track.clips.map((clip) => {
              if (clip.id === clipId) {
                return {
                  ...clip,
                  start: patch.start,
                  duration: patch.duration,
                  inPoint: patch.inPoint,
                };
              }
              const twin =
                clip.assetId === target.clip.assetId && Math.abs(clip.start - targetStart) < 0.01;
              if (!twin) return clip;
              return {
                ...clip,
                start: patch.start,
                duration: patch.duration,
                inPoint: Math.max(0, clip.inPoint + deltaIn),
              };
            }),
          })),
        };
      }, `trim:${clipId}:${edge}`);
    },
    [setDoc],
  );

  const splitClip = useCallback(
    (clipId: string) => {
      const cut = playheadRef.current;
      setDoc((current) => {
        const target = findClip(current.tracks, clipId);
        if (!target) return current;
        const clip = target.clip;
        if (!(cut > clip.start + 0.02 && cut < clip.start + clip.duration - 0.02)) return current;
        const twins = linkedTwinIds(current.tracks, clip);
        return {
          ...current,
          tracks: current.tracks.map((track) => {
            const next: TimelineClip[] = [];
            for (const entry of track.clips) {
              if (twins.has(entry.id)) {
                next.push({ ...entry, duration: cut - entry.start });
                next.push({
                  ...entry,
                  id: uid("clip"),
                  start: cut,
                  duration: entry.start + entry.duration - cut,
                  inPoint: entry.inPoint + (cut - entry.start),
                });
              } else {
                next.push(entry);
              }
            }
            return { ...track, clips: next };
          }),
        };
      }, `split:${clipId}:${cut.toFixed(3)}`);
    },
    [setDoc],
  );

  const deleteClip = useCallback(
    (ripple: boolean) => {
      const roots = selectedClipIds.length > 0 ? selectedClipIds : selectedClipId ? [selectedClipId] : [];
      if (roots.length === 0) return;
      setDoc((current) => {
        const removeIds = new Set<string>();
        for (const id of roots) {
          const found = findClip(current.tracks, id);
          if (!found) continue;
          for (const twin of linkedTwinIds(current.tracks, found.clip)) removeIds.add(twin);
        }
        if (removeIds.size === 0) return current;

        return {
          ...current,
          tracks: current.tracks.map((track) => {
            if (!track.clips.some((clip) => removeIds.has(clip.id))) return track;
            const removed = track.clips
              .filter((clip) => removeIds.has(clip.id))
              .map((clip) => ({ start: clip.start, end: clip.start + clip.duration }))
              .sort((a, b) => a.start - b.start);
            const kept = track.clips.filter((clip) => !removeIds.has(clip.id));
            if (!ripple) return { ...track, clips: kept };
            return {
              ...track,
              clips: kept.map((clip) => {
                let shift = 0;
                for (const span of removed) {
                  if (span.end <= clip.start + 1e-6) shift += span.end - span.start;
                }
                return shift > 0 ? { ...clip, start: Math.max(0, clip.start - shift) } : clip;
              }),
            };
          }),
        };
      }, `delete:${roots.join(",")}:${ripple ? "ripple" : "blade"}`);
      setSelectedClipIds([]);
    },
    [selectedClipId, selectedClipIds, setDoc],
  );

  const splitAtPlayhead = useCallback(() => {
    const time = playheadRef.current;
    const current = docRef.current;
    const roots =
      selectedClipIds.length > 0
        ? selectedClipIds
        : current.tracks
            .flatMap((track) => track.clips)
            .filter((clip) => time > clip.start + 0.02 && time < clip.start + clip.duration - 0.02)
            .map((clip) => clip.id);
    if (roots.length === 0) return;
    setDoc((doc) => {
      const targets = new Set<string>();
      for (const id of roots) {
        const found = findClip(doc.tracks, id);
        if (!found) continue;
        const clip = found.clip;
        if (!(time > clip.start + 0.02 && time < clip.start + clip.duration - 0.02)) continue;
        for (const twin of linkedTwinIds(doc.tracks, clip)) targets.add(twin);
      }
      if (targets.size === 0) return doc;
      return {
        ...doc,
        tracks: doc.tracks.map((track) => {
          const next: TimelineClip[] = [];
          for (const entry of track.clips) {
            if (!targets.has(entry.id)) {
              next.push(entry);
              continue;
            }
            next.push({ ...entry, duration: Math.max(MIN_CLIP, time - entry.start) });
            next.push({
              ...entry,
              id: uid("clip"),
              start: time,
              duration: Math.max(MIN_CLIP, entry.start + entry.duration - time),
              inPoint: entry.inPoint + (time - entry.start),
            });
          }
          return { ...track, clips: next };
        }),
      };
    }, `split:${time.toFixed(3)}`);
  }, [selectedClipIds, setDoc]);

  const addTrack = useCallback(() => {
    setDoc((current) => {
      const videoTracks = current.tracks.filter((track) => track.kind === "video");
      const name = `V${videoTracks.length + 1}`;
      return {
        ...current,
        tracks: [
          { id: name, name, kind: "video", muted: false, locked: false, clips: [] },
          ...current.tracks,
        ],
      };
    });
  }, [setDoc]);

  const toggleTrack = useCallback(
    (trackId: string, field: "muted" | "locked") => {
      setDoc((current) => ({
        ...current,
        tracks: current.tracks.map((track) =>
          track.id === trackId ? { ...track, [field]: !track[field] } : track,
        ),
      }));
    },
    [setDoc],
  );

  const handleVolume = useCallback((value: number) => {
    volumeRef.current = value;
    setVolume(value);
    for (const video of poolRef.current.values()) video.volume = value;
  }, []);

  const handleMuted = useCallback((value: boolean) => {
    setMuted(value);
  }, []);

  const handleRate = useCallback((rate: number) => {
    rateRef.current = rate;
    setPlaybackRate(rate);
    for (const video of poolRef.current.values()) video.playbackRate = rate;
  }, []);

  const clearRange = useCallback(() => {
    setInPoint(null);
    setOutPoint(null);
  }, []);

  const copyReport = useCallback(async () => {
    const report = {
      app: "qovr",
      spike: "timeline-playback",
      timestamp: new Date().toISOString(),
      project: projectName,
      projectPath,
      gpuState,
      gpuError: gpuError || undefined,
      mode,
      selectedClip: selectedClip?.label,
      assets: assets.length,
      clips: clipCount,
      timelineEnd: contentEnd,
      seekMs: seekMs ?? undefined,
      capabilities,
      stats,
      userAgent: navigator.userAgent,
    };
    const ok = await copyText(JSON.stringify(report, null, 2));
    setCopied(ok);
    if (ok) window.setTimeout(() => setCopied(false), 2000);
  }, [
    assets.length,
    capabilities,
    clipCount,
    contentEnd,
    gpuError,
    gpuState,
    mode,
    projectName,
    projectPath,
    seekMs,
    selectedClip?.label,
    stats,
  ]);

  const applyLoaded = useCallback(
    (loaded: LoadedProject, filePath: string | null, wasDirty: boolean) => {
      playingRef.current = false;
      setPlaying(false);
      for (const video of poolRef.current.values()) video.pause();
      activeVideoRef.current = null;

      resetHistory({ assets: loaded.assets, tracks: loaded.tracks });
      setParams(loaded.look);
      paramsRef.current = loaded.look;
      rendererRef.current?.setParams(loaded.look);
      setProjectName(loaded.name);
      projectPathRef.current = filePath;
      setProjectPath(filePath);
      if (filePath) {
        setRecent(rememberRecentProject({ path: filePath, name: loaded.name }));
      }
      setSelectedClipIds([]);
      setActiveAssetId(loaded.assets.find((asset) => asset.online)?.id ?? null);
      setInPoint(null);
      setOutPoint(null);
      playheadRef.current = 0;
      setCurrentTime(0);
      setSavedSignature(
        wasDirty
          ? UNSAVED_SIGNATURE
          : projectSignature(loaded.name, loaded.assets, loaded.tracks, loaded.look),
      );

      const end = timelineEnd(loaded.tracks);
      if (end > 0) {
        const width = Math.max(window.innerWidth - 220, 480);
        setPps(Math.max(0.4, Math.min(160, width / end)));
      }
      modeRef.current = "video";
      setMode("video");
      syncPreview(0, false);
    },
    [resetHistory, syncPreview],
  );

  // Restore the autosave once on boot; fall back to an empty, clean project.
  useEffect(() => {
    if (restoreAttemptedRef.current) return;
    restoreAttemptedRef.current = true;
    let cancelled = false;

    void (async () => {
      let restored = false;
      try {
        const raw = await readAutosave();
        if (raw && !cancelled) {
          const envelope = parseAutosave(raw);
          if (envelope) {
            const loaded = await hydrateProject(envelope.project);
            if (
              loaded &&
              !cancelled &&
              (loaded.assets.length > 0 || loaded.tracks.some((track) => track.clips.length > 0))
            ) {
              applyLoaded(loaded, envelope.filePath, envelope.dirty);
              restored = true;
              setNotice("restored autosave");
            }
          }
        }
      } catch {
        // Corrupt autosave is ignored; boot still completes.
      }
      if (cancelled) return;
      setBooted(true);
      if (!restored) {
        setSavedSignature(
          projectSignature(DEFAULT_PROJECT_NAME, [], initialTracks(), DEFAULT_PARAMS),
        );
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [applyLoaded]);

  const saveProject = useCallback(
    async (saveAs: boolean) => {
      try {
        const contents = serializeProject(
          projectName,
          docRef.current.assets,
          docRef.current.tracks,
          paramsRef.current,
        );
        const target = await saveProjectFile(
          contents,
          saveAs ? null : projectPathRef.current,
          projectName || DEFAULT_PROJECT_NAME,
        );
        if (!target) return;
        const name = fileStem(target);
        const resolved = isTauri() ? target : null;
        projectPathRef.current = resolved;
        setProjectPath(resolved);
        setProjectName(name);
        setSavedSignature(
          projectSignature(name, docRef.current.assets, docRef.current.tracks, paramsRef.current),
        );
        if (resolved) setRecent(rememberRecentProject({ path: resolved, name }));
        setNotice(`saved ${fileStem(target)}.qovr`);
      } catch (error) {
        setNotice(`Save failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
    [projectName],
  );

  const openProject = useCallback(async () => {
    try {
      const picked = await openProjectFile();
      if (!picked) return;
      const loaded = await hydrateProject(picked.text);
      if (!loaded) {
        setNotice("That file is not a QOVR project");
        return;
      }
      applyLoaded(loaded, picked.path, false);
      setNotice(`opened ${loaded.name}`);
    } catch (error) {
      setNotice(`Open failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, [applyLoaded]);

  const newProject = useCallback(() => {
    if (dirty && !window.confirm("Discard unsaved changes and start a new project?")) return;
    playingRef.current = false;
    setPlaying(false);
    for (const video of poolRef.current.values()) video.pause();
    activeVideoRef.current = null;

    const tracksNext = initialTracks();
    resetHistory({ assets: [], tracks: tracksNext });
    setParams(DEFAULT_PARAMS);
    paramsRef.current = DEFAULT_PARAMS;
    rendererRef.current?.setParams(DEFAULT_PARAMS);
    setProjectName(DEFAULT_PROJECT_NAME);
    projectPathRef.current = null;
    setProjectPath(null);
    setSelectedClipIds([]);
    setActiveAssetId(null);
    setInPoint(null);
    setOutPoint(null);
    playheadRef.current = 0;
    setCurrentTime(0);
    setPps(14);
    setAutosavedAt(null);
    setSavedSignature(projectSignature(DEFAULT_PROJECT_NAME, [], tracksNext, DEFAULT_PARAMS));
    modeRef.current = "video";
    surfaceModeRef.current = "blank";
    setMode("video");
    rendererRef.current?.setMode("blank");
    setNotice("new project");
    void clearAutosave();
  }, [dirty, resetHistory]);

  const undoEdit = useCallback(() => {
    undo();
  }, [undo]);

  const redoEdit = useCallback(() => {
    redo();
  }, [redo]);

  const openExport = useCallback(() => setDialog("export"), []);
  const ensureInspector = useCallback(() => setPanels((p) => ({ ...p, inspector: true })), []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.closest("input, textarea, select, [contenteditable='true']")
      ) {
        return;
      }
      // A focused button keeps Space/Enter for activation, but should not
      // swallow global shortcuts such as Ctrl+S or Delete.
      if (
        target instanceof HTMLElement &&
        target.closest("button") &&
        (event.key === " " || event.key === "Enter")
      ) {
        return;
      }
      if (!splashDone) return;
      if (screen !== "editor") return;
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();

      if (mod && key === "s") {
        event.preventDefault();
        void saveProject(event.shiftKey);
        return;
      }
      if (mod && key === "o") {
        event.preventDefault();
        void openProject();
        return;
      }
      if (mod && key === "n") {
        event.preventDefault();
        newProject();
        return;
      }
      if (mod && key === "z") {
        event.preventDefault();
        if (event.shiftKey) redoEdit();
        else undoEdit();
        return;
      }
      if (mod && key === "y") {
        event.preventDefault();
        redoEdit();
        return;
      }
      if (mod && key === "e") {
        event.preventDefault();
        setDialog("export");
        return;
      }
      if (mod && key === "i") {
        event.preventDefault();
        void importPaths();
        return;
      }
      if (event.key === "Escape") {
        setDialog(null);
        setSelectedClipIds([]);
        return;
      }
      if (event.key === "?") {
        event.preventDefault();
        setDialog("shortcuts");
        return;
      }

      switch (event.key) {
        case " ":
          event.preventDefault();
          togglePlay();
          break;
        case "ArrowLeft":
          event.preventDefault();
          if (event.shiftKey) seekTo(playheadRef.current - 1);
          else stepFrame(-1);
          break;
        case "ArrowRight":
          event.preventDefault();
          if (event.shiftKey) seekTo(playheadRef.current + 1);
          else stepFrame(1);
          break;
        case "Home":
          event.preventDefault();
          seekTo(0);
          break;
        case "End":
          event.preventDefault();
          seekTo(contentEnd);
          break;
        case "i":
        case "I":
          setInPoint(playheadRef.current);
          break;
        case "o":
        case "O":
          setOutPoint(playheadRef.current);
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
          event.preventDefault();
          deleteClip(event.shiftKey);
          break;
        default:
          break;
      }
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    clearRange,
    contentEnd,
    deleteClip,
    importPaths,
    newProject,
    openProject,
    redoEdit,
    saveProject,
    screen,
    seekTo,
    splashDone,
    splitAtPlayhead,
    stepFrame,
    togglePlay,
    undoEdit,
  ]);

  const onSplashDone = useCallback(() => setSplashDone(true), []);

  useEffect(() => {
    setRecent(readRecentProjects());
  }, []);

  const enterEditor = useCallback(() => setScreen("editor"), []);

  const goHome = useCallback(() => {
    playingRef.current = false;
    setPlaying(false);
    for (const video of poolRef.current.values()) video.pause();
    activeVideoRef.current = null;
    setScreen("home");
  }, []);

  const openNewFromHome = useCallback(() => {
    newProject();
    setScreen("editor");
  }, [newProject]);

  const importFromHome = useCallback(() => {
    setScreen("editor");
    window.setTimeout(() => void importPaths(), 60);
  }, [importPaths]);

  const openFromHome = useCallback(() => {
    setScreen("editor");
    window.setTimeout(() => void openProject(), 60);
  }, [openProject]);

  const openRecentProject = useCallback(
    async (path: string) => {
      try {
        const picked = await loadProjectAt(path);
        const loaded = await hydrateProject(picked.text);
        if (!loaded) {
          setNotice("That file is not a QOVR project");
          setRecent(forgetRecentProject(path));
          return;
        }
        setScreen("editor");
        applyLoaded(loaded, picked.path, false);
        setNotice(`opened ${loaded.name}`);
      } catch (error) {
        setNotice(`Open failed: ${error instanceof Error ? error.message : String(error)}`);
        setRecent(forgetRecentProject(path));
      }
    },
    [applyLoaded],
  );

  const forgetRecent = useCallback((path: string) => {
    setRecent(forgetRecentProject(path));
  }, []);

  const statusLabel =
    gpuState === "ready"
      ? "WebGPU ready"
      : gpuState === "init"
        ? "Starting GPU…"
        : "WebGPU unavailable";

  const sourceLabel = mode === "pattern" ? "pattern" : activeClip ? "timeline" : "blank";

  const autosaveLabel = notice
    ? notice
    : autosavedAt
      ? `autosaved ${formatClock(new Date(autosavedAt))}`
      : dirty
        ? "unsaved changes"
        : "saved";

  const menus: MenuDef[] = [
    {
      label: "File",
      items: [
        { label: "New Project", shortcut: "Ctrl+N", onSelect: newProject },
        { label: "Open Project…", shortcut: "Ctrl+O", onSelect: () => void openProject() },
        { separator: true },
        { label: "Save Project", shortcut: "Ctrl+S", onSelect: () => void saveProject(false) },
        { label: "Save As…", shortcut: "Ctrl+Shift+S", onSelect: () => void saveProject(true) },
        { separator: true },
        {
          label: "Import Media…",
          shortcut: "Ctrl+I",
          onSelect: () => void importPaths(),
        },
        { label: "Export…", shortcut: "Ctrl+E", onSelect: openExport },
        { separator: true },
        { label: "Project Settings", disabled: true },
      ],
    },
    {
      label: "Edit",
      items: [
        {
          label: "Undo",
          shortcut: "Ctrl+Z",
          onSelect: undoEdit,
          disabled: !canUndo,
        },
        {
          label: "Redo",
          shortcut: "Ctrl+Shift+Z",
          onSelect: redoEdit,
          disabled: !canRedo,
        },
        { separator: true },
        { label: "Split at Playhead", shortcut: "S", onSelect: splitAtPlayhead },
        {
          label: "Delete Clip",
          shortcut: "Del",
          onSelect: () => deleteClip(false),
          disabled: selectedClipIds.length === 0,
        },
        {
          label: "Ripple Delete",
          shortcut: "Shift+Del",
          onSelect: () => deleteClip(true),
          disabled: selectedClipIds.length === 0,
        },
        { separator: true },
        {
          label: "Deselect",
          shortcut: "Esc",
          onSelect: () => setSelectedClipIds([]),
          disabled: selectedClipIds.length === 0,
        },
      ],
    },
    {
      label: "Clip",
      items: [
        { label: "Set In", shortcut: "I", onSelect: () => setInPoint(playheadRef.current) },
        { label: "Set Out", shortcut: "O", onSelect: () => setOutPoint(playheadRef.current) },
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
        { label: "Zoom Out", onSelect: () => setPps((value) => Math.max(0.4, value / 1.3)) },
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
          label: "Timeline Preview",
          checked: mode === "video",
          onSelect: showTimeline,
          disabled: contentEnd <= 0,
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
      {splashDone && screen === "home" && (
        <Home
          projectName={projectName}
          clipCount={clipCount}
          assetCount={assets.length}
          hasProject={assets.length > 0 || clipCount > 0}
          dirty={dirty}
          recent={recent}
          onNew={openNewFromHome}
          onContinue={enterEditor}
          onOpen={openFromHome}
          onImport={importFromHome}
          onOpenRecent={(path) => void openRecentProject(path)}
          onForgetRecent={forgetRecent}
        />
      )}

      <header className="topbar">
        <button type="button" className="brand" onClick={goHome} title="Back to home">
          <span className="brand-mark">
            <LogoMark size={20} />
          </span>
          <span className="brand-name">QOVR</span>
        </button>

        <MenuBar menus={menus} />

        <div className="topbar-center">
          <span className={`proj-dot ${dirty ? "dirty" : ""}`} aria-hidden="true" />
          <span className="proj-name" title={projectPath ?? "not saved yet"}>
            {projectName}
          </span>
          <span className="proj-tag">{dirty ? "edited" : "saved"}</span>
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
            activeAssetId={selectedClip?.assetId ?? activeAssetId}
            onActivate={activateAsset}
            onAddToTimeline={addAssetToTimeline}
            onImport={() => void importPaths()}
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
              <span className="stage-clip" title={selectedClip?.label ?? projectName}>
                {selectedClip?.label ?? projectName}
              </span>
              {activeAsset && (
                <span className="badge">
                  {activeAsset.width} × {activeAsset.height}
                </span>
              )}
              <span className={`source-mode ${sourceLabel}`}>{sourceLabel}</span>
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
            <div className="video-pool" ref={poolHostRef} aria-hidden="true" />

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

            {gpuState === "ready" && mode === "video" && contentEnd <= 0 && (
              <div className="stage-empty">
                <div className="empty-ring">
                  <Icon name="import" size={22} />
                </div>
                <strong>Drop media to begin</strong>
                <span>MP4 · MOV · MKV · WebM — stays on this machine</span>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => void importPaths()}
                >
                  Import media
                </button>
              </div>
            )}

            {gpuState === "ready" &&
              mode === "video" &&
              contentEnd > 0 &&
              !activeClip &&
              !playing && (
                <div className="stage-gap">
                  <span>No clip under playhead</span>
                </div>
              )}

            {showSafe && <div className="safe-frame" aria-hidden="true" />}

            <div className="stage-hud">
              <span>
                {mode === "pattern"
                  ? "procedural test pattern"
                  : activeClip
                    ? "timeline · GPU preview"
                    : "timeline · gap"}
              </span>
              <span>{stats ? `${stats.width}×${stats.height} · ${stats.fps.toFixed(0)} fps` : "—"}</span>
            </div>

            {dragging && <div className="drop-veil">Release to import</div>}
          </div>

          <div className="transport">
            <div className="tc-block">
              <span className="tc">{formatTimecode(currentTime)}</span>
              <span className="tc-sub">
                {formatTimecode(contentEnd)} · {playing ? "playing" : "paused"}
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
                disabled={contentEnd <= 0}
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
                onClick={() => seekTo(contentEnd)}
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
            clip={selectedClip}
            stats={stats}
            capabilities={capabilities}
            gpuState={gpuState}
            gpuError={gpuError}
            params={params}
            onParams={setParams}
            mode={mode}
            onMode={(next) => (next === "pattern" ? showPattern() : showTimeline())}
            volume={volume}
            onVolume={handleVolume}
            muted={muted}
            onMuted={handleMuted}
            playbackRate={playbackRate}
            onRate={handleRate}
            seekMs={seekMs}
            onCopyReport={() => void copyReport()}
            copied={copied}
            selectedCount={selectedClipIds.length}
          />
        )}
      </div>

      {panels.timeline && (
        <Timeline
          tracks={tracks}
          assets={assets}
          playhead={currentTime}
          duration={timelineDuration}
          pps={pps}
          onPps={setPps}
          selectedClipIds={selectedClipIds}
          onSelectClip={selectClip}
          onMoveClip={moveClip}
          onTrimClip={trimClip}
          onSplitClip={splitClip}
          onSeek={seekTo}
          playing={playing}
          inPoint={inPoint}
          outPoint={outPoint}
          snapping={snapping}
          onSnap={setSnapping}
          follow={follow}
          onFollow={setFollow}
          thumbsByAsset={thumbsByAsset}
          peaksByAsset={peaksByAsset}
          onAddTrack={addTrack}
          onDeleteClip={() => deleteClip(false)}
          canDelete={selectedClipIds.length > 0}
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
        <span className="status-item">{formatDuration(contentEnd)} timeline</span>
        <span className="status-item">{stats ? `${stats.fps.toFixed(0)} fps` : "— fps"}</span>
        <span className="status-item autosave" title={projectPath ?? "unsaved project"}>
          {autosaveLabel}
        </span>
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
          projectName={projectName}
          duration={contentEnd}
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
