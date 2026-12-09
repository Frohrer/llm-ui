import { cc, type Conversation } from "@/lib/cronclaw";

// The ask_gorbi tool of a voice call: posts the request into the chat thread,
// waits for Gorbachev's reply, and returns it as text the persona can speak.
// The thread keeps the whole exchange, so nothing said on the call is lost.

const POLL_MS = 2_000;
/** After this the persona says the answer will be in the chat; the thread still gets it. */
const WAIT_MS = 4 * 60_000;
const MAX_CHARS = 3_000;

const VOICE_NOTE = "(voice call: answer in a few spoken sentences; details can go in a follow-up message)";

const replies = (c: Conversation) => c.messages.filter((m) => m.role !== "user");

export async function askGorbi(conversationId: string, request: string, signal?: AbortSignal): Promise<string> {
  const path = `chat/${encodeURIComponent(conversationId)}`;
  const before = await cc<Conversation>(path);
  const seen = replies(before).length;
  const askBefore = before.ask?.id ?? null;

  await cc(path, { method: "POST", json: { text: `${request.trim()}\n\n${VOICE_NOTE}` } });

  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error("Call ended");
    await new Promise((r) => setTimeout(r, POLL_MS));
    const c = await cc<Conversation>(path);
    // He stopped to ask something: the persona puts it to the owner.
    if (c.ask && c.ask.id !== askBefore) return speakable(`Gorbi asks: ${c.ask.question}`);
    const fresh = replies(c).slice(seen);
    if (fresh.length && !c.working) {
      const failed = fresh.find((m) => m.error);
      if (failed) return JSON.stringify({ error: { message: speakable(failed.error!) } });
      return speakable(fresh.map((m) => m.text).join("\n\n"));
    }
  }
  return "Gorbi is still working on it. His answer will be in the chat.";
}

/**
 * Markdown to plain spoken text. Phone numbers are replaced: Nuance ends the
 * call for a policy violation when a tool result carries one (docs: Tools,
 * "Tool policies"), even if the persona never says it.
 */
export function speakable(markdown: string): string {
  let t = markdown
    .replace(/```[\s\S]*?```/g, " (code in the chat) ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " (image in the chat) ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "(link in the chat)")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+(\[[ xX]\]\s+)?/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/(\*\*|__|\*|_|~~)(\S[\s\S]*?\S|\S)\1/g, "$2")
    .replace(/\|/g, " ");
  t = withoutPhoneNumbers(t);
  t = t.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  return t.length > MAX_CHARS ? `${t.slice(0, MAX_CHARS)}… The rest is in the chat.` : t;
}

/** A run of digits that starts with a date ("2026-12-09 14") is a date, not a number to dial. */
const DATE = /^(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})(\D|$)/;

export function withoutPhoneNumbers(text: string): string {
  return text.replace(/\+?\(?\d[\d ().-]{5,}\d/g, (m) => {
    const digits = m.replace(/\D/g, "").length;
    if (digits < 7 || digits > 15 || DATE.test(m)) return m;
    return "the number in the chat";
  });
}
