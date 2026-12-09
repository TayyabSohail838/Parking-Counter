/**
 * Number-plate reading (ANPR), fully in the browser.
 *
 *   1. plate-detector.onnx  YOLOv9-tiny trained on licence plates (384x384,
 *                           NMS built in) finds the plate on a vehicle crop
 *   2. OpenCV.js            crops the plate from the full-resolution frame and
 *                           resizes it to 128x64 RGB
 *   3. plate-ocr.onnx       fast-plate-ocr "global" CCT model reads up to 10
 *                           characters (0-9, A-Z) in one pass
 *
 * Models: github.com/ankandrew/open-image-models and
 * github.com/ankandrew/fast-plate-ocr (both MIT). Trained on plates from 60+
 * countries; plates written in Latin letters and digits read best.
 *
 * Both models are small and run on the CPU (WebAssembly) so they never compete
 * with the vehicle detector for the GPU.
 */
import type * as Ort from "onnxruntime-web";
import { fetchWithProgress } from "./detector";
import { loadOpenCV, loadOrt, withOrtQueue, type CV } from "./runtime";
import type { Box } from "./types";

const DET_URL = "/models/plate-detector.onnx";
const OCR_URL = "/models/plate-ocr.onnx";
const DET_SIZE = 384;
const OCR_W = 128;
const OCR_H = 64;
const SLOTS = 10;
const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_";
const PAD = "_";

/** Plate box must score at least this to be read. */
export const PLATE_DET_MIN = 0.5;
/** A read counts toward the vote only above this mean character confidence. */
export const PLATE_READ_MIN = 0.8;
/** Weaker reads (motion blur, distance) are kept for a character-by-character consensus. */
export const PLATE_WEAK_MIN = 0.5;

export interface PlateRead {
  text: string;
  /** mean confidence of the characters (0-1) */
  conf: number;
  /** plate box in full-frame pixels */
  box: Box;
  /** small JPEG of the plate, for tickets and checking */
  image: string;
}

export class PlateReader {
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(
    private cv: CV,
    private ort: typeof Ort,
    private det: Ort.InferenceSession,
    private ocr: Ort.InferenceSession,
  ) {}

  static async create(onProgress: (f: number) => void = () => {}): Promise<PlateReader> {
    const [cv, ort] = await Promise.all([loadOpenCV(), loadOrt()]);
    let a = 0, b = 0;
    const report = () => onProgress((a * 7.4 + b * 5) / 12.4); // MB-weighted progress
    const [detBuf, ocrBuf] = await Promise.all([
      fetchWithProgress(DET_URL, (f) => { a = f; report(); }),
      fetchWithProgress(OCR_URL, (f) => { b = f; report(); }),
    ]);
    const opts = { executionProviders: ["wasm"] };
    // Queued with the vehicle detector's setup: parallel session creates hang the tab.
    const [det, ocr] = await withOrtQueue(async () => [
      await ort.InferenceSession.create(detBuf, opts),
      await ort.InferenceSession.create(ocrBuf, opts),
    ] as const);
    return new PlateReader(cv, ort, det, ocr);
  }

