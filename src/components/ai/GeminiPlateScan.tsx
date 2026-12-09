"use client";

import { useState, type RefObject } from "react";
import { closeTicket, findOpen, normalisePlate, openTicket, type Ticket } from "@/lib/tickets";
import { grabFrame, platesGemini, type PlateResult } from "./api";
import s from "./ai.module.css";

interface Props {
  videoRef: RefObject<HTMLVideoElement | null>;
  hasSource: boolean;
  /** open tickets, so each plate offers "check out" when that car is already inside */
  tickets: Ticket[];
  onReceipt: (t: Ticket) => void;
}

/** Thumbnail of the frame Gemini read, kept on the ticket like the automatic plate photo. */
const thumb = (base64: string) => `data:image/jpeg;base64,${base64}`;

/**
 * Gemini reads the number plates in the current frame. Each plate opens a
 * ticket, or - if that car is already inside - checks it out and shows the receipt.
 * Works without the on-device plate models, and reads plates they miss.
 */
export function GeminiPlateScan({ videoRef, hasSource, tickets, onReceipt }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [plates, setPlates] = useState<(PlateResult & { done?: string })[] | null>(null);
  const [frame, setFrame] = useState<string | null>(null);

  const scan = async () => {
    const video = videoRef.current;
    const image = video ? grabFrame(video, 1280) : null; // plates need detail
    if (!image) {
      setError("No video frame yet. Start a camera or a video first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await platesGemini(image);
      setPlates(res.plates);
      setFrame(video ? grabFrame(video, 240) : null);
      if (!res.plates.length) setError("Gemini couldn't find a readable number plate. Wait until a car is close, then scan again.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const act = (i: number) => {
    const p = plates?.[i];
    if (!p) return;
    const inside = findOpen(p.text, tickets);
    let done: string;
    if (inside) {
      const closed = closeTicket(inside.plate);
      onReceipt(closed);
      done = "Checked out";
    } else {
      const t = openTicket(p.text, undefined, frame ? thumb(frame) : undefined);
      done = `Ticket ${String(t.number).padStart(6, "0")} opened`;
    }
    setPlates((list) => list?.map((x, j) => (j === i ? { ...x, done } : x)) ?? null);
  };

  return (
    <div className={s.plateScan}>
      <button className={`btn ${s.geminiBtn}`} disabled={!hasSource || busy} onClick={() => void scan()}>
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden>
          <path d="M12 2c.5 5.5 4.5 9.5 10 10-5.5.5-9.5 4.5-10 10-.5-5.5-4.5-9.5-10-10 5.5-.5 9.5-4.5 10-10z" fill="currentColor" />
        </svg>
        {busy ? "Gemini is reading the plate…" : "Scan plate with Gemini"}
      </button>
      {!hasSource && <p className={s.hint}>Start a camera or video, then Gemini reads the number plate and opens the ticket or prints the receipt.</p>}
      {error && <p className={s.error} role="alert">{error}</p>}
      {plates && plates.length > 0 && (
        <ul className={s.plateList}>
          {plates.map((p, i) => {
            const inside = findOpen(p.text, tickets);
            return (
              <li key={`${p.text}-${i}`}>
                <div>
                  <b>{normalisePlate(p.text) ? p.text : "?"}</b>
                  <small>{p.vehicle}{p.confidence !== "high" && ` · ${p.confidence} confidence`}</small>
                </div>
                {p.done ? <span className={s.doneTag}>{p.done}</span> : (
                  <button className="btn btn-sm" onClick={() => act(i)}>
                    {inside ? "Check out + receipt" : "Open ticket"}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
