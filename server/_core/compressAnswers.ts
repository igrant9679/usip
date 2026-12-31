/**
 * The API's answers, compressed for a browser that takes it (2026-12-31).
 *
 * The hosting compresses the page and its scripts but not JSON: Tasks was a
 * 583 KB download on every visit and People 273, about nine tenths of it
 * repeated field names. That is the wait on a phone.
 *
 * An answer here is one JSON text, so it is held until it is whole and then
 * sent in one piece. Anything else (an event stream) goes out untouched, as it
 * comes. A failure to compress sends the answer as it was.
 */
import type { NextFunction, Request, Response } from "express";
import { gzip } from "node:zlib";

/** Below this the headers cost as much as is saved. */
export const WORTH_COMPRESSING = 1024;

/** Whether "Accept-Encoding" names gzip, and not to refuse it ("gzip;q=0"). */
export function takesGzip(accept: string | string[] | undefined): boolean {
  return String(accept ?? "").split(",").some((part) => {
    const [name, ...params] = part.trim().toLowerCase().split(";").map((s) => s.trim());
    return name === "gzip" && !params.some((p) => /^q=0(\.0*)?$/.test(p));
  });
}

export function compressAnswers(req: Request, res: Response, next: NextFunction): void {
  if (req.method === "HEAD" || !takesGzip(req.headers["accept-encoding"])) return next();

  const write = res.write.bind(res) as (...a: unknown[]) => boolean;
  const end = res.end.bind(res) as (...a: unknown[]) => Response;
  const parts: Buffer[] = [];
  let mode: "undecided" | "hold" | "pass" = "undecided";
  let over = false;
  const decide = () => {
    if (mode !== "undecided") return;
    const json = /^application\/json\b/i.test(String(res.getHeader("content-type") ?? ""));
    mode = json && !res.headersSent && !res.getHeader("content-encoding") ? "hold" : "pass";
  };
  const bytes = (chunk: unknown, encoding: unknown) =>
    typeof chunk === "string" ? Buffer.from(chunk, typeof encoding === "string" ? (encoding as BufferEncoding) : "utf8") : Buffer.from(chunk as Uint8Array);

  res.write = ((chunk: unknown, encoding?: unknown, cb?: unknown) => {
    decide();
    if (mode === "pass") return write(chunk, encoding, cb);
    if (over) return false;
    parts.push(bytes(chunk, encoding));
    const done = typeof encoding === "function" ? encoding : cb;
    if (typeof done === "function") process.nextTick(done as () => void);
    return true;
  }) as Response["write"];

  res.end = ((chunk?: unknown, encoding?: unknown, cb?: unknown) => {
    decide();
    if (mode === "pass") return end(chunk, encoding, cb);
    // tRPC ends an answer that broke off a second time, while the first is being compressed.
    if (over) return res;
    over = true;
    const done = [chunk, encoding, cb].find((x) => typeof x === "function");
    if (chunk != null && typeof chunk !== "function") parts.push(bytes(chunk, encoding));
    const whole = Buffer.concat(parts);
    const send = (body: Buffer) => {
      if (res.destroyed) return; // they have gone
      res.setHeader("Content-Length", body.length);
      end(body, done);
    };
    // Said of every answer: a cache must not hand a compressed one to somebody who can't read it.
    res.vary("Accept-Encoding");
    if (whole.length < WORTH_COMPRESSING) send(whole);
    else gzip(whole, (err, small) => {
      if (!err && !res.destroyed) res.setHeader("Content-Encoding", "gzip");
      send(err ? whole : small);
    });
    return res;
  }) as Response["end"];

  next();
}
