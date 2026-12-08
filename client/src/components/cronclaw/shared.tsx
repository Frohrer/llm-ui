import { useMemo, useRef, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Loader2, Paperclip, SendHorizonal, WifiOff, X } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { cc, CronclawError, sanitize, type Ask, type Lamp } from "@/lib/cronclaw";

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
  { key: "chat", label: "Chat", href: "/cronclaw/chat" },
  { key: "asks", label: "Asks", href: "/cronclaw/asks" },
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
  return (
    <nav className="flex items-center rounded-full bg-muted p-0.5">
      {SECTIONS.map((s) => (
        <Link key={s.key} href={s.href}>
          <a
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm transition-colors",
              active === s.key ? "bg-background text-foreground shadow-sm font-medium" : "text-muted-foreground hover:text-foreground",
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
      <header className="flex shrink-0 items-center gap-2 px-2 py-2 sm:px-4 sm:py-3">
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
        {section && allowed && <SectionNav active={section} />}
      </header>
      <div ref={scrollRef} className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-3 pb-10 pt-2 sm:px-4">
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
