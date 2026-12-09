import { Router, type Request, type Response, type NextFunction } from "express";
import { Readable } from "stream";
import fs from "fs";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { Agent, fetch as undiciFetch, type Dispatcher } from "undici";
import { mintVoiceToken } from "./nuance";

// Proxy to Cronclaw (Gorbachev's dashboard API on the Mac mini).
// Cronclaw has no auth of its own: whoever reaches it acts as the owner.
// So this router is the only gate, and it only opens for:
//   1. a request carrying a Cloudflare Access JWT that verifies against the
//      team's keys and this app's AUD, for an admin email, or
//   2. a LAN request: Host is one of CRONCLAW_LAN_HOSTS (default ai.home)
//      and none of the headers Cloudflare stamps on tunnelled traffic exist.
// The browser never talks to Cronclaw directly.

const CRONCLAW_URL = (process.env.CRONCLAW_URL || "https://192.168.2.119:8443").replace(/\/+$/, "");

// Cronclaw's https front requires a client certificate signed by its own CA
// (mTLS). Point these at PEM files, e.g. a read-only mount in the container.
// The server certificate is verified against that same CA, never skipped.
export function loadCronclawDispatcher(env: NodeJS.ProcessEnv = process.env): { dispatcher: Dispatcher | undefined; error: string | null } {
  const files = { cert: env.CRONCLAW_TLS_CERT, key: env.CRONCLAW_TLS_KEY, ca: env.CRONCLAW_TLS_CA };
  const set = Object.values(files).filter(Boolean).length;
  // bodyTimeout 0: an SSE stream may sit idle between entries for a long time;
  // the stream ends when either side closes it.
  if (set === 0) return { dispatcher: new Agent({ bodyTimeout: 0 }), error: null };
  if (set < 3) return { dispatcher: undefined, error: "CRONCLAW_TLS_CERT, CRONCLAW_TLS_KEY and CRONCLAW_TLS_CA must all be set" };
  try {
    const read = (p: string) => fs.readFileSync(p);
    return {
      dispatcher: new Agent({
        bodyTimeout: 0,
        connect: { cert: read(files.cert!), key: read(files.key!), ca: read(files.ca!) },
      }),
      error: null,
    };
  } catch (e) {
    return { dispatcher: undefined, error: `cannot read cronclaw TLS files: ${e instanceof Error ? e.message : e}` };
  }
}
const TLS = loadCronclawDispatcher();
if (TLS.error) console.error(`[cronclaw] ${TLS.error}; the panel will show Offline`);
const CF_TEAM_DOMAIN = process.env.CF_ACCESS_TEAM_DOMAIN || "frohrer.cloudflareaccess.com";
const CF_AUD = process.env.CF_ACCESS_AUD || "";
const LAN_HOSTS = new Set(
  (process.env.CRONCLAW_LAN_HOSTS ?? "ai.home")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean),
);
const ADMIN_EMAILS = new Set(
  (process.env.ADMIN_EMAILS || "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean),
);
const CONNECT_TIMEOUT_MS = 8000;

const jwks = createRemoteJWKSet(new URL(`https://${CF_TEAM_DOMAIN}/cdn-cgi/access/certs`));

// Headers Cloudflare adds to every request that passes through its edge.
// A client can't remove them, so their presence means "not LAN".
const CLOUDFLARE_HEADERS = ["cf-ray", "cf-connecting-ip", "cf-access-jwt-assertion", "cf-visitor"];

type Access = { allowed: true; via: "cloudflare" | "lan"; email?: string } | { allowed: false; reason: string };

function readCookie(req: Request, name: string): string | undefined {
  const raw = req.headers.cookie;
  if (!raw) return undefined;
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

export async function checkCronclawAccess(req: Request): Promise<Access> {
  const token =
    (req.headers["cf-access-jwt-assertion"] as string | undefined) || readCookie(req, "CF_Authorization");

  if (token) {
    if (!CF_AUD) return { allowed: false, reason: "CF_ACCESS_AUD not configured" };
    try {
      const { payload } = await jwtVerify(token, jwks, {
        issuer: `https://${CF_TEAM_DOMAIN}`,
        audience: CF_AUD,
      });
      const email = typeof payload.email === "string" ? payload.email.toLowerCase() : "";
      if (!email) return { allowed: false, reason: "token has no email" };
      const dbAdmin = req.user?.email?.toLowerCase() === email && req.user.is_admin;
      if (ADMIN_EMAILS.has(email) || dbAdmin) return { allowed: true, via: "cloudflare", email };
      return { allowed: false, reason: "not an admin" };
    } catch {
      return { allowed: false, reason: "invalid Cloudflare token" };
    }
  }

  const host = (req.headers.host || "").toLowerCase().replace(/:\d+$/, "");
  const viaCloudflare = CLOUDFLARE_HEADERS.some((h) => req.headers[h] !== undefined);
  if (!viaCloudflare && LAN_HOSTS.has(host)) return { allowed: true, via: "lan" };

  return { allowed: false, reason: "no Cloudflare login" };
}

async function requireCronclawAccess(req: Request, res: Response, next: NextFunction) {
  const access = await checkCronclawAccess(req);
  if (!access.allowed) return res.status(403).json({ error: "forbidden", reason: access.reason });
  next();
}

// Allowlist: everything cronclaw.home's own dashboard calls. Anything not
// matched is a 404 and never reaches Cronclaw. The one deliberate gap is
// asks/:id/delivered: that is for the Telegram/email bridges, and marking an
// ask delivered from here would stop it reaching them.
const SEG = "[A-Za-z0-9_-][A-Za-z0-9_.-]*"; // no leading dot: rules out "." and ".."
type Method = "GET" | "POST" | "PATCH" | "DELETE";
const ROUTES: Record<Method, RegExp[]> = {
  GET: [
    /^rules$/,
    /^instructions$/,
    /^secrets$/,
    /^ssh$/,
    /^me$/,
    /^overview$/,
    /^tasks$/,
    new RegExp(`^tasks/${SEG}$`),
    /^runs$/,
    new RegExp(`^runs/${SEG}$`),
    new RegExp(`^runs/${SEG}/stream$`),
    new RegExp(`^runs/${SEG}/raw$`),
    /^chat$/,
    new RegExp(`^chat/${SEG}$`),
    new RegExp(`^uploads/${SEG}$`),
    /^asks$/,
    /^cron$/,
    /^prompts$/,
    /^prompts\/[a-z][a-z-]*$/,
    /^settings$/,
  ],
  POST: [
    new RegExp(`^tasks/${SEG}/run$`),
    new RegExp(`^runs/${SEG}/abort$`),
    new RegExp(`^runs/${SEG}/steer$`),
    /^chat$/,
    new RegExp(`^chat/${SEG}$`),
    /^chat\/uploads$/,
    new RegExp(`^asks/${SEG}/answer$`),
    /^tasks$/,
    /^instructions$/,
    /^instructions\/restore$/,
    /^secrets$/,
    /^ssh$/,
    new RegExp(`^ssh/${SEG}/(verify|removed|revoke)$`),
    /^prompts\/[a-z][a-z-]*$/,
    /^prompts\/[a-z][a-z-]*\/(restore|reset)$/,
    /^settings\/restore$/,
  ],
  PATCH: [new RegExp(`^tasks/${SEG}$`), /^settings$/],
  DELETE: [
    new RegExp(`^tasks/${SEG}$`),
    new RegExp(`^secrets/${SEG}$`),
    new RegExp(`^ssh/${SEG}$`),
  ],
};

export function isAllowedCronclawRoute(method: string, path: string): boolean {
  const list = ROUTES[method as Method];
  return !!list && list.some((re) => re.test(path));
}

const FORWARD_REQUEST_HEADERS = ["content-type", "accept", "last-event-id"];
const FORWARD_RESPONSE_HEADERS = ["content-type", "content-disposition", "cache-control", "etag", "last-modified"];

function requestBody(req: Request): BodyInit | undefined {
  if (req.method === "GET" || req.method === "HEAD") return undefined;
  // express.json() already consumed JSON bodies; it keeps the raw bytes.
  const raw = (req as any).rawBody as Buffer | undefined;
  if (raw) return raw;
  const declaresBody = Number(req.headers["content-length"] || 0) > 0 || req.headers["transfer-encoding"] !== undefined;
  if (!declaresBody) return undefined;
  const type = (req.headers["content-type"] || "").toLowerCase();
  if (type.startsWith("application/x-www-form-urlencoded")) {
    return new URLSearchParams(req.body as Record<string, string>).toString();
  }
  if (type.startsWith("application/json")) return JSON.stringify(req.body ?? {});
  // Multipart and anything else is still an unread stream.
  return Readable.toWeb(req) as unknown as BodyInit;
}

const router = Router();

router.get("/_access", async (req, res) => {
  const access = await checkCronclawAccess(req);
  res.json(access.allowed ? { allowed: true, via: access.via } : { allowed: false });
});

router.use(requireCronclawAccess);

// Handled here, not proxied: the Nuance key lives on this server.
router.post("/voice/token", mintVoiceToken);

router.all("/*", async (req, res) => {
  const path = req.path.replace(/^\/+/, "");
  if (!isAllowedCronclawRoute(req.method, path)) return res.status(404).json({ error: "not found" });

  const rawQuery = req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?") + 1) : "";
  let query = rawQuery;

  const headers: Record<string, string> = {};
  for (const h of FORWARD_REQUEST_HEADERS) {
    const v = req.headers[h];
    if (typeof v === "string") headers[h] = v;
  }

  // EventSource can't set Last-Event-ID on its first connect, so the panel
  // passes the byte offset it already rendered as ?from=. The browser's own
  // reconnect header wins over it.
  if (/^runs\/[^/]+\/stream$/.test(path)) {
    const params = new URLSearchParams(rawQuery);
    const from = params.get("from");
    params.delete("from");
    query = params.toString();
    if (!headers["last-event-id"] && from && /^\d+$/.test(from)) headers["last-event-id"] = from;
  }

  const target = `${CRONCLAW_URL}/api/${path}${query ? `?${query}` : ""}`;

  const controller = new AbortController();
  const connectTimer = setTimeout(() => controller.abort(), CONNECT_TIMEOUT_MS);
  res.on("close", () => controller.abort());

  let upstream: Awaited<ReturnType<typeof undiciFetch>>;
  try {
    const body = requestBody(req);
    if (!TLS.dispatcher) throw new Error(TLS.error ?? "no dispatcher");
    upstream = await undiciFetch(target, {
      method: req.method,
      headers,
      body: body as any,
      signal: controller.signal,
      redirect: "manual",
      dispatcher: TLS.dispatcher,
      duplex: body instanceof ReadableStream ? "half" : undefined,
    });
  } catch (e) {
    if (process.env.CRONCLAW_DEBUG) console.error("[cronclaw] upstream failed:", e);
    clearTimeout(connectTimer);
    if (!res.headersSent) res.status(502).json({ error: "offline" });
    return;
  }
  clearTimeout(connectTimer);

  res.status(upstream.status);
  for (const h of FORWARD_RESPONSE_HEADERS) {
    const v = upstream.headers.get(h);
    if (v) res.setHeader(h, v);
  }

  const isStream = (upstream.headers.get("content-type") || "").includes("text/event-stream");
  if (isStream) {
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no"); // tell nginx not to buffer
    res.flushHeaders();
  }

  if (!upstream.body) return res.end();
  const nodeStream = Readable.fromWeb(upstream.body as any);
  nodeStream.on("error", () => res.end());
  nodeStream.pipe(res);
});

export default router;
