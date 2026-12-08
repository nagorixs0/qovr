import type { LibraryTab, MediaAsset } from "../types";
import { formatBytes, formatDuration } from "../lib/format";
import { Icon } from "./icons";

const TABS: Array<{ id: LibraryTab; label: string; icon: "film" | "sparkle" | "captions" | "music" }> = [
  { id: "media", label: "Media", icon: "film" },
  { id: "effects", label: "Effects", icon: "sparkle" },
  { id: "captions", label: "Captions", icon: "captions" },
  { id: "audio", label: "Audio", icon: "music" },
];

function hueFor(name: string): number {
  let hash = 0;
  for (let index = 0; index < name.length; index += 1) {
    hash = (hash * 31 + name.charCodeAt(index)) % 360;
  }
  return hash;
}

export function MediaPanel({
  tab,
  onTab,
  assets,
  activeAssetId,
  onActivate,
  onAddToTimeline,
  onImport,
  importing,
  onOpenColor,
  effectOn,
}: {
  tab: LibraryTab;
  onTab: (tab: LibraryTab) => void;
  assets: MediaAsset[];
  activeAssetId: string | null;
  onActivate: (asset: MediaAsset) => void;
  onAddToTimeline: (asset: MediaAsset) => void;
  onImport: () => void;
  importing: boolean;
  onOpenColor: () => void;
  effectOn: boolean;
}) {
  return (
    <aside className="panel library">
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

      {tab === "media" && (
        <div className="panel-body">
          <button type="button" className="import-tile" onClick={onImport} disabled={importing}>
            <span className="import-icon">
              <Icon name={importing ? "clock" : "import"} size={18} />
            </span>
            <span>
              <strong>{importing ? "Reading media…" : "Import media"}</strong>
              <small>MP4 · MOV · MKV · WebM</small>
            </span>
          </button>

          <div className="panel-section">
            <div className="section-head">
              <span>Project media</span>
              <span className="count">{assets.length}</span>
            </div>

            {assets.length === 0 ? (
              <p className="empty-note">
                Nothing imported yet. Drop a file on the preview, or use Import media.
              </p>
            ) : (
              <ul className="asset-list">
                {assets.map((asset) => {
                  const hue = hueFor(asset.name);
                  const active = asset.id === activeAssetId;
                  return (
                    <li
                      key={asset.id}
                      className={`asset ${active ? "active" : ""} ${asset.online ? "" : "offline"}`}
                    >
                      <button
                        type="button"
                        className="asset-main"
                        onClick={() => onActivate(asset)}
                        title={asset.online ? `Show ${asset.name}` : `${asset.name} — source missing`}
                      >
                        <span
                          className="asset-thumb"
                          style={{
                            background: `linear-gradient(135deg, hsl(${hue} 38% 24%), hsl(${(hue + 52) % 360} 46% 13%))`,
                          }}
                        >
                          <Icon name="film" size={15} />
                          <em>{formatDuration(asset.duration)}</em>
                        </span>
                        <span className="asset-meta">
                          <strong title={asset.name}>{asset.name}</strong>
                          <small>
                            {asset.online ? (
                              <>
                                {asset.width > 0 ? `${asset.width}×${asset.height}` : "audio"} ·{" "}
                                {formatBytes(asset.sizeBytes)}
                              </>
                            ) : (
                              <span className="offline-note">offline · source missing</span>
                            )}
                          </small>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="icon-btn asset-add"
                        onClick={() => onAddToTimeline(asset)}
                        title="Add to timeline"
                      >
                        <Icon name="plus" size={14} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="panel-section grow">
            <div className="section-head">
              <span>Details</span>
            </div>
            {assets.length === 0 ? (
              <dl className="kv compact">
                <dt>Project</dt>
                <dd>Untitled</dd>
                <dt>Timeline</dt>
                <dd>empty</dd>
                <dt>Engine</dt>
                <dd>WebGPU preview</dd>
              </dl>
            ) : (
              <dl className="kv compact">
                <dt>Sources</dt>
                <dd>{assets.length}</dd>
                <dt>Codec path</dt>
                <dd>WebCodecs / &lt;video&gt;</dd>
                <dt>Proxies</dt>
                <dd>FFmpeg sidecar</dd>
              </dl>
            )}
          </div>
        </div>
      )}

      {tab === "effects" && (
        <div className="panel-body">
          <div className="panel-section">
            <div className="section-head">
              <span>Color</span>
              <span className={`count ${effectOn ? "on" : ""}`}>{effectOn ? "live" : "off"}</span>
            </div>
            <button type="button" className="effect-card" onClick={onOpenColor}>
              <span className="effect-swatch sat" aria-hidden="true" />
              <span>
                <strong>Saturation</strong>
                <small>Luma-preserving mix · GPU</small>
              </span>
              <Icon name="chevronRight" size={14} />
            </button>
            <button type="button" className="effect-card" onClick={onOpenColor}>
              <span className="effect-swatch vig" aria-hidden="true" />
              <span>
                <strong>Vignette</strong>
                <small>Radial falloff · GPU</small>
              </span>
              <Icon name="chevronRight" size={14} />
            </button>
            <button type="button" className="effect-card" onClick={onOpenColor}>
              <span className="effect-swatch grain" aria-hidden="true" />
              <span>
                <strong>Film grain</strong>
                <small>Hash noise · GPU</small>
              </span>
              <Icon name="chevronRight" size={14} />
            </button>
          </div>

          <div className="panel-section">
            <div className="section-head">
              <span>Transitions</span>
            </div>
            {[
              ["Cross dissolve", "spike 6"],
              ["Dip to black", "spike 6"],
              ["Speed ramp", "spike 6"],
            ].map(([label, tag]) => (
              <div className="effect-card disabled" key={label}>
                <span className="effect-swatch ghost" aria-hidden="true" />
                <span>
                  <strong>{label}</strong>
                  <small>timeline transition</small>
                </span>
                <em className="tag">{tag}</em>
              </div>
            ))}
          </div>

          <p className="empty-note">
            Effects are WGSL passes over the preview texture. The plugin runtime will register more
            without shipping a new build.
          </p>
        </div>
      )}

      {tab === "captions" && (
        <div className="panel-body">
          <div className="empty-card">
            <Icon name="captions" size={22} />
            <strong>Auto-captions</strong>
            <p>
              Whisper.cpp runs on-device, so transcripts never leave the machine. This panel turns
              on in spike 5.
            </p>
            <div className="field-row">
              <label>Language</label>
              <select disabled defaultValue="auto">
                <option value="auto">Detect</option>
              </select>
            </div>
            <button type="button" className="btn wide" disabled>
              Generate captions
            </button>
            <em className="tag">spike 5</em>
          </div>
        </div>
      )}

      {tab === "audio" && (
        <div className="panel-body">
          <div className="panel-section">
            <div className="section-head">
              <span>Mixer</span>
              <span className="count">2 tracks</span>
            </div>
            {["A1 · Program", "A2 · Music"].map((name, index) => (
              <div className="fader-row" key={name}>
                <span className="fader-name">{name}</span>
                <div className="fader">
                  <i style={{ width: index === 0 ? "100%" : "0%" }} />
                </div>
                <code>{index === 0 ? "0.0" : "−∞"}</code>
              </div>
            ))}
            <p className="empty-note">
              Per-clip gain, pan, and ducking arrive with the multi-track audio engine (spike 4).
              Master volume is live in the Inspector.
            </p>
          </div>
        </div>
      )}
    </aside>
  );
}
