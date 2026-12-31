/**
 * The one reply workspace's tabs (audit 2026-10-20, F25), and how a URL picks
 * one. Inbox, My Mailbox, Unified Inbox and Conversations were four pages; each
 * is now a tab or a view of /v2/inbox, and its old URL redirects to it
 * (lib/retiredRoutes.ts), so the old query strings are read here too:
 *
 *   ?tab=…                      the tab, when named
 *   ?channel=social | calls     the old Conversations channel
 *   ?reply=<id>                 a reply: its thread in the Mailbox tab when the
 *                               tab says mailbox, else the reply itself on the
 *                               Replies tab (Meetings links "the reply that
 *                               booked this" this way)
 *   ?filter=out_of_office       the Replies tab with only the away notes, or
 *   ?filter=unhandled           only those that need an answer (Home links both)
 *   ?view=chats                 the Social tab's live chats (the old Unified
 *                               Inbox) instead of its classified replies
 */
export const INBOX_TABS = [
  { key: "replies", label: "Replies" },
  // Step 3 (MissionForge review E2, I1-I3): known people's emails whose last
  // word is theirs, and who introduced whom.
  { key: "waiting", label: "Waiting on you" },
  { key: "introductions", label: "Introductions" },
  { key: "mailbox", label: "Mailbox" },
  { key: "social", label: "LinkedIn & social" },
  { key: "calls", label: "Calls" },
  { key: "notifications", label: "Notifications" },
] as const;

export type InboxTab = (typeof INBOX_TABS)[number]["key"];
export type SocialView = "replies" | "chats";

const isTab = (v: string | null): v is InboxTab => INBOX_TABS.some((t) => t.key === v);

export function inboxStateFrom(search: string): { tab: InboxTab; view: SocialView; replyId: number | null } {
  const q = new URLSearchParams(search.replace(/^\?/, ""));
  const named = q.get("tab");
  const channel = q.get("channel");
  const tab: InboxTab = isTab(named) ? named : channel === "social" ? "social" : channel === "calls" ? "calls" : "replies";
  const reply = q.get("reply");
  return {
    tab,
    view: q.get("view") === "chats" ? "chats" : "replies",
    replyId: reply && /^\d+$/.test(reply) ? Number(reply) : null,
  };
}

/** What the Replies tab's list opens on. */
export function replyFilterFrom(search: string): "out_of_office" | "unhandled" | "all" {
  const asked = new URLSearchParams(search.replace(/^\?/, "")).get("filter");
  return asked === "out_of_office" || asked === "unhandled" ? asked : "all";
}

/** The URL for a tab (and, on Social, a view). Other state is dropped on purpose: it belonged to the tab being left. */
export function inboxUrl(tab: InboxTab, view?: SocialView): string {
  if (tab === "replies") return "/v2/inbox";
  return `/v2/inbox?tab=${tab}${tab === "social" && view === "chats" ? "&view=chats" : ""}`;
}
