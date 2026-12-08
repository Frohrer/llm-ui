import { useState, type ReactNode } from "react";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Eye, EyeOff, Globe, KeyRound, Pencil, Server, Trash2, UserRound } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { Btn, ConfirmBtn, Field, inputClass } from "@/components/cronclaw/shared";

export type CredentialKind = "secret" | "login" | "ssh_key";
export interface Credential {
  id: number;
  name: string;
  kind: CredentialKind;
  username: string | null;
  url: string | null;
  note: string | null;
  hint: string | null;
  length: number;
  env: string[];
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
}
export interface CredentialList {
  enabled: boolean;
  credentials: Credential[];
}

export const CREDENTIALS_KEY = ["/api/credentials"] as const;

async function api<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  const res = await fetch(`/api/credentials${path}`, {
    credentials: "include",
    ...rest,
    headers: json !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body as T;
}

export function useCredentials() {
  return useQuery({ queryKey: CREDENTIALS_KEY, queryFn: () => api<CredentialList>("") });
}

/** Turns "GitHub token" into GITHUB_TOKEN. */
export function envName(s: string) {
  const n = s.trim().toUpperCase().replace(/[^A-Z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  return /^[0-9]/.test(n) ? `_${n}` : n;
}

export const KIND_ICON: Record<CredentialKind, ReactNode> = {
  login: <UserRound className="h-4 w-4" />,
  secret: <KeyRound className="h-4 w-4" />,
  ssh_key: <Server className="h-4 w-4" />,
};
export const KIND_LABEL: Record<CredentialKind, string> = { login: "Login", secret: "API key", ssh_key: "SSH key" };

function previewEnv(kind: CredentialKind, base: string, username: string, url: string) {
  if (!base) return [];
  if (kind === "login") return [`${base}_USERNAME`, `${base}_PASSWORD`, ...(url ? [`${base}_URL`] : [])];
  if (kind === "ssh_key") return [base, ...(username ? [`${base}_USERNAME`] : []), ...(url ? [`${base}_HOST`] : [])];
  return [base];
}

function SecretInput({ value, onChange, multiline, required, placeholder }: { value: string; onChange: (v: string) => void; multiline?: boolean; required?: boolean; placeholder?: string }) {
  const [show, setShow] = useState(false);
  if (multiline)
    return (
      <Textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder ?? "-----BEGIN OPENSSH PRIVATE KEY-----"}
        rows={6}
        required={required}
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
        required={required}
        placeholder={placeholder}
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

/** Create a credential, or replace the value and details of an existing one. */
export function CredentialForm({ editing, onDone }: { editing?: Credential; onDone: () => void }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<CredentialKind>(editing?.kind ?? "login");
  const [name, setName] = useState(editing?.name ?? "");
  const [value, setValue] = useState("");
  const [username, setUsername] = useState(editing?.username ?? "");
  const [url, setUrl] = useState(editing?.url ?? "");
  const [note, setNote] = useState(editing?.note ?? "");
  const base = editing ? editing.name : envName(name);

  const save = useMutation({
    mutationFn: () => {
      const details = { username: username || null, url: url || null, note: note || null };
      if (editing) return api<Credential>(`/${editing.id}`, { method: "PUT", json: { ...details, ...(value ? { value } : {}) } });
      return api<Credential>("", { method: "POST", json: { name: base, kind, value, ...details } });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: CREDENTIALS_KEY });
      onDone();
    },
  });
  const env = previewEnv(kind, base, username, url);

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      {!editing && (
        <div className="flex flex-wrap gap-1.5" role="tablist">
          {(["login", "secret", "ssh_key"] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={kind === k}
              onClick={() => setKind(k)}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm transition-colors",
                kind === k ? "border-foreground bg-foreground text-background" : "hover:bg-muted",
              )}
            >
              {KIND_ICON[k]}
              {KIND_LABEL[k]}
            </button>
          ))}
        </div>
      )}

      {!editing && (
        <Field label="Name" hint={env.length > 0 && <>Tools get <span className="font-mono">{env.join(", ")}</span></>}>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            autoFocus
            spellCheck={false}
            placeholder={kind === "login" ? "Synology" : kind === "ssh_key" ? "Deploy key" : "OpenAI key"}
            className={inputClass}
          />
        </Field>
      )}

      {kind === "login" && (
        <>
          <Field label="Website">
            <input value={url} onChange={(e) => setUrl(e.target.value)} type="url" spellCheck={false} placeholder="https://" className={cn(inputClass, "font-mono")} />
          </Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Username">
              <input value={username} onChange={(e) => setUsername(e.target.value)} required spellCheck={false} autoComplete="off" className={cn(inputClass, "font-mono")} />
            </Field>
            <Field label="Password">
              <SecretInput value={value} onChange={setValue} required={!editing} placeholder={editing ? "Unchanged" : ""} />
            </Field>
          </div>
        </>
      )}
      {kind === "secret" && (
        <Field label="Value">
          <SecretInput value={value} onChange={setValue} required={!editing} placeholder={editing ? "Unchanged" : ""} />
        </Field>
      )}
      {kind === "ssh_key" && (
        <>
          <Field label="Private key">
            <SecretInput multiline value={value} onChange={setValue} required={!editing} placeholder={editing ? "Unchanged" : undefined} />
          </Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="User">
              <input value={username} onChange={(e) => setUsername(e.target.value)} spellCheck={false} placeholder="Optional" className={cn(inputClass, "font-mono")} />
            </Field>
            <Field label="Host">
              <input value={url} onChange={(e) => setUrl(e.target.value)} spellCheck={false} placeholder="Optional" className={cn(inputClass, "font-mono")} />
            </Field>
          </div>
        </>
      )}
      <Field label="Note">
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" className={inputClass} />
      </Field>

      {save.error && <p className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-300">{save.error.message}</p>}
      <div className="flex justify-end gap-2">
        <Btn variant="ghost" onClick={onDone}>Cancel</Btn>
        <Btn variant="primary" type="submit" busy={save.isPending}>Save</Btn>
      </div>
    </form>
  );
}

