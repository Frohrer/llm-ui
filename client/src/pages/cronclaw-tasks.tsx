import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pause, Pencil, Play, Plus, Trash2 } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  cc, CronclawError, ago, durLong, when,
  type RunsPage, type Task, type TaskDetail, type TaskRow,
} from "@/lib/cronclaw";
import {
  Btn, Card, ConfirmBtn, Empty, ErrorState, Field, FormError, SchedulePicker, SectionTitle, Shell, Spinner,
  StatusPill, Toggle, inputClass, useCronclawAccess, useMe,
} from "@/components/cronclaw/shared";
import { RunRow, TaskRows } from "./cronclaw";

const enc = encodeURIComponent;

function browserTz(fallback = "UTC") {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || fallback;
  } catch {
    return fallback;
  }
}

/* ---------- list + create ---------- */

function NewTask({ onCancel }: { onCancel: () => void }) {
  const me = useMe();
  const qc = useQueryClient();
  const [, navigate] = useLocation();
  const [prompt, setPrompt] = useState("");
  const [sched, setSched] = useState({ cron: "0 9 * * *", tz: browserTz() });
  const [id, setId] = useState("");
  const [repo, setRepo] = useState("");
  const [pr, setPr] = useState(true);
  const create = useMutation({
    mutationFn: () =>
      cc<{ id: string; schedule: string }>("tasks", {
        method: "POST",
        json: { prompt, cron: sched.cron, tz: sched.tz, id, repo, pr },
      }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["cronclaw"] });
      navigate(`/cronclaw/tasks/${enc(r.id)}`);
    },
  });
  const canCreateRepo = me.data?.canCreateRepo ?? true;

  return (
    <Card title="New task">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <Textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="What should he do?"
          rows={4}
          required
          autoFocus
          className="rounded-xl"
        />
        <SchedulePicker cron={sched.cron} tz={sched.tz} onChange={setSched} />
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_2fr]">
          <input
            value={id}
            onChange={(e) => setId(e.target.value)}
            pattern="[a-z0-9][a-z0-9-]*"
            spellCheck={false}
            placeholder="Name (optional)"
            className={cn(inputClass, "font-mono")}
          />
          <input
            value={repo}
            onChange={(e) => setRepo(e.target.value)}
            spellCheck={false}
            required={!canCreateRepo}
            placeholder={canCreateRepo ? "Repo (blank for new)" : "Repo"}
            className={cn(inputClass, "font-mono")}
          />
        </div>
        <FormError error={create.error} />
        <div className="flex items-center justify-between gap-2">
          <Toggle checked={pr} onChange={setPr} label="Open a PR" />
          <div className="flex gap-2">
            <Btn variant="ghost" onClick={onCancel}>Cancel</Btn>
            <Btn variant="primary" type="submit" busy={create.isPending}>Schedule</Btn>
          </div>
        </div>
      </form>
    </Card>
  );
}

export function CronclawTasksPage() {
  const allowed = useCronclawAccess().data?.allowed;
  const [creating, setCreating] = useState(false);
  const q = useQuery({
    queryKey: ["cronclaw", "tasks"],
    queryFn: () => cc<{ tasks: TaskRow[] }>("tasks"),
    refetchInterval: 15_000,
    enabled: !!allowed,
  });
  return (
    <Shell
      section="tasks"
      actions={
        !creating && (
          <Btn variant="primary" onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" />
            New
          </Btn>
        )
      }
    >
      <div className="space-y-6">
        {creating && <NewTask onCancel={() => setCreating(false)} />}
        {q.isPending ? <Spinner /> : q.error ? <ErrorState error={q.error} /> : <TaskRows rows={q.data.tasks} />}
      </div>
    </Shell>
  );
}

/* ---------- detail ---------- */

