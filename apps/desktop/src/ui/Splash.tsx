import { useEffect, useRef, useState } from "react";
import { LogoMark } from "./icons";

const WORD = ["Q", "O", "V", "R"];

/**
 * First-launch bumper: mark draw-in, staggered wordmark, progress sweep, then a
 * short cross-fade into the workspace. Click, Space or Escape skips it.
 */
export function Splash({ onDone }: { onDone: () => void }) {
  const [leaving, setLeaving] = useState(false);
  const finished = useRef(false);

  const finish = (immediate = false) => {
    if (finished.current) return;
    finished.current = true;
    setLeaving(true);
    window.setTimeout(onDone, immediate ? 120 : 340);
  };

  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const hold = reduced ? 1100 : 1800;
    const timer = window.setTimeout(() => finish(), hold);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === " " || event.key === "Enter") {
        event.preventDefault();
        finish();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      className={`splash ${leaving ? "leaving" : ""}`}
      onClick={() => finish(true)}
      role="presentation"
    >
      <div className="splash-grid" aria-hidden="true" />
      <div className="splash-glow" aria-hidden="true" />

      <div className="splash-center">
        <div className="splash-mark">
          <span className="splash-ring" aria-hidden="true" />
          <LogoMark size={76} />
        </div>

        <h1 className="splash-word" aria-label="QOVR">
          {WORD.map((letter, index) => (
            <span key={letter} style={{ animationDelay: `${320 + index * 80}ms` }}>
              {letter}
            </span>
          ))}
        </h1>

        <p className="splash-tag">local-first · plugin-native · yours forever</p>

        <div className="splash-progress" role="presentation">
          <span />
        </div>
        <p className="splash-step">warming up the renderer</p>
      </div>

      <button
        type="button"
        className="splash-skip"
        onClick={(event) => {
          event.stopPropagation();
          finish(true);
        }}
      >
        Skip intro
      </button>

      <p className="splash-foot">v0.1.0 · spike 1</p>
    </div>
  );
}
