/**
 * What Home counts as needing you, and what it lists as older.
 *
 * Home added up everything that had ever been left waiting: on the live data
 * 369 things "needed" the owner, of which about ten had come in that month. A
 * number that never goes down is not read. So Home counts what came in during
 * the last ATTENTION_DAYS, and names the rest on one line below, each with a
 * link to its own page (2026-12-31).
 *
 * Paused campaigns are in neither: somebody paused them (only a person can, or
 * archiving does), so they are listed as paused, not as work to do.
 */
export const ATTENTION_DAYS = 30;

export const ATTENTION_QUEUES = {
  // Agreed, its time gone by, and nobody has said how it went (2027-01-01): "new" is when it was to take place.
  meetingsToClose: { href: "/v2/meetings?view=past", one: "past meeting without a result", many: "past meetings without a result" },
  proposedMeetings: { href: "/v2/meetings", one: "meeting to approve", many: "meetings to approve" },
  unhandledReplies: { href: "/v2/inbox", one: "reply to answer", many: "replies to answer" },
  awayNotes: { href: "/v2/inbox?filter=out_of_office", one: "away note", many: "away notes" },
  socialReplies: { href: "/v2/inbox?tab=social", one: "social reply to answer", many: "social replies to answer" },
  areApprovals: { href: "/are/approvals", one: "prospect to approve", many: "prospects to approve" },
  aiDrafts: { href: "/v2/emails?status=awaiting&source=ai_draft", one: "AI draft to review", many: "AI drafts to review" },
  sequenceDrafts: { href: "/v2/emails?status=awaiting&source=sequence", one: "sequence draft to review", many: "sequence drafts to review" },
  crmDrafts: { href: "/v2/emails?status=awaiting&source=crm", one: "CRM draft to review", many: "CRM drafts to review" },
  draftTasks: { href: "/v2/tasks", one: "AI-drafted task", many: "AI-drafted tasks" },
  chatFollowUps: { href: "/v2/tasks", one: "chat follow-up to approve", many: "chat follow-ups to approve" },
  optimizationRecs: { href: "/v2/analytics/campaign-results", one: "recommendation", many: "recommendations" },
  campaignProposals: { href: "/are", one: "proposed campaign", many: "proposed campaigns" },
  routingSuggestions: { href: "/are", one: "campaign suggestion", many: "campaign suggestions" },
} as const;

export type AttentionQueueKey = keyof typeof ATTENTION_QUEUES;

/** One queue: everything waiting in it, and how much of that came in during the last ATTENTION_DAYS. */
export type AttentionTally = { count: number; fresh: number };

/** What needs you now (the new ones), and what has waited longer, the biggest queue first. */
export function splitAttention(queues: Record<AttentionQueueKey, AttentionTally>): {
  fresh: number;
  older: { count: number; queues: { key: AttentionQueueKey; count: number }[] };
} {
  const keys = Object.keys(ATTENTION_QUEUES) as AttentionQueueKey[];
  const older = keys.map((key) => ({ key, count: queues[key].count - queues[key].fresh })).filter((q) => q.count > 0)
    .sort((a, b) => b.count - a.count);
  return {
    fresh: keys.reduce((s, k) => s + queues[k].fresh, 0),
    older: { count: older.reduce((s, q) => s + q.count, 0), queues: older },
  };
}

/** "111 AI-drafted tasks" */
export function attentionLabel(key: AttentionQueueKey, count: number): string {
  const q = ATTENTION_QUEUES[key];
  return `${count.toLocaleString("en-US")} ${count === 1 ? q.one : q.many}`;
}
