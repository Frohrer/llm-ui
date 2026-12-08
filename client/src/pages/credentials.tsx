import { useState } from "react";
import { Link } from "wouter";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Download, KeyRound, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useUser } from "@/hooks/use-user";
import { Btn, Empty, Spinner } from "@/components/cronclaw/shared";
import {
  CREDENTIALS_KEY, CredentialForm, CredentialRow, useCredentials, type Credential, type CredentialKind,
} from "@/components/credentials";

const GROUPS: { kind: CredentialKind; title: string; empty: string }[] = [
  { kind: "login", title: "Logins", empty: "No logins" },
  { kind: "secret", title: "API keys", empty: "No keys" },
  { kind: "ssh_key", title: "SSH keys", empty: "No keys" },
];

function ImportFromCodeHome() {
  const qc = useQueryClient();
  const imp = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/credentials/import/code-home", { method: "POST", credentials: "include" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      return body as { imported: string[]; skipped: string[] };
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: CREDENTIALS_KEY }),
  });
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Btn busy={imp.isPending} onClick={() => imp.mutate()}>
        <Download className="h-4 w-4" />
        Import from code.home
      </Btn>
      {imp.data && (
        <span className="text-sm text-muted-foreground">
          {imp.data.imported.length ? `Imported ${imp.data.imported.join(", ")}` : "Nothing new"}
          {imp.data.skipped.length > 0 && `, skipped ${imp.data.skipped.join(", ")}`}
        </span>
      )}
      {imp.error && <span className="text-sm text-red-600 dark:text-red-400">{imp.error.message}</span>}
    </div>
  );
}

export default function CredentialsPage() {
  const q = useCredentials();
  const { user } = useUser();
  const [adding, setAdding] = useState(false);
  const all = q.data?.credentials ?? [];
  const of = (k: CredentialKind) => all.filter((c: Credential) => c.kind === k);

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto max-w-3xl space-y-8 p-4 sm:p-6">
        <div className="flex items-center gap-3">
          <Link href="/">
            <Button variant="ghost" size="icon" aria-label="Back">
              <ArrowLeft className="h-4 w-4" />
            </Button>
          </Link>
          <div className="flex flex-1 items-center gap-2">
            <KeyRound className="h-5 w-5 text-primary" />
            <h1 className="text-xl font-bold tracking-tight sm:text-2xl">Credentials</h1>
          </div>
          {q.data?.enabled && !adding && (
            <Btn variant="primary" onClick={() => setAdding(true)}>
              <Plus className="h-4 w-4" />
              Add
            </Btn>
          )}
        </div>

        {q.isPending ? (
          <Spinner />
        ) : q.error ? (
          <Empty>{q.error.message}</Empty>
        ) : !q.data.enabled ? (
          <Empty>Credentials off</Empty>
        ) : (
          <>
            {adding && (
              <section className="rounded-2xl border p-4">
                <h2 className="mb-3 text-sm font-semibold">Add credential</h2>
                <CredentialForm onDone={() => setAdding(false)} />
              </section>
            )}
            {GROUPS.map((g) => (
              <section key={g.kind}>
                <h2 className="mb-2 text-sm font-semibold">{g.title}</h2>
                {of(g.kind).length ? (
                  <div className="divide-y divide-border/60 rounded-2xl border">
                    {of(g.kind).map((c) => <CredentialRow key={c.id} c={c} />)}
                  </div>
                ) : (
                  <Empty>{g.empty}</Empty>
                )}
              </section>
            ))}
            {user?.is_admin && <ImportFromCodeHome />}
          </>
        )}
      </div>
    </div>
  );
}
