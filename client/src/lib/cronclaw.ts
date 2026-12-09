import DOMPurify from "dompurify";

// Client for the Cronclaw proxy (/api/cronclaw/*). Shapes mirror
// gorbachev src/cronclaw/types.ts + handlers.ts.

export type RunStatus = "claimed" | "running" | "completed" | "error" | "timeout" | "cancelled" | "abandoned";
export type Verdict = "pending" | "done" | "not_done" | "none";
export interface Lamp { tone: "yellow" | "green" | "red" | "cancelled"; title: string; word: string }
export interface TaskHealth { runs: number; pass: number; fail: number; cancelled: number; partial: boolean }
export interface Task {
  id: string; owner: string; cron: string; tz: string; repo: string; baseRef: string; remote: string;
  promptPath?: string; prompt?: string; model?: string; enabled: boolean; pr: boolean;
  onFail: "draft" | "discard"; jitterSec: number; timeoutMs: number; maxCostUsd: number;
  nextRun?: number; lastSlot?: number; createdAt: number; updatedAt: number;
}
export interface RunView {
  id: string; taskId: string; owner: string; fallbackFrom?: string; triggerKind: "cron" | "catchup" | "manual";
  scheduledAt?: number; claimedAt: number; dispatchAfter: number; startedAt?: number; heartbeatAt?: number;
  endedAt?: number; status: RunStatus; verdict: Verdict; summary?: string; outcome?: "green" | "red";
  sessionId?: string; branch?: string; baseSha?: string; headSha?: string; prUrl?: string; pushed: boolean;
  costUsd?: number; turns?: number; totalTokens?: number; models?: string; stopReason?: string;
  terminalReason?: string; error?: string; lamp: Lamp;
}
export interface TaskRow { task: Task; latest?: RunView; health: TaskHealth; timeMs: number; schedule: string }
export type Throttle = Record<string, unknown> | null;
export interface MessageFile { name: string; url: string | null; bytes: number; image: boolean }

export interface Overview {
  stats: { tasks: number; enabled: number; running: number; queued: number; week: TaskHealth; weekTimeMs: number };
  series: { day: string; runs: number; pass: number; fail: number; other: number }[];
  seriesPartial: boolean;
  active: RunView[];
  recent: RunView[];
  tasks: TaskRow[];
  throttle: Throttle;
}
export interface RunDetail {
  run: RunView; task: Task | null; live: boolean; queued: number; transcriptBytes: number | null;
  /** sourceSize is the byte offset just past the last complete line: the same unit as SSE ids. */
  transcript: { stats: unknown; footer: unknown; init: unknown; sourceSize: number } | null;
  changes: { path: string; origin: string; added: number; removed: number; inferred: boolean }[];
  html: { timeline: string | null; changes: string; usage: string };
}
export interface ConversationSummary {
  id: string; title: string; repo: string | null; repoCreated: boolean; origin: string | null;
  updatedAt: number; turns: number; working: boolean; last: { role: string; text: string; at: number } | null;
}
export interface ChatMessage {
  id: string; role: string; text: string; html: string; files: MessageFile[]; at: number; error: string | null;
}
export interface Conversation {
  id: string; title: string; repo: string | null; repoCreated: boolean; origin: string | null;
  working: boolean; messages: ChatMessage[];
  /** The question he is waiting on in this thread, whichever channel carried it. */
  ask?: { id: number; question: string } | null;
}
export interface Ask {
  id: number; question: string; conversation: string | null; conversationTitle: string | null;
  origin: string | null; runId: string | null; expiresAt: number;
}

export class CronclawError extends Error {
  constructor(public status: number, message: string, public offline = false) {
    super(message);
  }
}

export async function cc<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  const opts: RequestInit = { credentials: "include", ...rest };
  if (json !== undefined) {
    opts.body = JSON.stringify(json);
    opts.headers = { "content-type": "application/json", ...(rest.headers || {}) };
  }
  let res: Response;
  try {
    res = await fetch(`/api/cronclaw/${path}`, opts);
  } catch {
    throw new CronclawError(0, "Offline", true);
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const offline = res.status === 502 && body?.error === "offline";
    throw new CronclawError(res.status, offline ? "Offline" : body?.error || res.statusText, offline);
  }
  return body as T;
}

