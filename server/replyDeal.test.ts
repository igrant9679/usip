/**
 * The deal an answer belongs to (owner, 2027-01-01: whoever answers with
 * interest moves into the sale).
 *
 *   1. who wrote it is found as it was matched, by the campaign, or by address
 *   2. their open deal is named; one at their company is told apart from it
 *   3. a deal is offered after interest, a question or an unsorted answer only
 *   4. nobody else's workspace, and nothing for a stranger
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Router } from "wouter";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "d".repeat(64);
  return { db: null as any, shown: null as any, readOnly: false };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("@/lib/trpc", () => ({ trpc: {
  conversations: { dealOf: { useQuery: () => ({ data: h.shown }) } },
  crmPipelines: { stageLabels: { useQuery: () => ({ data: { lead_in: "First call" } }) } },
} }));
vi.mock("@/hooks/useReadOnlyWorkspace", () => ({ useReadOnlyWorkspace: () => h.readOnly }));
vi.mock("@/components/usip/StartDealDialog", () => ({ StartDealHereDialog: () => null }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { invalidateStageIndex } from "./_core/stageSemantics";
import { invalidateArchivedWorkspaceCache } from "./_core/workspaceArchive";
import { ReplyDeal, maySell } from "../client/src/components/usip/ReplyDeal";

const WS = 2, OTHER = 9, USER = 20, OMAR = 500;
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = (ws = WS) => appRouter.createCaller({
  user: { id: USER, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(ws) }, socket: { remoteAddress: "127.0.0.1" } },
  res: { clearCookie: () => {}, setHeader: () => {} },
} as unknown as TrpcContext);
const reply = (id: number, over: Record<string, unknown> = {}) => rows("email_replies").push({
  id, workspaceId: WS, fromEmail: "stranger@nowhere.example", prospectId: null, prospectQueueId: null, contactId: null, ...over,
});
const deal = (id: number, accountId: number, stage = "lead_in") => rows("opportunities").push({ id, workspaceId: WS, accountId, name: `Deal ${id}`, stage, pipelineId: 1, value: "100.00" });
const dealOf = (id: number) => caller().conversations.dealOf({ id });

beforeEach(() => {
  invalidateStageIndex(WS);
  invalidateArchivedWorkspaceCache();
  h.shown = null; h.readOnly = false;
  h.db = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS });
  rows("workspaces").push({ id: WS, name: "Brightwater", slug: "b", ownerUserId: USER, archivedAt: null, plan: "trial" });
  rows("crm_pipelines").push({ id: 1, workspaceId: WS, name: "Sales", isDefault: true, sortOrder: 0 });
  for (const [id, key, over] of [[11, "lead_in", {}], [12, "signed", { isWon: true }], [13, "gone", { isLost: true }]] as const)
    rows("crm_pipeline_stages").push({ id, workspaceId: WS, pipelineId: 1, key, label: key, sortOrder: id, defaultWinProb: 20, isWon: false, isLost: false, ...over });
  rows("accounts").push({ id: 80, workspaceId: WS, name: "Elm Trust", domain: "elm.example" });
  rows("contacts").push({ id: 70, workspaceId: WS, accountId: 80, firstName: "Omar", lastName: "Finch", email: "omar@elm.example", personProspectId: OMAR });
  rows("prospects").push({ id: OMAR, workspaceId: WS, firstName: "Omar", lastName: "Finch", email: "omar@elm.example", company: "Elm Trust", companyDomain: "elm.example", accountId: 80, linkedContactId: null });
});

describe("whose answer it is", () => {
  it("as matched on arrival, by the campaign it answers, by their contact, by their address", async () => {
    rows("prospect_queue").push({ id: 5, workspaceId: WS, campaignId: 1, personProspectId: OMAR, linkedOpportunityId: null });
    reply(1, { prospectId: OMAR }); reply(2, { prospectQueueId: 5 }); reply(3, { contactId: 70 }); reply(4, { fromEmail: "Omar@Elm.example" });
    for (const id of [1, 2, 3, 4]) expect((await dealOf(id))?.person, String(id)).toEqual({ id: OMAR, name: "Omar Finch" });
  });

  it("a campaign's row without its person falls back on the address", async () => {
    rows("prospect_queue").push({ id: 5, workspaceId: WS, campaignId: 1, personProspectId: null, linkedOpportunityId: null });
    reply(1, { prospectQueueId: 5, fromEmail: "omar@elm.example" });
    expect((await dealOf(1))?.person.id).toBe(OMAR);
  });

  it("nothing for a stranger, a person who is gone, or an answer of another workspace", async () => {
    reply(1); reply(2, { prospectId: 999 }); reply(3, { workspaceId: OTHER, prospectId: OMAR });
    expect(await dealOf(1)).toBeNull();
    expect(await dealOf(2)).toBeNull();
    expect(await dealOf(3)).toBeNull();
    expect(await dealOf(4)).toBeNull();
  });

  it("names them by address where People has no name", async () => {
    Object.assign(rows("prospects")[0], { firstName: "", lastName: "" });
    reply(1, { prospectId: OMAR });
    expect((await dealOf(1))?.person.name).toBe("omar@elm.example");
  });
});

describe("the deals it names", () => {
  it("theirs apart from the one at their company, and who a new one is with", async () => {
    deal(90, 80); deal(91, 80); deal(92, 80, "signed");
    rows("opportunity_contact_roles").push({ id: 1, workspaceId: WS, opportunityId: 90, contactId: 70 });
    reply(1, { prospectId: OMAR });
    const got = (await dealOf(1))!;
    expect(got.theirs.map((d) => d.id)).toEqual([90]);
    expect(got.atCompany.map((d) => d.id)).toEqual([91]);
    expect(got.company).toMatchObject({ id: 80, name: "Elm Trust" });
    expect(got.lacks).toEqual([]);
  });
});

describe("what the box shows", () => {
  const D = (id: number, closed = false) => ({ id, name: `Deal ${id}`, stage: closed ? "gone" : "lead_in", value: "100", closed });
  const person = { id: OMAR, name: "Omar Finch" };
  const show = (over: Record<string, unknown> | null, replyClass: string | null = "willing_to_meet") => {
    h.shown = over && { person, theirs: [], atCompany: [], company: { id: 80, name: "Elm Trust" }, isContact: true, lacks: [], ...over };
    return renderToStaticMarkup(createElement(Router, { ssrPath: "/v2/inbox" }, createElement(ReplyDeal, { replyId: 1, replyClass })));
  };

  it("their open deal and its stage, and no second one offered", () => {
    const html = show({ theirs: [D(90), D(93)], atCompany: [D(91)] });
    expect(html).toContain('href="/opportunities/90"');
    expect(html).toContain("First call");
    expect(html).toContain("and 1 more");
    expect(html).not.toContain("Deal 91");
    expect(html).not.toContain("Start a deal");
  });

  it("one at their company is called that, with a new one still offered", () => {
    const html = show({ atCompany: [D(91)] });
    expect(html).toContain("Open at Elm Trust");
    expect(html).toContain("Start a deal");
  });

  it("a closed deal is not theirs to go on with", () => {
    const html = show({ theirs: [D(94, true)] });
    expect(html).not.toContain("Deal 94");
    expect(html).toContain("No open deal with Omar Finch.");
  });

  it("offers one after interest, a question or an unsorted answer, and after nothing else", () => {
    for (const c of ["willing_to_meet", "follow_up_question", "none_of_the_above", null]) expect(show({}, c), String(c)).toContain("Start a deal");
    for (const c of ["not_interested", "unsubscribe", "out_of_office", "person_referral", "already_left_company_or_not_right_person"]) {
      expect(maySell(c), c).toBe(false);
      expect(show({}, c), c).toBe("");
      // A deal that is open already is still worth knowing.
      expect(show({ theirs: [D(90)] }, c), c).toContain("Deal 90");
    }
  });

  it("says what has to be added first, where to add it, and offers no button that would be refused", () => {
    const html = show({ lacks: ["company"] });
    expect(html).toContain("Add their company on");
    expect(html).toContain('href="/prospects/500"');
    expect(html).not.toContain("<button");
  });

  it("nothing for a stranger, nor an offer where nothing may be changed", () => {
    expect(show(null)).toBe("");
    h.readOnly = true;
    expect(show({})).toBe("");
    expect(show({ theirs: [D(90)] })).toContain("Deal 90");
  });
});

describe("where it stands", () => {
  it("an answer classified while it is open shows its class and draft there, and isn't opened again once closed", () => {
    const page = read("client/src/pages/usip/ConversationsV2.tsx");
    const sorted = page.split("trpc.conversations.classify.useMutation({")[1].split("onError:")[0];
    expect(sorted).toContain("utils.conversations.get.fetch({ id }, { staleTime: 0 })");
    expect(sorted).toContain("if (now) onSorted(now as Reply);");
    // Somebody's own words stay.
    expect(sorted).toContain("!answer.own && !reply?.handledAt) answer.setDraft(");
    expect(page).toContain("onSorted={(r) => setSelected((s) => (s?.id === r.id ? r : s))}");
  });

  it("in the box an email answer is read in, and is read again once a deal changes", () => {
    const box = read("client/src/pages/usip/ConversationsV2.tsx").split("function ReplyDialog(")[1];
    expect(box).toContain("<ReplyDeal key={reply.id} replyId={reply.id} replyClass={reply.replyClass} />");
    const deals = read("client/src/lib/crmCache.ts").split("export function invalidateDealReads(")[1];
    expect(deals.slice(0, deals.indexOf(".then("))).toContain("utils.conversations.dealOf.invalidate()");
  });
});
