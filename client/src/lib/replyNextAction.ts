import { inviteStep, type InviteAnswer } from "@shared/inviteAnswer";

/**
 * The next thing a classified reply needs, in the words of what "Apply action"
 * does for its class (server/services/replyClassifier.ts applyReplyAction, run
 * by a person). Shown on every row of the one reply workspace (audit
 * 2026-10-20, F25), so a list of replies reads as a list of things to do.
 */
export type ReplyLike = {
  /** Their calendar's answer to an invite, when the reply is one. */
  invite?: InviteAnswer | null;
  /** The address they give for themselves now, while our record of them has the old one. */
  newAddress?: string | null;
  replyClass?: string | null;
  classifiedAt?: string | Date | null;
  handledAt?: string | Date | null;
  autoActionTaken?: string | null;
};

const NEXT: Record<string, string> = {
  willing_to_meet: "Propose a meeting",
  follow_up_question: "Answer their question",
  person_referral: "Contact who they referred",
  out_of_office: "Resume when they're back",
  already_left_company_or_not_right_person: "Mark them as left",
  not_interested: "Mark not interested",
  unsubscribe: "Suppress their address",
  none_of_the_above: "Read and decide",
};

/**
 * What pressing the button does, by class ("Apply action" said nothing). Null
 * where there is nothing to apply: the reply is only read and marked handled.
 */
const APPLY: Record<string, string> = {
  willing_to_meet: "Propose meeting",
  follow_up_question: "Create a task to answer",
  person_referral: "Add them, draft an intro",
  out_of_office: "Resume when they're back",
  already_left_company_or_not_right_person: "Mark them as left",
  not_interested: "Mark not interested",
  unsubscribe: "Stop emailing them",
};

/** A question whose task is filed. It waits all the same: the task answers nobody (server/services/questionTask.ts). */
const askedAndFiled = (r: ReplyLike) => r.replyClass === "follow_up_question" && r.autoActionTaken === "task_created";

/** An away note that gives a new address: resuming would write to the old one, so the address comes first. */
const addressFirst = (r: ReplyLike) => r.replyClass === "out_of_office" && !!r.newAddress;

export function applyLabelFor(r: ReplyLike): string | null {
  if (inviteStep(r.invite, r.replyClass)) return null;
  if (!r.classifiedAt || !r.replyClass) return "Classify and act";
  if (askedAndFiled(r)) return null;
  if (addressFirst(r)) return "Create a task to change it";
  return APPLY[r.replyClass] ?? null;
}

export function nextActionFor(r: ReplyLike): string {
  if (r.handledAt) return "Handled";
  const step = inviteStep(r.invite, r.replyClass);
  if (step) return step === "read" ? "Read their note" : "Nothing to answer";
  if (r.autoActionTaken && r.autoActionTaken !== "none" && !askedAndFiled(r)) return `Done: ${r.autoActionTaken.replace(/_/g, " ")}`;
  if (!r.classifiedAt || !r.replyClass) return "Classify it";
  if (addressFirst(r)) return "Change their email address";
  return NEXT[r.replyClass] ?? "Read and decide";
}
