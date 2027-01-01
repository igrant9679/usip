/**
 * Home counts what is new and names what is older (2026-12-31).
 *
 * On the live data Home said 369 things needed the owner. About ten had come
 * in that month: 111 were tasks the AI drafted more than 90 days before, 220
 * were people in paused campaigns, and 14 were the paused campaigns. Each queue
 * now says how much of it came in during the last 30 days, the number adds
 * those, and the rest is one line with a link to each list.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, query: {} as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({}),
    attention: { summary: { useQuery: () => h.query } },
    meetings: { approveAndSend: { useMutation: () => ({ mutate: () => {}, isPending: false }) } },
  },
}));
vi.mock("wouter", async () => {
  const { createElement: el } = await import("react");
  return { Link: ({ href, children }: any) => el("a", { href }, children) };
});
vi.mock("@/components/usip/Common", () => ({ confirmAction: () => {} }));
vi.mock("@/lib/entityCache", () => ({ invalidateMeetingReads: () => {} }));
vi.mock("@/components/ui/button", async () => {
  const { createElement: el } = await import("react");
  return { Button: (p: any) => el("button", null, p.children) };
});

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { ATTENTION_DAYS, ATTENTION_QUEUES, attentionLabel, splitAttention, type AttentionQueueKey } from "@shared/attentionQueues";
import { AttentionPanel } from "../client/src/components/usip/AttentionPanel";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const WS = 2, FOREIGN = 9, ME = 1;
const DAY = 86_400_000;
const daysAgo = (d: number) => new Date(Date.now() - d * DAY);
const NEW = daysAgo(3), OLD = daysAgo(95);
const rows = (t: string) => h.db.rowsOf(t) as any[];
const summary = () => appRouter.createCaller({
  user: { id: ME, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext).attention.summary();

let id = 1;
const add = (table: string, o: Record<string, unknown>) => { rows(table).push({ id: id++, workspaceId: WS, ...o }); return id - 1; };
/** One waiting item of each kind, as its table holds it. */
const PUT: Record<AttentionQueueKey, (at: Date, ws?: number) => number> = {
  meetingsToClose: (at, ws = WS) => add("meetings", { workspaceId: ws, status: "scheduled", title: "Call", contactName: "Ida Test", scheduledAt: at, createdAt: OLD }),
  proposedMeetings: (at, ws = WS) => add("meetings", { workspaceId: ws, status: "proposed", title: "Intro", contactName: "Ada Test", contactEmail: "ada@example.org", createdAt: at }),
  unhandledReplies: (at, ws = WS) => add("email_replies", { workspaceId: ws, draftId: 1, campaignId: null, fromEmail: "pat@example.org", subject: "Re: Hello", receivedAt: at, handledAt: null, replyClass: null }),
  awayNotes: (at, ws = WS) => add("email_replies", { workspaceId: ws, draftId: 1, campaignId: null, fromEmail: "pat@example.org", subject: "Automatic reply", receivedAt: at, handledAt: null, replyClass: "out_of_office" }),
  // In a chat we wrote in first: a stranger's message is not a reply (services/replyScope.ts).
  socialReplies: (at, ws = WS) => {
    add("unipile_messages", { workspaceId: ws, direction: "outbound", chatId: "chat-1", createdAt: OLD });
    return add("unipile_messages", { workspaceId: ws, direction: "inbound", chatId: "chat-1", handledAt: null, createdAt: at });
  },
  areApprovals: (at, ws = WS) => add("prospect_queue", { workspaceId: ws, campaignId: 7, sequenceStatus: "pending", enrichmentStatus: "complete", enrichedAt: at, createdAt: OLD }),
  aiDrafts: (at, ws = WS) => add("email_drafts", { workspaceId: ws, status: "ai_pending_review", aiGenerated: true, sequenceId: null, subject: "A", toEmail: "a@example.org", createdAt: at }),
  sequenceDrafts: (at, ws = WS) => add("email_drafts", { workspaceId: ws, status: "pending_review", aiGenerated: true, sequenceId: 4, subject: "S", toEmail: "s@example.org", createdAt: at }),
  crmDrafts: (at, ws = WS) => add("email_drafts", { workspaceId: ws, status: "pending_review", aiGenerated: false, sequenceId: null, subject: "C", toEmail: "c@example.org", createdAt: at }),
  draftTasks: (at, ws = WS) => add("tasks", { workspaceId: ws, status: "draft", type: "social_touch", title: "Connect", createdAt: at }),
  chatFollowUps: (at, ws = WS) => add("tasks", { workspaceId: ws, status: "open", type: "follow_up", title: "Follow up: a visitor left chat without booking", description: "Suggested email: Hello", createdAt: at }),
  optimizationRecs: (at, ws = WS) => add("optimization_recommendations", { workspaceId: ws, status: "pending", createdAt: at }),
  campaignProposals: (at, ws = WS) => add("campaign_proposals", { workspaceId: ws, status: "pending", createdAt: at }),
  routingSuggestions: (at, ws = WS) => add("campaign_routing_suggestions", { workspaceId: ws, campaignId: 7, status: "pending", createdAt: at }),
};
const KEYS = Object.keys(ATTENTION_QUEUES) as AttentionQueueKey[];

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  h.query = {};
  id = 100;
  rows("workspaces").push({ id: WS, name: "W", slug: "w", ownerUserId: ME, archivedAt: null, plan: "trial" });
  rows("users").push({ id: ME, name: "Me", email: "o@example.com" });
  rows("workspace_members").push({ id: 1, workspaceId: WS, userId: ME, role: "admin", deactivatedAt: null, inviteToken: null, lastActiveAt: new Date() });
  rows("workspace_settings").push({ workspaceId: WS, timezone: "America/New_York" });
  rows("are_campaigns").push({ id: 7, workspaceId: WS, name: "Counties", status: "active", archivedAt: null });
});

