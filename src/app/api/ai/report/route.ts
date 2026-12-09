/** POST /api/ai/report  { data, context? } -> { report } */
import { fail, handleError, rateLimited, report } from "@/lib/gemini";

export const maxDuration = 120;

const MAX_BODY = 400_000;

export async function POST(request: Request) {
  if (rateLimited(request)) return fail(429, "Too many AI requests. Wait a minute and try again.");
  const raw = await request.text();
  if (raw.length > MAX_BODY) return fail(413, "Too much data in one request.");
  let body: { data?: unknown; context?: unknown };
  try {
    body = JSON.parse(raw);
  } catch {
    return fail(400, "Invalid request.");
  }
  const context = typeof body.context === "string" ? body.context.trim().slice(0, 300) : "";
  try {
    const text = await report(body.data ?? {}, context);
    return Response.json({ report: text }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return handleError(e);
  }
}
