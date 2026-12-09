export interface RecentProject {
  path: string;
  name: string;
  openedAt: number;
}

const STORAGE_KEY = "qovr.recent.projects";
const LIMIT = 8;

/** Reads the recent-project list, ignoring anything malformed. */
export function readRecentProjects(): RecentProject[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (entry): entry is RecentProject =>
          Boolean(entry) &&
          typeof (entry as RecentProject).path === "string" &&
          typeof (entry as RecentProject).name === "string",
      )
      .map((entry) => ({
        path: entry.path,
        name: entry.name,
        openedAt: Number(entry.openedAt) || 0,
      }))
      .slice(0, LIMIT);
  } catch {
    return [];
  }
}

function persist(entries: RecentProject[]): RecentProject[] {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Storage can be unavailable (private mode); the list is cosmetic.
  }
  return entries;
}

export function rememberRecentProject(entry: { path: string; name: string }): RecentProject[] {
  if (!entry.path) return readRecentProjects();
  const rest = readRecentProjects().filter((item) => item.path !== entry.path);
  return persist(
    [{ path: entry.path, name: entry.name, openedAt: Date.now() }, ...rest].slice(0, LIMIT),
  );
}

export function forgetRecentProject(path: string): RecentProject[] {
  return persist(readRecentProjects().filter((item) => item.path !== path));
}
