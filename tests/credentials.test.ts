// Run: npx tsx tests/credentials.test.ts
// Pure checks for the credential crypto and the custom-tool code builder (no DB).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

process.env.DATABASE_URL ??= "postgres://unused/unused";
process.env.CREDENTIALS_KEY = "test-key-test-key-test-key-0123456789";

const svc = await import("../server/credentials-service");
const { buildToolCode } = await import("../server/tools/custom-tool-code");

// --- crypto ---
const blob = svc.encrypt("hunter2 ünïcødé\nline2");
assert.match(blob, /^v1:[^:]+:[^:]+:[^:]+$/);
assert.ok(!blob.includes("hunter2"));
assert.equal(svc.decrypt(blob), "hunter2 ünïcødé\nline2");
assert.notEqual(svc.encrypt("same"), svc.encrypt("same"), "fresh IV per value");

const [v, iv, tag, ct] = blob.split(":");
const flipped = Buffer.from(ct, "base64");
flipped[0] ^= 1;
assert.throws(() => svc.decrypt([v, iv, tag, flipped.toString("base64")].join(":")), "tampering is detected");

process.env.CREDENTIALS_KEY = "another-key-another-key-another-key";
assert.throws(() => svc.decrypt(blob), "wrong key fails");
delete process.env.CREDENTIALS_KEY;
assert.equal(svc.credentialsEnabled(), false);
assert.throws(() => svc.encrypt("x"), svc.CredentialsKeyMissing);
process.env.CREDENTIALS_KEY = "test-key-test-key-test-key-0123456789";

// --- env expansion and hints ---
assert.deepEqual(svc.envNames({ name: "NAS", kind: "login", username: "admin", url: "https://nas" }), ["NAS_USERNAME", "NAS_PASSWORD", "NAS_URL"]);
assert.deepEqual(svc.envNames({ name: "NAS", kind: "login", username: "admin", url: null }), ["NAS_USERNAME", "NAS_PASSWORD"]);
assert.deepEqual(svc.envNames({ name: "DEPLOY", kind: "ssh_key", username: "runner", url: "web17" }), ["DEPLOY", "DEPLOY_USERNAME", "DEPLOY_HOST"]);
assert.deepEqual(svc.envNames({ name: "GH", kind: "secret", username: null, url: null }), ["GH"]);
assert.equal(svc.hintFor("secret", "ghp_abcdefghijklmnop"), "ghp_…");
assert.equal(svc.hintFor("secret", "abcdefghijklmnopqrstu"), null, "no prefix shown when there is no vendor prefix");
assert.equal(svc.hintFor("login", "ghp_abcdefghijklmnop"), null, "never for passwords");
assert.ok(svc.NAME_RE.test("GITHUB_TOKEN") && !svc.NAME_RE.test("github") && !svc.NAME_RE.test("A-B") && !svc.NAME_RE.test("1A"));

// --- tool code builder (executed with real Python) ---
function py(code: string): string {
  return execFileSync("python", ["-I", "-c", code], { encoding: "utf8" }).trim();
}
const schema = { type: "object", properties: { flag: {}, items: {}, text: {}, nothing: {} } };
const code = buildToolCode(
  "print(repr(flag), repr(items), repr(text), repr(nothing))",
  { flag: true, items: [1, { a: null }], text: `quote " and ' and \\ and \n newline and """`, nothing: null },
  schema,
);
assert.equal(py(code), `True [1, {'a': None}] 'quote " and \\' and \\\\ and \\n newline and """' None`);

// Injection through a parameter name is dropped, not executed.
const evil = buildToolCode("print('ran')", { "x=1\nprint('PWNED')\ny": 1, "__import__('os')": 2 } as any);
assert.ok(!evil.includes("PWNED") && !evil.includes("__import__"));
assert.equal(py(evil), "ran");
// Undeclared names are dropped when the tool declares a schema.
assert.ok(!buildToolCode("pass", { extra: 1 }, schema).includes("extra"));
// Keywords and shadowing of json are refused.
assert.ok(!buildToolCode("pass", { import: 1, json: 2 }).includes("= json.loads"));
// No params: code is untouched.
assert.equal(buildToolCode("print(1)", {}), "print(1)");

console.log("credentials: all checks passed");
