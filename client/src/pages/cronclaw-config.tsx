import { useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, RotateCcw } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  cc, CronclawError, placeholdersIn, when,
  type Backup, type PromptScope, type PromptSummary, type PromptView, type SettingValue, type SettingsView,
} from "@/lib/cronclaw";
import {
  Btn, Card, ConfirmBtn, Empty, ErrorState, Field, FormError, SectionTitle, Shell, Spinner, inputClass, useCronclawAccess,
} from "@/components/cronclaw/shared";

const enc = encodeURIComponent;

const SCOPE_LABEL: Record<PromptScope, string> = { chat: "Chat", run: "Runs", both: "Chat and runs" };
const SCOPES: PromptScope[] = ["run", "chat", "both"];

const PROMPT_LABEL: Record<string, string> = {
  chat: "Chat system prompt",
  "run-preamble": "Run preamble",
  "rules-header": "Rules header",
  "corrections-header": "Corrections header",
  "browser-etiquette": "Browser etiquette",
  "secrets-present": "Secrets available",
  "secrets-none": "No secrets",
  "ssh-briefing": "SSH briefing",
  "ssh-none": "No SSH",
};
const label = (name: string) => PROMPT_LABEL[name] ?? name;

function Edited() {
  return <span className="rounded-full bg-primary/15 px-2 py-0.5 text-xs font-medium text-primary">Edited</span>;
}

/** A 409 means someone saved first; the fix is always to reload. */
function Conflict({ error, onReload }: { error: unknown; onReload: () => void }) {
  if (!(error instanceof CronclawError && error.status === 409)) return <FormError error={error} />;
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl bg-amber-400/15 px-3 py-2 text-sm text-amber-700 dark:text-amber-300">
      Changed elsewhere
      <Btn variant="outline" onClick={onReload}>Reload</Btn>
    </div>
  );
}

function Backups({ backups, busy, onRestore }: { backups: Backup[]; busy: string | null; onRestore: (name: string) => void }) {
  return (
    <div>
      <SectionTitle>Backups</SectionTitle>
      {backups.length ? (
        <div className="divide-y divide-border/60 rounded-2xl border">
          {backups.map((b) => (
            <div key={b.name} className="flex items-center gap-3 px-4 py-2.5">
              <span className="min-w-0 flex-1 truncate text-sm" title={b.name}>{b.at ? when(b.at) : b.name}</span>
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{b.bytes} B</span>
              <ConfirmBtn title="Restore this backup?" confirmLabel="Restore" variant="outline" busy={busy === b.name} onConfirm={() => onRestore(b.name)}>
                <RotateCcw className="h-3.5 w-3.5" />
                Restore
              </ConfirmBtn>
            </div>
          ))}
        </div>
      ) : (
        <Empty>No backups</Empty>
      )}
    </div>
  );
}

/* ---------- prompts list ---------- */

export function CronclawPromptsPage() {
  const allowed = !!useCronclawAccess().data?.allowed;
  const q = useQuery({ queryKey: ["cronclaw", "prompts"], queryFn: () => cc<{ prompts: PromptSummary[] }>("prompts"), enabled: allowed });
  return (
    <Shell section="prompts">
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <ErrorState error={q.error} />
      ) : q.data.prompts.length === 0 ? (
        <Empty>No prompts</Empty>
      ) : (
        SCOPES.map((scope) => {
          const items = q.data.prompts.filter((p) => p.scope === scope);
          if (!items.length) return null;
          return (
            <div key={scope}>
              <SectionTitle>{SCOPE_LABEL[scope]}</SectionTitle>
              <div className="divide-y divide-border/60 rounded-2xl border">
                {items.map((p) => (
                  <Link key={p.name} href={`/cronclaw/prompts/${enc(p.name)}`}>
                    <a className="group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/60">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium">{label(p.name)}</span>
                          {p.overridden && <Edited />}
                        </div>
                        <div className="truncate font-mono text-xs text-muted-foreground">
                          {p.placeholders.length ? p.placeholders.map((x) => `{{${x.name}}}`).join(" ") : p.name}
                        </div>
                      </div>
                      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{p.bytes} B</span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/40 group-hover:text-muted-foreground" />
                    </a>
                  </Link>
                ))}
              </div>
            </div>
          );
        })
      )}
    </Shell>
  );
}

/* ---------- prompt editor ---------- */

