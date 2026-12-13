/**
 * LinkedIn Activity Limits (owner ask 2026-08-14).
 *
 * The protections used to be four hardcoded numbers in four files that could
 * not see each other — 100 lookups, 20 invites, 50 DMs, 25 re-engagements — so
 * one account could take 170 actions in a day with every subsystem correctly
 * believing it was inside its limit. All four were DAILY, while the invite
 * ceiling LinkedIn actually restricts on is WEEKLY: 20/day is 140/week, past
 * the ~100/week figure widely reported since 2022. Respecting the daily cap
 * every single day was a way to breach the real one.
 *
 * The decision is pure, so it can be tested here rather than by waiting a week
 * to find out whether an account got restricted. The wiring is checked
 * structurally, because a gate nothing calls is this codebase's dominant
 * defect shape and the cost of it here is somebody's LinkedIn account.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  evaluateLinkedInAction,
  clampPolicy,
  warmupFactor,
  localHourAndDay,
  usedPct,
  DEFAULT_LINKEDIN_POLICY,
  EMPTY_USAGE,
  type LinkedInLimitPolicy,
  type LinkedInUsage,
} from "@shared/linkedinLimits";

const social = readFileSync("server/services/socialAutopilot.ts", "utf8");
const lookup = readFileSync("server/services/linkedinLookup.ts", "utf8");
const gate = readFileSync("server/services/linkedin/activityGate.ts", "utf8");
const page = readFileSync("client/src/pages/usip/LinkedInLimits.tsx", "utf8");
const registry = readFileSync("client/src/lib/toolRegistry.ts", "utf8");
const engine = readFileSync("server/areEngine.ts", "utf8");
const unipileRouter = readFileSync("server/routers/unipile.ts", "utf8");

/**
 * The body of one function, anchored by its declaration. Asserting the anchor
 * exists is the point: a pin that slices from -1 reads the whole file and
 * passes for the wrong reason, which is how a checker stops seeing.
 */
function fnBody(src: string, decl: string, label: string): string {
  const start = src.indexOf(decl);
  expect(start, `${label}: anchor "${decl}" moved — re-anchor`).toBeGreaterThan(-1);
  const next = src.indexOf("\nasync function ", start + decl.length);
  const nextExport = src.indexOf("\nexport ", start + decl.length);
  const ends = [next, nextExport].filter((i) => i > -1);
  return src.slice(start, ends.length ? Math.min(...ends) : undefined);
}

/** A Wednesday at 10:00 UTC — inside every default window. */
const WED_10AM = new Date("2026-08-12T10:00:00Z");
const policy = (over: Partial<LinkedInLimitPolicy> = {}) => clampPolicy({ ...DEFAULT_LINKEDIN_POLICY, ...over });
const usage = (over: Partial<LinkedInUsage> = {}): LinkedInUsage => ({ ...EMPTY_USAGE, ...over });
const verdict = (p: Partial<LinkedInLimitPolicy>, u: Partial<LinkedInUsage>, kind: any = "invite", now = WED_10AM) =>
  evaluateLinkedInAction({ policy: policy(p), usage: usage(u), kind, now, accountAgeDays: 365 });

describe("the weekly invite ceiling — the one that gets accounts restricted", () => {
  it("blocks on the trailing week even when today is untouched", () => {
    // The exact hole in the old design: a daily cap respected every day, and
    // the weekly limit breached anyway.
    const v = verdict({ weeklyInviteCap: 80, dailyInviteCap: 15 }, { week: { invite: 80 }, today: { invite: 0 } });
    expect(v.allowed).toBe(false);
    expect(v.reason).toBe("weekly_invite_cap");
    expect(v.message).toMatch(/week/i);
  });

  it("allows the invite that sits exactly one under the ceiling", () => {
    expect(verdict({ weeklyInviteCap: 80 }, { week: { invite: 79 } }).allowed).toBe(true);
  });

  it("defaults below the widely-reported ~100/week figure", () => {
    // With room left for the invites a rep sends by hand, which we cannot see.
    expect(DEFAULT_LINKEDIN_POLICY.weeklyInviteCap).toBeLessThan(100);
    // And the daily default must not be able to breach it inside a week.
    const impliedWeek = DEFAULT_LINKEDIN_POLICY.dailyInviteCap * DEFAULT_LINKEDIN_POLICY.workingDays.length;
    expect(impliedWeek).toBeLessThanOrEqual(DEFAULT_LINKEDIN_POLICY.weeklyInviteCap);
  });

  it("only applies the weekly ceiling to invites", () => {
    const v = verdict({ weeklyInviteCap: 1 }, { week: { invite: 99 }, today: { message: 0 } }, "message");
    expect(v.allowed).toBe(true);
  });
});

