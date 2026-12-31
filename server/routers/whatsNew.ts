/**
 * What's new: when this person last looked at the banner, and marking it
 * seen. The entries themselves are in shared/whatsNew.ts. Per person, not per
 * workspace: the changes are to Velocity, the same in every workspace.
 */
import { eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { users } from "../../drizzle/schema";
import { getDb } from "../db";
import { protectedProcedure, router } from "../_core/trpc";

export const whatsNewRouter = router({
  status: protectedProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return { seenAt: null as Date | null, joinedAt: null as Date | null };
    const [row] = await db.select({ seenAt: users.whatsNewSeenAt, joinedAt: users.createdAt }).from(users).where(eq(users.id, ctx.user.id)).limit(1);
    return { seenAt: row?.seenAt ?? null, joinedAt: row?.joinedAt ?? null };
  }),

  markSeen: protectedProcedure.mutation(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const seenAt = new Date();
    await db.update(users).set({ whatsNewSeenAt: seenAt } as never).where(eq(users.id, ctx.user.id));
    return { seenAt };
  }),
});