function PromptEditor({ p, onReload }: { p: PromptView; onReload: () => void }) {
  const qc = useQueryClient();
  const [text, setText] = useState(p.text);
  const [showDefault, setShowDefault] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const dirty = text !== p.text;

  const used = useMemo(() => new Set(placeholdersIn(text)), [text]);
  const known = new Set(p.placeholders.map((x) => x.name));
  const missing = p.placeholders.filter((x) => x.required && !used.has(x.name)).map((x) => x.name);
  const unknown = Array.from(used).filter((n) => !known.has(n));

  const done = (v: PromptView) => {
    qc.setQueryData(["cronclaw", "prompt", p.name], v);
    qc.invalidateQueries({ queryKey: ["cronclaw", "prompts"] });
    setText(v.text);
  };
  const save = useMutation({
    mutationFn: () => cc<PromptView>(`prompts/${enc(p.name)}`, { method: "POST", json: { text, expect: p.digest } }),
    onSuccess: done,
  });
  const reset = useMutation({
    mutationFn: () => cc<PromptView>(`prompts/${enc(p.name)}/reset`, { method: "POST", json: { expect: p.digest } }),
    onSuccess: done,
  });
  const restore = useMutation({
    mutationFn: (backup: string) => cc<PromptView>(`prompts/${enc(p.name)}/restore`, { method: "POST", json: { backup, expect: p.digest } }),
    onSuccess: done,
  });

  const insert = (name: string) => {
    const el = ref.current;
    const token = `{{${name}}}`;
    if (!el) return setText((t) => t + token);
    const { selectionStart: a, selectionEnd: b } = el;
    const next = text.slice(0, a) + token + text.slice(b);
    setText(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(a + token.length, a + token.length);
    });
  };

  const error = save.error || reset.error || restore.error;

  return (
    <div className="space-y-6">
      {p.placeholders.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {p.placeholders.map((x) => {
            const isMissing = x.required && !used.has(x.name);
            return (
              <button
                key={x.name}
                type="button"
                onClick={() => insert(x.name)}
                title={x.required ? "Required" : "Optional"}
                className={cn(
                  "inline-flex h-7 items-center rounded-full border px-2.5 font-mono text-xs transition-colors hover:bg-muted",
                  isMissing ? "border-red-500/50 text-red-600 dark:text-red-400" : used.has(x.name) ? "text-foreground" : "text-muted-foreground",
                )}
              >
                {`{{${x.name}}}`}
                {x.required && <span className="ml-0.5">*</span>}
              </button>
            );
          })}
        </div>
      )}

      <div className="space-y-2">
        <Textarea
          ref={ref}
          value={text}
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
          className="min-h-[50vh] rounded-2xl font-mono text-[0.8125rem] leading-relaxed"
        />
        {(missing.length > 0 || unknown.length > 0) && (
          <p className="text-sm text-red-600 dark:text-red-400">
            {[missing.length && `Missing ${missing.map((n) => `{{${n}}}`).join(", ")}`, unknown.length && `Unknown ${unknown.map((n) => `{{${n}}}`).join(", ")}`]
              .filter(Boolean)
              .join(". ")}
          </p>
        )}
        {error && <Conflict error={error} onReload={onReload} />}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-2">
            <Btn variant="ghost" onClick={() => setShowDefault((s) => !s)}>{showDefault ? "Hide default" : "Default"}</Btn>
            {p.overridden && (
              <ConfirmBtn title="Go back to the built-in prompt?" confirmLabel="Reset" variant="ghost" busy={reset.isPending} onConfirm={() => reset.mutate()}>
                Reset
              </ConfirmBtn>
            )}
          </div>
          <div className="flex gap-2">
            {dirty && <Btn variant="ghost" onClick={() => setText(p.text)}>Revert</Btn>}
            <Btn
              variant="primary"
              disabled={!dirty || missing.length > 0 || unknown.length > 0 || !text.trim()}
              busy={save.isPending}
              onClick={() => save.mutate()}
            >
              Save
            </Btn>
          </div>
        </div>
      </div>

      {showDefault && (
        <Card
          title="Built-in"
          right={
            text !== p.default && (
              <Btn variant="ghost" onClick={() => setText(p.default)}>Use</Btn>
            )
          }
        >
          <pre className="max-h-[50vh] overflow-auto whitespace-pre-wrap font-mono text-[0.8125rem] leading-relaxed text-muted-foreground">{p.default}</pre>
        </Card>
      )}

      <Backups backups={p.backups} busy={restore.isPending ? (restore.variables ?? null) : null} onRestore={(n) => restore.mutate(n)} />
    </div>
  );
}

export function CronclawPromptPage({ name }: { name: string }) {
  const allowed = !!useCronclawAccess().data?.allowed;
  const q = useQuery({
    queryKey: ["cronclaw", "prompt", name],
    queryFn: () => cc<PromptView>(`prompts/${enc(name)}`),
    enabled: allowed,
    refetchOnWindowFocus: false,
  });
  return (
    <Shell
      section="prompts"
      back="/cronclaw/prompts"
      title={
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-base font-semibold">{label(name)}</span>
          {q.data?.overridden && <Edited />}
        </div>
      }
    >
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        q.error instanceof CronclawError && q.error.status === 404 ? <Empty>No prompt</Empty> : <ErrorState error={q.error} />
      ) : (
        <PromptEditor key={q.data.digest} p={q.data} onReload={() => q.refetch()} />
      )}
    </Shell>
  );
}

/* ---------- settings ---------- */

