/**
 * Layout step 5, part 2 (owner 2026-12-07: "proceed with part 2") — the
 * outreach lists draw the one list template.
 *
 *   The kit gains a view switcher (People's Saved | Net new, as ListViews), a
 *   pager for a list read a page at a time with no count (ListPagerMore), a
 *   toolbar with no search where the server has none, and a table head with
 *   no tick column where rows are not ticked · Sequences, Emails and
 *   Campaigns draw the kit's title row, filter column, toolbar, states and
 *   pager · Campaigns gains a Status filter, applied on the server to the
 *   list and its count, and its cards become table rows that open the
 *   campaign · Emails' dropdowns and chips become the filter column · Calls
 *   and Meetings draw the kit's title row and swap their stacked sections for
 *   views: Queue | Completed | AI calls, and Upcoming | Proposals | Past.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ListHead, ListPagerMore, ListToolbar, ListViews } from "../client/src/components/usip/ListKit";

const root = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8").replace(/\r\n/g, "\n");
const page = (name: string) => read(`client/src/pages/usip/${name}.tsx`);
const html = (el: ReactElement) => renderToStaticMarkup(el);
/** The text between two markers, both of which must be there. */
const between = (src: string, a: string, b: string) => {
  const i = src.indexOf(a);
  expect(i, a).toBeGreaterThan(-1);
  const j = src.indexOf(b, i + a.length);
  expect(j, b).toBeGreaterThan(-1);
  return src.slice(i, j);
};

function at<T>(width: number, fn: () => T): T {
  const g = globalThis as any;
  const had = "window" in g, prev = g.window;
  g.window = { innerWidth: width, matchMedia: () => ({ addEventListener() {}, removeEventListener() {} }) };
  try { return fn(); } finally { if (had) g.window = prev; else delete g.window; }
}
afterEach(() => { delete (globalThis as any).window; });

describe("the kit's new parts", () => {
  it("ListViews is a named tab row: the chosen tab is marked, counts beside labels, a badge filled, zeros left out", () => {
    const out = html(createElement(ListViews<"a" | "b" | "c">, {
      label: "Which calls",
      accent: "#123456",
      value: "b",
      onChange: () => {},
      views: [{ id: "a", label: "Queue", count: 12 }, { id: "b", label: "Proposals", badge: 3 }, { id: "c", label: "Past", count: 0, badge: 0 }],
    }));
    expect(out).toContain('role="tablist"');
    expect(out).toContain('aria-label="Which calls"');
    expect(out).toContain('data-list-views="Which calls"');
    expect(out.split('role="tab"').length - 1).toBe(3);
    expect(out.split('aria-selected="true"').length - 1).toBe(1);
    const chosen = out.slice(out.indexOf('aria-selected="true"'));
    expect(chosen.slice(0, chosen.indexOf("</button>"))).toContain("Proposals");
    expect(out).toContain(">12</span>");
    expect(out).toContain("background-color:#123456;color:#ffffff\">3</span>");
    const past = out.slice(out.lastIndexOf("<button"));
    expect(past).not.toContain(">0</span>");
  });

  it("ListPagerMore: nothing on a single page; Prev off on the first, Next off on the last", () => {
    expect(html(createElement(ListPagerMore, { page: 1, hasMore: false, shown: 5, onPage: () => {} }))).toBe("");
    const first = html(createElement(ListPagerMore, { page: 1, hasMore: true, shown: 50, onPage: () => {} }));
    expect(first).toContain("Page 1 · 50 shown");
    expect(first).toMatch(/<button[^>]*disabled=""[^>]*>.*Prev/);
    expect(first).not.toMatch(/<button[^>]*disabled=""[^>]*>Next/);
    const last = html(createElement(ListPagerMore, { page: 3, hasMore: false, shown: 7, onPage: () => {} }));
    expect(last).toContain("Page 3 · 7 shown");
    expect(last).toMatch(/<button[^>]*disabled=""[^>]*>Next/);
  });

  it("the toolbar shows a search box only where the page gives it one", () => {
    const bare = at(1280, () => html(createElement(ListToolbar, { phone: false, filtersHidden: false, onFilters: () => {}, activeCount: 2 })));
    expect(bare).toContain("Hide filters (2)");
    expect(bare).not.toContain("<input");
    const withSearch = at(1280, () => html(createElement(ListToolbar, { phone: false, filtersHidden: true, onFilters: () => {}, activeCount: 0, search: "", onSearch: () => {}, searchLabel: "Search emails" })));
    expect(withSearch).toContain("Show filters");
    expect(withSearch).toContain('aria-label="Search emails"');
  });

  it("the table head has a tick-all box only on a list whose rows are ticked", () => {
    const th = createElement("th", null, "Name");
    expect(html(createElement("table", null, createElement(ListHead, null, th)))).not.toContain("Select all on this page");
    expect(html(createElement("table", null, createElement(ListHead, { allTicked: false, onTickAll: () => {} }, th)))).toContain('aria-label="Select all on this page"');
  });

  it("the filter column's figures sit three across, or two by two from four", () => {
    const kit = read("client/src/components/usip/ListKit.tsx");
    expect(kit).toContain("gridTemplateColumns: `repeat(${stats.length <= 3 ? stats.length : 2}, minmax(0, 1fr))`");
  });
});

