import { useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Eye, EyeOff, Globe, KeyRound, Plus, RotateCcw, Server, Trash2, UserRound } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  ago, cc, when,
  type Instructions, type Lamp, type Rules, type SecretKey, type Secrets, type Ssh, type SshHost,
} from "@/lib/cronclaw";
import {
  Btn, Card, CommandBlock, ConfirmBtn, Empty, ErrorState, Field, FormError, LampDot, SectionTitle, Shell, Spinner,
  inputClass, useCronclawAccess,
} from "@/components/cronclaw/shared";

const enc = encodeURIComponent;

/* ---------- credentials model ---------- */

/*
 * Everything lives in Cronclaw's encrypted secret store, so a run gets each one
 * as an environment variable. A login is a group of secrets that share a base
 * name (FOO_USERNAME, FOO_PASSWORD, optional FOO_URL), tagged in their note so
 * the panel can show them together. A stored SSH private key is a secret tagged
 * the same way. SSH hosts are Cronclaw's own minted keys.
 */
const TAG = "cc-cred";
type Kind = "login" | "sshkey";

interface Tag { kind: Kind; user?: string; url?: string; note?: string }

function readTag(note: string | null | undefined): Tag | null {
  if (!note?.startsWith(`${TAG} `)) return null;
  try {
    const t = JSON.parse(note.slice(TAG.length + 1)) as Tag;
    return t.kind === "login" || t.kind === "sshkey" ? t : null;
  } catch {
    return null;
  }
}
const writeTag = (t: Tag) => `${TAG} ${JSON.stringify(t)}`;

interface Login { base: string; user?: string; url?: string; note?: string; repo?: string | null; lastUsedAt?: number | null; names: string[] }

function splitSecrets(keys: SecretKey[]) {
  const logins = new Map<string, Login>();
  const sshKeys: (SecretKey & { tag: Tag })[] = [];
  const apiKeys: SecretKey[] = [];
  for (const k of keys) {
    const tag = readTag(k.note);
    if (tag?.kind === "login") {
      const base = k.name.replace(/_(USERNAME|PASSWORD|URL)$/, "");
      const l = logins.get(base) ?? { base, names: [], repo: k.repo };
      l.names.push(k.name);
      l.user ??= tag.user;
      l.url ??= tag.url;
      l.note ??= tag.note;
      l.lastUsedAt = Math.max(l.lastUsedAt ?? 0, k.lastUsedAt ?? 0) || null;
      logins.set(base, l);
    } else if (tag?.kind === "sshkey") {
      sshKeys.push({ ...k, tag });
    } else {
      apiKeys.push(k);
    }
  }
  return { logins: Array.from(logins.values()).sort((a, b) => a.base.localeCompare(b.base)), sshKeys, apiKeys };
}

