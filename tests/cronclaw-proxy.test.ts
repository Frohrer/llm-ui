// Run: npx tsx tests/cronclaw-proxy.test.ts
// Spins up a fake Cronclaw and the proxy router, then checks the auth gate,
// the allowlist, body pass-through and SSE streaming.
import express from "express";
import http from "http";
import type { AddressInfo } from "net";
import assert from "assert/strict";

const upstreamHits: { method: string; url: string; type?: string; body: string; bodyRaw: Buffer; lastEventId?: string }[] = [];

const fake = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    upstreamHits.push({
      method: req.method!,
      url: req.url!,
      type: req.headers["content-type"],
      body: Buffer.concat(chunks).toString("utf8"),
      bodyRaw: Buffer.concat(chunks),
      lastEventId: req.headers["last-event-id"] as string | undefined,
    });
    if (req.url!.startsWith("/api/runs/r1/stream")) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      let n = 0;
      const t = setInterval(() => {
        n++;
        if (n <= 2) res.write(`id: ${n * 10}\nevent: entry\ndata: <p>line ${n}</p>\n\n`);
        else {
          res.write("event: done\ndata: ok\n\n");
          clearInterval(t);
          res.end();
        }
      }, 150);
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, url: req.url }));
  });
});


// Node's fetch won't let us set Host, so talk raw HTTP.
type Res = { status: number; headers: http.IncomingHttpHeaders; text: string; chunkTimes: number[] };
function call(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string | Buffer): Promise<Res> {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const req = http.request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      const parts: Buffer[] = [];
      const chunkTimes: number[] = [];
      res.on("data", (c) => { parts.push(c); chunkTimes.push(Date.now() - t0); });
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, text: Buffer.concat(parts).toString("utf8"), chunkTimes }));
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function listen(server: http.Server): Promise<number> {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return (server.address() as AddressInfo).port;
}