describe("Sequences draws the kit", () => {
  const s = page("SequencesV2");
  it("title row, filter column, toolbar with search and sort, table — and no local copies", () => {
    expect(s).toContain('<ListPageHeader icon={Send} title="Sequences" accent={accent}>');
    expect(s).toMatch(/\{\(phone \|\| !hideFilters\) && \(\s+<FilterRail/);
    expect(s).toContain('<FilterGroup id="owner" label="Owned by"');
    expect(s).toContain('<FilterGroup id="status" label="Status"');
    expect(s).toContain('searchLabel="Search sequences"');
    expect(s).toContain("<ListTable>");
    for (const gone of ["function FGroup", "<ResponsiveRail", 'from "@/components/ui/checkbox"']) expect(s, gone).not.toContain(gone);
  });
  it("keeps the Create button's tour anchor and the outreach notes", () => {
    expect(s).toContain('data-tour-id="sequences-new-button"');
    expect(s).toContain("<OutreachExplainer");
    expect(s).toContain("<SequenceDraftsNote");
  });
});

describe("Campaigns draws the kit and filters by status on the server", () => {
  const s = page("ARECampaigns");
  it("the status and product filters go to the list and to its count, and moving one starts again at page 1", () => {
    expect(s).toContain("const filters = { archived: showArchived, ...(statusFilter ? { status: statusFilter } : {}), ...(productFilter != null ? { productId: productFilter } : {}) };");
    expect(s).toContain("{ limit: CAMPAIGN_PAGE, offset: (listPage - 1) * CAMPAIGN_PAGE, ...filters },");
    expect(s).toContain("trpc.are.campaigns.count.useQuery(filters)");
    expect(s).toContain("useEffect(() => setListPage(1), [showArchived, statusFilter, productFilter]);");
  });
  it("Campaigns | Archived is the kit's view row; Status is a column of choices", () => {
    expect(s).toContain('label="Which campaigns"');
    expect(s).toContain("<ChoiceRows value={statusFilter} options={CAMPAIGN_STATUS_CHOICES} onChange={setStatusFilter} />");
    const choices = between(s, "const CAMPAIGN_STATUS_CHOICES", "] as const");
    for (const v of ['["", "Any status"]', '["active", "Active"]', '["paused", "Paused"]', '["draft", "Draft"]', '["completed", "Completed"]']) expect(choices, v).toContain(v);
  });
  it("each campaign is a table row that opens it; its buttons do not", () => {
    expect(s).toContain("<tr key={c.id} className={LIST_ROW} {...pressable(() => navigate(`/are/campaigns/${c.id}`), { row: true })}>");
    expect(s).toContain("onClick={(e) => e.stopPropagation()}");
    expect(s).toContain("<ListPager page={listPage} totalPages={listPages} perPage={CAMPAIGN_PAGE}");
  });
  it("keeps the header's saved description, the strip under it and the sending status", () => {
    expect(s).toContain('pageKey="are-campaigns"');
    expect(s).toContain("<AreSubNav");
    expect(s).toContain("<SendingStatusBar");
  });
});

describe("Emails draws the kit", () => {
  const s = page("EmailsV2");
  it("the dropdowns and chips are the filter column: direction, status, source, and the sequence when one is open", () => {
    for (const g of ['id="direction" label="Direction"', 'id="status" label="Status"', 'id="source" label="Source"', 'id="sequence" label="Sequence"']) expect(s, g).toContain(`<FilterGroup ${g}`);
    expect(s).not.toContain('from "@/components/ui/select"');
    expect(s).toContain('searchLabel="Search emails"');
  });
  it("AI compose and Send approved are in the title row; the log pages with Prev and Next", () => {
    const header = between(s, '<ListPageHeader icon={Mail} title="Emails" accent={accent}>', "</ListPageHeader>");
    expect(header).toContain("AI compose");
    expect(header).toContain('title="Send approved drafts now?"');
    expect(s).toContain("<ListPagerMore page={page + 1} hasMore={!!feed.data?.hasMore} shown={rows.length} onPage={(p) => setPage(p - 1)} />");
  });
  it("the filters still go to the server, with the sequence when one is open", () => {
    expect(s).toContain("{ direction: direction as \"all\" | \"outbound\" | \"inbound\", source, status, search: searchDebounced, limit: PAGE, offset: page * PAGE, ...(sequenceFilter ? { sequenceId: sequenceFilter } : {}) }");
  });
});

describe("Calls: the kit's title row and three views", () => {
  const s = page("Calls");
  const body = s.slice(s.indexOf("export default function Calls()"));
  it("Queue | Completed | AI calls, kept in the address, Queue first", () => {
    expect(s).toContain('const CALL_VIEWS = ["queue", "completed", "ai"] as const;');
    expect(body).toContain('const [view, setView] = useUrlState("view", urlParam.oneOf(CALL_VIEWS, "queue"));');
    expect(body).toContain('label="Which calls"');
    expect(body).toContain('{ id: "queue", label: "Queue", count: openCount');
    expect(body).toContain('{ id: "completed", label: "Completed", count: completedCount');
    expect(body).toContain('{ id: "ai", label: "AI calls"');
  });
  it("the AI calls view holds the approval queue and the voice agents; the queue view doesn't", () => {
    const ai = between(body, 'view === "ai" ? (', ') : view === "completed" ? (');
    expect(ai).toContain("<AiCallQueue accent={accent} />");
    expect(ai).toContain("<VoiceAgentsPanel accent={accent} />");
    const rest = body.slice(body.indexOf(') : view === "completed" ? ('));
    expect(rest).not.toContain("<AiCallQueue");
  });
  it("the queue has the four figures above its filters, and filters by due date and priority in the address", () => {
    const rail = between(body, "<FilterRail", "</FilterRail>");
    for (const l of ['label: "Open"', 'label: "Due today"', 'label: "Overdue"', 'label: "Completed"']) expect(rail, l).toContain(l);
    expect(body).toContain('useUrlState("due", urlParam.oneOf(DUE_CHOICES.map(([v]) => v), "" as DueFilter))');
    expect(body).toContain('useUrlState("priority", urlParam.set())');
    expect(rail).toContain("<ChoiceRows value={due} options={DUE_CHOICES} onChange={setDue} />");
  });
  it("the filters apply to the loaded queue; overdue is before now, unset priority counts as normal", () => {
    const f = between(body, "}).filter((t) => {", "  });");
    expect(f).toContain('if (due === "overdue" && !(at != null && at < now)) return false;');
    expect(f).toContain('if (due === "scheduled" && at == null) return false;');
    expect(f).toContain('if (due === "none" && at != null) return false;');
    expect(f).toContain('if (priorities.size && !priorities.has(t.priority ?? "normal")) return false;');
  });
  it("says whether the queue is empty or only the filters hide it", () => {
    expect(body).toContain('title="No calls scheduled"');
    expect(body).toContain('title="No calls match these filters"');
    expect(body.indexOf('title="No calls scheduled"')).toBeLessThan(body.indexOf('title="No calls match these filters"'));
    expect(body.indexOf('title="No calls scheduled"')).toBeGreaterThan(-1);
  });
  it("the reads, the tour anchor and the header button are unchanged", () => {
    expect(body).toContain('trpc.tasks.list.useQuery({ type: "call", status: "open", limit: CALL_QUEUE_LIMIT, order: "soonest", mine: true })');
    expect(body).toContain('<ListPage accent={accent} tourId="calls-list">');
    expect(between(body, "<ListPageHeader icon={Phone}", "</ListPageHeader>")).toContain("Find someone to call");
  });
});

describe("Meetings: the kit's title row and three views", () => {
  const s = page("MeetingsV2");
  const body = s.slice(s.indexOf("export default function MeetingsV2()"));
  it("Upcoming | Proposals | Past | Dismissed; with none chosen, Proposals when any wait, else Upcoming", () => {
    expect(s).toContain('const MEETING_VIEWS = ["", "upcoming", "proposals", "past", "dismissed"] as const;');
    expect(body).toContain('const [viewPick, setView] = useUrlState("view", urlParam.oneOf(MEETING_VIEWS, ""));');
    expect(body).toContain('const view: MeetingView = viewPick || (proposals.length > 0 ? "proposals" : "upcoming");');
    expect(body).toContain('{ id: "proposals", label: "Proposals", badge: proposals.length');
  });
  it("each section shows in its own view, with an empty state where it had none", () => {
    expect(body).toContain('{view === "proposals" && proposals.length > 0 && (\n            <section data-meeting-view="proposals">');
    expect(body).toContain('{view === "upcoming" && (\n          <section data-meeting-view="upcoming">');
    expect(body).toContain('{view === "past" && past.length > 0 && (\n            <section data-meeting-view="past">');
    expect(body).toContain('title="No proposals to review"');
    expect(body).toContain('title="No past meetings yet"');
  });
  it("the autopilot dial and the buttons are in the title row; the sending status stays above it", () => {
    const header = between(body, "<ListPageHeader icon={CalendarClock}", "</ListPageHeader>");
    expect(header).toContain('<SelectItem value="auto">Autopilot: Autonomous</SelectItem>');
    expect(header).toContain("onClick={findMeetings}");
    expect(header).toContain("New meeting");
    expect(body.indexOf("<SendingStatusBar")).toBeLessThan(body.indexOf("<ListPageHeader"));
    expect(body.indexOf("<SendingStatusBar")).toBeGreaterThan(-1);
    expect(body).toContain('<ListPage accent={accent} tourId="meetings-list">');
  });
});
