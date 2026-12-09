"use client";

import { useEffect, useRef, useState } from "react";
import s from "./landing.module.css";

/**
 * Giant brand word across the bottom of the footer. Its letters wait below the
 * edge, tilted, and spring up one after another the first time the footer
 * scrolls into view. Hovering a letter lifts it. Decorative only.
 */
export function FooterWordmark({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setShown(true);
          io.disconnect();
        }
      },
      { threshold: 0.35 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const letters = [...text];
  const mid = (letters.length - 1) / 2;

  return (
    <div className={s.wordmarkBox} aria-hidden="true">
      <p ref={ref} className={s.wordmark} data-in={shown ? "go" : "wait"}>
        {letters.map((ch, i) => (
          <span key={i} style={{ "--i": i, "--tilt": `${(i - mid) * 5}deg` } as React.CSSProperties}>
            {ch}
          </span>
        ))}
      </p>
    </div>
  );
}
