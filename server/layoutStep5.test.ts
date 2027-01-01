/**
 * Layout step 5, part 1 (owner 2026-12-06: "proceed with step 5") — one list
 * template.
 *
 *   People's list pieces live in one kit (components/usip/ListKit): the title
 *   row, the filter column and its groups, the toolbar, the bar of actions
 *   that appears when rows are ticked, Select all N matching, the states, the
 *   table head and tick cells, and the pager · Companies draws the kit, not
 *   its own copies · Leads draws it too, so it gains a filter column (status,
 *   score grade, source, with counts from leads.facets) and its bulk buttons
 *   move from the header into the bar · the filter the column builds is the
 *   one the table, Select all N matching, Delete all matching and the CSV
 *   export all use, and the server accepts exactly the values it offers.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { getTableName } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, wsId: 2 };
});

vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { leads } from "../drizzle/schema";
import { leadFacets, leadWhere, matchingLeadIds, searchLeads } from "./services/leadSearch";
import { LEAD_GRADES, LEAD_STATUSES, NONE, leadFilterCount, leadFilterFrom, leadGradeLabel, leadSourceLabel } from "@shared/leadFilters";
import { pageRange } from "../client/src/lib/listPaging";

const LSI = 2, OTHER = 9;
const root = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8").replace(/\r\n/g, "\n");
const T = (t: any) => h.db.rowsOf(getTableName(t)) as any[];
const sqlOf = (x: any) => new MySqlDialect().sqlToQuery(x).sql;

function caller(ws = LSI) {
  h.wsId = ws;
  return appRouter.createCaller({
    user: { id: 1, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: { protocol: "https", headers: { "x-workspace-id": String(ws) } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
}

const lead = (id: number, o: Record<string, unknown> = {}) => ({
  id, workspaceId: LSI, firstName: `F${id}`, lastName: `L${id}`, email: `p${id}@example.com`, phone: null, company: "Acme",
  title: null, source: null, status: "new", score: 50, grade: null, ownerUserId: 1, scoreReasons: null,
  tags: null, customFields: null, aiNextAction: null, aiNextActionNote: null, scoredAt: null, createdAt: new Date(2026, 9, 1), updatedAt: new Date(2026, 9, 1), ...o,
});

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [LSI]: "admin", [OTHER]: "admin" }, wsId: () => h.wsId });
});

describe("the filter the Leads column builds", () => {
  it("leaves out what is not ticked and drops values the server does not know", () => {
    expect(leadFilterFrom("  ", [], [], [])).toEqual({ search: undefined, statuses: undefined, grades: undefined, sources: undefined });
    expect(leadFilterFrom(" jane ", ["new", "bogus", "qualified"], ["A", "Z", NONE], [" webform ", "", "chat"])).toEqual({
      search: "jane", statuses: ["new", "qualified"], grades: ["A", NONE], sources: ["webform", "chat"],
    });
    const many = Array.from({ length: 60 }, (_, i) => `s${i}`);
    expect(leadFilterFrom("", [], [], many).sources).toHaveLength(50);
  });

  it("counts each ticked value and the search once", () => {
    expect(leadFilterCount(leadFilterFrom("x", ["new", "working"], ["A"], ["chat"]))).toBe(5);
    expect(leadFilterCount(leadFilterFrom("", [], [], []))).toBe(0);
  });

  it("offers the schema's statuses, A–D and Not scored, and names the empty source", () => {
    const schema = read("drizzle/schema.ts");
    const block = schema.slice(schema.indexOf("export const leads = "));
    const enumBody = block.slice(block.indexOf('status: mysqlEnum("status", ['), block.indexOf("]).default(\"new\")"));
    for (const s of LEAD_STATUSES) expect(enumBody).toContain(`"${s}"`);
    expect(enumBody.match(/"\w+"/g)).toHaveLength(LEAD_STATUSES.length + 1); // + the column name
    expect(LEAD_GRADES).toEqual(["A", "B", "C", "D", "none"]);
    expect(leadGradeLabel(NONE)).toBe("Not scored");
    expect(leadGradeLabel("B")).toBe("Grade B");
    expect(leadSourceLabel(NONE)).toBe("No source");
    expect(leadSourceLabel("webform")).toBe("Website form");
    expect(leadSourceLabel("trade show")).toBe("trade show");
  });
});

describe("the server filters by the sets", () => {
  beforeEach(() => {
    T(leads).push(
      lead(1, { status: "new", grade: "A", source: "webform" }),
      lead(2, { status: "working", grade: "B", source: "chat" }),
      lead(3, { status: "qualified", grade: null, source: null }),
      lead(4, { status: "new", grade: "", source: "" }),
      lead(5, { status: "converted", grade: "A", source: "webform" }),
      lead(6, { status: "new", grade: "A", source: "webform", workspaceId: OTHER }),
    );
  });
  const ids = async (f: Parameters<typeof searchLeads>[1]) => (await searchLeads(LSI, f)).rows.map((r) => r.id).sort();

  it("any ticked status, any ticked grade, any ticked source; the sets AND together", async () => {
    expect(await ids({ statuses: ["new"] })).toEqual([1, 4]);
    expect(await ids({ statuses: ["new", "working"] })).toEqual([1, 2, 4]);
    expect(await ids({ grades: ["A"] })).toEqual([1, 5]);
    expect(await ids({ sources: ["webform", "chat"] })).toEqual([1, 2, 5]);
    expect(await ids({ statuses: ["new"], grades: ["A"], sources: ["webform"] })).toEqual([1]);
  });

  it("Not scored and No source match nothing recorded, null or empty", async () => {
    expect(await ids({ grades: [NONE] })).toEqual([3, 4]);
    expect(await ids({ grades: ["B", NONE] })).toEqual([2, 3, 4]);
    expect(await ids({ sources: [NONE] })).toEqual([3, 4]);
    const where = sqlOf(leadWhere(LSI, { grades: ["A", NONE] }));
    expect(where).toContain("`leads`.`grade` in (?)");
    expect(where).toContain("`leads`.`grade` is null");
  });

  it("the old one-status filter still works beside the sets", async () => {
    expect(await ids({ status: "new" })).toEqual([1, 4]);
  });

  it("Select all N matching and Delete all matching take the same filter", async () => {
    expect(await matchingLeadIds(LSI, { statuses: ["new"], grades: ["A"] })).toEqual({ ids: [1], total: 1 });
    expect(await caller().leads.matchingIds({ statuses: ["new"], sources: [NONE] })).toEqual({ ids: [4], total: 1, capped: false });
    await expect(caller().leads.bulkByFilter({ action: "delete", filter: { grades: [NONE] }, expectedTotal: 3 })).rejects.toThrow(/2 leads match now, not 3/);
  });

  it("refuses a status or grade the column never offers", async () => {
    await expect(caller().leads.page({ statuses: ["bogus" as any] })).rejects.toThrow();
    await expect(caller().leads.page({ grades: ["E" as any] })).rejects.toThrow();
    expect((await caller().leads.page({ statuses: ["working"] })).rows.map((r) => r.id)).toEqual([2]);
    expect((await caller().leads.list({ grades: ["A"] })).map((r) => r.id).sort()).toEqual([1, 5]);
  });

  it("the counts are the workspace's, by status, grade and source, in the column's order", async () => {
    const f = await leadFacets(LSI);
    expect(f.statuses).toEqual([["new", 2], ["working", 1], ["qualified", 1], ["converted", 1]]);
    expect(f.grades).toEqual([["A", 2], ["B", 1], [NONE, 2]]);
    expect(f.sources).toEqual([["webform", 2], ["chat", 1], [NONE, 2]]); // No source last
    expect(await caller().leads.facets()).toEqual(f);
  });
});

describe("the Leads page draws the template", () => {
  const leadsPage = read("client/src/pages/usip/Leads.tsx");

  it("title row, filter column, toolbar, bulk bar, select-all, states, table, pager — from the kit", () => {
    for (const part of ["<ListPage accent={accent}", "<ListPageHeader", "<FilterRail", "<ListToolbar", "<BulkBar", "<SelectAllMatching", "<ListError", "<ListLoading />", "<ListEmpty", "<ListTable", "<ListHead", "<ListTickCell", "<ListPager"]) {
      expect(leadsPage, part).toContain(part);
    }
    expect(leadsPage).not.toContain("<PageHeader");
    expect(leadsPage).not.toContain("<TableSkeleton");
  });

  it("the column filters by status, grade and source, kept in the address", () => {
    expect(leadsPage).toContain('const [statuses, setStatuses] = useUrlState("status", urlParam.set());');
    expect(leadsPage).toContain('const [grades, setGrades] = useUrlState("grade", urlParam.set());');
    expect(leadsPage).toContain('const [sources, setSources] = useUrlState("source", urlParam.set());');
    expect(leadsPage).toContain("const facets = trpc.leads.facets.useQuery().data;");
    for (const id of ["status", "grade", "source"]) expect(leadsPage).toContain(`<FilterGroup id="${id}"`);
  });

  it("the bulk buttons are in the bar, not the header", () => {
    const header = leadsPage.slice(leadsPage.indexOf("<ListPageHeader"), leadsPage.indexOf("</ListPageHeader>"));
    const bar = leadsPage.slice(leadsPage.indexOf("<BulkBar"), leadsPage.indexOf("</BulkBar>"));
    expect(header).toContain("Export CSV");
    expect(header).not.toContain("<AddToMenu");
    expect(header).not.toContain("setSendEmailOpen(true)");
    expect(header).not.toContain("bulkDeleteMut.mutate");
    expect(bar).toContain("<AddToMenu leadIds={matchingAll ? matchIds : Array.from(selectedIds)}");
    expect(bar).toContain("setSendEmailOpen(true)");
    expect(bar).toContain("bulkDeleteMut.mutate({ ids });");
    expect(bar).toContain('deleteMatching.mutate({ action: "delete", filter, expectedTotal: total });');
  });

  it("keeps the saved page description and the tour anchors", () => {
    expect(leadsPage).toContain('pageKey="leads"');
    expect(leadsPage).toContain('data-tour-id="leads-new-button"');
    // The list header draws the one page header (2026-12-08), which keeps both.
    expect(read("client/src/components/usip/ListKit.tsx")).toContain("description={purpose} pageKey={pageKey}");
    const row = read("client/src/components/usip/PageTitleRow.tsx");
    expect(row).toContain('data-tour-id={pageKey ? `page-${pageKey}` : undefined}');
    expect(row).toContain("const line: ReactNode = saved?.description || description;");
  });
});

describe("Companies draws the kit, not its own copies", () => {
  const companies = read("client/src/pages/usip/Companies.tsx");

  it("no local filter group, facet list, bulk bar or pager", () => {
    expect(companies).not.toMatch(/^function (FilterGroup|FacetList)\b/m);
    expect(companies).not.toContain('style={{ backgroundColor: accent }}>\n                <span className="font-medium">');
    for (const part of ["<ListPage accent={accent} tourId=\"companies-table\">", "<FilterRail", "<ListToolbar", "<BulkBar", "<SelectAllMatching", "<ListPager"]) {
      expect(companies, part).toContain(part);
    }
    expect(companies).toContain('<FilterGroup label="Research" icon={Telescope} id="research"');
  });

  it("the kit's FilterGroup and CheckRow are People's, so People can move onto it unchanged", () => {
    const kit = read("client/src/components/usip/ListKit.tsx");
    const people = read("client/src/pages/usip/People.tsx");
    const body = (src: string, start: string) => src.slice(src.indexOf(start), src.indexOf("\n}\n", src.indexOf(start)));
    const strip = (s: string) => s.replace(/^export /, "").replace(/style=\{\{ backgroundColor: [^}]+\}\}/, "STYLE").replace(/React\.ComponentType<\{ className\?: string \}>|any/, "ICON").replace(/React\.ReactNode|ReactNode/g, "NODE").replace(/ title=\{label\}/, "");
    expect(strip(body(kit, "export function FilterGroup("))).toBe(strip(body(people, "function FilterGroup(")));
    expect(strip(body(kit, "export function CheckRow("))).toBe(strip(body(people, "function CheckRow(")));
  });
});

describe("the pager's range", () => {
  it("starts and ends where the page does, and is empty with nothing to show", () => {
    expect(pageRange(1, 50, 50, 120)).toEqual({ start: 1, end: 50 });
    expect(pageRange(3, 50, 20, 120)).toEqual({ start: 101, end: 120 });
    expect(pageRange(2, 25, 25, 30)).toEqual({ start: 26, end: 30 });
    expect(pageRange(1, 50, 0, 0)).toEqual({ start: 0, end: 0 });
  });
});