  /** Read the plate of one vehicle. Queued, so calls never overlap. Null if no plate is found. */
  read(frame: HTMLCanvasElement, vehicle: Box): Promise<PlateRead | null> {
    const run = this.queue.then(() => this.readNow(frame, vehicle));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async readNow(frame: HTMLCanvasElement, vehicle: Box): Promise<PlateRead | null> {
    const { cv, ort } = this;
    // Vehicle crop, a little larger than the box (plates sit on the edge).
    const W = frame.width, H = frame.height;
    const padX = (vehicle[2] - vehicle[0]) * 0.04, padY = (vehicle[3] - vehicle[1]) * 0.04;
    const vx = Math.max(0, Math.floor(vehicle[0] - padX));
    const vy = Math.max(0, Math.floor(vehicle[1] - padY));
    const vw = Math.min(W, Math.ceil(vehicle[2] + padX)) - vx;
    const vh = Math.min(H, Math.ceil(vehicle[3] + padY)) - vy;
    if (vw < 40 || vh < 30) return null;

    const full = cv.imread(frame);
    const car = full.roi(new cv.Rect(vx, vy, vw, vh));
    const rgb = new cv.Mat();
    const resized = new cv.Mat();
    const boxed = new cv.Mat();
    let input: Float32Array;
    const s = DET_SIZE / Math.max(vw, vh);
    const nw = Math.round(vw * s), nh = Math.round(vh * s);
    const px = Math.floor((DET_SIZE - nw) / 2), py = Math.floor((DET_SIZE - nh) / 2);
    try {
      cv.cvtColor(car, rgb, cv.COLOR_RGBA2RGB);
      cv.resize(rgb, resized, new cv.Size(nw, nh), 0, 0, cv.INTER_LINEAR);
      cv.copyMakeBorder(resized, boxed, py, DET_SIZE - nh - py, px, DET_SIZE - nw - px,
        cv.BORDER_CONSTANT, new cv.Scalar(114, 114, 114, 255));
      const blob = cv.blobFromImage(boxed, 1 / 255, new cv.Size(DET_SIZE, DET_SIZE), new cv.Scalar(0, 0, 0, 0), false, false);
      input = blob.data32F.slice();
      blob.delete();
    } finally {
      rgb.delete();
      resized.delete();
      boxed.delete();
      car.delete();
    }

    try {
      // --- 1. find the plate --------------------------------------------
      const detOut = await this.det.run({ [this.det.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, DET_SIZE, DET_SIZE]) });
      const rows = detOut[this.det.outputNames[0]];
      const d = rows.data as Float32Array; // [n, 7]: batch, x1, y1, x2, y2, class, score
      let best = -1, bestScore = PLATE_DET_MIN;
      for (let i = 0; i < rows.dims[0]; i++) if (d[i * 7 + 6] > bestScore) { bestScore = d[i * 7 + 6]; best = i; }
      if (best < 0) return null;
      const toFrameX = (v: number) => vx + (v - px) / s;
      const toFrameY = (v: number) => vy + (v - py) / s;
      const x1 = Math.max(0, Math.floor(toFrameX(d[best * 7 + 1])));
      const y1 = Math.max(0, Math.floor(toFrameY(d[best * 7 + 2])));
      const x2 = Math.min(W, Math.ceil(toFrameX(d[best * 7 + 3])));
      const y2 = Math.min(H, Math.ceil(toFrameY(d[best * 7 + 4])));
      if (x2 - x1 < 12 || y2 - y1 < 5) return null; // too small to read

      // --- 2. crop + resize with OpenCV, 3. read it ----------------------
      const plate = full.roi(new cv.Rect(x1, y1, x2 - x1, y2 - y1));
      const plateRgb = new cv.Mat();
      const small = new cv.Mat();
      let pixels: Uint8Array;
      try {
        cv.cvtColor(plate, plateRgb, cv.COLOR_RGBA2RGB);
        cv.resize(plateRgb, small, new cv.Size(OCR_W, OCR_H), 0, 0, cv.INTER_LINEAR);
        pixels = new Uint8Array(small.data); // HWC uint8, what the OCR model expects
      } finally {
        plate.delete();
        plateRgb.delete();
        small.delete();
      }
      const ocrOut = await this.ocr.run({ [this.ocr.inputNames[0]]: new ort.Tensor("uint8", pixels, [1, OCR_H, OCR_W, 3]) });
      const probs = ocrOut.plate.data as Float32Array; // [1, 10, 37], already softmaxed
      let text = "";
      let sum = 0, n = 0;
      for (let k = 0; k < SLOTS; k++) {
        let bi = 0;
        for (let c = 1; c < ALPHABET.length; c++) if (probs[k * 37 + c] > probs[k * 37 + bi]) bi = c;
        const ch = ALPHABET[bi];
        if (ch === PAD) continue;
        text += ch;
        sum += probs[k * 37 + bi];
        n++;
      }
      if (text.length < 3) return null;
      return { text, conf: n ? sum / n : 0, box: [x1, y1, x2, y2], image: plateImage(frame, x1, y1, x2, y2) };
    } finally {
      full.delete();
    }
  }
}

