/**
 * "I no longer work there" is no answer (owner, 2027-01-02).
 *
 * Such a notice made somebody "They answered", and a campaign looked as if it
 * had been heard. Nobody there answered. They are still not written to again.
 * The real poller, reports and lists run on the SQL fake; the people are made up.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "e".repeat(64);
  return { db: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./campaignCounters", async (a) => ({ ...(await a<typeof import("./campaignCounters")>()), bumpCampaignCounter: async () => {} }));
vi.mock("./routers/are/execution", async (a) => ({ ...(await a<typeof import("./routers/are/execution")>()), processSignal: async () => {} }));
vi.mock("./_core/activeMembers", async (a) => ({
  ...(await a<typeof import("./_core/activeMembers")>()), activeOwnerOrNull: async (_ws: number, u: number | null | undefined) => u ?? null, workspaceNotifyUserId: async () => 1,
}));

import { outreachHeadline, placeLine, type Outreach } from "@shared/outreach";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { processInboundReply } from "./inboundReplyPoller";
import { appRouter } from "./routers";
import { markAllLeaverNotices, markLeaverNotices } from "./services/leaverNotices";
import { saysItsSenderLeft } from "./services/namedInReply";
import { autoReplyOnlyPeople, onlySaysTheyLeft } from "./services/replyScope";
import { outcomeOf } from "./services/research/results";

const WS = 2, OTHER = 5, DAY = 86_400_000;
const ANN = "ann.lee@pine.example", LEFT = "I am no longer with Pine County. Please write to the front desk.", LEFT_CLASS = "already_left_company_or_not_right_person";
const rows = (t: string) => h.db.rowsOf(t) as any[];
const row = (t: string, id: number) => rows(t).find((r) => r.id === id);
const ago = (d: number) => new Date(Date.now() - d * DAY);
const api = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "a@ourfirm.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } }, res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const person = (id = 100, over: Record<string, unknown> = {}) => rows("prospects").push({
  id, workspaceId: WS, firstName: "Ann", lastName: "Lee", title: "Clerk", company: "Pine County", companyDomain: "pine.example", email: ANN, linkedinUrl: null, emailStatus: "valid", linkedLeadId: null, linkedContactId: null, accountId: null, fieldProvenance: null, ...over });
const reply = (id: number, over: Record<string, unknown> = {}) => {
  const r = {
    id, workspaceId: WS, draftId: null, campaignId: 7, prospectQueueId: null, answersLogId: null, sendingAccountId: 11, userId: 1, fromEmail: ANN, fromName: "Ann Lee", subject: "Re: Your spring fair",
    bodyText: LEFT, bodyHtml: null, receivedAt: ago(1), prospectId: null, contactId: null, leadId: null, accountId: null, replyClass: null, classifiedAt: null, handledAt: null, copyOf: null, saysLeft: null, ...over,
  };
  rows("email_replies").push(r);
  return r;
};
const asides = () => rows("activities").filter((a) => a.subject === "Old work address set aside");

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
  rows("workspaces").push({ id: WS, name: "Our Firm", slug: "f", ownerUserId: 1, archivedAt: null }, { id: OTHER, name: "Theirs", slug: "t", ownerUserId: 9, archivedAt: null });
  rows("workspace_settings").push({ id: 1, workspaceId: WS, notifyPolicy: null, stageMoveAutopilotMode: "off" });
  rows("users").push({ id: 1, name: "A", email: "a@ourfirm.example" });
  rows("sending_accounts").push({ id: 11, workspaceId: WS, name: "A", fromEmail: "a@ourfirm.example", enabled: true });
  rows("are_campaigns").push({ id: 7, workspaceId: WS, name: "Spring", ownerUserId: 1, status: "active" });
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("read from the email's words", () => {
  const says = (bodyText: string, subject = "Re: Your spring fair", bodyHtml: string | null = null) => saysItsSenderLeft({ fromName: "Ann Lee", subject, bodyText, bodyHtml });

  it.each([LEFT, "Ann Lee is no longer with the county.", "Please note that as of August 3 I have left my role as clerk."])("%s", (t) => expect(says(t)).toBe(true));
  it("in an email that is only HTML", () => expect(says("", "Re: Hi", `<div>${LEFT}</div>`)).toBe(true));
  it("in the subject alone, where a mail program puts it", () => {
    for (const s of ["No Longer with Pine County Re: Your spring fair", "I am no longer with Pine County", "I’m no longer employed by Pine County"]) expect(says("", s), s).toBe(true);
    for (const s of ["Re: No longer with Pine County", "No longer with your product: how do we cancel?", "No longer interested", "No longer part of the committee", "We are no longer with them", ""]) expect(says("", s), s).toBe(false);
  });
  it.each(["I'm not the right person. Try Dana Reyes.", "I am out of the office until Monday.", "Dana Reyes is no longer with us, I took over."])("not: %s", (t) => expect(says(t)).toBe(false));
});

describe("no answer, in any count", () => {
  const standing = async () => (await api().prospects.outreach({ id: 100 }))!;
  const listed = async () => (await api().prospects.matchingIds({ filter: { outreach: ["answered"] } })).ids;

  it.each([[null], [LEFT_CLASS], ["person_referral"], ["none_of_the_above"], ["unsubscribe"]])("their page and People's filter, sorted as %s", async (replyClass) => {
    person();
    reply(1, { replyClass, saysLeft: true });
    expect([(await standing()).answeredAt, await listed()]).toEqual([null, []]);
  });

  it.each([["willing_to_meet"], ["follow_up_question"], ["not_interested"]])("\"I have left, but …\" sorted as %s is their own word", async (replyClass) => {
    person();
    const r = reply(1, { replyClass, saysLeft: true });
    expect([(await standing()).answeredAt, await listed()]).toEqual([r.receivedAt, [100]]);
  });

  it("\"I'm not the right person\" is an answer, and so is an email nobody has read for it yet", async () => {
    person();
    for (const saysLeft of [false, null]) {
      rows("email_replies").length = 0;
      const r = reply(1, { replyClass: LEFT_CLASS, bodyText: "I'm not the right person. Try Dana Reyes.", saysLeft });
      expect([(await standing()).answeredAt, await listed()], String(saysLeft)).toEqual([r.receivedAt, [100]]);
    }
  });

  it("the campaign people who only sent such a notice", async () => {
    reply(1, { prospectQueueId: 501, replyClass: LEFT_CLASS, saysLeft: true });
    reply(2, { prospectQueueId: 502, saysLeft: true });
    reply(3, { prospectQueueId: 503, replyClass: "willing_to_meet", saysLeft: true });
    reply(4, { prospectQueueId: 504, replyClass: LEFT_CLASS, saysLeft: true });
    reply(5, { prospectQueueId: 504, bodyText: "Write to my home address.", saysLeft: false });
    reply(6, { prospectQueueId: 505, replyClass: LEFT_CLASS, saysLeft: false });
    expect((await autoReplyOnlyPeople(h.db, WS, 7)).sort()).toEqual([501, 502]);
  });

  it("the research results", () => {
    const sent = [{ stepIndex: 0, messageContent: null, executedAt: ago(2) }], signal = [{ signalType: "email_reply", sentiment: "neutral", processedAt: ago(1) }];
    const replied = (...r: Array<{ replyClass: string | null; saysLeft: boolean | null }>) => outcomeOf(sent, signal, r).replied;
    expect(replied({ replyClass: LEFT_CLASS, saysLeft: true })).toBe(false);
    expect(replied({ replyClass: LEFT_CLASS, saysLeft: false })).toBe(true);
    expect(replied({ replyClass: null, saysLeft: true }, { replyClass: null, saysLeft: null })).toBe(true);
    expect([onlySaysTheyLeft({ saysLeft: true, replyClass: "willing_to_meet" }), onlySaysTheyLeft({ saysLeft: null }), onlySaysTheyLeft({ saysLeft: true })]).toEqual([false, false, true]);
  });

  it("the results page asks for the mark", () => {
    expect(readFileSync(join(__dirname, "services/research/results.ts"), "utf8")).toMatch(/saysLeft: emailReplies\.saysLeft[\s\S]*saysLeft: x\.saysLeft/);
  });

  it("it stays in the Inbox until somebody deals with it", async () => {
    reply(1, { replyClass: LEFT_CLASS, classifiedAt: new Date(), saysLeft: true });
    expect((await api().conversations.list({ filter: "unhandled" })).map((r) => r.id)).toEqual([1]);
    expect(await api().conversations.stats()).toMatchObject({ total: 1, unhandled: 1 });
  });
});

describe("their page says what it is", () => {
  const o = (over: Partial<Outreach>): Outreach => ({ places: [], sent: 1, lastSentAt: new Date("2026-11-20T15:00:00Z"), answeredAt: null, leftAt: null, addresses: [ANN], stop: null, ...over });
  const at = new Date("2026-11-21T15:00:00Z"), place = { kind: "campaign", state: "replied", parked: null, why: null } as const;

  it("the headline, and the line under the campaign that stopped", () => {
    expect(outreachHeadline(o({ leftAt: at }))).toBe("1 email from Velocity, the last on Nov 20, 2026. An email of Nov 21, 2026 says they no longer work there.");
    expect(outreachHeadline(o({ sent: 0, leftAt: at }))).toBe("Last written to on Nov 20, 2026, from a connected mailbox. An email of Nov 21, 2026 says they no longer work there.");
    expect(outreachHeadline(o({}))).toContain("No answer yet.");
    expect(outreachHeadline(o({ leftAt: at, answeredAt: at }))).toBe("They answered on Nov 21, 2026.");
    expect([placeLine(place, o({ leftAt: at })), placeLine(place, o({})), placeLine(place, o({ answeredAt: at })), placeLine(place)])
      .toEqual(["Stopped: they no longer work there", "Stopped when a reply came in", "They answered", "They answered"]);
    expect(placeLine({ ...place, state: "completed" }, o({ leftAt: at }))).toBe("Went through every step");
    expect(readFileSync(join(__dirname, "../client/src/components/usip/people/OutreachStanding.tsx"), "utf8")).toContain("{placeLine(p, o)}");
  });

  it("only of the address they have now", async () => {
    person();
    const r = reply(1, { saysLeft: true });
    reply(2, { fromEmail: "bo@pine.example", saysLeft: true, receivedAt: new Date() });
    reply(3, { workspaceId: OTHER, saysLeft: true, receivedAt: new Date() });
    reply(4, { saysLeft: false, replyClass: "out_of_office", receivedAt: new Date() });
    expect((await api().prospects.outreach({ id: 100 }))!.leftAt).toEqual(r.receivedAt);
    row("prospects", 100).email = "ann@home.example";
    expect((await api().prospects.outreach({ id: 100 }))!.leftAt).toBeNull();
  });
});

describe("as it arrives", () => {
  let n = 0;
  const arrives = async (over: Record<string, unknown> = {}) => {
    await processInboundReply({
      workspaceId: WS, sendingAccountId: 11, userId: 1, fromEmail: ANN, fromName: "Ann Lee", subject: "Re: Your spring fair", bodyText: LEFT, bodyHtml: "",
      messageId: `<left${++n}@x.example>`, inReplyTo: "", references: "", receivedAt: new Date(), ...over,
    } as Parameters<typeof processInboundReply>[0]);
    return rows("email_replies").at(-1);
  };
  const written = () => rows("prospect_queue").push({ id: 501, workspaceId: WS, campaignId: 7, email: ANN, firstName: "Ann", lastName: "Lee", sequenceStatus: "enrolled" });

  it("an answer to our email is marked, and nobody writes to that address again, sorted or not", async () => {
    person(); written();
    expect(await arrives()).toMatchObject({ saysLeft: true, campaignId: 7, replyClass: null });
    expect(row("prospects", 100)).toMatchObject({ emailStatus: "invalid", fieldProvenance: { email: { leftCompany: "Pine County" } } });
    expect(asides()).toHaveLength(1);
    // A second notice says nothing new.
    await arrives();
    expect(asides()).toHaveLength(1);
  });

  it("said in the subject alone", async () => {
    person(); written();
    expect(await arrives({ subject: "No Longer with Pine County Re: Your spring fair", bodyText: "" })).toMatchObject({ saysLeft: true });
    expect(row("prospects", 100).emailStatus).toBe("invalid");
  });

  it("any other answer is marked as not saying so, and changes no address", async () => {
    person(); written();
    expect(await arrives({ bodyText: "I'm not the right person. Try Dana Reyes." })).toMatchObject({ saysLeft: false });
    expect([row("prospects", 100).emailStatus, asides()]).toEqual(["valid", []]);
  });

  it("private mail is marked and nothing else", async () => {
    person();
    expect(await arrives({ subject: "News" })).toMatchObject({ saysLeft: true, campaignId: null, draftId: null });
    expect([row("prospects", 100).emailStatus, asides()]).toEqual(["valid", []]);
  });
});

describe("those that came before", () => {
  const marks = () => rows("email_replies").map((r) => [r.id, r.saysLeft]);

  it("answers and mail from People are read once; strangers' mail and other workspaces are left alone", async () => {
    person();
    reply(1);
    reply(2, { bodyText: "Can you call me?" });
    reply(3, { campaignId: null, subject: "No longer with Pine County Re: Hi", bodyText: "" });
    reply(4, { campaignId: null, fromEmail: "stranger@elm.example" });
    reply(5, { workspaceId: OTHER });
    reply(6, { campaignId: null, draftId: 31, fromEmail: "bo@elm.example", bodyText: "Thanks!" });
    reply(7, { campaignId: null, answersLogId: 41, fromEmail: "cy@elm.example", fromName: "Cy Ash", bodyText: "Cy Ash is no longer with the company." });
    expect(await markLeaverNotices(h.db, WS)).toEqual({ read: 5, left: 3 });
    expect(marks()).toEqual([[1, true], [2, false], [3, true], [4, null], [5, null], [6, false], [7, true]]);
    expect(await markLeaverNotices(h.db, WS)).toEqual({ read: 0, left: 0 });
  });

  it("whoever answered us with it is set aside, or they would stand among the people to write to again", async () => {
    person();
    reply(1);
    await markLeaverNotices(h.db, WS);
    expect(row("prospects", 100).emailStatus).toBe("invalid");
    expect(asides()).toHaveLength(1);
  });

  it("not for private mail, nor again where somebody has checked the address since", async () => {
    person();
    reply(1, { campaignId: null });
    person(101, { email: "bo@elm.example", fieldProvenance: { email: { leftCompany: "Elm" } } });
    reply(2, { fromEmail: "bo@elm.example", fromName: "Bo Ash" });
    await markLeaverNotices(h.db, WS);
    expect([row("prospects", 100).emailStatus, row("prospects", 101).emailStatus, asides()]).toEqual(["valid", "valid", []]);
    expect(marks()).toEqual([[1, true], [2, true]]);
  });

  it("more than one page of them, and two people with one address", async () => {
    person(); person(101);
    for (let i = 1; i <= 230; i++) reply(i, { campaignId: i % 2 ? 7 : null, bodyText: i === 230 ? LEFT : "Thanks!" });
    expect(await markLeaverNotices(h.db, WS)).toMatchObject({ left: 1 });
    expect(rows("email_replies").filter((r) => r.saysLeft === null)).toEqual([]);
    expect(rows("email_replies").filter((r) => r.saysLeft).map((r) => r.id)).toEqual([230]);
  });

  it("every workspace at startup, and one that fails doesn't stop the next", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    reply(1);
    reply(2, { workspaceId: OTHER });
    const select = h.db.select.bind(h.db);
    let asked = 0;
    // The first asks for the workspaces, the second for the first one's emails.
    h.db.select = (...a: any[]) => { if (++asked === 2) throw new Error("gone"); return select(...a); };
    await markAllLeaverNotices();
    expect(marks()).toEqual([[1, null], [2, true]]);
    expect(error).toHaveBeenCalledTimes(1);
    expect(readFileSync(join(__dirname, "_core/index.ts"), "utf8")).toMatch(/import\("\.\.\/services\/leaverNotices"\)\.then\(\(m\) => m\.markAllLeaverNotices\(\)\)[\s\S]{0,140}\}, 100_000\);/);
  });
});
