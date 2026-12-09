// Run: npx tsx tests/auth.test.ts
// Who resolveUserEmail lets in: a verified Cloudflare Access JWT, or an ai.home
// request mapped to LAN_USER_EMAIL. Never a bare email header, and never the
// LAN user from any other host or through the tunnel.
import http from "http";
import type { AddressInfo } from "net";
import assert from "assert/strict";
import { SignJWT, exportJWK, generateKeyPair } from "jose";

const TEAM = "team.example.com";
const AUD = "app-aud";

const { publicKey, privateKey } = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
const certs = http.createServer((_req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ keys: [jwk] }));
});
await new Promise<void>((r) => certs.listen(0, "127.0.0.1", r));

process.env.DATABASE_URL = "postgres://unused@127.0.0.1:1/none"; // @db needs one; no query runs
process.env.CF_ACCESS_TEAM_DOMAIN = TEAM;
process.env.CF_ACCESS_AUD = AUD;
process.env.CF_ACCESS_CERTS_URL = `http://127.0.0.1:${(certs.address() as AddressInfo).port}/`;
process.env.LAN_HOSTS = "ai.home";
const { resolveUserEmail } = await import("../server/middleware/auth");

const sign = (claims: Record<string, unknown>, opts: { iss?: string; aud?: string; key?: CryptoKey | Uint8Array; exp?: string } = {}) =>
  new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(opts.iss ?? `https://${TEAM}`)
    .setAudience(opts.aud ?? AUD)
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? "5m")
    .sign((opts.key ?? privateKey) as CryptoKey);

const req = (headers: Record<string, string>) => ({ headers }) as unknown as http.IncomingMessage;
const pub = { host: "ai.frohrer.com", "cf-ray": "x" };

// Valid token, header or cookie
const good = await sign({ email: "alice@example.com" });
assert.equal(await resolveUserEmail(req({ ...pub, "cf-access-jwt-assertion": good })), "alice@example.com");
assert.equal(await resolveUserEmail(req({ ...pub, cookie: `a=b; CF_Authorization=${good}` })), "alice@example.com");

// A valid token wins over the LAN mapping
assert.equal(await resolveUserEmail(req({ host: "ai.home", "cf-access-jwt-assertion": good })), "alice@example.com");

// Forged email header alone: nobody, on either host
assert.equal(await resolveUserEmail(req({ ...pub, "cf-access-authenticated-user-email": "bob@example.com" })), null);
assert.equal(
  await resolveUserEmail(req({ host: "ai.home", "cf-ray": "x", "cf-access-authenticated-user-email": "bob@example.com" })),
  null,
);

// Bad tokens: wrong audience, wrong issuer, wrong key, expired, no email, junk
const other = await generateKeyPair("RS256");
for (const [name, token] of [
  ["wrong aud", await sign({ email: "a@x" }, { aud: "other" })],
  ["wrong iss", await sign({ email: "a@x" }, { iss: "https://evil.example.com" })],
  ["wrong key", await sign({ email: "a@x" }, { key: other.privateKey })],
  ["expired", await sign({ email: "a@x" }, { exp: "-1m" })],
  ["no email", await sign({})],
  ["junk", "e30.e30.sig"],
] as const) {
  assert.equal(await resolveUserEmail(req({ ...pub, "cf-access-jwt-assertion": token })), null, name);
  // A bad token on ai.home is refused too, not downgraded to the LAN user
  assert.equal(await resolveUserEmail(req({ host: "ai.home", "cf-access-jwt-assertion": token })), null, `${name} on LAN`);
}

// LAN: ai.home with no Cloudflare headers is LAN_USER_EMAIL, default test@example.com
assert.equal(await resolveUserEmail(req({ host: "ai.home" })), "test@example.com");
assert.equal(await resolveUserEmail(req({ host: "ai.home:5000" })), "test@example.com");
// ...but not via the tunnel, and not on any other host (bare IP, localhost)
assert.equal(await resolveUserEmail(req({ host: "ai.home", "cf-connecting-ip": "1.2.3.4" })), null);
assert.equal(await resolveUserEmail(req({ host: "192.168.1.17:5000" })), null);
assert.equal(await resolveUserEmail(req({ host: "localhost" })), null);
assert.equal(await resolveUserEmail(req({})), null);

certs.close();
console.log("auth: all checks passed");
process.exit(0);
