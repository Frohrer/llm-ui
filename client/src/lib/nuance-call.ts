import { Room, RoomEvent, Track, type RemoteTrack } from "livekit-client";

// One Nuance Live conversation, joined with LiveKit directly
// (docs.nuancelabs.ai/native-apps). The JS SDK can only pick a microphone by
// device id; this way the call publishes the voice changer's track instead.

const NUANCE_API = "https://api.nuancelabs.ai";
const TOPIC = "nuance_live";
const CLOCK_TOPIC = "clock-sync";
const MAX_PACKET_BYTES = 64_000;

export type LiveEvent = { type: string } & Record<string, unknown>;
export type CallState = "connecting" | "preparing" | "joining" | "live" | "ending" | "ended";
export interface ToolCall { callId: string; name: string; args: Record<string, unknown> }

export interface CallOptions {
  /** Session token from our server. */
  token: string;
  /** The only audio sent to Nuance. */
  track: MediaStreamTrack;
  maxSeconds: number;
  onState(state: CallState): void;
  /** Runs one tool call; the result is sent back as JSON (a string as is). */
  onTool(call: ToolCall): Promise<unknown>;
  /** Every event from the data channel, for transcripts and status. */
  onEvent?(event: LiveEvent): void;
  /** Once, when the call is over. `message` is Nuance's own words to show, if any. */
  onEnded(reason: string, message?: string): void;
  /** Aborting hangs up, also while the persona is still getting ready. */
  signal?: AbortSignal;
}

export interface Call { hangUp(): Promise<void> }

async function api<T>(token: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${NUANCE_API}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : body === null ? "" : JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw new NuanceError(res.status, await res.text());
  const text = await res.text();
  return (text ? JSON.parse(text) : {}) as T;
}

export class NuanceError extends Error {
  code: string;
  constructor(public status: number, body: string) {
    let code = String(status);
    try {
      const parsed = JSON.parse(body);
      code = parsed?.error?.code ?? parsed?.code ?? code;
    } catch { /* not JSON */ }
    super(`Nuance ${status}: ${code}`);
    this.code = code;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function startCall(o: CallOptions): Promise<Call> {
  o.onState("connecting");
  const { id } = await api<{ id: string }>(o.token, "/conversation", {
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    max_session_seconds: o.maxSeconds,
  });

  const room = new Room();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const stop = new AbortController();
  const audio: HTMLMediaElement[] = [];
  let admitted = false;
  let finished = false;
  let parts: string[] = [];

  const finish = (reason: string, message?: string) => {
    if (finished) return;
    finished = true;
    stop.abort();
    void room.disconnect();
    audio.forEach((el) => el.remove());
    o.onState("ended");
    o.onEnded(reason, message);
  };

  const send = async (event: LiveEvent) => {
    const text = JSON.stringify(event);
    const bytes = encoder.encode(text);
    if (bytes.length <= MAX_PACKET_BYTES) await room.localParticipant.publishData(bytes, { reliable: true, topic: TOPIC });
    else await room.localParticipant.sendText(text, { topic: TOPIC });
  };

  // Tool calls of one request arrive in rounds; each round is answered once
  // its response.completed has come and every call in it has a result.
  const rounds = new Map<string, Promise<{ callId: string; output: string }>[]>();
  const runTool = async (call: ToolCall) => {
    let result: unknown;
    try {
      result = await o.onTool(call);
    } catch (e) {
      result = { error: { message: e instanceof Error ? e.message : String(e) } };
    }
    return { callId: call.callId, output: typeof result === "string" ? result : JSON.stringify(result) };
  };
  const onDelegation = async (delegationId: string, inner: LiveEvent) => {
    if (inner.type === "response.output_item.done") {
      const item = inner.item as { type?: string; call_id?: string; name?: string; arguments?: string } | undefined;
      if (item?.type !== "function_call" || !item.call_id || !item.name) return;
      let args: Record<string, unknown> = {};
      try {
        args = item.arguments ? JSON.parse(item.arguments) : {};
      } catch { /* checked by the tool */ }
      const list = rounds.get(delegationId) ?? [];
      list.push(runTool({ callId: item.call_id, name: item.name, args }));
      rounds.set(delegationId, list);
    } else if (inner.type === "response.completed") {
      const list = rounds.get(delegationId);
      if (!list?.length) return;
      rounds.delete(delegationId);
      const results = await Promise.all(list);
      if (finished) return;
      for (const r of results) {
        await send({ type: "response.item.create", item: { type: "function_call_output", call_id: r.callId, output: r.output } });
      }
      await send({ type: "response.create" });
    }
  };

  const onLive = (event: LiveEvent) => {
    o.onEvent?.(event);
    if (event.type === "session.started") {
      o.onState("live");
      // The persona never speaks first.
      void send({ type: "response.create", response: { instructions: "Greet the owner in a few words and ask what they need." } });
    } else if (event.type === "response.event" && typeof event.delegation_id === "string" && event.event) {
      void onDelegation(event.delegation_id, event.event as LiveEvent);
    } else if (event.type === "session.closed") {
      finish(String(event.reason ?? "closed"), typeof event.message === "string" ? event.message : undefined);
    }
  };

  room.on(RoomEvent.DataReceived, (payload, _p, _k, topic) => {
    if (topic === CLOCK_TOPIC) {
      // Answer at once: the conversation waits for these before it starts.
      const t1 = Date.now() / 1000;
      const ping = JSON.parse(decoder.decode(payload)) as LiveEvent;
      if (ping.type !== "clock_sync_ping") return;
      const pong = { type: "clock_sync_pong", seq: ping.seq, t0: ping.t0, t1, t2: Date.now() / 1000 };
      void room.localParticipant.publishData(encoder.encode(JSON.stringify(pong)), { reliable: true, topic: CLOCK_TOPIC });
      return;
    }
    if (topic !== TOPIC) return;
    const event = JSON.parse(decoder.decode(payload)) as LiveEvent;
    if (event.type !== "message.part") {
      parts = [];
      onLive(event);
      return;
    }
    if (event.index !== parts.length) {
      parts = [];
      if (event.index !== 0) return;
    }
    parts.push(String(event.text));
    if (event.index === Number(event.count) - 1) {
      const whole = JSON.parse(parts.join("")) as LiveEvent;
      parts = [];
      onLive(whole);
    }
  });
  room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
    if (track.kind !== Track.Kind.Audio) return;
    const el = track.attach();
    el.style.display = "none";
    document.body.append(el);
    audio.push(el);
  });
  room.on(RoomEvent.Disconnected, () => finish("connection_lost"));

