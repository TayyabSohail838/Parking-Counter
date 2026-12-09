"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { endSession, recordEvents, startSession } from "@/lib/history";
import { getDetector, removeProgressListener, type Detector, type LoadProgress, type ModelSize } from "@/lib/vision/detector";
import { CountingSession, LOW_CONF, type SessionConfig, type Track } from "@/lib/vision/tracker";
import { CLASS_NAMES, type Backend, type Counts } from "@/lib/vision/types";
import { getPlateReader, PlateVote, type PlateReader } from "@/lib/vision/plates";
import { UNREAD } from "@/lib/tickets";
import { closeTicket, openTicket, type Ticket } from "@/lib/tickets";

const ANALYSE_WIDTH = 640; // frames are shrunk to this width before detection
const BUCKET_MS = 10_000; // timeline resolution
const MAX_BUCKETS = 30; // 5 minutes of timeline
const MAX_EVENTS = 40;
/** A vehicle's plate is read only once it is at least this wide in the full frame (px). */
const PLATE_MIN_VEHICLE_PX = 150;
/** Frames between two plate reads of the same vehicle (slower once its vote has settled).
 *  Every frame until then: a moving car is only on screen for a second or two. */
const PLATE_EVERY = 1;
const PLATE_EVERY_LOCKED = 8;
/** A crossing waits at most this many frames for its plate before the ticket is made. */
const PENDING_MAX_FRAMES = 40;

export type EngineStatus = "loading" | "ready" | "running" | "error";
export type PlateStatus = "off" | "loading" | "ready" | "error";

/** A line crossing waiting for its vehicle's plate before the ticket is made. */
interface PendingCrossing {
  trackId: number;
  dir: "in" | "out";
  at: number;
  frameNo: number;
}

export interface CountEvent {
  key: string;
  time: string;
  id: number;
  name: string;
  dir: "in" | "out";
}

export interface Bucket {
  start: number;
  in: number;
  out: number;
}

