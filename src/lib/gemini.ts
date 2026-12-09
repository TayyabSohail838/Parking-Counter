/**
 * Server-only Gemini helpers for the /api/ai/* route handlers.
 *
 * Detection still runs in the browser (YOLO11 + OpenCV.js). Gemini is called
 * only when the user asks for something: a chat answer, a report, or an
 * auto-setup from one camera frame. The API key lives in GEMINI_API_KEY on
 * the server (Vercel env var / .env.local) and never reaches the browser.
 */
import { ApiError, GoogleGenAI, Type, type ContentListUnion, type GenerateContentConfig } from "@google/genai";

/**
 * Models to try, in order. Each Gemini model has its own free-tier quota (some only
 * ~20 requests a day) and the big ones are often overloaded, so one busy or used-up
 * model must not break the AI: we move straight on to the next one. The fast "lite"
 * models come first (about 1 s per answer); the larger ones are the backup.
 * GEMINI_MODEL / GEMINI_FALLBACK_MODEL (comma-separated lists allowed) go in front.
 */
const DEFAULT_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-2.5-flash-lite",
  "gemini-3.6-flash",
  "gemini-2.5-flash",
];
const MODELS = [
  ...new Set(
    [process.env.GEMINI_MODEL, process.env.GEMINI_FALLBACK_MODEL, ...DEFAULT_MODELS]
      .flatMap((m) => (m ?? "").split(","))
      .map((m) => m.trim())
      .filter(Boolean),
  ),
];
export const MODEL = MODELS[0];
const ATTEMPT_TIMEOUT_MS = 25_000; // one slow model must not eat the whole request
const TOTAL_BUDGET_MS = 90_000; // routes allow 120 s
const RETRY_STATUS = new Set([500, 502, 503, 504]);

/** Models that recently said "quota used up" or "overloaded", skipped until the time stored. */
const coolingUntil = new Map<string, number>();

/** How long to skip a model after an error: Google's "retry in 16h5m" hint for quota errors. */
function cooldownMs(e: ApiError) {
  if (e.status !== 429) return 60_000;
  const m = /retry in\s+(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:([\d.]+)s)?/i.exec(e.message);
  const ms = m ? ((+(m[1] ?? 0) * 60 + +(m[2] ?? 0)) * 60 + +(m[3] ?? 0)) * 1000 : 0;
  return Math.min(Math.max(ms, 60_000), 24 * 3600_000);
}

export class AiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

let client: GoogleGenAI | null = null;
function getClient() {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) throw new AiError(503, "The AI isn't set up on this server yet. Add GEMINI_API_KEY to the environment variables.");
  client ??= new GoogleGenAI({ apiKey });
  return client;
}

async function generate(contents: ContentListUnion, config: GenerateContentConfig): Promise<string> {
  const ai = getClient();
  const started = Date.now();
  const now = Date.now();
  // Healthy models first, in order; cooling ones only as a last resort (their limit may have reset).
  const ready = MODELS.filter((m) => (coolingUntil.get(m) ?? 0) <= now);
  const order = [...ready, ...MODELS.filter((m) => !ready.includes(m))];

  let sawQuota = false;
  let sawBusy = false;
  for (const model of order) {
    const left = TOTAL_BUDGET_MS - (Date.now() - started);
    if (left < 3000) break;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), Math.min(ATTEMPT_TIMEOUT_MS, left));
    try {
      const res = await ai.models.generateContent({ model, contents, config: { ...config, abortSignal: abort.signal } });
      const text = res.text?.trim();
      if (!text) continue; // empty answer: let the next model try
      coolingUntil.delete(model);
      return text;
    } catch (e) {
      if (abort.signal.aborted) {
        sawBusy = true;
        coolingUntil.set(model, Date.now() + 60_000); // too slow right now
        continue;
      }
      if (e instanceof ApiError) {
        if (e.status === 401 || e.status === 403 || (e.status === 400 && /api key/i.test(e.message))) {
          throw new AiError(502, "The AI service rejected the API key. Check GEMINI_API_KEY.");
        }
        if (e.status === 429 || RETRY_STATUS.has(e.status)) {
          if (e.status === 429) sawQuota = true;
          else sawBusy = true;
          coolingUntil.set(model, Date.now() + cooldownMs(e));
          continue;
        }
        // 404 (model retired) or 400 (model can't do this request): try the next model.
        if (e.status === 404 || e.status === 400) continue;
        throw new AiError(502, `AI error ${e.status}. Try again.`);
      }
      continue; // network hiccup: next model
    } finally {
      clearTimeout(timer);
    }
  }
  if (sawQuota && !sawBusy) {
    throw new AiError(429, "Today's free AI limit is used up on every model. It resets daily, or add billing to the Gemini key.");
  }
  if (sawBusy) throw new AiError(503, "The AI is very busy right now. Try again in a minute.");
  throw new AiError(502, "Couldn't reach the AI. Check the connection and try again.");
}

