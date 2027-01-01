/**
 * An invite names only the times it offers (2027-01-01).
 *
 * The times stand in the invite's text, and the links under it are worked out
 * when it is sent. One that had passed, been taken or fell on a holiday lost
 * its link and kept its words, so a person read "Does Thursday, Dec 31 work?"
 * above two links for January. All 40 invites waiting in two workspaces named
 * every time; the shapes below are theirs, with the other words made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { meetingDay } from "./__fakes__/meetingDays";
import { formatInZone, localDateOf, wallTimeToUtcMs } from "@shared/availability";
import { nameOnlyOffered, withoutTheOffer } from "@shared/proposalDates";
import { appRouter } from "./routers";

const NY = "America/New_York";
/** A New York time in January 2027. Fixed days: nothing here reads the clock. */
const at = (day: number, hour: number, min = 0) => new Date(wallTimeToUtcMs(NY, 2027, 1, day, hour * 60 + min)).toISOString();
const DEC31 = (hour: number) => new Date(wallTimeToUtcMs(NY, 2026, 12, 31, hour * 60)).toISOString();
const FRIDAY = new Date("2027-01-01T15:00:00Z");
const say = (text: string, was: string[], offered: string[], now = FRIDAY) => nameOnlyOffered(text, was, offered, NY, now);

describe("a time that can't be offered leaves the sentence it stood in", () => {
  const day = [at(5, 13), at(5, 15), at(5, 16)];
  it.each([
    ["each time in full", "Would one of these times work for a quick call: Tue, Jan 5, 1:00 PM EST, Tue, Jan 5, 3:00 PM EST, or Tue, Jan 5, 4:00 PM EST.",
      "Would one of these times work for a quick call: Tue, Jan 5, 3:00 PM EST or 4:00 PM EST."],
    ["the day once", "Do you have 30 minutes on Tuesday, January 5th at 1:00 PM EST, 3:00 PM EST, or 4:00 PM EST?",
      "Do you have 30 minutes on Tue, Jan 5, 3:00 PM EST or 4:00 PM EST?"],
    ["the day in the sentence before", "Are you free on Tue, Jan 5? We can do 1:00 PM EST, 3:00 PM EST, or 4:00 PM EST, whichever suits.",
      "Are you free on Tue, Jan 5? We can do 3:00 PM EST or 4:00 PM EST, whichever suits."],
    ["the day further on", "Does Tue, Jan 5 work for you at 1:00 PM EST, 3:00 PM EST, or 4:00 PM EST?",
      "Does Tue, Jan 5 work for you at 3:00 PM EST or 4:00 PM EST?"],
    ["in brackets, and counted", "We've got three slots open this Tuesday, January 5 (1:00 PM EST, 3:00 PM EST, or 4:00 PM EST) for a short talk.",
      "We've got two slots open this Tuesday, January 5 (3:00 PM EST or 4:00 PM EST) for a short talk."],
    ["with semicolons", "I've got three times that work: Tue, Jan 5, 1:00 PM EST; Tue, Jan 5, 3:00 PM EST; or Tue, Jan 5, 4:00 PM EST.",
      "I've got two times that work: Tue, Jan 5, 3:00 PM EST or 4:00 PM EST."],
    ["with dots in p.m.", "Could you do Tue, Jan 5 at 1 p.m., 3 p.m. or 4 p.m.? I can move things.",
      "Could you do Tue, Jan 5, 3:00 PM EST or 4:00 PM EST? I can move things."],
    ["as a list", "Some times:\n- Tue, Jan 5, 1:00 PM EST\n- Tue, Jan 5, 3:00 PM EST\n- Tue, Jan 5, 4:00 PM EST\n\nAlex",
      "Some times:\n- Tue, Jan 5, 3:00 PM EST or 4:00 PM EST\n\nAlex"],
  ])("%s", (_how, text, left) => {
    expect(say(text, day, day.slice(1))).toBe(left);
    expect(say(text, day, [...day].reverse()), "nothing is gone, so nothing changes").toBe(text);
  });

  it("over two days, and with one time left", () => {
    const was = [DEC31(10), DEC31(14), at(4, 10)];
    const text = "Would one of these times work for a talk about your plans: Thu, Dec 31, 10:00 AM EST, Thu, Dec 31, 2:00 PM EST, or Mon, Jan 4, 10:00 AM EST?";
    expect(say(text, was, was.slice(1))).toBe("Would one of these times work for a talk about your plans: Thu, Dec 31, 2:00 PM EST or Mon, Jan 4, 10:00 AM EST?");
    expect(say(text, was, was.slice(2))).toBe("Would this time work for a talk about your plans: Mon, Jan 4, 10:00 AM EST?");
    expect(say(text.replace("Would one of", "Do any of"), was, was.slice(2))).toMatch(/^Does this time work/);
  });

  it("a list that leads with the time reads the day after it", () => {
    const text = "Is 10:00–10:30 AM EST on Tue, Jan 5 or 2 p.m. EST on Wed, Jan 6 good? We met on March 3 at 2:00 PM.";
    expect(say(text, [at(5, 10), at(6, 14)], [at(6, 14)])).toBe("Is Wed, Jan 6, 2:00 PM EST good? We met on March 3 at 2:00 PM.");
    expect(say("11:30–12:00 PM EST on Tue, Jan 5 or Wed, Jan 6, 2:00 PM EST?", [at(5, 11, 30), at(6, 14)], [at(6, 14)])).toBe("Wed, Jan 6, 2:00 PM EST?");
  });
});

