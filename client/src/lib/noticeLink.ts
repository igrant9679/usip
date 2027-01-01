import { RECORD_KINDS, taskRecordHref } from "./taskRecord";

type Notice = { relatedType?: string | null; relatedId?: number | null };

/** Notices about something with no page of its own open the list it is on. */
const LISTS: Record<string, { href: string; label: string }> = {
  task: { href: "/v2/tasks", label: "Open Tasks" },
  meeting: { href: "/v2/meetings", label: "Open Meetings" },
  introduction: { href: "/v2/inbox?tab=introductions", label: "Open Introductions" },
  email_draft: { href: "/v2/emails?status=awaiting", label: "Review the draft" },
  sending_account: { href: "/v2/settings/sending-accounts", label: "Open the mailbox settings" },
  icp_profile: { href: "/are/icp", label: "Open the ICP Agent" },
  places_budget: { href: "/v2/settings/integrations", label: "Open Integrations" },
  enrichment_sweep: { href: "/v2/settings/enrichment-sweep", label: "Open the sweep's settings" },
  team: { href: "/v2/settings/users-teams", label: "Open Users and teams" },
};

/**
 * Where a notice leads (2027-01-01). Email answers, campaigns, calls and failed
 * engines had a link; a notice about a proposal, a deal, a task, a meeting or a
 * mailbox was only a sentence, and the person went looking for it.
 */
export function noticeLink(n: Notice): { href: string; label: string } | null {
  const list = n.relatedType && Object.prototype.hasOwnProperty.call(LISTS, n.relatedType) ? LISTS[n.relatedType]! : null;
  if (list) return list;
  // What a client asked for is on a tab of the proposal.
  if (n.relatedType === "proposal_feedback" && n.relatedId) return { href: `/proposals/${n.relatedId}?tab=feedback`, label: "Read the request" };
  if (n.relatedType === "agreement" && n.relatedId) return { href: `/agreements/${n.relatedId}`, label: "Open the agreement" };
  const href = taskRecordHref(n);
  return href ? { href, label: `Open the ${RECORD_KINDS[n.relatedType!]}` } : null;
}
