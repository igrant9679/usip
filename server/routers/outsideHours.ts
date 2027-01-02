/**
 * outsideHours — sending outside business hours for a while (owner,
 * 2027-01-02). See @shared/outsideHours.
 *
 *   outsideHours.status   anyone in the workspace: is it on, until when, and
 *                         may this person change it
 *   outsideHours.waiting  admins: what would go the moment it is switched on
 *   outsideHours.start    admins: on for 1, 2, 4 or 8 hours
 *   outsideHours.stop     admins: off
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router } from "../_core/trpc";
import { adminWsProcedure, isAdminRole, workspaceProcedure } from "../_core/workspace";
import { OUTSIDE_HOURS_CHOICES, type OutsideHoursChoice } from "@shared/outsideHours";
import { readOutsideHours, startOutsideHours, stopOutsideHours, waitingForHours } from "../services/outsideHours";

export const outsideHoursRouter = router({
  status: workspaceProcedure.query(async ({ ctx }) => ({
    ...(await readOutsideHours(ctx.workspace.id)),
    canChange: isAdminRole(ctx.member.role),
  })),

  waiting: adminWsProcedure.query(({ ctx }) => waitingForHours(ctx.workspace.id)),

  start: adminWsProcedure
    .input(z.object({ hours: z.number().refine((h): h is OutsideHoursChoice => (OUTSIDE_HOURS_CHOICES as readonly number[]).includes(h), "Choose 1, 2, 4 or 8 hours.") }))
    .mutation(async ({ ctx, input }) => {
      const now = new Date();
      // Switched on while paused it would do nothing, then act by itself on Resume.
      if ((await readOutsideHours(ctx.workspace.id, now)).paused) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Outbound is paused for this workspace, so nothing would go. Resume it first." });
      }
      return { until: (await startOutsideHours(ctx.workspace.id, input.hours as OutsideHoursChoice, ctx.user.id, now)).toISOString() };
    }),

  stop: adminWsProcedure.mutation(async ({ ctx }) => {
    await stopOutsideHours(ctx.workspace.id, ctx.user.id);
    return { ok: true };
  }),
});
