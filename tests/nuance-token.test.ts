// Run: npx tsx tests/nuance-token.test.ts
// The voice token route: behind the Cronclaw gate, the key never leaves the
// server, and the session Nuance gets is audio-only with the ask_gorbi tool.
import express from "express";
import http from "http";
import type { AddressInfo } from "net";
import assert from "assert/strict";

const hits: { auth?: string; body: any }[] = [];
const fake = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    hits.push({ auth: req.headers.authorization, body: JSON.parse(raw || "{}") });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ token: "st_test", warnings: [] }));
  });
});
await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
process.env.NUANCE_API_URL = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
process.env.CRONCLAW_LAN_HOSTS = "ai.home";

const { default: router } = await import("../server/routes/cronclaw");
const app = express();
app.use(express.json());
app.use("/api/cronclaw", router);
const server = app.listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const port = (server.address() as AddressInfo).port;

// fetch() drops a Host header, so plain http.request.
function post(host: string): Promise<{ status: number; json(): Promise<any> }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method: "POST", path: "/api/cronclaw/voice/token", headers: { host } }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode!, json: async () => JSON.parse(text) }));
    });
    req.on("error", reject);
    req.end();
  });
}

// Not from the LAN host: refused before Nuance is asked.
assert.equal((await post("evil.example")).status, 403);
assert.equal(hits.length, 0);

// No key configured.
delete process.env.NUANCE_API_KEY;
assert.equal((await post("ai.home")).status, 503);
assert.equal(hits.length, 0);

process.env.NUANCE_API_KEY = "nk_test";
const ok = await post("ai.home");
assert.equal(ok.status, 200);
const body = await ok.json();
assert.deepEqual(Object.keys(body).sort(), ["maxSeconds", "token"]);
assert.equal(body.token, "st_test");
assert.equal(hits.length, 1);
assert.equal(hits[0].auth, "Bearer nk_test");
const s = hits[0].body;
assert.equal(s.interface_setup.video.input.camera, false);
assert.equal(s.interface_setup.delegation.type, "responses");
assert.deepEqual(s.interface_setup.delegation.responses.tools.map((t: any) => t.name), ["ask_gorbi"]);
assert.equal(s.end_user_id, "owner");
assert.ok(!JSON.stringify(body).includes("nk_test"));

server.close();
fake.close();
console.log("nuance token: ok");
