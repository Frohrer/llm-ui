import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Check, Copy, Loader2, Paperclip, SendHorizonal, WifiOff, X } from "lucide-react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogFooter, AlertDialogHeader,
  AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { cc, CronclawError, sanitize, type Ask, type CronPreview, type Lamp, type Me } from "@/lib/cronclaw";

/* ---------- status ---------- */

const DOT: Record<Lamp["tone"], string> = {
  yellow: "bg-amber-400",
  green: "bg-emerald-500",
  red: "bg-red-500",
  cancelled: "bg-muted-foreground/40",
};
const PILL: Record<Lamp["tone"], string> = {
  yellow: "bg-amber-400/15 text-amber-600 dark:text-amber-300",
  green: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
  red: "bg-red-500/15 text-red-600 dark:text-red-400",
  cancelled: "bg-muted text-muted-foreground",
};

export function LampDot({ lamp, className }: { lamp: Lamp; className?: string }) {
  return (
    <span title={lamp.title} className={cn("relative inline-flex h-2 w-2 shrink-0", className)}>
      {lamp.tone === "yellow" && <span className="absolute inset-0 rounded-full bg-amber-400 animate-ping opacity-60" />}
      <span className={cn("relative inline-block h-2 w-2 rounded-full", DOT[lamp.tone])} />
    </span>
  );
}

export function StatusPill({ lamp, className }: { lamp: Lamp; className?: string }) {
  return (
    <span
      title={lamp.title}
      className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium", PILL[lamp.tone], className)}
    >
      <LampDot lamp={lamp} className="h-1.5 w-1.5 [&>span]:h-1.5 [&>span]:w-1.5" />
      {lamp.word}
    </span>
  );
}

/* ---------- states ---------- */

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-16 text-center text-sm text-muted-foreground">{children}</p>;
}

export function Offline() {
  return (
    <div className="flex flex-col items-center gap-3 py-24 text-muted-foreground">
      <div className="flex h-10 w-10 items-center justify-center rounded-full bg-muted">
        <WifiOff className="h-4 w-4" />
      </div>
      <p className="text-sm font-medium text-foreground">Offline</p>
    </div>
  );
}

export function ErrorState({ error }: { error: unknown }) {
  if (error instanceof CronclawError && error.offline) return <Offline />;
  if (error instanceof CronclawError && error.status === 403) return <Empty>Not allowed</Empty>;
  if (error instanceof CronclawError && error.status === 404) return <Empty>Not found</Empty>;
  return <Empty>{error instanceof Error ? error.message : "Failed"}</Empty>;
}

export function Spinner() {
  return (
    <div className="flex justify-center py-24">
      <div className="loading-dots text-2xl text-muted-foreground">
        <span>.</span><span>.</span><span>.</span>
      </div>
    </div>
  );
}

/* ---------- layout ---------- */

const SECTIONS = [
  { key: "overview", label: "Overview", href: "/cronclaw" },
  { key: "tasks", label: "Tasks", href: "/cronclaw/tasks" },
  { key: "runs", label: "Runs", href: "/cronclaw/runs" },
  { key: "chat", label: "Chat", href: "/cronclaw/chat" },
  { key: "asks", label: "Asks", href: "/cronclaw/asks" },
  { key: "credentials", label: "Credentials", href: "/cronclaw/credentials" },
  { key: "rules", label: "Rules", href: "/cronclaw/rules" },
  { key: "instructions", label: "Instructions", href: "/cronclaw/instructions" },
  { key: "prompts", label: "Prompts", href: "/cronclaw/prompts" },
  { key: "settings", label: "Settings", href: "/cronclaw/settings" },
] as const;
export type Section = (typeof SECTIONS)[number]["key"];

export function useAsks(enabled = true) {
  return useQuery({
    queryKey: ["cronclaw", "asks"],
    queryFn: () => cc<{ asks: Ask[] }>("asks"),
    refetchInterval: 10_000,
    staleTime: 0,
    enabled,
  });
}

