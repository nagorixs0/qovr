import { useCallback, useState } from "react";

interface HistoryState<T> {
  present: T;
  past: T[];
  future: T[];
  lastKey: string | null;
  lastAt: number;
}

export interface HistoryApi<T> {
  state: T;
  /**
   * Applies an update and records an undo snapshot. Consecutive updates that
   * share a key within the coalesce window collapse into one undo step, which
   * keeps a drag (many pointermove commits) reversible in a single Ctrl+Z.
   */
  set: (updater: T | ((current: T) => T), key?: string) => void;
  undo: () => void;
  redo: () => void;
  reset: (next: T) => void;
  canUndo: boolean;
  canRedo: boolean;
}

const LIMIT = 120;
const COALESCE_MS = 900;

export function useHistory<T>(initial: T): HistoryApi<T> {
  const [history, setHistory] = useState<HistoryState<T>>({
    present: initial,
    past: [],
    future: [],
    lastKey: null,
    lastAt: 0,
  });

  const set = useCallback((updater: T | ((current: T) => T), key?: string) => {
    setHistory((current) => {
      const next =
        typeof updater === "function" ? (updater as (value: T) => T)(current.present) : updater;
      if (next === current.present) return current;
      const now = performance.now();
      const coalesce =
        key !== undefined && current.lastKey === key && now - current.lastAt < COALESCE_MS;
      return {
        present: next,
        past: coalesce ? current.past : [...current.past, current.present].slice(-LIMIT),
        future: [],
        lastKey: key ?? null,
        lastAt: now,
      };
    });
  }, []);

  const undo = useCallback(() => {
    setHistory((current) => {
      if (current.past.length === 0) return current;
      const previous = current.past[current.past.length - 1];
      return {
        present: previous,
        past: current.past.slice(0, -1),
        future: [current.present, ...current.future].slice(0, LIMIT),
        lastKey: null,
        lastAt: 0,
      };
    });
  }, []);

  const redo = useCallback(() => {
    setHistory((current) => {
      if (current.future.length === 0) return current;
      const next = current.future[0];
      return {
        present: next,
        past: [...current.past, current.present].slice(-LIMIT),
        future: current.future.slice(1),
        lastKey: null,
        lastAt: 0,
      };
    });
  }, []);

  const reset = useCallback((next: T) => {
    setHistory({ present: next, past: [], future: [], lastKey: null, lastAt: 0 });
  }, []);

  return {
    state: history.present,
    set,
    undo,
    redo,
    reset,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
  };
}
