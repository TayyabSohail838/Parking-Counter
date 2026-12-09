/** POST /api/ai/chat  { data, messages: [{ role: "user" | "model", text }] } -> { reply } */
import { chat, fail, handleError, rateLimited, type ChatMessage } from "@/lib/gemini";

export const maxDuration = 120;

const MAX_BODY = 400_000;

export async function POST(request: Request) {
  if (rateLimited(request)) return fail(429, "Too many AI requests. Wait a minute and try again.");
  const raw = await request.text();
  if (raw.length > MAX_BODY) return fail(413, "Too much data in one request.");
  let body: { data?: unknown; messages?: unknown };
  try {
    body = JSON.parse(raw);
  } catch {
    return fail(400, "Invalid request.");
  }
  if (!Array.isArray(body.messages)) return fail(400, "Missing messages.");
  const messages: ChatMessage[] = body.messages
    .filter((m): m is ChatMessage =>
      !!m && (m.role === "user" || m.role === "model") && typeof m.text === "string" && m.text.trim() !== "")
    .map((m) => ({ role: m.role, text: m.text.slice(0, 2000) }))
    .slice(-12);
  while (messages.length && messages[0].role !== "user") messages.shift(); // Gemini wants the user first
  if (!messages.length || messages.at(-1)!.role !== "user") return fail(400, "The last message must be a question.");
  try {
    const reply = await chat(body.data ?? {}, messages);
    return Response.json({ reply }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return handleError(e);
  }
}