function SectionNav({ active }: { active?: Section }) {
  const asks = useAsks();
  const count = asks.data?.asks.length ?? 0;
  const activeRef = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [active]);
  return (
    <nav className="-mb-px flex gap-1 overflow-x-auto px-2 [scrollbar-width:none] sm:px-4 [&::-webkit-scrollbar]:hidden">
      {SECTIONS.map((s) => (
        <Link key={s.key} href={s.href}>
          <a
            ref={active === s.key ? activeRef : undefined}
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 pb-2 pt-1 text-sm transition-colors",
              active === s.key
                ? "border-foreground font-medium text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {s.label}
            {s.key === "asks" && count > 0 && (
              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground">
                {count}
              </span>
            )}
          </a>
        </Link>
      ))}
    </nav>
  );
}

/**
 * Full-height page in the same frame as the chat window: a slim header,
 * scrolling content, and an optional footer pinned to the bottom.
 */
export function Shell({
  section,
  back,
  title,
  actions,
  footer,
  children,
  scrollRef,
}: {
  section?: Section;
  back?: string;
  title?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  scrollRef?: React.Ref<HTMLDivElement>;
}) {
  const access = useCronclawAccess();
  const [, navigate] = useLocation();
  const allowed = access.data?.allowed;

  return (
    <div className="flex h-screen flex-col bg-background">
      <header className="shrink-0 border-b">
      <div className="flex items-center gap-2 px-2 py-2 sm:px-4 sm:py-3">
        <button
          aria-label="Back"
          onClick={() => navigate(back ?? "/")}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
        <div className="min-w-0 flex-1">
          {title ?? <span className="text-base font-semibold">Cronclaw</span>}
        </div>
        {actions}
      </div>
      {section && allowed && <SectionNav active={section} />}
      </header>
      <div ref={scrollRef} className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-3 pb-10 pt-4 sm:px-4 sm:pt-6">
          {access.isLoading ? <Spinner /> : !allowed ? <Empty>Not allowed</Empty> : children}
        </div>
      </div>
      {footer && allowed && (
        <div className="shrink-0 px-3 pt-2 sm:px-4" style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}>
          <div className="mx-auto max-w-3xl">{footer}</div>
        </div>
      )}
    </div>
  );
}

/** Whether this browser session may use the panel (admin via Cloudflare, or LAN). */
export function useCronclawAccess() {
  return useQuery<{ allowed: boolean; via?: string }>({
    queryKey: ["/api/cronclaw/_access"],
    staleTime: 5 * 60 * 1000,
  });
}

/* ---------- content ---------- */

/** Renders Cronclaw's server-side HTML. Always sanitized here, never trusted. */
export function Html({ html, className }: { html: string | null | undefined; className?: string }) {
  const clean = useMemo(() => sanitize(html), [html]);
  return (
    <div
      className={cn(
        "prose prose-neutral max-w-none break-words dark:prose-invert",
        "prose-p:my-2 first:prose-p:mt-0 last:prose-p:mb-0",
        "prose-a:text-blue-600 dark:prose-a:text-blue-400",
        "prose-code:rounded prose-code:bg-muted prose-code:px-1 prose-code:py-0.5 prose-code:font-normal prose-code:before:content-none prose-code:after:content-none",
        "prose-pre:rounded-xl prose-pre:bg-muted prose-pre:text-foreground prose-pre:whitespace-pre-wrap",
        "[&_pre_code]:bg-transparent [&_pre_code]:p-0",
        "prose-table:my-2 prose-td:py-1 prose-td:px-2 prose-th:py-1 prose-th:px-2",
        className,
      )}
      dangerouslySetInnerHTML={{ __html: clean }}
    />
  );
}

/* ---------- composer ---------- */

