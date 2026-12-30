/**
 * accountVerification — the banner's Resend and the link's landing page
 * (audit 2026-10-20, F1). See services/accountEmailVerification.ts.
 *
 * Resend is protectedProcedure, not workspaceProcedure: the account that
 * most needs it is a stranger who has no workspace at all.
 */
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { users } from "../../drizzle/schema";
import { getDb } from "../db";
import { protectedProcedure, publicProcedure, router } from "../_core/trpc";
import { isLockedOut, noteFailure } from "../services/accountLockout";
import { accountToResend, confirmEmailVerification, isEmailVerificationPending, sendVerificationEmail } from "../services/accountEmailVerification";

/** Resends per account per lock window, from the banner and from a link's page together: each is an email to someone's inbox. */
export const MAX_VERIFY_RESENDS = 5;
const resendKey = (userId: number) => `verifyemail:${userId}`;

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

const ALREADY_CONFIRMED = { sent: false as const, alreadyVerified: true as const, message: "Your email is already confirmed." };

/** A link we can't match to an account: half-copied, not ours, or for an address the account no longer has. */
const deadLink = () => new TRPCError({
  code: "BAD_REQUEST",
  message: "This link doesn't work. If you've already confirmed your address, just sign in. If not, sign in and press Resend link for a new one.",
});

/** Mail the account another link, to its own address only. The ones already sent go on working. */
async function sendAnother(db: Db, userId: number) {
  const key = resendKey(userId);
  if (isLockedOut(key, Date.now(), MAX_VERIFY_RESENDS)) {
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "You've asked for several links in a short while. Wait 15 minutes, and check your spam folder for the ones already sent." });
  }
  noteFailure(key);
  const out = await sendVerificationEmail(db, userId);
  return out.sent
    ? { sent: true as const, alreadyVerified: false as const, message: "A new link is on its way. Check your inbox and spam folder." }
    : { sent: false as const, alreadyVerified: false as const, message: out.message };
}

const linkToken = z.object({ token: z.string().max(2000) });

export const accountVerificationRouter = router({
  /** The banner's button: another link, mailed to the account's own address. */
  resend: protectedProcedure.mutation(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [u] = await db
      .select({ emailVerifiedAt: users.emailVerifiedAt, emailVerifyTokenHash: users.emailVerifyTokenHash })
      .from(users)
      .where(eq(users.id, ctx.user.id))
      .limit(1);
    if (!isEmailVerificationPending(u)) return ALREADY_CONFIRMED;
    return sendAnother(db, ctx.user.id);
  }),

  /**
   * PUBLIC: the link's landing page calls this on a button press (a mail
   * scanner that fetches the link confirms nothing). The token is the
   * credential: it names the account and lasts a day. Opened again once the
   * address is confirmed, it says so. PRECONDITION_FAILED means the link is
   * ours but has run out, and the page offers a new one.
   */
  confirm: publicProcedure.input(linkToken).mutation(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const out = await confirmEmailVerification(db, input.token);
    if (out.state === "invalid") throw deadLink();
    if (out.state === "expired") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This link is more than a day old, so it no longer works." });
    return { ok: true as const, email: out.email, already: out.state === "already" };
  }),

  /**
   * PUBLIC: a new link, asked for from the page of one that ran out, by
   * someone who may not be signed in. The old link says whose account it is;
   * the new one goes only to that account's own address.
   */
  resendFromLink: publicProcedure.input(linkToken).mutation(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const account = await accountToResend(db, input.token);
    if (!account) throw deadLink();
    if (!account.pending) return ALREADY_CONFIRMED;
    return sendAnother(db, account.userId);
  }),
});
