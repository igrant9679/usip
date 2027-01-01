/**
 * People by where they stand with outreach (2026-12-31): good fits nobody had
 * written to could not be listed. Everybody is exactly one of the four, and it
 * is the one their own page shows. Run through the real router against the
 * SQL-evaluating fake; the people are made up.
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
import { appRouter } from "./routers";
import { ASSISTANT_TOOLS, describePeopleFilter } from "./services/assistantTools";
import { normalizeViewConfig } from "../client/src/components/usip/people/savedSearchConfig";
import { OUTREACH_FILTER_IDS, outreachFilters, outreachState, type OutreachFilter } from "@shared/outreach";

const WS = 2, OTHER = 5;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "a@example.com", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const list = async (outreach: OutreachFilter[], over: Record<string, unknown> = {}) => {
  const r = await caller().prospects.list({ page: 1, perPage: 50, sortField: "name", sortDir: "asc", outreach, ...over } as never);
  expect(r.total).toBe(r.savedCount + r.netNewCount);
  return r.data.map((p: any) => p.id).sort((a: number, b: number) => a - b);
};

let next = 1000;
const person = (id: number, over: Record<string, unknown> = {}) => rows("prospects").push({
  id, workspaceId: WS, firstName: `First${id}`, lastName: "Example", title: "Clerk", company: "Pine County", companyDomain: "pine.example", email: `p${id}@pine.example`,
  linkedinUrl: null, emailStatus: "valid", emailVerifiedAt: new Date(), verificationStatus: null, linkedLeadId: null, linkedContactId: null, accountId: null, fieldProvenance: null, ...over });
const sent = (id: number, over: Record<string, unknown> = {}) => rows("email_log").push({ id: ++next, workspaceId: WS, toEmail: `p${id}@pine.example`, status: "sent", sentAt: new Date("2026-12-01T15:00:00Z"), ...over });
const reply = (id: number, over: Record<string, unknown> = {}) => rows("email_replies").push({ id: ++next, workspaceId: WS, fromEmail: `p${id}@pine.example`, receivedAt: new Date("2026-12-02T15:00:00Z"), replyClass: null, copyOf: null, ...over });
const queued = (id: number | null, sequenceStatus: string, over: Record<string, unknown> = {}) => rows("prospect_queue").push({
  id: ++next, workspaceId: WS, campaignId: 50, personProspectId: id, person_prospect_id: id, email: null, sequenceStatus, rejectionKind: null, rejectionReason: null, rejectedAt: null, ...over });
const enrolled = (over: Record<string, unknown>) => rows("enrollments").push({ id: ++next, workspaceId: WS, sequenceId: 60, prospectId: null, contactId: null, leadId: null, status: "active", exitReason: null, startedAt: new Date(), ...over });
const mailbox = (to: string, over: Record<string, unknown> = {}) => rows("unipile_emails_cache").push({
  id: ++next, workspaceId: WS, unipileAccountId: "box", role: "sent", lastEvent: "sent_folder", subject: null, emailDate: new Date(Date.now() - 86_400_000), toJson: [{ identifier: to }], ccJson: null, ...over });

/** One of each way to stand, and the near misses beside them. */
const WANT: Record<OutreachFilter, number[]> = { untouched: [1, 2, 3, 4, 5, 6, 7], waiting: [20, 21, 22, 23, 24, 25, 26], written: [40, 41, 42, 43], answered: [60, 61] };
beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS }); next = 1000;
  rows("are_campaigns").push({ id: 50, workspaceId: WS, name: "Schools", status: "paused", archivedAt: null });
  rows("sequences").push({ id: 60, workspaceId: WS, name: "Welcome", status: "active", steps: [] });
  rows("unipile_accounts").push({ id: 1, workspaceId: WS, unipileAccountId: "box", status: "OK" });
  person(1);
  person(2); queued(2, "skipped", { rejectionKind: "screen", rejectionReason: "ICP match 20/100 below floor 40" });
  person(3); sent(3, { status: "failed" });
  person(4); sent(4, { workspaceId: OTHER }); reply(4, { workspaceId: OTHER }); queued(4, "enrolled", { workspaceId: OTHER });
  person(5); reply(5, { replyClass: "out_of_office" }); reply(5, { copyOf: 9 });
  person(6, { email: null }); person(7, { email: "" }); sent(7, { toEmail: "" }); reply(7, { fromEmail: "" }); queued(null, "enrolled", { email: "" });
  person(20); queued(20, "enrolled");
  person(21); queued(null, "pending", { email: "p21@pine.example" }); // found by the address
  person(22); enrolled({ prospectId: 22 });
  person(23, { linkedContactId: 70 }); rows("contacts").push({ id: 70, workspaceId: WS, email: "old@pine.example", customFields: null }); enrolled({ contactId: 70, status: "paused" });
  person(24); rows("contacts").push({ id: 71, workspaceId: WS, email: "p24@pine.example", customFields: null }); enrolled({ contactId: 71 });
  person(25, { linkedLeadId: 80 }); rows("leads").push({ id: 80, workspaceId: WS, email: "other@pine.example", customFields: null }); enrolled({ leadId: 80 });
  person(26); rows("leads").push({ id: 81, workspaceId: WS, email: "p26@pine.example", customFields: null }); enrolled({ leadId: 81 });
  person(40); sent(40);
  person(41); sent(41); queued(41, "enrolled"); // in a campaign that has written
  person(42); mailbox("P42@pine.example");
  person(43); sent(43, { status: "bounced" }); reply(43, { replyClass: "out_of_office" });
  person(60); sent(60); reply(60);
  person(61); reply(61, { replyClass: "follow_up_question" }); queued(61, "replied");
  person(90, { workspaceId: OTHER }); sent(90, { workspaceId: OTHER });
});
const EVERYBODY = Object.values(WANT).flat().sort((a, b) => a - b);

