import { Router, type Request, type Response } from "express";
import axios from "axios";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@db";
import { credentials } from "@db/schema";
import {
  CredentialsKeyMissing, NAME_RE, credentialsEnabled, encrypt, hintFor, toPublic,
} from "../credentials-service";
import { supakilnHeaders } from "../tools/manual/run-python";

const router = Router();

/** Names a tool could use to break its own runtime or reach the runner's internals. */
const RESERVED = /^(PATH|HOME|USER|SHELL|PWD|TMPDIR|LANG|LC_.*|LD_.*|PYTHON.*|NODE_.*|NPM_.*|GEM_.*|GO.*|SUPAKILN_.*)$/;

const createSchema = z
  .object({
    name: z.string().trim().min(1).max(64).regex(NAME_RE, "Use A-Z, 0-9 and _ only"),
    kind: z.enum(["secret", "login", "ssh_key"]),
    value: z.string().min(1).max(64 * 1024),
    username: z.string().trim().max(256).optional().nullable(),
    url: z.string().trim().max(512).optional().nullable(),
    note: z.string().trim().max(500).optional().nullable(),
  })
  .refine((b) => b.kind !== "login" || !!b.username, { message: "Username required", path: ["username"] });

const updateSchema = z.object({
  value: z.string().min(1).max(64 * 1024).optional(),
  username: z.string().trim().max(256).optional().nullable(),
  url: z.string().trim().max(512).optional().nullable(),
  note: z.string().trim().max(500).optional().nullable(),
});

function fail(res: Response, e: unknown, what: string) {
  if (e instanceof CredentialsKeyMissing) return res.status(503).json({ error: "Credentials are off: CREDENTIALS_KEY is not set" });
  console.error(`[credentials] ${what} failed:`, e instanceof Error ? e.message : e);
  return res.status(500).json({ error: `Failed to ${what}` });
}

const blank = (s: string | null | undefined) => (s ? s : null);

router.get("/", async (req: Request, res: Response) => {
  if (!req.user) return res.status(401).json({ error: "Unauthorized" });
  try {
    const rows = await db.select().from(credentials).where(eq(credentials.user_id, req.user.id)).orderBy(credentials.name);
    res.json({ enabled: credentialsEnabled(), credentials: rows.map(toPublic) });
  } catch (e) {
    fail(res, e, "list credentials");
  }
});

router.post("/", async (req: Request, res: Response) => {
  if (!req.user) return res.status(401).json({ error: "Unauthorized" });
  const v = createSchema.safeParse(req.body);
  if (!v.success) return res.status(400).json({ error: v.error.errors[0]?.message ?? "Invalid credential", details: v.error.errors });
  const b = v.data;
  if (RESERVED.test(b.name)) return res.status(400).json({ error: `${b.name} is reserved` });
  try {
    const [exists] = await db
      .select({ id: credentials.id })
      .from(credentials)
      .where(and(eq(credentials.user_id, req.user.id), eq(credentials.name, b.name)))
      .limit(1);
    if (exists) return res.status(409).json({ error: `${b.name} already exists` });
    const [row] = await db
      .insert(credentials)
      .values({
        user_id: req.user.id,
        name: b.name,
        kind: b.kind,
        username: blank(b.username),
        url: blank(b.url),
        note: blank(b.note),
        value_encrypted: encrypt(b.value),
        hint: hintFor(b.kind, b.value),
        length: b.value.length,
      })
      .returning();
    res.status(201).json(toPublic(row));
  } catch (e) {
    fail(res, e, "save credential");
  }
});