/** Turns "GitHub token" into GITHUB_TOKEN, the shape Cronclaw accepts. */
function envName(s: string) {
  const n = s.trim().toUpperCase().replace(/[^A-Z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  return /^[0-9]/.test(n) ? `_${n}` : n;
}

function useSecrets(enabled: boolean) {
  return useQuery({ queryKey: ["cronclaw", "secrets"], queryFn: () => cc<Secrets>("secrets"), enabled });
}
function useSshHosts(enabled: boolean) {
  return useQuery({ queryKey: ["cronclaw", "ssh"], queryFn: () => cc<Ssh>("ssh"), enabled, refetchInterval: 15_000 });
}

const putSecret = (name: string, value: string, repo: string, note: string) =>
  cc("secrets", { method: "POST", json: { name, value, repo, note } });
const deleteSecret = (name: string) => cc(`secrets/${enc(name)}`, { method: "DELETE" });

/* ---------- small pieces ---------- */

function Row({ icon, title, sub, meta, children }: { icon: ReactNode; title: ReactNode; sub?: ReactNode; meta?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{title}</div>
        {sub && <div className="truncate text-sm text-muted-foreground">{sub}</div>}
      </div>
      {meta && <div className="hidden shrink-0 text-right text-xs text-muted-foreground sm:block">{meta}</div>}
      {children}
    </div>
  );
}

function List({ children }: { children: ReactNode }) {
  return <div className="divide-y divide-border/60 rounded-2xl border">{children}</div>;
}

function Secret({ value, onChange, placeholder, multiline }: { value: string; onChange: (v: string) => void; placeholder: string; multiline?: boolean }) {
  const [show, setShow] = useState(false);
  if (multiline)
    return (
      <Textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        rows={6}
        required
        spellCheck={false}
        autoComplete="off"
        className="rounded-xl font-mono text-xs"
      />
    );
  return (
    <div className="relative">
      <input
        type={show ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        required
        spellCheck={false}
        autoComplete="new-password"
        className={cn(inputClass, "pr-10 font-mono")}
      />
      <button
        type="button"
        onClick={() => setShow((s) => !s)}
        aria-label={show ? "Hide" : "Show"}
        className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
}

const used = (t?: number | null) => (t ? `Used ${ago(t)}` : "Never used");

/* ---------- add form ---------- */

type AddKind = "apikey" | "login" | "host" | "sshkey";
const KINDS: { key: AddKind; label: string; icon: ReactNode }[] = [
  { key: "login", label: "Login", icon: <UserRound className="h-4 w-4" /> },
  { key: "apikey", label: "API key", icon: <KeyRound className="h-4 w-4" /> },
  { key: "host", label: "SSH host", icon: <Server className="h-4 w-4" /> },
  { key: "sshkey", label: "SSH key", icon: <KeyRound className="h-4 w-4" /> },
];

function AddCredential({ initial, sshAvailable, onDone }: { initial: AddKind; sshAvailable: boolean; onDone: () => void }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<AddKind>(initial);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [user, setUser] = useState("");
  const [url, setUrl] = useState("");
  const [repo, setRepo] = useState("");
  const [note, setNote] = useState("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("22");

  const base = envName(name);
  const save = useMutation({
    mutationFn: async () => {
      if (kind === "host") {
        return cc("ssh", { method: "POST", json: { host, login: user, port: Number(port) || 22, repo, note } });
      }
      if (!base) throw new Error("Name needed");
      if (kind === "apikey") return putSecret(base, value, repo, note);
      if (kind === "sshkey") {
        const key = value.endsWith("\n") ? value : `${value}\n`;
        return putSecret(base, key, repo, writeTag({ kind: "sshkey", user: user || undefined, url: host || undefined, note: note || undefined }));
      }
      const tag = writeTag({ kind: "login", user, url: url || undefined, note: note || undefined });
      await putSecret(`${base}_USERNAME`, user, repo, tag);
      await putSecret(`${base}_PASSWORD`, value, repo, tag);
      if (url) await putSecret(`${base}_URL`, url, repo, tag);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["cronclaw", kind === "host" ? "ssh" : "secrets"] });
      onDone();
    },
  });

  const envHint =
    kind === "login" && base ? `${base}_USERNAME, ${base}_PASSWORD${url ? `, ${base}_URL` : ""}`
      : (kind === "apikey" || kind === "sshkey") && base ? base
        : null;

  return (
    <Card title="Add credential">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className="flex flex-wrap gap-1.5" role="tablist">
          {KINDS.map((k) => (
            <button
              key={k.key}
              type="button"
              role="tab"
              aria-selected={kind === k.key}
              disabled={k.key === "host" && !sshAvailable}
              onClick={() => setKind(k.key)}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm transition-colors disabled:opacity-40",
                kind === k.key ? "border-foreground bg-foreground text-background" : "hover:bg-muted",
              )}
            >
              {k.icon}
              {k.label}
            </button>
          ))}
        </div>

        {kind === "host" ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_2fr_90px]">
            <Field label="User">
              <input value={user} onChange={(e) => setUser(e.target.value)} required spellCheck={false} placeholder="runner" className={cn(inputClass, "font-mono")} />
            </Field>
            <Field label="Host">
              <input value={host} onChange={(e) => setHost(e.target.value)} required spellCheck={false} placeholder="192.168.1.17" className={cn(inputClass, "font-mono")} />
            </Field>
            <Field label="Port">
              <input type="number" min={1} max={65535} value={port} onChange={(e) => setPort(e.target.value)} className={inputClass} />
            </Field>
          </div>
        ) : (
          <>
            <Field label="Name" hint={envHint && <>Runs get <span className="font-mono">{envHint}</span></>}>
              <input value={name} onChange={(e) => setName(e.target.value)} required autoFocus spellCheck={false} placeholder={kind === "login" ? "Synology" : kind === "sshkey" ? "Deploy key" : "OpenAI key"} className={inputClass} />
            </Field>
            {kind === "login" && (
              <>
                <Field label="Website">
                  <input value={url} onChange={(e) => setUrl(e.target.value)} type="url" spellCheck={false} placeholder="https://" className={cn(inputClass, "font-mono")} />
                </Field>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Username">
                    <input value={user} onChange={(e) => setUser(e.target.value)} required spellCheck={false} autoComplete="off" className={cn(inputClass, "font-mono")} />
                  </Field>
                  <Field label="Password">
                    <Secret value={value} onChange={setValue} placeholder="" />
                  </Field>
                </div>
              </>
            )}
            {kind === "apikey" && (
              <Field label="Value">
                <Secret value={value} onChange={setValue} placeholder="" />
              </Field>
            )}
            {kind === "sshkey" && (
              <>
                <Field label="Private key">
                  <Secret multiline value={value} onChange={setValue} placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" />
                </Field>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="User">
                    <input value={user} onChange={(e) => setUser(e.target.value)} spellCheck={false} placeholder="Optional" className={cn(inputClass, "font-mono")} />
                  </Field>
                  <Field label="Host">
                    <input value={host} onChange={(e) => setHost(e.target.value)} spellCheck={false} placeholder="Optional" className={cn(inputClass, "font-mono")} />
                  </Field>
                </div>
              </>
            )}
          </>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Repo">
            <input value={repo} onChange={(e) => setRepo(e.target.value)} spellCheck={false} placeholder="All repos" className={cn(inputClass, "font-mono")} />
          </Field>
          <Field label="Note">
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" className={inputClass} />
          </Field>
        </div>
        <FormError error={save.error} />
        <div className="flex justify-end gap-2">
          <Btn variant="ghost" onClick={onDone}>Cancel</Btn>
          <Btn variant="primary" type="submit" busy={save.isPending}>{kind === "host" ? "Create key" : "Save"}</Btn>
        </div>
      </form>
    </Card>
  );
}

/* ---------- ssh hosts ---------- */

const HOST_LAMP: Record<"pending" | "active" | "revoked" | "removed", Lamp> = {
  pending: { tone: "yellow", word: "Not installed", title: "Not installed" },
  active: { tone: "green", word: "Active", title: "Active" },
  revoked: { tone: "cancelled", word: "Revoked", title: "Revoked" },
  removed: { tone: "cancelled", word: "Removed", title: "Removed" },
};

function HostRow({ h }: { h: SshHost }) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ["cronclaw", "ssh"] });
  const [msg, setMsg] = useState<string | null>(null);
  const act = useMutation({
    mutationFn: (what: "verify" | "revoke" | "removed" | "delete") =>
      what === "delete"
        ? cc(`ssh/${enc(h.id)}`, { method: "DELETE" })
        : cc<{ ok?: boolean; stillWorks?: boolean; error?: string }>(`ssh/${enc(h.id)}/${what}`, { method: "POST", json: {} }),
    onSuccess: (r, what) => {
      const res = r as { ok?: boolean; stillWorks?: boolean; error?: string } | undefined;
      if (what === "verify" && res && !res.ok) setMsg(res.error || "Key not found");
      else if (what === "removed" && res && !res.ok) setMsg(res.stillWorks ? "Key still works" : res.error || "Not removed");
      else setMsg(null);
      refresh();
    },
  });
  const state = h.status === "revoked" && h.removedAt ? "removed" : h.status;
  const lamp = HOST_LAMP[state];
  const busy = (w: string) => act.isPending && act.variables === w;

  return (
    <div className="space-y-3 px-4 py-3">
      <div className="flex items-center gap-3">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <Server className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate font-mono text-sm font-medium">
              {h.login}@{h.host}
              {h.port !== 22 && `:${h.port}`}
            </span>
            <LampDot lamp={lamp} />
            <span className="shrink-0 text-xs text-muted-foreground">{lamp.word}</span>
          </div>
          <div className="truncate text-sm text-muted-foreground">{[h.note, h.repo].filter(Boolean).join(", ") || h.fingerprint}</div>
        </div>
        <div className="hidden shrink-0 text-xs text-muted-foreground sm:block">{used(h.lastUsedAt)}</div>
        {state === "pending" && <Btn variant="primary" busy={busy("verify")} onClick={() => act.mutate("verify")}>Done</Btn>}
        {state === "active" && (
          <ConfirmBtn title={`Revoke ${h.login}@${h.host}?`} confirmLabel="Revoke" busy={busy("revoke")} onConfirm={() => act.mutate("revoke")}>
            Revoke
          </ConfirmBtn>
        )}
        {state === "revoked" && h.remove && <Btn busy={busy("removed")} onClick={() => act.mutate("removed")}>Done</Btn>}
        {(state === "removed" || state === "pending" || (state === "revoked" && !h.remove)) && (
          <ConfirmBtn title={`Delete ${h.login}@${h.host}?`} variant="ghost" busy={busy("delete")} onConfirm={() => act.mutate("delete")}>
            <Trash2 className="h-4 w-4" />
          </ConfirmBtn>
        )}
      </div>
      {state === "pending" && h.install && <CommandBlock command={h.install} />}
      {state === "revoked" && h.remove && <CommandBlock command={h.remove} />}
      {(msg || (h.lastError && state !== "removed")) && <FormError error={msg ?? h.lastError} />}
      {act.error && <FormError error={act.error} />}
    </div>
  );
}

