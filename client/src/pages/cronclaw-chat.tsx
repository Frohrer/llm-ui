import { useEffect, useRef, useState } from "react";
import { useParams } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, FileText } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { cc, proxied, CronclawError, type ChatMessage, type Conversation, type MessageFile } from "@/lib/cronclaw";
import { Composer, ErrorState, Html, Shell, Spinner, useCronclawAccess } from "@/components/cronclaw/shared";
import { CallBar, CallButton, useVoiceCall } from "@/components/cronclaw/voice-call";

type Upload = { name: string; bytes: number; url: string; image: boolean; note: string };
/** `answers` is set when the message answered a question; it stays until he replies after it. */
type Pending = {
  key: number; text: string; queued: boolean; failed?: boolean;
  answers?: { id: number; question: string; replies: number };
};

/** Same label format as the main chat: "Today, 3:04 PM". */
function stamp(ms: number): string {
  const date = new Date(ms);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today.getTime() - 86400_000);
  const time = date.toLocaleTimeString("default", { hour: "numeric", minute: "2-digit" });
  if (date >= today) return `Today, ${time}`;
  if (date >= yesterday) return `Yesterday, ${time}`;
  return `${date.toLocaleDateString("default", { month: "short", day: "numeric" })}, ${time}`;
}

function Files({ files }: { files: MessageFile[] }) {
  if (!files.length) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {files.map((f, i) => {
        const url = proxied(f.url);
        if (f.image && url) {
          return (
            <a key={i} href={url} target="_blank" rel="noopener noreferrer" className="block overflow-hidden rounded-xl border">
              <img src={url} alt={f.name} className="max-h-64 object-contain" />
            </a>
          );
        }
        return (
          <a
            key={i}
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(
              "inline-flex items-center gap-2 rounded-xl border bg-background px-3 py-2 text-sm transition-colors hover:bg-muted",
              !url && "pointer-events-none opacity-60",
            )}
          >
            <FileText className="h-4 w-4 text-muted-foreground" />
            <span className="max-w-[200px] truncate">{f.name}</span>
          </a>
        );
      })}
    </div>
  );
}

function UserBubble({ children, meta }: { children: React.ReactNode; meta: React.ReactNode }) {
  return (
    <div className="mb-3 flex justify-end sm:mb-4 md:mb-6">
      <div className="w-fit min-w-0 max-w-[85%] sm:max-w-[75%] md:max-w-[70%]">
        <div className="rounded-3xl rounded-br-lg bg-muted px-3 py-2.5 sm:px-4 sm:py-3">{children}</div>
        <div className="mt-1 flex items-center justify-end gap-1 px-1 text-xs text-muted-foreground">{meta}</div>
      </div>
    </div>
  );
}

function Queued() {
  return (
    <span className="inline-flex items-center gap-0.5 text-muted-foreground/70">
      <Clock className="h-3 w-3" />
      Queued
    </span>
  );
}

function Question({ text }: { text: string }) {
  return (
    <div className="mb-3 flex justify-start sm:mb-4 md:mb-6">
      <div className="w-fit min-w-0 max-w-[85%] whitespace-pre-wrap break-words rounded-3xl rounded-bl-lg border border-primary/40 px-3 py-2.5 text-sm sm:max-w-[75%] sm:px-4 sm:py-3 md:max-w-[70%] md:text-base">
        {text}
      </div>
    </div>
  );
}

