import { useEffect, useMemo, useState } from "react";
import { formatDuration } from "../lib/format";
import { isTauri } from "../lib/project";
import {
  buildExportPlan,
  cancelExport,
  EXPORT_PRESETS,
  onExportProgress,
  pickExportPath,
  probeFfmpeg,
  startExport,
  type ExportProgress,
  type FfmpegInfo,
} from "../lib/export";
import type { MediaAsset, Track } from "../types";
import { Icon } from "./icons";

type DialogProps = {
  title: string;
  subtitle?: string;
  width?: number;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
};

function Modal({ title, subtitle, width = 560, onClose, children, footer }: DialogProps) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={onClose} role="presentation">
      <div
        className="modal"
        style={{ width: `min(${width}px, calc(100vw - 48px))` }}
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="modal-head">
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button type="button" className="icon-btn" onClick={onClose} title="Close">
            <Icon name="close" size={15} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function ExportDialog({
  onClose,
  projectName,
  duration,
  range,
  tracks,
  assets,
}: {
  onClose: () => void;
  projectName: string;
  duration: number;
  range: { in: number | null; out: number | null };
  tracks: Track[];
  assets: MediaAsset[];
}) {
  const [presetId, setPresetId] = useState("1080p60");
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ffmpeg, setFfmpeg] = useState<FfmpegInfo | null>(null);
  const [lastOutput, setLastOutput] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const preset = EXPORT_PRESETS.find((p) => p.id === presetId) ?? EXPORT_PRESETS[0];
  const start = range.in ?? 0;
  const end = range.out ?? duration;
  const span = Math.max(0, end - start);

  const assetsById = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);

  const planPreview = useMemo(
    () => buildExportPlan(tracks, assetsById, start, end),
    [assetsById, end, start, tracks],
  );

  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    probeFfmpeg()
      .then((info) => {
        if (alive) setFfmpeg(info);
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | null = null;
    onExportProgress((p) => {
      setProgress(p);
      if (p.phase === "done") {
        setRunning(false);
        setCancelling(false);
        setLastOutput(p.message.replace(/^Exported to\s+/i, ""));
      } else if (p.phase === "error" || p.phase === "cancelled") {
        setRunning(false);
        setCancelling(false);
        if (p.phase === "error") setError(p.message);
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const canExport = isTauri() && !running && span > 0.01 && planPreview.ready;

  const startExportNow = async () => {
    setError(null);
    setLastOutput(null);
    if (!isTauri()) {
      setError("Export is available in the desktop app (Tauri build).");
      return;
    }
    const built = buildExportPlan(tracks, assetsById, start, end);
    if (built.error) {
      setError(built.error);
      return;
    }
    const out = await pickExportPath(projectName);
    if (!out) return;
    setRunning(true);
    setCancelling(false);
    setProgress({ jobId: "", phase: "starting", progress: 0, outTimeSec: 0, fps: 0, speed: "", message: "Starting…" });
    try {
      const written = await startExport({
        outputPath: out,
        width: preset.width,
        height: preset.height,
        fps: preset.fps,
        segments: built.segments,
        audio: built.audio,
      });
      if (written) setLastOutput(written);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/cancel/i.test(msg)) setError(msg);
    } finally {
      setRunning(false);
      setCancelling(false);
    }
  };

  const pct = Math.round(Math.max(0, Math.min(1, progress?.progress ?? 0)) * 100);
  const status = progress?.message ?? (isTauri() ? "Ready to export." : "Export runs in the desktop app.");
  const dims = `${preset.width} × ${preset.height}`;
  const speedValue = Number.parseFloat((progress?.speed ?? "").replace(/[^\d.]/g, ""));
  const eta =
    running && Number.isFinite(speedValue) && speedValue > 0.01
      ? Math.max(0, span - (progress?.outTimeSec ?? 0)) / speedValue
      : null;
  const blackOnly = planPreview.segments.length > 0 && planPreview.segments.every((s) => s.path === null);
  const outputName = lastOutput ? lastOutput.split(/[\\/]/).pop() ?? lastOutput : null;

  return (
    <Modal
      title="Export"
      subtitle="Render the timeline to an MP4 file"
      onClose={() => {
        if (running) return;
        onClose();
      }}
      width={660}
      footer={
        <>
          <span className="foot-note" title={ffmpeg?.path}>
            <Icon name="info" size={13} />
            {ffmpeg ? `FFmpeg: ${ffmpeg.version.slice(0, 64)}` : "FFmpeg sidecar (local)"}
          </span>
          <div className="foot-actions">
            {running ? (
              <button
                type="button"
                className="btn"
                disabled={cancelling}
                onClick={() => {
                  setCancelling(true);
                  void cancelExport();
                }}
              >
                {cancelling ? "Cancelling…" : "Cancel export"}
              </button>
            ) : (
              <button type="button" className="btn" onClick={onClose}>
                Close
              </button>
            )}
            <button
              type="button"
              className="btn primary"
              disabled={!canExport}
              onClick={() => void startExportNow()}
              title={planPreview.error ?? undefined}
            >
              {running ? "Exporting…" : "Start export"}
            </button>
          </div>
        </>
      }
    >
      <div className="export-grid">
        <div className="export-fields">
          <div className="field-row">
            <label htmlFor="exp-format">Format</label>
            <select id="exp-format" defaultValue="mp4" disabled={running}>
              <option value="mp4">MP4 · H.264 (OpenH264) + AAC</option>
            </select>
          </div>
          <div className="field-row">
            <label htmlFor="exp-preset">Preset</label>
            <select id="exp-preset" value={presetId} onChange={(e) => setPresetId(e.currentTarget.value)} disabled={running}>
              {EXPORT_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
          <div className="field-row">
            <label>Range</label>
            <div className="field-static">{formatDuration(span)} {range.in != null || range.out != null ? "(in/out)" : "(full timeline)"}</div>
          </div>
          <div className="field-row">
            <label>Video cuts</label>
            <div className="field-static">{planPreview.segments.length} segment{planPreview.segments.length === 1 ? "" : "s"}</div>
          </div>
          <div className="field-row">
            <label>Audio clips</label>
            <div className="field-static">{planPreview.audio.length} mixed</div>
          </div>
          {blackOnly && !planPreview.error && (
            <p className="export-note">No visible clips in this range — the export will be black.</p>
          )}
          {planPreview.error && <p className="export-error">{planPreview.error}</p>}
          {error && <p className="export-error">{error}</p>}
          {lastOutput && !error && (
            <p className="export-ok" title={lastOutput}>
              Exported <strong>{outputName}</strong>
            </p>
          )}
        </div>

        <aside className="export-summary">
          <h3>{projectName}</h3>
          <dl className="kv compact">
            <dt>Range</dt>
            <dd>{formatDuration(span)}</dd>
            <dt>Output</dt>
            <dd>{dims}</dd>
            <dt>Rate</dt>
            <dd>{preset.fps} fps</dd>
            <dt>Status</dt>
            <dd>
              {running
                ? `${pct}%`
                : progress?.phase === "done"
                  ? "Done"
                  : progress?.phase === "cancelled"
                    ? "Cancelled"
                    : progress?.phase === "error"
                      ? "Failed"
                      : "Idle"}
            </dd>
            {eta !== null && (
              <>
                <dt>ETA</dt>
                <dd>~{formatDuration(eta)}</dd>
              </>
            )}
          </dl>
          <div className="export-bar">
            <span style={{ width: `${pct}%` }} />
          </div>
          <p className="empty-note">{status}</p>
        </aside>
      </div>
    </Modal>
  );
}

const SHORTCUTS: Array<[string, string]> = [
  ["Space", "Play / pause"],
  ["J / K / L", "Reverse / pause / forward"],
  ["← / →", "Step one frame"],
  ["Shift + ← / →", "Jump one second"],
  ["Home / End", "Start / end of clip"],
  ["I / O", "Set in / out point"],
  ["X", "Clear in and out"],
  ["S / Ctrl+B", "Split clip at playhead"],
  ["Delete / Backspace", "Delete selected clip (ripple)"],
  ["Ctrl + Z", "Undo"],
  ["Ctrl + Shift + Z", "Redo"],
  ["Ctrl + Mouse Wheel", "Zoom timeline at cursor"],
  ["Ctrl + I", "Import media"],
  ["Ctrl + O", "Open project"],
  ["Ctrl + S", "Save project"],
  ["Ctrl + Shift + S", "Save project as"],
  ["Ctrl + E", "Open export"],
  ["1 / 2 / 3", "Switch output / video / color tab"],
  ["?", "Show this list"],
];

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal
      title="Keyboard shortcuts"
      subtitle="The editing basics, mapped like an NLE"
      onClose={onClose}
      footer={
        <div className="foot-actions" style={{ marginLeft: "auto" }}>
          <button type="button" className="btn primary" onClick={onClose}>
            Got it
          </button>
        </div>
      }
    >
      <div className="shortcut-list">
        {SHORTCUTS.map(([keys, action]) => (
          <div key={action} className="shortcut-row">
            <span>{action}</span>
            <kbd>{keys}</kbd>
          </div>
        ))}
      </div>
    </Modal>
  );
}

export function AboutDialog({ onClose, adapter }: { onClose: () => void; adapter: string }) {
  return (
    <Modal
      title="About QOVR"
      onClose={onClose}
      width={460}
      footer={
        <div className="foot-actions" style={{ marginLeft: "auto" }}>
          <button type="button" className="btn primary" onClick={onClose}>
            Close
          </button>
        </div>
      }
    >
      <div className="about">
        <div className="about-mark">
          <span className="brand-name" style={{ fontSize: 28 }}>
            QOVR
          </span>
        </div>
        <p className="about-tag">A local-first video editor. No subscription. No watermark.</p>
        <dl className="kv">
          <dt>Version</dt>
          <dd>0.1.0-dev</dd>
          <dt>Renderer</dt>
          <dd>WebGPU / WGSL</dd>
          <dt>Adapter</dt>
          <dd>{adapter || "—"}</dd>
          <dt>Codec</dt>
          <dd>FFmpeg sidecar (LGPL)</dd>
          <dt>License</dt>
          <dd>MIT (app) · LGPL (FFmpeg sidecar)</dd>
        </dl>
      </div>
    </Modal>
  );
}