/** Cronclaw links point at its own /api; send them through our proxy instead. */
export function proxied(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  if (url.startsWith("/api/") && !url.startsWith("/api/cronclaw/")) return `/api/cronclaw/${url.slice(5)}`;
  // Links to Cronclaw's own pages land on the matching panel page.
  const page = url.match(/^\/(runs|chat)\/([^/?#]+)$/);
  if (page) return `/cronclaw/${page[1]}/${page[2]}`;
  return url;
}

let hooked = false;
export function sanitize(html: string | null | undefined): string {
  if (!html) return "";
  if (!hooked) {
    DOMPurify.addHook("afterSanitizeAttributes", (node) => {
      for (const attr of ["href", "src"]) {
        const v = node.getAttribute?.(attr);
        if (v) node.setAttribute(attr, proxied(v)!);
      }
      if (node.tagName === "A" && !node.getAttribute("href")?.startsWith("/cronclaw/")) {
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer");
      }
    });
    hooked = true;
  }
  return DOMPurify.sanitize(html, { FORBID_TAGS: ["style", "form", "input", "button"] });
}

export function ago(ms?: number | null): string {
  if (!ms) return "";
  const diff = ms - Date.now();
  const abs = Math.abs(diff);
  const units: [number, string][] = [[86400000, "d"], [3600000, "h"], [60000, "m"], [1000, "s"]];
  for (const [size, label] of units) {
    if (abs >= size) {
      const n = Math.round(abs / size);
      return diff > 0 ? `in ${n}${label}` : `${n}${label} ago`;
    }
  }
  return "now";
}

export function when(ms?: number | null): string {
  return ms ? new Date(ms).toLocaleString() : "";
}

export function duration(ms?: number | null): string {
  if (!ms || ms < 0) return "";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/* ---------- tasks ---------- */

export interface TaskDetail {
  task: Task; schedule: string; runs: RunView[]; health: TaskHealth; timeMs: number; throttle: Throttle;
}
export interface RunsPage {
  runs: RunView[]; nextBefore: number | null; filter: { taskId: string | null }; throttle: Throttle;
}
export interface Me {
  owner: string; via: string; throttle: Throttle; canCreateRepo: boolean; tz: string; now: number;
}
export type CronPreview =
  | { ok: true; expr: string; tz: string; description: string | null; next: number[] }
  | { ok: false; error: string };

/* ---------- settings ---------- */

export interface SecretKey {
  name: string; prefix: string; length: number; repo?: string | null; note?: string | null; lastUsedAt?: number | null;
}
export interface Secrets { keyLocation: string; keys: SecretKey[] }

export type HostStatus = "pending" | "active" | "revoked";
export interface SshHost {
  id: string; status: HostStatus; login: string; host: string; port: number; repo?: string | null; note?: string | null;
  lastUsedAt?: number | null; lastError?: string | null; removedAt?: number | null; fingerprint: string;
  /** Command to run on the machine to install the key (pending hosts). */
  install?: string;
  /** Command to run on the machine to remove the key (revoked hosts). */
  remove?: string;
}
export interface SshUse { at: number; hostId: string | null; origin: string; command: string }
export interface Ssh { available: boolean; hosts: SshHost[]; uses: SshUse[] }

export interface RuleFile { repo: string; path: string; gist?: string; bytes: number; modified?: number | null }
export interface Rules { files: RuleFile[]; repos: string[] }

export interface Instructions {
  path: string; exists: boolean; bytes: number; text: string; digest: string;
  backups: { name: string; at?: number | null; bytes: number }[];
}

/** Human duration for limits, e.g. "30 min", "2 h". */
export function durLong(ms: number): string {
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m} min`;
  const h = m / 60;
  return Number.isInteger(h) ? `${h} h` : `${h.toFixed(1)} h`;
}

/* ---------- prompts + settings ---------- */

export type PromptScope = "chat" | "run" | "both";
export interface Placeholder { name: string; required: boolean }
export interface Backup { name: string; at?: number | null; bytes: number }
export interface PromptSummary {
  name: string; scope: PromptScope; digest: string; bytes: number; overridden: boolean; placeholders: Placeholder[];
}
export interface PromptView extends PromptSummary {
  text: string;
  /** The built-in text, applied again on reset. */
  default: string;
  backups: Backup[];
}

export type SettingValue = string | number | boolean;
export interface SettingLimit { kind: string; min?: number; max?: number }
export interface SettingsView {
  settings: Record<string, SettingValue>;
  defaults: Record<string, SettingValue>;
  source: Record<string, "saved" | "default">;
  limits: Record<string, SettingLimit>;
  digest: string;
  backups: Backup[];
  telegram: { chats: { id: string | number; alerts: string }[] };
}

/** Placeholders used in a prompt text, e.g. {{repo}} -> "repo". */
export function placeholdersIn(text: string): string[] {
  return Array.from(new Set(Array.from(text.matchAll(/\{\{\s*([A-Za-z][A-Za-z0-9]*)\s*\}\}/g), (m) => m[1])));
}
