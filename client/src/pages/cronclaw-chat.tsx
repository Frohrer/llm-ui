import { useEffect, useRef, useState } from "react";
import { useParams } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, Loader2, Paperclip, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { cc, proxied, when, CronclawError, type ChatMessage, type Conversation, type MessageFile } from "@/lib/cronclaw";
import { Empty, ErrorState, Html, PageShell, useCronclawAccess } from "@/components/cronclaw/shared";

type Upload = { name: string; bytes: number; url: string; image: boolean; note: string };
type Pending = { key: number; text: string; queued: boolean; failed?: boolean };

function Files({ files }: { files: MessageFile[] }) {
  if (!files.length) return null;
  return (
    <div className="flex flex-wrap gap-2 mt-2">
      {files.map((f, i) => {
        const url = proxied(f.url);
        if (f.image && url) {
          return (
            <a key={i} href={url} target="_blank" rel="noopener noreferrer">
              <img src={url} alt={f.name} className="max-h-48 rounded-md border" />
            </a>
          );
        }
        return (
          <a
            key={i}
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className={cn("inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs", !url && "pointer-events-none opacity-60")}
          >
            <FileText className="h-3.5 w-3.5" />
            {f.name}
          </a>
        );
      })}
    </div>
  );
}

function Message({ m, queued }: { m: ChatMessage; queued?: boolean }) {
  const mine = m.role === "user";
  return (
    <div className={cn("flex flex-col", mine ? "items-end" : "items-start")}>
      <div
        className={cn(
          "max-w-[85%] rounded-2xl px-4 py-2.5 text-sm",
          mine ? "bg-primary text-primary-foreground" : "bg-muted",
        )}
        title={when(m.at)}
      >
        <Html html={m.html} className="prose prose-sm dark:prose-invert max-w-none break-words [&_pre]:whitespace-pre-wrap" />
        <Files files={m.files} />
        {m.error && <p className="mt-1 text-xs text-destructive">{m.error}</p>}
      </div>
      {queued && <Badge variant="secondary" className="mt-1">Queued</Badge>}
    </div>
  );
}

