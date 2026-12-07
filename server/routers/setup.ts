/**
 * setup — what this workspace has set up (layout step 6, 2026-12-07): the
 * four-step checklist on Home and the pages the rail tucks away until they
 * are in use. Booleans only; see services/setupState.
 */
import { router } from "../_core/trpc";
import { workspaceProcedure } from "../_core/workspace";
import { getSetupState } from "../services/setupState";

export const setupRouter = router({
  status: workspaceProcedure.query(({ ctx }) => getSetupState(ctx.workspace.id)),
});
