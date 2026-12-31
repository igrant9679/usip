/**
 * Elsie and a long report (2026-12-31).
 *
 * Her report tool cut the first 50 rows' JSON at 6,000 characters and parsed
 * what was left. Cut text is not JSON, so a report of about 40 rows or more
 * failed whole: on the live data contacts, people, emails and activities all
 * did, and she could only say the report had failed. The attention summary and
 * the list of report columns were cut the same way, and would have failed once
 * they grew. Driven here through the real chat, with only the model faked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, turns: [] as any[], sent: [] as any[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async (params: any) => {
    h.sent.push(params.messages.map((m: any) => ({ ...m })));
    return { choices: [{ message: h.turns.shift() ?? { content: "Done." } }] };
  },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { capForModel, reportForModel } from "./routers/assistant";

const WS = 2, ME = 1;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = () => appRouter.createCaller({
  user: { id: ME, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

const uses = (name: string, args: unknown) => ({ content: "", tool_calls: [{ id: "c1", type: "function", function: { name, arguments: JSON.stringify(args) } }] });
/** What the tool handed the model, as text. */
const toolText = (name: string) => {
  const all = h.sent.flat().filter((m: any) => typeof m.content === "string" && m.content.startsWith(`[tool_result ${name}]: `));
  return all.at(-1)!.content.slice(`[tool_result ${name}]: `.length) as string;
};

const contact = (id: number, o: Record<string, unknown> = {}) => ({
  id, workspaceId: WS, firstName: `First${id}`, lastName: `Last${id}`, title: "Director of Public Information Systems",
  companyName: `Example Association Number ${id}`, email: `person${id}@example-association.org`, ownerUserId: ME, createdAt: new Date("2026-12-01T00:00:00Z"), ...o,
});
const REPORT = { object: "contacts", columns: ["firstName", "lastName", "title", "companyName", "email", "owner"], limit: 200 };

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  h.turns = []; h.sent = [];
  rows("workspaces").push({ id: WS, name: "W", slug: "w", ownerUserId: ME, archivedAt: null, plan: "trial" });
  rows("users").push({ id: ME, name: "Me", email: "o@example.com" });
  rows("workspace_members").push({ id: 1, workspaceId: WS, userId: ME, role: "admin", deactivatedAt: null, inviteToken: null, lastActiveAt: new Date() });
  rows("workspace_settings").push({ workspaceId: WS, timezone: "America/New_York" });
  rows("ai_help_conversations").push({ id: 5, workspaceId: WS, userId: ME, lastMessageAt: new Date() });
});

describe("a report with many rows, asked for in the chat", () => {
  it("reaches the model as whole rows with the real total, where it used to fail", async () => {
    for (let i = 1; i <= 120; i++) rows("contacts").push(contact(i));
    h.turns = [uses("run_report", REPORT), { content: "You have 120 contacts." }];
    const r = await caller().assistant.chat({ conversationId: 5, message: "Report on my contacts" });
    expect(r.answer).toBe("You have 120 contacts.");
    expect(r.toolEvents).toEqual([{ tool: "run_report", summary: "Ran a contacts report — 120 row(s)" }]);
    const text = toolText("run_report");
    expect(text.length).toBeLessThanOrEqual(6000);
    const got = JSON.parse(text); // the text the model reads is whole JSON, not cut mid-row
    expect(got.total).toBe(120);
    expect(got.shown).toBe(got.rows.length);
    expect(got.rows.length).toBeGreaterThan(15);
    expect(got.rows.length).toBeLessThan(120);
    expect(got.rows.every((x: any) => /@example-association\.org$/.test(x.email))).toBe(true);
    expect(got.note).toContain(`the first ${got.shown} of 120 rows`);
  });

  it("a short report comes whole, with no note about what is missing", async () => {
    for (let i = 1; i <= 3; i++) rows("contacts").push(contact(i));
    h.turns = [uses("run_report", REPORT)];
    await caller().assistant.chat({ conversationId: 5, message: "Report on my contacts" });
    const got = JSON.parse(toolText("run_report"));
    expect(got).toMatchObject({ total: 3, shown: 3 });
    expect(got.rows).toHaveLength(3);
    expect(got).not.toHaveProperty("note");
  });

  it("the report columns and what is waiting still reach the model", async () => {
    h.turns = [uses("list_report_fields", {}), uses("whats_waiting", {})];
    const r = await caller().assistant.chat({ conversationId: 5, message: "What can I report on, and what is waiting?" });
    expect(r.toolEvents.map((e: any) => e.summary)).toEqual(["Listed the report objects and columns", "Fetched the attention summary"]);
    expect(Object.keys(JSON.parse(toolText("list_report_fields")))).toEqual(expect.arrayContaining(["deals", "contacts", "emails"]));
    expect(JSON.parse(toolText("whats_waiting"))).toHaveProperty("totalNeedingYou");
  });
});

describe("reportForModel", () => {
  const long = (n: number, size: number) => Array.from({ length: n }, (_, i) => ({ id: i, text: "x".repeat(size) }));

  it("never passes what one message holds, whatever the rows are", () => {
    for (const size of [1, 40, 140, 900, 2900]) {
      const out = reportForModel({ rows: long(200, size), total: 4321, totals: { value: 1234567.89 } });
      expect(JSON.stringify(out).length, `rows of ${size}`).toBeLessThanOrEqual(6000);
      expect((out.rows as unknown[]).length, `rows of ${size}`).toBeGreaterThan(0);
      expect(out).toMatchObject({ total: 4321, totals: { value: 1234567.89 } });
    }
  });

  it("stops at 100 rows, and one row too long to fit leaves the total and says so", () => {
    expect(reportForModel({ rows: long(200, 1), total: 200 })).toMatchObject({ total: 200, shown: 100 });
    const out = reportForModel({ rows: long(2, 9000), total: 2 });
    expect(out).toMatchObject({ total: 2, shown: 0, rows: [] });
    expect(out.note).toContain("the first 0 of 2 rows");
  });

  it("an empty report is an empty report", () => {
    expect(reportForModel({ rows: [], total: 0, totals: {} })).toEqual({ total: 0, shown: 0, rows: [] });
    expect(reportForModel(null)).toEqual({ total: 0, shown: 0, rows: [] });
  });

  it("a summary that has outgrown one message is cut text, not a failure", () => {
    const paused = Array.from({ length: 200 }, (_, id) => ({ id, name: `Paused campaign number ${id}` }));
    expect(capForModel({ totalNeedingYou: 200, pausedCampaigns: paused })).toMatchObject({ truncated: true });
  });
});

it("no tool result is parsed from cut JSON any more", () => {
  const src = readFileSync(join(__dirname, "routers/assistant.ts"), "utf8");
  expect(src).not.toMatch(/JSON\.parse\(JSON\.stringify\([\s\S]{0,120}?\)\.slice\(/);
});