describe("the shared daily budget the four caps never had", () => {
  it("blocks when the account's whole day is spent, even under every kind cap", () => {
    // 60 lookups + 10 invites + 30 messages: each individually fine, together
    // an account that has taken 100 actions.
    const v = verdict(
      { dailyActionCap: 100, dailyInviteCap: 15 },
      { today: { lookup: 60, invite: 10, message: 30 }, todayTotal: 100 },
    );
    expect(v.allowed).toBe(false);
    expect(v.reason).toBe("daily_action_cap");
  });

  it("still blocks on the per-kind cap first, which is the more useful reason", () => {
    const v = verdict({ dailyInviteCap: 5, dailyActionCap: 500 }, { today: { invite: 5 }, todayTotal: 5 });
    expect(v.reason).toBe("daily_kind_cap");
  });
});

describe("pacing — bursts read as automation whatever the daily total", () => {
  it("refuses a second action moments after the first", () => {
    const v = verdict(
      { minSpacingSeconds: 90, jitterSeconds: 0 },
      { lastActionAt: new Date(WED_10AM.getTime() - 5_000) },
    );
    expect(v.allowed).toBe(false);
    expect(v.reason).toBe("spacing");
    expect(v.retryAfterMs).toBeGreaterThan(0);
  });

  it("allows once the gap has passed", () => {
    const v = verdict(
      { minSpacingSeconds: 90, jitterSeconds: 0 },
      { lastActionAt: new Date(WED_10AM.getTime() - 120_000) },
    );
    expect(v.allowed).toBe(true);
  });

  it("varies the required gap so the cadence is not machine-regular", () => {
    // With jitter, the same inputs must not always produce the same verdict at
    // the boundary — a perfectly regular rhythm is itself a signal.
    const at = { lastActionAt: new Date(WED_10AM.getTime() - 100_000) };
    const results = new Set(
      Array.from({ length: 40 }, () => verdict({ minSpacingSeconds: 60, jitterSeconds: 120 }, at).allowed),
    );
    expect(results.size).toBe(2);
  });

  it("treats a first-ever action as unspaced rather than blocked", () => {
    expect(verdict({ minSpacingSeconds: 300 }, { lastActionAt: null }).allowed).toBe(true);
  });
});

describe("working hours, in the ACCOUNT's timezone", () => {
  it("blocks outside the window", () => {
    const at3am = new Date("2026-08-12T03:00:00Z");
    const v = verdict({ workingHourStart: 8, workingHourEnd: 18, timezone: "UTC" }, {}, "invite", at3am);
    expect(v.allowed).toBe(false);
    expect(v.reason).toBe("outside_hours");
  });

  it("reads the hour in the configured zone, not the server's", () => {
    // 10:00 UTC is 06:00 in New York — before an 08:00 start there.
    const v = verdict({ workingHourStart: 8, workingHourEnd: 18, timezone: "America/New_York" }, {});
    expect(v.allowed).toBe(false);
    expect(v.reason).toBe("outside_hours");
  });

  it("blocks on days that are not selected", () => {
    const saturday = new Date("2026-08-15T10:00:00Z");
    const v = verdict({ workingDays: [1, 2, 3, 4, 5] }, {}, "invite", saturday);
    expect(v.reason).toBe("outside_days");
  });

  it("falls back to the host clock rather than refusing everything on a bad zone", () => {
    const r = localHourAndDay(WED_10AM, "Not/AZone");
    expect(r.isoDay).toBeGreaterThanOrEqual(1);
    expect(r.isoDay).toBeLessThanOrEqual(7);
  });
});

