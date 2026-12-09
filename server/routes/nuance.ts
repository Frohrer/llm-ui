import type { Request, Response } from "express";

// Session tokens for a voice call with Gorbachev through Nuance Live
// (docs.nuancelabs.ai). The API key stays here; the page gets a short-lived
// token that can start one conversation. Mounted inside the Cronclaw router,
// so the same owner-only gate applies.
//
// Nuance's persona runs on Nuance's model and knows nothing itself: every real
// request goes to Gorbachev through the ask_gorbi tool, which the page runs
// against the chat thread, and the persona speaks his answer.

const NUANCE_API = (process.env.NUANCE_API_URL || "https://api.nuancelabs.ai").replace(/\/+$/, "");

export const ASK_GORBI = {
  type: "function",
  name: "ask_gorbi",
  description:
    "Hands a request or question to Gorbi, the owner's assistant, who can read and act on their calendar, email, tasks and files. Returns Gorbi's answer.",
  parameters: {
    type: "object",
    properties: {
      request: { type: "string", description: "What the owner wants, in their words, with every detail they gave." },
    },
    required: ["request"],
  },
  // Gorbi may send mail or book things: never run the same request twice.
  annotations: { destructiveHint: true },
} as const;

const SYSTEM_PROMPT = [
  "You are the voice of Gorbi, the owner's personal assistant, on a call with the owner.",
  "You know nothing about their schedule, email, tasks or files yourself. For anything beyond small talk, hand it to Gorbi with ask_gorbi.",
  "Say what you are starting, such as \"Asking Gorbi now\", never that something is done before Gorbi's answer comes back.",
  "Speak Gorbi's answer in your own words, short and natural: no lists, links or formatting read aloud.",
  "If Gorbi asks something back, put the question to the owner and pass their answer on with ask_gorbi.",
  "Keep every reply to one or two sentences.",
].join(" ");

const INSTRUCTIONS = [
  "Use ask_gorbi for every request about the owner's schedule, email, tasks, files, reminders, or anything to look up or do.",
  "Pass the request in the owner's words with every detail they gave; don't answer it yourself.",
  "Gorbi can take a minute or more. When his answer comes back, say it briefly.",
].join(" ");

/** Longest call, in seconds; Nuance reserves credits for it at the start. */
export const MAX_CALL_SECONDS = 600;

export function sessionConfig(env: NodeJS.ProcessEnv = process.env) {
  return {
    personality: {
      ...(env.NUANCE_PERSONA_ID ? { persona_id: env.NUANCE_PERSONA_ID } : {}),
      system_prompt: SYSTEM_PROMPT,
    },
    interface_setup: {
      delegation: {
        type: "responses",
        responses: { model: "default", instructions: INSTRUCTIONS, tools: [ASK_GORBI] },
      },
      runtime_tools: { end_call: true, stay_quiet: true },
      // Audio only from the owner's side: the camera is never sent or recorded.
      video: { input: { camera: false } },
    },
    end_user_id: "owner",
  };
}

export async function mintVoiceToken(_req: Request, res: Response) {
  const key = process.env.NUANCE_API_KEY;
  if (!key) return res.status(503).json({ error: "NUANCE_API_KEY is not set" });
  try {
    const upstream = await fetch(`${NUANCE_API}/session-tokens`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(sessionConfig()),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await upstream.json().catch(() => ({}))) as { token?: string; warnings?: unknown; error?: unknown };
    if (!upstream.ok || !body.token) {
      console.error(`[nuance] session-tokens answered ${upstream.status}:`, JSON.stringify(body));
      return res.status(502).json({ error: "nuance", status: upstream.status, detail: body.error ?? null });
    }
    if (Array.isArray(body.warnings) && body.warnings.length) console.warn("[nuance] warnings:", JSON.stringify(body.warnings));
    res.json({ token: body.token, maxSeconds: MAX_CALL_SECONDS });
  } catch (e) {
    console.error("[nuance] session-tokens failed:", e);
    res.status(502).json({ error: "nuance" });
  }
}