describe("attention.summary", () => {
  it.each(KEYS)("%s: a new one is counted as needing you, an old one is named as older", async (key) => {
    PUT[key](NEW); PUT[key](OLD); PUT[key](OLD); PUT[key](NEW, FOREIGN);
    const s = await summary();
    expect(s[key]).toMatchObject({ count: 3, fresh: 1 });
    expect(s.totalNeedingYou).toBe(1);
    expect(s.older).toEqual({ days: ATTENTION_DAYS, count: 2, queues: [{ key, count: 2 }] });
  });

  it("a recommendation is an admin's to accept or dismiss, so nobody else is asked to", async () => {
    PUT.optimizationRecs(NEW); PUT.optimizationRecs(OLD); PUT.draftTasks(NEW);
    rows("workspace_members")[0].role = "manager";
    const s = await summary();
    expect(s.optimizationRecs).toEqual({ count: 0, fresh: 0 });
    expect(s.totalNeedingYou).toBe(1);
    expect(s.older.queues).toEqual([]);
    // Nor does the page offer them what it would only refuse.
    const page = read("client/src/pages/usip/AREPerformance.tsx");
    expect(page).toContain("const mayDecide = useWorkspaceRole().isAdmin;");
    expect(page.split("{mayDecide && <").length).toBe(4);
    expect(page).toContain('? "An admin decides which of these to apply."');
  });

  it("adds the new ones up, and lists the older ones the biggest first", async () => {
    for (const k of KEYS) PUT[k](NEW);
    for (let i = 0; i < 5; i++) PUT.draftTasks(OLD);
    for (let i = 0; i < 2; i++) PUT.unhandledReplies(OLD);
    const s = await summary();
    expect(s.totalNeedingYou).toBe(KEYS.length);
    expect(s.older).toEqual({ days: 30, count: 7, queues: [{ key: "draftTasks", count: 5 }, { key: "unhandledReplies", count: 2 }] });
  });

  it("the line is 30 days: 29 is new, 31 is older", async () => {
    PUT.draftTasks(daysAgo(29)); PUT.draftTasks(daysAgo(31));
    expect((await summary()).draftTasks).toEqual({ count: 2, fresh: 1 });
  });

  it("a person waits from when their research was done, or from when they were found if that is not known", async () => {
    const person = (enrichedAt: Date | null, createdAt: Date) => add("prospect_queue", { campaignId: 7, sequenceStatus: "pending", enrichmentStatus: "complete", enrichedAt, createdAt });
    person(NEW, OLD);   // found long ago, ready this week: new
    person(null, NEW);  // new
    person(null, OLD);  // older
    person(OLD, OLD);   // older
    const s = await summary();
    expect(s.areApprovals).toEqual({ count: 4, fresh: 2, byCampaign: [{ campaignId: 7, name: "Counties", count: 4, fresh: 2 }] });
  });

  it("a paused campaign is listed, and is not something that needs you", async () => {
    rows("are_campaigns").push({ id: 8, workspaceId: WS, name: "Schools", status: "paused", archivedAt: null });
    const s = await summary();
    expect(s.pausedCampaigns).toEqual([{ id: 8, name: "Schools" }]);
    expect(s.totalNeedingYou).toBe(0);
    expect(s.older.count).toBe(0);
  });

  it("a card's items are new ones too, so it never lists more than it counts", async () => {
    PUT.aiDrafts(OLD); PUT.aiDrafts(NEW); PUT.unhandledReplies(OLD); PUT.unhandledReplies(NEW);
    // Both addresses are valid, so only the date keeps the old one off the card.
    add("prospects", { firstName: "Ada", lastName: "Test", email: "ada@example.org", emailStatus: "valid", linkedContactId: null, linkedLeadId: null, createdAt: OLD, updatedAt: OLD });
    PUT.proposedMeetings(OLD);
    const newest = PUT.proposedMeetings(NEW);
    const s = await summary();
    expect(s.aiDrafts.items).toHaveLength(1);
    expect(s.unhandledReplies.items).toHaveLength(1);
    // No one-press approval of a meeting proposed 95 days ago.
    expect(s.proposedMeetings.items.map((m: { id: number }) => m.id)).toEqual([newest]);
    // The Dashboard's "Drafts awaiting review" is every draft, as before.
    expect(s.awaitingDrafts).toMatchObject({ count: 2 });
    expect(s.awaitingDrafts.items).toHaveLength(2);
  });

  it("a stranger's message is in neither", async () => {
    add("unipile_messages", { direction: "inbound", chatId: "chat-9", senderProviderId: "p9", handledAt: null, createdAt: NEW });
    add("unipile_messages", { direction: "inbound", chatId: "chat-9", senderProviderId: "p9", handledAt: null, createdAt: OLD });
    const s = await summary();
    expect(s.socialReplies).toEqual({ count: 0, fresh: 0 });
    expect(s.older.count).toBe(0);
  });

  it("an empty workspace has nothing new and nothing older", async () => {
    const s = await summary();
    expect(s.totalNeedingYou).toBe(0);
    expect(s.older).toEqual({ days: 30, count: 0, queues: [] });
    for (const k of KEYS) expect(s[k], k).toMatchObject({ count: 0, fresh: 0 });
  });
});

