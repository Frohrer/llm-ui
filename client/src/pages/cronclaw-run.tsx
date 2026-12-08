import { useEffect, useRef, useState, type ReactNode } from "react";
import { useParams } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ExternalLink, GitBranch, Loader2, Square } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { ago, cc, duration, when, CronclawError, type RunDetail } from "@/lib/cronclaw";
import { Composer, Empty, ErrorState, Html, Shell, Spinner, StatusPill, useCronclawAccess } from "@/components/cronclaw/shared";

const TIMELINE = cn(
  "text-sm",
  // Cronclaw's entries: one block each, separated by a hairline.
  "[&_.entry]:border-b [&_.entry]:border-border/50 [&_.entry]:py-2.5 [&_.entry:last-child]:border-0",
  "prose-pre:my-1 prose-pre:bg-background/60 prose-pre:text-xs prose-p:my-1",
);

/**
 * Live timeline. Cronclaw's stream starts tailing at the END of the transcript
 * unless told where to begin, so we render the timeline the GET returned and
 * resume the stream from that same byte offset (transcript.sourceSize). The
 * offset is taken once, at mount: later polls of the run must not move it, or
 * entries would repeat.
 */
function LiveTimeline({
  runId,
  initialHtml,
  from,
  onDone,
  scroller,
}: {
  runId: string;
  initialHtml: string | null;
  from: number | null;
  onDone: () => void;
  scroller: React.RefObject<HTMLDivElement>;
}) {
  const [start] = useState(() => ({ html: initialHtml, from }));
  const [entries, setEntries] = useState<string[]>([]);
  const [state, setState] = useState<"connecting" | "open" | "lost">("connecting");
  const follow = useRef(true);

  useEffect(() => {
    // No transcript yet: omit ?from and the stream begins at 0.
    const qs = start.from !== null ? `?from=${start.from}` : "";
    const es = new EventSource(`/api/cronclaw/runs/${encodeURIComponent(runId)}/stream${qs}`);
    es.onopen = () => setState("open");
    es.addEventListener("entry", (e) => setEntries((prev) => [...prev, (e as MessageEvent).data]));
    es.addEventListener("done", () => {
      es.close();
      onDone();
    });
    // On reconnect the browser sends Last-Event-ID, which the proxy prefers over ?from.
    es.onerror = () => setState(es.readyState === EventSource.CLOSED ? "lost" : "connecting");
    return () => es.close();
  }, [runId, onDone, start]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onScroll = () => {
      follow.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 120;
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [scroller]);

  useEffect(() => {
    const el = scroller.current;
    if (el && follow.current) el.scrollTo({ top: el.scrollHeight });
  }, [entries, scroller]);

  return (
    <div data-testid="live-timeline">
      {start.html && <Html html={start.html} className={TIMELINE} />}
      {entries.map((html, i) => <Html key={i} html={html} className={TIMELINE} />)}
      <div className="flex items-center gap-2 pt-3 text-xs text-muted-foreground">
        {state === "lost" ? (
          "Offline"
        ) : (
          <>
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-60" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-amber-400" />
            </span>
            {state === "connecting" ? "Connecting" : "Live"}
          </>
        )}
      </div>
    </div>
  );
}

function Meta({ label, children }: { label: string; children: ReactNode }) {
  if (children === undefined || children === null || children === "") return null;
  return (
    <div className="min-w-0">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 truncate text-sm tabular-nums">{children}</div>
    </div>
  );
}

function Fold({ title, children, defaultOpen }: { title: string; children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(!!defaultOpen);
  return (
    <div className="rounded-2xl border">
      <button onClick={() => setOpen((o) => !o)} className="flex w-full items-center justify-between px-4 py-3 text-sm font-semibold">
        {title}
        <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform", open && "rotate-180")} />
      </button>
      {open && <div className="overflow-x-auto px-4 pb-4">{children}</div>}
    </div>
  );
}

export default function CronclawRunPage() {
  const { id } = useParams<{ id: string }>();
  const access = useCronclawAccess();
  const qc = useQueryClient();
  const { toast } = useToast();
  const scroller = useRef<HTMLDivElement>(null);
  const [steer, setSteer] = useState("");
  const [, tick] = useState(0);

  const q = useQuery({
    queryKey: ["cronclaw", "run", id],
    queryFn: () => cc<RunDetail>(`runs/${encodeURIComponent(id)}?window=all`),
    enabled: !!access.data?.allowed,
    staleTime: 0,
    // While live the stream carries the timeline; poll the header facts slowly.
    refetchInterval: (query) => (query.state.data?.live ? 5_000 : false),
  });
  const live = !!q.data?.live;

  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [live]);

  const abort = useMutation({
    mutationFn: () => cc(`runs/${encodeURIComponent(id)}/abort`, { method: "POST" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["cronclaw", "run", id] }),
    onError: (e) => toast({ title: e instanceof CronclawError && e.status === 409 ? "Run ended" : "Abort failed", variant: "destructive" }),
  });
  const sendSteer = useMutation({
    mutationFn: () => cc<{ queued: number }>(`runs/${encodeURIComponent(id)}/steer`, { method: "POST", json: { message: steer } }),
    onSuccess: () => {
      setSteer("");
      qc.invalidateQueries({ queryKey: ["cronclaw", "run", id] });
    },
    onError: (e) => toast({ title: e instanceof CronclawError && e.status === 409 ? "Run ended" : "Steer failed", variant: "destructive" }),
  });
  const [onDone] = useState(() => () => qc.invalidateQueries({ queryKey: ["cronclaw", "run", id] }));

  const d = q.data;
  const started = d ? d.run.startedAt ?? d.run.claimedAt : 0;

  return (
    <Shell
      back="/cronclaw"
      scrollRef={scroller}
      title={
        d ? (
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="truncate text-base font-semibold">{d.run.taskId}</span>
            <StatusPill lamp={d.run.lamp} />
          </div>
        ) : undefined
      }
      actions={
        live ? (
          <button
            disabled={abort.isPending}
            onClick={() => abort.mutate()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-red-500/40 px-2.5 text-sm text-red-600 transition-colors hover:bg-red-500/10 disabled:opacity-50 dark:text-red-400"
          >
            {abort.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Square className="h-3 w-3 fill-current" />}
            Abort
          </button>
        ) : null
      }
      footer={
        live ? (
          <div className="space-y-1.5">
            <Composer value={steer} onChange={setSteer} onSend={() => sendSteer.mutate()} sending={sendSteer.isPending} placeholder="Steer this run" />
            {d!.queued > 0 && <div className="px-2 text-xs text-muted-foreground">{d!.queued} waiting to be read</div>}
          </div>
        ) : undefined
      }
    >
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <ErrorState error={q.error} />
      ) : (
        <div className="space-y-6">
          <div className="space-y-3 px-1">
            {d!.run.summary && <p className="text-[15px] leading-relaxed">{d!.run.summary}</p>}
            {d!.run.error && (
              <p className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-300">{d!.run.error}</p>
            )}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
              <span title={when(started)}>{d!.run.triggerKind === "manual" ? "Started by hand" : "Scheduled"} {ago(started)}</span>
              {d!.run.branch && (
                <span className="inline-flex items-center gap-1 font-mono text-xs">
                  <GitBranch className="h-3.5 w-3.5" />
                  {d!.run.branch}
                </span>
              )}
              {d!.run.prUrl && (
                <a href={d!.run.prUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-foreground hover:underline">
                  Pull request
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-x-6 gap-y-4 rounded-2xl bg-muted/40 px-4 py-3 sm:grid-cols-4">
            <Meta label="Duration">{d!.run.endedAt ? duration(d!.run.endedAt - started) : duration(Date.now() - started)}</Meta>
            <Meta label="Cost">{d!.run.costUsd !== undefined ? `$${d!.run.costUsd.toFixed(2)}` : "None"}</Meta>
            <Meta label="Turns">{d!.run.turns ?? "None"}</Meta>
            <Meta label="Model">{d!.run.models || "None"}</Meta>
          </div>

          <div>
            <h2 className="mb-2 px-1 text-sm font-semibold">Timeline</h2>
            <div className="rounded-2xl border bg-muted/20 px-4 py-2">
              {live ? (
                <LiveTimeline
                  key={d!.run.id}
                  runId={d!.run.id}
                  initialHtml={d!.html.timeline}
                  from={d!.transcript ? d!.transcript.sourceSize : null}
                  onDone={onDone}
                  scroller={scroller}
                />
              ) : d!.html.timeline ? (
                <Html html={d!.html.timeline} className={TIMELINE} />
              ) : (
                <Empty>No transcript</Empty>
              )}
            </div>
          </div>

          {(d!.html.changes || d!.html.usage) && (
            <div className="space-y-3">
              {d!.html.changes && (
                <Fold title="Changes" defaultOpen>
                  <Html html={d!.html.changes} className="text-sm" />
                </Fold>
              )}
              {d!.html.usage && (
                <Fold title="Usage">
                  <Html html={d!.html.usage} className="text-sm" />
                </Fold>
              )}
            </div>
          )}
        </div>
      )}
    </Shell>
  );
}