describe("where the sentence can't take it, it asks about the links below instead", () => {
  it.each([
    ["the day named apart from its times", "Hi Ada,\n\nDoes Tue, Jan 5 work? I have 1:00 PM EST or 3:00 PM EST open. We run it all in one place.", "Hi Ada,\n\nWould one of the times below work for you? We run it all in one place."],
    ["the greeting in the same sentence", "Hi Ada, would Tue, Jan 5 suit you at 1:00 PM EST or 3:00 PM EST?", "Hi Ada, Would one of the times below work for you?"],
    ["a second question about them", "I have Tue, Jan 5 open at 1:00 PM EST or 3:00 PM EST. Any of those times work for you? Alex", "Would one of the times below work for you? Alex"],
  ])("%s", (_how, text, left) => {
    expect(say(text, [at(5, 13), at(5, 15)], [at(6, 13), at(7, 13)])).toBe(left);
  });
  it("and for one link says so, rather than \"three options\" for one", () => {
    const was = [at(4, 13), at(4, 15), at(4, 16)];
    expect(say("I've got three options that work for me: Mon, Jan 4, 1:00 PM EST, Mon, Jan 4, 3:00 PM EST, or Mon, Jan 4, 4:00 PM EST.", was, [was[2]])).toBe("Would the time below work for you?");
  });
  it("a title's full stop does not end the sentence before it", () => {
    expect(say("We met. Would Dr. Sample have time on Tue, Jan 5? I have 1:00 PM EST.", [at(5, 13)], [at(6, 13)])).toBe("We met. Would the time below work for you?");
  });
});

describe("words that are not one of the offered times are left alone", () => {
  const was = [at(5, 13), at(5, 15)];
  it.each([
    "Would one of the times below work for you?",
    "Your March 3 letter and the May 5 meeting at 2:00 PM came up.",
    "Would Tue, Jan 5, 1:00 PM EST or Tue, Jan 5, 3:00 PM EST work?",
    "Or Friday at 6 PM if that's easier, and Sat, Jan 9 at noon.",
  ])("%s", (text) => { expect(say(text, was, was)).toBe(text); });
  it("nor is another date in an invite that does change", () => {
    expect(say("Your March 3 letter came up. Would Tue, Jan 5, 1:00 PM EST or Tue, Jan 5, 3:00 PM EST work?", was, [was[1]])).toBe("Your March 3 letter came up. Would Tue, Jan 5, 3:00 PM EST work?");
  });
  it("nor the same hour in another zone", () => {
    for (const z of ["CST", "Pacific", "Central time", "UTC"]) expect(say(`Would Tue, Jan 5 at 1:00 PM ${z} work?`, was, [was[1]]), z).toContain(`1:00 PM ${z}`);
    for (const z of ["ET", "EST", "Eastern", "eastern time"]) expect(say(`Would Tue, Jan 5 at 1:00 PM ${z} work?`, was, [was[1]]), z).toBe("Would Tue, Jan 5, 3:00 PM EST work?");
    const delhi = (h: number) => new Date(wallTimeToUtcMs("Asia/Kolkata", 2027, 1, 5, h * 60)).toISOString();
    expect(nameOnlyOffered("Would Tue, Jan 5, 1:00 PM GMT+5:30 or Tue, Jan 5, 3:00 PM GMT+5:30 work?", [delhi(13), delhi(15)], [delhi(15)], "Asia/Kolkata", FRIDAY)).toBe("Would Tue, Jan 5, 3:00 PM GMT+5:30 work?");
  });
  it("with nothing to offer, the text stays: nothing is sent either", () => {
    expect(say("Would Tue, Jan 5, 1:00 PM EST work?", was, [])).toBe("Would Tue, Jan 5, 1:00 PM EST work?");
  });
});

