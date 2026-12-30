/**
 * Rate limiting for the UNAUTHENTICATED public endpoints — two ceilings, for
 * two different costs: model spend, and abuse of the public write paths.
 *
 * `chatAgents.send` is reachable by anyone: no session, no login, just the
 * agent slug — which is published in the widget script on every page carrying
 * the chat bubble. Each call runs a model turn on the workspace's own API key.
 *
 * `MAX_MESSAGES` bounds one conversation at 60 turns, but nothing bounded how
 * many CONVERSATIONS a caller could start: post with no token, get a fresh
 * session and another model call, repeat. The cost lands on the workspace and
 * is invisible until the bill arrives. express-rate-limit was already a
 * dependency here, applied to password login and registration only — the tRPC
 * route had none at all.
 *
 * Scoped deliberately narrowly:
 *  - Only paths naming a public LLM procedure are limited. Authenticated app
 *    traffic shares `/api/trpc` and must not be throttled by this.
 *  - Keyed on `req.ip` (_core/clientIp.ts), matching the auth limiters. That
 *    is the client as our own proxy saw it — it does NOT separate visitors
 *    sharing one corporate NAT, who share a bucket. The ceiling is set high
 *    enough that this only matters for a site sending hundreds of chat
 *    messages a minute from one egress IP, which is a nicer problem than the
 *    one being fixed. (Until 2026-10-24 this read the FIRST X-Forwarded-For
 *    entry, which the caller writes, so a rotated header bypassed it.)
 *  - The ceiling is far above human use. A visitor types a message every ten
 *    or twenty seconds; nobody legitimately sends 20 in a minute. Hitting this
 *    means automation, and 429 is the correct answer to automation here.
 */
import rateLimit from "express-rate-limit";
import type { Express, Request, Response, NextFunction } from "express";
import { rateLimitKey } from "./_core/clientIp";

/** Same key as the auth limiters: `req.ip` under the trusted hop count. */
const ipKey = (req: Request) => rateLimitKey(req);

/**
 * Procedures that are BOTH public and cost money per call. Matched as a
 * substring of the tRPC path, which carries the procedure name (and may carry
 * several, comma-separated, when the client batches).
 */
const METERED_PUBLIC_PROCEDURES = ["chatAgents.send"];

/**
 * Public procedures that WRITE, and whose abuse costs something other than
 * model spend. No login, no token, just the public slug:
 *
 *  - `bookingLinks.book` creates a meeting AND emails a calendar invite to an
 *    address the caller supplies. That is both calendar vandalism (a rep's
 *    horizon filled with junk) and a mail amplifier pointed at strangers.
 *    Slot re-validation bounds it to genuinely open times, so it is not
 *    unlimited — but "only as many junk meetings as you have free slots" is
 *    not a control.
 *  - `forms.submit` / `landingPages.submit` mint leads. Unbounded, they fill
 *    the CRM with rubbish the autonomous engines then act on.
 *
 * A separate, tighter ceiling from the LLM one: a person books once and
 * submits a form once. Ten a minute is already far past human.
 */
const PUBLIC_WRITE_PROCEDURES = [
  "bookingLinks.book",
  "forms.submit",
  "landingPages.submit",
  // The chat widget books through the same path as /b/:slug (audit
  // 2026-10-20, G17), and was the one public write with no ceiling at all.
  "chatAgents.book",
  // The proposal portal's writes (audit 2026-10-20, R92): each files a task
  // and a notification for the team, and accept closes a deal.
  "proposals.acceptByToken",
  "proposals.submitFeedback",
  "proposals.requestExtension",
  // The two Decline buttons (G70): each notifies the team and closes a record.
  "proposals.declineByToken",
  "meetingPicks.decline",
  // The link sent to a new sign-in email (G32): token-gated, but public.
  "profile.confirmEmailChange",
  // A new account's confirmation link (F1), and asking for a new one from the
  // page of a link that ran out, which sends an email.
  "accountVerification.confirm",
  "accountVerification.resendFromLink",
  // The landing page's view beacon (L12): a counter a script could spin.
  "landingPages.recordView",
  // Its twin for forms (F47), and a booking's own reschedule and cancel.
  "forms.recordView",
  // And for the proposal portal (F48): first/last viewed and a visit count.
  "proposals.recordView",
  "bookingLinks.manageCancel",
  "bookingLinks.manageReschedule",
];

/**
 * The two public procedures that put a meeting on a rep's calendar and mail an
 * invite to a caller-typed address (G17). They get a second, hourly ceiling on
 * top of the per-minute one: ten a minute still let one address book a rep's
 * whole fortnight in an afternoon. A person books once; five an hour is far
 * past that. The per-address and per-link caps are in bookingLinks.ts.
 */
const PUBLIC_BOOKING_PROCEDURES = ["bookingLinks.book", "chatAgents.book"];

export const publicLlmLimiter = rateLimit({
  windowMs: 60_000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKey,
  handler: (_req: Request, res: Response) => {
    // Shaped like a tRPC error so the widget surfaces it instead of hanging.
    res.status(429).json({
      error: { message: "You're sending messages very quickly — please wait a moment.", code: -32029 },
    });
  },
  skip: () => process.env.NODE_ENV === "test",
});