describe("warm-up for newly connected accounts", () => {
  it("scales limits down on day one and up to full at the end", () => {
    expect(warmupFactor(0, 14)).toBeCloseTo(0.2, 5);
    expect(warmupFactor(7, 14)).toBeCloseTo(0.6, 5);
    expect(warmupFactor(14, 14)).toBe(1);
    expect(warmupFactor(400, 14)).toBe(1);
  });

  it("applies no penalty when the age is unknown", () => {
    // Guessing an account is new because we failed to read its connection date
    // would throttle an established account for no reason.
    expect(warmupFactor(null, 14)).toBe(1);
  });

  it("never scales a non-zero cap to nothing", () => {
    const v = evaluateLinkedInAction({
      policy: policy({ dailyInviteCap: 2, warmupDays: 30 }),
      usage: usage(),
      kind: "invite",
      now: WED_10AM,
      accountAgeDays: 0,
    });
    expect(v.effectiveCaps.dailyInvite).toBeGreaterThanOrEqual(1);
  });

  it("reports the caps it actually measured against", () => {
    const v = evaluateLinkedInAction({
      policy: policy({ weeklyInviteCap: 100, warmupDays: 10 }),
      usage: usage(),
      kind: "invite",
      now: WED_10AM,
      accountAgeDays: 0,
    });
    expect(v.effectiveCaps.weeklyInvite).toBe(20); // 20% of 100
  });
});

describe("the policy cannot be saved into a state that refuses everything", () => {
  it("repairs an inverted working window", () => {
    const p = clampPolicy({ workingHourStart: 18, workingHourEnd: 9 });
    expect(p.workingHourEnd).toBeGreaterThan(p.workingHourStart);
  });

  it("falls back to weekdays when every day is deselected", () => {
    expect(clampPolicy({ workingDays: [] }).workingDays.length).toBeGreaterThan(0);
  });

  it("clamps out-of-range and nonsense numbers", () => {
    const p = clampPolicy({ weeklyInviteCap: 99999, minSpacingSeconds: -50, dailyInviteCap: NaN as never });
    expect(p.weeklyInviteCap).toBeLessThanOrEqual(400);
    expect(p.minSpacingSeconds).toBe(0);
    expect(p.dailyInviteCap).toBe(DEFAULT_LINKEDIN_POLICY.dailyInviteCap);
  });

  it("dedupes and sorts the day list", () => {
    expect(clampPolicy({ workingDays: [5, 1, 1, 9, 3] }).workingDays).toEqual([1, 3, 5]);
  });
});

describe("paused means refused, not unlimited", () => {
  it("blocks every action when disabled", () => {
    for (const kind of ["invite", "message", "lookup", "reaction", "search"]) {
      expect(verdict({ enabled: false }, {}, kind).allowed, kind).toBe(false);
    }
    expect(verdict({ enabled: false }, {}).reason).toBe("disabled");
  });

  it("says so on the page too, since 'paused' invites the opposite reading", () => {
    expect(page).toMatch(/does not mean unlimited/i);
  });
});