export function credentialSubtitle(c: Credential) {
  const where = c.url?.replace(/^https?:\/\//, "");
  if (c.kind === "login") return [c.username, where].filter(Boolean).join(", ");
  if (c.kind === "ssh_key") return [c.username && where ? `${c.username}@${where}` : where || c.username, "Private key"].filter(Boolean).join(", ");
  return `${c.hint ?? ""}${c.hint ? " " : ""}${c.length} chars`;
}

export function CredentialRow({ c }: { c: Credential }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const del = useMutation({
    mutationFn: () => api(`/${c.id}`, { method: "DELETE" }),
    onSettled: () => qc.invalidateQueries({ queryKey: CREDENTIALS_KEY }),
  });
  if (editing)
    return (
      <div className="px-4 py-4">
        <div className="mb-3 font-mono text-sm font-medium">{c.name}</div>
        <CredentialForm editing={c} onDone={() => setEditing(false)} />
      </div>
    );
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
        {c.kind === "login" && c.url ? <Globe className="h-4 w-4" /> : KIND_ICON[c.kind]}
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate font-mono text-sm font-medium" title={c.env.join(", ")}>{c.name}</div>
        <div className="truncate text-sm text-muted-foreground">{[credentialSubtitle(c), c.note].filter(Boolean).join(", ")}</div>
      </div>
      <div className="hidden shrink-0 text-xs text-muted-foreground sm:block">
        {c.last_used_at ? `Used ${new Date(c.last_used_at).toLocaleDateString()}` : "Never used"}
      </div>
      <Btn variant="ghost" aria-label="Edit" onClick={() => setEditing(true)}>
        <Pencil className="h-4 w-4" />
      </Btn>
      <ConfirmBtn title={`Delete ${c.name}?`} variant="ghost" busy={del.isPending} onConfirm={() => del.mutate()}>
        <Trash2 className="h-4 w-4" />
      </ConfirmBtn>
    </div>
  );
}

/** Lets a custom tool pick which of the owner's credentials it receives. */
export function CredentialPicker({ value, onChange, shared }: { value: string[]; onChange: (v: string[]) => void; shared?: boolean }) {
  const q = useCredentials();
  const all = q.data?.credentials ?? [];
  const byName = new Map(all.map((c) => [c.name, c]));
  const missing = value.filter((n) => q.data && !byName.has(n));
  const toggle = (n: string) => onChange(value.includes(n) ? value.filter((x) => x !== n) : [...value, n]);
  const env = value.flatMap((n) => byName.get(n)?.env ?? []);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <Label>Credentials</Label>
        <Link href="/credentials">
          <a className="text-xs text-muted-foreground hover:text-foreground">Manage</a>
        </Link>
      </div>
      {q.data && !q.data.enabled ? (
        <p className="text-sm text-muted-foreground">Off: CREDENTIALS_KEY is not set on the server</p>
      ) : all.length === 0 && missing.length === 0 ? (
        <p className="text-sm text-muted-foreground">None saved</p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {all.map((c) => {
            const on = value.includes(c.name);
            return (
              <button
                key={c.id}
                type="button"
                aria-pressed={on}
                onClick={() => toggle(c.name)}
                title={c.env.join(", ")}
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 font-mono text-xs transition-colors",
                  on ? "border-primary bg-primary/10 text-foreground" : "text-muted-foreground hover:bg-muted",
                )}
              >
                {on ? <Check className="h-3.5 w-3.5" /> : KIND_ICON[c.kind]}
                {c.name}
              </button>
            );
          })}
          {missing.map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => toggle(n)}
              title="Deleted, click to remove"
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-red-500/40 px-3 font-mono text-xs text-red-600 line-through dark:text-red-400"
            >
              {n}
            </button>
          ))}
        </div>
      )}
      {env.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Read with <span className="font-mono">os.environ["{env[0]}"]</span>
          {env.length > 1 && <>, also <span className="font-mono">{env.slice(1).join(", ")}</span></>}
          {shared && ". Shared tools run with your credentials"}
        </p>
      )}
    </div>
  );
}
