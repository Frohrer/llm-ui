// Run: npx tsx tests/cronclaw-mtls.test.ts
// Real TLS: a throwaway CA, a server cert for 127.0.0.1 and a client cert.
// Checks the dispatcher the cronclaw proxy builds from CRONCLAW_TLS_* files.
import assert from "assert/strict";
import { execFileSync } from "child_process";
import fs from "fs";
import https from "https";
import os from "os";
import path from "path";
import type { AddressInfo } from "net";
import { fetch } from "undici";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-mtls-"));
const f = (n: string) => path.join(dir, n);
const ssl = (...a: string[]) => execFileSync("openssl", a, { stdio: "pipe" });

function ca(name: string) {
  ssl("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-days", "2",
    "-subj", `/CN=${name}`, "-keyout", f(`${name}.key`), "-out", f(`${name}.crt`));
}
function leaf(name: string, caName: string, ext: string) {
  ssl("req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-subj", `/CN=${name}`,
    "-keyout", f(`${name}.key`), "-out", f(`${name}.csr`));
  fs.writeFileSync(f(`${name}.ext`), ext);
  ssl("x509", "-req", "-in", f(`${name}.csr`), "-CA", f(`${caName}.crt`), "-CAkey", f(`${caName}.key`),
    "-CAcreateserial", "-days", "2", "-extfile", f(`${name}.ext`), "-out", f(`${name}.crt`));
}

ca("ca");
ca("otherca");
leaf("server", "ca", "subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n");
leaf("client", "ca", "extendedKeyUsage=clientAuth\n");
leaf("rogue", "otherca", "subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n");

process.env.DATABASE_URL ??= "postgres://unused/unused";
const { loadCronclawDispatcher } = await import("../server/routes/cronclaw");

function serve(cert: string, key: string) {
  const srv = https.createServer(
    { cert: fs.readFileSync(f(cert)), key: fs.readFileSync(f(key)), ca: fs.readFileSync(f("ca.crt")), requestCert: true, rejectUnauthorized: true },
    (req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ cn: (req.socket as any).getPeerCertificate().subject?.CN }));
    },
  );
  return new Promise<{ url: string; close: () => void }>((r) =>
    srv.listen(0, "127.0.0.1", () => r({ url: `https://127.0.0.1:${(srv.address() as AddressInfo).port}/api/me`, close: () => srv.close() })),
  );
}

const env = { CRONCLAW_TLS_CERT: f("client.crt"), CRONCLAW_TLS_KEY: f("client.key"), CRONCLAW_TLS_CA: f("ca.crt") };
const good = await serve("server.crt", "server.key");

// 1. Client cert + CA: the server sees CN=client.
const ok = loadCronclawDispatcher(env);
assert.equal(ok.error, null);
const r = await fetch(good.url, { dispatcher: ok.dispatcher });
assert.equal(r.status, 200);
assert.deepEqual(await r.json(), { cn: "client" });

// 2. No client cert configured: the server refuses the handshake.
const none = loadCronclawDispatcher({});
await assert.rejects(fetch(good.url, { dispatcher: none.dispatcher }), "no client cert must fail");

// 3. Server cert from another CA: our side refuses it (verification stays on).
const rogue = await serve("rogue.crt", "rogue.key");
await assert.rejects(fetch(rogue.url, { dispatcher: ok.dispatcher }), "rogue server must fail");

// 4. Partial or unreadable config is an error, not a silent plain connection.
assert.match(loadCronclawDispatcher({ CRONCLAW_TLS_CERT: env.CRONCLAW_TLS_CERT }).error!, /must all be set/);
assert.equal(loadCronclawDispatcher({ CRONCLAW_TLS_CERT: f("client.crt"), CRONCLAW_TLS_KEY: f("missing.key"), CRONCLAW_TLS_CA: f("ca.crt") }).dispatcher, undefined);

good.close();
rogue.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log("cronclaw mTLS: all checks passed");
process.exit(0);