export const publicWriteLimiter = rateLimit({
  windowMs: 60_000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKey,
  handler: (_req: Request, res: Response) => {
    res.status(429).json({
      error: { message: "Too many submissions from this address — please wait a moment.", code: -32029 },
    });
  },
  skip: () => process.env.NODE_ENV === "test",
});

export const publicBookingLimiter = rateLimit({
  windowMs: 60 * 60_000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKey,
  handler: (_req: Request, res: Response) => {
    res.status(429).json({
      error: { message: "Too many bookings from this address. Please try again later.", code: -32029 },
    });
  },
  skip: () => process.env.NODE_ENV === "test",
});

/**
 * The website visitor beacon (`/api/track`). Public by nature, and one page view
 * is one call, so a whole office behind one address stays well under this.
 */
export const trackBeaconLimiter = rateLimit({
  windowMs: 60_000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKey,
  handler: (_req: Request, res: Response) => {
    res.status(429).json({ ok: false });
  },
  skip: () => process.env.NODE_ENV === "test",
});

/** True when this tRPC request targets a public procedure that costs model spend. */
export function isMeteredPublicPath(path: string): boolean {
  return METERED_PUBLIC_PROCEDURES.some((p) => path.includes(p));
}

/** True when this tRPC request targets a public procedure that WRITES. */
export function isPublicWritePath(path: string): boolean {
  return PUBLIC_WRITE_PROCEDURES.some((p) => path.includes(p));
}

/** True when this tRPC request books a meeting from a public page. */
export function isPublicBookingPath(path: string): boolean {
  return PUBLIC_BOOKING_PROCEDURES.some((p) => path.includes(p));
}

type Limiter = (req: Request, res: Response, next: NextFunction) => unknown;

/**
 * Every limiter a tRPC path passes through, in order. Model spend is its own
 * ceiling; a booking passes the hourly booking ceiling AND the write one.
 */
export function publicTrpcLimiters(path: string): Limiter[] {
  if (isMeteredPublicPath(path)) return [publicLlmLimiter];
  const out: Limiter[] = [];
  if (isPublicBookingPath(path)) out.push(publicBookingLimiter);
  if (isPublicWritePath(path)) out.push(publicWriteLimiter);
  return out;
}

/** Run limiters one after another; the first to answer (429) ends the chain. */
export function runLimiters(limiters: Limiter[], req: Request, res: Response, next: NextFunction): void {
  const step = (i: number) => (err?: unknown) => {
    if (err) return next(err);
    if (i >= limiters.length) return next();
    limiters[i](req, res, step(i + 1) as NextFunction);
  };
  step(0)();
}

/**
 * The `/api/scheduled/*` cron endpoints.
 *
 * `requireScheduledSecret` gates them (a per-process secret when
 * SCHEDULED_TASK_SECRET is unset, so an outside caller is always refused).
 * This ceiling is the second line: it stops anyone hammering the gate.
 *
 * A real scheduler hits these once a day. Ten a minute leaves that untouched.
 */
export const scheduledTaskLimiter = rateLimit({
  windowMs: 60_000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKey,
  handler: (_req: Request, res: Response) => {
    res.status(429).json({ ok: false, error: "Too many scheduled-task calls from this address." });
  },
  skip: () => process.env.NODE_ENV === "test",
});

/**
 * Mount BEFORE the tRPC middleware AND before the route handlers being limited.
 *
 * ⚠️ Express runs middleware in REGISTRATION order. This used to be called at
 * index.ts:127, after registerEmailTrackingRoutes at :112 — fine while it only
 * touched /api/trpc (mounted later still), but a limiter registered after
 * `app.post("/api/scheduled/...")` never runs at all. It would have looked
 * mounted, reported nothing, and limited nothing: dead middleware, the same
 * shape as the dead wiring swept out of this repo already. The call site moved
 * up with the routes, and `_core/index.test.ts` fails if it drifts back down.
 */
/**
 * The xAI voice webhook (`/api/voice/xai/webhook`).
 *
 * Unauthenticated by nature: every request is checked against every active
 * agent's signing secret before it is turned away, so an unlimited caller
 * gets that work done for free. One xAI delivery per incoming call; 120 a
 * minute is far past any real call volume (security audit 2026-10-04).
 */
export const voiceWebhookLimiter = rateLimit({
  windowMs: 60_000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKey,
  handler: (_req: Request, res: Response) => {
    res.status(429).json({ ok: false, error: "Too many webhook calls from this address." });
  },
  skip: () => process.env.NODE_ENV === "test",
});

export function registerPublicRateLimits(app: Express): void {
  app.use("/api/track", (req: Request, res: Response, next: NextFunction) =>
    trackBeaconLimiter(req, res, next),
  );
  app.use("/api/scheduled", (req: Request, res: Response, next: NextFunction) =>
    scheduledTaskLimiter(req, res, next),
  );
  app.use("/api/voice", (req: Request, res: Response, next: NextFunction) =>
    voiceWebhookLimiter(req, res, next),
  );
  app.use("/api/trpc", (req: Request, res: Response, next: NextFunction) => {
    // Model spend first (publicTrpcLimiters): it is the tighter concern and
    // the higher ceiling.
    runLimiters(publicTrpcLimiters(req.path ?? ""), req, res, next);
  });
}
