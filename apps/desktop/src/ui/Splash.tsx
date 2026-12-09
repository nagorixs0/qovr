import { useEffect, useRef, useState } from "react";
import { LogoMark } from "./icons";

const WORD = ["Q", "O", "V", "R"];
const STEPS = [
  "booting compositor",
  "warming webgpu",
  "linking media core",
  "loading workspace",
  "ready",
];

/**
 * Compact startup window — roughly the footprint of Discord's boot splash —
 * with a layered logo/orbit animation, a progress sweep and a portal-style
 * exit that reveals the home screen. Click or press Escape to skip.
 */
export function Splash({ onDone }: { onDone: () => void }) {
  const [leaving, setLeaving] = useState(false);
  const [step, setStep] = useState(0);
  const finished = useRef(false);

  const finish = (immediate = false) => {
    if (finished.current) return;
    finished.current = true;
    setLeaving(true);
    window.setTimeout(onDone, immediate ? 140 : 460);
  };

  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const hold = reduced ? 900 : 2650;
    const timer = window.setTimeout(() => finish(), hold);
    const tick = window.setInterval(
      () => setStep((value) => Math.min(STEPS.length - 1, value + 1)),
      reduced ? 180 : 470,
    );
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(tick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === " " || event.key === "Enter") {
        event.preventDefault();
        finish(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      className={`splash boot ${leaving ? "leaving" : ""}`}
      onClick={() => finish(true)}
      role="presentation"
    >
      <div className="splash-grid" aria-hidden="true" />

      <div className="boot-window">
        <div className="boot-chrome" aria-hidden="true">
          <span className="boot-dots">
            <i />
            <i />
            <i />
          </span>
          <span className="boot-chrome-title">QOVR</span>
          <span className="boot-chrome-meta">local</span>
        </div>

        <div className="boot-body">
          <div className="boot-orbit" aria-hidden="true">
            <span className="boot-ring r1" />
            <span className="boot-ring r2" />
            <span className="boot-shard s1" />
            <span className="boot-shard s2" />
            <span className="boot-shard s3" />
            <span className="boot-shard s4" />
            <div className="boot-mark">
              <LogoMark size={62} />
            </div>
          </div>

          <h1 className="boot-word" aria-label="QOVR">
            {WORD.map((letter, index) => (
              <span key={letter} style={{ animationDelay: `${380 + index * 90}ms` }}>
                {letter}
              </span>
            ))}
          </h1>

          <p className="boot-tag">local-first · plugin-native</p>

          <div className="boot-progress" role="presentation">
            <span />
          </div>
          <p className="boot-step">
            {STEPS[step]}
            <em>…</em>
          </p>
        </div>

        <div className="boot-foot">
          <span className="boot-hint">click or press escape to skip</span>
          <span className="boot-ver">v0.1.0</span>
        </div>

        <span className="boot-scan" aria-hidden="true" />
        <span className="boot-flash" aria-hidden="true" />
      </div>
    </div>
  );
}