describe("the People list by outreach", () => {
  it.each(OUTREACH_FILTER_IDS.map((s) => [s] as const))("%s", async (s) => { expect(await list([s])).toEqual(WANT[s]); });

  it.each<[OutreachFilter[]]>([[["untouched", "waiting"]], [["written", "answered"]], [["untouched", "written"]], [["waiting", "answered"]], [["untouched", "waiting", "written"]]])(
    "%j together are both", async (asked) => { expect(await list(asked)).toEqual(asked.flatMap((s) => WANT[s]).sort((a, b) => a - b)); });

  it("all four, and none of them, are everybody", async () => {
    expect(await list([...OUTREACH_FILTER_IDS])).toEqual(EVERYBODY);
    expect(await list([])).toEqual(EVERYBODY);
  });

  it("says of everybody what their own page says", async () => {
    for (const [s, ids] of Object.entries(WANT)) for (const id of ids) expect(outreachState(await caller().prospects.outreach({ id })), `person ${id}`).toBe(s);
  });

  it("goes with the other filters, and selecting all takes exactly those", async () => {
    expect(await list(["untouched"], { hasEmail: true })).toEqual([1, 2, 3, 4, 5]);
    expect(await caller().prospects.matchingIds({ filter: { outreach: ["written"], emailStatus: "valid" } })).toEqual({ ids: WANT.written, total: 4, capped: false });
  });

  it("more mailbox mail than one question holds", async () => {
    for (let i = 0; i < 400; i++) { person(200 + i); mailbox(`p${200 + i}@pine.example`); }
    const r = await caller().prospects.matchingIds({ filter: { outreach: ["written"] } });
    expect(r.total).toBe(404);
  });

  it("refuses a word there isn't", async () => { await expect(list(["ignored" as never])).rejects.toThrow(); });
});

describe("kept in an address, a saved view and Elsie's words", () => {
  it("only what is one of them, once, in one order", () => {
    expect(outreachFilters(new Set(["answered", "ignored", "untouched"]))).toEqual(["untouched", "answered"]);
  });
  it("a saved search keeps it, here and on the server", async () => {
    const config = { columns: ["name"], filters: { outreach: ["written", "ignored", "untouched"] }, sort: { field: "fit", dir: "desc" } };
    expect(normalizeViewConfig(config).filters).toEqual({ outreach: ["untouched", "written"] });
    expect(normalizeViewConfig({ ...config, filters: { outreach: "written" } }).filters).toEqual({});
    await caller().savedSearches.save({ surface: "people", name: "Next", config: { ...config, filters: { outreach: ["untouched"] } } } as never);
    expect(normalizeViewConfig(rows("saved_searches")[0].config).filters).toEqual({ outreach: ["untouched"] });
    await expect(caller().savedSearches.save({ surface: "people", name: "Bad", config } as never)).rejects.toThrow();
  });
  it("Elsie can ask for it, and the card says it", () => {
    const f = (ASSISTANT_TOOLS.find((t) => t.function.name === "preview_people_filter")!.function.parameters as any).properties.filter.properties;
    expect(f.outreach.items.enum).toEqual(OUTREACH_FILTER_IDS);
    expect(describePeopleFilter({ scoreMinRating: "good", outreach: ["untouched", "written"] })).toBe("fit score good or better, outreach: no email yet, in no campaign or emailed, no answer");
  });
});

describe("the People page", () => {
  const src = readFileSync("client/src/pages/usip/People.tsx", "utf8").replace(/\r\n/g, "\n");
  const part = (from: string, to: string) => { const a = src.indexOf(from), b = src.indexOf(to, a); expect(a, from).toBeGreaterThan(-1); expect(b, to).toBeGreaterThan(a); return src.slice(a, b); };
  it("asks for it, counts it, remembers it and can take it off", () => {
    expect(part("const PEOPLE_URL_KEYS = [", "]")).toContain('"outreach"');
    expect(part("const listQuery = {", "sortByScore:")).toContain("outreach: outreach.length ? outreach : undefined,");
    expect(part("const serverFilterActive = !!(", ");")).toContain("outreach.length");
    expect(part("const activeCount =", "seniorities.size;")).toContain("outreach.length +");
    expect(part("const appliedFilters = useMemo", "const removeFilter =")).toContain("outreach.forEach((o) => f.push({ id: `outreach:${o}`");
    expect(part("const removeFilter =", "switch (id)")).toContain('if (id.startsWith("outreach:")) { setOutreachWords(new Set(outreach.filter((o) => o !== id.slice(9)))); return; }');
    expect(part("const clearAll = ()", "setPage(1)")).toContain("setOutreachWords(new Set())");
    expect(part("const currentViewConfig = ()", "const applyView =")).toContain("if (outreach.length) filters.outreach = outreach;");
    expect(part("const applyView =", "const createSavedSearch")).toContain("setOutreachWords(new Set(f.outreach ?? []));");
    expect(src).toMatch(/useEffect\(\(\) => \{ setPage\(1\); \}, \[[^\]]*\boutreach\b/);
  });
});
