/**
 * POST /api/ai/setup  { image: <base64 JPEG of one frame>, goal? }
 *   -> { scene, reasoning, classes, anchor, view, line, zone }
 * Gemini looks at the frame and suggests what to count, the line and the zone.
 */
import { fail, handleError, rateLimited, suggestSetup } from "@/lib/gemini";

export const maxDuration = 120;

const MAX_BODY = 3_000_000; // ~2 MB JPEG as base64

export async function POST(request: Request) {
  if (rateLimited(request)) return fail(429, "Too many AI requests. Wait a minute and try again.");
  const raw = await request.text();
  if (raw.length > MAX_BODY) return fail(413, "That frame is too large.");
  let body: { image?: unknown; goal?: unknown };
  try {
    body = JSON.parse(raw);
  } catch {
    return fail(400, "Invalid request.");
  }
  const image = typeof body.image === "string" ? body.image : "";
  // base64 of a JPEG starts with "/9j/" (bytes FF D8 FF)
  if (!image.startsWith("/9j/") || !/^[A-Za-z0-9+/=]+$/.test(image)) return fail(415, "Send one JPEG frame.");
  const goal = typeof body.goal === "string" ? body.goal.trim().slice(0, 300) : "";
  try {
    const suggestion = await suggestSetup(image, goal);
    return Response.json(suggestion, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return handleError(e);
  }
}
