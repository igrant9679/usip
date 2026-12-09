/**
 * Account plans (MissionForge review section 4, step 6): written from the
 * records on a click, facts tagged public or internal, actions made into
 * tasks once each, and a Word copy for the client that leaves out the
 * internal view.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any, wsId: 2, calls: [] as any[], reply: "{}", research: [] as any[] }));

vi.mock("./db", async (importActual) => ({
  ...(await importActual<typeof import("./db")>()),
  getDb: async () => h.db,
}));
vi.mock("./audit", () => ({ recordAudit: async () => undefined }));
vi.mock("./services/research/recipient", async (importActual) => ({
  ...(await importActual<typeof import("./services/research/recipient")>()),
  researchUseForRecipient: async (...args: any[]) => { h.research.push(args); return undefined; },
}));
vi.mock("./_core/env", async (importActual) => {
  const actual = await importActual<typeof import("./_core/env")>();
  return { ...actual, ENV: { ...actual.ENV, anthropicApiKey: "test-key", aiDefaultProvider: "anthropic" } };
});
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = {
      create: async (params: any) => {
        h.calls.push(JSON.parse(JSON.stringify(params)));
        return { id: "m", model: "m", content: [{ type: "text", text: h.reply }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } };
      },
    };
  },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { planContentOf } from "./services/accountPlans";
import { planSections } from "../client/src/lib/accountPlanDocx";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];

function caller(ws: number) {
  h.wsId = ws;
  return appRouter.createCaller({
    user: { id: 1, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: { protocol: "https", headers: { "x-workspace-id": String(ws) } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
}

const PLAN = {
  summary: "Pike County is mid-way through a website rebuild with us.",
  objectives: ["Sign the phase 2 statement of work", "  "],
  stakeholders: [{ name: "Pat Lee", role: "IT director", stance: "Supportive" }, { name: "", role: "x", stance: "y" }],
  facts: [
    { text: "They must meet the accessibility rule by April.", visibility: "public" },
    { text: "Phase 2 is worth $48,000 to us.", visibility: "internal" },
    { text: "An odd tag is internal.", visibility: "secret" },
  ],
  risks: ["Budget freeze in March"],
  actions: [
    { title: "Send the phase 2 SOW", dueInDays: 5 },
    { title: "Book a review with Pat", dueInDays: null },
    { title: "Too far out", dueInDays: 900 },
    { title: "", dueInDays: 1 },
  ],
};

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { 2: "admin", 4: "rep" }, wsId: () => h.wsId });
  h.calls = [];
  h.research = [];
  h.reply = JSON.stringify(PLAN);
  rows("workspaces").push({ id: 2, name: "LSI Media" }, { id: 4, name: "CommunityForce" });
  rows("accounts").push({ id: 10, workspaceId: 2, name: "Pike County", industry: "Government" }, { id: 11, workspaceId: 4, name: "Theirs" });
  rows("contacts").push(
    { id: 30, workspaceId: 2, accountId: 10, firstName: "Pat", lastName: "Lee", title: "IT director" },
    { id: 31, workspaceId: 4, accountId: 10, firstName: "Not", lastName: "Ours", title: "x" },
  );
  rows("opportunities").push({ id: 20, workspaceId: 2, accountId: 10, name: "Phase 2", stage: "proposal", value: "48000" });
  rows("agreements").push({ id: 1, workspaceId: 2, accountId: 10, title: "Mutual NDA", kind: "nda", status: "signed", endDate: new Date("2027-06-30T12:00:00Z") });
  rows("meetings").push({ id: 5, workspaceId: 2, title: "Kickoff", relatedType: "opportunity", relatedId: 20, scheduledAt: new Date("2026-11-20T15:00:00Z"), minutes: { summary: "Agreed the phase 1 scope.", decisions: ["Go-live in April"] } });
  rows("opportunities").push({ id: 21, workspaceId: 2, accountId: 99, name: "Elsewhere", stage: "lead" });
  rows("meetings").push({ id: 6, workspaceId: 2, title: "Another company's call", relatedType: "opportunity", relatedId: 21, scheduledAt: new Date("2026-11-21T15:00:00Z"), minutes: null });
  rows("proposals").push({ id: 7, workspaceId: 2, accountId: 10, title: "Phase 1", status: "accepted", budget: "20000.00", outcomeReason: "track_record" });
});

describe("writing the plan", () => {
  it("is written from this company's records only, with research, and stored cleaned", async () => {
    const p = await caller(2).accountPlans.generate({ accountId: 10 });
    const user = JSON.stringify(h.calls[0].messages);
    for (const s of ["Pike County", "Pat Lee", "Phase 2", "stage proposal", "Mutual NDA", "Agreed the phase 1 scope", "Go-live in April", "Phase 1: accepted"]) expect(user).toContain(s);
    expect(user).not.toContain("Not Ours");
    expect(user).not.toContain("Another company's call");
    expect(String(h.calls[0].system?.[0]?.text ?? h.calls[0].system)).toContain("never invent a person, a number or an event");
    expect(h.research[0].slice(0, 3)).toEqual([2, "research", { accountId: 10 }]);
    expect(p.objectives).toEqual(["Sign the phase 2 statement of work"]);
    expect(p.stakeholders).toEqual([{ name: "Pat Lee", role: "IT director", stance: "Supportive" }]);
    expect(p.facts.map((f) => f.visibility)).toEqual(["public", "internal", "internal"]);
    expect(p.actions).toEqual([
      { title: "Send the phase 2 SOW", dueInDays: 5, taskId: null },
      { title: "Book a review with Pat", dueInDays: null, taskId: null },
      { title: "Too far out", dueInDays: null, taskId: null },
    ]);
    const stored = await caller(2).accountPlans.get({ accountId: 10 });
    expect(stored!.content).toEqual(p);
    // Another workspace never reads it.
    expect(await caller(4).accountPlans.get({ accountId: 10 })).toBeNull();
    expect(rows("account_plans")[0].generatedAt).toBeInstanceOf(Date);
  });

  it("writing it again replaces the one plan", async () => {
    await caller(2).accountPlans.generate({ accountId: 10 });
    h.reply = JSON.stringify({ ...PLAN, summary: "Second version." });
    await caller(2).accountPlans.generate({ accountId: 10 });
    expect(rows("account_plans")).toHaveLength(1);
    expect((await caller(2).accountPlans.get({ accountId: 10 }))!.content.summary).toBe("Second version.");
  });

  it("refuses another workspace's company without spending AI, and stores nothing unreadable or empty", async () => {
    await expect(caller(2).accountPlans.generate({ accountId: 11 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.calls).toHaveLength(0);
    h.reply = "not json";
    await expect(caller(2).accountPlans.generate({ accountId: 10 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    h.reply = JSON.stringify({ summary: "", objectives: [], stakeholders: [], facts: [], risks: [], actions: [] });
    await expect(caller(2).accountPlans.generate({ accountId: 10 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(rows("account_plans")).toHaveLength(0);
    expect(await caller(4).accountPlans.get({ accountId: 10 })).toBeNull();
  });
});

describe("editing and tasks", () => {
  it("saves the team's edits, for a company in this workspace only", async () => {
    await caller(2).accountPlans.generate({ accountId: 10 });
    const content = planContentOf(PLAN);
    content.facts[1].visibility = "public";
    await caller(2).accountPlans.save({ accountId: 10, content });
    expect((await caller(2).accountPlans.get({ accountId: 10 }))!.content.facts[1].visibility).toBe("public");
    await expect(caller(2).accountPlans.save({ accountId: 11, content })).rejects.toThrow();
    expect(rows("account_plans")).toHaveLength(1);
  });

  it("makes the ticked actions tasks on the company, once each", async () => {
    await caller(2).accountPlans.generate({ accountId: 10 });
    expect((await caller(2).accountPlans.toTasks({ accountId: 10, indexes: [0, 1, 1, 9] })).made).toBe(2);
    const t = rows("tasks");
    expect(t.map((x) => [x.workspaceId, x.title, x.relatedType, x.relatedId, x.ownerUserId, x.autoSource])).toEqual([
      [2, "Send the phase 2 SOW", "account", 10, 1, "account_plan"],
      [2, "Book a review with Pat", "account", 10, 1, "account_plan"],
    ]);
    expect(t[0].dueAt).toBeInstanceOf(Date);
    expect(t[1].dueAt ?? null).toBeNull();
    const plan = (await caller(2).accountPlans.get({ accountId: 10 }))!.content;
    expect(plan.actions.map((a) => !!a.taskId)).toEqual([true, true, false]);
    expect((await caller(2).accountPlans.toTasks({ accountId: 10, indexes: [0, 1] })).made).toBe(0);
    // Save keeps the links toTasks made and drops any other task id sent.
    const linked = plan.actions[0].taskId;
    await caller(2).accountPlans.save({ accountId: 10, content: { ...plan, actions: plan.actions.map((a, i) => ({ ...a, taskId: i === 2 ? 9001 : a.taskId })) } });
    const after = (await caller(2).accountPlans.get({ accountId: 10 }))!.content.actions;
    expect(after.map((a) => a.taskId)).toEqual([linked, plan.actions[1].taskId, null]);
    expect(rows("tasks")).toHaveLength(2);
    await expect(caller(4).accountPlans.toTasks({ accountId: 10, indexes: [2] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("the Word copies", () => {
  it("the client's copy leaves out internal facts, stance and risks", () => {
    const plan = planContentOf(PLAN);
    const inside = planSections(plan, "internal");
    const client = planSections(plan, "client");
    expect(inside.map((s) => s.heading)).toEqual(["Summary", "Objectives", "People", "Facts", "Risks", "Next steps"]);
    expect(client.map((s) => s.heading)).toEqual(["Summary", "Objectives", "People", "What we know", "Next steps"]);
    expect(JSON.stringify(client)).not.toContain("$48,000");
    expect(JSON.stringify(client)).not.toContain("Supportive");
    expect(JSON.stringify(client)).not.toContain("Budget freeze");
    expect(client.find((s) => s.heading === "What we know")!.lines).toEqual(["They must meet the accessibility rule by April."]);
    expect(inside.find((s) => s.heading === "Facts")!.lines[1]).toBe("Phase 2 is worth $48,000 to us. (internal)");
  });

  it("the plan sits on the company page", () => {
    expect(read("client/src/pages/usip/CompanyProfile.tsx")).toContain("<AccountPlanPanel accountId={id} companyName={c.name} />");
  });
});
