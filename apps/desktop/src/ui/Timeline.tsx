import { useEffect, useRef, useState } from "react";
import type { Track } from "../types";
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

export function Timeline({
  tracks,
  playhead,
  duration,
  pps,
  onPps,
  selectedClipId,
  onSelectClip,
  onMoveClip,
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
  playhead: number;
  duration: number;
  pps: number;
  onPps: (pps: number) => void;
  selectedClipId: string | null;
  onSelectClip: (clipId: string | null, trackId: string | null) => void;
  onMoveClip: (clipId: string, start: number) => void;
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
  const [tool, setTool] = useState<"select" | "blade">("select");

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
                  return (
                    <div
                      key={clip.id}
                      className={`clip ${track.kind} ${selected ? "selected" : ""}`}
                      style={{ left: clip.start * pps, width }}
                      title={`${clip.label} · ${formatDuration(clip.duration)}`}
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
                        let start = Math.max(0, drag.origin + (event.clientX - drag.startX) / pps);
                        if (snapping) {
                          const nearPlayhead = Math.abs(start - playhead) * pps < 8;
                          start = nearPlayhead
                            ? playhead
                            : Math.round(start * 2) / 2;
                        }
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