describe("the panel", () => {
  const show = async () => {
    h.query = { data: await summary(), error: null };
    return renderToStaticMarkup(createElement(AttentionPanel));
  };
  const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

  it("cards for what is new, one line for what is older, one for what is paused", async () => {
    PUT.unhandledReplies(NEW);
    for (let i = 0; i < 3; i++) PUT.draftTasks(OLD);
    PUT.unhandledReplies(OLD);
    for (let i = 0; i < 5; i++) rows("are_campaigns").push({ id: 20 + i, workspaceId: WS, name: `Paused ${i}`, status: "paused", archivedAt: null });
    const html = await show(), text = words(html);
    expect(text).toContain("Needs your attention 1 Last 24h:");
    expect(text).toContain("Replies to answer 1 ");
    expect(text).not.toContain("AI-drafted tasks 3");
    expect(text).toContain("Waiting more than 30 days: 3 AI-drafted tasks · 1 reply to answer");
    expect(text).toContain("Paused campaigns: Paused 0 · Paused 1 · Paused 2 · 2 more");
    expect(html).toContain('<a href="/v2/tasks">3 AI-drafted tasks</a>');
    expect(html).toContain('<a href="/are/campaigns/20">Paused 0</a>');
  });

  it("with only older things: nothing new, and where they are", async () => {
    PUT.optimizationRecs(OLD);
    const text = words(await show());
    expect(text).toContain("Nothing new needs you right now.");
    expect(text).not.toContain("All clear");
    expect(text).toContain("Waiting more than 30 days: 1 recommendation");
  });

  it("with nothing at all it is all clear, without an empty line below", async () => {
    const text = words(await show());
    expect(text).toContain("All clear — nothing needs you right now.");
    expect(text).not.toContain("Waiting more than");
    expect(text).not.toContain("Paused campaigns");
  });

  it("a campaign's line in a card counts its new people, and one with none is left out", async () => {
    rows("are_campaigns").push({ id: 8, workspaceId: WS, name: "Schools", status: "active", archivedAt: null });
    for (let i = 0; i < 4; i++) add("prospect_queue", { campaignId: 8, sequenceStatus: "pending", enrichmentStatus: "complete", enrichedAt: OLD, createdAt: OLD });
    PUT.areApprovals(NEW); PUT.areApprovals(NEW); PUT.areApprovals(OLD);
    const text = words(await show());
    expect(text).toContain("Prospects to approve 2 2 in Counties Approve");
    expect(text).not.toContain("in Schools");
    expect(text).toContain("5 prospects to approve");
  });

  it("a failed check says so and can be tried again, instead of spinning for ever", () => {
    h.query = { data: undefined, error: { message: "x" }, refetch: () => {} };
    expect(words(renderToStaticMarkup(createElement(AttentionPanel)))).toBe("Couldn’t check what needs you. Try again");
    h.query = { data: undefined, error: null };
    expect(words(renderToStaticMarkup(createElement(AttentionPanel)))).toContain("Checking what needs you");
  });

  it("each older link opens the same page as the queue's card", () => {
    const panel = read("client/src/components/usip/AttentionPanel.tsx");
    for (const k of KEYS) {
      expect(panel, k).toContain(`{s.${k}.fresh > 0 && (`);
      const card = panel.slice(panel.indexOf(`{s.${k}.fresh > 0 && (`), panel.indexOf(`{s.${k}.fresh > 0 && (`) + 420);
      expect(card, k).toContain(`count={s.${k}.fresh}`);
      expect(card, k).toContain(`href="${ATTENTION_QUEUES[k].href}"`);
    }
  });
});

describe("the words", () => {
  it("one and many", () => {
    expect(attentionLabel("draftTasks", 1)).toBe("1 AI-drafted task");
    expect(attentionLabel("areApprovals", 1220)).toBe("1,220 prospects to approve");
  });

  it("splitAttention keeps new and older apart for every queue", () => {
    const none = Object.fromEntries(KEYS.map((k) => [k, { count: 0, fresh: 0 }])) as Record<AttentionQueueKey, { count: number; fresh: number }>;
    expect(splitAttention(none)).toEqual({ fresh: 0, older: { count: 0, queues: [] } });
    expect(splitAttention({ ...none, crmDrafts: { count: 4, fresh: 4 }, socialReplies: { count: 9, fresh: 2 } }))
      .toEqual({ fresh: 6, older: { count: 7, queues: [{ key: "socialReplies", count: 7 }] } });
  });

  it("the Dashboard's chip agrees with its number", () => {
    expect(read("client/src/pages/usip/Dashboard.tsx")).toContain('{attention!.totalNeedingYou === 1 ? "needs" : "need"} you');
  });
});
