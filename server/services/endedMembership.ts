/**
 * endedMembership — what happens to a workspace after its membership ends
 * (Terms, section 17; owner, 2026-12-29).
 *
 *   · For 30 days it can be opened and exported, but not changed.
 *   · Then it is listed for the platform owner as due for deletion. Nothing
 *     deletes by itself: until a person does it, it stays read-only.
 *
 * Which workspaces: archived, with the membership behind them over. That
 * takes in every workspace sharing the ended one's plan, whoever archived it
 * and when. A workspace the platform owner reopened by hand is not archived,
 * so it is neither read-only nor listed. One an admin archived by hand while
 * its membership runs, or that never had one, is not touched by any of this.
 */
import { asc, eq, inArray, isNotNull } from "drizzle-orm";
import { membershipLinks, users, workspaces } from "../../drizzle/schema";
import { dueForDeletion, readOnlyWindow, type ReadOnlyWindow } from "@shared/membership";
import { getDb } from "../db";
import { workspaceNotifyUserId } from "../_core/activeMembers";
import { endedMembershipOf, workspacesSharing } from "./allowanceSharing";

/** The read-only window of this workspace, or null when it has none. Throws when the membership cannot be read. */
export async function readOnlyWindowOf(workspace: { id: number; archivedAt?: unknown }): Promise<ReadOnlyWindow | null> {
  if (!workspace.archivedAt) return null;
  const ended = await endedMembershipOf(workspace.id);
  return ended && readOnlyWindow(ended.endedAt, new Date(workspace.archivedAt as Date | string));
}

export type EndedWorkspace = {
  id: number;
  name: string;
  window: ReadOnlyWindow;
  due: boolean;
  /** Who is written to: the workspace's owner, and the member who paid when that is someone else. */
  people: Array<{ userId: number; email: string; name: string | null }>;
};

/** Every workspace whose membership is over and that is closed for it, the soonest due first. Throws when it cannot be read. */
export async function endedWorkspaces(now: Date = new Date()): Promise<EndedWorkspace[]> {
  const db = await getDb();
  if (!db) return [];
  const links = await db.select({ workspaceId: membershipLinks.workspaceId }).from(membershipLinks).where(eq(membershipLinks.status, "ended"));
  if (links.length === 0) return [];
  const ids = new Set<number>();
  for (const { workspaceId } of links) {
    ids.add(workspaceId);
    for (const id of await workspacesSharing(workspaceId)) ids.add(id);
  }
  const archived = (await db
    .select({ id: workspaces.id, name: workspaces.name, archivedAt: workspaces.archivedAt })
    .from(workspaces)
    .where(isNotNull(workspaces.archivedAt))
    .orderBy(asc(workspaces.id)))
    .filter((w) => ids.has(w.id));

  const found: EndedWorkspace[] = [];
  for (const w of archived) {
    // Asked again per workspace: with two memberships behind one, both must be over.
    const ended = await endedMembershipOf(w.id);
    if (!ended) continue;
    const window = readOnlyWindow(ended.endedAt, new Date(w.archivedAt!));
    const userIds = Array.from(new Set([await workspaceNotifyUserId(w.id), ended.userId].filter((x): x is number => !!x)));
    const people = userIds.length === 0 ? [] : (await db
      .select({ userId: users.id, email: users.email, name: users.name })
      .from(users)
      .where(inArray(users.id, userIds)))
      .flatMap((u) => (u.email ? [{ ...u, email: u.email }] : []));
    found.push({ id: w.id, name: w.name, window, due: dueForDeletion(window, now), people });
  }
  return found.sort((a, b) => a.window.until.getTime() - b.window.until.getTime());
}
