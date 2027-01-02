/**
 * Every live relationship with its health, the weakest first (owner,
 * 2027-01-01: relationships tracked in one view).
 *
 *   1. which companies are live, and which are not
 *   2. whose each one is
 *   3. the order, the reasons and the one next step
 *   4. a new one is not called neglected
 *   5. what the page shows and where it stands
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Router } from "wouter";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "r".repeat(64);
  const nothing = { mutate: () => {}, isPending: false };
  return { db: null as any, page: undefined as any, asked: [] as any[], nothing };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("@/lib/trpc", () => ({ trpc: {
  useUtils: () => ({}),
  relationshipHealth: { all: { useQuery: (i: any) => { h.asked.push(i); return h.page; } }, draftCheckIn: { useMutation: () => h.nothing }, putAwayCheckIn: { useMutation: () => h.nothing }, bringBackCheckIn: { useMutation: () => h.nothing } },
  crmPipelines: { stageLabels: { useQuery: () => ({ data: { proposal: "Proposal" } }) } },
  team: { list: { useQuery: () => ({ data: [{ userId: 7, name: "Tea Mate" }] }) } },
} }));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 1 } }) }));
vi.mock("@/hooks/useReadOnlyWorkspace", () => ({ useReadOnlyWorkspace: () => null }));
vi.mock("@/components/usip/ReplyComposer", () => ({ ReplyComposer: () => null }));
vi.mock("@/components/usip/Shell", () => ({
  Shell: ({ children }: any) => children, PageHeader: ({ title }: any) => title,
  EmptyState: ({ title, description, action }: any) => createElement("div", null, title, description, action), QueryError: ({ message }: any) => message,
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { invalidateStageIndex } from "./_core/stageSemantics";
import { invalidateArchivedWorkspaceCache } from "./_core/workspaceArchive";
import { liveRelationships } from "./services/relationships";
import Relationships, { RelationshipRow, stepPlace } from "../client/src/pages/usip/Relationships";

const WS = 2, OTHER = 9, ME = 1, MATE = 7, DAY = 86_400_000;
const NOW = Date.now();
const ago = (days: number) => new Date(NOW - days * DAY);
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
let nextId = 1000;
const company = (id: number, name: string, over: Record<string, unknown> = {}) => rows("accounts").push({ id, workspaceId: WS, name, ownerUserId: null, archivedAt: null, ...over });
const person = (id: number, accountId: number) => rows("contacts").push({ id, workspaceId: WS, accountId, firstName: "P", lastName: String(id), email: `p${id}@x.example` });
const deal = (id: number, accountId: number, over: Record<string, unknown> = {}) => rows("opportunities").push({ id, workspaceId: WS, accountId, name: `Deal ${id}`, stage: "proposal", ownerUserId: ME, stageEnteredAt: ago(40), updatedAt: ago(1), nextStep: null, ...over });
const customer = (accountId: number, over: Record<string, unknown> = {}) => rows("customers").push({ id: nextId++, workspaceId: WS, accountId, cmUserId: null, renewalStage: "early", ...over });
const answer = (over: Record<string, unknown>) => rows("email_replies").push({ id: nextId++, workspaceId: WS, fromEmail: "p@x.example", campaignId: 1, draftId: null, answersLogId: null, copyOf: null, accountId: null, contactId: null, replyClass: "willing_to_meet", receivedAt: ago(5), ...over });
const met = (over: Record<string, unknown>) => rows("meetings").push({ id: nextId++, workspaceId: WS, title: "Call", status: "completed", scheduledAt: ago(5), ownerUserId: ME, ...over });
const touched = (accountId: number, days: number) => rows("activities").push({ id: nextId++, workspaceId: WS, relatedType: "account", relatedId: accountId, type: "note", occurredAt: ago(days) });
const all = async (who: number | null = null) => (await liveRelationships(h.db, WS, who, NOW)).rows;
const ids = async (who: number | null = null) => (await all(who)).map((r) => r.accountId);

beforeEach(() => {
  invalidateStageIndex(WS);
  invalidateArchivedWorkspaceCache();
  nextId = 1000; h.asked = [];
  h.db = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS });
  rows("workspaces").push({ id: WS, name: "Brightwater", slug: "b", ownerUserId: ME, archivedAt: null, plan: "trial" });
  rows("crm_pipeline_stages").push({ id: 1, workspaceId: WS, key: "proposal", isWon: false, isLost: false }, { id: 2, workspaceId: WS, key: "won", isWon: true, isLost: false });
});

describe("which companies are live", () => {
  it("an open deal, a customer, an answer with interest or a question, a meeting that took place", async () => {
    for (const [id, name] of [[30, "Deal Co"], [31, "Client Co"], [32, "Answer Co"], [33, "Asked Co"], [34, "Met Co"], [35, "Met Them Co"], [36, "Silent Co"]] as const) company(id, name);
    deal(60, 30); customer(31);
    answer({ accountId: 32 }); person(43, 33); answer({ contactId: 43, replyClass: "follow_up_question" });
    met({ relatedType: "account", relatedId: 34 }); person(45, 35); met({ relatedType: "contact", relatedId: 45 });
    expect((await ids()).sort()).toEqual([30, 31, 32, 33, 34, 35]);
  });

  it("not a closed deal, a customer who left, a no, an old answer, nor a meeting still to come or called off", async () => {
    for (let id = 30; id <= 37; id++) company(id, `Co ${id}`);
    deal(60, 30, { stage: "won" }); customer(31, { renewalStage: "churned" });
    answer({ accountId: 32, replyClass: "not_interested" }); answer({ accountId: 33, receivedAt: ago(91) });
    met({ relatedType: "account", relatedId: 34, scheduledAt: ago(-3) }); met({ relatedType: "account", relatedId: 35, status: "cancelled" });
    met({ relatedType: "account", relatedId: 36, scheduledAt: ago(91) });
    // Mail that answers nothing we sent is no conversation.
    answer({ accountId: 37, campaignId: null });
    expect(await ids()).toEqual([]);
  });

  it("not an archived company, nor another workspace's", async () => {
    company(30, "Gone", { archivedAt: ago(1) }); deal(60, 30);
    company(31, "Theirs", { workspaceId: OTHER }); deal(61, 31, { workspaceId: OTHER }); customer(31, { workspaceId: OTHER });
    answer({ workspaceId: OTHER, accountId: 31 }); met({ workspaceId: OTHER, relatedType: "account", relatedId: 31 });
    // Nor ours because of something on another workspace's books.
    for (const id of [32, 33, 34]) company(id, `Ours ${id}`);
    customer(32, { workspaceId: OTHER }); answer({ workspaceId: OTHER, accountId: 33 }); met({ workspaceId: OTHER, relatedType: "account", relatedId: 34 });
    expect(await ids()).toEqual([]);
  });

  it("each company once, however many ways it is live", async () => {
    company(30, "Once"); deal(60, 30); deal(61, 30); customer(30); answer({ accountId: 30 });
    expect(await ids()).toEqual([30]);
    expect((await all())[0]).toMatchObject({ customer: true, deal: { id: 61 } });
  });
});

describe("whose", () => {
  it("the deal's owner, else the customer's manager, else the company's owner", async () => {
    company(30, "A", { ownerUserId: MATE }); deal(60, 30, { ownerUserId: ME }); customer(30, { cmUserId: MATE });
    company(31, "B", { ownerUserId: MATE }); customer(31, { cmUserId: ME });
    company(32, "C", { ownerUserId: ME }); customer(32);
    company(33, "D", { ownerUserId: MATE }); customer(33);
    company(34, "E"); customer(34);
    expect((await ids(ME)).sort()).toEqual([30, 31, 32]);
    expect(await ids(MATE)).toEqual([33]);
    expect(await ids()).toHaveLength(5);
  });

  it("the router asks for your own unless told everyone's", async () => {
    company(30, "A"); deal(60, 30, { ownerUserId: ME }); company(31, "B"); deal(61, 31, { ownerUserId: MATE });
    const api = appRouter.createCaller({
      user: { id: ME, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
      req: { protocol: "https", headers: { "x-workspace-id": String(WS) }, socket: { remoteAddress: "127.0.0.1" } }, res: { clearCookie: () => {}, setHeader: () => {} },
    } as unknown as TrpcContext).relationshipHealth;
    expect((await api.all({ who: "me" })).rows.map((r) => r.accountId)).toEqual([30]);
    expect((await api.all({ who: "all" })).rows).toHaveLength(2);
  });
});

describe("the order, the reasons and the next step", () => {
  it("the weakest first; of two alike, the one left longest", async () => {
    company(30, "Warm"); deal(60, 30, { stageEnteredAt: ago(3), nextStep: "Call" }); touched(30, 1);
    company(31, "Cold"); deal(61, 31); touched(31, 80);
    company(32, "Colder"); deal(62, 32); touched(32, 120);
    expect(await ids()).toEqual([32, 31, 30]);
  });

  it("says what else costs points, the worst first, three at most, and the step that mends the worst of all", async () => {
    company(30, "Cold"); deal(60, 30); touched(30, 40);
    const [r] = await all();
    expect(r.reasons).toEqual(["1 touch in 60 days", "No meeting or call in 60 days, and we wrote last", "No proposal in 90 days"]);
    expect(r.next).toEqual({ key: "recency", text: "Get in touch: a short check-in" });
  });
});

describe("a new one", () => {
  it("is new for a week where nobody has been in touch, last in the list, and then counts as left", async () => {
    company(30, "Fresh"); deal(60, 30, { stageEnteredAt: ago(6) });
    company(31, "Left"); deal(61, 31, { stageEnteredAt: ago(7) });
    company(32, "Well"); deal(62, 32, { stageEnteredAt: ago(1), nextStep: "Call" }); touched(32, 1);
    expect((await all()).map((r) => [r.name, r.band])).toEqual([["Left", "at_risk"], ["Well", "watch"], ["Fresh", "new"]]);
  });

  it("a customer nobody is on record with is no new one", async () => {
    company(30, "Client"); customer(30);
    expect((await all())[0].band).toBe("at_risk");
  });
});

describe("more than are scored at once", () => {
  it("those with an open deal come first, and the rest are counted", async () => {
    for (let i = 0; i < 304; i++) { company(2000 + i, `C${i}`); customer(2000 + i); }
    company(30, "Selling"); deal(60, 30);
    const r = await liveRelationships(h.db, WS, null, NOW);
    expect(r.rows).toHaveLength(300);
    expect(r.more).toBe(5);
    expect(r.rows.some((x) => x.accountId === 30)).toBe(true);
  });
});

const R = (over: Record<string, unknown> = {}) => ({
  accountId: 30, name: "Pike Co", score: 22, band: "at_risk", daysSinceTouch: 40, customer: false, deal: { id: 60, name: "Pike site", stage: "proposal" }, ownerUserId: ME,
  reasons: ["1 touch in 60 days", "No proposal in 90 days"], next: { key: "recency", text: "Get in touch: a short check-in" }, away: null, ...over,
}) as any;
const draw = (el: any, at = "/v2/companies/relationships", search = "") => renderToStaticMarkup(createElement(Router, { ssrPath: at, ssrSearch: search } as any, el));

describe("what a row shows", () => {
  const row = (over = {}, o: { owner?: string | null; readOnly?: boolean } = {}) => draw(createElement(RelationshipRow, { r: R(over), owner: o.owner ?? null, readOnly: !!o.readOnly }));

  it("the company, its deal and stage, the last contact, the score, the reasons and the step", () => {
    const html = row({}, { owner: "Tea Mate" });
    for (const s of ['href="/v2/companies/30"', 'href="/opportunities/60"', "(Proposal)", "Last contact 40 days ago", "22 · At risk", "1 touch in 60 days", "Next step:", "Draft a check-in", "Tea Mate"]) expect(html, s).toContain(s);
    expect(row({ customer: true })).toContain("Customer");
    expect(row({ daysSinceTouch: 1 })).toContain("Last contact 1 day ago");
    expect(row({ daysSinceTouch: 0 })).toContain("In touch today");
  });

  it("a new one has no score, no reasons and no check-in about a silence", () => {
    const html = row({ band: "new", daysSinceTouch: null });
    expect(html).toContain(">New<");
    expect(html).toContain("No contact yet");
    expect(html).not.toContain("22");
    expect(html).not.toContain("1 touch in 60 days");
    expect(html).not.toContain("Draft a check-in");
  });

  it("the step is taken where it belongs", () => {
    expect(stepPlace(R())).toBe("write");
    expect(stepPlace(R({ next: { key: "two_way", text: "Book a call" } }))).toBe("write");
    expect(stepPlace(R({ next: { key: "momentum", text: "x" } }))).toEqual({ href: "/opportunities/60", label: "Open the deal" });
    expect(stepPlace(R({ next: { key: "momentum", text: "x" }, deal: null }))).toEqual({ href: "/v2/companies/30", label: "Open the company" });
    expect(stepPlace(R({ band: "new" }))).toMatchObject({ label: "Open the deal" });
  });

  it("nothing is written from a workspace that may only be read", () => {
    expect(row({}, { readOnly: true })).not.toContain("Draft a check-in");
    expect(row({ next: { key: "momentum", text: "x" } }, { readOnly: true })).not.toContain("Snooze or delete");
    expect(row({ away: { until: null, byUserId: ME } }, { readOnly: true })).not.toContain("Bring it back");
  });

  it("each can be put away, whatever its step, and then says so in place of the step", () => {
    for (const key of ["recency", "momentum"]) expect(row({ next: { key, text: "x" } }), key).toContain('aria-label="Snooze or delete the check-in with Pike Co"');
    const away = row({ away: { until: null, byUserId: ME } });
    expect(away).toContain("Check-in deleted.");
    expect(away).toContain("Bring it back");
    expect(away).not.toContain("Next step:");
    expect(away).not.toContain("Draft a check-in");
  });
});

describe("the page", () => {
  const page = (data: any, search = "") => { h.page = { data, isError: false }; return draw(createElement(Relationships), undefined, search); };

  it("counts each kind, leaves out the empty ones, and shows one kind when asked", () => {
    const data = { rows: [R(), R({ accountId: 31, name: "Oak Co", band: "watch", score: 50 })], more: 0 };
    const html = page(data);
    expect(h.asked.at(-1)).toEqual({ who: "me" });
    expect(html).toContain('All <span class="tabular-nums">2</span>');
    expect(html).toContain('At risk <span class="tabular-nums">1</span>');
    expect(html).not.toContain("Healthy <span");
    const one = page(data, "health=watch&who=all");
    expect(h.asked.at(-1)).toEqual({ who: "all" });
    expect(one).toContain("Oak Co");
    expect(one).not.toContain("Pike Co");
    expect(one).toContain("Yours");
  });

  it("one put away is under its own choice and in none of the others", () => {
    const data = { rows: [R(), R({ accountId: 31, name: "Oak Co", away: { until: null, byUserId: ME } })], more: 0 };
    const html = page(data);
    expect(html).toContain('All <span class="tabular-nums">1</span>');
    expect(html).toContain('At risk <span class="tabular-nums">1</span>');
    expect(html).toContain('Put away <span class="tabular-nums">1</span>');
    expect(html).not.toContain("Oak Co");
    const away = page(data, "health=away");
    expect(away).toContain("Oak Co");
    expect(away).not.toContain("Pike Co");
    expect(page({ rows: [data.rows[1]], more: 0 })).toContain("All of them are put away right now.");
    expect(page({ rows: [data.rows[0]], more: 0 }, "health=away")).toContain("None of them is put away right now.");
  });

  it("says why it is empty, and offers everyone's", () => {
    expect(page({ rows: [], more: 0 })).toContain("Show everyone&#x27;s");
    const html = page({ rows: [], more: 0 }, "who=all");
    expect(html).toContain("No relationships yet");
    expect(html).not.toContain("Show everyone");
  });

  it("shows fifty at a time, and counts what was left out", () => {
    const html = page({ rows: Array.from({ length: 52 }, (_, i) => R({ accountId: i + 1, name: `C${i}` })), more: 3 });
    expect(html.match(/<li /g)).toHaveLength(50);
    expect(html).toContain("Show more (2 left)");
    expect(html).toContain("3 more companies are live");
  });

  it("a failed load says so", () => {
    h.page = { data: undefined, isError: true, error: { message: "No luck" } };
    expect(draw(createElement(Relationships))).toContain("No luck");
  });

  it("is a tab of Companies with a route of its own, before a company's page", () => {
    const app = read("client/src/App.tsx");
    const at = app.indexOf('<Route path="/v2/companies/relationships"><AuthGate><CompaniesHub tab="relationships" /></AuthGate></Route>');
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(app.indexOf('<Route path="/v2/companies/:id">'));
    expect(read("client/src/pages/usip/CompaniesHub.tsx")).toContain('{ id: "relationships", label: "Relationships"');
  });
});
