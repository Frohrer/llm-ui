import { useEffect, useRef, useState } from "react";
import { Phone, PhoneOff } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { askGorbi } from "@/lib/gorbi-relay";
import { NuanceError, startCall, type CallState } from "@/lib/nuance-call";
import { createVoiceChanger, VOICE_DEFAULTS, type VoiceChanger } from "@/lib/voice-changer";

type State = CallState | "idle";

const LABEL: Record<State, string> = {
  idle: "",
  connecting: "Connecting",
  preparing: "Getting ready",
  joining: "Joining",
  live: "Live",
  ending: "Ending",
  ended: "",
};

const ENDED: Record<string, string> = {
  expired: "Time limit reached",
  content: "Ended by Nuance's safety check",
  error: "Nuance ended the call",
  connection_lost: "Connection lost",
};

function describe(e: unknown): string {
  if (e instanceof NuanceError) {
    if (e.code === "credits_spent") return "Out of credits";
    if (e.code === "concurrency_limit") return "Another call is running";
    if (e.code === "capacity_unavailable" || e.code === "busy") return "Nuance is busy";
    return e.message;
  }
  if (e instanceof DOMException && e.name === "NotAllowedError") return "Microphone blocked";
  return e instanceof Error ? e.message : String(e);
}

async function token(): Promise<{ token: string; maxSeconds: number }> {
  const res = await fetch("/api/cronclaw/voice/token", { method: "POST", credentials: "include" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error === "NUANCE_API_KEY is not set" ? "Nuance key missing" : `Token: ${res.status}`);
  return body;
}

export interface VoiceCall {
  state: State;
  asking: boolean;
  said: string;
  startedAt: number | null;
  start(): void;
  hangUp(): void;
}

/** A voice call with Gorbachev in the chat thread `conversationId`. */
export function useVoiceCall(conversationId: string): VoiceCall {
  const { toast } = useToast();
  const [state, setState] = useState<State>("idle");
  const [asking, setAsking] = useState(0);
  const [said, setSaid] = useState("");
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const start = async () => {
    if (abortRef.current) return;
    const abort = new AbortController();
    abortRef.current = abort;
    setState("connecting");
    setSaid("");
    let voice: VoiceChanger | null = null;
    let joined = false;
    let replyDone = true;
    const cleanup = () => {
      void voice?.close();
      voice = null;
      if (abortRef.current === abort) abortRef.current = null;
      setAsking(0);
      setStartedAt(null);
      setState("idle");
    };
    try {
      voice = await createVoiceChanger(VOICE_DEFAULTS);
      const t = await token();
      if (abort.signal.aborted) return cleanup();
      await startCall({
        token: t.token,
        track: voice.track,
        maxSeconds: t.maxSeconds,
        signal: abort.signal,
        onState: (s) => {
          if (s === "joining") joined = true;
          if (s === "live") setStartedAt(Date.now());
          if (s !== "ended") setState(s);
        },
        onTool: async (call) => {
          const request = typeof call.args.request === "string" ? call.args.request.trim() : "";
          if (call.name !== "ask_gorbi" || !request) return { error: { message: `Can't run ${call.name}` } };
          setAsking((n) => n + 1);
          try {
            return await askGorbi(conversationId, request, abort.signal);
          } finally {
            setAsking((n) => n - 1);
          }
        },
        onEvent: (e) => {
          if (e.type === "session.output_transcript.delta") {
            const delta = String(e.delta ?? "");
            setSaid((s) => (replyDone ? delta.trimStart() : (s + delta).slice(-200)));
            replyDone = false;
          } else if (e.type === "session.output_audio.done") {
            replyDone = true;
          }
        },
        onEnded: (reason, message) => {
          cleanup();
          // Failures before the call joined are reported by the catch below.
          if (joined && (message || ENDED[reason])) toast({ title: "Call ended", description: message ?? ENDED[reason] });
        },
      });
    } catch (e) {
      if (!abort.signal.aborted) toast({ title: "Call failed", description: describe(e), variant: "destructive" });
      cleanup();
    }
  };

  return {
    state,
    asking: asking > 0,
    said,
    startedAt,
    start: () => void start(),
    hangUp: () => abortRef.current?.abort(),
  };
}

export function CallButton({ call, disabled }: { call: VoiceCall; disabled?: boolean }) {
  const active = call.state !== "idle";
  return (
    <button
      aria-label={active ? "Hang up" : "Call"}
      title={active ? "Hang up" : "Call"}
      disabled={disabled && !active}
      onClick={active ? call.hangUp : call.start}
      className={cn(
        "flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition-colors disabled:opacity-40",
        active ? "bg-red-500/15 text-red-600 hover:bg-red-500/25 dark:text-red-400" : "text-muted-foreground hover:bg-muted hover:text-foreground",
      )}
    >
      {active ? <PhoneOff className="h-5 w-5" /> : <Phone className="h-5 w-5" />}
    </button>
  );
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.floor((now - since) / 1000));
  return <span className="tabular-nums text-muted-foreground">{`${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`}</span>;
}

export function CallBar({ call }: { call: VoiceCall }) {
  if (call.state === "idle") return null;
  const live = call.state === "live";
  return (
    <div className="mx-auto flex w-full max-w-3xl items-center gap-3 px-3 pt-2 text-sm sm:px-4">
      <span className={cn("h-2 w-2 shrink-0 rounded-full", live ? "bg-green-500" : "animate-pulse bg-amber-500")} />
      <span className="shrink-0 font-medium">{live && call.asking ? "Asking Gorbi" : LABEL[call.state]}</span>
      {call.startedAt && <Elapsed since={call.startedAt} />}
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{call.said}</span>
      <button onClick={call.hangUp} className="shrink-0 rounded-lg px-2 py-1 text-red-600 hover:bg-red-500/10 dark:text-red-400">
        Hang up
      </button>
    </div>
  );
}
