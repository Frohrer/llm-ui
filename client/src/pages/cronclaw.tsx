import { useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, MessageSquare, Play, Plus } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import {
  ago, cc, duration, when, CronclawError,
  type Ask, type ConversationSummary, type Overview, type RunView, type TaskRow,
} from "@/lib/cronclaw";
import { Empty, ErrorState, LampDot, LampLabel, PageShell, useCronclawAccess } from "@/components/cronclaw/shared";

function Loading() {
  return (
    <div className="space-y-2">
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-12 w-full" />
    </div>
  );
}

function Throttle({ throttle }: { throttle: unknown }) {
  if (!throttle) return null;
  return (
    <Card className="border-amber-500/50">
      <CardHeader className="py-3">
        <CardTitle className="text-sm">Throttled</CardTitle>
      </CardHeader>
      <CardContent className="pt-0">
        <pre className="text-xs whitespace-pre-wrap break-all text-muted-foreground">{JSON.stringify(throttle, null, 2)}</pre>
      </CardContent>
    </Card>
  );
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="rounded-lg border p-3">
      <div className="text-2xl font-semibold tabular-nums">{value}</div>
      <div className="text-sm text-muted-foreground">{label}</div>
    </div>
  );
}

function RunRow({ run }: { run: RunView }) {
  const started = run.startedAt ?? run.claimedAt;
  return (
    <li>
      <Link href={`/cronclaw/runs/${encodeURIComponent(run.id)}`}>
        <a className="flex items-center gap-3 py-2.5 px-1 rounded-md hover:bg-accent/50">
          <LampDot lamp={run.lamp} />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium truncate">{run.taskId}</div>
            {run.summary && <div className="text-sm text-muted-foreground truncate">{run.summary}</div>}
          </div>
          <div className="text-right shrink-0">
            <div className="text-sm">{run.lamp.word}</div>
            <div className="text-xs text-muted-foreground" title={when(started)}>
              {run.endedAt ? duration(run.endedAt - started) : ago(started)}
            </div>
          </div>
        </a>
      </Link>
    </li>
  );
}

function TaskList({ rows }: { rows: TaskRow[] }) {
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
    <ul className="divide-y">
      {rows.map((row) => (
        <li key={row.task.id} className="flex items-center gap-3 py-2.5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium truncate">{row.task.id}</span>
              {!row.task.enabled && <Badge variant="outline">Paused</Badge>}
            </div>
            <div className="text-sm text-muted-foreground truncate" title={`${row.task.cron} ${row.task.tz}`}>
              {row.schedule}
            </div>
          </div>
          <div className="hidden sm:block text-right shrink-0 w-28">
            {row.latest ? <LampLabel lamp={row.latest.lamp} /> : <span className="text-sm text-muted-foreground">Never run</span>}
            <div className="text-xs text-muted-foreground" title={when(row.task.nextRun)}>
              {row.task.nextRun ? `Next ${ago(row.task.nextRun)}` : ""}
            </div>
          </div>
          <div className="hidden md:block text-right text-sm tabular-nums w-16 shrink-0" title="Pass / runs this week">
            {row.health.pass}/{row.health.runs}
          </div>
          <Button
            size="sm"
            variant="outline"
            className="gap-1.5 shrink-0"
            disabled={run.isPending}
            onClick={() => run.mutate(row.task.id)}
          >
            {run.isPending && run.variables === row.task.id ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            Run now
          </Button>
        </li>
      ))}
    </ul>
  );
}

function OverviewTab() {
  const q = useQuery({
    queryKey: ["cronclaw", "overview"],
    queryFn: () => cc<Overview>("overview"),
    refetchInterval: 10_000,
    staleTime: 0,
  });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} />;
  const o = q.data!;
  const week = o.stats.week;
  return (
    <div className="space-y-6">
      <Throttle throttle={o.throttle} />
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Stat label="Tasks" value={`${o.stats.enabled}/${o.stats.tasks}`} />
        <Stat label="Running" value={o.stats.running} />
        <Stat label="Queued" value={o.stats.queued} />
        <Stat label="Passed this week" value={`${week.pass}/${week.runs}`} />
      </div>

      {o.active.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Active</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y">{o.active.map((r) => <RunRow key={r.id} run={r} />)}</ul>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Tasks</CardTitle>
        </CardHeader>
        <CardContent>
          <TaskList rows={o.tasks} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Recent runs</CardTitle>
        </CardHeader>
        <CardContent>
          {o.recent.length === 0 ? <Empty>No runs</Empty> : <ul className="divide-y">{o.recent.map((r) => <RunRow key={r.id} run={r} />)}</ul>}
        </CardContent>
      </Card>
    </div>
  );
}

function originLabel(origin: string | null): string | null {
  if (!origin) return null;
  return origin.split(":")[0];
}

