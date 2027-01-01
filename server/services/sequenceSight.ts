/**
 * Who sees a sequence: a manager every one, anybody else the team's, their
 * own and those given to them. One rule for the list and for every other page
 * that names a sequence.
 */
import { rankOf } from "@shared/roleRank";

export function seesSequence(
  who: { role: string; userId: number },
  s: { visibility: string | null; ownerUserId: number | null; assignedToUserId: number | null },
): boolean {
  return rankOf(who.role) >= rankOf("manager") || s.visibility === "team" || s.ownerUserId === who.userId || s.assignedToUserId === who.userId;
}
