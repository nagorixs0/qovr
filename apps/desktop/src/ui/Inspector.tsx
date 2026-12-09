import type { Capabilities } from "../spike/capabilities";
import type { PreviewMode, PreviewParams, PreviewStats } from "../spike/renderer";
import type { InspectorTab, MediaAsset, TimelineClip } from "../types";
import { formatBytes, formatDuration, formatTimecode } from "../lib/format";
import { Icon } from "./icons";

const TABS: Array<{ id: InspectorTab; label: string; icon: "sliders" | "sparkle" | "music" | "clock" | "cpu" }> = [
  { id: "video", label: "Video", icon: "sliders" },
  { id: "color", label: "Color", icon: "sparkle" },
  { id: "audio", label: "Audio", icon: "music" },
  { id: "speed", label: "Speed", icon: "clock" },
  { id: "diagnostics", label: "Stats", icon: "cpu" },
];

function Slider({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (value: number) => void;
}) {
  return (
    <label className="slider-row">
      <span className="slider-label">
        {label}
        <code>{display}</code>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
      />
    </label>
  );
}

export function Inspector({
  tab,
  onTab,
  asset,
  clip,
  stats,
  capabilities,
  gpuState,
  gpuError,
  params,
  onParams,
  mode,
  onMode,
  volume,
  onVolume,
  muted,
  onMuted,
  playbackRate,
  onRate,
  seekMs,
  onCopyReport,
  copied,
  selectedCount,
}: {
  tab: InspectorTab;
  onTab: (tab: InspectorTab) => void;
  asset: MediaAsset | null;
  clip: TimelineClip | null;
  stats: PreviewStats | null;
  capabilities: Capabilities | null;
  gpuState: "init" | "ready" | "error";
  gpuError: string;
  params: PreviewParams;
  onParams: (next: PreviewParams) => void;
  mode: PreviewMode;
  onMode: (mode: PreviewMode) => void;
  volume: number;
  onVolume: (value: number) => void;
  muted: boolean;
  onMuted: (value: boolean) => void;
  playbackRate: number;
  onRate: (value: number) => void;
  seekMs: number | null;
  onCopyReport: () => void;
  copied: boolean;
  selectedCount: number;
}) {
  return (
    <aside className="panel inspector">
      <div className="panel-tabs">
        {TABS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            className={`panel-tab ${tab === entry.id ? "active" : ""}`}
            onClick={() => onTab(entry.id)}
            title={entry.label}
          >
            <Icon name={entry.icon} size={15} />
            <span>{entry.label}</span>
          </button>
        ))}
      </div>

      <div className="panel-body">
        {tab === "video" && (
          <>
            <div className="panel-section">
              <div className="section-head">
                <span>Source</span>
                {asset && (
                  <span className={`badge ${asset.online ? "" : "bad"}`}>
                    {asset.online ? "linked" : "offline"}
                  </span>
                )}
              </div>
              {asset ? (
                <>
                  <p className="source-name" title={asset.name}>
                    {asset.name}
                  </p>
                  <dl className="kv compact">
                    <dt>Resolution</dt>
                    <dd>
                      {asset.width} × {asset.height}
                    </dd>
                    <dt>Duration</dt>
                    <dd>{formatDuration(asset.duration)}</dd>
                    <dt>Size</dt>
                    <dd>{formatBytes(asset.sizeBytes)}</dd>
                    <dt>Decode</dt>
                    <dd>hardware, WebView2</dd>
                  </dl>
                </>
              ) : (
                <p className="empty-note">No clip selected. Import media to inspect it.</p>
              )}
            </div>

            {selectedCount > 1 && (
              <div className="panel-section">
                <div className="section-head">
                  <span>Selection</span>
                  <span className="badge">{selectedCount} clips</span>
                </div>
                <p className="empty-note">
                  Move, delete and ripple delete act on every selected clip. This panel shows the
                  last-clicked clip.
                </p>
              </div>
            )}

            {clip && (
              <div className="panel-section">
                <div className="section-head">
                  <span>Clip</span>
                  <span className="badge">{formatDuration(clip.duration)}</span>
                </div>
                <dl className="kv compact">
                  <dt>Starts at</dt>
                  <dd>{formatTimecode(clip.start)}</dd>
                  <dt>Source in</dt>
                  <dd>{formatTimecode(clip.inPoint)}</dd>
                  <dt>Source out</dt>
                  <dd>{formatTimecode(clip.inPoint + clip.duration)}</dd>
                  <dt>Linked audio</dt>
                  <dd>{clip.kind === "video" ? "A1 mirror" : "V1 mirror"}</dd>
                </dl>
              </div>
            )}

            <div className="panel-section">
              <div className="section-head">
                <span>Preview source</span>
              </div>
              <div className="segmented wide">
                <button
                  type="button"
                  className={`seg ${mode === "pattern" ? "active" : ""}`}
                  onClick={() => onMode("pattern")}
                >
                  Test pattern
                </button>
                <button
                  type="button"
                  className={`seg ${mode === "video" ? "active" : ""}`}
                  onClick={() => onMode("video")}
                  disabled={!asset}
                >
                  Timeline
                </button>
              </div>
              <p className="empty-note">
                Timeline preview composites the topmost video track under the playhead. Blank gaps
                render black.
              </p>
            </div>

            <div className="panel-section">
              <div className="section-head">
                <span>Transform</span>
                <em className="tag">read-only</em>
              </div>
              <div className="field-grid">
                <label>
                  <span>Scale</span>
                  <input value="100%" readOnly disabled />
                </label>
                <label>
                  <span>Rotation</span>
                  <input value="0°" readOnly disabled />
                </label>
                <label>
                  <span>Position X</span>
                  <input value="0" readOnly disabled />
                </label>
                <label>
                  <span>Position Y</span>
                  <input value="0" readOnly disabled />
                </label>
              </div>
              <p className="empty-note">Keyframed transforms land with the compositor (spike 2).</p>
            </div>

            <div className="panel-section">
              <div className="section-head">
                <span>Preview source</span>
              </div>
              <div className="segmented wide">
                <button
                  type="button"
                  className={`seg ${mode === "pattern" ? "active" : ""}`}
                  onClick={() => onMode("pattern")}
                >
                  Test pattern
                </button>
                <button
                  type="button"
                  className={`seg ${mode === "video" ? "active" : ""}`}
                  onClick={() => onMode("video")}
                  disabled={!asset}
                >
                  Media
                </button>
              </div>
            </div>
          </>
        )}

        {tab === "color" && (
          <>
            <div className="panel-section">
              <div className="section-head">
                <span>Look</span>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() =>
                    onParams({ saturation: 0.12, vignette: 0.22, grain: 0.02, effect: true })
                  }
                >
                  Reset
                </button>
              </div>

              <label className="toggle-row">
                <span>
                  <strong>Enable look</strong>
                  <small>Bypass keeps the untouched frame</small>
                </span>
                <input
                  type="checkbox"
                  className="switch"
                  checked={params.effect}
                  onChange={(event) => {
                    const effect = event.currentTarget.checked;
                    onParams({ ...params, effect });
                  }}
                />
              </label>

              <Slider
                label="Saturation"
                value={params.saturation}
                min={-1}
                max={1}
                step={0.01}
                display={`${Math.round(params.saturation * 100)}%`}
                onChange={(saturation) => onParams({ ...params, saturation })}
              />
              <Slider
                label="Vignette"
                value={params.vignette}
                min={0}
                max={1}
                step={0.01}
                display={`${Math.round(params.vignette * 100)}%`}
                onChange={(vignette) => onParams({ ...params, vignette })}
              />
              <Slider
                label="Film grain"
                value={params.grain}
                min={0}
                max={0.15}
                step={0.005}
                display={params.grain.toFixed(3)}
                onChange={(grain) => onParams({ ...params, grain })}
              />
            </div>

            <div className="panel-section">
              <div className="section-head">
                <span>Signal</span>
              </div>
              <dl className="kv compact">
                <dt>Working space</dt>
                <dd>sRGB, 8-bit</dd>
                <dt>Pass order</dt>
                <dd>look → output</dd>
                <dt>Cost</dt>
                <dd>{stats ? `${stats.cpuMs.toFixed(2)} ms/frame` : "—"}</dd>
              </dl>
            </div>
            <p className="empty-note">
              Grading (LUTs, wheels, scopes) plugs into the same WGSL chain in spike 3.
            </p>
          </>
        )}

        {tab === "audio" && (
          <>
            <div className="panel-section">
              <div className="section-head">
                <span>Master</span>
              </div>
              <div className="audio-head">
                <button
                  type="button"
                  className={`icon-btn ${muted ? "danger" : ""}`}
                  onClick={() => onMuted(!muted)}
                  title={muted ? "Unmute" : "Mute"}
                >
                  <Icon name={muted ? "mute" : "volume"} size={16} />
                </button>
                <Slider
                  label="Level"
                  value={volume}
                  min={0}
                  max={1}
                  step={0.01}
                  display={`${Math.round(volume * 100)}%`}
                  onChange={onVolume}
                />
              </div>
              <div className="meter" aria-hidden="true">
                {Array.from({ length: 28 }, (_, index) => (
                  <i
                    key={index}
                    className={index < Math.round(volume * 20) ? "lit" : ""}
                    style={{ height: `${30 + ((index * 37) % 60)}%` }}
                  />
                ))}
              </div>
              <dl className="kv compact">
                <dt>Source audio</dt>
                <dd>AAC 48 kHz</dd>
                <dt>Sample rate</dt>
                <dd>48 000 Hz</dd>
              </dl>
            </div>
            <p className="empty-note">
              Multi-track mixing, per-clip gain and ducking arrive in spike 4. Master volume is live.
            </p>
          </>
        )}

        {tab === "speed" && (
          <>
            <div className="panel-section">
              <div className="section-head">
                <span>Constant speed</span>
                <span className="badge">{playbackRate.toFixed(2)}×</span>
              </div>
              <div className="rate-grid">
                {[0.25, 0.5, 1, 1.5, 2, 4].map((rate) => (
                  <button
                    key={rate}
                    type="button"
                    className={`rate ${Math.abs(playbackRate - rate) < 0.001 ? "active" : ""}`}
                    onClick={() => onRate(rate)}
                  >
                    {rate}×
                  </button>
                ))}
              </div>
              <div className="field-row">
                <label>Audio pitch</label>
                <select disabled defaultValue="preserve">
                  <option value="preserve">Preserve pitch</option>
                </select>
              </div>
            </div>
            <p className="empty-note">
              Speed ramps, curve editor and keyframes come with the time-remap engine (spike 6).
            </p>
          </>
        )}

        {tab === "diagnostics" && (
          <>
            <div className="panel-section">
              <div className="section-head">
                <span>GPU</span>
                <span className={`pill small ${gpuState === "ready" ? "ok" : gpuState === "error" ? "bad" : ""}`}>
                  <span className="dot" />
                  {gpuState === "ready" ? "WebGPU" : gpuState === "init" ? "init" : "error"}
                </span>
              </div>
              <dl className="kv compact">
                <dt>Adapter</dt>
                <dd title={stats?.adapter}>{stats?.adapter ?? "—"}</dd>
                <dt>Render target</dt>
                <dd>{stats ? `${stats.width} × ${stats.height}` : "—"}</dd>
                <dt>Source</dt>
                <dd>{stats?.mode ?? mode}</dd>
                <dt>WebGL2</dt>
                <dd className="truncate" title={capabilities?.webgl2 ?? ""}>
                  {capabilities?.webgl2 ?? "—"}
                </dd>
              </dl>
              {gpuState === "error" && <p className="error-text">{gpuError}</p>}
            </div>

            <div className="panel-section">
              <div className="section-head">
                <span>Frame budget</span>
              </div>
              <div className="stat-grid">
                <div className="stat">
                  <span className="stat-value">{stats ? stats.fps.toFixed(0) : "—"}</span>
                  <span className="stat-label">render fps</span>
                </div>
                <div className="stat">
                  <span className="stat-value">{stats ? stats.cpuMs.toFixed(2) : "—"}</span>
                  <span className="stat-label">cpu ms</span>
                </div>
                <div className="stat">
                  <span className="stat-value">{stats ? stats.uploadMs.toFixed(2) : "—"}</span>
                  <span className="stat-label">upload ms</span>
                </div>
                <div className="stat">
                  <span className="stat-value">{seekMs === null ? "—" : formatTimecode(seekMs / 1000)}</span>
                  <span className="stat-label">seek</span>
                </div>
                <div className="stat">
                  <span className="stat-value">{stats?.rendered ?? 0}</span>
                  <span className="stat-label">frames drawn</span>
                </div>
                <div className="stat">
                  <span className="stat-value">
                    {stats ? `${stats.dropped}/${stats.totalFrames}` : "—"}
                  </span>
                  <span className="stat-label">dropped</span>
                </div>
              </div>
            </div>

            <div className="panel-section">
              <div className="section-head">
                <span>Codec probe</span>
                <span className="count">{capabilities?.codecs.filter((c) => c.supported).length ?? 0}/6</span>
              </div>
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
                {!capabilities && <span className="chip">probing…</span>}
              </div>
              <p className="empty-note">
                HEVC falls back to the FFmpeg sidecar even when the probe says yes — proxies are
                built on import.
              </p>
            </div>

            <button type="button" className="btn wide" onClick={onCopyReport}>
              {copied ? "Copied to clipboard" : "Copy session report"}
            </button>
          </>
        )}
      </div>
    </aside>
  );
}
