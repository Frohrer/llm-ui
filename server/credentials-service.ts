/**
 * Credentials: encrypted secrets owned by a user and handed to that user's
 * custom tools as environment variables at execution time.
 *
 * Values are encrypted with AES-256-GCM under a key derived from the
 * CREDENTIALS_KEY env var. Plaintext only exists while a tool is being sent to
 * the code runner; nothing in the API ever returns it.
 */
import crypto from "crypto";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@db";
import { credentials } from "@db/schema";

export type CredentialKind = "secret" | "login" | "ssh_key";
export type Credential = typeof credentials.$inferSelect;

export const NAME_RE = /^[A-Z_][A-Z0-9_]*$/;

export class CredentialsKeyMissing extends Error {
  constructor() {
    super("CREDENTIALS_KEY is not set");
  }
}

function key(): Buffer {
  const raw = process.env.CREDENTIALS_KEY;
  if (!raw || raw.length < 16) throw new CredentialsKeyMissing();
  // Any high-entropy string works (e.g. `openssl rand -base64 32`); hash it to 32 bytes.
  return crypto.createHash("sha256").update(raw, "utf8").digest();
}

export function credentialsEnabled(): boolean {
  try {
    key();
    return true;
  } catch {
    return false;
  }
}

export function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), ct.toString("base64")].join(":");
}

export function decrypt(blob: string): string {
  const [v, iv, tag, ct] = blob.split(":");
  if (v !== "v1" || !iv || !tag || ct === undefined) throw new Error("unreadable credential");
  const d = crypto.createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(ct, "base64")), d.final()]).toString("utf8");
}

/** A short, non-secret hint for API keys ("ghp_…"); passwords and keys get none. */
export function hintFor(kind: CredentialKind, value: string): string | null {
  if (kind !== "secret" || value.length < 12) return null;
  const m = value.match(/^[A-Za-z]{1,6}[_-]/);
  return m ? `${m[0]}…` : null;
}

/** The environment variables a credential expands to. */
export function envNames(c: Pick<Credential, "name" | "kind" | "username" | "url">): string[] {
  switch (c.kind) {
    case "login":
      return [`${c.name}_USERNAME`, `${c.name}_PASSWORD`, ...(c.url ? [`${c.name}_URL`] : [])];
    case "ssh_key":
      return [c.name, ...(c.username ? [`${c.name}_USERNAME`] : []), ...(c.url ? [`${c.name}_HOST`] : [])];
    default:
      return [c.name];
  }
}

function expand(c: Credential, value: string): Record<string, string> {
  switch (c.kind) {
    case "login": {
      const env: Record<string, string> = { [`${c.name}_USERNAME`]: c.username ?? "", [`${c.name}_PASSWORD`]: value };
      if (c.url) env[`${c.name}_URL`] = c.url;
      return env;
    }
    case "ssh_key": {
      const env: Record<string, string> = { [c.name]: value.endsWith("\n") ? value : `${value}\n` };
      if (c.username) env[`${c.name}_USERNAME`] = c.username;
      if (c.url) env[`${c.name}_HOST`] = c.url;
      return env;
    }
    default:
      return { [c.name]: value };
  }
}

/**
 * Decrypts the named credentials of one user into an env map. Names the user
 * doesn't have are skipped (reported in `missing`), so a deleted credential
 * makes a tool fail on its own terms rather than refusing to run.
 */
export async function envForTool(userId: number, names: unknown): Promise<{ env: Record<string, string>; missing: string[] }> {
  const wanted = Array.isArray(names) ? names.filter((n): n is string => typeof n === "string" && NAME_RE.test(n)) : [];
  if (wanted.length === 0) return { env: {}, missing: [] };
  const rows = await db
    .select()
    .from(credentials)
    .where(and(eq(credentials.user_id, userId), inArray(credentials.name, wanted)));
  const env: Record<string, string> = {};
  for (const c of rows) Object.assign(env, expand(c, decrypt(c.value_encrypted)));
  if (rows.length) {
    await db
      .update(credentials)
      .set({ last_used_at: new Date() })
      .where(inArray(credentials.id, rows.map((r) => r.id)));
  }
  const found = new Set(rows.map((r) => r.name));
  return { env, missing: wanted.filter((n) => !found.has(n)) };
}

/** Public shape: everything except the value. */
export function toPublic(c: Credential) {
  return {
    id: c.id,
    name: c.name,
    kind: c.kind,
    username: c.username,
    url: c.url,
    note: c.note,
    hint: c.hint,
    length: c.length,
    env: envNames(c),
    last_used_at: c.last_used_at,
    created_at: c.created_at,
    updated_at: c.updated_at,
  };
}