describe("every LinkedIn action path passes the gate", () => {
  it("gates invites per account, and stops the run once no account may send", () => {
    // Behaviour: sendingFixes.test.ts, item 25.
    expect(social).toContain('checkLinkedInAction({ workspaceId, unipileAccountId, kind: "invite" })');
    const run = fnBody(social, "export async function runSocialAutopilotInvitesForWorkspace(", "invites");
    const asked = run.indexOf("await checkAccount(id);");
    const held = run.indexOf("!ready.has(account)");
    const sent = run.indexOf("await inviteLead(");
    expect(asked).toBeGreaterThan(-1);
    expect(held).toBeGreaterThan(asked);
    expect(sent).toBeGreaterThan(held);
    expect(run).toContain('(mode === "auto" && ready.size === 0)) break;');
  });

  it("gates opener messages", () => {
    expect(social).toContain('kind: "message" }');
  });

  it("gates profile lookups BEFORE consuming the atomic reservation", () => {
    // 2026-10-27 (audit P7): through pickWithWait, which asks the gate for
    // every account with headroom (and may wait out a short spacing hold).
    expect(fnBody(lookup, "async function pickWithWait(", "lookup")).toContain("pickAccountForAction(");
    const checkAt = lookup.indexOf("const pick = await pickWithWait({");
    const reserveAt = lookup.indexOf("await reserveSlot(");
    expect(checkAt).toBeGreaterThan(0);
    expect(reserveAt).toBeGreaterThan(0);
    // A refusal must not burn a slot.
    expect(checkAt).toBeLessThan(reserveAt);
  });

  it("records the warming like, which is activity LinkedIn sees", () => {
    // Left out of the ledger, an account's real daily total would be
    // understated by one per invite.
    expect(social).toContain('kind: "reaction"');
  });

  it("records AFTER the action, never before", () => {
    for (const [name, src] of [["social", social], ["lookup", lookup]] as const) {
      const record = src.indexOf("recordLinkedInAction(");
      expect(record, name).toBeGreaterThan(0);
    }
    // A refused or failed API call is not activity LinkedIn saw; counting it
    // would shrink the budget for nothing.
    expect(gate).toMatch(/Recorded AFTER|after the action/i);
  });

  it("fails OPEN on an internal error, with the subsystem caps still behind it", () => {
    // A gate that fails closed on a database blip silently stops all outreach.
    const check = gate.slice(gate.indexOf("export async function checkLinkedInAction"));
    expect(check).toContain("allowed: true");
    expect(check).toContain("console.error");
  });

  it("treats an unconfigured account as governed by the default, not unlimited", () => {
    const load = gate.slice(gate.indexOf("export async function loadPolicy"));
    // Falls back account row → workspace default row → built-in defaults.
    // Absence of a row is never permission.
    expect(load).toContain("r.unipileAccountId === null");
    expect(load).toContain("DEFAULT_LINKEDIN_POLICY");
  });
});

/**
 * 2026-09-22: LinkedIn paused search on the owner's account for "unusual
 * search activity". Every search path — the Revenue Engine's LinkedIn
 * discovery, the finder, the scraper, reconcile, name-and-company enrichment
 * and the Social page search — ran outside the gate: the Paused switch did
 * not stop them, no cap bounded them, the ledger never saw them, and the
 * engine fell back to an account with no headroom at all.
 */
