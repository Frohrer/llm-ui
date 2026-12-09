import Anthropic from "@anthropic-ai/sdk";
import { db } from "@db";
import { piiEntities } from "@db/schema";
import { and, eq, ne } from "drizzle-orm";
import { invalidatePiiCache } from "./pii-service";

/**
 * Claude Sonnet second opinion on PII detector finds.
 *
 * The local NER model over-fires (capitalised product names, places, "Claude"),
 * and every false positive gets redacted, which blinds the chat model. Two
 * entry points ask Sonnet to judge:
 *
 *  - queuePiiVerification: one new NER find, checked in the background right
 *    after it is registered. Redaction stays fail-closed meanwhile: the value
 *    is already active and stays tagged until Sonnet says "not_pii".
 *  - cleanupPiiEntitiesWithLlm: the admin's "Clean up with Sonnet" button,
 *    which judges every active detector find in batches.
 *
 * A "not_pii" verdict demotes the entry to false_positive; the admin can flip it
 * back in the PII screen. Manual entries are never demoted: the admin put them
 * there on purpose.
 *
 * Privacy: this deliberately sends candidate values to the Anthropic API. The
 * single-item path adds a short snippet around the value in which every
 * other known PII value is already replaced by its tag. It can be turned off
 * with the pii_settings.llm_verify_enabled switch (the cleanup button is
 * always an explicit admin action).
 */

const VERIFIER_MODEL = "claude-sonnet-5-5";
const BATCH_SIZE = 100;

const SYSTEM_PROMPT = `You review candidate values that an automated PII detector flagged in chat messages, before they are hidden from an AI assistant.

Answer "pii" when the value identifies, or helps identify, a specific real private individual: a person's name (full, first or last), a personal email address, phone number, government ID, card number, home address or IP address tied to a person.

Answer "not_pii" when it does not: names of companies, products, software, AI models (for example "Claude", "GPT"), programming terms, places such as cities or countries, public figures and historical figures mentioned in their public role, fictional characters, generic words that were capitalised, and detector artifacts (fragments, partial words, punctuation).

When you cannot tell, answer "pii": a missed name leaks private data, a wrongly hidden word only costs some context.

Give a short reason (under 15 words) for each verdict.`;

type Verdict = "pii" | "not_pii";
interface VerdictItem {
  id: number;
  verdict: Verdict;
  reason: string;
}

const VERDICTS_SCHEMA = {
  type: "object",
  properties: {
    results: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "integer" },
          verdict: { type: "string", enum: ["pii", "not_pii"] },
          reason: { type: "string" },
        },
        required: ["id", "verdict", "reason"],
        additionalProperties: false,
      },
    },
  },
  required: ["results"],
  additionalProperties: false,
};

let client: Anthropic | null = null;

function getClient(): Anthropic | null {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  if (!client) client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return client;
}

export function isLlmVerifierAvailable(): boolean {
  return !!process.env.ANTHROPIC_API_KEY;
}

/** Ask Sonnet for verdicts on a list of candidates. Throws on API failure. */
async function judge(
  items: Array<{ id: number; value: string; type: string; context?: string }>,
): Promise<VerdictItem[]> {
  const anthropic = getClient();
  if (!anthropic) throw new Error("ANTHROPIC_API_KEY is not set");

  const payload = items.map(({ id, value, type, context }) =>
    context ? { id, value, detected_as: type, context } : { id, value, detected_as: type },
  );

  // The installed SDK predates output_config and fallbacks, but it sends the
  // body as given, so they go through untyped.
  const params: any = {
    model: VERIFIER_MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: {
      effort: "low",
      format: { type: "json_schema", schema: VERDICTS_SCHEMA },
    },
    system: SYSTEM_PROMPT,
    messages: [
      {
        role: "user",
        content:
          "Judge each candidate. In context snippets, [PII_...] tags are values already hidden.\n\n" +
          JSON.stringify(payload, null, 2),
      },
    ],
  };
  const response: any = await anthropic.beta.messages.create(params);

  if (response.stop_reason === "refusal") {
    throw new Error(`verifier refused (${response.stop_details?.category ?? "no category"})`);
  }
  if (response.stop_reason === "max_tokens") {
    throw new Error("verifier output was cut off at max_tokens");
  }
  const text = (response.content ?? [])
    .filter((b: any) => b.type === "text")
    .map((b: any) => b.text)
    .join("");
  const parsed = JSON.parse(text);
  const known = new Set(items.map((i) => i.id));
  return (parsed.results ?? []).filter(
    (r: any) =>
      known.has(r.id) && (r.verdict === "pii" || r.verdict === "not_pii"),
  );
}