// ---------------------------------------------------------------------------
// 1. Chat about the counts
// ---------------------------------------------------------------------------

export interface ChatMessage {
  role: "user" | "model";
  text: string;
}

const CHAT_SYSTEM = `You are the AI analyst inside Parking Counter, an app that counts vehicles and
people from a camera with YOLO11 object detection running in the browser. Vehicles are counted IN or
OUT when they cross a counting line, and counted while inside a zone.

Below is the CURRENT data the user is looking at, as JSON ("scope" says whether it is the live
session or the saved history on the dashboard). It is refreshed with every message.

Rules:
- Answer from this data only. Never invent numbers. If the data can't answer the question (no line
  drawn, no zone, nothing counted yet, too short), say so plainly and say what the user can do.
- If "sample_data" is true, the numbers are a generated preview week, not real counts: mention it.
- Give practical, personalized advice when it helps (staffing, gate or barrier timing, parking
  capacity, queues, safety, camera placement). If you don't know their situation, you may ask.
- Keep answers short and easy to scan: the direct answer first, then at most a few bullets.
  Plain Markdown only (bold, bullets). No tables.

DATA:
`;

export async function chat(data: unknown, messages: ChatMessage[]) {
  return generate(
    messages.map((m) => ({ role: m.role, parts: [{ text: m.text }] })),
    { systemInstruction: CHAT_SYSTEM + JSON.stringify(data) },
  );
}

// ---------------------------------------------------------------------------
// 2. Report
// ---------------------------------------------------------------------------

const REPORT_SYSTEM = `You write short, clear analytics reports for Parking Counter, a vehicle and
people counter (YOLO11 detection, a counting line for IN/OUT, and a zone for occupancy). Write in
Markdown for a busy car-park or site manager. Use only the numbers in the data; never invent any.
If something is missing (no line, no zone, very little data) say so briefly instead of guessing.
If "sample_data" is true, say in the summary line that this is preview data.

Structure:
# <a fitting title>
One-sentence summary.
## Key numbers
Bullets: totals, IN vs OUT balance (net arrivals), vehicle mix with percentages, zone figures if any.
## Activity over time
Busiest and quietest periods with times, trends, unusual spikes.
## Insights
2-4 bullets on what the numbers mean.
## Recommendations
2-4 concrete, practical actions.

Under 350 words. Only ## headings, bullets and **bold**. No tables.`;

export async function report(data: unknown, context: string) {
  let prompt = "Write the report for this data.";
  if (context) prompt += `\nWhat the camera watches, according to the user: ${context}`;
  return generate(prompt + "\n\nDATA:\n" + JSON.stringify(data), { systemInstruction: REPORT_SYSTEM });
}

// ---------------------------------------------------------------------------
// 3. Auto-setup from one frame
// ---------------------------------------------------------------------------