describe("\"this week\" and \"next Tuesday\"", () => {
  const was = [at(5, 13), at(5, 15)];
  const SLOTS = "Would any of these slots work this week: Tue, Jan 5, 1:00 PM EST or Tue, Jan 5, 3:00 PM EST?";
  const MONDAY = new Date("2027-01-04T15:00:00Z");
  it("go when no offered time is then", () => {
    expect(say(SLOTS, was, was, FRIDAY)).toBe(SLOTS.replace(" this week", ""));
    expect(say(SLOTS, was, was, MONDAY)).toBe(SLOTS);
    expect(say("Could we find 30 minutes early next week? Pick one below.", was, was, FRIDAY)).toBe("Could we find 30 minutes early next week? Pick one below.");
    expect(say("Could we find 30 minutes early next week? Pick one below.", was, was, MONDAY)).toBe("Could we find 30 minutes? Pick one below.");
    expect(say("Would you have 30 minutes next Tuesday? Pick one below.", was, was)).toContain("next Tuesday");
    expect(say("Would you have 30 minutes next Tuesday? Pick one below.", was, [at(6, 13)])).toBe("Would you have 30 minutes? Pick one below.");
    expect(say("Are you free tomorrow? Pick one below.", was, was, MONDAY)).toContain("tomorrow");
    expect(say("Are you free tomorrow? Pick one below.", was, was, FRIDAY)).toBe("Are you free? Pick one below.");
  });
  it("stay where they are about something else", () => {
    for (const text of ["I saw your conference opens next week. Would one of the times below suit?", "Your team opened two libraries this week."]) expect(say(text, was, was, MONDAY)).toBe(text);
  });
});

describe("the calendar event, once a time is agreed", () => {
  const was = [at(4, 13)];
  it.each([
    ["Hi Ada, we run it in one place. Would Mon, Jan 4, 1:00 PM EST work?", "Hi Ada, we run it in one place."],
    ["We run it in one place. Could we find 30 minutes early next week? I have Mon, Jan 4 open at 1:00 PM EST.", "We run it in one place."],
    ["Hi Ada,\n\nWould one of the times below work for you?\n\nAlex", ""],
    ["Change or cancel: https://app.example/m/1?t=2", "Change or cancel: https://app.example/m/1?t=2"],
    ["Bring the plans. Is the library open to visitors?", "Bring the plans. Is the library open to visitors?"],
  ])("%s", (text, left) => { expect(withoutTheOffer(text, was, NY)).toBe(left); });
  it("nothing written is nothing", () => { expect(withoutTheOffer(null, was, NY)).toBe(""); });
});