/** The same pill input as the main chat. Enter sends, Shift+Enter breaks a line. */
export function Composer({
  value,
  onChange,
  onSend,
  placeholder,
  sending,
  disabled,
  autoFocus,
  rows = 1,
  onAttach,
  attachments,
  onRemoveAttachment,
  uploading,
}: {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  placeholder: string;
  sending?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  rows?: number;
  onAttach?: (files: FileList | null) => void;
  attachments?: { name: string }[];
  onRemoveAttachment?: (i: number) => void;
  uploading?: boolean;
}) {
  const file = useRef<HTMLInputElement>(null);
  const canSend = !disabled && !sending && (value.trim().length > 0 || (attachments?.length ?? 0) > 0);

  return (
    <div className="rounded-2xl border border-border bg-background shadow-sm transition-colors focus-within:border-primary focus-within:ring-1 focus-within:ring-primary/30">
      {((attachments?.length ?? 0) > 0 || uploading) && (
        <div className="flex flex-wrap items-center gap-1.5 px-3 pt-2.5">
          {attachments?.map((a, i) => (
            <span key={i} className="inline-flex items-center gap-1 rounded-lg bg-muted px-2 py-1 text-xs">
              <Paperclip className="h-3 w-3 shrink-0" />
              <span className="max-w-[160px] truncate">{a.name}</span>
              <button aria-label={`Remove ${a.name}`} className="ml-0.5 hover:text-destructive" onClick={() => onRemoveAttachment?.(i)}>
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
          {uploading && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
        </div>
      )}
      <div className="flex items-end gap-1 p-2">
        {onAttach && (
          <>
            <input ref={file} type="file" multiple className="hidden" onChange={(e) => { onAttach(e.target.files); e.target.value = ""; }} />
            <button
              type="button"
              aria-label="Attach"
              onClick={() => file.current?.click()}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <Paperclip className="h-4 w-4" />
            </button>
          </>
        )}
        <Textarea
          autoFocus={autoFocus}
          rows={rows}
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (canSend) onSend();
            }
          }}
          className="max-h-[200px] min-h-[40px] flex-1 resize-none border-0 px-1 py-2 text-sm shadow-none focus-visible:ring-0 focus-visible:ring-offset-0"
        />
        <button
          type="button"
          aria-label="Send"
          disabled={!canSend}
          onClick={onSend}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-foreground text-background transition-colors hover:bg-foreground/90 disabled:opacity-30"
        >
          {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <SendHorizonal className="h-4 w-4" />}
        </button>
      </div>
    </div>
  );
}

/** Small heading for a block of content. Sentence case, no rules. */
export function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-2 mt-8 flex items-baseline justify-between px-1 first:mt-2">
      <h2 className="text-sm font-semibold">{children}</h2>
      {right}
    </div>
  );
}

/* ---------- forms ---------- */