  // Long-poll the events route for the whole call: it keeps the conversation
  // alive, says when the room is ready, and is the only sign of a stuck end.
  const joinInfo = new Promise<{ livekit_url: string; token: string }>((resolve, reject) => {
    void (async () => {
      let after = 0;
      let failures = 0;
      while (!stop.signal.aborted) {
        try {
          const { events } = await api<{ events: (LiveEvent & { id: number })[] }>(
            o.token, `/conversation/${id}/events?after=${after}`, undefined, stop.signal,
          );
          failures = 0;
          for (const e of events) {
            after = e.id;
            if (e.type === "preparing") o.onState("preparing");
            if (e.type === "admitted") resolve({ livekit_url: String(e.livekit_url), token: String(e.token) });
            if (e.type === "ended") {
              reject(new Error("The call ended before it began"));
              finish(String(e.reason ?? "ended"));
              return;
            }
          }
        } catch (e) {
          if (stop.signal.aborted) break;
          if (!admitted && ++failures >= 6) {
            reject(e);
            return;
          }
          await sleep(3000);
        }
      }
      reject(new Error("Hung up"));
    })();
  });

  const hangUp = async () => {
    if (finished) return;
    o.onState("ending");
    if (!admitted) {
      stop.abort();
      await api(o.token, `/conversation/${id}/abandon`, null).catch(() => {});
      finish("close_requested");
      return;
    }
    await send({ type: "session.close" }).catch(() => {});
    // session.closed or ended normally follows within a few seconds.
    for (let i = 0; i < 40 && !finished; i++) await sleep(100);
    finish("close_requested");
  };

  o.signal?.addEventListener("abort", () => void hangUp(), { once: true });
  if (o.signal?.aborted) void hangUp();

  try {
    const join = await joinInfo;
    admitted = true;
    o.onState("joining");
    await room.connect(join.livekit_url, join.token);
    await room.localParticipant.publishTrack(o.track, { source: Track.Source.Microphone, name: "microphone" });
  } catch (e) {
    if (!admitted) await api(o.token, `/conversation/${id}/abandon`, null).catch(() => {});
    finish("error");
    throw e;
  }
  return { hangUp };
}
