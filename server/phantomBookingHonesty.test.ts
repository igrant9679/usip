/**
 * A meeting whose invite was never delivered must never present as booked
 * (owner, 2026-08-28: "did it invent the meetings?" — functionally, yes:
 * auto mode with no calendar "booked locally", marking rows 'scheduled' for
 * times no attendee ever received, flipping prospects to 'replied', and
 * crediting campaign KPIs. Migration 0175 deleted the accumulated phantoms
 * and reverted the derived lies; these pins keep the fiction from returning).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { meetingRefusalText } from "@shared/meetingInviteRefusal";

const scheduler = readFileSync(join(__dirname, "services", "meetingScheduler.ts"), "utf8");
const migrations = readFileSync(join(__dirname, "_core", "rawMigrations.ts"), "utf8");
const meetingsPage = readFileSync(join(__dirname, "..", "client", "src", "pages", "usip", "MeetingsV2.tsx"), "utf8");

describe("sendMeetingInvite cannot fabricate a booking", () => {
  it("the no-calendar/provider-fail path books nothing and stamps no time", () => {
    expect(scheduler).not.toContain('status: "scheduled", scheduledAt: start, inviteSent: false');
    expect(scheduler).toMatch(/return \{ sent: false, scheduledAt: null, reason: acc \? "provider_error" : "no_calendar_connected" \}/);
  });

  it("a 'scheduled' status is only ever written alongside a real invite", () => {
    // The single booking write is the provider-success path (inviteSent: true).
    // Since 2026-09-24 it books only an AGREED time; an offered one is
    // `invited` until the attendee accepts (services/meetingResponses).
    // Writes, not reads: since 2026-10-06 the pick page also READS whether a
    // meeting is scheduled (confirmProposalPick, proposalForPick).
    const writes = scheduler.match(/status:[^,\n]*"scheduled"/g) ?? [];
    expect(writes.length).toBe(1);
    expect(scheduler).toContain('status: agreed ? "scheduled" : "invited", scheduledAt: start, inviteSent: true,');
  });

  it("ARE attribution fires only on genuine delivery", () => {
    // Exactly ONE call site — the sent:true provider path; none in fallbacks.
    const calls = scheduler.match(/attributeMeetingBookingToAre\(/g) ?? [];
    expect(calls.length).toBe(1);
  });
});

describe("migration 0175 removes the phantoms and only the phantoms", () => {
  const start = migrations.indexOf("0175_delete_phantom_meetings");
  // 2026-09-20: bounded at the NEXT migration entry, not at `];`. Statement
  // arrays close with `],` so the old bound was the end of the whole
  // MIGRATIONS array — every migration after 0175 was being read as part of
  // it, and 0181 (which adds columns to email_replies) failed the
  // "touches no scheduled-email data" pin for a table 0175 never names.
  const nextEntry = migrations.indexOf('name: "0176', start);
  const block = migrations.slice(start, nextEntry === -1 ? migrations.indexOf("];", start) : nextEntry);

  it("exists and targets exactly the phantom predicate", () => {
    expect(start).toBeGreaterThan(-1);
    expect(block).toContain("m.inviteSent = 0 AND m.calendarEventId IS NULL");
    expect(block).toContain("DELETE FROM `meetings` WHERE source = 'ai' AND inviteSent = 0");
  });

  it("reverts the derived lies: KPI credit and 'replied' status", () => {
    expect(block).toContain("SET c.meetingsBooked = GREATEST(0, c.meetingsBooked - d.n)");
    expect(block).toContain("SET pq.sequenceStatus = 'enrolled'");
    // ...but never un-marks a prospect whose 'replied' a real reply justifies.
    expect(block).toContain("s2.signalType = 'email_reply'");
  });

  it("touches no scheduled-email data (explicitly out of the owner's authorization)", () => {
    expect(block).not.toContain("are_execution_queue");
    expect(block).not.toContain("email_log");
    expect(block).not.toContain("email_replies");
  });
});

describe("the UI stops claiming bookings that never happened", () => {
  it("the old 'Meeting booked … connect a calendar' fiction is gone", () => {
    expect(meetingsPage).not.toContain("connect a calendar to auto-send the invite");
    // The words moved to the one list every screen reads (2026-12-26).
    expect(meetingsPage).toContain("else toast.error(meetingRefusalText(r.reason));");
    expect(meetingRefusalText("no_calendar_connected")).toMatch(/^No calendar connected, so the invite was not sent/);
  });
});
