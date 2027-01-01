/**
 * A territory and a routing rule can be changed (2027-01-01). Both could only
 * be deleted and made again, and deleting a territory unlinks every account
 * and rule in it. And a sequence copied from a template, which starts private,
 * can be shared.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const h = vi.hoisted(() => ({ db: null as any, role: "manager", user: 1 }));
vi.mock("./db", async (orig) => ({ ...(await orig<Record<string, unknown>>()), getDb: async () => h.db }));
vi.mock("./audit", async (orig) => ({ ...(await orig<Record<string, unknown>>()), recordAudit: async () => {} }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { newRuleInput, ruleFrom, rulePatch, type RuleRow } from "../client/src/lib/territoryRule";

const read = (f: string) => readFileSync(join(__dirname, "..", f), "utf8").replace(/\r\n/g, "\n");
const caller = () => appRouter.createCaller({ user: { id: h.user, role: "user", name: "Alex" }, req: { headers: {}, cookies: {} }, res: {} } as any);
const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
const rule: RuleRow = { name: "Libraries", priority: 10, industry: "Libraries", country: "US", state: null, companyContains: null, territoryId: 3, ownerUserId: 7 };
const asForm = (o: Partial<Record<keyof RuleRow, string>> = {}) =>
  form({ name: "Libraries", priority: "10", industry: "Libraries", country: "US", state: "", companyContains: "", territoryId: "3", ownerUserId: "7", ...o });

describe("a routing rule's box", () => {
  it("unchanged, nothing is sent: so an owner who has left doesn't block renaming", () => {
    expect(rulePatch(rule, ruleFrom(asForm()))).toEqual({});
    expect(rulePatch(rule, ruleFrom(asForm({ name: " Public libraries " })))).toEqual({ name: "Public libraries" });
  });

  it("a box emptied clears that condition, and a choice taken back clears it too", () => {
    expect(rulePatch(rule, ruleFrom(asForm({ industry: " ", state: "TX", territoryId: "", ownerUserId: "8", priority: "5" }))))
      .toEqual({ industry: null, state: "TX", territoryId: null, ownerUserId: 8, priority: 5 });
  });

  it("a new rule leaves out what was left blank, and has a place in the order", () => {
    expect(newRuleInput(ruleFrom(form({ name: "Any", priority: "" })))).toEqual({ name: "Any", priority: 100, active: true });
    expect(newRuleInput(ruleFrom(asForm({ priority: "0" })))).toMatchObject({ priority: 0, territoryId: 3, ownerUserId: 7, industry: "Libraries" });
  });
});

describe("saved by a manager", () => {
  beforeEach(() => {
    h.role = "manager"; h.user = 1;
    h.db = makeSqlFakeDb({ roles: { 4: h.role }, wsId: () => 4 } as any);
  });

  it("the territory keeps its id, so its accounts and rules stay with it", async () => {
    h.db.rowsOf("territories").push({ id: 3, workspaceId: 4, name: "North" });
    await caller().territories.update({ id: 3, patch: { name: "North and East" } });
    expect(h.db.rowsOf("territories").map((t: any) => [t.id, t.name])).toEqual([[3, "North and East"]]);
  });
});

describe("the pages", () => {
  const terr = read("client/src/pages/usip/Territories.tsx");
  const seq = read("client/src/pages/usip/SequencesV2.tsx");

  it("only a manager is offered the pencils", () => {
    expect(terr).toContain("{canEdit && <Button variant=\"ghost\" size=\"icon-sm\" aria-label={`Rename territory ${t.name}`}");
    expect(terr).toContain("{canEdit && <Button variant=\"ghost\" size=\"icon-sm\" aria-label={`Edit rule ${r.name}`}");
  });

  it("the edit box starts from the rule, and an owner who has left is still named in it", () => {
    expect(terr).toContain("{ruleFields(editingRule)}");
    expect(terr).toContain('const GONE = "Someone who has left";');
    expect(terr).toContain("owners.push({ value: String(r.ownerUserId), label: GONE });");
    expect(terr).toContain('(r.ownerUserId ? GONE : "(no owner)")');
    for (const k of ["name", "priority", "industry", "country", "state", "companyContains", "territoryId", "ownerUserId"]) {
      expect(terr).toMatch(new RegExp(`name="${k}"[^\\n]*defaultValue=\\{[^\\n]*r\\?\\.${k}`));
    }
  });

  it("a recommendation dismissed by mistake can be taken back", () => {
    expect(read("client/src/pages/usip/AREPerformance.tsx")).toContain('action: { label: "Undo", onClick: () => reopen.mutate({ id: v.id }) }');
  });

  it("a private sequence says so, and its owner or a manager can share it", () => {
    expect(seq).toContain('{can("manage_sequences") && (isManager || s.ownerUserId === user?.id) && (');
    expect(seq).toContain('visibility: s.visibility === "private" ? "team" : "private"');
    expect(seq.split('s.visibility === "private" && privateMark').length).toBe(3);
  });
});