/**
 * Record verdicts. "not_pii" demotes active, non-manual entries to
 * false_positive. Returns the ids that were demoted.
 */
async function applyVerdicts(verdicts: VerdictItem[]): Promise<number[]> {
  const demoted: number[] = [];
  const now = new Date();
  for (const v of verdicts) {
    const [row] = await db
      .update(piiEntities)
      .set({
        llm_verdict: v.verdict,
        llm_reason: v.reason.slice(0, 300),
        llm_checked_at: now,
        updated_at: now,
      })
      .where(eq(piiEntities.id, v.id))
      .returning();
    if (!row) continue;
    if (v.verdict === "not_pii" && row.status === "active" && row.source !== "manual") {
      await db
        .update(piiEntities)
        .set({ status: "false_positive", updated_at: now })
        .where(and(eq(piiEntities.id, v.id), eq(piiEntities.status, "active")));
      demoted.push(v.id);
    }
  }
  if (verdicts.length) invalidatePiiCache();
  return demoted;
}

// ---------------------------------------------------------------------------
// Background check of single NER finds
// ---------------------------------------------------------------------------

// Serialised: a burst of new names (pasting a long document) turns into a
// queue of small requests instead of a burst of parallel ones.
let chain: Promise<void> = Promise.resolve();
const pending = new Set<number>();

export function queuePiiVerification(entity: { id: number; value: string; type: string }, context: string): void {
  if (!isLlmVerifierAvailable() || pending.has(entity.id)) return;
  pending.add(entity.id);
  chain = chain
    .then(async () => {
      const verdicts = await judge([{ ...entity, context }]);
      const demoted = await applyVerdicts(verdicts);
      if (demoted.length) {
        console.log(`[pii] Sonnet marked entity ${entity.id} as not PII; demoted to false_positive`);
      }
    })
    .catch((err) => console.error(`[pii] Sonnet verification of entity ${entity.id} failed:`, err))
    .finally(() => pending.delete(entity.id));
}

// ---------------------------------------------------------------------------
// Admin cleanup
// ---------------------------------------------------------------------------

export interface CleanupResult {
  checked: number;
  demoted: Array<{ id: number; value: string; reason: string }>;
  failedBatches: number;
}

/** Judge every active detector find (regex + classifier) and demote the non-PII ones. */
export async function cleanupPiiEntitiesWithLlm(): Promise<CleanupResult> {
  const rows = await db
    .select()
    .from(piiEntities)
    .where(and(eq(piiEntities.status, "active"), ne(piiEntities.source, "manual")));

  const result: CleanupResult = { checked: 0, demoted: [], failedBatches: 0 };
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const batch = rows.slice(i, i + BATCH_SIZE);
    try {
      const verdicts = await judge(batch.map(({ id, value, type }) => ({ id, value, type })));
      const demotedIds = await applyVerdicts(verdicts);
      result.checked += verdicts.length;
      const reasons = new Map(verdicts.map((v) => [v.id, v.reason]));
      for (const row of batch) {
        if (demotedIds.includes(row.id)) {
          result.demoted.push({ id: row.id, value: row.value, reason: reasons.get(row.id) ?? "" });
        }
      }
    } catch (err) {
      console.error("[pii] Sonnet cleanup batch failed:", err);
      result.failedBatches++;
    }
  }
  return result;
}

