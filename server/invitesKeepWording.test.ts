/**
 * A waiting proposal moves to new times in its own words (2026-12-31).
 *
 * When every time a proposal offered had passed, the nightly run had the model
 * write the whole invite again. One workspace had 154 waiting, some for four
 * months, and paid for about 17 rewrites every weekday; and a person's own
 * edits went with the old text. The invite names its times exactly as offered,
 * so the old are swapped for the new. Where that is not certain, the model is
 * asked, as before.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, asked: 0, duringCalendar: null as null | (() => void) };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db }));
vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async () => {
    h.asked++;
    return { choices: [{ message: { content: JSON.stringify({ title: "Rewritten", inviteMessage: "Rewritten by the model", reasoning: "", confidence: 50 }) } }] };
  },
}));
vi.mock("./services/calendarFreeBusy", async (a) => ({
  ...(await a<typeof import("./services/calendarFreeBusy")>()),
  liveCalendarBusy: async () => { h.duringCalendar?.(); return { busy: [], error: null }; },
}));

import { formatInZone } from "@shared/availability";
import { moveInviteTimes } from "@shared/proposalDates";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { regenerateStaleProposals } from "./services/meetingScheduler";

const NY = "America/New_York";
const OLD = ["2026-10-06T14:00:00.000Z", "2026-10-06T18:00:00.000Z", "2026-10-07T15:00:00.000Z"];
const NEW = ["2026-12-01T15:00:00.000Z", "2026-12-02T19:00:00.000Z", "2026-12-03T16:00:00.000Z"];
const f = (t: string) => formatInZone(t, NY);
const invite = (t: string[]) => `Hi Ada, our talk on access reviews made me think of you. Would ${f(t[0])}, ${f(t[1])}, or ${f(t[2])} work for a quick call?`;

describe("moving the times in an invite", () => {
  it("swaps each named time and nothing else, the season's zone name with it", () => {
    const moved = moveInviteTimes(invite(OLD), OLD, NEW, NY);
    expect(moved).toBe(invite(NEW));
    expect(invite(OLD)).toContain("EDT");
    expect(moved).toContain("EST");
    expect(moved).not.toMatch(/Oct|EDT/);
  });

  it("a new time equal to another old one is not swapped twice", () => {
    const next = [OLD[1], OLD[2], NEW[0]];
    expect(moveInviteTimes(invite(OLD), OLD, next, NY)).toBe(invite(next));
  });

  it("an invite that names no time is left as it is", () => {
    const text = "Hi Ada, would any of these times suit you? I can work around your calendar.";
    expect(moveInviteTimes(text, OLD, NEW, NY)).toBe(text);
    expect(moveInviteTimes(text, OLD, NEW.slice(0, 1), NY)).toBe(text);
  });

  it("reads the narrow space some systems put before AM and PM", () => {
    expect(moveInviteTimes(invite(OLD).replace(/ (AM|PM)/g, "\u202f$1"), OLD, NEW, NY)).toBe(invite(NEW));
  });

  it("times written another way, or more or fewer of them, move too, and the person's words stay (2027-01-01)", () => {
    const all = `${f(NEW[0])}, ${f(NEW[1])}, or ${f(NEW[2])}`;
    expect(moveInviteTimes("Would Tue, Oct 6 at 10:00 AM, 2:00 PM or 3:00 PM EDT work?", OLD, NEW, NY)).toBe(`Would ${all} work?`);
    expect(moveInviteTimes(invite(OLD), OLD, NEW.slice(0, 2), NY)).toBe(invite(OLD).replace(/Would .* work/, `Would ${f(NEW[0])} or ${f(NEW[1])} work`));
    expect(moveInviteTimes(`${invite(OLD)} I'd pick ${f(OLD[0])}.`, OLD, NEW, NY))
      .toBe("Hi Ada, our talk on access reviews made me think of you. Would one of the times below work for you?");
  });

  it("leaves it to the model when the text names other times, or none can be offered", () => {
    expect(moveInviteTimes(invite(OLD), OLD, [], NY)).toBeNull();
    expect(moveInviteTimes(invite(OLD), ["nonsense"], NEW, NY)).toBeNull();
    expect(moveInviteTimes("", OLD, NEW, NY)).toBeNull();
    // Offered in one zone, asked for in another: the text no longer matches.
    expect(moveInviteTimes(invite(OLD), OLD, NEW, "UTC")).toBeNull();
  });

  it.each(["next week", "on Thursday", "before the holidays", "by the 7th", "this month", "tomorrow", "before the end of the year", "in October", "around 3 pm", "at noon", "in 2026", "on 10/7", "in March", "by May",
    "before year-end", "before quarter end", "early in Q1", "as we discussed two weeks ago", "over the next few weeks", "in the coming couple of months", "as I said yesterday"])(
    "and when something else in it would go out of date: %s", (words) => {
      expect(moveInviteTimes(`${invite(OLD)} It would help to talk ${words}.`, OLD, NEW, NY)).toBeNull();
    });

  it("everyday words that only look like dates do not stop it", () => {
    const more = " It is friendly, monthly and sundry work; may I send a summary? We march on, answer 24/7, and decide together. We spent 15 years, week in and week out, on this.";
    expect(moveInviteTimes(invite(OLD) + more, OLD, NEW, NY)).toBe(invite(NEW) + more);
  });
});

describe("the nightly refresh", () => {
  const WS = 2;
  const rows = () => h.db.rowsOf("meetings") as any[];
  const wrote = new Date("2026-10-01T09:00:00Z");
  const add = (id: number, o: Record<string, unknown> = {}) => rows().push({
    id, workspaceId: WS, ownerUserId: 7, status: "proposed", source: "ai", relatedType: null, relatedId: null, contactName: "Ada Sample", contactEmail: "ada@example.com", company: null,
    title: "Intro", scheduledAt: null, proposedTimes: OLD, inviteMessage: invite(OLD), aiConfidence: 72, createdAt: wrote, updatedAt: wrote, ...o,
  });
  beforeEach(() => {
    vi.useRealTimers();
    h.asked = 0; h.duringCalendar = null;
    h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
    h.db.rowsOf("workspace_settings").push({ id: 1, workspaceId: WS, timezone: NY });
  });

  it("gives new times in the same words, asking the model for nothing", async () => {
    add(1);
    expect(await regenerateStaleProposals(WS, 10)).toEqual({ regenerated: 1, remaining: 0 });
    const m = rows()[0];
    expect(h.asked).toBe(0);
    expect(m.proposedTimes).toHaveLength(3);
    for (const t of m.proposedTimes) expect(Date.parse(t)).toBeGreaterThan(Date.now());
    expect(m.inviteMessage).toBe(invite(m.proposedTimes));
    expect(m).toMatchObject({ title: "Intro", aiConfidence: 72 });
    // The wording is as old as it was: "Regenerate all" must still reach it.
    expect(m.updatedAt).toEqual(wrote);
  });

  it("has it written again when the text cannot take them", async () => {
    add(1, { inviteMessage: "Would Tuesday at 10 or 2 work?" }); add(2);
    expect(await regenerateStaleProposals(WS, 10)).toEqual({ regenerated: 2, remaining: 0 });
    expect(h.asked).toBe(1);
    expect(rows().map((m) => m.inviteMessage)).toEqual(["Rewritten by the model", invite(rows()[1].proposedTimes)]);
  });

  it("never undoes an edit saved while the calendar was being read", async () => {
    add(1);
    h.duringCalendar = () => { Object.assign(rows()[0], { inviteMessage: "My own words", updatedAt: new Date("2026-10-02T09:00:00Z") }); };
    await regenerateStaleProposals(WS, 10);
    expect(rows()[0]).toMatchObject({ inviteMessage: "My own words", proposedTimes: OLD });
    expect(h.asked).toBe(0);
  });

  it("nor touches one that was sent meanwhile", async () => {
    add(1);
    h.duringCalendar = () => { rows()[0].status = "invited"; };
    await regenerateStaleProposals(WS, 10);
    expect(rows()[0]).toMatchObject({ status: "invited", inviteMessage: invite(OLD), proposedTimes: OLD });
  });
});