export function Card({ title, right, children, className }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-2xl border", className)}>
      {(title || right) && (
        <div className="flex items-center justify-between gap-3 px-4 pt-3.5">
          {title && <h2 className="text-sm font-semibold">{title}</h2>}
          {right}
        </div>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

export const inputClass =
  "h-9 w-full rounded-xl border bg-background px-3 text-sm outline-none transition-colors placeholder:text-muted-foreground/70 focus:border-primary focus:ring-1 focus:ring-primary/30 disabled:opacity-50";

export function Field({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cn("block min-w-0", className)}>
      <span className="mb-1 block text-xs text-muted-foreground">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
}

type BtnVariant = "primary" | "outline" | "danger" | "ghost";
const BTN: Record<BtnVariant, string> = {
  primary: "bg-foreground text-background hover:bg-foreground/90",
  outline: "border hover:bg-muted",
  danger: "border border-red-500/40 text-red-600 hover:bg-red-500/10 dark:text-red-400",
  ghost: "text-muted-foreground hover:bg-muted hover:text-foreground",
};

export function Btn({
  variant = "outline",
  busy,
  className,
  children,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BtnVariant; busy?: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || busy}
      className={cn(
        "inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-xl px-3 text-sm font-medium transition-colors disabled:opacity-50",
        BTN[variant],
        className,
      )}
    >
      {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
      {children}
    </button>
  );
}

/** A destructive button that asks first. */
export function ConfirmBtn({
  title,
  confirmLabel = "Delete",
  onConfirm,
  busy,
  children,
  variant = "danger",
  className,
}: {
  title: string;
  confirmLabel?: string;
  onConfirm: () => void;
  busy?: boolean;
  children: ReactNode;
  variant?: BtnVariant;
  className?: string;
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Btn variant={variant} busy={busy} className={className}>{children}</Btn>
      </AlertDialogTrigger>
      <AlertDialogContent className="rounded-2xl">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="rounded-xl">Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm} className="rounded-xl bg-red-600 text-white hover:bg-red-600/90">
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
      <Switch checked={checked} onCheckedChange={onChange} />
      {label}
    </label>
  );
}

/** Copyable command block, for the SSH install/remove one-liners. */
export function CommandBlock({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative">
      <pre className="whitespace-pre-wrap break-all rounded-xl bg-muted px-3 py-2.5 pr-16 font-mono text-xs">{command}</pre>
      <button
        type="button"
        onClick={() => {
          navigator.clipboard.writeText(command);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
        className="absolute right-2 top-2 inline-flex h-7 items-center gap-1 rounded-lg bg-background px-2 text-xs text-muted-foreground shadow-sm hover:text-foreground"
      >
        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

export function useMe(enabled = true) {
  return useQuery({ queryKey: ["cronclaw", "me"], queryFn: () => cc<Me>("me"), staleTime: 60_000, enabled });
}

/** Shows a request's error inline, the way cronclaw's forms do. Error text comes from Cronclaw ({ error, hint }). */
export function FormError({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof CronclawError && error.offline ? "Offline" : error instanceof Error ? error.message : String(error);
  return <p className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-300">{msg}</p>;
}

/* ---------- schedule picker ---------- */

const PRESETS = [
  ["daily", "Every day"],
  ["weekdays", "Weekdays"],
  ["weekly", "Weekly"],
  ["monthly", "Monthly"],
  ["hourly", "Hourly"],
  ["minute", "Every minute"],
  ["custom", "Custom"],
] as const;
type Preset = (typeof PRESETS)[number][0];
const DAYS = [["1", "Mon"], ["2", "Tue"], ["3", "Wed"], ["4", "Thu"], ["5", "Fri"], ["6", "Sat"], ["0", "Sun"]] as const;
const pad2 = (n: number | string) => String(n).padStart(2, "0");

/** Reads a cron expression back into a preset, like cronclaw's own picker. */
function adopt(expr: string): { preset: Preset; time: string; dow: string; dom: string } {
  const f = expr.trim().split(/\s+/);
  const int = (v: string) => /^\d+$/.test(v);
  const [mi, h, d, mo, w] = f;
  const r = { preset: "custom" as Preset, time: "09:00", dow: "1", dom: "1" };
  if (f.length !== 5 || mo !== "*") return r;
  if (f.join(" ") === "* * * * *") return { ...r, preset: "minute" };
  if (int(mi) && h === "*" && d === "*" && w === "*") return { ...r, preset: "hourly", time: `00:${pad2(mi)}` };
  if (int(mi) && int(h) && +mi < 60 && +h < 24) {
    const time = `${pad2(h)}:${pad2(mi)}`;
    if (d === "*" && w === "*") return { ...r, preset: "daily", time };
    if (d === "*" && w === "1-5") return { ...r, preset: "weekdays", time };
    if (d === "*" && /^[0-6]$/.test(w)) return { ...r, preset: "weekly", time, dow: w };
    if (w === "*" && int(d)) return { ...r, preset: "monthly", time, dom: d };
  }
  return r;
}

function compose(p: Preset, time: string, dow: string, dom: string, expr: string): string {
  const [h, m] = (time || "09:00").split(":").map(Number);
  switch (p) {
    case "minute": return "* * * * *";
    case "hourly": return `${m} * * * *`;
    case "daily": return `${m} ${h} * * *`;
    case "weekdays": return `${m} ${h} * * 1-5`;
    case "weekly": return `${m} ${h} * * ${dow}`;
    case "monthly": return `${m} ${h} ${dom || 1} * *`;
    default: return expr;
  }
}

/** Cron + timezone editor with presets and a live "next runs" preview from Cronclaw. */
export function SchedulePicker({
  cron,
  tz,
  onChange,
}: {
  cron: string;
  tz: string;
  onChange: (v: { cron: string; tz: string }) => void;
}) {
  const [state, setState] = useState(() => adopt(cron));
  const [debounced, setDebounced] = useState({ cron, tz });
  useEffect(() => {
    const t = setTimeout(() => setDebounced({ cron, tz }), 200);
    return () => clearTimeout(t);
  }, [cron, tz]);
  const preview = useQuery({
    queryKey: ["cronclaw", "cron", debounced.cron, debounced.tz],
    queryFn: () => cc<CronPreview>(`cron?expr=${encodeURIComponent(debounced.cron)}&tz=${encodeURIComponent(debounced.tz)}`),
    enabled: !!debounced.cron.trim(),
    staleTime: 30_000,
  });

  const set = (patch: Partial<typeof state>) => {
    const next = { ...state, ...patch };
    setState(next);
    if (next.preset !== "custom") onChange({ cron: compose(next.preset, next.time, next.dow, next.dom, cron), tz });
  };

  const p = preview.data;
  let previewText = "";
  if (p && p.ok) {
    const fmt = new Intl.DateTimeFormat(undefined, { timeZone: p.tz, weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    previewText = `${p.description ? `${p.description}. ` : ""}Next ${p.next.map((t) => fmt.format(new Date(t))).join(", ")}`;
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <select
          value={state.preset}
          onChange={(e) => set({ preset: e.target.value as Preset })}
          className={cn(inputClass, "w-auto min-w-[140px]")}
          aria-label="Repeat"
        >
          {PRESETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        {state.preset !== "minute" && state.preset !== "custom" && (
          <input
            type="time"
            step={60}
            value={state.time}
            onChange={(e) => set({ time: e.target.value })}
            className={cn(inputClass, "w-auto")}
            aria-label={state.preset === "hourly" ? "Minute past the hour" : "Time"}
          />
        )}
        {state.preset === "weekly" && (
          <select value={state.dow} onChange={(e) => set({ dow: e.target.value })} className={cn(inputClass, "w-auto")} aria-label="Day">
            {DAYS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        )}
        {state.preset === "monthly" && (
          <input
            type="number"
            min={1}
            max={31}
            value={state.dom}
            onChange={(e) => set({ dom: e.target.value })}
            className={cn(inputClass, "w-20")}
            aria-label="Day of month"
          />
        )}
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_200px]">
        <input
          value={cron}
          onChange={(e) => {
            setState({ ...adopt(e.target.value) });
            onChange({ cron: e.target.value, tz });
          }}
          spellCheck={false}
          placeholder="cron"
          required
          className={cn(inputClass, "font-mono")}
          aria-label="Cron expression"
        />
        <input
          value={tz}
          onChange={(e) => onChange({ cron, tz: e.target.value })}
          spellCheck={false}
          placeholder="Timezone"
          className={cn(inputClass, "font-mono")}
          aria-label="Timezone"
        />
      </div>
      <p className={cn("min-h-[1rem] text-xs", p && !p.ok ? "text-red-600 dark:text-red-400" : "text-muted-foreground")}>
        {p ? (p.ok ? previewText : p.error) : ""}
      </p>
    </div>
  );
}