function Message({ m, queued }: { m: ChatMessage; queued?: boolean }) {
  if (m.role === "user") {
    return (
      <UserBubble meta={queued ? <Queued /> : stamp(m.at)}>
        <Html html={m.html} className="text-sm md:text-base [&_p]:my-0" />
        <Files files={m.files} />
      </UserBubble>
    );
  }
  return (
    <div className="mb-3 flex justify-start sm:mb-4 md:mb-6">
      <div className="w-full min-w-0 max-w-full">
        <Html html={m.html} className="text-sm md:text-base" />
        <Files files={m.files} />
        {m.error && <p className="mt-2 rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-300">{m.error}</p>}
        <div className="mt-1.5 text-xs text-muted-foreground">{stamp(m.at)}</div>
      </div>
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
  const scroller = useRef<HTMLDivElement>(null);
  const keyRef = useRef(0);
  const call = useVoiceCall(id);

  const q = useQuery({
    queryKey: ["cronclaw", "chat", id],
    queryFn: () => cc<Conversation>(`chat/${encodeURIComponent(id)}`),
    enabled: !!access.data?.allowed,
    staleTime: 0,
    refetchInterval: (query) => (query.state.data?.working || pending.length ? 2_000 : 15_000),
  });

  const messages = q.data?.messages ?? [];
  const userCount = messages.filter((m) => m.role === "user").length;
  const replyCount = messages.length - userCount;
  const seenUsers = useRef<number | null>(null);

  // Drop optimistic bubbles once the server has the matching user messages.
  // An answer never becomes a message, so it is not counted here.
  useEffect(() => {
    if (!q.data) return;
    if (seenUsers.current === null) seenUsers.current = userCount;
    const added = userCount - seenUsers.current;
    seenUsers.current = userCount;
    if (added > 0) {
      setPending((p) => {
        let n = added;
        return p.filter((x) => (n > 0 && !x.failed && !x.answers ? (n--, false) : true));
      });
    }
  }, [userCount, q.data]);

  // An answer stays on screen until he replies after it.
  useEffect(() => {
    setPending((p) => p.filter((x) => !x.answers || x.answers.replies >= replyCount));
  }, [replyCount]);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [messages.length, pending.length, q.data?.working]);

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
  };

  // Never blocks: Gorbachev queues messages that arrive mid-turn.
  const send = async () => {
    const notes = uploads.map((u) => u.note).filter(Boolean);
    const body = [text.trim(), ...notes].filter(Boolean).join("\n\n");
    if (!body) return;
    const key = ++keyRef.current;
    const asked = q.data?.ask ?? null;
    const replies = replyCount;
    setPending((p) => [...p, { key, text: body, queued: false }]);
    setText("");
    setUploads([]);
    try {
      const r = await cc<{ ok: boolean; working: boolean; queued?: boolean; answered?: number }>(`chat/${encodeURIComponent(id)}`, {
        method: "POST",
        json: { text: body },
      });
      // Cronclaw hands a message to the question he is waiting on, when there is one.
      const answers = r.answered !== undefined
        ? { id: r.answered, question: asked?.id === r.answered ? asked.question : "", replies }
        : undefined;
      setPending((p) => p.map((x) => (x.key === key ? { ...x, queued: !!r.queued, answers } : x)));
      if (r.queued) setQueuedTexts((s) => new Set(s).add(body));
      qc.invalidateQueries({ queryKey: ["cronclaw", "chat", id] });
    } catch (e) {
      setPending((p) => p.map((x) => (x.key === key ? { ...x, failed: true } : x)));
      toast({ title: e instanceof CronclawError && e.offline ? "Offline" : "Send failed", variant: "destructive" });
    }
  };

  const c = q.data;

  return (
    <Shell
      back="/cronclaw/chat"
      scrollRef={scroller}
      actions={q.data ? <CallButton call={call} /> : undefined}
      title={
        c ? (
          <div className="min-w-0">
            <div className="truncate text-base font-semibold">{c.title || "Untitled"}</div>
            {c.repo && <div className="truncate font-mono text-xs text-muted-foreground">{c.repo}</div>}
          </div>
        ) : undefined
      }
      footer={
        c ? (
          <>
          <CallBar call={call} />
          <Composer
            value={text}
            onChange={setText}
            onSend={send}
            placeholder="Message Gorbachev"
            disabled={uploading > 0}
            onAttach={upload}
            attachments={uploads}
            onRemoveAttachment={(i) => setUploads((u) => u.filter((_, j) => j !== i))}
            uploading={uploading > 0}
            autoFocus
          />
          </>
        ) : undefined
      }
    >
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <ErrorState error={q.error} />
      ) : (
        <div className="pt-2">
          {messages.map((m, i) => (
            <Message
              key={m.id}
              m={m}
              queued={m.role === "user" && queuedTexts.has(m.text) && !messages.slice(i + 1).some((x) => x.role !== "user")}
            />
          ))}
          {c!.ask && !pending.some((p) => p.answers?.id === c!.ask!.id) && <Question text={c!.ask.question} />}
          {pending.map((p) => (
            <div key={p.key}>
              {p.answers?.question && <Question text={p.answers.question} />}
              <UserBubble
                meta={p.failed ? <span className="text-destructive">Not sent</span> : p.answers ? "Answered" : p.queued ? <Queued /> : "Sending"}
              >
                <div className="whitespace-pre-wrap break-words text-sm md:text-base">{p.text}</div>
              </UserBubble>
            </div>
          ))}
          {c!.working && (
            <div className="loading-dots py-2 text-muted-foreground">
              <span>.</span><span>.</span><span>.</span>
            </div>
          )}
        </div>
      )}
    </Shell>
  );
}
