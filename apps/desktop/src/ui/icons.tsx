const STROKE: Record<string, string> = {
  play: "M8 5.5v13l11-6.5z",
  pause: "M8 5h3v14H8zM13 5h3v14h-3z",
  toStart: "M6 5v14M19 5.5l-9 6.5 9 6.5z",
  toEnd: "M18 5v14M5 5.5l9 6.5-9 6.5z",
  stepBack: "M14 6l-6 6 6 6M7 6v12",
  stepForward: "M10 6l6 6-6 6M17 6v12",
  scissors: "M7 7.5a2.5 2.5 0 1 0-3.5 3.5L16 20M7 16.5a2.5 2.5 0 1 1-3.5-3.5L16 4",
  magnet: "M6 4v7a6 6 0 0 0 12 0V4h-4v7a2 2 0 0 1-4 0V4z",
  zoomIn: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16.5 16.5L21 21M8 11h6M11 8v6",
  zoomOut: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16.5 16.5L21 21M8 11h6",
  volume: "M4 10v4h3l4 3V7L7 10H4zM15 9.5a4 4 0 0 1 0 5M18 6.5a8 8 0 0 1 0 11",
  mute: "M4 10v4h3l4 3V7L7 10H4zM16 10l4 4M20 10l-4 4",
  eye: "M2.5 12S6 6.5 12 6.5 21.5 12 21.5 12 18 17.5 12 17.5 2.5 12 2.5 12zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  lock: "M7 10V8a5 5 0 0 1 10 0v2M5.5 10h13v10h-13z",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  import: "M12 4v10M7.5 10L12 14.5 16.5 10M5 20h14",
  export: "M12 20V9M7.5 13.5L12 9l4.5 4.5M5 4h14",
  trash: "M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13",
  film: "M3.5 5h17v14h-17zM7.5 5v14M16.5 5v14M3.5 9h4M3.5 15h4M16.5 9h4M16.5 15h4",
  music: "M9 18V5.5l11-2V16M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zm11-2a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
  captions: "M3.5 6h17v12h-17zM9 11.5a2 2 0 1 0 0 3M16 11.5a2 2 0 1 0 0 3",
  sparkle: "M12 3l1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7zM18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z",
  grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  sliders: "M4 8h10M18 8h2M4 16h4M12 16h8M15 5v6M7 13v6",
  settings: "M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3.9a7 7 0 0 0-2-1.2L14.2 3H9.8l-.4 2.6a7 7 0 0 0-2 1.2l-2.3-.9-2 3.4 2 1.5a7 7 0 0 0 0 2.4l-2 1.5 2 3.4 2.3-.9a7 7 0 0 0 2 1.2l.4 2.6h4.4l.4-2.6a7 7 0 0 0 2-1.2l2.3.9 2-3.4-2-1.5c.1-.4.1-.8.1-1.2z",
  keyboard: "M3 7h18v10H3zM7 11h.01M11 11h.01M15 11h.01M7 14h10",
  undo: "M8.5 7L3.5 12l5 5M3.5 12h10a6 6 0 0 1 6 6",
  redo: "M15.5 7l5 5-5 5M20.5 12h-10a6 6 0 0 0-6 6",
  chevronDown: "M6 9.5l6 6 6-6",
  check: "M5 12.5l4.5 4.5L19.5 7",
  close: "M6 6l12 12M18 6L6 18",
  info: "M12 11v6M12 6.8h.01M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z",
  loop: "M5 9a4 4 0 0 1 4-4h9M18 3l3 4-3 4M19 15a4 4 0 0 1-4 4H6M6 21l-3-4 3-4",
  fullscreen: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  markerIn: "M6 4v16M6 5h9l-3 3 3 3H6",
  markerOut: "M18 4v16M18 5h-9l3 3-3 3h9",
  frame: "M4 4h16v16H4zM4 9h16M9 4v5",
  folder: "M3 6.5h6l2 2h10V20H3z",
  home: "M4 11.5L12 4l8 7.5M6.5 10v9.5h11V10M10 19.5v-6h4v6",
  chevronLeft: "M14 6l-6 6 6 6",
  chevronRight: "M10 6l6 6-6 6",
  save: "M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7.5V12l3 2",
  cpu: "M7 7h10v10H7zM9.5 3.5v3M14.5 3.5v3M9.5 17.5v3M14.5 17.5v3M3.5 9.5h3M3.5 14.5h3M17.5 9.5h3M17.5 14.5h3",
  cursor: "M6 3.5L19 12l-5.9 1.3 2.3 6-2.8 1-2.3-6L6 17.5z",
};

const FILLED = new Set(["play", "pause", "toStart", "toEnd", "stepBack", "stepForward"]);

export type IconName = keyof typeof STROKE;

export function Icon({
  name,
  size = 16,
  className,
}: {
  name: IconName;
  size?: number;
  className?: string;
}) {
  const filled = FILLED.has(name);
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      className={className}
      fill={filled ? "currentColor" : "none"}
      stroke={filled ? "none" : "currentColor"}
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={STROKE[name]} />
    </svg>
  );
}

export function LogoMark({ size = 22 }: { size?: number }) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden="true" focusable="false">
      <rect
        x="2"
        y="2"
        width="28"
        height="28"
        rx="8"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        opacity="0.85"
      />
      <path d="M12 10.5v11l8.5-5.5z" fill="currentColor" />
      <path d="M20.5 20.5L26.5 26.5" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}
