import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Loader2, Square } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { cc, duration, when, CronclawError, type RunDetail } from "@/lib/cronclaw";
import { Empty, ErrorState, Html, LampLabel, PageShell, useCronclawAccess } from "@/components/cronclaw/shared";

/**
 * Live timeline. Cronclaw's stream replays the timeline from the start and then
 * follows it, so while a run is live we render only what the stream sends.
 */
function LiveTimeline({ runId, onDone }: { runId: string; onDone: () => void }) {
  const [entries, setEntries] = useState<string[]>([]);
  const [state, setState] = useState<"connecting" | "open" | "lost">("connecting");
  const bottom = useRef<HTMLDivElement>(null);
  const follow = useRef(true);

  useEffect(() => {
    const es = new EventSource(`/api/cronclaw/runs/${encodeURIComponent(runId)}/stream`);
    es.onopen = () => setState("open");
    es.addEventListener("entry", (e) => setEntries((prev) => [...prev, (e as MessageEvent).data]));
    es.addEventListener("done", () => {
      es.close();
      onDone();
    });
    // EventSource reconnects on its own and resumes via Last-Event-ID.
    es.onerror = () => setState(es.readyState === EventSource.CLOSED ? "lost" : "connecting");
    return () => es.close();
  }, [runId, onDone]);

  useEffect(() => {
    if (follow.current) bottom.current?.scrollIntoView({ block: "end" });
  }, [entries]);

  useEffect(() => {
    const onScroll = () => {
      follow.current = window.innerHeight + window.scrollY >= document.body.scrollHeight - 120;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <div>
      {state !== "open" && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground mb-2">
          {state === "connecting" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
          {state === "connecting" ? "Connecting" : "Offline"}
        </div>
      )}
      {entries.length === 0 && state === "open" ? <Empty>No output</Empty> : null}
      {entries.map((html, i) => <Html key={i} html={html} />)}
      <div ref={bottom} />
    </div>
  );
}

function Steer({ runId, queued }: { runId: string; queued: number }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [text, setText] = useState("");
  const steer = useMutation({
    mutationFn: () => cc<{ queued: number }>(`runs/${encodeURIComponent(runId)}/steer`, { method: "POST", json: { message: text } }),
    onSuccess: () => {
      setText("");
      qc.invalidateQueries({ queryKey: ["cronclaw", "run", runId] });
    },
    onError: (e) =>
      toast({ title: e instanceof CronclawError && e.status === 409 ? "Run ended" : "Steer failed", variant: "destructive" }),
  });
  return (
    <div className="flex gap-2">
      <Textarea
        placeholder="Steer"
        rows={2}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && text.trim()) steer.mutate();
        }}
      />
      <div className="flex flex-col items-end justify-end gap-1">
        {queued > 0 && <Badge variant="secondary">{queued} queued</Badge>}
        <Button disabled={!text.trim() || steer.isPending} onClick={() => steer.mutate()}>
          {steer.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Send"}
        </Button>
      </div>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  if (children === undefined || children === null || children === "") return null;
  return (
    <div className="flex justify-between gap-4 py-1.5 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right min-w-0 truncate">{children}</span>
    </div>
  );
}

export default function CronclawRunPage() {
  const { id } = useParams<{ id: string }>();
  const access = useCronclawAccess();
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useQuery({
    queryKey: ["cronclaw", "run", id],
    queryFn: () => cc<RunDetail>(`runs/${encodeURIComponent(id)}?window=all`),
    enabled: !!access.data?.allowed,
    staleTime: 0,
    // While live the stream carries the timeline; poll the header facts slowly.
    refetchInterval: (query) => (query.state.data?.live ? 5_000 : false),
  });
  const abort = useMutation({
    mutationFn: () => cc(`runs/${encodeURIComponent(id)}/abort`, { method: "POST" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["cronclaw", "run", id] }),
    onError: (e) =>
      toast({ title: e instanceof CronclawError && e.status === 409 ? "Run ended" : "Abort failed", variant: "destructive" }),
  });
  const [onDone] = useState(() => () => qc.invalidateQueries({ queryKey: ["cronclaw", "run", id] }));

  if (!access.isLoading && !access.data?.allowed) return <PageShell title="Run" back="/cronclaw"><Empty>Not allowed</Empty></PageShell>;
  if (q.isLoading || access.isLoading) return <PageShell title="Run" back="/cronclaw"><Skeleton className="h-64 w-full" /></PageShell>;
  if (q.error) return <PageShell title="Run" back="/cronclaw"><ErrorState error={q.error} /></PageShell>;

  const { run, live, queued, html } = q.data!;
  const started = run.startedAt ?? run.claimedAt;

  return (
    <PageShell
      title={run.taskId}
      back="/cronclaw"
      actions={
        live ? (
          <Button variant="destructive" size="sm" className="gap-1.5" disabled={abort.isPending} onClick={() => abort.mutate()}>
            {abort.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Square className="h-3.5 w-3.5" />}
            Abort
          </Button>
        ) : null
      }
    >
      <Card>
        <CardContent className="pt-6 space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <LampLabel lamp={run.lamp} />
            <Badge variant="outline">{run.triggerKind}</Badge>
            {run.prUrl && (
              <a href={run.prUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm underline underline-offset-2">
                Pull request <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
          {run.summary && <p className="text-sm whitespace-pre-wrap">{run.summary}</p>}
          {run.error && <p className="text-sm text-destructive whitespace-pre-wrap">{run.error}</p>}
          <div className="divide-y">
            <Fact label="Started">{when(started)}</Fact>
            <Fact label="Duration">{run.endedAt ? duration(run.endedAt - started) : live ? duration(Date.now() - started) : ""}</Fact>
            <Fact label="Branch">{run.branch}</Fact>
            <Fact label="Model">{run.models}</Fact>
            <Fact label="Turns">{run.turns}</Fact>
            <Fact label="Cost">{run.costUsd !== undefined ? `$${run.costUsd.toFixed(2)}` : ""}</Fact>
            <Fact label="Run">
              <Link href={`/cronclaw/runs/${encodeURIComponent(run.id)}`}><a className="font-mono text-xs">{run.id}</a></Link>
            </Fact>
          </div>
        </CardContent>
      </Card>

      {live && (
        <Card>
          <CardContent className="pt-6">
            <Steer runId={run.id} queued={queued} />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Timeline</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {live ? (
            <LiveTimeline runId={run.id} onDone={onDone} />
          ) : html.timeline ? (
            <Html html={html.timeline} />
          ) : (
            <Empty>No transcript</Empty>
          )}
        </CardContent>
      </Card>

      {html.changes && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Changes</CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto"><Html html={html.changes} /></CardContent>
        </Card>
      )}

      {html.usage && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Usage</CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto"><Html html={html.usage} /></CardContent>
        </Card>
      )}
    </PageShell>
  );
}