async function main() {
  const fakePort = await listen(fake);
  process.env.CRONCLAW_URL = `http://127.0.0.1:${fakePort}`;
  process.env.CF_ACCESS_AUD = "test-aud";
  process.env.CRONCLAW_LAN_HOSTS = "ai.home";
  const { default: router, isAllowedCronclawRoute } = await import("../server/routes/cronclaw");

  const app = express();
  app.use(express.json({ verify: (req, _res, buf) => { if (buf?.length) (req as any).rawBody = buf; } }));
  app.use(express.urlencoded({ extended: false }));
  app.use("/api/cronclaw", router);
  const appServer = http.createServer(app);
  const port = await listen(appServer);
  const lan = { host: "ai.home" };

  // Allowlist
  for (const [m, p] of [["GET", "overview"], ["GET", "runs/abc-1/stream"], ["GET", "runs/abc/raw"], ["POST", "chat/uploads"], ["POST", "asks/12/answer"]]) {
    assert.ok(isAllowedCronclawRoute(m, p), `${m} ${p} should be allowed`);
  }
  for (const [m, p] of [
    ["GET", "secrets"], ["POST", "tasks"], ["PATCH", "tasks/x"], ["DELETE", "tasks/x"], ["DELETE", "secrets/OPENAI_KEY"],
    ["GET", "ssh"], ["POST", "ssh/h1/verify"], ["POST", "ssh/h1/revoke"], ["POST", "ssh/h1/removed"], ["DELETE", "ssh/h1"],
    ["GET", "instructions"], ["POST", "instructions"], ["POST", "instructions/restore"], ["GET", "rules"],
    ["GET", "prompts"], ["GET", "prompts/run-preamble"], ["POST", "prompts/chat"], ["POST", "prompts/ssh-none/restore"],
    ["POST", "prompts/ssh-none/reset"], ["GET", "settings"], ["PATCH", "settings"], ["POST", "settings/restore"],
  ]) {
    assert.ok(isAllowedCronclawRoute(m, p), `${m} ${p} should be allowed`);
  }
  for (const [m, p] of [["POST", "tasks/x"], ["GET", "runs/../secrets"], ["GET", "tasks/.."], ["POST", "asks/1/delivered"], ["PUT", "tasks/x"], ["DELETE", "runs/r1"], ["POST", "ssh/h1/install"], ["GET", "notify"],
    ["DELETE", "prompts/chat"], ["POST", "prompts/../settings"], ["POST", "prompts/Chat"], ["POST", "settings"], ["PATCH", "prompts/chat"], ["POST", "prompts/chat/delete"]]) {
    assert.ok(!isAllowedCronclawRoute(m, p), `${m} ${p} should be blocked`);
  }

  const P = "/api/cronclaw";
  const get = (path: string, h: Record<string, string> = {}) => call(port, "GET", P + path, h);
  const post = (path: string, h: Record<string, string>, b?: string | Buffer) => call(port, "POST", P + path, h, b);

  // Auth gate: LAN host with no Cloudflare headers passes
  let r = await get("/overview", lan);
  assert.equal(r.status, 200, "LAN request allowed");

  // Wrong host is refused
  r = await get("/overview", { host: "ai.frohrer.com" });
  assert.equal(r.status, 403, "public host without token refused");

  // ai.home but carrying Cloudflare headers (came through the tunnel) is refused
  r = await get("/overview", { ...lan, "cf-ray": "abc", "cf-connecting-ip": "1.2.3.4" });
  assert.equal(r.status, 403, "tunnelled request cannot claim LAN");

  // A forged email header alone gets nothing
  r = await get("/overview", { host: "ai.frohrer.com", "cf-access-authenticated-user-email": "admin@example.com" });
  assert.equal(r.status, 403, "forged email header refused");

  // A bogus JWT is refused, even on the LAN host
  r = await get("/overview", { ...lan, "cf-access-jwt-assertion": "e30.e30.sig" });
  assert.equal(r.status, 403, "bad JWT refused");
  r = await get("/overview", { ...lan, cookie: "CF_Authorization=e30.e30.sig" });
  assert.equal(r.status, 403, "bad JWT cookie refused");

  // _access endpoint
  assert.deepEqual(JSON.parse((await get("/_access", lan)).text), { allowed: true, via: "lan" });
  assert.deepEqual(JSON.parse((await get("/_access", { host: "ai.frohrer.com" })).text), { allowed: false });

  // Not on the allowlist: 404, and never reaches upstream
  const before = upstreamHits.length;
  assert.equal((await get("/notify", lan)).status, 404);
  assert.equal((await get("/runs/..%2Fsecrets", lan)).status, 404);
  assert.equal((await post("/asks/1/delivered", { ...lan, "content-type": "application/json" }, "{}")).status, 404);
  assert.equal((await call(port, "PUT", P + "/tasks/x", { ...lan, "content-type": "application/json" }, "{}")).status, 404);
  assert.equal(upstreamHits.length, before, "blocked routes never hit cronclaw");

  // JSON body and query string pass through
  r = await post("/chat/c1?x=1", { ...lan, "content-type": "application/json" }, JSON.stringify({ text: "hi" }));
  assert.equal(r.status, 200);
  let hit = upstreamHits.at(-1)!;
  assert.equal(hit.url, "/api/chat/c1?x=1");
  assert.equal(hit.body, '{"text":"hi"}');

  // Raw upload bytes pass through untouched
  const bytes = Buffer.from([0x00, 0x01, 0xfe, 0xff, 0x80, 0x0a, 0x41]);
  r = await post("/chat/uploads?name=a.bin", { ...lan, "content-type": "application/octet-stream", "content-length": String(bytes.length) }, bytes);
  assert.equal(r.status, 200);
  hit = upstreamHits.at(-1)!;
  assert.equal(hit.url, "/api/chat/uploads?name=a.bin");
  assert.equal(hit.type, "application/octet-stream");
  assert.ok(Buffer.from(hit.bodyRaw).equals(bytes), "upload bytes identical");

  // SSE streams incrementally, not buffered, and Last-Event-ID is forwarded
  r = await get("/runs/r1/stream", { ...lan, "last-event-id": "10" });
  assert.equal(r.headers["content-type"], "text/event-stream");
  assert.equal(r.headers["x-accel-buffering"], "no");
  assert.ok(r.chunkTimes.length >= 3, `expected several chunks, got ${r.chunkTimes.length}`);
  assert.ok(r.chunkTimes.at(-1)! - r.chunkTimes[0] >= 250, "chunks arrive over time, not all at once");
  assert.match(r.text, /event: entry\ndata: <p>line 1<\/p>/);
  assert.match(r.text, /event: done/);
  assert.equal(upstreamHits.find((h) => h.url.startsWith("/api/runs/r1/stream"))!.lastEventId, "10");

  // ?from= on the stream becomes Last-Event-ID and is not forwarded itself
  await get("/runs/r1/stream?from=4096", lan);
  hit = upstreamHits.at(-1)!;
  assert.equal(hit.url, "/api/runs/r1/stream");
  assert.equal(hit.lastEventId, "4096");

  // The browser's own reconnect header wins over ?from=
  await get("/runs/r1/stream?from=4096", { ...lan, "last-event-id": "5000" });
  assert.equal(upstreamHits.at(-1)!.lastEventId, "5000");

  // Junk ?from= is dropped, not forwarded
  await get("/runs/r1/stream?from=abc", lan);
  hit = upstreamHits.at(-1)!;
  assert.equal(hit.url, "/api/runs/r1/stream");
  assert.equal(hit.lastEventId, undefined);

  // Other routes keep their query untouched (file names with spaces etc.)
  await post("/chat/uploads?name=my%20file.txt&from=3", { ...lan, "content-type": "application/octet-stream" }, Buffer.from("x"));
  assert.equal(upstreamHits.at(-1)!.url, "/api/chat/uploads?name=my%20file.txt&from=3");

  // PATCH carries its JSON body; DELETE goes through with no body at all
  r = await call(port, "PATCH", P + "/tasks/deps-bump", { ...lan, "content-type": "application/json" }, JSON.stringify({ enabled: false }));
  assert.equal(r.status, 200);
  hit = upstreamHits.at(-1)!;
  assert.equal(hit.method, "PATCH");
  assert.equal(hit.body, '{"enabled":false}');
  r = await call(port, "DELETE", P + "/secrets/OPENAI_KEY", lan);
  assert.equal(r.status, 200);
  hit = upstreamHits.at(-1)!;
  assert.equal(hit.method, "DELETE");
  assert.equal(hit.url, "/api/secrets/OPENAI_KEY");
  assert.equal(hit.body, "");

  // Writes still need access: a tunnelled request can't delete anything
  r = await call(port, "DELETE", P + "/tasks/deps-bump", { host: "ai.frohrer.com", "cf-ray": "x" });
  assert.equal(r.status, 403);

  // Cronclaw down: 502 { error: "offline" }
  fake.close();
  fake.closeAllConnections();
  r = await get("/overview", lan);
  assert.equal(r.status, 502);
  assert.deepEqual(JSON.parse(r.text), { error: "offline" });

  appServer.close();
  console.log("cronclaw proxy: all checks passed");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
