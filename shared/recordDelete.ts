/**
 * What a deletion takes with it, in the words of the box that asks and of the
 * message afterwards (2027-01-01). The server cancels the open tasks about a
 * deleted record and ends the person's sequences (services/recordGone.ts).
 * Neither happened: a sequence went on filing "Follow up" about nobody, and on
 * 2026-12-31 LSI Media had forty-one tasks about records that were gone.
 */

/** accounts.delete: cascadeDeleteAccountDependents, and letGoOf for the contacts. */
export const COMPANY_DELETE_SCOPE = "along with its contacts, its deals and everything on them, and its customer record";

/** One more sentence for the box: a deal, a proposal or a company. */
export const OPEN_TASKS_GO = "Open tasks about it are cancelled.";
/** And a contact, a lead or several of them. */
export const PERSON_GOES = "Sequences stop writing to them, and open tasks about them are cancelled.";

export type LetGo = { tasksCancelled: number; sequencesStopped: number };

/** For the message afterwards: "Lead deleted" becomes "Lead deleted: 2 open tasks cancelled, stopped in 1 sequence". */
export function withLetGo(said: string, r: Partial<LetGo> | null | undefined): string {
  const n = (x: number, one: string) => `${x.toLocaleString("en-US")} ${one}${x === 1 ? "" : "s"}`;
  const also = [
    r?.tasksCancelled ? `${n(r.tasksCancelled, "open task")} cancelled` : null,
    r?.sequencesStopped ? `stopped in ${n(r.sequencesStopped, "sequence")}` : null,
  ].filter(Boolean);
  return also.length ? `${said}: ${also.join(", ")}` : said;
}