describe("people searches pass the gate too", () => {
  it("is a governed kind with its own daily cap", () => {
    expect(DEFAULT_LINKEDIN_POLICY.dailySearchCap).toBeGreaterThan(0);
    // Searches are the action LinkedIn pauses search over: the default sits
    // well under the lookup cap rather than inheriting it.
    expect(DEFAULT_LINKEDIN_POLICY.dailySearchCap).toBeLessThan(DEFAULT_LINKEDIN_POLICY.dailyLookupCap);
    const v = verdict({ dailySearchCap: 5 }, { today: { search: 5 }, todayTotal: 5 }, "search");
    expect(v.allowed).toBe(false);
    expect(v.reason).toBe("daily_kind_cap");
    expect(v.message).toMatch(/search/i);
    expect(verdict({ dailySearchCap: 5 }, { today: { search: 4 }, todayTotal: 4 }, "search").allowed).toBe(true);
    expect(v.effectiveCaps.dailySearch).toBe(5);
  });

  it("counts searches against the shared daily budget", () => {
    const v = verdict({ dailySearchCap: 50, dailyActionCap: 10 }, { today: { search: 3 }, todayTotal: 10 }, "search");
    expect(v.allowed).toBe(false);
    expect(v.reason).toBe("daily_action_cap");
  });

  it("clamps the search cap like every other number", () => {
    expect(clampPolicy({ dailySearchCap: 99999 }).dailySearchCap).toBe(300);
    expect(clampPolicy({ dailySearchCap: NaN as never }).dailySearchCap).toBe(DEFAULT_LINKEDIN_POLICY.dailySearchCap);
  });

  it("the engine's LinkedIn discovery asks the gate, records the search, and never falls back to an account with no headroom", () => {
    const body = fnBody(engine, "async function discoverViaLinkedIn(", "engine");
    expect(body).toContain('kind: "search"');
    expect(body).toContain("pickAccountForAction(");
    expect(body).not.toContain("?? accounts[0]");
    // 2026-11-06 (audit A77): it returns its page state beside the rows now;
    // a refused search still returns no rows and does not move the page.
    expect(body).toContain("return { raw: [], next: undefined };");
    // Recorded AFTER the vendor call, never before.
    const search = body.indexOf("searchLinkedInPeople(");
    const record = body.indexOf("recordLinkedInAction(");
    expect(search).toBeGreaterThan(-1);
    expect(record).toBeGreaterThan(search);
  });

  it("the shared people search asks the gate and records; a refusal is reported as a refusal, not as no results", () => {
    const body = fnBody(lookup, "export async function searchLinkedInProfiles(", "lookup");
    expect(body).toContain("pickWithWait("); // → pickAccountForAction (2026-10-27)
    expect(body).toContain('kind: "search"');
    expect(body).toContain("blocked:");
    const search = body.indexOf("searchLinkedInPeople(");
    const record = body.indexOf("recordLinkedInAction(");
    expect(search).toBeGreaterThan(-1);
    expect(record).toBeGreaterThan(search);
  });

  it("the gate picks the first allowed account from a pool, and says why when none is", () => {
    const body = fnBody(gate, "export async function pickAccountForAction(", "gate");
    expect(body).toContain("checkLinkedInAction(");
    expect(body).toContain("if (verdict.allowed) return { unipileAccountId, verdict };");
    expect(body).toContain("return { unipileAccountId: null, verdict: first };");
  });

  it("every caller of the shared search names itself in the ledger", () => {
    // 2026-11-07 (audit X6.2/G67): linkedinFinder.search had no caller and is
    // deleted, so the finder no longer calls the shared search.
    const callers: Array<[string, string]> = [
      ["server/routers/are/scraper.ts", "scraper"],
      ["server/services/discovery/index.ts", "discovery"],
      ["server/services/are/prospectReconcile.ts", "reconcile"],
      ["server/services/linkedinEnrichment/unipileProfile.ts", "enrichment"],
    ];
    for (const [file, source] of callers) {
      const src = readFileSync(file, "utf8");
      const at = src.indexOf("searchLinkedInProfiles({");
      expect(at, file).toBeGreaterThan(-1);
      expect(src.slice(at, src.indexOf("});", at)), file).toContain(`source: "${source}"`);
    }
  });

  it("the Social page search asks the gate, refuses with the reason, and records", () => {
    const start = unipileRouter.indexOf("searchLinkedIn: workspaceProcedure");
    const end = unipileRouter.indexOf("resolveSearchParam: workspaceProcedure");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = unipileRouter.slice(start, end);
    expect(body).toContain('kind: "search"');
    expect(body).toContain("if (!searchGate.allowed)");
    expect(body).toContain("throw new TRPCError");
    expect(body.indexOf("recordLinkedInAction(")).toBeGreaterThan(body.indexOf("await searchLinkedIn(acct"));
  });

  it("a refused enrichment search is retry-later, never a verdict on the person", () => {
    const src = readFileSync("server/services/linkedinEnrichment/unipileProfile.ts", "utf8");
    const body = fnBody(src, "export async function retrieveByNameCompany(", "unipileProfile");
    // 2026-10-27: the hold comes back typed (blocked), as for lookups.
    expect(body).toMatch(/if \(res\.blocked\) \{\s*return \{ ok: false, status: "rate_limited"/);
  });

  it("reconcile stops spending its search budget once the gate refuses", () => {
    const src = readFileSync("server/services/are/prospectReconcile.ts", "utf8");
    const at = src.indexOf("if (!res.ok && res.blocked) {");
    expect(at).toBeGreaterThan(-1);
    expect(src.slice(at, at + 500)).toContain("searchBudget = 0;");
  });

  it("the column exists in the schema and ships in a raw migration", () => {
    const schema = readFileSync("drizzle/schema.ts", "utf8");
    const limits = schema.slice(schema.indexOf('"linkedin_activity_limits"'), schema.indexOf('"linkedin_activity_log"'));
    expect(limits).toContain('dailySearchCap: int("dailySearchCap").default(30).notNull()');
    const raw = readFileSync("server/_core/rawMigrations.ts", "utf8");
    expect(raw).toContain('name: "0187_linkedin_search_cap.sql"');
    expect(raw).toContain("ALTER TABLE `linkedin_activity_limits` ADD COLUMN `dailySearchCap` int NOT NULL DEFAULT 30");
  });

  it("the panel exposes the cap, the usage, and tells the truth about Paused", () => {
    expect(page).toContain("People searches per day");
    expect(page).toContain('set("dailySearchCap", n)');
    expect(page).toContain('label="Searches today"');
    expect(page).toContain("a.usage.searchesToday");
    expect(page).toMatch(/Paused means every automated LinkedIn action is refused[^]*?people searches/);
    const router = readFileSync("server/routers/linkedinLimits.ts", "utf8");
    expect(router).toContain("dailySearchCap: z.number()");
    expect(router).toContain("searchesToday: usage.today.search ?? 0");
  });
});

describe("the panel is reachable and honest", () => {
  it("is registered in the one nav source, one click from the LinkedIn rail row", () => {
    // A page missing from toolRegistry is invisible to the rail, the Library
    // and Cmd+K.
    const at = registry.indexOf('href: "/v2/settings/linkedin-limits"');
    expect(at).toBeGreaterThan(-1);
    // The owner asked for it on the rail (2026-09-22). Since layout step 1
    // (2026-12-06) it is the second link of the strip under the LinkedIn
    // page's header, and that strip shows on both pages, so it stays one
    // click from the LinkedIn rail row. Since layout step 3 the page itself
    // is a Settings section (the old address redirects there).
    const row = registry.slice(at, registry.indexOf("}", at));
    expect(row).toContain('label: "LinkedIn limits"');
    expect(row).toContain('group: "Settings and help"');
    const strips = readFileSync("client/src/lib/pageStrips.ts", "utf8");
    const strip = strips.slice(strips.indexOf("export const LINKEDIN_STRIP"), strips.indexOf("];", strips.indexOf("export const LINKEDIN_STRIP")));
    expect(strip).toContain('{ href: "/social", label: "LinkedIn"');
    expect(strip).toContain('{ href: "/v2/settings/linkedin-limits", label: "LinkedIn limits"');
    for (const page of ["client/src/pages/usip/Social.tsx", "client/src/pages/usip/LinkedInLimits.tsx"]) {
      expect(readFileSync(page, "utf8"), page).toContain("<SubNav items={LINKEDIN_STRIP} />");
    }
    // Hover copy stays, and the assistant's page map names it on the strip.
    expect(readFileSync("client/src/lib/helpText.ts", "utf8")).toContain('"/v2/settings/linkedin-limits":');
    expect(readFileSync("server/productKnowledge.ts", "utf8")).toContain("LinkedIn /social (strip: LinkedIn limits /v2/settings/linkedin-limits)");
  });

  it("names the LinkedIn profile, not the user who pressed Connect", () => {
    // 2026-09-22: CommunityForce's LinkedIn had been connected by the owner on
    // the CEO's behalf; the panel said "Idris Grant" and the CEO's account
    // nearly got disconnected. The profile name is whose LinkedIn it is; the
    // Velocity user is shown as "connected by" only when the two differ.
    const router = readFileSync("server/routers/linkedinLimits.ts", "utf8");
    expect(router).toContain("displayName: unipileAccounts.displayName");
    expect(router).toContain("profileName: a.displayName ?? null");
    expect(page).toContain("{a.profileName || a.ownerName || a.ownerEmail || a.unipileAccountId}");
    expect(page).toContain("connected by {a.ownerName}");
    expect(page).toContain("atRisk.map((a) => a.profileName || a.ownerName || a.unipileAccountId)");
    expect(page).toContain("Limits for ${a.profileName || a.ownerName || a.unipileAccountId}");
  });

  it("says the defaults are guesses, because LinkedIn publishes nothing", () => {
    expect(page).toMatch(/publishes no limits/i);
  });

  it("warns when a daily cap would breach the weekly ceiling", () => {
    expect(page).toContain("dailyOverrunsWeekly");
  });

  it("leads with the rolling week, not the calendar week", () => {
    expect(page).toContain("Invites this week");
    const router = readFileSync("server/routers/linkedinLimits.ts", "utf8");
    expect(router).toMatch(/ROLLING, not calendar/i);
  });
});

describe("readout maths", () => {
  it("guards a zero cap instead of dividing by it", () => {
    expect(usedPct(0, 0)).toBe(0);
    expect(usedPct(3, 0)).toBe(100);
    expect(usedPct(5, 10)).toBe(50);
    expect(usedPct(50, 10)).toBe(100);
  });
});
