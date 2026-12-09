/**
 * POST /api/ai/plate  { image: <base64 JPEG> }  ->  { plates: [{ text, vehicle, confidence }] }
 * Gemini reads every number plate visible in the image (a camera frame or a plate photo).
 */
import { fail, handleError, rateLimited, readPlates } from "@/lib/gemini";

export const maxDuration = 120;

const MAX_BODY = 3_000_000; // ~2 MB JPEG as base64

export async function POST(request: Request) {
  if (rateLimited(request)) return fail(429, "Too many AI requests. Wait a minute and try again.");
  const raw = await request.text();
  if (raw.length > MAX_BODY) return fail(413, "That image is too large.");
  let body: { image?: unknown };
  try {
    body = JSON.parse(raw);
  } catch {
    return fail(400, "Invalid request.");
  }
  const image = typeof body.image === "string" ? body.image : "";
  // base64 of a JPEG starts with "/9j/" (bytes FF D8 FF)
  if (!image.startsWith("/9j/") || !/^[A-Za-z0-9+/=]+$/.test(image)) return fail(415, "Send one JPEG image.");
  try {
    const plates = await readPlates(image);
    return Response.json({ plates }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return handleError(e);
  }
}
