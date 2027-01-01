/**
 * Home's cards open the thing they show. "Open" beside a reply went to the
 * whole Inbox, a task, lead or company did nothing, and the task list began
 * with the oldest one there was: on 2026-12-31 its five places held sample
 * tasks eight months late.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";

const h = vi.hoisted(() => ({ queries: {} as Record<string, unknown>, layout: null as string | null, isManager: true }));
vi.mock("@/lib/trpc", () => {
  const proc = (path: string) => ({ useQuery: () => h.queries[path] ?? { data: undefined, isError: false }, useMutation: () => ({ mutate: () => {} }) });
  return { trpc: new Proxy({ useUtils: () => ({}) } as Record<string, unknown>, { get: (t, r: string) => (r in t ? t[r] : new Proxy({}, { get: (_u, p: string) => proc(`${r}.${p}`) })) }) };
});
vi.mock("@/components/usip/Shell", async () => { const { createElement: el } = await import("react"); return { Shell: ({ children }: any) => el("main", null, children), useAccentColor: () => "#123456" }; });
vi.mock("wouter", async () => {
  const { createElement: el } = await import("react");
  return { Link: ({ href, children, className }: any) => el("a", { href, className }, children), useLocation: () => ["/v2/home", () => {}], useSearch: () => "?view=today" };
});
vi.mock("../client/src/pages/usip/Dashboard", () => ({ DashboardOverview: () => null }));
vi.mock("@/components/usip/AttentionPanel", () => ({ AttentionPanel: () => null }));
vi.mock("@/components/usip/SetupChecklist", () => ({ SetupChecklist: () => null }));
vi.mock("@/components/usip/QueryState", () => ({ FailedLoadsBanner: () => null }));
vi.mock("@/components/usip/ResponsiveRail", () => ({ ResponsiveRail: () => null }));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 21, name: "Rita Rep" } }) }));
vi.mock("@/hooks/useWorkspaceRole", () => ({ useWorkspaceRole: () => ({ isManager: h.isManager }) }));
vi.mock("@/hooks/useHomeView", () => ({ useHomeView: () => ({ homeView: "today", setHomeView: () => {} }) }));
vi.mock("@/hooks/useWorkspaceTimezone", () => ({ useWorkspaceTimezone: () => ({ timezone: "UTC" }) }));

import Home from "../client/src/pages/usip/Home";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { SEED_FINGERPRINT } from "./seed";
import { orphanSeedTasks } from "./services/sampleData";
import { UNCONFIRMED_FITS_HREF, UNWRITTEN_FITS_HREF, cardState, dayOf, dueLabel, replyFrom, replySubject, tasksForHome } from "../client/src/lib/homeCards";
import { taskRecordHref } from "../client/src/lib/taskRecord";
import { inboxStateFrom, replyFilterFrom } from "../client/src/lib/inboxTabs";
import { contrastRatio } from "../client/src/lib/accentFill";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const ALL = ["recommendations", "people", "companies", "tasks", "recent-replies", "email-stats", "call-stats", "pending-deals", "sequence-stats", "data-health"];
const got = (data: unknown) => ({ data, isError: false });
const NOW = Date.parse("2026-12-31T15:00:00Z");
/** The card with this heading: its heading row and what is under it. */
const card = (html: string, title: string) => {
  const at = html.indexOf(`>${title}</h2>`);
  expect(at, title).toBeGreaterThan(-1);
  const next = html.indexOf("<h2", at);
  return html.slice(at, next < 0 ? undefined : next);
};
const links = (html: string) => [...html.matchAll(/<a href="([^"]+)"/g)].map((m) => m[1]);
const page = () => renderToStaticMarkup(createElement(Home));

beforeEach(() => {
  h.queries = {}; h.isManager = true;
  vi.stubGlobal("localStorage", { getItem: (k: string) => (k === "velocity_home_layout_v1" ? JSON.stringify(ALL) : null), setItem: () => {} });
});