function KV({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[minmax(0,7rem)_1fr] gap-x-4 gap-y-2.5 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="min-w-0 break-words">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

const Code = ({ children }: { children: ReactNode }) => (
  <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.8125rem]">{children}</code>
);

function HistoryStrip({ runs }: { runs: TaskDetail["runs"] }) {
  const items = runs.slice(0, 40).reverse();
  if (!items.length) return <Empty>No runs</Empty>;
  return (
    <div className="flex h-8 items-end gap-[3px]">
      {items.map((r) => (
        <Link key={r.id} href={`/cronclaw/runs/${enc(r.id)}`}>
          <a title={`${r.lamp.word} ${when(r.startedAt ?? r.claimedAt)}`} className="group flex h-full w-2.5 items-end">
            <span
              className={cn(
                "block w-full rounded-sm transition-opacity group-hover:opacity-70",
                r.lamp.tone === "green" ? "h-full bg-emerald-500" : r.lamp.tone === "red" ? "h-full bg-red-500" : r.lamp.tone === "yellow" ? "h-2/3 bg-amber-400" : "h-1/3 bg-muted-foreground/30",
              )}
            />
          </a>
        </Link>
      ))}
    </div>
  );
}

export function CronclawTaskPage({ id }: { id: string }) {
  const allowed = useCronclawAccess().data?.allowed;
  const qc = useQueryClient();
  const [, navigate] = useLocation();
  const q = useQuery({
    queryKey: ["cronclaw", "task", id],
    queryFn: () => cc<TaskDetail>(`tasks/${enc(id)}`),
    refetchInterval: 10_000,
    enabled: !!allowed,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["cronclaw"] });
  const run = useMutation({
    mutationFn: () => cc<{ runId: string }>(`tasks/${enc(id)}/run`, { method: "POST", json: {} }),
    onSuccess: (r) => {
      refresh();
      navigate(`/cronclaw/runs/${enc(r.runId)}`);
    },
  });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => cc(`tasks/${enc(id)}`, { method: "PATCH", json: { enabled } }),
    onSuccess: refresh,
  });
  const del = useMutation({
    mutationFn: () => cc(`tasks/${enc(id)}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.removeQueries({ queryKey: ["cronclaw", "task", id] });
      refresh();
      navigate("/cronclaw/tasks");
    },
  });

  const d = q.data;
  const t = d?.task;
  const latest = d?.runs[0];

  return (
    <Shell
      section="tasks"
      back="/cronclaw/tasks"
      title={
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-base font-semibold">{id}</span>
          {latest && <StatusPill lamp={latest.lamp} />}
        </div>
      }
    >
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        q.error instanceof CronclawError && q.error.status === 404 ? <Empty>No task</Empty> : <ErrorState error={q.error} />
      ) : (
        t &&
        d && (
          <div className="space-y-6">
            <div className="flex flex-wrap gap-2">
              <Btn variant="primary" busy={run.isPending} onClick={() => run.mutate()}>
                <Play className="h-3.5 w-3.5 fill-current" />
                Run now
              </Btn>
              <Btn busy={toggle.isPending} onClick={() => toggle.mutate(!t.enabled)}>
                {t.enabled ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                {t.enabled ? "Disable" : "Enable"}
              </Btn>
              <Link href={`/cronclaw/tasks/${enc(id)}/edit`}>
                <a className="inline-flex h-9 items-center gap-1.5 rounded-xl border px-3 text-sm font-medium transition-colors hover:bg-muted">
                  <Pencil className="h-3.5 w-3.5" />
                  Edit
                </a>
              </Link>
              <div className="flex-1" />
              <ConfirmBtn title={`Delete ${t.id}?`} busy={del.isPending} onConfirm={() => del.mutate()}>
                <Trash2 className="h-3.5 w-3.5" />
                Delete
              </ConfirmBtn>
            </div>
            <FormError error={run.error || toggle.error || del.error} />

            <Card title="History">
              <HistoryStrip runs={d.runs} />
            </Card>

            <Card title="Settings">
              <KV
                rows={[
                  ["Schedule", <><Code>{t.cron}</Code> <span className="text-muted-foreground">{t.tz}</span><div className="text-muted-foreground">{d.schedule}</div></>],
                  ["Next run", !t.enabled ? <span className="text-muted-foreground">Paused</span> : t.nextRun ? <span title={when(t.nextRun)}>{when(t.nextRun)} <span className="text-muted-foreground">({ago(t.nextRun)})</span></span> : <span className="text-muted-foreground">Not scheduled</span>],
                  ["Repo", <Code>{t.repo}</Code>],
                  ["Base", <><Code>{t.baseRef}</Code> on <Code>{t.remote}</Code></>],
                  ["Prompt", t.promptPath ? <><Code>{t.promptPath}</Code> <span className="text-muted-foreground">at {t.baseRef}</span></> : <div className="whitespace-pre-wrap font-mono text-[0.8125rem]">{t.prompt}</div>],
                  ["If not done", t.onFail === "draft" ? "Draft PR" : "Discard"],
                  ["PR", t.pr ? "Yes" : "No"],
                  ["Model", t.model || "Default"],
                  ["Limits", `${durLong(t.timeoutMs)}, ${t.maxCostUsd ? `$${t.maxCostUsd}` : "uncapped"}, jitter ${t.jitterSec}s`],
                  ["Last 7 days", d.health.runs ? `${d.health.pass} done, ${d.health.fail} not done, ${d.health.cancelled} cancelled, ${durLong(d.timeMs)} agent time` : <span className="text-muted-foreground">No runs</span>],
                ]}
              />
            </Card>

            <div>
              <SectionTitle
                right={
                  <Link href={`/cronclaw/runs?task=${enc(id)}`}>
                    <a className="text-sm text-muted-foreground hover:text-foreground">All runs</a>
                  </Link>
                }
              >
                Runs
              </SectionTitle>
              {d.runs.length ? (
                <div className="-mx-3">{d.runs.slice(0, 20).map((r) => <RunRow key={r.id} run={r} />)}</div>
              ) : (
                <Empty>No runs</Empty>
              )}
            </div>
          </div>
        )
      )}
    </Shell>
  );
}

/* ---------- edit ---------- */

function EditForm({ task }: { task: Task }) {
  const qc = useQueryClient();
  const [, navigate] = useLocation();
  const [f, setF] = useState(() => ({
    prompt: task.prompt ?? "",
    promptPath: task.promptPath ?? "",
    cron: task.cron,
    tz: task.tz,
    repo: task.repo,
    baseRef: task.baseRef,
    remote: task.remote,
    pr: task.pr,
    onFail: task.onFail,
    model: task.model ?? "",
    timeoutMin: String(Math.round(task.timeoutMs / 60000)),
    maxCostUsd: task.maxCostUsd ? String(task.maxCostUsd) : "",
    jitterSec: String(task.jitterSec),
  }));
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((p) => ({ ...p, [k]: v }));
  const save = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = {
        prompt: f.promptPath ? "" : f.prompt,
        promptPath: f.promptPath,
        cron: f.cron,
        tz: f.tz,
        baseRef: f.baseRef,
        remote: f.remote,
        pr: f.pr,
        onFail: f.onFail,
        model: f.model,
        timeoutMs: Math.round(Number(f.timeoutMin) * 60000),
        maxCostUsd: f.maxCostUsd === "" ? 0 : Number(f.maxCostUsd),
        jitterSec: Number(f.jitterSec),
      };
      if (f.repo !== task.repo) body.repo = f.repo;
      return cc(`tasks/${enc(task.id)}`, { method: "PATCH", json: body });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["cronclaw"] });
      navigate(`/cronclaw/tasks/${enc(task.id)}`);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  const mono = cn(inputClass, "font-mono");

  return (
    <form className="space-y-6" onSubmit={submit}>
      <Card title="Prompt">
        <div className="space-y-3">
          <Textarea
            value={f.prompt}
            onChange={(e) => set("prompt", e.target.value)}
            rows={10}
            disabled={!!f.promptPath}
            className="rounded-xl font-mono text-[0.8125rem]"
          />
          <Field label="Or read from a file in the repo">
            <input value={f.promptPath} onChange={(e) => set("promptPath", e.target.value)} spellCheck={false} placeholder="prompts/weekly.md" className={mono} />
          </Field>
        </div>
      </Card>
      <Card title="Schedule">
        <SchedulePicker cron={f.cron} tz={f.tz} onChange={(v) => setF((p) => ({ ...p, ...v }))} />
      </Card>
      <Card title="Repo">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[2fr_1fr_1fr]">
          <Field label="Path">
            <input value={f.repo} onChange={(e) => set("repo", e.target.value)} spellCheck={false} required className={mono} />
          </Field>
          <Field label="Base">
            <input value={f.baseRef} onChange={(e) => set("baseRef", e.target.value)} spellCheck={false} required className={mono} />
          </Field>
          <Field label="Remote">
            <input value={f.remote} onChange={(e) => set("remote", e.target.value)} spellCheck={false} required className={mono} />
          </Field>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3">
          <Toggle checked={f.pr} onChange={(v) => set("pr", v)} label="Open a PR" />
          <label className="inline-flex items-center gap-2 text-sm">
            If not done
            <select value={f.onFail} onChange={(e) => set("onFail", e.target.value as Task["onFail"])} className={cn(inputClass, "w-auto")}>
              <option value="draft">Draft PR</option>
              <option value="discard">Discard</option>
            </select>
          </label>
        </div>
      </Card>
      <Card title="Limits">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Field label="Model">
            <input value={f.model} onChange={(e) => set("model", e.target.value)} spellCheck={false} placeholder="Default" className={mono} />
          </Field>
          <Field label="Timeout (min)">
            <input type="number" min={1} value={f.timeoutMin} onChange={(e) => set("timeoutMin", e.target.value)} required className={inputClass} />
          </Field>
          <Field label="Cost cap ($)">
            <input type="number" min={0} step="0.01" value={f.maxCostUsd} onChange={(e) => set("maxCostUsd", e.target.value)} placeholder="Uncapped" className={inputClass} />
          </Field>
          <Field label="Jitter (s)">
            <input type="number" min={0} max={54} value={f.jitterSec} onChange={(e) => set("jitterSec", e.target.value)} className={inputClass} />
          </Field>
        </div>
      </Card>
      <FormError error={save.error} />
      <div className="flex justify-end gap-2">
        <Link href={`/cronclaw/tasks/${enc(task.id)}`}>
          <a className="inline-flex h-9 items-center rounded-xl px-3 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground">Cancel</a>
        </Link>
        <Btn variant="primary" type="submit" busy={save.isPending}>Save</Btn>
      </div>
    </form>
  );
}

export function CronclawTaskEditPage({ id }: { id: string }) {
  const allowed = useCronclawAccess().data?.allowed;
  const q = useQuery({
    queryKey: ["cronclaw", "task", id],
    queryFn: () => cc<TaskDetail>(`tasks/${enc(id)}`),
    enabled: !!allowed,
    refetchOnWindowFocus: false,
  });
  return (
    <Shell section="tasks" back={`/cronclaw/tasks/${enc(id)}`} title={<span className="truncate text-base font-semibold">Edit {id}</span>}>
      {q.isPending ? <Spinner /> : q.error ? <ErrorState error={q.error} /> : <EditForm key={q.data.task.updatedAt} task={q.data.task} />}
    </Shell>
  );
}

/* ---------- runs ---------- */

export function CronclawRunsPage() {
  const allowed = useCronclawAccess().data?.allowed;
  const search = useSearch();
  const [, navigate] = useLocation();
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const task = params.get("task") || "";
  const before = params.get("before") || "";
  const tasks = useQuery({
    queryKey: ["cronclaw", "tasks"],
    queryFn: () => cc<{ tasks: TaskRow[] }>("tasks"),
    enabled: !!allowed,
  });
  const q = useQuery({
    queryKey: ["cronclaw", "runs", task, before],
    queryFn: () => {
      const p = new URLSearchParams();
      if (task) p.set("task", task);
      if (before) p.set("before", before);
      return cc<RunsPage>(`runs${p.size ? `?${p}` : ""}`);
    },
    refetchInterval: before ? false : 10_000,
    enabled: !!allowed,
  });
  const go = (next: { task?: string; before?: string }) => {
    const p = new URLSearchParams();
    const t = next.task ?? task;
    if (t) p.set("task", t);
    if (next.before) p.set("before", next.before);
    navigate(`/cronclaw/runs${p.size ? `?${p}` : ""}`);
  };

  return (
    <Shell
      section="runs"
      actions={
        <select
          value={task}
          onChange={(e) => go({ task: e.target.value })}
          aria-label="Task"
          className={cn(inputClass, "w-auto max-w-[45vw]")}
        >
          <option value="">All tasks</option>
          {tasks.data?.tasks.map((r) => <option key={r.task.id} value={r.task.id}>{r.task.id}</option>)}
        </select>
      }
    >
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <ErrorState error={q.error} />
      ) : q.data.runs.length === 0 ? (
        <Empty>No runs</Empty>
      ) : (
        <div className="space-y-4">
          <div className="-mx-3">{q.data.runs.map((r) => <RunRow key={r.id} run={r} />)}</div>
          <div className="flex justify-between">
            {before ? <Btn variant="ghost" onClick={() => go({})}>Newest</Btn> : <span />}
            {q.data.nextBefore && <Btn onClick={() => go({ before: String(q.data.nextBefore) })}>Older</Btn>}
          </div>
        </div>
      )}
    </Shell>
  );
}