export default function CronclawChatPage() {
  const { id } = useParams<{ id: string }>();
  const access = useCronclawAccess();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [text, setText] = useState("");
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [uploading, setUploading] = useState(0);
  const [pending, setPending] = useState<Pending[]>([]);
  // Texts Cronclaw accepted while mid-turn; they stay "Queued" until he replies after them.
  const [queuedTexts, setQueuedTexts] = useState<Set<string>>(() => new Set());
  const fileInput = useRef<HTMLInputElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const keyRef = useRef(0);

  const q = useQuery({
    queryKey: ["cronclaw", "chat", id],
    queryFn: () => cc<Conversation>(`chat/${encodeURIComponent(id)}`),
    enabled: !!access.data?.allowed,
    staleTime: 0,
    refetchInterval: (query) => (query.state.data?.working || pending.length ? 2_000 : 15_000),
  });

  const messages = q.data?.messages ?? [];
  const userCount = messages.filter((m) => m.role === "user").length;
  const seenUsers = useRef(userCount);

  // Drop optimistic bubbles once the server has the matching user messages.
  useEffect(() => {
    const added = userCount - seenUsers.current;
    seenUsers.current = userCount;
    if (added > 0) setPending((p) => p.filter((x) => x.failed).concat(p.filter((x) => !x.failed).slice(added)));
  }, [userCount]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages.length, pending.length]);

  const upload = async (files: FileList | null) => {
    if (!files) return;
    for (const file of Array.from(files)) {
      setUploading((n) => n + 1);
      try {
        const res = await fetch(`/api/cronclaw/chat/uploads?name=${encodeURIComponent(file.name)}`, {
          method: "POST",
          headers: { "content-type": "application/octet-stream" },
          body: file,
          credentials: "include",
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(res.status === 502 ? "Offline" : body?.error || res.statusText);
        setUploads((u) => [...u, body as Upload]);
      } catch (e) {
        toast({ title: "Upload failed", description: (e as Error).message, variant: "destructive" });
      } finally {
        setUploading((n) => n - 1);
      }
    }
    if (fileInput.current) fileInput.current.value = "";
  };

  // Never blocks: Gorbachev queues messages that arrive mid-turn.
  const send = async () => {
    const notes = uploads.map((u) => u.note).filter(Boolean);
    const body = [text.trim(), ...notes].filter(Boolean).join("\n\n");
    if (!body) return;
    const key = ++keyRef.current;
    setPending((p) => [...p, { key, text: body, queued: false }]);
    setText("");
    setUploads([]);
    try {
      const r = await cc<{ ok: boolean; working: boolean; queued: boolean }>(`chat/${encodeURIComponent(id)}`, {
        method: "POST",
        json: { text: body },
      });
      setPending((p) => p.map((x) => (x.key === key ? { ...x, queued: r.queued } : x)));
      if (r.queued) setQueuedTexts((q) => new Set(q).add(body));
      qc.invalidateQueries({ queryKey: ["cronclaw", "chat", id] });
    } catch (e) {
      setPending((p) => p.map((x) => (x.key === key ? { ...x, failed: true } : x)));
      toast({
        title: e instanceof CronclawError && e.offline ? "Offline" : "Send failed",
        description: e instanceof CronclawError && e.offline ? undefined : (e as Error).message,
        variant: "destructive",
      });
    }
  };

  if (!access.isLoading && !access.data?.allowed) return <PageShell title="Chat" back="/cronclaw?tab=chat"><Empty>Not allowed</Empty></PageShell>;
  if (q.isLoading || access.isLoading) return <PageShell title="Chat" back="/cronclaw?tab=chat"><Skeleton className="h-64 w-full" /></PageShell>;
  if (q.error) return <PageShell title="Chat" back="/cronclaw?tab=chat"><ErrorState error={q.error} /></PageShell>;

  const c = q.data!;

  return (
    <PageShell
      title={c.title || "Untitled"}
      back="/cronclaw?tab=chat"
      actions={c.repo ? <Badge variant="outline" className="hidden sm:inline-flex">{c.repo}</Badge> : null}
    >
      <div className="space-y-3 pb-40">
        {messages.length === 0 && pending.length === 0 && <Empty>No messages</Empty>}
        {messages.map((m, i) => (
          <Message
            key={m.id}
            m={m}
            queued={m.role === "user" && queuedTexts.has(m.text) && !messages.slice(i + 1).some((x) => x.role !== "user")}
          />
        ))}
        {pending.map((p) => (
          <div key={p.key} className="flex flex-col items-end gap-1">
            <div className={cn("max-w-[85%] rounded-2xl px-4 py-2.5 text-sm bg-primary text-primary-foreground whitespace-pre-wrap", "opacity-70")}>
              {p.text}
            </div>
            {p.failed ? (
              <span className="text-xs text-destructive">Not sent</span>
            ) : p.queued ? (
              <Badge variant="secondary">Queued</Badge>
            ) : null}
          </div>
        ))}
        {c.working && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Working
          </div>
        )}
        <div ref={bottom} />
      </div>

      <div className="fixed bottom-0 inset-x-0 bg-background/95 backdrop-blur border-t">
        <div className="max-w-4xl mx-auto p-3 sm:px-6 space-y-2">
          {(uploads.length > 0 || uploading > 0) && (
            <div className="flex flex-wrap gap-2">
              {uploads.map((u, i) => (
                <Badge key={i} variant="secondary" className="gap-1">
                  {u.name}
                  <button aria-label={`Remove ${u.name}`} onClick={() => setUploads((x) => x.filter((_, j) => j !== i))}>
                    <X className="h-3 w-3" />
                  </button>
                </Badge>
              ))}
              {uploading > 0 && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
            </div>
          )}
          <div className="flex gap-2 items-end">
            <input ref={fileInput} type="file" multiple className="hidden" onChange={(e) => upload(e.target.files)} />
            <Button variant="ghost" size="icon" aria-label="Attach" onClick={() => fileInput.current?.click()}>
              <Paperclip className="h-4 w-4" />
            </Button>
            <Textarea
              placeholder="Message Gorbachev"
              rows={2}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send();
                }
              }}
              className="resize-none"
            />
            <Button onClick={send} disabled={(!text.trim() && uploads.length === 0) || uploading > 0}>
              Send
            </Button>
          </div>
        </div>
      </div>
    </PageShell>
  );
}