describe("each line opens what it names", () => {
  it("a reply, by the writer's name and the subject without its Re:", () => {
    h.queries["conversations.list"] = got([
      { id: 71, fromName: "Ada Example", fromEmail: "ada@school.example", subject: "Re: RE: Lunch", receivedAt: "2025-09-25T10:00:00Z" },
      { id: 72, fromName: " ", fromEmail: "bo@school.example", subject: null, receivedAt: null },
    ]);
    const html = card(page(), "Replies to answer");
    expect(links(html)).toEqual(["/v2/inbox?filter=unhandled", "/v2/inbox?reply=71", "/v2/inbox?reply=72"]);
    expect(html).toContain(">Ada Example<");
    expect(html).toContain(">Lunch<");
    expect(html).toContain(">bo@school.example<");
    expect(html).toContain("Sep 25, 2025");
    // Both links land where they say: that reply, and the list of those to answer.
    expect(inboxStateFrom("?reply=71")).toMatchObject({ tab: "replies", replyId: 71 });
    expect([inboxStateFrom("?filter=unhandled").tab, replyFilterFrom("?filter=unhandled")]).toEqual(["replies", "unhandled"]);
  });

  it("a task opens its record, or the tasks when it has none", () => {
    h.queries["tasks.list"] = got([
      { id: 1, title: "Call Ada", type: "follow_up", priority: "high", relatedType: "prospect", relatedId: 9, dueAt: null },
      { id: 2, title: "Tidy up", type: "todo", priority: "normal", dueAt: null },
    ]);
    const html = card(page(), "Your tasks");
    expect(links(html)).toEqual(["/v2/tasks", "/prospects/9", "/v2/tasks"]);
    expect(html).toContain("follow up · high priority");
    expect(html.match(/priority/g)).toHaveLength(1);
    expect(html.match(/No due date/g)).toHaveLength(2);
  });

  it("a person, a company, a deal and a recommendation", () => {
    h.queries["prospects.suggested"] = got({ basis: "fit", people: [{ id: 5, name: "Cal Orr", title: null, company: null, fit: "good" }] });
    h.queries["accounts.list"] = got([{ id: 6, name: "Hillside Schools" }]);
    h.queries["opportunities.recent"] = got([{ id: 7, name: "Website", stage: "won", value: 10 }]);
    h.queries["dataHealth.getMetrics"] = got({ total: 10, pctWithEmail: 60 });
    const html = page();
    expect(links(card(html, "People to reach out to"))).toEqual(["/v2/people?sort=fit", "/prospects/5"]);
    expect(links(card(html, "Recently updated companies"))).toEqual(["/v2/companies", "/v2/companies/6"]);
    expect(links(card(html, "Pending deals"))).toEqual(["/pipeline", "/opportunities/7"]);
    expect(links(card(html, "Recommendations"))).toEqual(["/v2/data-enrichment"]);
    // Every one of them is a page.
    const app = read("client/src/App.tsx");
    for (const p of ["/prospects/:id", "/v2/companies/:id", "/opportunities/:id", "/v2/people", "/v2/companies", "/pipeline", "/v2/tasks", "/v2/inbox", "/v2/data-enrichment", "/accounts/:id", "/contacts/:id", "/leads/:id", "/proposals/:id"]) {
      expect(app, p).toContain(`<Route path="${p}">`);
    }
  });

  it("a task's record is found in one place, for every page that lists tasks", () => {
    for (const [type, href] of [["account", "/accounts/3"], ["contact", "/contacts/3"], ["lead", "/leads/3"], ["opportunity", "/opportunities/3"], ["prospect", "/prospects/3"], ["proposal", "/proposals/3"], ["mystery", null]] as const) {
      expect(taskRecordHref({ relatedType: type, relatedId: 3 }), type).toBe(href);
    }
    expect(taskRecordHref({ relatedType: "lead", relatedId: null })).toBeNull();
    for (const f of ["TasksV2", "Calls", "Tasks", "Home"]) {
      const src = read(`client/src/pages/usip/${f}.tsx`);
      expect(src, f).toContain("taskRecordHref(");
      expect(src, f).not.toMatch(/case "opportunity": return/);
    }
  });
});

