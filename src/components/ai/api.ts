import type { Anchor, CameraView, ClassGroup, NormPoint } from "@/lib/vision/types";

export interface ChatMessage {
  role: "user" | "model";
  text: string;
}

export interface SetupSuggestion {
  scene: string;
  reasoning: string;
  classes: ClassGroup;
  anchor: Anchor;
  view: CameraView;
  line: NormPoint[];
  zone: NormPoint[] | null;
}

/** POSTs JSON to one of the /api/ai routes and turns failures into readable messages. */
async function post<T>(url: string, body: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    throw new Error("Couldn't reach the server. Check your connection.");
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.error ?? `Request failed (${res.status}).`);
  return data;
}

export const askGemini = (data: unknown, messages: ChatMessage[]) =>
  post<{ reply: string }>("/api/ai/chat", { data, messages });

export const reportGemini = (data: unknown, context: string) =>
  post<{ report: string }>("/api/ai/report", { data, context });

export const setupGemini = (image: string, goal: string) =>
  post<SetupSuggestion>("/api/ai/setup", { image, goal });

export interface PlateResult {
  text: string;
  vehicle: string;
  confidence: "high" | "medium" | "low";
}

export const platesGemini = (image: string) =>
  post<{ plates: PlateResult[] }>("/api/ai/plate", { image });

/** One JPEG of the video's current frame as base64 (no data: prefix). 768 px is enough
 *  for the scene; plates need more detail, so the plate scan asks for a wider frame. */
export function grabFrame(video: HTMLVideoElement, maxWidth = 768): string | null {
  if (video.readyState < 2 || !video.videoWidth) return null;
  const scale = Math.min(1, maxWidth / video.videoWidth);
  const c = document.createElement("canvas");
  c.width = Math.round(video.videoWidth * scale);
  c.height = Math.round(video.videoHeight * scale);
  c.getContext("2d")!.drawImage(video, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.85).split(",")[1] ?? null;
}
