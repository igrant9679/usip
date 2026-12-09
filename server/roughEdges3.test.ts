/**
 * Rough edges, batch 3 (review 2026-12-09):
 *
 *   9 · Histories that stopped with no way further: past meetings (15),
 *       completed calls (10), the AI call log (50), the audit log (500), and
 *       the leads CSV (5,000). Each now has Show more / Load older, or pages.
 *  10 · Actions that failed without a word: the leads export, the re-score
 *       and LinkedIn-check previews, and Inbox's mark read.
 *  11 · The email builder opened a blank editor for a missing template, and
 *       was three crushed panels on a phone.
 *
 * Server paging runs against the SQL-evaluating fake; the pages are pinned
 * from source.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "e".repeat(64);
  return { db: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./_core/llm", async (a) => ({ ...(await a<typeof import("./_core/llm")>()), invokeLLM: async () => { throw new Error("no AI in tests"); } }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { invalidateArchivedWorkspaceCache } from "./_core/workspaceArchive";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const WS = 2, OTHER = 3, ADMIN = 7;

const admin = () => appRouter.createCaller({
  user: rows("users").find((u) => u.id === ADMIN),
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) }, socket: { remoteAddress: "127.0.0.1" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  invalidateArchivedWorkspaceCache();
  rows("workspaces").push({ id: WS, name: "Acme", slug: "acme", ownerUserId: ADMIN, archivedAt: null, plan: "trial" });
  rows("workspaces").push({ id: OTHER, name: "Other", slug: "other", ownerUserId: 99, archivedAt: null, plan: "trial" });
  rows("users").push({ id: ADMIN, openId: "local:7", name: "Ann Lee", email: "ann@acme.example", role: "user", loginMethod: "password" });
  rows("workspace_members").push({ id: 1, workspaceId: WS, userId: ADMIN, role: "admin", deactivatedAt: null, inviteToken: null, lastActiveAt: new Date(), createdAt: new Date() });
});

/* ── 9 · server paging ─────────────────────────────────────────────────── */

describe("the audit log pages back past its first 500 (9)", () => {
  function seed() {
    const t0 = new Date("2026-12-01T10:00:00Z").getTime();
    // Ids 1..7; 3, 4 and 5 share one instant, so the id breaks the tie.
    const at = [0, 60, 120, 120, 120, 180, 240];
    at.forEach((s, i) => rows("audit_log").push({ id: i + 1, workspaceId: WS, actorUserId: ADMIN, action: "update", entityType: "deal", entityId: i + 1, createdAt: new Date(t0 + s * 1000) }));
    // A backfilled entry: the highest id, the oldest time. Paging by id alone would lose it.
    rows("audit_log").push({ id: 8, workspaceId: WS, actorUserId: ADMIN, action: "update", entityType: "deal", entityId: 8, createdAt: new Date(t0 - 60_000) });
    rows("audit_log").push({ id: 50, workspaceId: OTHER, actorUserId: 99, action: "update", entityType: "deal", entityId: 1, createdAt: new Date(t0 + 100_000) });
  }

  it("newest first, then everything older than the last entry, with no gap or repeat across a tie", async () => {
    seed();
    const first = await admin().audit.list({ limit: 3 });
    expect(first.map((r: any) => r.id)).toEqual([7, 6, 5]);
    const last = first[first.length - 1] as any;
    const second = await admin().audit.list({ limit: 3, before: { at: new Date(last.createdAt), id: last.id } });
    expect(second.map((r: any) => r.id)).toEqual([4, 3, 2]);
    const l2 = second[second.length - 1] as any;
    const third = await admin().audit.list({ limit: 3, before: { at: new Date(l2.createdAt), id: l2.id } });
    expect(third.map((r: any) => r.id)).toEqual([1, 8]);
  });

  it("keeps its filters and its workspace while paging", async () => {
    seed();
    rows("audit_log").find((r) => r.id === 2).entityType = "lead";
    const page = await admin().audit.list({ limit: 10, entityType: "deal", before: { at: new Date("2026-12-01T10:02:00Z"), id: 5 } });
    expect(page.map((r: any) => r.id)).toEqual([4, 3, 1, 8]);
  });
});

