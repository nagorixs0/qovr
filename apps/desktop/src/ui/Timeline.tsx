import { useEffect, useMemo, useRef, useState } from "react";
import type { MediaAsset, TimelineClip, Track } from "../types";
import type { Thumb } from "../lib/media";
import { formatDuration, formatTimecode } from "../lib/format";
import { Icon } from "./icons";

function synthetic(seed: string, count: number): number[] {
  let state = 0;
  for (let index = 0; index < seed.length; index += 1) {
    state = (state * 31 + seed.charCodeAt(index)) >>> 0;
  }
  const values: number[] = [];
  for (let index = 0; index < count; index += 1) {
    state = (state * 1664525 + 1013904223) >>> 0;
    const noise = (state >>> 8) / 16777216;
    const envelope = 0.35 + 0.65 * Math.abs(Math.sin(index / 9.5 + (state % 7)));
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

export interface SelectModifiers {
  toggle?: boolean;
  range?: boolean;
}

export function Timeline({
  tracks,
  assets,
  playhead,
  duration,
  pps,
  onPps,
  selectedClipIds,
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
  follow,
  onFollow,
  thumbsByAsset,
  peaksByAsset,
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
  selectedClipIds: string[];
  onSelectClip: (clipId: string | null, trackId: string | null, modifiers?: SelectModifiers) => void;
  onMoveClip: (clipId: string, start: number, groupIds: string[]) => void;
  onTrimClip: (clipId: string, patch: TrimPatch, edge: "left" | "right") => void;
  onSplitClip: (clipId: string) => void;
  onSeek: (time: number) => void;
  playing: boolean;
  inPoint: number | null;
  outPoint: number | null;
  snapping: boolean;
  onSnap: (value: boolean) => void;
  follow: boolean;
  onFollow: (value: boolean) => void;
  thumbsByAsset: Record<string, Thumb[]>;
  peaksByAsset: Record<string, number[]>;
  onAddTrack: () => void;
  onDeleteClip: () => void;
  canDelete: boolean;
  onToggleMute: (trackId: string) => void;
  onToggleLock: (trackId: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const scrubRef = useRef(false);
  const dragRef = useRef<{
    clipId: string;
    trackId: string;
    startX: number;
    origin: number;
    moved: boolean;
    wasSelected: boolean;
    groupIds: string[];
  } | null>(null);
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
  const [snapGuide, setSnapGuide] = useState<number | null>(null);

  const selectedSet = useMemo(() => new Set(selectedClipIds), [selectedClipIds]);
  const assetById = useMemo(() => new Map(assets.map((asset) => [asset.id, asset])), [assets]);
  const contentWidth = Math.max(duration * pps + 120, 640);

  useEffect(() => {
    if (!playing || !follow) return;
    const viewport = scrollRef.current;
    if (!viewport) return;
    const x = playhead * pps;
    if (x < viewport.scrollLeft + 40) {
      viewport.scrollLeft = Math.max(0, x - 40);
    } else if (x > viewport.scrollLeft + viewport.clientWidth - 80) {
      viewport.scrollLeft = x - viewport.clientWidth + 80;
    }
  }, [follow, playhead, pps, playing]);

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

  function snapEdges(exclude: TimelineClip, excludeIds?: Set<string>): number[] {
    const edges = [0, playhead];
    for (const track of tracks) {
      for (const clip of track.clips) {
        if (clip.id === exclude.id) continue;
        if (excludeIds?.has(clip.id)) continue;
        if (clip.assetId === exclude.assetId && Math.abs(clip.start - exclude.start) < 0.01) continue;
        edges.push(clip.start, clip.start + clip.duration);
      }
    }
    return edges;
  }

  function snapPointDetailed(value: number, edges: number[]): { value: number; guide: number | null } {
    if (!snapping) return { value, guide: null };
    const tolerance = 8 / pps;
    let best = value;
    let guide: number | null = null;
    let bestDistance = tolerance;
    for (const edge of edges) {
      const distance = Math.abs(edge - value);
      if (distance < bestDistance) {
        best = edge;
        guide = edge;
        bestDistance = distance;
      }
    }
    return { value: best, guide };
  }

  function snapMoveDetailed(
    rawStart: number,
    clip: TimelineClip,
    edges: number[],
  ): { start: number; guide: number | null } {
    let start = rawStart;
    let guide: number | null = null;
    if (snapping) {
      const tolerance = 8 / pps;
      let bestDistance = tolerance;
      const end = rawStart + clip.duration;
      for (const edge of edges) {
        const startDistance = Math.abs(edge - rawStart);
        if (startDistance < bestDistance) {
          start = edge;
          guide = edge;
          bestDistance = startDistance;
        }
        const endDistance = Math.abs(edge - end);
        if (endDistance < bestDistance) {
          start = edge - clip.duration;
          guide = edge;
          bestDistance = endDistance;
        }
      }
    }
    return { start: Math.max(0, start), guide };
  }

  function zoomAt(clientX: number, factor: number) {
    const viewport = scrollRef.current;
    if (!viewport) return;
    const rect = viewport.getBoundingClientRect();
    const x = clientX - rect.left + viewport.scrollLeft;
    const time = x / pps;
    const next = Math.max(0.4, Math.min(240, pps * factor));
    onPps(next);
    // Keep the time under the cursor stable on the next frame.
    requestAnimationFrame(() => {
      const current = scrollRef.current;
      if (!current) return;
      current.scrollLeft = Math.max(0, time * next - (clientX - rect.left));
    });
  }

  function setPpsAnchored(next: number, clientX: number) {
    const viewport = scrollRef.current;
    const rect = viewport?.getBoundingClientRect();
    const time = rect ? (clientX - rect.left + viewport!.scrollLeft) / pps : playhead;
    onPps(next);
    requestAnimationFrame(() => {
      const current = scrollRef.current;
      if (!current || !rect) return;
      current.scrollLeft = Math.max(0, time * next - (clientX - rect.left));
    });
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
            title="Select tool — drag a box on empty space to marquee select"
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

        <button
          type="button"
          className={`tool wide ${follow ? "active" : ""}`}
          onClick={() => onFollow(!follow)}
          title="Follow playhead during playback"
        >
          <Icon name="play" size={14} />
          <span>Follow</span>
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
          title="Delete selected clips"
        >
          <Icon name="trash" size={15} />
          <span>Delete</span>
        </button>

        <span className="tool-spacer" />

        {selectedClipIds.length > 1 && (
          <span className="tl-selection-count">{selectedClipIds.length} selected</span>
        )}
        <span className="tl-duration">{formatDuration(duration)}</span>

        <div className="zoom-group">
          <button
            type="button"
            className="tool"
            onClick={() => setPpsAnchored(Math.max(0.4, pps / 1.3), (scrollRef.current?.clientWidth ?? 900) / 2 + (scrollRef.current?.getBoundingClientRect().left ?? 0))}
            title="Zoom out"
          >
            <Icon name="minus" size={15} />
          </button>
          <button
            type="button"
            className="tool wide"
            onClick={() => {
              const width = scrollRef.current?.clientWidth ?? 900;
              onPps(Math.max(0.4, Math.min(240, (width - 40) / Math.max(duration, 1))));
            }}
            title="Fit timeline"
          >
            Fit
          </button>
          <button
            type="button"
            className="tool"
            onClick={() => setPpsAnchored(Math.min(240, pps * 1.3), (scrollRef.current?.clientWidth ?? 900) / 2 + (scrollRef.current?.getBoundingClientRect().left ?? 0))}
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

        <div
          className="tl-scroll"
          ref={scrollRef}
          onWheel={(event) => {
            if (!event.ctrlKey && !event.metaKey) return;
            event.preventDefault();
            zoomAt(event.clientX, event.deltaY < 0 ? 1.12 : 1 / 1.12);
          }}
        >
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
              onDoubleClick={(event) => {
                const width = scrollRef.current?.clientWidth ?? 900;
                const next = Math.max(0.4, Math.min(240, (width - 40) / Math.max(duration, 1)));
                setPpsAnchored(next, event.clientX);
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
                  if (event.target === event.currentTarget) {
                    onSelectClip(null, null);
                  }
                }}
              >
                {track.clips.map((clip) => {
                  const selected = selectedSet.has(clip.id);
                  const width = Math.max(3, clip.duration * pps);
                  const asset = assetById.get(clip.assetId);
                  const offline = asset ? !asset.online : true;
                  const thumbs = thumbsByAsset[clip.assetId] ?? [];
                  const peaks = peaksByAsset[clip.assetId] ?? synthetic(clip.id, 160);
                  const tileCount = Math.max(1, Math.min(40, Math.round(width / 88)));
                  const tileStep = clip.duration / tileCount;

                  return (
                    <div
                      key={clip.id}
                      data-clip-id={clip.id}
                      data-track-id={track.id}
                      className={`clip ${track.kind} ${selected ? "selected" : ""} ${
                        offline ? "offline" : ""
                      } ${selectedClipIds[selectedClipIds.length - 1] === clip.id ? "primary" : ""}`}
                      style={{ left: clip.start * pps, width }}
                      title={`${clip.label} · ${formatDuration(clip.duration)} · in ${formatTimecode(
                        clip.inPoint,
                      )} → out ${formatTimecode(clip.inPoint + clip.duration)}${
                        offline ? " · media offline" : ""
                      }\nShift-click to range-select, Ctrl/Cmd-click to toggle.`}
                      onPointerDown={(event) => {
                        event.stopPropagation();
                        if (tool === "blade") {
                          onSplitClip(clip.id);
                          return;
                        }
                        const toggle = event.ctrlKey || event.metaKey;
                        const range = event.shiftKey;
                        if (toggle || range) {
                          onSelectClip(clip.id, track.id, { toggle, range });
                          return;
                        }
                        const wasSelected = selectedSet.has(clip.id);
                        if (!wasSelected) onSelectClip(clip.id, track.id, { toggle: false, range: false });
                        if (track.locked) return;
                        event.currentTarget.setPointerCapture(event.pointerId);
                        dragRef.current = {
                          clipId: clip.id,
                          trackId: track.id,
                          startX: event.clientX,
                          origin: clip.start,
                          moved: false,
                          wasSelected,
                          groupIds: wasSelected ? selectedClipIds : [clip.id],
                        };
                      }}
                      onPointerMove={(event) => {
                        const drag = dragRef.current;
                        if (!drag || drag.clipId !== clip.id) return;
                        if (Math.abs(event.clientX - drag.startX) > 2) drag.moved = true;
                        if (!drag.moved) return;
                        const raw = Math.max(0, drag.origin + (event.clientX - drag.startX) / pps);
                        const snapped = snapMoveDetailed(raw, clip, snapEdges(clip, new Set(drag.groupIds)));
                        setSnapGuide(snapped.guide);
                        onMoveClip(clip.id, snapped.start, drag.groupIds);
                      }}
                      onPointerUp={(event) => {
                        const drag = dragRef.current;
                        if (drag?.clipId === clip.id) {
                          if (!drag.moved && drag.wasSelected && selectedClipIds.length > 1) {
                            onSelectClip(clip.id, track.id, { toggle: false, range: false });
                          }
                          dragRef.current = null;
                          setSnapGuide(null);
                          event.currentTarget.releasePointerCapture(event.pointerId);
                        }
                      }}
                      onPointerCancel={() => {
                        dragRef.current = null;
                        setSnapGuide(null);
                      }}
                    >
                      {track.kind === "video" ? (
                        <>
                          <div className="clip-film" aria-hidden="true">
                            {thumbs.length > 0 && asset ? (
                              <div className="clip-film-strip">
                                {Array.from({ length: tileCount }, (_, index) => {
                                  const sourceT = clip.inPoint + (index + 0.5) * tileStep;
                                  let pick = thumbs[0];
                                  let best = Number.POSITIVE_INFINITY;
                                  for (const thumb of thumbs) {
                                    const distance = Math.abs(thumb.t - sourceT);
                                    if (distance < best) {
                                      best = distance;
                                      pick = thumb;
                                    }
                                  }
                                  return (
                                    <span
                                      key={`${clip.id}-thumb-${index}`}
                                      className="clip-thumb"
                                      style={{ backgroundImage: `url(${pick.url})` }}
                                    />
                                  );
                                })}
                              </div>
                            ) : null}
                          </div>
                          <div className="clip-bar">
                            <span>{clip.label}</span>
                            {width > 130 && <em>{formatDuration(clip.duration)}</em>}
                          </div>
                          {width > 90 && (
                            <div className="clip-meta">
                              {formatTimecode(clip.inPoint)} · {formatDuration(clip.duration)}
                            </div>
                          )}
                        </>
                      ) : (
                        <>
                          <svg
                            className="clip-wave"
                            viewBox={`0 0 ${Math.max(20, Math.floor(width))} 40`}
                            preserveAspectRatio="none"
                            aria-hidden="true"
                          >
                            {(() => {
                              const bars = Math.max(20, Math.floor(width / 2));
                              const sourceSpan = asset?.duration && asset.duration > 0 ? asset.duration : Math.max(clip.inPoint + clip.duration, 0.001);
                              const startFrac = Math.max(0, Math.min(1, clip.inPoint / sourceSpan));
                              const endFrac = Math.max(startFrac, Math.min(1, (clip.inPoint + clip.duration) / sourceSpan));
                              return Array.from({ length: bars }, (_, index) => {
                                const frac = startFrac + ((endFrac - startFrac) * index) / Math.max(1, bars - 1);
                                const sample = peaks[Math.min(peaks.length - 1, Math.floor(frac * peaks.length))] ?? 0.2;
                                return (
                                  <rect
                                    key={index}
                                    x={index * 2}
                                    width={1.1}
                                    y={20 - sample * 17}
                                    height={sample * 34}
                                    rx={0.4}
                                  />
                                );
                              });
                            })()}
                          </svg>
                          <div className="clip-bar audio-bar">
                            <span>{clip.label}</span>
                            {width > 110 && <em>{formatDuration(clip.duration)}</em>}
                          </div>
                        </>
                      )}

                      {offline && <div className="clip-offline-tag">OFFLINE</div>}

                      {!offline && !track.locked && (
                        <>
                          <div
                            className="clip-trim left"
                            title="Trim in point"
                            onPointerDown={(event) => {
                              event.stopPropagation();
                              if (!selectedSet.has(clip.id)) {
                                onSelectClip(clip.id, track.id, { toggle: false, range: false });
                              }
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
                              const snapped = snapPointDetailed(rawStart, edges);
                              const start = Math.max(
                                floor,
                                Math.min(trim.originStart + trim.originDuration - MIN_CLIP, snapped.value),
                              );
                              setSnapGuide(snapped.guide);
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
                                setSnapGuide(null);
                                event.currentTarget.releasePointerCapture(event.pointerId);
                              }
                            }}
                            onPointerCancel={() => {
                              trimRef.current = null;
                              setSnapGuide(null);
                            }}
                          />
                          <div
                            className="clip-trim right"
                            title="Trim out point"
                            onPointerDown={(event) => {
                              event.stopPropagation();
                              if (!selectedSet.has(clip.id)) {
                                onSelectClip(clip.id, track.id, { toggle: false, range: false });
                              }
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
                              const snapped = snapPointDetailed(rawEnd, edges);
                              const duration = Math.max(
                                MIN_CLIP,
                                Math.min(maxDuration, snapped.value - trim.originStart),
                              );
                              setSnapGuide(snapped.guide);
                              onTrimClip(
                                clip.id,
                                { start: trim.originStart, duration, inPoint: trim.originInPoint },
                                "right",
                              );
                            }}
                            onPointerUp={(event) => {
                              if (trimRef.current?.clipId === clip.id) {
                                trimRef.current = null;
                                setSnapGuide(null);
                                event.currentTarget.releasePointerCapture(event.pointerId);
                              }
                            }}
                            onPointerCancel={() => {
                              trimRef.current = null;
                              setSnapGuide(null);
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

            {snapGuide !== null && (
              <div className="tl-snap active" style={{ left: snapGuide * pps }}>
                <span className="tl-snap-tag">{formatTimecode(snapGuide)}</span>
              </div>
            )}
            <div className="tl-playhead" style={{ left: playhead * pps }}>
              <span className="tl-playhead-grip" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
