/**
 * A date says its year when it could mean another one (2026-12-31).
 *
 * Some 25 lists showed "Apr 30" for anything at all. In the year it happened
 * that is plain; from January on, last April's overdue task reads as this
 * coming April's.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { clearYear } from "@shared/clearYear";

const DAY = 86_400_000;
/** Noon on the viewer's own clock, whatever zone the tests run in. */
const at = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12);
const said = (d: Date, now: Date) => d.toLocaleDateString("en-US", { ...clearYear(d, +now), month: "short", day: "numeric" });

describe("a date in a list", () => {
  it("leaves the year out all through its own year", () => {
    expect(said(at(2026, 4, 30), at(2026, 12, 31))).toBe("Apr 30");
    expect(said(at(2027, 11, 2), at(2027, 1, 5))).toBe("Nov 2");
  });

  it("says it once the year has turned", () => {
    expect(said(at(2026, 4, 30), at(2027, 1, 1))).toBe("Apr 30, 2026");
    expect(said(at(2025, 12, 31), at(2026, 12, 31))).toBe("Dec 31, 2025");
    expect(said(at(2028, 1, 10), at(2027, 9, 1))).toBe("Jan 10, 2028");
  });

  it("not for one close by on the other side of New Year: it can mean only that one", () => {
    expect(said(at(2026, 12, 30), at(2027, 1, 2))).toBe("Dec 30");
    expect(said(at(2027, 1, 4), at(2026, 12, 31))).toBe("Jan 4");
    // Ninety days either way.
    const now = at(2027, 1, 20);
    expect(clearYear(new Date(+now - 90 * DAY), +now)).toEqual({});
    expect(clearYear(new Date(+now - 90 * DAY - 1), +now)).toEqual({ year: "numeric" });
    const late = at(2026, 12, 1);
    expect(clearYear(new Date(+late + 90 * DAY), +late)).toEqual({});
    expect(clearYear(new Date(+late + 90 * DAY + 1), +late)).toEqual({ year: "numeric" });
  });

  it("takes what the lists hold: a date, its text or its number; and nothing for what is no date", () => {
    const now = +at(2027, 6, 1), d = at(2026, 6, 1);
    for (const v of [d, d.toISOString(), +d]) expect(clearYear(v, now)).toEqual({ year: "numeric" });
    expect(clearYear("soon", now)).toEqual({});
  });
});

/** Dates that are always near, so the year goes without saying. */
const ALWAYS_NEAR: Record<string, string> = {
  "client/src/components/ui/calendar.tsx": "the month names of a date picker that shows its year",
  "client/src/components/usip/AreBulkActionBar.tsx": "the steps of an enrolment made today",
  "client/src/components/usip/SequenceTimelinePreview.tsx": "the steps of an enrolment made now",
  "client/src/pages/usip/SequenceEditor.tsx": "when a step would go out if it started now",
  "client/src/components/usip/WhatsNew.tsx": "the newest changes",
  "client/src/pages/BookingManagePage.tsx": "times on offer",
  "client/src/pages/BookingPage.tsx": "times on offer",
  "client/src/pages/ChatPage.tsx": "times on offer",
  "client/src/pages/MeetingPickPage.tsx": "times on offer",
  "client/src/pages/usip/MondayBrief.tsx": "the days of one week, under its own date",
  "client/src/pages/usip/EmailAnalytics.tsx": "the days along a chart of the past weeks",
};

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? files(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []);

describe("every screen", () => {
  // The options of one date: a month in words, and no year.
  const bare = (src: string) => Array.from(src.matchAll(/\{[^{}]*month: ?"(?:short|long)"[^{}]*\}/g), (m) => m[0])
    .filter((o) => !/\byear:/.test(o) && !o.includes("...clearYear("));
  // clearYear's own argument may hold no braces, so an option list is never cut short by it.
  const withoutYear = files("client/src").filter((f) => bare(readFileSync(f, "utf8")).length > 0);

  it("says the year through clearYear, or shows only dates that are near", () => {
    expect(withoutYear.filter((f) => !(f in ALWAYS_NEAR))).toEqual([]);
  });
  it("the list of exceptions holds nothing that no longer needs it", () => {
    expect(Object.keys(ALWAYS_NEAR).filter((f) => !withoutYear.includes(f))).toEqual([]);
  });
  it("so does the list in an emailed report", () => {
    expect(readFileSync("server/services/dashboardEmail.ts", "utf8")).toContain('at.toLocaleString("en-US", { ...clearYear(at), month: "short"');
  });
  it("the ones that matter most do say it", () => {
    for (const f of ["TasksV2", "EmailsV2", "ConversationsV2", "Calls", "MeetingsV2", "WebsiteVisitors", "WorkflowsV2", "ARECampaignDetail"]) {
      expect(readFileSync(join("client/src/pages/usip", `${f}.tsx`), "utf8"), f).toContain("...clearYear(");
    }
  });
});
