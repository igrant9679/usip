/**
 * Playbooks: ready-made starting points for a piece of outreach (owner,
 * 2026-12-27: "build the first five playbooks").
 *
 * Someone picks one, answers two or three questions, sees who it reaches and
 * who it leaves out, and gets a DRAFT made of parts Velocity already has:
 * tasks, a sequence, a campaign, or the Follow-up Autopilot's drafts. Nothing
 * here sends: a sequence and a campaign are made as drafts, a playbook's
 * sequence always waits for a person to review each email, and the follow-ups
 * are switched to Approve, never to Auto.
 *
 * This file is what the page and the server share: the list itself, the words
 * for why someone is left out, and the pure pieces (the emails, the due days).
 * The audiences are in server/services/playbooks.ts.
 */
import { publicHolidayOn } from "./publicHolidays";

export const PLAYBOOK_KEYS = ["opened_no_reply", "changed_jobs", "in_the_news", "new_audience", "after_event", "after_meeting"] as const;
export type PlaybookKey = (typeof PLAYBOOK_KEYS)[number];

export type PlaybookMakes = "tasks" | "sequence" | "campaign" | "drafts";

export interface PlaybookInfo {
  key: PlaybookKey;
  name: string;
  /** Who it is for, in one line. */
  who: string;
  /** When to reach for it. */
  when: string;
  makes: PlaybookMakes;
  /** What starting it leaves you with. */
  result: string;
  steps: [string, string, string];
  /** What has to be there first. */
  needs: string;
}

export const PLAYBOOKS: readonly PlaybookInfo[] = [
  {
    key: "opened_no_reply",
    name: "Opened but never replied",
    who: "People who opened several of your campaign emails and never answered.",
    when: "They have had your emails already, so a call or a LinkedIn message does more than another one. Some mail programs open emails by themselves, so treat an open as a reason to check, not as interest.",
    makes: "tasks",
    result: "A call or LinkedIn task for each person, spread over your working days.",
    steps: ["Choose how many opened emails count", "See who it reaches", "Get the tasks, a few a day"],
    needs: "Campaign emails that were opened, and a phone number or LinkedIn profile for each person.",
  },
  {
    key: "changed_jobs",
    name: "Changed jobs",
    who: "People you know who moved to a new company.",
    when: "Someone new in a role is often open to a fresh start, and they already know you.",
    makes: "sequence",
    result: "A draft sequence of three short emails, with everyone whose new address is valid already in it.",
    steps: ["See who moved", "Find the new addresses that are missing", "Review the sequence and activate it"],
    needs: "Job changes found by Velocity's LinkedIn checks, and a valid address at the new company.",
  },
  {
    key: "in_the_news",
    name: "In the news",
    who: "Companies that just got funding, launched something or have a new leader.",
    when: "News gives you a real reason to write today. Best within a few weeks, while it is still fresh.",
    makes: "campaign",
    result: "A draft campaign for the right people at those companies, with emails that open with the news.",
    steps: ["Search the news for an audience", "Find the right person at each company", "Review the campaign and start it"],
    needs: "A researched sector or a persona with job titles. Finding people you don't have yet can use credits; you see the most it can use first.",
  },
  {
    key: "new_audience",
    name: "Launch to a new audience",
    who: "One type of organization you haven't written to before, such as counties.",
    when: "A small first test with an audience, before you put more behind it.",
    makes: "campaign",
    result: "A draft campaign for 50 people: job titles, places and message guidance filled in, three emails a week apart.",
    steps: ["Choose the audience", "Say what you offer them", "Review the campaign and start it"],
    needs: "A researched sector or a persona with job titles.",
  },
  {
    key: "after_event",
    name: "After an event",
    who: "The people on a list from a conference, webinar or meeting.",
    when: "Best sent in the week after, while they still remember it.",
    makes: "sequence",
    result: "A draft sequence of three emails that name the event, with everyone whose address is valid already in it.",
    steps: ["Import the list, or choose one you have", "Name the event", "Review the sequence and activate it"],
    needs: "A people list or an import, with email addresses that have been checked.",
  },
  {
    key: "after_meeting",
    name: "After a meeting or proposal",
    who: "People you've met, sent a proposal to, or have an open deal with that went quiet.",
    when: "The follow-up is written for you every time, so nobody has to remember it.",
    makes: "drafts",
    result: "Follow-up drafts for you to approve, written as each one comes due.",
    steps: ["See what's due now", "Turn the drafts on", "Approve each one before it's sent"],
    needs: "Completed meetings, sent proposals or open deals in Velocity. An admin turns it on.",
  },
];

