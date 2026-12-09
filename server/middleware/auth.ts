import type { Request, Response, NextFunction } from "express";
import type { IncomingMessage } from "http";
import { db } from "@db";
import { users } from "@db/schema";
import { eq } from "drizzle-orm";
import { isLanRequest, verifyCloudflareLogin } from "../cloudflare-access";

declare global {
  namespace Express {
    interface Request {
      user?: {
        id: number;
        email: string;
        is_admin: boolean;
      };
    }
  }
}

export function requireAdmin(
  req: Request,
  res: Response,
  next: NextFunction
) {
  if (!req.user?.is_admin) {
    return res.status(403).json({ error: "Forbidden - Admin access required" });
  }
  next();
}

const adminEmails = new Set(
  (process.env.ADMIN_EMAILS || "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
);

// ai.home requests (see isLanRequest) sign in as this one account. Unset:
// LAN requests get 401 like any other request without a Cloudflare login.
const lanUserEmail = (process.env.LAN_USER_EMAIL || "").trim();

export async function resolveUserEmail(req: IncomingMessage): Promise<string | null> {
  const login = await verifyCloudflareLogin(req);
  if (login) return "email" in login ? login.email : null;
  if (lanUserEmail && isLanRequest(req)) return lanUserEmail;
  return null;
}

export async function findOrCreateUser(email: string) {
  const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  if (user) return user;
  const [created] = await db.insert(users).values({ email }).returning();
  return created;
}

export async function cloudflareAuthMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const email = await resolveUserEmail(req);
    if (!email) {
      return res.status(401).json({ error: "Unauthorized - No valid Cloudflare authentication" });
    }
    const user = await findOrCreateUser(email);

    // Attach user to request — env var overrides DB flag
    const isAdmin = user.is_admin || adminEmails.has(user.email.toLowerCase());

    req.user = {
      id: user.id,
      email: user.email,
      is_admin: isAdmin,
    };

    next();
  } catch (error) {
    console.error("Auth middleware error:", error);
    res.status(500).json({ error: "Internal server error during authentication" });
  }
}