describe("a card's name and words match what it lists", () => {
  const withPeople = (basis: string, fit: string | null) => {
    h.queries["prospects.suggested"] = got({ basis, people: [{ id: 5, name: "Cal Orr", title: "Clerk", company: "Pine County", fit }] });
    return card(page(), "People to reach out to");
  };
  it("the people to reach out to say why they are there", () => {
    const best = withPeople("fit", "excellent");
    expect(best).toContain("Your best fits with a checked address that nobody is working on yet: no email, call, meeting, task, campaign or sequence.");
    expect(best).toContain(">Excellent fit<");
    expect(best).toContain("Clerk · Pine County");
    // No fit score: it doesn't claim one.
    const newest = withPeople("newest", null);
    expect(newest).toContain("Your newest people with a checked address");
    expect(newest).not.toMatch(/ fit<|best fits/);
    expect(newest).toContain(">Not scored yet<");
    expect(withPeople("both", null)).toContain("Your best fits, then your newest people, with a checked address that nobody is working on yet");
    h.queries["prospects.suggested"] = got({ basis: "fit", people: [] });
    expect(card(page(), "People to reach out to")).toContain("Nobody new to suggest.");
  });
  it("good fits with an unconfirmed address are counted, and opened, whether or not there is somebody to suggest", () => {
    const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'");
    for (const people of [[], [{ id: 5, name: "Cal Orr", title: null, company: null, fit: "good" }]]) {
      h.queries["prospects.suggested"] = got({ basis: "fit", people, unconfirmed: 1114 });
      const html = card(page(), "People to reach out to");
      expect(text(html)).toContain("1,114 good fits have an email address that isn't confirmed, so campaigns leave them out. Show them, select them, and choose Enrich, then Verify emails.");
      expect(links(html)).toContain(UNCONFIRMED_FITS_HREF.replace(/&/g, "&amp;"));
    }
    h.queries["prospects.suggested"] = got({ basis: "fit", people: [], unconfirmed: 1 });
    expect(text(card(page(), "People to reach out to"))).toContain("1 good fit has an email address that isn't confirmed, so campaigns leave them out. Show them, select them,");
    // Which of them nobody ever checked, where that isn't all of them.
    const said = (unconfirmed: number, unchecked: number) => { h.queries["prospects.suggested"] = got({ basis: "fit", people: [], unconfirmed, unchecked }); return text(card(page(), "People to reach out to")); };
    expect(said(1229, 63)).toContain("so campaigns leave them out. 63 were never checked; the other 1,166 gave no clear answer. Show them,");
    expect(said(3, 1)).toContain("1 was never checked; the other 2 gave no clear answer. Show them,");
    expect(said(4, 0)).toContain("All were checked and gave no clear answer. Show them,");
    expect(said(1, 0)).toContain("It was checked and gave no clear answer. Show them,");
    expect(said(5, 5)).toContain("so campaigns leave them out. Show them,");
    // Verifying is a manager's: nobody else is sent to look for a button they don't have.
    h.isManager = false;
    expect(text(card(page(), "People to reach out to"))).toContain("Show them. A manager can verify the addresses.");
    h.queries["prospects.suggested"] = got({ basis: "fit", people: [], unconfirmed: 0 });
    expect(text(card(page(), "People to reach out to"))).not.toContain("confirmed");
  });
  it("with no good fit left to suggest, the ones without an email yet are a way on", () => {
    const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'");
    for (const people of [[], [{ id: 5, name: "Cal Orr", title: null, company: null, fit: null }]]) {
      h.queries["prospects.suggested"] = got({ basis: "newest", people, unconfirmed: 2, unchecked: 2, unwritten: 1035 });
      const html = card(page(), "People to reach out to");
      expect(text(html)).toContain("1,035 good fits have a confirmed address and no email yet. They aren't new: a campaign left them out, for instance, or they have a task already. Show them2 good fits have an email address that isn't confirmed");
      expect(links(html)).toContain(UNWRITTEN_FITS_HREF.replace(/&/g, "&amp;"));
    }
    h.queries["prospects.suggested"] = got({ basis: "newest", people: [], unwritten: 1 });
    expect(text(card(page(), "People to reach out to"))).toContain("1 good fit has a confirmed address and no email yet.");
    h.queries["prospects.suggested"] = got({ basis: "fit", people: [], unwritten: 0 });
    expect(text(card(page(), "People to reach out to"))).not.toContain("no email yet");
  });
  it("nothing is called top, suggested or yours that isn't", () => {
    const home = read("client/src/pages/usip/Home.tsx");
    expect([...home.matchAll(/^    title: "([^"]+)"/gm)].map((m) => m[1])).toEqual([
      "Recommendations", "People to reach out to", "Recently updated companies", "Your tasks", "Replies to answer", "Email stats", "Call stats", "Pending deals", "Sequence stats", "Data health",
    ]);
    expect(home).not.toContain("trpc.prospects.list.");
  });
});

