/**
 * Text an AI writes while you watch (2027-01-01): the one reader of our
 * streamed answers.
 *
 * Four screens each read the stream by hand, and alike: a refusal was shown as
 * code ({"error":"…"}), and a stream that broke off halfway looked finished.
 * In the email builder half a sentence then stood in the template for good.
 */
import { getActiveWorkspaceId } from "./activeWorkspace";
import { answerOf } from "./serverAnswer";

/** The writing began and broke off: what arrived is not the whole of it. */
export class CutOff extends Error {}
export const CUT_OFF = "The writing stopped before it was finished. Try again.";

export type StreamEnd = Record<string, unknown>;

/**
 * Read one to its end. `onText` gets everything written so far, each time more
 * arrives; `onEvent` the events of a route's own. Resolves with the last event
 * once the server says it is done, and throws in every other case.
 */
export async function readAiStream(path: string, opts: {
  body?: unknown;
  signal: AbortSignal;
  onText: (soFar: string) => void;
  onEvent?: (e: { type: string } & Record<string, unknown>) => void;
}): Promise<{ text: string; end: StreamEnd }> {
  const ws = getActiveWorkspaceId();
  const res = await answerOf(() => fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream", ...(ws ? { "x-workspace-id": ws } : {}) },
    credentials: "include",
    signal: opts.signal,
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  }), "event-stream");
  if (!res.body) throw new Error(CUT_OFF);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let waiting = "", text = "", end: StreamEnd | null = null;
  const take = (line: string) => {
    if (!line.startsWith("data:")) return;
    let e: { type: string } & Record<string, unknown>;
    try { e = JSON.parse(line.slice(5)); } catch { return; /* a heartbeat */ }
    if (e.type === "delta") opts.onText((text += String(e.text ?? "")));
    else if (e.type === "done") end = e;
    else if (e.type === "error") throw new (text ? CutOff : Error)(String(e.error || CUT_OFF));
    else opts.onEvent?.(e);
  };
  for (;;) {
    let part: ReadableStreamReadResult<Uint8Array>;
    try {
      part = await reader.read();
    } catch (e) {
      if (opts.signal.aborted) throw e;
      throw new CutOff(CUT_OFF);
    }
    if (part.done) break;
    waiting += decoder.decode(part.value, { stream: true });
    const lines = waiting.split(/\r?\n/);
    waiting = lines.pop()!;
    lines.forEach(take);
  }
  if (!end) throw new CutOff(CUT_OFF);
  return { text, end };
}
