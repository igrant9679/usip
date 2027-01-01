/**
 * A reply that names somebody else is followed through (2026-12-31): the named
 * person goes into People at the sender's company, the one who left is not
 * written to again, and nothing is sent. Through the real procedures.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any, ai: [] as any[], asked: 0 }));
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async () => { h.asked++; const next = h.ai.shift(); if (!next) throw new Error("no AI here"); return { choices: [{ message: { content: JSON.stringify(next) } }] }; },
}));
vi.mock("./services/research/recipient", async (a) => ({ ...(await a<typeof import("./services/research/recipient")>()), researchUseFor: async () => ({ surface: "outreach" }) }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { applyLabelFor, nextActionFor } from "../client/src/lib/replyNextAction";
import { setAsidePeople } from "./services/personStanding";
import { classifyReply, REPLY_CLASSES } from "./services/replyClassifier";

const WS = 2, OTHER = 3;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const row = (t: string, id: number) => rows(t).find((r) => r.id === id);
const caller = (ws = WS) => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "a@ourfirm.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(ws), host: "app.example" } }, res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const LEFT = "I am no longer with Hillside High. Please direct any inquiries to Dana Reyes at dreyes@hillside.example.";
const AWAY = "I am away until Monday. For urgent matters contact Dana Reyes at dreyes@hillside.example.";
const reply = (id: number, over: Record<string, unknown> = {}) => {
  const r = {
    id, workspaceId: WS, draftId: null, campaignId: 40, prospectQueueId: null, sendingAccountId: 5, userId: 1, fromEmail: "pat.lowe@hillside.example", fromName: "Pat Lowe",
    subject: "Re: hello", bodyText: LEFT, bodyHtml: null, receivedAt: new Date("2026-12-01T10:00:00Z"), prospectId: 301, contactId: null, leadId: null, accountId: null,
    replyClass: "already_left_company_or_not_right_person", classifiedAt: new Date(), handledAt: null, copyOf: null, pausedEnrollmentIds: null, oooReturnsAt: null, autoActionTaken: null, ...over,
  };
  rows("email_replies").push(r);
  return r;
};

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "rep", [OTHER]: "rep" }, wsId: () => WS });
  h.ai = []; h.asked = 0;
  rows("workspaces").push({ id: WS, name: "Our Firm", slug: "f", ownerUserId: 1, archivedAt: null }, { id: OTHER, name: "Other", slug: "o", ownerUserId: 1, archivedAt: null });
  rows("users").push({ id: 1, name: "A", email: "a@ourfirm.example" });
  rows("sending_accounts").push({ id: 5, workspaceId: WS, userId: 1, fromEmail: "sales@ourfirm.example", enabled: true });
  rows("prospects").push({ id: 301, workspaceId: WS, firstName: "Pat", lastName: "Lowe", email: "pat.lowe@hillside.example", company: "Hillside High", companyDomain: "hillside.example", emailStatus: "valid", verificationStatus: "verified", fieldProvenance: null, linkedContactId: null, linkedLeadId: null });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the list says who a reply names", () => {
  it("with the person when they are in People already, and nothing for a plain reply", async () => {
    reply(1); reply(2, { bodyText: "Thanks, not now.", replyClass: "not_interested" });
    const list = await caller().conversations.list({});
    expect(list.find((r) => r.id === 1)!.named).toEqual([expect.objectContaining({ firstName: "Dana", lastName: "Reyes", email: "dreyes@hillside.example", personId: null })]);
    expect(list.find((r) => r.id === 2)!.named).toEqual([]);
    rows("prospects").push({ id: 500, workspaceId: WS, firstName: "Dana", lastName: "Reyes", email: "dreyes@hillside.example" });
    expect((await caller().conversations.get({ id: 1 }))!.named[0]!.personId).toBe(500);
  });

  it("somebody of that address in another workspace is not theirs", async () => {
    reply(1);
    rows("prospects").push({ id: 501, workspaceId: OTHER, firstName: "Dana", lastName: "Reyes", email: "dreyes@hillside.example" });
    expect((await caller().conversations.get({ id: 1 }))!.named[0]!.personId).toBeNull();
  });
});

describe("Add to People", () => {
  const add = (over = {}) => caller().conversations.addNamed({ id: 1, email: "dreyes@hillside.example", firstName: "Dana", lastName: "Reyes", ...over });

  it("puts them at the sender's company, with the sentence on their timeline, and sends and asks nothing", async () => {
    reply(1, { bodyText: AWAY, replyClass: "out_of_office" });
    const r = await add();
    expect(r).toMatchObject({ created: true, name: "Dana Reyes" });
    expect(row("prospects", r.personId)).toMatchObject({ workspaceId: WS, firstName: "Dana", lastName: "Reyes", email: "dreyes@hillside.example", company: "Hillside High", companyDomain: "hillside.example" });
    expect(row("prospects", r.personId).emailStatus ?? null).toBeNull();
    expect(rows("activities").filter((a) => a.relatedId === r.personId)).toEqual([expect.objectContaining({ relatedType: "prospect", subject: "Named by Pat Lowe in a reply", body: expect.stringContaining("For urgent matters contact Dana Reyes at dreyes@hillside.example.") })]);
    expect([rows("email_drafts").length, h.asked]).toEqual([0, 0]);
    // The one who is only away stays as they were.
    expect(row("prospects", 301).emailStatus).toBe("valid");
    const again = await add();
    expect(again).toMatchObject({ created: false, personId: r.personId });
    expect(rows("activities")).toHaveLength(1);
  });

  it("the name is the person's to correct", async () => {
    reply(1);
    expect(row("prospects", (await add({ firstName: "Danielle", lastName: "Reyes-Cole" })).personId)).toMatchObject({ firstName: "Danielle", lastName: "Reyes-Cole" });
  });

  it("only an address the reply holds, and only a reply of this workspace", async () => {
    reply(1); reply(2, { workspaceId: OTHER });
    await expect(add({ email: "someone@else.example" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(add({ id: 2 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(add({ firstName: " " })).rejects.toThrow();
    expect(rows("prospects")).toHaveLength(1);
  });

  it("an address at another company doesn't get the sender's company", async () => {
    reply(1, { replyClass: "person_referral", bodyText: "Our agency does this: Dana Reyes, dreyes@agency.example." });
    const p = row("prospects", (await add({ email: "dreyes@agency.example" })).personId);
    expect([p.company ?? null, p.companyDomain]).toEqual([null, "agency.example"]);
  });
});

describe("somebody who has left is not written to again", () => {
  const aside = async () => Array.from((await setAsidePeople(h.db, WS, { prospectIds: [301] })).prospectIds);
  const label = (replyClass: string) => h.ai.push({ replyClass, sentiment: "neutral", confidence: 90, reasoning: "", suggestedReply: "", returnsAt: "" });

  it.each(["already_left_company_or_not_right_person", "person_referral", "out_of_office"])("from the moment the reply is read, filed as %s, before anyone presses a button", async (cls) => {
    const r = reply(1, { classifiedAt: null, replyClass: null });
    expect(await aside()).toEqual([]);
    label(cls);
    await classifyReply(WS, r);
    expect(await aside()).toEqual([301]);
    expect(row("prospects", 301)).toMatchObject({ emailStatus: "invalid", fieldProvenance: { email: { leftCompany: "Hillside High" } } });
    expect(rows("activities").map((a) => a.subject)).toEqual(["Old work address set aside"]);
  });

  it("on every row that holds the address, not only the one the reply is filed under", async () => {
    rows("prospects").push({ ...row("prospects", 301), id: 302 }, { ...row("prospects", 301), id: 303, workspaceId: OTHER }, { ...row("prospects", 301), id: 304, email: "sam@hillside.example" });
    for (const prospectId of [301, null]) {
      for (const id of [301, 302]) Object.assign(row("prospects", id), { emailStatus: "valid", fieldProvenance: null });
      const r = reply(rows("email_replies").length + 1, { classifiedAt: null, prospectId });
      label("out_of_office");
      await classifyReply(WS, r);
      expect(rows("prospects").filter((p) => p.emailStatus === "invalid").map((p) => p.id)).toEqual([301, 302]);
    }
  });

  it("a shared inbox stays the others'", async () => {
    Object.assign(row("prospects", 301), { email: "office@hillside.example" });
    rows("prospects").push({ ...row("prospects", 301), id: 302, firstName: "Sam", lastName: "Orr" });
    const r = reply(1, { classifiedAt: null, fromEmail: "office@hillside.example" });
    label("out_of_office");
    await classifyReply(WS, r);
    expect([row("prospects", 301).emailStatus, row("prospects", 302).emailStatus]).toEqual(["invalid", "valid"]);
  });

  it("an away note, and a stranger taking over, change nothing", async () => {
    for (const bodyText of [AWAY, "Lee Moss is no longer with the firm. I have taken over."]) {
      const r = reply(rows("email_replies").length + 1, { classifiedAt: null, bodyText });
      label("out_of_office");
      await classifyReply(WS, r);
    }
    expect(await aside()).toEqual([]);
  });

  it("somebody of the same address in another workspace is left alone", async () => {
    Object.assign(row("prospects", 301), { workspaceId: OTHER });
    const r = reply(1, { classifiedAt: null, prospectId: null });
    label("out_of_office");
    await classifyReply(WS, r);
    expect(row("prospects", 301)).toMatchObject({ emailStatus: "valid", fieldProvenance: null });
    expect(rows("activities")).toEqual([]);
  });

  it("the button adds who took over and says so in the task", async () => {
    reply(1);
    expect(await caller().conversations.applyAction({ id: 1 })).toEqual({ action: "contact_flagged_departed" });
    expect(await aside()).toEqual([301]);
    const dana = rows("prospects").find((p) => p.email === "dreyes@hillside.example");
    expect(dana).toMatchObject({ firstName: "Dana", company: "Hillside High" });
    expect(rows("tasks")[0].description).toContain("They named Dana Reyes (dreyes@hillside.example), now in People");
    expect([rows("email_drafts").length, h.asked]).toEqual([0, 0]);
  });

  it("an address without a name goes in the task, not in People under a guess", async () => {
    reply(1, { bodyText: "I am no longer with Hillside. Write to dana.reyes@hillside.example or dr77@hillside.example." });
    await caller().conversations.applyAction({ id: 1 });
    expect(rows("prospects")).toHaveLength(1);
    expect(rows("tasks")[0].description).toContain("They gave another address: dana.reyes@hillside.example, dr77@hillside.example");
    // The box offers the name the address spells, for a person to check.
    expect((await caller().conversations.get({ id: 1 }))!.named.map((n) => [n.firstName, n.lastName, n.written])).toEqual([["Dana", "Reyes", false], ["", "", false]]);
  });

  it("an automatic \"I have left\" filed as an away note restarts no sequence", async () => {
    rows("enrollments").push({ id: 9, workspaceId: WS, status: "paused", resumeAt: null });
    reply(1, { replyClass: "out_of_office", pausedEnrollmentIds: [9] });
    expect((await caller().conversations.applyAction({ id: 1 })).action).toBe("contact_flagged_departed");
    expect(row("enrollments", 9).resumeAt).toBeNull();
    reply(2, { replyClass: "out_of_office", pausedEnrollmentIds: [9], bodyText: AWAY, fromEmail: "lee@hillside.example", fromName: "Lee Moss" });
    expect((await caller().conversations.applyAction({ id: 2 })).action).toBe("ooo_snoozed");
    expect(row("enrollments", 9).resumeAt).not.toBeNull();
  });
});

describe("a referral", () => {
  const refer = (e: Record<string, string>) => { reply(1, { replyClass: "person_referral" }); h.ai.push({ name: "", email: "", title: "", company: "", ...e }); return caller().conversations.applyAction({ id: 1 }); };

  it("arrives with the referrer's company, and an intro waits for review", async () => {
    expect((await refer({ name: "Dana Reyes", email: "dreyes@hillside.example", title: "Principal" })).action).toBe("referral_drafted");
    expect(rows("prospects").find((p) => p.email === "dreyes@hillside.example")).toMatchObject({ company: "Hillside High", companyDomain: "hillside.example", title: "Principal" });
    expect(rows("email_drafts")).toEqual([expect.objectContaining({ toEmail: "dreyes@hillside.example", status: "pending_review" })]);
  });

  it("an address the reply doesn't hold is never written to, and a name it doesn't hold is nobody", async () => {
    await refer({ name: "Dana Reyes", email: "dana@invented.example" });
    expect(rows("email_drafts")).toEqual([]);
    expect(rows("prospects").some((p) => p.email === "dana@invented.example")).toBe(false);
    rows("email_replies").length = 0;
    const before = rows("prospects").length;
    expect((await refer({ name: "Morgan Vale", email: "" })).action).toBe("task_created");
    expect(rows("prospects")).toHaveLength(before);
  });
});

describe("the button says what it does", () => {
  const r = (replyClass: string | null) => ({ replyClass, classifiedAt: replyClass ? new Date() : null });
  it("for every class, and there is none where nothing would happen", () => {
    for (const c of REPLY_CLASSES) {
      if (c === "none_of_the_above") expect(applyLabelFor(r(c))).toBeNull();
      else expect(applyLabelFor(r(c)), c).toMatch(/^[A-Z]/);
    }
    expect(applyLabelFor(r(null))).toBe("Classify and act");
    expect(nextActionFor(r("already_left_company_or_not_right_person"))).toBe("Mark them as left");
  });

  it("the reply box shows it, and a card for each person named", () => {
    const src = readFileSync(join(__dirname, "../client/src/pages/usip/ConversationsV2.tsx"), "utf8").replace(/\r\n/g, "\n");
    const box = src.slice(src.indexOf("function ReplyDialog("));
    expect(box).toContain("{applyLabelFor(reply) && (");
    expect(box).toContain("{(reply.named ?? []).map((n) => <NamedPerson key={n.email} replyId={reply.id} named={n} onAdded={onChanged} />)}");
    expect(src).not.toContain('"Apply action"');
  });
});
