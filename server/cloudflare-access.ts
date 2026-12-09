import type { IncomingMessage } from "http";
import { createRemoteJWKSet, jwtVerify } from "jose";

// Who is calling, as far as the network can prove it:
//   - via Cloudflare: a Cloudflare Access JWT (header or CF_Authorization
//     cookie) that verifies against the team's keys and this app's AUD.
//     The plain cf-access-authenticated-user-email header is never trusted:
//     anyone who can reach the app can set it.
//   - via LAN: Host is one of LAN_HOSTS (default ai.home) and none of the
//     headers Cloudflare stamps on tunnelled traffic exist.

const TEAM_DOMAIN = process.env.CF_ACCESS_TEAM_DOMAIN || "frohrer.cloudflareaccess.com";
const AUD = process.env.CF_ACCESS_AUD || "";
// Override only for tests; Cloudflare always serves the keys here.
const CERTS_URL = process.env.CF_ACCESS_CERTS_URL || `https://${TEAM_DOMAIN}/cdn-cgi/access/certs`;
const LAN_HOSTS = new Set(
  (process.env.LAN_HOSTS ?? "ai.home")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean),
);

const jwks = createRemoteJWKSet(new URL(CERTS_URL));

// Headers Cloudflare adds to every request that passes through its edge.
// A client can't remove them, so their presence means "not LAN".
const CLOUDFLARE_HEADERS = ["cf-ray", "cf-connecting-ip", "cf-access-jwt-assertion", "cf-visitor"];

function readCookie(req: IncomingMessage, name: string): string | undefined {
  const raw = req.headers.cookie;
  if (!raw) return undefined;
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

// null: no Cloudflare token at all. Otherwise the verified email, or why not.
export async function verifyCloudflareLogin(
  req: IncomingMessage,
): Promise<{ email: string } | { error: string } | null> {
  const header = req.headers["cf-access-jwt-assertion"];
  const token = (typeof header === "string" ? header : undefined) || readCookie(req, "CF_Authorization");
  if (!token) return null;
  if (!AUD) return { error: "CF_ACCESS_AUD not configured" };
  try {
    const { payload } = await jwtVerify(token, jwks, {
      issuer: `https://${TEAM_DOMAIN}`,
      audience: AUD,
    });
    if (typeof payload.email !== "string" || !payload.email) return { error: "token has no email" };
    return { email: payload.email };
  } catch {
    return { error: "invalid Cloudflare token" };
  }
}

export function isLanRequest(req: IncomingMessage): boolean {
  const host = (req.headers.host || "").toLowerCase().replace(/:\d+$/, "");
  const viaCloudflare = CLOUDFLARE_HEADERS.some((h) => req.headers[h] !== undefined);
  return !viaCloudflare && LAN_HOSTS.has(host);
}