describe("your tasks start with today", () => {
  const t = (id: number, dueAt: string | null) => ({ id, dueAt });
  it("then the ones that slipped, the latest first, then what is coming, then the undated", () => {
    const rows = [t(1, null), t(2, "2026-04-26T21:00:00Z"), t(3, "2026-12-30T09:00:00Z"), t(4, "2027-01-04T09:00:00Z"), t(5, "2026-12-31T22:00:00Z"), t(6, "2026-12-31T18:00:00Z"), t(7, "2027-01-02T09:00:00Z"), t(8, null)];
    expect(tasksForHome(rows, "UTC", NOW).map((x) => x.id)).toEqual([6, 5, 3, 2, 7, 4, 1, 8]);
    expect(rows.map((x) => x.id), "the list it was given keeps its order").toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
  it("each says when it is due, in the workspace's day", () => {
    const say = (d: string | null, tz = "UTC") => dueLabel({ dueAt: d }, tz, NOW);
    expect(say("2026-12-31T22:00:00Z")).toEqual({ text: "Due today", late: false });
    expect(say("2026-12-31T09:00:00Z")).toEqual({ text: "Was due today", late: true });
    expect(say("2026-04-26T21:00:00Z")).toEqual({ text: "Was due Apr 26", late: true });
    expect(say("2027-01-04T09:00:00Z")).toEqual({ text: "Due Jan 4, 2027", late: false });
    expect(say(null)).toEqual({ text: "No due date", late: false });
    // 02:00 UTC on the 1st is still the 31st in New York.
    expect(say("2027-01-01T02:00:00Z", "America/New_York").text).toBe("Due today");
    const late = "2026-12-30T02:00:00Z";
    expect([dayOf(late, "UTC", NOW), dayOf(late, "America/New_York", NOW), dayOf(late, "Asia/Tokyo", NOW)]).toEqual(["Dec 30", "Dec 29", "Dec 30, 2026"]); // in Tokyo it is 2027 by now
    expect(dayOf("not a date", "UTC", NOW)).toBe("");
  });
  it("the page draws them in that order", () => {
    vi.useFakeTimers({ now: NOW });
    try {
      h.queries["tasks.list"] = got([{ id: 1, title: "Old one", dueAt: "2026-04-26T21:00:00Z" }, { id: 2, title: "For today", dueAt: "2026-12-31T20:00:00Z" }]);
      const html = card(page(), "Your tasks");
      expect(html.indexOf("For today")).toBeLessThan(html.indexOf("Old one"));
      expect(html).toMatch(/text-rose-700[^>]*>Was due Apr 26</);
    } finally { vi.useRealTimers(); }
  });
});

describe("a card says nothing it doesn't know yet", () => {
  it("while it loads, and when it couldn't", () => {
    const loading = page();
    for (const claim of ["No open tasks", "No replies to answer", "Nobody new to suggest", "No accounts yet", "No open deals", "Nothing to recommend"]) expect(loading).not.toContain(claim);
    expect(loading.match(/Loading…/g)).toHaveLength(ALL.length);
    expect(loading.match(/>–<\/span>/g), "the three figures at the top").toHaveLength(3);
    h.queries["tasks.list"] = { data: undefined, isError: true };
    const html = card(page(), "Your tasks");
    expect(html).toContain("This couldn&#x27;t be loaded.");
    expect(html).not.toContain("No open tasks");
  });
  it("and then says it, a true 0 included", () => {
    h.queries["tasks.list"] = got([]);
    h.queries["tasks.stats"] = got({ dueToday: 0 });
    const html = page();
    expect(card(html, "Your tasks")).toContain("No open tasks. Nice.");
    expect(html.match(/>–<\/span>/g)).toHaveLength(2);
  });
  it("a card with several sources waits for all of them, and an old answer outlives a failed refresh", () => {
    expect(cardState(got(1), { data: undefined })).toBe("loading");
    expect(cardState(got(1), { data: undefined, isError: true })).toBe("failed");
    expect(cardState({ data: [], isError: true })).toBe("ready");
    expect(cardState({ data: [], isError: true }, { data: undefined }), "one refresh failed, the other still on its way").toBe("loading");
  });
});

describe("the words", () => {
  it("Generate Pipeline can be read: the default theme's label was dark ink on dark blue", () => {
    // It stands beside others in the plain accent, a shade deeper; the label is chosen for that shade.
    const [, style] = /<button[^>]*style="([^"]*)"[^>]*>(?:(?!<\/button>).)*Generate Pipeline/.exec(page()) ?? [];
    const bg = /background-color:(#[0-9a-f]{6})/.exec(style ?? "")?.[1] ?? "", ink = /(?:^|;)color:(#[0-9a-f]{6})/.exec(style ?? "")?.[1] ?? "";
    expect(contrastRatio(bg, ink), style).toBeGreaterThanOrEqual(4.5);
  });

  it("a sender without a name is an address, and a subject is never empty", () => {
    expect([replyFrom({ fromName: "Ada", fromEmail: "a@b.example" }), replyFrom({ fromEmail: "a@b.example" }), replyFrom({})]).toEqual(["Ada", "a@b.example", "Unknown sender"]);
    expect(["Re: Hi", "RE:re: Hi", "Regarding lunch", "Automatic reply: Hi", "Re:", null].map(replySubject)).toEqual(["Hi", "Hi", "Regarding lunch", "Automatic reply: Hi", "No subject", "No subject"]);
  });
});

it("the Pipeline view asks for a channel only when none is connected, and says which days it counted", () => {
  const dash = read("client/src/pages/usip/Dashboard.tsx");
  expect(dash).toContain('const noChannel = channels !== undefined && !channels.some((a) => a.status === "OK");');
  const card = dash.slice(dash.indexOf("{/* Provider breakdown bar chart */}"), dash.indexOf("(unipileMetrics?.byProvider ?? []).map((p) => {"));
  expect(card).toMatch(/\{noChannel && <>[^\n]*Connect a channel/);
  expect(card).toContain('{unipileMetrics ? "No messages sent in the last 30 days." : "Loading…"}');
  expect(card).not.toContain("No outbound messages yet");
});

it("Remove sample data knows the tasks the older script made", () => {
  const py = read("scripts/seed_demo.py");
  const block = py.slice(py.indexOf('print("Seeding tasks...")'), py.indexOf('rand(["call","email"'));
  const titles = [...block.slice(block.indexOf("rand([")).matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  expect(titles).toHaveLength(8);
  const { taskTitles, oldScriptTasks } = SEED_FINGERPRINT;
  expect(titles.filter((t) => !(taskTitles as readonly string[]).includes(t))).toEqual(oldScriptTasks.titles);
});

it("and takes those three only from the script's own days, when the deal is gone", () => {
  const { sql, params } = new MySqlDialect().sqlToQuery(orphanSeedTasks(7)!);
  const titles = (n: number) => Array(n).fill("?").join(", ");
  expect(sql.replace(/\s+/g, " ")).toBe(
    "(`tasks`.`workspaceId` = ? and (`tasks`.`title` in (" + titles(5) + ") or (`tasks`.`title` in (" + titles(3) + ") and `tasks`.`createdAt` < ?))"
    + " and `tasks`.`relatedType` = ? and NOT EXISTS (SELECT 1 FROM `opportunities` `o` WHERE `o`.`id` = `tasks`.`relatedId` AND `o`.`workspaceId` = ?))",
  );
  expect(params.slice(6, 10).map((p) => (p instanceof Date ? p.toISOString() : String(p)))).toEqual(["Follow up on POC results", "Prepare exec briefing", "Send contract redlines", expect.stringMatching(/^2026-05-01[T ]00:00:00/)]);
  expect(read("server/services/sampleData.ts").match(/\.where\(orphanSeedTasks\(ws\)\)/g), "the count and the removal agree").toHaveLength(2);
});