/** A small JPEG of the plate area (for the ticket list and checking a read). */
function plateImage(frame: HTMLCanvasElement, x1: number, y1: number, x2: number, y2: number) {
  const c = document.createElement("canvas");
  const w = x2 - x1, h = y2 - y1;
  const scale = Math.min(3, 180 / w);
  c.width = Math.round(w * scale);
  c.height = Math.round(h * scale);
  c.getContext("2d")!.drawImage(frame, x1, y1, w, h, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.8);
}

let shared: Promise<PlateReader> | null = null;
/** One plate reader per page, loaded only when plate reading is switched on. */
export function getPlateReader(onProgress?: (f: number) => void): Promise<PlateReader> {
  if (!shared) {
    shared = PlateReader.create(onProgress);
    shared.catch(() => (shared = null));
  }
  return shared;
}

/**
 * Votes on a vehicle's plate across frames: each confident read adds its
 * confidence to that text. The plate is "locked" once one text has 3 reads
 * that agree, so one blurry frame can't decide it.
 *
 * A moving car is often on screen for only a second or two, and its plate is
 * blurred, so it may never get 2 confident reads that agree. Then the weaker
 * reads are combined character by character: each frame gets a different
 * character wrong, and together they usually spell the plate.
 */
export class PlateVote {
  private votes = new Map<string, { score: number; count: number; image: string }>();
  private reads: { text: string; conf: number; image: string }[] = [];
  attempts = 0;
  lastTry = -99;

  add(r: PlateRead) {
    if (r.conf >= PLATE_WEAK_MIN) {
      this.reads.push({ text: r.text, conf: r.conf, image: r.image });
      if (this.reads.length > 40) this.reads.shift();
    }
    if (r.conf < PLATE_READ_MIN) return;
    const v = this.votes.get(r.text) ?? { score: 0, count: 0, image: r.image };
    v.score += r.conf;
    v.count += 1;
    if (r.conf >= 0.9) v.image = r.image;
    this.votes.set(r.text, v);
  }

  /** Best text so far, or null. */
  best(): { text: string; score: number; count: number; image: string } | null {
    let out: { text: string; score: number; count: number; image: string } | null = null;
    for (const [text, v] of this.votes) if (!out || v.score > out.score) out = { text, ...v };
    if (out && out.count >= 2) return out;
    return this.consensus() ?? out;
  }

  /** Character-by-character vote over all reads of the most common length. */
  private consensus(): { text: string; score: number; count: number; image: string } | null {
    if (!this.reads.length) return null;
    const byLen = new Map<number, number>();
    for (const r of this.reads) byLen.set(r.text.length, (byLen.get(r.text.length) ?? 0) + r.conf);
    const len = [...byLen].sort((a, b) => b[1] - a[1])[0][0];
    const same = this.reads.filter((r) => r.text.length === len);
    // Needs a few reads, and they must mostly agree on every character:
    // better "UNREAD" (staff types it) than a confident-looking wrong plate.
    if (same.length < 3) return null;
    const total = same.reduce((s, r) => s + r.conf, 0);
    let text = "";
    for (let i = 0; i < len; i++) {
      const w = new Map<string, number>();
      for (const r of same) w.set(r.text[i], (w.get(r.text[i]) ?? 0) + r.conf);
      const [ch, weight] = [...w].sort((a, b) => b[1] - a[1])[0];
      if (weight / total < 0.5) return null;
      text += ch;
    }
    const top = same.reduce((a, b) => (b.conf > a.conf ? b : a));
    return { text, score: total, count: 0, image: top.image };
  }

  get locked() {
    const b = this.best();
    return !!b && b.count >= 3;
  }
}

/** Edit distance, to match an exiting car's plate to an entry with one misread character. */
export function plateDistance(a: string, b: string) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}