const GROUPS: { title: string; keys: [string, string][] }[] = [
  { title: "Models", keys: [["runModel", "Runs"], ["chatModel", "Chat"]] },
  { title: "Limits", keys: [["maxConcurrent", "Concurrent runs"], ["chatTurnTimeoutMin", "Chat turn timeout (min)"], ["askWaitMin", "Ask wait (min)"]] },
  { title: "New task defaults", keys: [["taskTimeoutMin", "Timeout (min)"], ["taskMaxCostUsd", "Cost cap ($)"], ["taskJitterSec", "Jitter (s)"]] },
];

function SettingsForm({ v, onReload }: { v: SettingsView; onReload: () => void }) {
  const qc = useQueryClient();
  const asText = (x: SettingValue | undefined) => (x === undefined ? "" : String(x));
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.keys(v.settings).map((k) => [k, asText(v.settings[k])])),
  );
  const listed = new Set(GROUPS.flatMap((g) => g.keys.map(([k]) => k)));
  const extra = Object.keys(v.settings).filter((k) => !listed.has(k));
  const groups = extra.length ? [...GROUPS, { title: "Other", keys: extra.map((k) => [k, k] as [string, string]) }] : GROUPS;

  const changed = Object.keys(draft).filter((k) => draft[k] !== asText(v.settings[k]));
  const done = (n: SettingsView) => qc.setQueryData(["cronclaw", "settings"], n);
  const save = useMutation({
    mutationFn: () => {
      const body: Record<string, SettingValue | string> = { expect: v.digest };
      for (const k of changed) {
        const raw = draft[k].trim();
        body[k] = raw === "" ? "" : typeof v.defaults[k] === "number" ? Number(raw) : raw;
      }
      return cc<SettingsView>("settings", { method: "PATCH", json: body });
    },
    onSuccess: done,
  });
  const restore = useMutation({
    mutationFn: (backup: string) => cc<SettingsView>("settings/restore", { method: "POST", json: { backup, expect: v.digest } }),
    onSuccess: done,
  });

  return (
    <form
      className="space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      {groups.map((g) => (
        <Card key={g.title} title={g.title}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {g.keys.map(([k, name]) => {
              const lim = v.limits[k];
              const numeric = typeof v.defaults[k] === "number";
              const isDefault = v.source[k] !== "saved";
              return (
                <Field
                  key={k}
                  label={name}
                  hint={
                    isDefault ? (
                      "Default"
                    ) : (
                      <button type="button" className="hover:text-foreground" onClick={() => setDraft((d) => ({ ...d, [k]: "" }))}>
                        Default {asText(v.defaults[k])}
                      </button>
                    )
                  }
                >
                  <input
                    value={draft[k] ?? ""}
                    onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value }))}
                    type={numeric ? "number" : "text"}
                    min={lim?.min}
                    max={lim?.max}
                    step={k === "taskMaxCostUsd" ? "0.01" : 1}
                    placeholder={asText(v.defaults[k])}
                    spellCheck={false}
                    className={cn(inputClass, !numeric && "font-mono", draft[k] !== asText(v.settings[k]) && "border-primary")}
                  />
                </Field>
              );
            })}
          </div>
        </Card>
      ))}

      {(save.error || restore.error) && <Conflict error={save.error || restore.error} onReload={onReload} />}
      <div className="flex justify-end gap-2">
        {changed.length > 0 && (
          <Btn variant="ghost" onClick={() => setDraft(Object.fromEntries(Object.keys(v.settings).map((k) => [k, asText(v.settings[k])])))}>
            Revert
          </Btn>
        )}
        <Btn variant="primary" type="submit" disabled={!changed.length} busy={save.isPending}>Save</Btn>
      </div>

      <div>
        <SectionTitle>Telegram</SectionTitle>
        {v.telegram.chats.length ? (
          <div className="divide-y divide-border/60 rounded-2xl border">
            {v.telegram.chats.map((c) => (
              <div key={String(c.id)} className="flex items-center justify-between px-4 py-2.5 text-sm">
                <span className="font-mono">{c.id}</span>
                <span className="text-muted-foreground">Alerts {c.alerts}</span>
              </div>
            ))}
          </div>
        ) : (
          <Empty>No chats</Empty>
        )}
      </div>

      <Backups backups={v.backups} busy={restore.isPending ? (restore.variables ?? null) : null} onRestore={(n) => restore.mutate(n)} />
    </form>
  );
}

export function CronclawSettingsPage() {
  const allowed = !!useCronclawAccess().data?.allowed;
  const q = useQuery({
    queryKey: ["cronclaw", "settings"],
    queryFn: () => cc<SettingsView>("settings"),
    enabled: allowed,
    refetchOnWindowFocus: false,
  });
  return (
    <Shell section="settings">
      {q.isPending ? <Spinner /> : q.error ? <ErrorState error={q.error} /> : <SettingsForm key={q.data.digest} v={q.data} onReload={() => q.refetch()} />}
    </Shell>
  );
}
