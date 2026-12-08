import { useEffect, useState, type ReactNode } from "react";
import { formatDuration } from "../lib/format";
import { Icon, LogoMark } from "./icons";

function Modal({
  title,
  subtitle,
  onClose,
  children,
  footer,
  width = 560,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  footer: ReactNode;
  width?: number;
}) {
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
        style={{ width }}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="modal-head">
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button type="button" className="icon-btn" onClick={onClose} title="Close">
            <Icon name="close" size={16} />
          </button>
        </header>
        <div className="modal-body">{children}</div>
        <footer className="modal-foot">{footer}</footer>
      </div>
    </div>
  );
}

export function ExportDialog({
  onClose,
  projectName,
  duration,
  range,
  sourceWidth,
  sourceHeight,
}: {
  onClose: () => void;
  projectName: string;
  duration: number;
  range: { in: number | null; out: number | null };
  sourceWidth: number;
  sourceHeight: number;
}) {
  const [resolution, setResolution] = useState("source");
  const [fps, setFps] = useState("60");
  const [quality, setQuality] = useState(70);

  const start = range.in ?? 0;
  const end = range.out ?? duration;
  const span = Math.max(0, end - start);
  const bitrate = 6 + (quality / 100) * 22;
  const estimate = (bitrate * span) / 8;
  const dims =
    resolution === "source"
      ? `${sourceWidth || 1920} × ${sourceHeight || 1080}`
      : resolution === "1080"
        ? "1920 × 1080"
        : "1280 × 720";

  return (
    <Modal
      title="Export"
      subtitle="Render the timeline to a file"
      onClose={onClose}
      width={620}
      footer={
        <>
          <span className="foot-note">
            <Icon name="info" size={13} /> Encoder pipeline lands in spike 3
          </span>
          <div className="foot-actions">
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="btn primary" disabled title="Not wired yet">
              Start export
            </button>
          </div>
        </>
      }
    >
      <div className="export-grid">
        <div className="export-fields">
          <div className="field-row">
            <label htmlFor="exp-format">Format</label>
            <select id="exp-format" defaultValue="mp4">
              <option value="mp4">MP4 · H.264</option>
              <option value="mov" disabled>
                MOV · ProRes (later)
              </option>
              <option value="webm" disabled>
                WebM · VP9 (later)
              </option>
            </select>
          </div>
          <div className="field-row">
            <label htmlFor="exp-res">Resolution</label>
            <select id="exp-res" value={resolution} onChange={(event) => setResolution(event.currentTarget.value)}>
              <option value="source">Match source</option>
              <option value="1080">1080p</option>
              <option value="720">720p</option>
            </select>
          </div>
          <div className="field-row">
            <label htmlFor="exp-fps">Frame rate</label>
            <select id="exp-fps" value={fps} onChange={(event) => setFps(event.currentTarget.value)}>
              <option value="60">60 fps</option>
              <option value="30">30 fps</option>
              <option value="24">24 fps</option>
            </select>
          </div>
          <div className="field-row">
            <label htmlFor="exp-quality">Quality</label>
            <input
              id="exp-quality"
              type="range"
              min={0}
              max={100}
              value={quality}
              onChange={(event) => setQuality(Number(event.currentTarget.value))}
            />
          </div>
        </div>

        <aside className="export-summary">
          <h3>{projectName}</h3>
          <dl className="kv compact">
            <dt>Range</dt>
            <dd>{formatDuration(span)}</dd>
            <dt>Output</dt>
            <dd>{dims}</dd>
            <dt>Rate</dt>
            <dd>{fps} fps</dd>
            <dt>Est. size</dt>
            <dd>{estimate > 0 ? `~${Math.round(estimate)} MB` : "—"}</dd>
          </dl>
          <div className="export-bar">
            <span style={{ width: "0%" }} />
          </div>
          <p className="empty-note">
            Export will stream frames from the Rust render graph to the bundled FFmpeg sidecar.
            Preview and export share the same shader chain, so what you grade is what you get.
          </p>
        </aside>
      </div>
    </Modal>
  );
}

const SHORTCUTS: Array<[string, string]> = [
  ["Space", "Play / pause"],
  ["← / →", "Step one frame"],
  ["Shift + ← / →", "Jump one second"],
  ["Home / End", "Start / end of clip"],
  ["I / O", "Set in / out point"],
  ["X", "Clear in and out"],
  ["S", "Split clip at playhead"],
  ["Delete", "Delete selected clip"],
  ["B", "Blade tool"],
  ["Ctrl + E", "Open export"],
  ["?", "Shortcuts"],
  ["Esc", "Close dialog / deselect"],
];

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal
      title="Keyboard"
      subtitle="Everything that is wired in this build"
      onClose={onClose}
      width={520}
      footer={
        <div className="foot-actions end">
          <button type="button" className="btn primary" onClick={onClose}>
            Done
          </button>
        </div>
      }
    >
      <ul className="shortcut-list">
        {SHORTCUTS.map(([keys, action]) => (
          <li key={keys}>
            <span>{action}</span>
            <kbd>{keys}</kbd>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

export function AboutDialog({ onClose, adapter }: { onClose: () => void; adapter: string }) {
  return (
    <Modal
      title="About QOVR"
      onClose={onClose}
      width={480}
      footer={
        <div className="foot-actions end">
          <button type="button" className="btn primary" onClick={onClose}>
            Close
          </button>
        </div>
      }
    >
      <div className="about">
        <div className="about-mark">
          <LogoMark size={56} />
        </div>
        <h3>QOVR</h3>
        <p className="about-version">0.1.0 · spike 1 · preview pipeline</p>
        <p className="about-copy">
          A local-first, plugin-native video editor. No account, no subscription, no watermark, no
          telemetry. Your media and your project stay on this machine.
        </p>
        <div className="chips center">
          <span className="chip ok">Tauri 2</span>
          <span className="chip ok">React 19</span>
          <span className="chip ok">Rust core</span>
          <span className="chip ok">WebGPU</span>
          <span className="chip ok">FFmpeg sidecar</span>
        </div>
        <dl className="kv compact">
          <dt>Renderer</dt>
          <dd>{adapter || "detecting…"}</dd>
          <dt>License</dt>
          <dd>MIT · bundled FFmpeg is LGPL</dd>
        </dl>
      </div>
    </Modal>
  );
}