/** What the canvas needs to draw the latest analysed frame. */
export interface FrameResult {
  width: number;
  height: number;
  tracks: Track[];
  flash: Set<number>;
  inZone: Set<number>;
  /** Full-resolution copy of the exact frame these boxes came from. The stage
   *  shows this instead of the live video, so boxes always sit on the
   *  vehicles (live video runs ~100 ms ahead of the detections). */
  frame: HTMLCanvasElement | null;
  /** best plate reading per track id (plate reading on) */
  plates: Map<number, string>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function useCounterEngine(
  videoRef: RefObject<HTMLVideoElement | null>,
  config: SessionConfig,
  model: ModelSize = "fast",
  platesOn = false,
) {
  const [rawStatus, setStatus] = useState<EngineStatus>("loading");
  // Which model the current detector is - while it differs from `model`, a new
  // one is loading (derived, so no state is set synchronously in an effect).
  const [loadedModel, setLoadedModel] = useState<ModelSize | null>(null);
  const status: EngineStatus = rawStatus !== "error" && loadedModel !== model ? "loading" : rawStatus;
  const [progress, setProgress] = useState<LoadProgress>({ stage: "opencv" });
  const [error, setError] = useState<string | null>(null);
  const [backend, setBackend] = useState<Backend | null>(null);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [stats, setStats] = useState({ fps: 0, ms: 0 });
  const [events, setEvents] = useState<CountEvent[]>([]);
  const [timeline, setTimeline] = useState<Bucket[]>([]);

  const detectorRef = useRef<Detector | null>(null);
  const sessionRef = useRef<CountingSession | null>(null);
  const resultRef = useRef<FrameResult | null>(null);
  const runningRef = useRef(false);
  const historyRef = useRef<string | null>(null); // current history session id
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const frameBufs = useRef<(HTMLCanvasElement | undefined)[]>([]);
  const frameFlip = useRef(0);

  // ---- number plates + parking tickets ----
  const [plateStatus, setPlateStatus] = useState<PlateStatus>("off");
  const [plateProgress, setPlateProgress] = useState(0);
  // Receipts wait in line: two cars leaving close together must not hide the first slip.
  const [receipts, setReceipts] = useState<Ticket[]>([]);
  const dismissReceipt = useCallback(() => setReceipts((q) => q.slice(1)), []);
  const [entryTicket, setEntryTicket] = useState<Ticket | null>(null);
  const plateReaderRef = useRef<PlateReader | null>(null);
  const platesOnRef = useRef(platesOn);
  const votesRef = useRef(new Map<number, PlateVote>());
  const pendingRef = useRef<PendingCrossing[]>([]);
  const frameNoRef = useRef(0);

  /** Turn a waiting crossing into a ticket (IN) or a receipt (OUT), with the best plate read so far. */
  const finishCrossing = useCallback((p: PendingCrossing) => {
    const best = votesRef.current.get(p.trackId)?.best();
    const plate = best?.text ?? UNREAD;
    if (p.dir === "in") setEntryTicket(openTicket(plate, p.at, best?.image));
    else {
      const r = closeTicket(plate, p.at, best?.image);
      setReceipts((q) => [...q, r]);
    }
  }, []);

  /** Finish every waiting crossing now (video ended, stopped or switched) so none is lost. */
  const flushPending = useCallback(() => {
    const pending = pendingRef.current;
    pendingRef.current = [];
    pending.forEach(finishCrossing);
  }, [finishCrossing]);

  // Load the plate models only when plate reading is switched on.
  useEffect(() => {
    platesOnRef.current = platesOn;
    if (!platesOn) return;
    let cancelled = false;
    getPlateReader((f) => !cancelled && setPlateProgress(f))
      .then((r) => {
        if (cancelled) return;
        plateReaderRef.current = r;
        setPlateStatus("ready");
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setPlateStatus("error");
        setError(`Could not load the number-plate models: ${e instanceof Error ? e.message : String(e)}`);
      });
    return () => {
      cancelled = true;
    };
  }, [platesOn]);

  // Load OpenCV.js, ONNX Runtime and the model as soon as the page opens, and
  // again when the user picks another model. Detectors are page-wide
  // singletons (one per model), so they are never disposed here. While a new
  // model loads the counting loop just waits; it resumes on the new model.
  useEffect(() => {
    let cancelled = false;
    const onProgress = (p: LoadProgress) => !cancelled && setProgress(p);
    detectorRef.current = null;
    getDetector(onProgress, model)
      .then((d) => {
        if (cancelled) return;
        detectorRef.current = d;
        setBackend(d.backend);
        setLoadedModel(model);
        setStatus((s) => (s === "loading" ? (runningRef.current ? "running" : "ready") : s));
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setStatus("error");
        setError(`Could not start the detector: ${e instanceof Error ? e.message : String(e)}`);
      });
    return () => {
      cancelled = true;
      removeProgressListener(onProgress);
    };
  }, [model]);

  // Stop the counting loop when the page goes away.
  useEffect(() => () => {
    runningRef.current = false;
  }, []);

  const resetStats = useCallback(() => {
    setEvents([]);
    setTimeline([]);
    resultRef.current = null;
    votesRef.current.clear();
    pendingRef.current = [];
  }, []);

  // A new counting session whenever what/how we count changes.
  useEffect(() => {
    const contains = (poly: [number, number][], x: number, y: number) =>
      detectorRef.current ? detectorRef.current.pointInPolygon(poly, x, y) : false;
    sessionRef.current = new CountingSession(config, contains);
    setCounts(sessionRef.current.counts());
    resetStats();
  }, [config, resetStats]);

  // Each start gets a new run id. A loop only keeps going - and only writes
  // results - while its id is current, so a stop / new video can never leave
  // two loops running on one model, or let an old loop that was mid-detection
  // paint its stale frame after the switch (which froze the picture).
  const runIdRef = useRef(0);

  const loop = useCallback(async (runId: number) => {
    let fps = 0;
    const current = () => runningRef.current && runIdRef.current === runId;
    while (current()) {
      const video = videoRef.current;
      const detector = detectorRef.current;
      const session = sessionRef.current;
      const ready = video && video.readyState >= 2 && video.videoWidth > 0 && !video.paused;
      if (!detector || !session || !ready) {
        if (pendingRef.current.length && video && (video.paused || video.ended)) flushPending();
        await sleep(100);
        continue;
      }

      const t0 = performance.now();
      // Grab the video ONCE, at full size, for display (see FrameResult.frame),
      // then make the small analysis copy from that grab - not from the video
      // again: the video can advance between two drawImage calls (measured),
      // which left boxes trailing moving vehicles. Two display canvases
      // alternate so the one on screen is never overwritten mid-display.
      const frame = (frameBufs.current[frameFlip.current ^= 1] ??= document.createElement("canvas"));
      frame.width = video.videoWidth;
      frame.height = video.videoHeight;
      frame.getContext("2d", { willReadFrequently: true })!.drawImage(video, 0, 0);
      const canvas = (canvasRef.current ??= document.createElement("canvas"));
      const scale = Math.min(1, ANALYSE_WIDTH / video.videoWidth);
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      canvas.getContext("2d", { willReadFrequently: true })!.drawImage(frame, 0, 0, canvas.width, canvas.height);
      try {
        // Low floor on purpose: weak detections only extend tracks (Tracker.update).
        const dets = await detector.detect(canvas, session.detectIds, LOW_CONF);
        if (!current()) break; // stopped or a new source started while detecting
        if (session !== sessionRef.current) continue; // settings changed mid-frame
        const { tracks, events: newEvents } = session.process(dets, canvas.width, canvas.height);
        const frameNo = ++frameNoRef.current;
        const plates = new Map<number, string>();
        const reader = platesOnRef.current ? plateReaderRef.current : null;
        if (reader) {
          // Read one plate per frame: the biggest vehicle that isn't settled yet
          // and wasn't tried in the last few frames. Reads vote per vehicle.
          const k = frame.width / canvas.width;
          // Who to read: moving vehicles first (parked cars at the edges are
          // big but rarely show a plate), and vehicles that keep failing are
          // tried less often. Up to 2 reads per frame.
          const priority = (t: Track) => {
            const v = votesRef.current.get(t.id);
            const failing = v && !v.best() && v.attempts >= 12 ? 0.15 : 1;
            return (t.box[2] - t.box[0]) * (t.stationary() ? 0.25 : 1) * failing;
          };
          const candidates = tracks
            .filter((t) => (t.box[2] - t.box[0]) * k >= PLATE_MIN_VEHICLE_PX)
            .filter((t) => {
              const v = votesRef.current.get(t.id);
              // keep reading now and then after the vote settles: a sharper,
              // closer read can still overturn an early misread
              return !v || (frameNo - v.lastTry >= (v.locked ? PLATE_EVERY_LOCKED : PLATE_EVERY) && v.attempts < 60);
            })
            .sort((a, b) => priority(b) - priority(a))
            .slice(0, 2);
          for (const candidate of candidates) {
            const vote = votesRef.current.get(candidate.id) ?? new PlateVote();
            votesRef.current.set(candidate.id, vote);
            vote.lastTry = frameNo;
            vote.attempts++;
            const read = await reader.read(frame, candidate.box.map((v) => v * k) as typeof candidate.box);
            if (!current()) break;
            if (read) vote.add(read);
          }
          if (!current()) break;
          for (const t of tracks) {
            const b = votesRef.current.get(t.id)?.best();
            if (b) plates.set(t.id, b.text);
          }
        }
        resultRef.current = {
          width: canvas.width,
          height: canvas.height,
          tracks: [...tracks],
          flash: new Set(session.line?.flash.keys() ?? []),
          inZone: new Set(session.zone?.inside ?? []),
          frame,
          plates,
        };
        setCounts(session.counts());

        // Parking tickets: IN opens a ticket, OUT closes it and makes the receipt.
        // A crossing waits (briefly) for its plate to be settled first.
        if (reader) {
          for (const e of newEvents) pendingRef.current.push({ trackId: e.id, dir: e.dir, at: Date.now(), frameNo });
          pendingRef.current = pendingRef.current.filter((p) => {
            const vote = votesRef.current.get(p.trackId);
            const alive = session.tracker.tracks.some((t) => t.id === p.trackId);
            if (!vote?.locked && alive && frameNo - p.frameNo < PENDING_MAX_FRAMES) return true; // keep waiting
            finishCrossing(p);
            return false;
          });
        }

        if (newEvents.length) {
          // Save to this device's history for the dashboard.
          if (historyRef.current) {
            recordEvents(historyRef.current, newEvents.map((e) => ({ type: CLASS_NAMES[e.cls], dir: e.dir })));
          }
          const now = Date.now();
          const time = new Date(now).toLocaleTimeString([], {
            hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
          });
          setEvents((prev) =>
            [...newEvents.map((e) => ({ key: `${now}-${e.id}`, time, id: e.id, name: CLASS_NAMES[e.cls], dir: e.dir })), ...prev]
              .slice(0, MAX_EVENTS),
          );
          setTimeline((prev) => {
            const start = Math.floor(now / BUCKET_MS) * BUCKET_MS;
            const next = prev.length && prev[prev.length - 1].start === start
              ? prev.slice(0, -1).concat({ ...prev[prev.length - 1] })
              : prev.concat({ start, in: 0, out: 0 });
            const b = next[next.length - 1];
            for (const e of newEvents) b[e.dir] += 1;
            return next.slice(-MAX_BUCKETS);
          });
        }
      } catch (e) {
        if (!current()) break;
        setError(`Detection failed: ${e instanceof Error ? e.message : String(e)}`);
        await sleep(500);
      }

      if (!current()) break;
      const ms = performance.now() - t0;
      fps = fps ? fps * 0.85 + (1000 / ms) * 0.15 : 1000 / ms;
      setStats({ fps: Math.round(fps * 10) / 10, ms: Math.round(ms) });
      await sleep(0); // let the browser paint between frames
    }
  }, [videoRef, finishCrossing, flushPending]);

  const start = useCallback((source: "camera" | "file" | "link" = "camera") => {
    const runId = ++runIdRef.current; // ends any loop still finishing a frame
    flushPending(); // crossings of the previous video still waiting for a plate
    runningRef.current = true;
    // A new camera / video starts from zero (the line and zone stay).
    sessionRef.current?.reset();
    if (sessionRef.current) setCounts(sessionRef.current.counts());
    resetStats();
    historyRef.current = startSession(source);
    setStatus((s) => (s === "error" ? s : detectorRef.current ? "running" : "loading"));
    void loop(runId);
  }, [loop, resetStats, flushPending]);

  const stop = useCallback(() => {
    runIdRef.current++; // the running loop exits and can no longer write results
    runningRef.current = false;
    flushPending();
    if (historyRef.current) endSession(historyRef.current);
    historyRef.current = null;
    resultRef.current = null;
    setStats({ fps: 0, ms: 0 });
    setStatus((s) => (s === "running" ? "ready" : s));
  }, [flushPending]);

  // When loading finishes while the camera is already running, flip to "running".
  useEffect(() => {
    if (backend && runningRef.current) setStatus("running");
  }, [backend]);

  const reset = useCallback(() => {
    sessionRef.current?.reset();
    if (sessionRef.current) setCounts(sessionRef.current.counts());
    resetStats();
  }, [resetStats]);

  return {
    status, progress, error, setError, backend, counts, stats, events, timeline, resultRef, start, stop, reset,
    plateStatus: (platesOn ? (plateStatus === "off" ? "loading" : plateStatus) : "off") as PlateStatus,
    plateProgress, receipt: receipts[0] ?? null, receiptsWaiting: Math.max(0, receipts.length - 1), dismissReceipt, entryTicket,
  };
}
