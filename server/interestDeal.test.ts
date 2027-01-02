/**
 * An answer that shows interest starts the deal (owner, 2027-01-01: whoever
 * answers with interest moves into the sale).
 *
 *   1. off until an admin switches it on
 *   2. once, when the answer is sorted for the first time, as "willing to meet"
 *   3. never a second one where a deal is open, nor from mail nobody asked for
 *   4. owned by, and told to, whoever runs the campaign or has the mailbox
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "d".repeat(64);
  return { db: null as any, cls: "willing_to_meet" };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./_core/llm", async (a) => ({ ...(await a<typeof import("./_core/llm")>()), invokeLLM: async () => ({ choices: [{ message: { content: JSON.stringify({ replyClass: h.cls, sentiment: "positive", confidence: 90, reasoning: "r", suggestedReply: "s", returnsAt: "" }) } }] }) }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { invalidateStageIndex } from "./_core/stageSemantics";
import { invalidateArchivedWorkspaceCache } from "./_core/workspaceArchive";

const WS = 2, OTHER = 9, USER = 20, MAILBOX = 21, LEFT = 22, OMAR = 500, DAY = 86_400_000;
let role = "admin";
const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = (ws = WS) => appRouter.createCaller({
  user: { id: USER, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(ws) }, socket: { remoteAddress: "127.0.0.1" } },
  res: { clearCookie: () => {}, setHeader: () => {} },
} as unknown as TrpcContext);
const answer = (over: Record<string, unknown> = {}) => {
  const id = rows("email_replies").length + 1;
  rows("email_replies").push({
    id, workspaceId: WS, userId: MAILBOX, fromEmail: "omar@elm.example", fromName: "Omar Finch", subject: "Re: hello", bodyText: "Yes, let's talk.", receivedAt: new Date(Date.now() - DAY),
    draftId: 7, campaignId: null, answersLogId: null, prospectId: OMAR, prospectQueueId: null, contactId: null, leadId: null, accountId: null, replyClass: null, classifiedAt: null, ...over,
  });
  return id;
};
const sort = (id: number) => caller().conversations.classify({ id });
const on = () => { rows("workspace_settings")[0].replyStartsDeal = true; };
const deals = () => rows("opportunities");

function setUp() {
  invalidateStageIndex(WS);
  invalidateArchivedWorkspaceCache();
  h.cls = "willing_to_meet";
  h.db = makeSqlFakeDb({ realMembers: true });
  rows("workspaces").push({ id: WS, name: "Brightwater", slug: "b", ownerUserId: USER, archivedAt: null, plan: "trial" });
  rows("workspace_settings").push({ id: 1, workspaceId: WS, conversationAutopilotMode: "off", conversationAutopilotDailyCap: 100, conversationAutopilotLastRunAt: null, replyStartsDeal: false, notifyPolicy: null });
  for (const id of [USER, MAILBOX, LEFT]) {
    rows("users").push({ id, name: `User ${id}`, email: `u${id}@example.com`, role: "user" });
    rows("workspace_members").push({ id, workspaceId: WS, userId: id, role: id === USER ? role : "rep", deactivatedAt: id === LEFT ? new Date() : null });
  }
  rows("crm_pipelines").push({ id: 1, workspaceId: WS, name: "Sales", isDefault: true, sortOrder: 0, productId: null });
  for (const [id, key, over] of [[11, "lead_in", {}], [12, "signed", { isWon: true }], [13, "gone", { isLost: true }]] as const)
    rows("crm_pipeline_stages").push({ id, workspaceId: WS, pipelineId: 1, key, label: key, sortOrder: id, defaultWinProb: 20, isWon: false, isLost: false, ...over });
  rows("accounts").push({ id: 80, workspaceId: WS, name: "Elm Trust", domain: "elm.example" });
  rows("contacts").push({ id: 70, workspaceId: WS, accountId: 80, firstName: "Omar", lastName: "Finch", email: "omar@elm.example", personProspectId: OMAR });
  rows("prospects").push({ id: OMAR, workspaceId: WS, firstName: "Omar", lastName: "Finch", email: "omar@elm.example", company: "Elm Trust", companyDomain: "elm.example", accountId: 80, linkedContactId: null });
}
beforeEach(() => { role = "admin"; setUp(); });

describe("the deal it starts", () => {
  it("none until it is switched on", async () => {
    await sort(answer());
    expect(deals()).toEqual([]);
  });

  it("with its writer, at their company, in the first stage; whose mailbox it is owns it and is told", async () => {
    on();
    await sort(answer());
    expect(deals()).toHaveLength(1);
    expect(deals()[0]).toMatchObject({ workspaceId: WS, name: "Elm Trust", accountId: 80, stage: "lead_in", ownerUserId: MAILBOX });
    expect(rows("opportunity_contact_roles")).toEqual([expect.objectContaining({ opportunityId: deals()[0].id, contactId: 70 })]);
    expect(rows("notifications")).toEqual([expect.objectContaining({ userId: MAILBOX, relatedType: "opportunity", relatedId: deals()[0].id, title: "Omar Finch answered with interest: a deal has started" })]);
  });

  it("belongs to whoever runs the campaign, and to somebody here where they have left", async () => {
    on();
    rows("are_campaigns").push({ id: 3, workspaceId: WS, name: "C", ownerUserId: USER, status: "paused", productId: null });
    await sort(answer({ campaignId: 3, draftId: null }));
    expect(deals()[0].ownerUserId).toBe(USER);
    setUp(); on();
    rows("are_campaigns").push({ id: 3, workspaceId: WS, name: "C", ownerUserId: LEFT, status: "paused", productId: null });
    await sort(answer({ campaignId: 3, draftId: null }));
    expect(deals()).toHaveLength(1);
    expect([USER, MAILBOX]).toContain(deals()[0].ownerUserId);
  });

  it("also when a batch is sorted, by a press or by the Autopilot", async () => {
    on();
    answer();
    await caller().conversations.classifyRecent({ limit: 5 });
    expect(deals()).toHaveLength(1);
  });
});

describe("what starts none", () => {
  it("an answer that says anything else", async () => {
    on();
    for (const c of ["follow_up_question", "person_referral", "out_of_office", "already_left_company_or_not_right_person", "not_interested", "none_of_the_above"]) {
      h.cls = c;
      await sort(answer());
      expect(deals(), c).toEqual([]);
    }
  });

  it("the same answer sorted again, or a second answer while the deal is open", async () => {
    on();
    const id = answer();
    await sort(id);
    deals()[0].stage = "gone";
    await sort(id);
    expect(deals()).toHaveLength(1);
    deals()[0].stage = "lead_in";
    await sort(answer());
    expect(deals()).toHaveLength(1);
  });

  it("but one after their last deal was lost does start the next", async () => {
    on();
    await sort(answer());
    deals()[0].stage = "gone";
    await sort(answer());
    expect(deals()).toHaveLength(2);
  });

  it("where their company has an open deal: a person says whether it is the same", async () => {
    on();
    rows("opportunities").push({ id: 90, workspaceId: WS, accountId: 80, name: "D", stage: "lead_in", pipelineId: 1, value: "1.00" });
    await sort(answer());
    expect(deals()).toHaveLength(1);
  });

  it("where no company is known, and the sorting still stands", async () => {
    on();
    Object.assign(rows("prospects")[0], { company: null, companyDomain: null, accountId: null });
    rows("contacts").length = 0;
    const id = answer();
    await sort(id);
    expect(deals()).toEqual([]);
    expect(rows("email_replies")[0]).toMatchObject({ id, replyClass: "willing_to_meet" });
  });

  it("old mail, a stranger's, mail that answers nothing we sent, and a calendar's yes", async () => {
    on();
    await sort(answer({ receivedAt: new Date(Date.now() - 31 * DAY) }));
    await sort(answer({ prospectId: null, fromEmail: "nobody@nowhere.example" }));
    await sort(answer({ draftId: null, campaignId: null }));
    await sort(answer({ subject: "Accepted: Intro call" }));
    expect(deals()).toEqual([]);
  });

  it("a deal that can't be made leaves the answer sorted", async () => {
    on();
    rows("crm_pipeline_stages").length = 0;
    rows("crm_pipeline_stages").push({ id: 12, workspaceId: WS, pipelineId: 1, key: "signed", label: "signed", sortOrder: 1, defaultWinProb: 100, isWon: true, isLost: false });
    await sort(answer());
    expect(deals()).toEqual([]);
    expect(rows("email_replies")[0].replyClass).toBe("willing_to_meet");
  });
});

describe("the switch", () => {
  it("is an admin's, and leaves the Autopilot as it was", async () => {
    rows("workspace_settings")[0].conversationAutopilotMode = "approval";
    await caller().conversations.setAutopilotSettings({ startsDeals: true });
    expect(rows("workspace_settings")[0]).toMatchObject({ replyStartsDeal: true, conversationAutopilotMode: "approval" });
    expect((await caller().conversations.getAutopilotSettings()).startsDeals).toBe(true);
    await caller().conversations.setAutopilotSettings({ mode: "off" });
    expect(rows("workspace_settings")[0]).toMatchObject({ replyStartsDeal: true, conversationAutopilotMode: "off" });
    role = "manager"; setUp();
    await expect(caller().conversations.setAutopilotSettings({ startsDeals: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("counts for its own workspace only", async () => {
    rows("workspace_settings").push({ id: 2, workspaceId: OTHER, replyStartsDeal: true });
    await sort(answer());
    expect(deals()).toEqual([]);
  });

  it("stands under the Autopilot, for email, and a member sees who can change it", () => {
    const page = readFileSync(join(__dirname, "../client/src/pages/usip/ConversationsV2.tsx"), "utf8").replace(/\r\n/g, "\n");
    const at = page.indexOf('id="starts-deals"');
    expect(page.slice(at - 200, at)).toContain("{isEmail && (");
    expect(page.slice(at, at + 300)).toContain("disabled={!isAdmin ||");
    expect(page).toContain("An admin can change this.");
    // Nothing is classified by itself while the Autopilot is off: said there, or the switch seems broken.
    expect(page.slice(at, at + 1400)).toContain('{mode === "off" && " While the Autopilot is off, that is when somebody presses Classify with AI."}');
  });
});
