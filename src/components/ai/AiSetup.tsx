"use client";

import { useState, type RefObject } from "react";
import { grabFrame, setupGemini, type SetupSuggestion } from "./api";
import s from "./ai.module.css";

interface Props {
  videoRef: RefObject<HTMLVideoElement | null>;
  hasSource: boolean;
  onApply: (s: SetupSuggestion) => void;
}

/** Sends the current frame to Gemini, which picks the settings and draws the line and zone. */
export function AiSetup({ videoRef, hasSource, onApply }: Props) {
  const [goal, setGoal] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SetupSuggestion | null>(null);

  const run = async () => {
    const video = videoRef.current;
    const image = video ? grabFrame(video) : null;
    if (!image) {
      setError("No video frame yet. Start a camera or a video first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const suggestion = await setupGemini(image, goal);
      setResult(suggestion);
      onApply(suggestion);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={s.setup}>
      <label className={s.field}>
        Goal for Gemini (optional)
        <input
          value={goal}
          maxLength={300}
          placeholder="e.g. count cars entering the car park"
          onChange={(e) => setGoal(e.target.value)}
        />
      </label>
      <button className={`btn ${s.geminiBtn}`} disabled={!hasSource || busy} onClick={() => void run()}>
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden>
          <path d="M12 2c.5 5.5 4.5 9.5 10 10-5.5.5-9.5 4.5-10 10-.5-5.5-4.5-9.5-10-10 5.5-.5 9.5-4.5 10-10z" fill="currentColor" />
        </svg>
        {busy ? "Gemini is looking…" : "Auto-setup with Gemini"}
      </button>
      {!hasSource && <p className={s.hint}>Start a camera or video, then Gemini looks at the frame and sets up the line and zone.</p>}
      {error && <p className={s.error} role="alert">{error}</p>}
      {result && !error && (
        <div className={s.note}>
          <b>Gemini sees:</b> {result.scene}
          <span>{result.reasoning}</span>
        </div>
      )}
    </div>
  );
}
