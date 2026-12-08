import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Clock, FolderGit2, Loader2, MessageSquare, Play } from "lucide-react";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import {
  ago, cc, duration, when, CronclawError,
  type Ask, type ConversationSummary, type Overview, type RunView, type TaskRow,
} from "@/lib/cronclaw";
import {
  Composer, Empty, ErrorState, LampDot, SectionTitle, Shell, Spinner, StatusPill, useAsks, useCronclawAccess,
} from "@/components/cronclaw/shared";

/** Re-render every few seconds so relative times and live durations move. */
export function useTick(ms = 5000) {
  const [, set] = useState(0);
  useEffect(() => {
    const t = setInterval(() => set((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
}

/* ---------- overview ---------- */

function Stat({ value, label, tone }: { value: string | number; label: string; tone?: "warn" }) {
  return (
    <div className="min-w-0">
      <div className={cn("text-2xl font-semibold tabular-nums tracking-tight sm:text-3xl", tone === "warn" && "text-red-600 dark:text-red-400")}>
        {value}
      </div>
      <div className="mt-0.5 text-sm text-muted-foreground">{label}</div>
    </div>
  );
}

function Activity({ series }: { series: Overview["series"] }) {
  const max = Math.max(1, ...series.map((d) => d.runs));
  return (
    <div className="flex h-16 items-end gap-[2px]" aria-label="Runs per day, last 90 days">
      {series.map((d) => {
        const h = d.runs ? Math.max(8, (d.runs / max) * 100) : 4;
        const failShare = d.runs ? (d.fail + d.other) / d.runs : 0;
        return (
          <div
            key={d.day}
            title={`${d.day}: ${d.pass} passed, ${d.fail} failed${d.other ? `, ${d.other} other` : ""}`}
            className="group flex flex-1 flex-col justify-end"
            style={{ height: "100%" }}
          >
            <div
              className={cn("flex w-full flex-col overflow-hidden rounded-[2px] transition-opacity group-hover:opacity-70", !d.runs && "bg-muted")}
              style={{ height: `${h}%` }}
            >
              {d.runs > 0 && (
                <>
                  <div className="bg-red-500/70" style={{ height: `${failShare * 100}%` }} />
                  <div className="flex-1 bg-primary/45" />
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function RunRow({ run }: { run: RunView }) {
  const started = run.startedAt ?? run.claimedAt;
  const live = !run.endedAt;
  return (
    <Link href={`/cronclaw/runs/${encodeURIComponent(run.id)}`}>
      <a className="group flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors hover:bg-muted/60">
        <LampDot lamp={run.lamp} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <span className="truncate text-sm font-medium">{run.taskId}</span>
            {run.triggerKind === "manual" && <span className="shrink-0 text-xs text-muted-foreground">manual</span>}
          </div>
          {(run.summary || run.error) && (
            <div className="truncate text-sm text-muted-foreground">{run.summary || run.error}</div>
          )}
        </div>
        <div className="shrink-0 text-right">
          <div className="text-sm tabular-nums text-muted-foreground" title={when(started)}>
            {live ? duration(Date.now() - started) : ago(run.endedAt)}
          </div>
          {!live && <div className="text-xs tabular-nums text-muted-foreground/70">{duration(run.endedAt! - started)}</div>}
        </div>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/40 transition-colors group-hover:text-muted-foreground" />
      </a>
    </Link>
  );
}

export function HealthBar({ pass, runs }: { pass: number; runs: number }) {
  const pct = runs ? Math.round((pass / runs) * 100) : 0;
  return (
    <div className="w-20" title={runs ? `${pass} of ${runs} passed this week` : "No runs this week"}>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
        {runs > 0 && (
          <div className={cn("h-full rounded-full", pct >= 90 ? "bg-emerald-500" : pct >= 60 ? "bg-amber-400" : "bg-red-500")} style={{ width: `${pct}%` }} />
        )}
      </div>
      <div className="mt-1 text-xs tabular-nums text-muted-foreground">{runs ? `${pass}/${runs}` : "None"}</div>
    </div>
  );
}

export function TaskRows({ rows }: { rows: TaskRow[] }) {
  const qc = useQueryClient();
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const run = useMutation({
    mutationFn: (id: string) => cc<{ runId: string }>(`tasks/${encodeURIComponent(id)}/run`, { method: "POST" }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["cronclaw", "overview"] });
      navigate(`/cronclaw/runs/${encodeURIComponent(r.runId)}`);
    },
    onError: (e) =>
      toast({
        title: e instanceof CronclawError && e.status === 409 ? "Already running" : "Run failed",
        description: e instanceof CronclawError && e.status === 409 ? undefined : e.message,
        variant: "destructive",
      }),
  });

  if (rows.length === 0) return <Empty>No tasks</Empty>;
  return (
    <div className="divide-y divide-border/60 rounded-2xl border">
      {rows.map((row) => {
        const busy = run.isPending && run.variables === row.task.id;
        return (
          <div key={row.task.id} className={cn("flex items-center gap-3 px-4 py-3", !row.task.enabled && "opacity-50")}>
            {row.latest ? <LampDot lamp={row.latest.lamp} /> : <span className="h-2 w-2 shrink-0 rounded-full border border-muted-foreground/40" />}
            <div className="min-w-0 flex-1">
              <Link href={`/cronclaw/tasks/${encodeURIComponent(row.task.id)}`}>
                <a className="block truncate text-sm font-medium hover:underline">{row.task.id}</a>
              </Link>
              <div className="truncate text-sm text-muted-foreground" title={`${row.task.cron} (${row.task.tz})`}>
                {row.task.enabled ? row.schedule : "Paused"}
              </div>
            </div>
            <div className="hidden shrink-0 text-right sm:block">
              {row.task.enabled && row.task.nextRun ? (
                <div className="inline-flex items-center gap-1 text-sm tabular-nums text-muted-foreground" title={when(row.task.nextRun)}>
                  <Clock className="h-3.5 w-3.5" />
                  {ago(row.task.nextRun)}
                </div>
              ) : null}
            </div>
            <div className="hidden shrink-0 md:block">
              <HealthBar pass={row.health.pass} runs={row.health.runs} />
            </div>
            <button
              disabled={run.isPending}
              onClick={() => run.mutate(row.task.id)}
              title="Run now"
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-sm transition-colors hover:bg-muted disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 fill-current" />}
              <span className="hidden sm:inline">Run</span>
            </button>
          </div>
        );
      })}
    </div>
  );
}

function Throttle({ throttle }: { throttle: unknown }) {
  if (!throttle) return null;
  return (
    <div className="mb-6 rounded-2xl border border-amber-400/40 bg-amber-400/10 px-4 py-3">
      <div className="text-sm font-medium text-amber-700 dark:text-amber-300">Throttled</div>
      <pre className="mt-1 whitespace-pre-wrap break-all text-xs text-muted-foreground">{JSON.stringify(throttle, null, 2)}</pre>
    </div>
  );
}

export default function CronclawPage() {
  useTick();
  const access = useCronclawAccess();
  const q = useQuery({
    queryKey: ["cronclaw", "overview"],
    queryFn: () => cc<Overview>("overview"),
    refetchInterval: 10_000,
    staleTime: 0,
    enabled: !!access.data?.allowed,
  });

  return (
    <Shell section="overview">
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <ErrorState error={q.error} />
      ) : (
        (() => {
          const o = q.data!;
          const week = o.stats.week;
          return (
            <>
              <Throttle throttle={o.throttle} />
              <div className="grid grid-cols-2 gap-x-6 gap-y-5 px-1 sm:grid-cols-4">
                <Stat value={`${week.pass}/${week.runs}`} label="Passed this week" />
                <Stat value={week.fail} label="Failed this week" tone={week.fail ? "warn" : undefined} />
                <Stat value={o.stats.running + o.stats.queued} label="Running now" />
                <Stat value={`${o.stats.enabled}/${o.stats.tasks}`} label="Tasks on" />
              </div>

              {o.series.length > 0 && (
                <div className="mt-6 px-1">
                  <Activity series={o.series} />
                  <div className="mt-1.5 flex justify-between text-xs text-muted-foreground">
                    <span>90 days ago</span>
                    <span>Today</span>
                  </div>
                </div>
              )}

              {o.active.length > 0 && (
                <>
                  <SectionTitle>Running</SectionTitle>
                  <div className="rounded-2xl border border-amber-400/40 bg-amber-400/5 p-1">
                    {o.active.map((r) => <RunRow key={r.id} run={r} />)}
                  </div>
                </>
              )}

              <SectionTitle>Tasks</SectionTitle>
              <TaskRows rows={o.tasks} />

              <SectionTitle>Recent runs</SectionTitle>
              {o.recent.length === 0 ? <Empty>No runs</Empty> : <div className="-mx-1">{o.recent.map((r) => <RunRow key={r.id} run={r} />)}</div>}
            </>
          );
        })()
      )}
    </Shell>
  );
}

/* ---------- chat list ---------- */

function originLabel(origin: string | null): string | null {
  if (!origin) return null;
  const kind = origin.split(":")[0];
  return kind.charAt(0).toUpperCase() + kind.slice(1);
}

export function CronclawChatListPage() {
  useTick(15000);
  const access = useCronclawAccess();
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const [text, setText] = useState("");
  const [repo, setRepo] = useState("");
  const q = useQuery({
    queryKey: ["cronclaw", "chat"],
    queryFn: () => cc<{ conversations: ConversationSummary[] }>("chat"),
    refetchInterval: 10_000,
    staleTime: 0,
    enabled: !!access.data?.allowed,
  });
  const create = useMutation({
    mutationFn: () => cc<{ id: string }>("chat", { method: "POST", json: repo.trim() ? { text, repo: repo.trim() } : { text } }),
    onSuccess: (r) => navigate(`/cronclaw/chat/${encodeURIComponent(r.id)}`),
    onError: (e) => toast({ title: e instanceof CronclawError && e.offline ? "Offline" : "Send failed", variant: "destructive" }),
  });

  return (
    <Shell section="chat">
      <div className="space-y-2">
        <Composer
          value={text}
          onChange={setText}
          onSend={() => create.mutate()}
          sending={create.isPending}
          placeholder="Start a thread with Gorbachev"
        />
        <div className="flex items-center gap-2 px-2">
          <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <Input
            value={repo}
            onChange={(e) => setRepo(e.target.value)}
            placeholder="Repo, or leave blank for a new one"
            className="h-7 border-0 bg-transparent px-0 text-xs shadow-none focus-visible:ring-0 focus-visible:ring-offset-0"
          />
        </div>
      </div>

      <SectionTitle>Threads</SectionTitle>
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <ErrorState error={q.error} />
      ) : q.data!.conversations.length === 0 ? (
        <Empty>No threads</Empty>
      ) : (
        <div className="-mx-1">
          {q.data!.conversations.map((c) => (
            <Link key={c.id} href={`/cronclaw/chat/${encodeURIComponent(c.id)}`}>
              <a className="group flex items-start gap-3 rounded-xl px-3 py-3 transition-colors hover:bg-muted/60">
                <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted">
                  {c.working ? <Loader2 className="h-4 w-4 animate-spin text-primary" /> : <MessageSquare className="h-4 w-4 text-muted-foreground" />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">{c.title || "Untitled"}</span>
                    {originLabel(c.origin) && (
                      <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{originLabel(c.origin)}</span>
                    )}
                  </div>
                  {c.last && <div className="mt-0.5 line-clamp-1 text-sm text-muted-foreground">{c.last.text}</div>}
                  {c.repo && <div className="mt-1 truncate font-mono text-xs text-muted-foreground/80">{c.repo}</div>}
                </div>
                <div className="shrink-0 text-xs text-muted-foreground" title={when(c.updatedAt)}>{ago(c.updatedAt)}</div>
              </a>
            </Link>
          ))}
        </div>
      )}
    </Shell>
  );
}

/* ---------- asks ---------- */

function AskCard({ ask }: { ask: Ask }) {
  useTick(30000);
  const qc = useQueryClient();
  const { toast } = useToast();
  const [text, setText] = useState("");
  const answer = useMutation({
    mutationFn: () => cc<{ id: number; answer: string }>(`asks/${ask.id}/answer`, { method: "POST", json: { text } }),
    onSuccess: () => {
      toast({ title: "Answered" });
      qc.invalidateQueries({ queryKey: ["cronclaw", "asks"] });
    },
    onError: (e) => {
      const gone = e instanceof CronclawError && (e.status === 409 || e.status === 404);
      toast({ title: gone ? "Already closed" : e instanceof CronclawError && e.offline ? "Offline" : "Answer failed", variant: "destructive" });
      if (gone) qc.invalidateQueries({ queryKey: ["cronclaw", "asks"] });
    },
  });
  const soon = ask.expiresAt - Date.now() < 3600_000;

  return (
    <div className="rounded-2xl border bg-muted/30 p-4">
      <p className="whitespace-pre-wrap text-[15px] leading-relaxed">{ask.question}</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className={cn("inline-flex items-center gap-1", soon && "text-red-600 dark:text-red-400")} title={when(ask.expiresAt)}>
          <Clock className="h-3 w-3" />
          Expires {ago(ask.expiresAt)}
        </span>
        {ask.conversation && (
          <Link href={`/cronclaw/chat/${encodeURIComponent(ask.conversation)}`}>
            <a className="inline-flex items-center gap-1 hover:text-foreground">
              <MessageSquare className="h-3 w-3" />
              {ask.conversationTitle || "Thread"}
            </a>
          </Link>
        )}
        {ask.runId && (
          <Link href={`/cronclaw/runs/${encodeURIComponent(ask.runId)}`}>
            <a className="inline-flex items-center gap-1 hover:text-foreground">
              <Play className="h-3 w-3" />
              Run
            </a>
          </Link>
        )}
      </div>
      <div className="mt-3">
        <Composer value={text} onChange={setText} onSend={() => answer.mutate()} sending={answer.isPending} placeholder="Answer" />
      </div>
    </div>
  );
}

export function CronclawAsksPage() {
  const access = useCronclawAccess();
  const q = useAsks(!!access.data?.allowed);
  return (
    <Shell section="asks">
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <ErrorState error={q.error} />
      ) : q.data!.asks.length === 0 ? (
        <Empty>No asks</Empty>
      ) : (
        <div className="space-y-3">{q.data!.asks.map((a) => <AskCard key={a.id} ask={a} />)}</div>
      )}
    </Shell>
  );
}