describe("on the Meetings page", () => {
  const WS = 2, ME = 1;
  const rows = () => h.db.rowsOf("meetings") as any[];
  const caller = () => appRouter.createCaller({
    user: { id: ME, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: { protocol: "https", headers: { "x-workspace-id": String(WS) } }, res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
  // Ordinary weekdays ahead, read through the zone; the gone one is six weeks
  // back, the same weekday and hour, so only its having passed rules it out.
  const d = localDateOf(NY, meetingDay(3, 2, { weekdays: true }) + 12 * 3_600_000);
  const on = (plus: number, hour: number) => new Date(wallTimeToUtcMs(NY, d.y, d.m, d.d + plus, hour * 60)).toISOString();
  const GONE = new Date(wallTimeToUtcMs(NY, d.y, d.m, d.d - 42, 600)).toISOString();
  const A = on(0, 10), B = on(0, 14), C = on(1, 10);
  const label = (t: string) => formatInZone(t, NY).replace(/\u202f/g, " ");
  const text = (...t: string[]) => `We run it in one place. Would ${t.map(label).join(" or ")} work?`;
  beforeEach(() => {
    h.db = makeSqlFakeDb({ realMembers: true });
    h.db.rowsOf("workspaces").push({ id: WS, name: "W", slug: "w", ownerUserId: ME, archivedAt: null, plan: "trial" });
    h.db.rowsOf("users").push({ id: ME, name: "Me", email: "o@example.com" });
    h.db.rowsOf("workspace_members").push({ id: 1, workspaceId: WS, userId: ME, role: "admin", deactivatedAt: null, inviteToken: null, lastActiveAt: new Date() });
    h.db.rowsOf("workspace_settings").push({ workspaceId: WS, timezone: NY });
    rows().push({ id: 1, workspaceId: WS, ownerUserId: ME, status: "proposed", source: "ai", title: "Intro", contactName: "Ada", contactEmail: "ada@example.com", scheduledAt: null, disposition: null,
      proposedTimes: [GONE, B], inviteMessage: text(GONE, B), createdAt: new Date(), updatedAt: new Date() });
  });

  it("the card has the text as it will be sent, and only where that differs", async () => {
    expect((await caller().meetings.list({}))[0]).toMatchObject({ inviteMessage: text(GONE, B), inviteAsSent: text(B) });
    Object.assign(rows()[0], { proposedTimes: [A, B], inviteMessage: text(A, B) });
    expect((await caller().meetings.list({}))[0].inviteAsSent).toBeNull();
    // Nothing left to offer: the card says that, and asks for new times.
    Object.assign(rows()[0], { proposedTimes: [GONE], inviteMessage: text(GONE) });
    expect((await caller().meetings.list({}))[0].inviteAsSent).toBeNull();
  });

  it("a time changed or taken out in the edit box leaves the text with it", async () => {
    Object.assign(rows()[0], { proposedTimes: [A, B], inviteMessage: text(A, B) });
    await caller().meetings.updateProposal({ id: 1, proposedTimes: [B, C] });
    expect(rows()[0]).toMatchObject({ proposedTimes: [B, C], inviteMessage: text(B, C) });
    await caller().meetings.updateProposal({ id: 1, proposedTimes: [C], inviteMessage: `My own words. ${text(B, C)}` });
    expect(rows()[0]).toMatchObject({ proposedTimes: [C], inviteMessage: `My own words. ${text(C)}` });
  });

  it("the words alone, or a time added, are saved as they were typed", async () => {
    Object.assign(rows()[0], { proposedTimes: [A], inviteMessage: text(A) });
    await caller().meetings.updateProposal({ id: 1, inviteMessage: "Would this week suit you?" });
    await caller().meetings.updateProposal({ id: 1, proposedTimes: [A, C], inviteMessage: "Free for 30 minutes this week?" });
    expect(rows()[0]).toMatchObject({ proposedTimes: [A, C], inviteMessage: "Free for 30 minutes this week?" });
  });

  it("the box opens with times that can be saved, and closes only once they are", () => {
    const page = readFileSync("client/src/pages/usip/MeetingsV2.tsx", "utf8");
    const start = page.slice(page.indexOf("const startEdit = "), page.indexOf("const saveEdit = "));
    expect(start).toContain("m.inviteAsSent ?? m.inviteMessage");
    expect(start).toContain("!isPastTime(t)");
    const save = page.slice(page.indexOf("const saveEdit = "), page.indexOf("const owner = owners.find"));
    expect(save.match(/setEditing\(false\)/g)).toHaveLength(1);
    expect(save).toContain("}, () => setEditing(false));");
    expect(page).toContain("“{m.inviteAsSent ?? m.inviteMessage}”");
  });
});