/* ---------- page ---------- */

function DeleteSecrets({ names, label }: { names: string[]; label: string }) {
  const qc = useQueryClient();
  const del = useMutation({
    mutationFn: async () => {
      for (const n of names) await deleteSecret(n);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["cronclaw", "secrets"] }),
  });
  return (
    <ConfirmBtn title={`Delete ${label}?`} variant="ghost" busy={del.isPending} onConfirm={() => del.mutate()}>
      <Trash2 className="h-4 w-4" />
    </ConfirmBtn>
  );
}

export function CronclawCredentialsPage() {
  const allowed = !!useCronclawAccess().data?.allowed;
  const secrets = useSecrets(allowed);
  const ssh = useSshHosts(allowed);
  const [adding, setAdding] = useState<AddKind | null>(null);
  const parts = useMemo(() => splitSecrets(secrets.data?.keys ?? []), [secrets.data]);

  const add = (k: AddKind) => (
    <button
      type="button"
      onClick={() => setAdding(k)}
      aria-label="Add"
      className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
    >
      <Plus className="h-4 w-4" />
    </button>
  );

  return (
    <Shell
      section="credentials"
      actions={
        !adding && (
          <Btn variant="primary" onClick={() => setAdding("login")}>
            <Plus className="h-4 w-4" />
            Add
          </Btn>
        )
      }
    >
      <div className="space-y-8">
        {adding && <AddCredential initial={adding} sshAvailable={ssh.data?.available ?? false} onDone={() => setAdding(null)} />}

        {secrets.isPending ? (
          <Spinner />
        ) : secrets.error ? (
          <ErrorState error={secrets.error} />
        ) : (
          <>
            <div>
              <SectionTitle right={add("login")}>Logins</SectionTitle>
              {parts.logins.length ? (
                <List>
                  {parts.logins.map((l) => (
                    <Row
                      key={l.base}
                      icon={l.url ? <Globe className="h-4 w-4" /> : <UserRound className="h-4 w-4" />}
                      title={<span className="font-mono">{l.base}</span>}
                      sub={[l.user, l.url && l.url.replace(/^https?:\/\//, ""), l.repo].filter(Boolean).join(", ")}
                      meta={used(l.lastUsedAt)}
                    >
                      <DeleteSecrets names={l.names} label={l.base} />
                    </Row>
                  ))}
                </List>
              ) : (
                <Empty>No logins</Empty>
              )}
            </div>

            <div>
              <SectionTitle right={add("apikey")}>API keys</SectionTitle>
              {parts.apiKeys.length ? (
                <List>
                  {parts.apiKeys.map((k) => (
                    <Row
                      key={k.name}
                      icon={<KeyRound className="h-4 w-4" />}
                      title={<span className="font-mono">{k.name}</span>}
                      sub={[`${k.prefix} ${k.length} chars`, k.repo, k.note].filter(Boolean).join(", ")}
                      meta={used(k.lastUsedAt)}
                    >
                      <DeleteSecrets names={[k.name]} label={k.name} />
                    </Row>
                  ))}
                </List>
              ) : (
                <Empty>No keys</Empty>
              )}
            </div>
          </>
        )}

        <div>
          <SectionTitle right={ssh.data?.available !== false && add("host")}>SSH</SectionTitle>
          {ssh.isPending ? (
            <Spinner />
          ) : ssh.error ? (
            <ErrorState error={ssh.error} />
          ) : ssh.data.hosts.length || parts.sshKeys.length ? (
            <List>
              {ssh.data.hosts.map((h) => <HostRow key={h.id} h={h} />)}
              {parts.sshKeys.map((k) => (
                <Row
                  key={k.name}
                  icon={<KeyRound className="h-4 w-4" />}
                  title={<span className="font-mono">{k.name}</span>}
                  sub={[k.tag.user && k.tag.url ? `${k.tag.user}@${k.tag.url}` : k.tag.url || k.tag.user, "Private key", k.repo, k.tag.note].filter(Boolean).join(", ")}
                  meta={used(k.lastUsedAt)}
                >
                  <DeleteSecrets names={[k.name]} label={k.name} />
                </Row>
              ))}
            </List>
          ) : (
            <Empty>No hosts</Empty>
          )}
        </div>

        {ssh.data && ssh.data.uses.length > 0 && (
          <div>
            <SectionTitle>Recent SSH use</SectionTitle>
            <List>
              {ssh.data.uses.slice(0, 15).map((u, i) => (
                <div key={i} className="flex items-baseline gap-3 px-4 py-2.5 text-sm">
                  <span className="w-28 shrink-0 font-mono text-xs text-muted-foreground">{u.hostId ?? "unknown"}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-xs" title={u.command}>{u.command}</span>
                  <span className="shrink-0 text-xs text-muted-foreground" title={when(u.at)}>{ago(u.at)}</span>
                </div>
              ))}
            </List>
          </div>
        )}

        {secrets.data && <p className="text-xs text-muted-foreground">Encrypted with <span className="font-mono">{secrets.data.keyLocation}</span></p>}
      </div>
    </Shell>
  );
}

/* ---------- rules ---------- */

export function CronclawRulesPage() {
  const allowed = !!useCronclawAccess().data?.allowed;
  const q = useQuery({ queryKey: ["cronclaw", "rules"], queryFn: () => cc<Rules>("rules"), enabled: allowed });
  const groups = useMemo(() => {
    const m = new Map<string, Rules["files"]>();
    for (const f of q.data?.files ?? []) m.set(f.repo, [...(m.get(f.repo) ?? []), f]);
    return Array.from(m.entries());
  }, [q.data]);
  return (
    <Shell section="rules">
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <ErrorState error={q.error} />
      ) : groups.length === 0 ? (
        <Empty>No rules</Empty>
      ) : (
        <div className="space-y-6">
          {groups.map(([repo, files]) => (
            <div key={repo}>
              <SectionTitle><span className="font-mono text-sm">{repo.split("/").slice(-2).join("/")}</span></SectionTitle>
              <List>
                {files.map((f) => (
                  <div key={f.path} className="flex items-baseline gap-3 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-mono text-sm">{f.path}</div>
                      {f.gist && <div className="truncate text-sm text-muted-foreground">{f.gist}</div>}
                    </div>
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{f.bytes} B</span>
                    {f.modified && <span className="hidden shrink-0 text-xs text-muted-foreground sm:block">{ago(f.modified)}</span>}
                  </div>
                ))}
              </List>
            </div>
          ))}
        </div>
      )}
    </Shell>
  );
}

/* ---------- instructions ---------- */

function InstructionsEditor({ d }: { d: Instructions }) {
  const qc = useQueryClient();
  const [text, setText] = useState(d.text);
  const dirty = text !== d.text;
  const refresh = () => qc.invalidateQueries({ queryKey: ["cronclaw", "instructions"] });
  const save = useMutation({
    mutationFn: () => cc("instructions", { method: "POST", json: { text, expect: d.exists ? d.digest : "" } }),
    onSuccess: refresh,
  });
  const restore = useMutation({
    mutationFn: (name: string) => cc("instructions/restore", { method: "POST", json: { name } }),
    onSuccess: refresh,
  });

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
          className="min-h-[55vh] rounded-2xl font-mono text-[0.8125rem] leading-relaxed"
        />
        <FormError error={save.error} />
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-xs text-muted-foreground">
            {d.path} {d.exists ? `${new TextEncoder().encode(text).length} B` : ""}
          </span>
          <div className="flex gap-2">
            {dirty && <Btn variant="ghost" onClick={() => setText(d.text)}>Revert</Btn>}
            <Btn variant="primary" disabled={!dirty} busy={save.isPending} onClick={() => save.mutate()}>Save</Btn>
          </div>
        </div>
      </div>

      <div>
        <SectionTitle>Backups</SectionTitle>
        {d.backups.length ? (
          <List>
            {d.backups.map((b) => (
              <div key={b.name} className="flex items-center gap-3 px-4 py-2.5">
                <span className="min-w-0 flex-1 truncate text-sm" title={b.name}>{b.at ? when(b.at) : b.name}</span>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{b.bytes} B</span>
                <ConfirmBtn
                  title="Restore this backup?"
                  confirmLabel="Restore"
                  variant="outline"
                  busy={restore.isPending && restore.variables === b.name}
                  onConfirm={() => restore.mutate(b.name)}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Restore
                </ConfirmBtn>
              </div>
            ))}
          </List>
        ) : (
          <Empty>No backups</Empty>
        )}
        <FormError error={restore.error} />
      </div>
    </div>
  );
}

export function CronclawInstructionsPage() {
  const allowed = !!useCronclawAccess().data?.allowed;
  const q = useQuery({
    queryKey: ["cronclaw", "instructions"],
    queryFn: () => cc<Instructions>("instructions"),
    enabled: allowed,
    refetchOnWindowFocus: false,
  });
  return (
    <Shell section="instructions">
      {q.isPending ? <Spinner /> : q.error ? <ErrorState error={q.error} /> : <InstructionsEditor key={q.data.digest} d={q.data} />}
    </Shell>
  );
}
