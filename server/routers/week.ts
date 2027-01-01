/** Home's This week (owner, 2027-01-01). What is done there goes through the tasks', deals' and meetings' own routers. */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router } from "../_core/trpc";
import { workspaceProcedure } from "../_core/workspace";
import { getDb } from "../db";
import { buildWeek } from "../services/thisWeek";
import { wakeSnoozedTasks } from "./activities";
import { seesAllTasks } from "@shared/taskRules";
import { MAX_WEEKS } from "@shared/week";

export const weekRouter = router({
  /**
   * `who`: nobody named is you, 0 is everybody, else that person. Somebody
   * else's week is for who sees everybody's tasks (shared/taskRules); anyone
   * else gets their own, whatever the address says.
   */
  get: workspaceProcedure
    .input(z.object({ offset: z.number().int().min(-MAX_WEEKS).max(MAX_WEEKS).default(0), who: z.number().int().min(0).nullable().default(null) }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const userId = input.who == null || !seesAllTasks(ctx.member.role) ? ctx.user.id : input.who === 0 ? null : input.who;
      // As the task list does first: one whose snooze is over is open again, and late if its day went by.
      await wakeSnoozedTasks(db, ctx.workspace.id);
      return buildWeek(db, ctx.workspace.id, { offset: input.offset, userId });
    }),
});