const POINT = {
  type: Type.OBJECT,
  properties: {
    x: { type: Type.INTEGER, description: "0-1000, left to right" },
    y: { type: Type.INTEGER, description: "0-1000, top to bottom" },
  },
  required: ["x", "y"],
  propertyOrdering: ["x", "y"],
};

const SETUP_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    scene: { type: Type.STRING, description: "One or two sentences describing the scene and how vehicles / people move." },
    classes: { type: Type.STRING, enum: ["vehicles", "people", "all"] },
    anchor: { type: Type.STRING, enum: ["center", "bottom"] },
    view: { type: Type.STRING, enum: ["street", "overhead"] },
    line_start: POINT,
    line_end: POINT,
    in_side: { ...POINT, description: "A point on the side of the line that ENTERING objects move towards." },
    zone: { type: Type.ARRAY, items: POINT, description: "3-8 corners of the zone, in order around it." },
    reasoning: { type: Type.STRING, description: "Why these choices, max 2 short sentences." },
  },
  required: ["scene", "classes", "anchor", "view", "line_start", "line_end", "in_side", "zone", "reasoning"],
  propertyOrdering: ["scene", "classes", "anchor", "view", "line_start", "line_end", "in_side", "zone", "reasoning"],
};

const SETUP_SYSTEM = `You configure Parking Counter, a vehicle and people counter, from one camera frame.
Settings:
- classes: what to count: "vehicles", "people" or "all".
- view: "overhead" if the camera looks straight down (drone, ceiling, high pole), else "street".
- anchor: "bottom" (box bottom) for angled street / CCTV cameras where vehicles overlap; "center" otherwise
  and always for overhead views.
- counting LINE (line_start, line_end): objects whose path crosses it are counted IN or OUT. Put it
  across the main flow (perpendicular to the movement): an entrance, exit, ramp, lane, road or
  doorway, spanning the whole path, where objects are clearly visible. Keep away from frame edges.
- in_side: any point clearly on the side of the line that ENTERING objects move towards (into the car
  park, into the building, or the main direction of traffic).
- ZONE: a polygon for live occupancy: parking bays, a queue, a waiting area, a drop-off spot or an
  intersection box. It must not cover the whole frame.
Coordinates are integers 0-1000 relative to the image (x left to right, y top to bottom).
If the user gives a goal, follow it.`;

type Pt = { x: number; y: number };
interface SetupRaw {
  scene: string;
  classes: string;
  anchor: string;
  view: string;
  line_start: Pt;
  line_end: Pt;
  in_side: Pt;
  zone: Pt[];
  reasoning: string;
}

const side = (p: number[], a: number[], b: number[]) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1);
const norm = (p: Pt): [number, number] => [clamp01(Number(p?.x) / 1000), clamp01(Number(p?.y) / 1000)];

export async function suggestSetup(jpegBase64: string, goal: string) {
  let prompt = "Suggest the counter setup for this camera frame.";
  if (goal) prompt += `\nUser's goal: ${goal}`;
  const text = await generate(
    [{ role: "user", parts: [{ inlineData: { mimeType: "image/jpeg", data: jpegBase64 } }, { text: prompt }] }],
    { systemInstruction: SETUP_SYSTEM, responseMimeType: "application/json", responseSchema: SETUP_SCHEMA },
  );
  let s: SetupRaw;
  try {
    s = JSON.parse(text) as SetupRaw;
  } catch {
    throw new AiError(502, "The AI's suggestion couldn't be read. Try again.");
  }
  let a = norm(s.line_start);
  let b = norm(s.line_end);
  if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.02) throw new AiError(502, "The AI suggested an unusable line. Try again.");
  // The tracker counts IN when an object ends up where side(p, a, b) < 0 (the
  // on-screen IN arrow). Order the end points so Gemini's "in" side really is IN.
  if (side(norm(s.in_side), a, b) > 0) [a, b] = [b, a];
  const zone = (Array.isArray(s.zone) ? s.zone : []).slice(0, 12).map(norm);
  return {
    scene: String(s.scene ?? ""),
    reasoning: String(s.reasoning ?? ""),
    classes: (["vehicles", "people", "all"].includes(s.classes) ? s.classes : "vehicles") as "vehicles" | "people" | "all",
    anchor: (s.anchor === "bottom" ? "bottom" : "center") as "center" | "bottom",
    view: (s.view === "overhead" ? "overhead" : "street") as "street" | "overhead",
    line: [a, b],
    zone: zone.length >= 3 ? zone : null,
  };
}

