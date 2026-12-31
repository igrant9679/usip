import { NOT_ADMIN_ERR_MSG, SESSION_CHECK_ERR_MSG, UNAUTHED_ERR_MSG, UNEXPECTED_ERR_MSG } from '@shared/const';
import { inputMessage } from "@shared/inputMessage";
import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import type { TrpcContext } from "./context";
import { mergeRequestContext, noteVisitFailed } from "./requestContext";
import { clientIpOf } from "./clientIp";
import { checkerIssues, memberMessage } from "./memberError";

const t = initTRPC.context<TrpcContext>().create({
  transformer: superjson,
  // Database text and the language's own errors stay on the server (memberError.ts).
  // A refused form is a sentence; a page that knows its fields by better names
  // words the list itself (client/src/lib/trpcErrorMessage.ts).
  errorFormatter: ({ shape, error }) => {
    const failed = checkerIssues(error);
    const message = !failed ? memberMessage(error) : failed.refused ? inputMessage(failed.issues) : UNEXPECTED_ERR_MSG;
    return { ...shape, message, data: { ...shape.data, inputIssues: failed?.refused ? failed.issues.slice(0, 20) : null } };
  },
});

export const router = t.router;

/**
 * Establishes the per-request async context for EVERY procedure, public ones
 * included.
 *
 * 🔴 WHY THE BASE AND NOT `workspaceProcedure`. The per-user LLM ceiling in
 * `_core/llm.ts` keys on `getRequestUserId()`, which only `workspaceProcedure`
 * ever set — so an UNAUTHENTICATED call reaching `invokeLLM` had no key and the
 * ceiling returned without doing anything. The only thing bounding public model
 * spend was `METERED_PUBLIC_PROCEDURES` in `publicRateLimit.ts`: a hand-written
 * array of tRPC path substrings, with ONE entry in it. That is the same
 * maintenance hazard `llm.ts` explicitly refuses for the authenticated side —
 * "a path list has to be maintained, and the 48th call site would simply not be
 * on it" — and the public side was still a list.
 *
 * With the client IP in the store, the funnel can bound public calls by IP with
 * nothing to maintain, and the express limiter becomes a cheap early rejection
 * rather than the only control.
 */
const withRequestContext = t.middleware(async ({ ctx, next, path }) => {
  // Same derivation as the express limiters: `req.ip`, which Express computes
  // from X-Forwarded-For using the trusted hop count (_core/clientIp.ts).
  //
  // 2026-10-24 (audit "also urgent"): this used to take the FIRST entry of
  // X-Forwarded-For — a value the caller writes — so rotating the header put
  // every request in a fresh bucket. The same derivation is what Settings →
  // Security's IP allowlist judges (workspaceGateRefusal, since 2026-12-09):
  // one place reads the caller's address. llmRateLimit.test.ts pins it.
  const clientIp = clientIpOf(ctx.req);
  // The path is what a paid call made inside this request is reported under
  // (services/spend): "prospects.verifyEmail", not "unknown".
  const visit: { workspaceId?: number } = {};
  const result = await mergeRequestContext({ clientIp, feature: path, visit }, () => next());
  if (!result.ok) noteVisitFailed(result.error, visit);
  return result;
});

export const publicProcedure = t.procedure.use(withRequestContext);

/**
 * Refuse with "try again" (503) when the session could not be checked, before
 * a missing user is read as signed out. The client retries this one and never
 * sends anybody to the sign-in page for it.
 */
export function assertSessionChecked(ctx: Pick<TrpcContext, "sessionUnchecked">): void {
  if (ctx.sessionUnchecked) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: SESSION_CHECK_ERR_MSG });
}

const requireUser = t.middleware(async opts => {
  const { ctx, next } = opts;
  assertSessionChecked(ctx);

  if (!ctx.user) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
  }

  return next({
    ctx: {
      ...ctx,
      user: ctx.user,
    },
  });
});

export const protectedProcedure = publicProcedure.use(requireUser);

export const adminProcedure = publicProcedure.use(
  t.middleware(async opts => {
    const { ctx, next } = opts;
    assertSessionChecked(ctx);

    if (!ctx.user || ctx.user.role !== 'admin') {
      throw new TRPCError({ code: "FORBIDDEN", message: NOT_ADMIN_ERR_MSG });
    }

    return next({
      ctx: {
        ...ctx,
        user: ctx.user,
      },
    });
  }),
);
