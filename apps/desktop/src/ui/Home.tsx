import type { RecentProject } from "../lib/recent";
import { Icon, LogoMark } from "./icons";

function when(timestamp: number): string {
  if (!timestamp) return "";
  const diff = Date.now() - timestamp;
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)}d ago`;
  return new Date(timestamp).toLocaleDateString();
}

export function Home({
  projectName,
  clipCount,
  assetCount,
  hasProject,
  dirty,
  recent,
  onNew,
  onContinue,
  onOpen,
  onImport,
  onOpenRecent,
  onForgetRecent,
}: {
  projectName: string;
  clipCount: number;
  assetCount: number;
  hasProject: boolean;
  dirty: boolean;
  recent: RecentProject[];
  onNew: () => void;
  onContinue: () => void;
  onOpen: () => void;
  onImport: () => void;
  onOpenRecent: (path: string) => void;
  onForgetRecent: (path: string) => void;
}) {
  return (
    <section className="home" aria-label="QOVR home">
      <div className="home-aurora" aria-hidden="true" />

      <aside className="home-rail">
        <div className="home-brand">
          <span className="home-brand-mark">
            <LogoMark size={26} />
          </span>
          <span className="home-brand-name">QOVR</span>
        </div>

        <nav className="home-nav" aria-label="Home navigation">
          <button type="button" className="home-nav-item active">
            <Icon name="home" size={16} />
            <span>Home</span>
          </button>
          <button type="button" className="home-nav-item" onClick={onOpen}>
            <Icon name="folder" size={16} />
            <span>Projects</span>
          </button>
          <button type="button" className="home-nav-item" disabled>
            <Icon name="sparkle" size={16} />
            <span>Plugins</span>
          </button>
        </nav>

        <div className="home-rail-foot">
          <span className="home-chip">
            <span className="home-chip-dot" />
            local-first
          </span>
          <span className="home-rail-ver">v0.1.0</span>
        </div>
      </aside>

      <main className="home-main">
        <header className="home-head">
          <div>
            <p className="home-eyebrow">QOVR studio</p>
            <h1>
              Make something <em>loud.</em>
            </h1>
          </div>
          <button type="button" className="home-open" onClick={onOpen}>
            <Icon name="folder" size={15} />
            Open project
          </button>
        </header>

        <div className="home-actions">
          <button type="button" className="home-card new" onClick={onNew}>
            <span className="home-card-icon">
              <Icon name="plus" size={22} />
            </span>
            <span className="home-card-body">
              <strong>New project</strong>
              <span>Blank timeline, ready to cut</span>
            </span>
            <Icon name="chevronRight" size={16} className="home-card-go" />
          </button>

          <button type="button" className="home-card import" onClick={onImport}>
            <span className="home-card-icon">
              <Icon name="import" size={22} />
            </span>
            <span className="home-card-body">
              <strong>Import media</strong>
              <span>Drop clips and start editing</span>
            </span>
            <Icon name="chevronRight" size={16} className="home-card-go" />
          </button>
        </div>

        {hasProject && (
          <button type="button" className="home-continue" onClick={onContinue}>
            <span className="home-continue-pulse" aria-hidden="true" />
            <span className="home-continue-body">
              <span className="home-continue-label">
                Continue editing{dirty ? " · unsaved changes" : ""}
              </span>
              <strong>{projectName}</strong>
              <span className="home-continue-meta">
                {clipCount} clips · {assetCount} media
              </span>
            </span>
            <span className="home-continue-play">
              <Icon name="play" size={16} />
            </span>
          </button>
        )}

        <section className="home-recent">
          <div className="home-section-head">
            <span>Recent projects</span>
            <em>{recent.length}</em>
          </div>

          {recent.length === 0 ? (
            <div className="home-empty">
              <Icon name="clock" size={18} />
              <p>
                No recent projects yet. Create one, or open an existing <code>.qovr</code> file.
              </p>
            </div>
          ) : (
            <ul className="home-recent-list">
              {recent.map((item) => (
                <li key={item.path}>
                  <button
                    type="button"
                    className="home-recent-item"
                    onClick={() => onOpenRecent(item.path)}
                  >
                    <span className="home-recent-icon">
                      <Icon name="film" size={16} />
                    </span>
                    <span className="home-recent-body">
                      <strong>{item.name}</strong>
                      <span>{item.path}</span>
                    </span>
                    <span className="home-recent-when">{when(item.openedAt)}</span>
                  </button>
                  <button
                    type="button"
                    className="home-recent-remove"
                    title="Remove from recent projects"
                    aria-label={`Remove ${item.name} from recent projects`}
                    onClick={() => onForgetRecent(item.path)}
                  >
                    <Icon name="close" size={13} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <footer className="home-foot">
          <span>Everything stays on this machine.</span>
          <span>drag a video anywhere to import</span>
        </footer>
      </main>
    </section>
  );
}
