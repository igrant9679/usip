/**
 * Meetings, Past (2026-12-31): an invite whose time went by unanswered was
 * listed nowhere on the page, and a meeting they had agreed to lost its "Mark
 * completed" with the hour, so none ever got a result. The page's rule runs as
 * it is; the router runs on the SQL fake. People are made up.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any, proposed: [] as any[] }));
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./services/meetingScheduler", async (a) => ({
  ...(await a<typeof import("./services/meetingScheduler")>()),
  proposeMeetingForProspect: async (...args: any[]) => { h.proposed.push(args); return 900; },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { answerLabel, isOver, offeredAgain, toClose, unanswered, type PastMeeting } from "../client/src/lib/pastMeetings";
import { appRouter } from "./routers";

const WS = 2, OTHER = 3, HOUR = 3_600_000, DAY = 24 * HOUR, NOW = Date.now();
const ANN = "ann@hillside.example", TITLE = "Intro call: Our Firm + Hillside";
const at = (ms: number) => new Date(NOW + ms);
const m = (id: number, over: Partial<PastMeeting> = {}): PastMeeting => ({ id, status: "invited", scheduledAt: at(-3 * DAY), createdAt: at(-9 * DAY), contactEmail: ANN, relatedType: "prospect", relatedId: 7, ...over });
const ids = (l: PastMeeting[]) => l.map((x) => x.id);

describe("what is left to say about a meeting whose time has gone by", () => {
  it("under Upcoming for the first hour, and then under Past: never in both, never in neither", () => {
    for (const status of ["invited", "scheduled", "rescheduled"]) for (const off of [-30 * DAY, -HOUR - 1000, -HOUR + 1000, DAY]) {
      const one = m(1, { status, scheduledAt: at(off) });
      expect(toClose([one], NOW).length + unanswered([one], NOW).length, `${status} ${off}`).toBe(off < -HOUR ? 1 : 0);
      expect(isOver(one, NOW)).toBe(off < -HOUR);
    }
    // The page's own Upcoming stops where these begin.
    expect(page).toContain("new Date(m.scheduledAt).getTime() >= now - 3600_000)");
  });

  it("agreed meetings ask for a result, latest first", () => {
    const list = [m(1, { status: "scheduled", scheduledAt: at(-9 * DAY) }), m(2, { status: "rescheduled", scheduledAt: at(-2 * DAY) }), m(3, { status: "completed" }), m(4, { status: "no_show" }), m(5, { status: "cancelled" }), m(6, { status: "proposed", scheduledAt: null }), m(7, { status: "scheduled", scheduledAt: null })];
    expect(ids(toClose(list, NOW))).toEqual([2, 1]);
    expect(unanswered(list, NOW)).toEqual([]);
  });

  it("a yes that came by email only is an agreed meeting too", () => {
    const yes = m(1, { answeredByEmail: "accepted" });
    expect(ids(toClose([yes], NOW))).toEqual([1]);
    expect(unanswered([yes], NOW)).toEqual([]);
  });

  it("says what they answered", () => {
    expect([m(1), m(1, { answeredByEmail: "declined", attendeeResponse: "tentative" }), m(1, { answeredByEmail: "tentative" }), m(1, { attendeeResponse: "tentative" }), m(1, { attendeeResponse: "none" })].map(answerLabel))
      .toEqual(["No answer", "Declined", "Maybe", "Maybe", "No answer"]);
  });

  it("knows a newer offer to the same person, by record or address", () => {
    const old = m(1), fresh = { createdAt: at(-DAY), status: "proposed", scheduledAt: null };
    expect(offeredAgain(old, [old, m(2, { ...fresh, contactEmail: "new@hillside.example" })], NOW)?.id).toBe(2);
    expect(offeredAgain(old, [old, m(3, { ...fresh, relatedId: 99, contactEmail: "ANN@hillside.example " })], NOW)?.id).toBe(3);
    // Someone else, one that is closed or over, or one from before.
    expect(offeredAgain(old, [old, m(4, { ...fresh, relatedId: 99, contactEmail: "bo@harbor.example" }), m(5, { ...fresh, status: "cancelled" }), m(6, { createdAt: at(-DAY) }), m(7, { ...fresh, createdAt: at(-20 * DAY) })], NOW)).toBeNull();
    // Two people without an address or a record are not one person.
    const bare = m(1, { contactEmail: null, relatedId: null });
    expect(offeredAgain(bare, [bare, m(2, { ...fresh, contactEmail: null, relatedId: null })], NOW)).toBeNull();
  });
});

const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "a@ourfirm.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } }, res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const meeting = (id: number, over: Record<string, unknown> = {}) => rows("meetings").push({
  id, workspaceId: WS, ownerUserId: 1, contactEmail: ANN, contactName: "Ann Hill", title: TITLE, status: "invited", inviteSent: true, scheduledAt: at(-3 * DAY),
  attendeeResponse: "none", relatedType: "prospect", relatedId: 7, disposition: null, minutes: null, createdAt: at(-9 * DAY), updatedAt: at(-9 * DAY), ...over,
});
const mail = (id: number, subject: string, over: Record<string, unknown> = {}) => rows("email_replies").push({
  id, workspaceId: WS, fromEmail: ANN, subject, bodyText: "", bodyHtml: null, receivedAt: at(-8 * DAY), meetingId: null, ...over,
});
const answers = async () => Object.fromEntries((await caller().meetings.list({})).map((x) => [x.id, x.answeredByEmail]));

describe("the answer their calendar emailed", () => {
  beforeEach(() => {
    h.db = makeSqlFakeDb({ realMembers: true });
    h.proposed = [];
    rows("workspaces").push({ id: WS, name: "Our Firm", slug: "f", ownerUserId: 1, archivedAt: null });
    rows("users").push({ id: 1, name: "A", email: "a@ourfirm.example" });
    rows("workspace_members").push({ id: 1, workspaceId: WS, userId: 1, role: "rep", deactivatedAt: null });
    rows("prospects").push({ id: 7, workspaceId: WS, firstName: "Ann", lastName: "Hill", email: ANN, emailStatus: "valid", emailVerifiedAt: at(-DAY) });
  });

  it("goes to the invite it is about; the newest counts", async () => {
    meeting(1); meeting(2, { contactEmail: "bo@harbor.example" });
    mail(10, `Accepted: ${TITLE} @ Thu Oct 8`); mail(11, `Declined: ${TITLE} @ Thu Oct 8`, { receivedAt: at(-7 * DAY) });
    mail(12, "Re: your email", { fromEmail: "bo@harbor.example" });
    expect(await answers()).toEqual({ 1: "declined", 2: null });
  });

  it("not another title, another workspace, or an answer from before the invite", async () => {
    meeting(1);
    mail(10, "Declined: Something else"); mail(11, `Declined: ${TITLE}`, { workspaceId: OTHER }); mail(12, `Declined: ${TITLE}`, { receivedAt: at(-20 * DAY) });
    expect(await answers()).toEqual({ 1: null });
  });

  it("under one title, the no belongs to the latest invite they had by then", async () => {
    meeting(1, { createdAt: at(-30 * DAY), scheduledAt: at(-20 * DAY) }); meeting(2, { status: "cancelled" });
    mail(10, `Declined: ${TITLE}`);
    expect(await answers()).toEqual({ 1: null, 2: null });
  });

  it("is looked up only for invites that went out and whose time is over", async () => {
    meeting(1, { scheduledAt: at(DAY) }); meeting(2, { status: "scheduled", title: "B" }); meeting(3, { inviteSent: false, title: "C" });
    mail(10, `Declined: ${TITLE}`); mail(11, "Declined: B"); mail(12, "Declined: C");
    expect(await answers()).toEqual({ 1: null, 2: null, 3: null });
  });

  it("offering new times drafts one proposal, and only one", async () => {
    meeting(1);
    expect(await caller().meetings.propose({ relatedId: 7 })).toEqual({ id: 900 });
    meeting(2, { status: "proposed", scheduledAt: null, inviteSent: null });
    await expect(caller().meetings.propose({ relatedId: 7 })).rejects.toThrow("already waiting under Proposals");
    rows("meetings").pop(); meeting(3, { status: "scheduled", scheduledAt: at(DAY) });
    await expect(caller().meetings.propose({ relatedId: 7 })).rejects.toThrow("It is under Upcoming.");
    rows("meetings").pop(); meeting(4, { status: "proposed", scheduledAt: null, relatedId: 8 }); meeting(5, { status: "proposed", scheduledAt: null, workspaceId: OTHER }); meeting(6, { status: "cancelled", scheduledAt: null });
    expect(await caller().meetings.propose({ relatedId: 7 })).toEqual({ id: 900 });
    expect(h.proposed).toHaveLength(2);
  });
});

const page = readFileSync("client/src/pages/usip/MeetingsV2.tsx", "utf8").replace(/\r\n/g, "\n");
const group = (id: string) => { const i = page.indexOf(`data-past-group="${id}"`); expect(i, id).toBeGreaterThan(-1); return page.slice(i, page.indexOf("</section>", i)); };

describe("the page", () => {
  it("asks how each agreed meeting went, and counts them on the tab", () => {
    expect(page).toContain('{ id: "past", label: "Past", badge: closeOut.length,');
    const g = group("to-close");
    expect(g).toContain("onClick={() => complete.mutate({ id: m.id })}><Check className=\"size-3.5\" /> It took place</Button>");
    expect(g).toContain('onClick={() => complete.mutate({ id: m.id, disposition: "no_show" })}>They didn\'t come</Button>');
  });

  it("offers new times to people who didn't say no and have no newer offer", () => {
    const g = group("no-answer");
    expect(g).toContain('{again ? (');
    expect(g).toContain(') : answer !== "Declined" && m.relatedType === "prospect" && m.relatedId ? (');
    expect(g).toContain('offerAgain.mutate({ relatedId: m.relatedId!, relatedType: "prospect" })');
    expect(page).toContain("const offerAgain = trpc.meetings.propose.useMutation({");
  });

  it("says there is nothing only when there is nothing", () => {
    expect(page).toContain('{view === "past" && past.length === 0 && closeOut.length === 0 && noAnswer.length === 0 && (');
  });

  it("on a phone the title keeps its width and the buttons go under it", () => {
    for (const id of ["to-close", "no-answer"]) {
      expect(group(id)).toContain('className="flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-2');
      expect(group(id)).toContain('<div className="min-w-[12rem] flex-1">');
    }
    // The two lists that were there before lost the title altogether.
    for (const id of ["past", "upcoming"]) {
      const i = page.indexOf(`<section data-meeting-view="${id}">`), list = page.slice(i, page.indexOf("</section>", i));
      expect(list, id).toContain('className="flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-2');
      expect(list, id).toContain('<div className="min-w-[12rem] flex-1">');
      expect(list, id).not.toMatch(/(?<!sm:)\bw-(32|40) /);
    }
  });
});