export const playbookInfo = (key: string): PlaybookInfo | undefined => PLAYBOOKS.find((p) => p.key === key);

/* ─── Why someone is left out ──────────────────────────────────────────── */

export const HELD_REASONS = {
  not_linked: "They have no record in People to put a task on",
  no_channel: "No phone number or LinkedIn profile for them",
  has_task: "They already have an open task",
  tasked_before: "This playbook gave them a task in the last 60 days",
  suppressed: "They asked not to be contacted, or are on a do-not-contact list",
  set_aside: "Archived in People, or marked as having left the company",
  company_do_not_contact: "Their company is marked do not contact now",
  in_sequence: "Already in a sequence",
  in_campaign: "A campaign is already working them",
  existing_business: "A customer, or named on an open deal",
  since_move: "They have been in a sequence since they moved",
  no_email: "No email address",
  needs_address: "Their new work address hasn't been found yet",
  old_company: "Their record still shows the old company",
  not_checked: "Their address hasn't been checked yet",
  not_valid: "Their address was checked and isn't marked valid",
  duplicate: "On the list twice",
  state_unknown: "Their record doesn't say which state their organization is in",
} as const;
export type HeldReason = keyof typeof HELD_REASONS;

export interface HeldBack { reason: HeldReason; count: number }

/** Reasons and counts, most people first. */
export function countHeld(reasons: Iterable<HeldReason>): HeldBack[] {
  const n = new Map<HeldReason, number>();
  for (const r of reasons) n.set(r, (n.get(r) ?? 0) + 1);
  return Array.from(n, ([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
}

/* ─── The choices each dialog offers ───────────────────────────────────── */

export const OPEN_COUNTS = [2, 3, 5] as const;
export const OPENED_WITHIN_DAYS = 180;
export const TASK_COUNTS = [10, 25, 50, 100] as const;
export const TASKS_PER_DAY = [3, 5, 10] as const;
export const MOVED_WITHIN_DAYS = [30, 90, 180] as const;
/** The most people one playbook puts into a sequence at once. */
export const SEQUENCE_PEOPLE_MAX = 500;
/** A first test, not a full campaign. */
export const NEW_AUDIENCE_PEOPLE = 50;
export const NEW_AUDIENCE_PER_DAY = 20;

/**
 * The calendar days a run of tasks falls due on: `perDay` on each working day,
 * starting with the next one after `today`. Weekends and public holidays are
 * passed over, so nothing falls due when nobody is there to do it.
 */
export function taskDueDays(count: number, perDay: number, today: { y: number; m: number; d: number }, timezone: string | null | undefined): string[] {
  const out: string[] = [];
  const each = Math.max(1, Math.floor(perDay));
  const day = new Date(Date.UTC(today.y, today.m - 1, today.d));
  while (out.length < count) {
    day.setUTCDate(day.getUTCDate() + 1);
    const y = day.getUTCFullYear(), m = day.getUTCMonth() + 1, d = day.getUTCDate();
    const dow = day.getUTCDay();
    if (dow === 0 || dow === 6 || publicHolidayOn(y, m, d, timezone)) continue;
    const key = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    for (let i = 0; i < each && out.length < count; i++) out.push(key);
  }
  return out;
}

/* ─── The emails ───────────────────────────────────────────────────────── */

export type PlaybookStep = { type: "email"; subject: string; body: string; emailMode: "typed" } | { type: "wait"; days: number };

const email = (subject: string, ...paragraphs: Array<string | null>): PlaybookStep => ({
  type: "email", emailMode: "typed", subject, body: paragraphs.filter((p): p is string => !!p).join("\n\n"),
});

/** What someone typed, as the middle of a sentence: one line, no merge braces, no closing punctuation. */
export function midSentence(text: string | null | undefined): string {
  return String(text ?? "").replace(/[{}]/g, "").replace(/\s+/g, " ").trim().replace(/[.,;:!?]+$/, "");
}

export function changedJobsSteps(opts: { help?: string | null } = {}): PlaybookStep[] {
  const help = midSentence(opts.help);
  return [
    email(
      "Congratulations on the new role",
      "Hi {{firstName|there}},",
      "I saw that you've moved to {{company}}. Congratulations! I hope the first few weeks are going well.",
      help ? `Once you're settled in, I'd be glad to help with ${help}.` : "Once you're settled in, I'd enjoy hearing what you're working on.",
      "Best,",
    ),
    { type: "wait", days: 7 },
    email(
      "How is it going at {{company}}?",
      "Hi {{firstName|there}},",
      "I know a new role keeps you busy, so I'll keep this short.",
      help ? `If ${help} is on your list this quarter, would 15 minutes be useful?` : "Is there anything on your list this quarter that I could help with?",
      "Best,",
    ),
    { type: "wait", days: 10 },
    email(
      "Whenever the time is right",
      "Hi {{firstName|there}},",
      "I'll leave it here for now. If I can be useful at {{company}} later on, just reply to this email and it will reach me.",
      "Best,",
    ),
  ];
}

export function afterEventSteps(opts: { event: string; met: boolean; offer?: string | null }): PlaybookStep[] {
  const event = midSentence(opts.event);
  const offer = midSentence(opts.offer);
  return [
    email(
      opts.met ? `Good to meet you at ${event}` : `Following up from ${event}`,
      "Hi {{firstName|there}},",
      opts.met ? `It was good to meet you at ${event}. I hope you got as much out of it as I did.` : `We were both at ${event}, and I was sorry not to meet you there.`,
      offer ? `I wanted to follow up about ${offer}. Is that something {{company|your team}} is looking at?` : "What are you working on at {{company|the moment}} that brought you there?",
      "Best,",
    ),
    { type: "wait", days: 4 },
    email(
      `One more thought from ${event}`,
      "Hi {{firstName|there}},",
      offer ? `Coming back to ${offer}: would a 15-minute call next week be useful?` : "Would a 15-minute call next week be useful? I'd like to hear more about your work.",
      "Best,",
    ),
    { type: "wait", days: 7 },
    email(
      `Last note after ${event}`,
      "Hi {{firstName|there}},",
      "I don't want to fill your inbox, so this is my last note about it. If the timing is better later, just reply and we'll pick it up from there.",
      "Best,",
    ),
  ];
}

/** The writers' guidance for a first campaign to people who don't know the sender. */
export function newAudienceGuidance(offer: string | null | undefined): string {
  const what = String(offer ?? "").replace(/\s+/g, " ").trim();
  return [
    "This audience has not heard from us before. In the first email, say in one line who we are and why we are writing to this kind of organization.",
    what ? `What we offer them: ${what}` : null,
    "Keep each email short and about one problem they are likely to have. End with one easy question. Never invent a result, a client or a number.",
  ].filter(Boolean).join("\n");
}

export function openedTaskTitle(kind: "call" | "linkedin", name: string, company: string | null | undefined, opens: number): string {
  const at = company?.trim() ? ` at ${company.trim()}` : "";
  return `${kind === "call" ? "Call" : "Message on LinkedIn:"} ${name}${at} (opened ${opens} of your emails)`.slice(0, 240);
}