describe("the leads export pages past 5,000 (9)", () => {
  it("offset walks the same order, highest score first, this workspace only", async () => {
    const scores = [10, 90, 50, 50, 70, 30, 90];
    scores.forEach((score, i) => rows("leads").push({ id: i + 1, workspaceId: WS, firstName: `L${i + 1}`, lastName: "X", email: `l${i + 1}@x.example`, status: "new", score, createdAt: new Date() }));
    rows("leads").push({ id: 99, workspaceId: OTHER, firstName: "Theirs", lastName: "Y", email: "t@y.example", status: "new", score: 100, createdAt: new Date() });
    const all = (await admin().leads.list({ limit: 100 })).map((r: any) => r.id);
    expect(all).toEqual([7, 2, 5, 4, 3, 6, 1]);
    const pages: number[] = [];
    for (let offset = 0; offset < 10; offset += 3) pages.push(...(await admin().leads.list({ limit: 3, offset })).map((r: any) => r.id));
    expect(pages).toEqual(all);
  });
});

describe("the AI call log can show up to 500 (9)", () => {
  it("accepts 500 and refuses more", async () => {
    await expect(admin().voiceAgents.listCalls({ limit: 500 })).resolves.toEqual([]);
    await expect(admin().voiceAgents.listCalls({ limit: 501 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("the pages offer the rest (9)", () => {
  it("Meetings, Past: fetches one more than it shows, and Show more adds 15", () => {
    const src = read("client/src/pages/usip/MeetingsV2.tsx");
    expect(src).toContain("limit: Math.min(pastLimit + 1, PAST_MAX) });");
    expect(src).toContain("const past = pastAll.slice(0, pastLimit);");
    expect(src).toContain("const morePast = pastAll.length > pastLimit && pastLimit < PAST_MAX;");
    expect(src).toMatch(/\{morePast && \([\s\S]{0,200}data-past-more=""[\s\S]{0,200}onClick=\{\(\) => setPastLimit\(\(n\) => Math\.min\(n \+ PAST_STEP, PAST_MAX\)\)\}/);
    expect(src).not.toContain("the latest ${PAST_SHOWN}");
  });

  it("Calls: completed calls and the AI log each have Show more, to the server's ceiling", () => {
    const src = read("client/src/pages/usip/Calls.tsx");
    expect(src).toContain('trpc.voiceAgents.listCalls.useQuery({ limit: callLimit }');
    expect(src).toContain("const AI_CALLS_MAX = 500;");
    expect(src).toMatch(/data-ai-calls-more=""[^>]*onClick=\{\(\) => setCallLimit\(\(n\) => Math\.min\(n \+ AI_CALLS_STEP, AI_CALLS_MAX\)\)\}/);
    expect(src).toContain('trpc.tasks.list.useQuery({ type: "call", status: "done", limit: doneLimit, order: "recent", mine: true }');
    expect(src).toContain("const DONE_MAX = 500;");
    expect(src).toMatch(/data-done-calls-more=""[^>]*onClick=\{\(\) => setDoneLimit\(\(n\) => Math\.min\(n \+ DONE_STEP, DONE_MAX\)\)\}/);
  });

  it("Audit: Load older entries fetches before the last entry shown, and a new filter starts over", () => {
    const src = read("client/src/pages/usip/Audit.tsx");
    expect(src).toContain("before: { at: new Date(last.createdAt), id: last.id } });");
    expect(src).toContain("useClearOnChange({ entityType, actorUserId }, () => { setOlder([]); setOlderDone(false); });");
    expect(src).toContain("const canLoadOlder = !!firstPage && firstPage.length >= AUDIT_PAGE && !olderDone;");
    expect(src).toMatch(/\{rows\.remaining === 0 && canLoadOlder && \(/);
    expect(src).toContain('toast.error("Couldn\'t load older entries"');
  });

  it("Leads: the CSV pages 5,000 at a time to 100,000 and says when it stops", () => {
    const src = read("client/src/pages/usip/Leads.tsx");
    expect(src).toContain("const LEAD_EXPORT_PAGE = 5000;");
    expect(src).toContain("const LEAD_EXPORT_MAX = 100_000;");
    expect(src).toContain("const page = await utils.leads.list.fetch({ ...filter, limit: LEAD_EXPORT_PAGE, offset });");
    expect(src).toContain("if (page.length < LEAD_EXPORT_PAGE) break;");
    expect(src).toContain("if (rows.length >= LEAD_EXPORT_MAX) toast.info(");
    expect(src).not.toContain("utils.leads.list.fetch({ ...filter, limit: 5000 })");
  });
});

/* ── 10 · failures say so ──────────────────────────────────────────────── */

describe("failed actions say so (10)", () => {
  it("the leads export reports a failed fetch and an empty result", () => {
    const src = read("client/src/pages/usip/Leads.tsx");
    expect(src).toContain('toast.error("Couldn\'t export the leads"');
    expect(src).toContain('if (!rows.length) { toast.info("No leads match these filters."); return; }');
  });

  for (const [file, call, msg] of [
    ["client/src/pages/usip/LeadScoring.tsx", "try { p = await utils.leadScoring.recomputeAllPreview.fetch(); }", "Couldn't check how many leads to re-score"],
    ["client/src/pages/usip/LinkedInEnrichmentImport.tsx", "try { p = await utils.linkedinEnrichment.dailyCheckPreview.fetch(); }", "Couldn't check which profiles are due"],
  ] as const) {
    it(`${file.split("/").pop()}: a failed preview is caught and named`, () => {
      const src = read(file);
      const at = src.indexOf(call);
      expect(at).toBeGreaterThan(-1);
      expect(src.slice(at, at + 300)).toContain(`catch (e) { toast.error("${msg}"`);
    });
  }

  it("Inbox's mark read and mark all read report a failure instead of staying silent", () => {
    const src = read("client/src/pages/usip/Inbox.tsx");
    for (const name of ["markAllRead", "markRead"]) {
      const line = src.split("\n").find((l) => l.includes(`trpc.notifications.${name}.useMutation(`)) ?? "";
      expect(line, name).toContain("onError: (e) => toast.error(");
      expect(line, name).not.toContain("silentError");
    }
  });
});

/* ── 11 · the email builder ────────────────────────────────────────────── */

describe("the email builder (11)", () => {
  const src = read("client/src/pages/usip/EmailBuilder.tsx");

  it("a missing template is a not-found page, a failed load is a retry, never a blank editor", () => {
    const at = src.indexOf("  if (!template) {");
    expect(at).toBeGreaterThan(-1);
    const guard = src.slice(at, at + 400);
    expect(guard).toContain("loadError && !isNotFoundError(loadError)");
    expect(guard).toContain('<QueryError what="this template"');
    expect(guard).toContain('<NotFoundState what="template" backHref="/email-builder" backLabel="Back to templates" />');
    // Before the editor renders.
    const editor = src.indexOf("{/* Top bar */}");
    expect(editor).toBeGreaterThan(at);
  });

  it("a failed save says why", () => {
    expect(src).toContain('toast.error("Save failed", { description: e instanceof Error ? e.message : undefined });');
  });

  it("on a phone it shows one panel at a time, picked by tab, and adding a block shows the email", () => {
    expect(src).toContain('<div {...tablistProps("Builder panel")}');
    expect(src).toContain("{([[\"blocks\", \"Blocks\"], [\"email\", \"Email\"], [\"block\", \"Selected block\"]] as const).map(([id, label]) => (");
    for (const [pane, id] of [["blocks", "builder-palette"], ["email", "builder-canvas"], ["block", "builder-props"]] as const) {
      expect(src).toMatch(new RegExp(`\\{\\(!phone \\|\\| phonePane === "${pane}"\\) && \\(\\n\\s*<ResizablePanel id="${id}"`));
    }
    expect(src.match(/\{!phone && <ResizableHandle withHandle \/>\}/g)?.length).toBe(2);
    expect(src).toContain('if (phone) setPhonePane("email");');
  });
});
