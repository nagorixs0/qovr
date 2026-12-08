import { useEffect, useMemo, useRef, useState } from "react";
import type { MediaAsset, TimelineClip, Track } from "../types";
import { formatDuration } from "../lib/format";
import { Icon } from "./icons";

function waveform(seed: string, count: number): number[] {
  let state = 0;
  for (let index = 0; index < seed.length; index += 1) {
    state = (state * 31 + seed.charCodeAt(index)) >>> 0;
  }
  const values: number[] = [];
  for (let index = 0; index < count; index += 1) {
    state = (state * 1664525 + 1013904223) >>> 0;
    const noise = (state >>> 8) / 16777216;
    const envelope = 0.35 + 0.65 * Math.abs(Math.sin(index / 9.5 + state % 7));
    values.push(Math.max(0.12, Math.min(1, noise * envelope + 0.18)));
  }
  return values;
}

const TICK_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800];
const MIN_CLIP = 0.05;

export interface TrimPatch {
  start: number;
  duration: number;
  inPoint: number;
}

export function Timeline({
  tracks,
  assets,
  playhead,
  duration,
  pps,
  onPps,
  selectedClipId,
  onSelectClip,
  onMoveClip,
  onTrimClip,
  onSplitClip,
  onSeek,
  playing,
  inPoint,
  outPoint,
  snapping,
  onSnap,
  onAddTrack,
  onDeleteClip,
  canDelete,
  onToggleMute,
  onToggleLock,
}: {
  tracks: Track[];
  assets: MediaAsset[];
  playhead: number;
  duration: number;
  pps: number;
  onPps: (pps: number) => void;
  selectedClipId: string | null;
  onSelectClip: (clipId: string | null, trackId: string | null) => void;
  onMoveClip: (clipId: string, start: number) => void;
  onTrimClip: (clipId: string, patch: TrimPatch, edge: "left" | "right") => void;
  onSplitClip: (clipId: string) => void;
  onSeek: (time: number) => void;
  playing: boolean;
  inPoint: number | null;
  outPoint: number | null;
  snapping: boolean;
  onSnap: (value: boolean) => void;
  onAddTrack: () => void;
  onDeleteClip: () => void;
  canDelete: boolean;
  onToggleMute: (trackId: string) => void;
  onToggleLock: (trackId: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const scrubRef = useRef(false);
  const dragRef = useRef<{ clipId: string; startX: number; origin: number } | null>(null);
  const trimRef = useRef<{
    clipId: string;
    edge: "left" | "right";
    startX: number;
    originStart: number;
    originDuration: number;
    originInPoint: number;
    clip: TimelineClip;
  } | null>(null);
  const [tool, setTool] = useState<"select" | "blade">("select");

  const assetById = useMemo(() => new Map(assets.map((asset) => [asset.id, asset])), [assets]);

  const contentWidth = Math.max(duration * pps + 120, 640);

  useEffect(() => {
    if (!playing) return;
    const viewport = scrollRef.current;
    if (!viewport) return;
    const x = playhead * pps;
    if (x < viewport.scrollLeft + 40) {
      viewport.scrollLeft = Math.max(0, x - 40);
    } else if (x > viewport.scrollLeft + viewport.clientWidth - 80) {
      viewport.scrollLeft = x - viewport.clientWidth + 80;
    }
  }, [playhead, pps, playing]);

  function timeAt(clientX: number): number {
    const rect = contentRef.current?.getBoundingClientRect();
    if (!rect) return 0;
    const raw = (clientX - rect.left) / pps;
    return Math.max(0, Math.min(duration, raw));
  }

  function startScrub(event: React.PointerEvent<HTMLDivElement>) {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    scrubRef.current = true;
    onSeek(timeAt(event.clientX));
  }

  function stepForZoom(): number {
    const target = 88 / pps;
    return TICK_STEPS.find((step) => step >= target) ?? 3600;
  }

  /**
   * Edges that a drag can snap to: every other clip boundary, the playhead and
   * the timeline origin. Clips linked to the dragged one (same source, same
   * start) are skipped so a linked pair does not snap to itself.
   */
  function snapEdges(exclude: TimelineClip): number[] {
    const edges = [0, playhead];
    for (const track of tracks) {
      for (const clip of track.clips) {
        if (clip.id === exclude.id) continue;
        if (clip.assetId === exclude.assetId && Math.abs(clip.start - exclude.start) < 0.01) continue;
        edges.push(clip.start, clip.start + clip.duration);
      }
    }
    return edges;
  }

  function snapPoint(value: number, edges: number[]): number {
    if (!snapping) return value;
    const tolerance = 8 / pps;
    let best = value;
    let bestDistance = tolerance;
    for (const edge of edges) {
      const distance = Math.abs(edge - value);
      if (distance < bestDistance) {
        best = edge;
        bestDistance = distance;
      }
    }
    return best;
  }

  function snapMove(rawStart: number, clip: TimelineClip, edges: number[]): number {
    let start = rawStart;
    if (snapping) {
      const tolerance = 8 / pps;
      let bestDistance = tolerance;
      const end = rawStart + clip.duration;
      for (const edge of edges) {
        const startDistance = Math.abs(edge - rawStart);
        if (startDistance < bestDistance) {
          start = edge;
          bestDistance = startDistance;
        }
        const endDistance = Math.abs(edge - end);
        if (endDistance < bestDistance) {
          start = Math.max(0, edge - clip.duration);
          bestDistance = endDistance;
        }
      }
      if (bestDistance === tolerance) start = Math.round(rawStart * 2) / 2;
    }
    return Math.max(0, start);
  }

  const tick = stepForZoom();
  const tickCount = Math.floor(duration / tick) + 1;

  return (
    <section className="timeline" aria-label="Timeline">
      <div className="tl-toolbar">
        <div className="tool-group">
          <button
            type="button"
            className={`tool ${tool === "select" ? "active" : ""}`}
            onClick={() => setTool("select")}
            title="Select tool"
          >
            <Icon name="cursor" size={15} />
          </button>
          <button
            type="button"
            className={`tool ${tool === "blade" ? "active" : ""}`}
            onClick={() => setTool("blade")}
            title="Blade tool — click a clip to split at the playhead"
          >
            <Icon name="scissors" size={15} />
          </button>
        </div>

        <span className="tool-sep" />

        <button
          type="button"
          className={`tool wide ${snapping ? "active" : ""}`}
          onClick={() => onSnap(!snapping)}
          title="Snapping"
        >
          <Icon name="magnet" size={15} />
          <span>Snap</span>
        </button>

        <button type="button" className="tool wide" onClick={onAddTrack} title="Add video track">
          <Icon name="plus" size={15} />
          <span>Track</span>
        </button>

        <button
          type="button"
          className="tool wide"
          onClick={onDeleteClip}
          disabled={!canDelete}
          title="Delete selected clip"
        >
          <Icon name="trash" size={15} />
          <span>Delete</span>
        </button>

        <span className="tool-spacer" />

        <span className="tl-duration">{formatDuration(duration)}</span>

        <div className="zoom-group">
          <button
            type="button"
            className="tool"
            onClick={() => onPps(Math.max(0.4, pps / 1.3))}
            title="Zoom out"
          >
            <Icon name="minus" size={15} />
          </button>
          <button
            type="button"
            className="tool wide"
            onClick={() => {
              const width = scrollRef.current?.clientWidth ?? 900;
              onPps(Math.max(0.4, Math.min(160, (width - 40) / Math.max(duration, 1))));
            }}
            title="Fit timeline"
          >
            Fit
          </button>
          <button
            type="button"
            className="tool"
            onClick={() => onPps(Math.min(240, pps * 1.3))}
            title="Zoom in"
          >
            <Icon name="plus" size={15} />
          </button>
        </div>
      </div>

      <div className="tl-body">
        <div className="tl-gutter">
          <div className="tl-ruler-spacer" />
          {tracks.map((track) => (
            <div className={`tl-head ${track.kind}`} key={track.id}>
              <span className="tl-name">{track.name}</span>
              <div className="tl-head-actions">
                <button
                  type="button"
                  className={`mini ${track.muted ? "on" : ""}`}
                  onClick={() => onToggleMute(track.id)}
                  title={track.muted ? "Unmute track" : "Mute track"}
                >
                  <Icon name={track.kind === "audio" ? "volume" : "eye"} size={12} />
                </button>
                <button
                  type="button"
                  className={`mini ${track.locked ? "on" : ""}`}
                  onClick={() => onToggleLock(track.id)}
                  title={track.locked ? "Unlock track" : "Lock track"}
                >
                  <Icon name="lock" size={12} />
                </button>
              </div>
            </div>
          ))}
        </div>

        <div className="tl-scroll" ref={scrollRef}>
          <div className="tl-content" ref={contentRef} style={{ width: contentWidth }}>
            <div
              className="tl-ruler"
              onPointerDown={startScrub}
              onPointerMove={(event) => {
                if (scrubRef.current) onSeek(timeAt(event.clientX));
              }}
              onPointerUp={() => {
                scrubRef.current = false;
              }}
              onPointerCancel={() => {
                scrubRef.current = false;
              }}
            >
              {inPoint !== null && outPoint !== null && (
                <div
                  className="tl-range"
                  style={{
                    left: inPoint * pps,
                    width: Math.max(0, (outPoint - inPoint) * pps),
                  }}
                />
              )}
              {Array.from({ length: tickCount }, (_, index) => {
                const seconds = index * tick;
                return (
                  <div className="tl-tick" key={seconds} style={{ left: seconds * pps }}>
                    <span>{formatDuration(seconds)}</span>
                  </div>
                );
              })}
              {inPoint !== null && (
                <div className="tl-inout in" style={{ left: inPoint * pps }} title="In point" />
              )}
              {outPoint !== null && (
                <div className="tl-inout out" style={{ left: outPoint * pps }} title="Out point" />
              )}
            </div>

            {tracks.map((track) => (
              <div
                className={`tl-track ${track.kind} ${track.locked ? "locked" : ""}`}
                key={track.id}
                onPointerDown={(event) => {
                  if (event.target === event.currentTarget) onSelectClip(null, null);
                }}
              >
                {track.clips.map((clip) => {
                  const selected = clip.id === selectedClipId;
                  const width = Math.max(3, clip.duration * pps);
                  const asset = assetById.get(clip.assetId);
                  const offline = asset ? !asset.online : true;
                  return (
                    <div
                      key={clip.id}
                      data-clip-id={clip.id}
                      data-track-id={track.id}
                      className={`clip ${track.kind} ${selected ? "selected" : ""} ${
                        offline ? "offline" : ""
                      }`}
                      style={{ left: clip.start * pps, width }}
                      title={`${clip.label} · ${formatDuration(clip.duration)} · source ${formatDuration(
                        clip.inPoint,
                      )}${offline ? " · media offline" : ""}`}
                      onPointerDown={(event) => {
                        event.stopPropagation();
                        if (tool === "blade") {
                          onSplitClip(clip.id);
                          return;
                        }
                        onSelectClip(clip.id, track.id);
                        if (track.locked) return;
                        event.currentTarget.setPointerCapture(event.pointerId);
                        dragRef.current = {
                          clipId: clip.id,
                          startX: event.clientX,
                          origin: clip.start,
                        };
                      }}
                      onPointerMove={(event) => {
                        const drag = dragRef.current;
                        if (!drag || drag.clipId !== clip.id) return;
                        const raw = Math.max(0, drag.origin + (event.clientX - drag.startX) / pps);
                        const start = snapMove(raw, clip, snapEdges(clip));
                        onMoveClip(clip.id, start);
                      }}
                      onPointerUp={(event) => {
                        if (dragRef.current?.clipId === clip.id) {
                          dragRef.current = null;
                          event.currentTarget.releasePointerCapture(event.pointerId);
                        }
                      }}
                      onPointerCancel={() => {
                        dragRef.current = null;
                      }}
                    >
                      {track.kind === "video" ? (
                        <>
                          <div className="clip-bar">
                            <span>{clip.label}</span>
                          </div>
                          <div className="clip-film" aria-hidden="true" />
                        </>
                      ) : (
                        <svg
                          className="clip-wave"
                          viewBox="0 0 160 40"
                          preserveAspectRatio="none"
                          aria-hidden="true"
                        >
                          {waveform(clip.id, 160).map((value, index) => (
                            <rect
                              key={index}
                              x={index}
                              width={0.6}
                              y={20 - value * 18}
                              height={value * 36}
                            />
                          ))}
                        </svg>
                      )}

                      {!offline && !track.locked && (
                        <>
                          <div
                            className="clip-trim left"
                            title="Trim in point"
                            onPointerDown={(event) => {
                              event.stopPropagation();
                              onSelectClip(clip.id, track.id);
                              event.currentTarget.setPointerCapture(event.pointerId);
                              trimRef.current = {
                                clipId: clip.id,
                                edge: "left",
                                startX: event.clientX,
                                originStart: clip.start,
                                originDuration: clip.duration,
                                originInPoint: clip.inPoint,
                                clip,
                              };
                            }}
                            onPointerMove={(event) => {
                              const trim = trimRef.current;
                              if (!trim || trim.clipId !== clip.id || trim.edge !== "left") return;
                              const edges = snapEdges(trim.clip);
                              const rawStart = trim.originStart + (event.clientX - trim.startX) / pps;
                              const floor = Math.max(0, trim.originStart - trim.originInPoint);
                              let start = snapPoint(rawStart, edges);
                              start = Math.max(floor, Math.min(trim.originStart + trim.originDuration - MIN_CLIP, start));
                              onTrimClip(
                                clip.id,
                                {
                                  start,
                                  duration: trim.originDuration - (start - trim.originStart),
                                  inPoint: trim.originInPoint + (start - trim.originStart),
                                },
                                "left",
                              );
                            }}
                            onPointerUp={(event) => {
                              if (trimRef.current?.clipId === clip.id) {
                                trimRef.current = null;
                                event.currentTarget.releasePointerCapture(event.pointerId);
                              }
                            }}
                            onPointerCancel={() => {
                              trimRef.current = null;
                            }}
                          />
                          <div
                            className="clip-trim right"
                            title="Trim out point"
                            onPointerDown={(event) => {
                              event.stopPropagation();
                              onSelectClip(clip.id, track.id);
                              event.currentTarget.setPointerCapture(event.pointerId);
                              trimRef.current = {
                                clipId: clip.id,
                                edge: "right",
                                startX: event.clientX,
                                originStart: clip.start,
                                originDuration: clip.duration,
                                originInPoint: clip.inPoint,
                                clip,
                              };
                            }}
                            onPointerMove={(event) => {
                              const trim = trimRef.current;
                              if (!trim || trim.clipId !== clip.id || trim.edge !== "right") return;
                              const edges = snapEdges(trim.clip);
                              const sourceDuration = assetById.get(clip.assetId)?.duration ?? 0;
                              const maxDuration =
                                sourceDuration > 0
                                  ? Math.max(MIN_CLIP, sourceDuration - trim.originInPoint)
                                  : Number.POSITIVE_INFINITY;
                              const rawEnd =
                                trim.originStart +
                                trim.originDuration +
                                (event.clientX - trim.startX) / pps;
                              const snappedEnd = snapPoint(rawEnd, edges);
                              const duration = Math.max(
                                MIN_CLIP,
                                Math.min(maxDuration, snappedEnd - trim.originStart),
                              );
                              onTrimClip(
                                clip.id,
                                {
                                  start: trim.originStart,
                                  duration,
                                  inPoint: trim.originInPoint,
                                },
                                "right",
                              );
                            }}
                            onPointerUp={(event) => {
                              if (trimRef.current?.clipId === clip.id) {
                                trimRef.current = null;
                                event.currentTarget.releasePointerCapture(event.pointerId);
                              }
                            }}
                            onPointerCancel={() => {
                              trimRef.current = null;
                            }}
                          />
                        </>
                      )}
                      <div className="clip-edge left" />
                      <div className="clip-edge right" />
                    </div>
                  );
                })}
              </div>
            ))}

            <div className="tl-playhead" style={{ left: playhead * pps }}>
              <span className="tl-playhead-grip" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