// ---------------------------------------------------------------------------
// Number plates: read every plate in one frame (for parking tickets)
// ---------------------------------------------------------------------------

const PLATE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    plates: {
      type: Type.ARRAY,
      description: "Every vehicle number plate that is readable in the image, closest/largest first.",
      items: {
        type: Type.OBJECT,
        properties: {
          text: { type: Type.STRING, description: "Plate characters exactly as written, Latin letters and digits only, e.g. LEA-1234" },
          vehicle: { type: Type.STRING, description: "Short description, e.g. 'white Toyota Corolla'" },
          confidence: { type: Type.STRING, enum: ["high", "medium", "low"] },
        },
        required: ["text", "vehicle", "confidence"],
      },
    },
  },
  required: ["plates"],
};

const PLATE_SYSTEM = `You read vehicle number plates for a car park's ticketing system.
- Report only plates you can actually see. Never guess a plate that is not visible.
- Write the registration in Latin letters and digits (keep a hyphen or space only if printed).
  Ignore city/province names, slogans, dealer stickers and Urdu/Arabic decoration text.
- If a character is unclear, give your best reading and set confidence to "low".
- Return an empty list when no plate is readable.`;

export interface PlateResult {
  text: string;
  vehicle: string;
  confidence: "high" | "medium" | "low";
}

export async function readPlates(jpegBase64: string): Promise<PlateResult[]> {
  const text = await generate(
    [{ role: "user", parts: [{ inlineData: { mimeType: "image/jpeg", data: jpegBase64 } }, { text: "Read the number plates." }] }],
    { systemInstruction: PLATE_SYSTEM, responseMimeType: "application/json", responseSchema: PLATE_SCHEMA },
  );
  let raw: { plates?: Partial<PlateResult>[] };
  try {
    raw = JSON.parse(text);
  } catch {
    throw new AiError(502, "The AI's answer couldn't be read. Try again.");
  }
  return (Array.isArray(raw.plates) ? raw.plates : [])
    .map((p) => ({
      text: String(p.text ?? "").toUpperCase().replace(/[^A-Z0-9 -]/g, "").trim().slice(0, 16),
      vehicle: String(p.vehicle ?? "").slice(0, 80),
      confidence: (["high", "medium", "low"].includes(p.confidence as string) ? p.confidence : "low") as PlateResult["confidence"],
    }))
    .filter((p) => p.text.replace(/[^A-Z0-9]/g, "").length >= 2)
    .slice(0, 8);
}

// ---------------------------------------------------------------------------
// Shared route helpers
// ---------------------------------------------------------------------------

/** Best-effort per-IP limit (per server instance) to protect the Gemini quota. */
const calls = new Map<string, number[]>();
const LIMIT_PER_MINUTE = 15;

export function rateLimited(request: Request) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";
  const now = Date.now();
  const recent = (calls.get(ip) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= LIMIT_PER_MINUTE) return true;
  recent.push(now);
  calls.set(ip, recent);
  if (calls.size > 5000) calls.clear();
  return false;
}

export const fail = (status: number, error: string) =>
  Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });

export function handleError(e: unknown) {
  if (e instanceof AiError) return fail(e.status, e.message);
  console.error("AI route error", e);
  return fail(500, "Something went wrong. Try again.");
}