router.put("/:id", async (req: Request, res: Response) => {
  if (!req.user) return res.status(401).json({ error: "Unauthorized" });
  const id = Number(req.params.id);
  const v = updateSchema.safeParse(req.body);
  if (!Number.isInteger(id) || !v.success) return res.status(400).json({ error: "Invalid credential" });
  try {
    const [cur] = await db
      .select()
      .from(credentials)
      .where(and(eq(credentials.id, id), eq(credentials.user_id, req.user.id)))
      .limit(1);
    if (!cur) return res.status(404).json({ error: "No such credential" });
    const b = v.data;
    const patch: Partial<typeof credentials.$inferInsert> = { updated_at: new Date() };
    if (b.value !== undefined) {
      patch.value_encrypted = encrypt(b.value);
      patch.hint = hintFor(cur.kind, b.value);
      patch.length = b.value.length;
    }
    if (b.username !== undefined) {
      if (cur.kind === "login" && !b.username) return res.status(400).json({ error: "Username required" });
      patch.username = blank(b.username);
    }
    if (b.url !== undefined) patch.url = blank(b.url);
    if (b.note !== undefined) patch.note = blank(b.note);
    const [row] = await db.update(credentials).set(patch).where(eq(credentials.id, id)).returning();
    res.json(toPublic(row));
  } catch (e) {
    fail(res, e, "update credential");
  }
});

router.delete("/:id", async (req: Request, res: Response) => {
  if (!req.user) return res.status(401).json({ error: "Unauthorized" });
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: "Invalid credential" });
  try {
    const gone = await db
      .delete(credentials)
      .where(and(eq(credentials.id, id), eq(credentials.user_id, req.user.id)))
      .returning({ id: credentials.id });
    if (!gone.length) return res.status(404).json({ error: "No such credential" });
    res.json({ ok: true });
  } catch (e) {
    fail(res, e, "delete credential");
  }
});

/**
 * Copies the env vars stored on code.home (Supakiln) into this user's
 * credentials as API keys. Admin only, since those vars are shared by every
 * execution LLM UI makes. Existing names are skipped; nothing is deleted on
 * code.home, so the old values keep working until removed there.
 */
router.post("/import/code-home", async (req: Request, res: Response) => {
  if (!req.user) return res.status(401).json({ error: "Unauthorized" });
  if (!req.user.is_admin) return res.status(403).json({ error: "Admins only" });
  const base = process.env.SUPAKILN_API_URL?.replace(/\/+$/, "");
  if (!base) return res.status(503).json({ error: "SUPAKILN_API_URL is not set" });
  if (!credentialsEnabled()) return fail(res, new CredentialsKeyMissing(), "import");
  try {
    const headers = supakilnHeaders();
    const { data: names } = await axios.get<string[]>(`${base}/env`, { headers, timeout: 10_000 });
    const mine = new Set(
      (await db.select({ name: credentials.name }).from(credentials).where(eq(credentials.user_id, req.user.id))).map((r) => r.name),
    );
    const imported: string[] = [];
    const skipped: string[] = [];
    for (const name of Array.isArray(names) ? names : []) {
      if (!NAME_RE.test(name) || RESERVED.test(name) || mine.has(name)) {
        skipped.push(name);
        continue;
      }
      // Supakiln lists names whose value it can no longer decrypt and answers 404 for them.
      const { data } = await axios.get<{ value: string }>(`${base}/env/${encodeURIComponent(name)}`, {
        headers,
        timeout: 10_000,
        validateStatus: (s) => (s >= 200 && s < 300) || s === 404,
      });
      if (typeof data?.value !== "string" || !data.value) {
        skipped.push(name);
        continue;
      }
      await db.insert(credentials).values({
        user_id: req.user.id,
        name,
        kind: "secret",
        note: "Imported from code.home",
        value_encrypted: encrypt(data.value),
        hint: hintFor("secret", data.value),
        length: data.value.length,
      });
      imported.push(name);
    }
    res.json({ imported, skipped });
  } catch (e) {
    if (axios.isAxiosError(e)) return res.status(502).json({ error: `code.home: ${e.response?.status ?? e.code ?? "unreachable"}` });
    fail(res, e, "import");
  }
});

export default router;