function ChatTab() {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const [composing, setComposing] = useState(false);
  const [text, setText] = useState("");
  const [repo, setRepo] = useState("");
  const q = useQuery({
    queryKey: ["cronclaw", "chat"],
    queryFn: () => cc<{ conversations: ConversationSummary[] }>("chat"),
    refetchInterval: 10_000,
    staleTime: 0,
  });
  const create = useMutation({
    mutationFn: () => cc<{ id: string }>("chat", { method: "POST", json: repo.trim() ? { text, repo: repo.trim() } : { text } }),
    onSuccess: (r) => navigate(`/cronclaw/chat/${encodeURIComponent(r.id)}`),
    onError: (e) => toast({ title: "Send failed", description: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-4">
      {composing ? (
        <Card>
          <CardContent className="pt-6 space-y-3">
            <Textarea
              autoFocus
              placeholder="Message Gorbachev"
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={4}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && text.trim()) create.mutate();
              }}
            />
            <div className="flex flex-col sm:flex-row gap-2">
              <Input placeholder="Repo (blank for new)" value={repo} onChange={(e) => setRepo(e.target.value)} className="sm:max-w-xs" />
              <div className="flex gap-2 sm:ml-auto">
                <Button variant="ghost" onClick={() => setComposing(false)}>Cancel</Button>
                <Button disabled={!text.trim() || create.isPending} onClick={() => create.mutate()} className="gap-1.5">
                  {create.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
                  Send
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      ) : (
        <Button className="gap-1.5" onClick={() => setComposing(true)}>
          <Plus className="h-4 w-4" />
          New thread
        </Button>
      )}

      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <ErrorState error={q.error} />
      ) : q.data!.conversations.length === 0 ? (
        <Empty>No threads</Empty>
      ) : (
        <ul className="divide-y rounded-lg border">
          {q.data!.conversations.map((c) => (
            <li key={c.id}>
              <Link href={`/cronclaw/chat/${encodeURIComponent(c.id)}`}>
                <a className="flex items-start gap-3 p-3 hover:bg-accent/50">
                  <MessageSquare className="h-4 w-4 mt-0.5 text-muted-foreground shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium truncate">{c.title || "Untitled"}</span>
                      {c.working && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground shrink-0" />}
                      {originLabel(c.origin) && <Badge variant="outline" className="shrink-0">{originLabel(c.origin)}</Badge>}
                    </div>
                    {c.last && <div className="text-sm text-muted-foreground truncate">{c.last.text}</div>}
                  </div>
                  <div className="text-xs text-muted-foreground shrink-0" title={when(c.updatedAt)}>{ago(c.updatedAt)}</div>
                </a>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AskItem({ ask }: { ask: Ask }) {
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
      toast({ title: gone ? "Already closed" : "Answer failed", description: gone ? undefined : e.message, variant: "destructive" });
      if (gone) qc.invalidateQueries({ queryKey: ["cronclaw", "asks"] });
    },
  });
  return (
    <Card>
      <CardContent className="pt-6 space-y-3">
        <p className="text-sm whitespace-pre-wrap">{ask.question}</p>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {ask.conversation && (
            <Link href={`/cronclaw/chat/${encodeURIComponent(ask.conversation)}`}>
              <a className="underline underline-offset-2">{ask.conversationTitle || "Thread"}</a>
            </Link>
          )}
          {ask.runId && (
            <Link href={`/cronclaw/runs/${encodeURIComponent(ask.runId)}`}>
              <a className="underline underline-offset-2">Run</a>
            </Link>
          )}
          <span title={when(ask.expiresAt)}>Expires {ago(ask.expiresAt)}</span>
        </div>
        <div className="flex gap-2">
          <Textarea
            placeholder="Answer"
            value={text}
            rows={2}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && text.trim()) answer.mutate();
            }}
          />
          <Button className="self-end" disabled={!text.trim() || answer.isPending} onClick={() => answer.mutate()}>
            {answer.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Answer"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function AsksTab() {
  const q = useQuery({
    queryKey: ["cronclaw", "asks"],
    queryFn: () => cc<{ asks: Ask[] }>("asks"),
    refetchInterval: 10_000,
    staleTime: 0,
  });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} />;
  if (q.data!.asks.length === 0) return <Empty>No asks</Empty>;
  return <div className="space-y-3">{q.data!.asks.map((a) => <AskItem key={a.id} ask={a} />)}</div>;
}

const TABS = ["overview", "chat", "asks"] as const;
type Tab = (typeof TABS)[number];

export default function CronclawPage() {
  const access = useCronclawAccess();
  const search = useSearch();
  const [, navigate] = useLocation();
  const fromUrl = new URLSearchParams(search).get("tab") as Tab | null;
  const tab: Tab = fromUrl && TABS.includes(fromUrl) ? fromUrl : "overview";
  const asks = useQuery({
    queryKey: ["cronclaw", "asks"],
    queryFn: () => cc<{ asks: Ask[] }>("asks"),
    refetchInterval: 10_000,
    staleTime: 0,
    enabled: !!access.data?.allowed,
  });
  const askCount = asks.data?.asks.length ?? 0;

  if (access.isLoading) return <PageShell title="Cronclaw"><Loading /></PageShell>;
  if (!access.data?.allowed) return <PageShell title="Cronclaw"><Empty>Not allowed</Empty></PageShell>;

  return (
    <PageShell title="Cronclaw">
      <Tabs value={tab} onValueChange={(v) => navigate(v === "overview" ? "/cronclaw" : `/cronclaw?tab=${v}`)}>
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="chat">Chat</TabsTrigger>
          <TabsTrigger value="asks" className="gap-1.5">
            Asks
            {askCount > 0 && <Badge className="h-5 px-1.5">{askCount}</Badge>}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className="mt-4"><OverviewTab /></TabsContent>
        <TabsContent value="chat" className="mt-4"><ChatTab /></TabsContent>
        <TabsContent value="asks" className="mt-4"><AsksTab /></TabsContent>
      </Tabs>
    </PageShell>
  );
}
