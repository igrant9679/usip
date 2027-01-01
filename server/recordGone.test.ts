/**
 * Deleting a record ends what was still going on about it, and says so
 * (2027-01-01, services/recordGone.ts). Its open tasks stayed on the list, and
 * a sequence went on filing new ones about somebody who was gone.
 *
 * Also here: deleting a company takes its contacts and deals with it, which
 * its box didn't say and of which no copy was kept.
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
import { processEnrollments } from "./sequenceEngine";
import { letGoOf } from "./services/recordGone";
import { COMPANY_DELETE_SCOPE, OPEN_TASKS_GO, PERSON_GOES, withLetGo } from "@shared/recordDelete";
import { exitReasonLabel } from "@shared/sequenceBookingStop";

const WS = 2, OTHER = 9, ME = 1;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const read = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");
const caller = () => appRouter.createCaller({
  user: { id: ME, openId: "u1", email: "u1@example.com", name: "U1", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
let next = 1;
const task = (relatedType: string | null, relatedId: number | null, o: Record<string, unknown> = {}) => {
  const id = next++;
  rows("tasks").push({ id, workspaceId: WS, title: `T${id}`, status: "open", completedAt: null, ownerUserId: 7, relatedType, relatedId, ...o });
  return id;
};
const status = (id: number) => rows("tasks").find((t) => t.id === id).status;
const enrol = (who: Record<string, number>, o: Record<string, unknown> = {}) => {
  const id = next++;
  rows("enrollments").push({ id, workspaceId: WS, sequenceId: 60, contactId: null, leadId: null, prospectId: null, status: "active", currentStep: 0, startedAt: new Date("2026-12-01T10:00:00Z"), nextActionAt: null, resumeAt: null, exitReason: null, ...who, ...o });
  return id;
};
const place = (id: number) => { const e = rows("enrollments").find((x) => x.id === id); return e.exitReason ? `${e.status} ${e.exitReason}` : e.status; };
const audits = (entityType: string) => rows("audit_log").filter((a) => a.entityType === entityType);

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  next = 1;
  rows("workspaces").push({ id: WS, name: "W", slug: "w", ownerUserId: ME, archivedAt: null, plan: "trial" });
  rows("users").push({ id: ME, name: "Me" });
  rows("workspace_members").push({ id: 1, workspaceId: WS, userId: ME, role: "admin", deactivatedAt: null, inviteToken: null, lastActiveAt: new Date() });
  for (const id of [1, 2]) {
    rows("accounts").push({ id, workspaceId: WS, name: `Company ${id}` });
    rows("contacts").push({ id, workspaceId: WS, accountId: id, firstName: "Ada", lastName: `C${id}`, email: `c${id}@example.com` });
    rows("leads").push({ id, workspaceId: WS, firstName: "Ben", lastName: `L${id}`, email: `l${id}@example.com` });
    rows("prospects").push({ id, workspaceId: WS, firstName: "Cy", lastName: `P${id}`, email: `p${id}@example.com`, linkedContactId: id });
    rows("opportunities").push({ id, workspaceId: WS, accountId: id, name: `Deal ${id}`, stage: "discovery", value: "1000" });
    rows("proposals").push({ id, workspaceId: WS, title: `Proposal ${id}`, status: "draft" });
  }
});

describe("the open tasks about a deleted record", () => {
  const DELETES: Array<[string, () => Promise<unknown>]> = [
    ["contact", () => caller().contacts.delete({ id: 1 })],
    ["contact", () => caller().contacts.bulkDelete({ ids: [1] })],
    ["lead", () => caller().leads.delete({ id: 1 })],
    ["lead", () => caller().leads.bulkDelete({ ids: [1] })],
    ["prospect", () => caller().prospects.delete({ prospectId: 1 })],
    ["prospect", () => caller().prospects.bulkDelete({ prospectIds: [1] })],
    ["opportunity", () => caller().opportunities.delete({ id: 1 })],
    ["proposal", () => caller().proposals.delete({ id: 1 })],
    ["account", () => caller().accounts.delete({ id: 1 })],
    ["account", () => caller().accounts.bulkDelete({ ids: [1] })],
  ];

  it("are cancelled with it, whichever way it is deleted, and the answer says how many", async () => {
    for (const [type, go] of DELETES) {
      const gone = [task(type, 1), task(type, 1, { status: "snoozed" }), task(type, 1, { status: "in_progress" }), task(type, 1, { status: "draft" })];
      const stay = [task(type, 2), task(type === "lead" ? "contact" : "lead", 77), task(null, null)];
      const before = rows(`${type === "opportunity" ? "opportunitie" : type}s`).map((r) => ({ ...r }));
      const r = await go();
      expect(r, type).toMatchObject({ tasksCancelled: 4, sequencesStopped: 0 });
      expect(gone.map(status), type).toEqual(["cancelled", "cancelled", "cancelled", "cancelled"]);
      expect(stay.map(status), type).toEqual(["open", "open", "open"]);
      const table = rows(`${type === "opportunity" ? "opportunitie" : type}s`);
      table.splice(0, table.length, ...before);
      if (type === "account") { if (!rows("contacts").some((c) => c.id === 1)) rows("contacts").push({ id: 1, workspaceId: WS, accountId: 1 }); }
    }
  });

  it("a finished task stays finished, and another workspace's task is not touched", async () => {
    const at = new Date("2026-12-01T10:00:00Z");
    const done = task("lead", 1, { status: "done", completedAt: at }), cancelled = task("lead", 1, { status: "cancelled" }), theirs = task("lead", 1, { workspaceId: OTHER });
    expect(await caller().leads.delete({ id: 1 })).toEqual({ ok: true, tasksCancelled: 0, sequencesStopped: 0 });
    expect([done, cancelled, theirs].map(status)).toEqual(["done", "cancelled", "open"]);
    expect(rows("tasks")[0].completedAt).toEqual(at);
    expect(audits("record_gone")).toHaveLength(0);
  });

  it("nothing is cancelled for a record that isn't this workspace's", async () => {
    rows("leads").push({ id: 50, workspaceId: OTHER, firstName: "Not", lastName: "Ours" });
    rows("contacts").push({ id: 50, workspaceId: OTHER, firstName: "Not", lastName: "Ours" });
    const mine = [task("lead", 50), task("contact", 50)];
    await caller().leads.delete({ id: 50 });
    await caller().contacts.delete({ id: 50 });
    expect(mine.map(status)).toEqual(["open", "open"]);
    expect(rows("leads").some((l) => l.id === 50) && rows("contacts").some((c) => c.id === 50)).toBe(true);
  });

  it("are written down, so they can be found again", async () => {
    const ids = [task("prospect", 1), task("prospect", 2)];
    await caller().prospects.bulkDelete({ prospectIds: [1, 2] });
    expect(audits("record_gone")).toHaveLength(1);
    expect(audits("record_gone")[0]).toMatchObject({ workspaceId: WS, actorUserId: ME, action: "update", after: { records: { prospect: [1, 2] }, tasksCancelled: ids, enrollmentsEnded: [] } });
  });

  it("more than one part's worth, each once", async () => {
    const ids = Array.from({ length: 320 }, (_, i) => task("prospect", 1000 + i));
    const extra = task("prospect", 1000);
    expect(await letGoOf(h.db, { workspaceId: WS, actorUserId: ME }, { prospect: Array.from({ length: 320 }, (_, i) => 1000 + i), contact: [] })).toEqual({ tasksCancelled: 321, sequencesStopped: 0 });
    expect([...ids, extra].every((id) => status(id) === "cancelled")).toBe(true);
  });

  it("a failure is logged and the deletion stands", async () => {
    task("lead", 1);
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const real = h.db.update;
    h.db.update = (t: any) => { return { set: (v: any) => { if (v.status === "cancelled") throw new Error("boom"); return real(t).set(v); } }; };
    expect(await caller().leads.delete({ id: 1 })).toEqual({ ok: true, tasksCancelled: 0, sequencesStopped: 0 });
    expect(said.mock.calls.some((c) => String(c[0]).includes("[recordGone]"))).toBe(true);
    said.mockRestore();
    expect(rows("leads").map((l) => l.id)).toEqual([2]);
  });
});

describe("the sequences of a deleted person", () => {
  const PEOPLE: Array<[string, () => Promise<unknown>]> = [
    ["contactId", () => caller().contacts.delete({ id: 1 })],
    ["leadId", () => caller().leads.bulkDelete({ ids: [1] })],
    ["prospectId", () => caller().prospects.bulkDelete({ prospectIds: [1] })],
  ];

  it("end, running or paused, and the next person's goes on", async () => {
    for (const [by, go] of PEOPLE) {
      const gone = [enrol({ [by]: 1 }), enrol({ [by]: 1 }, { sequenceId: 61, status: "paused", resumeAt: new Date() })];
      const stay = [enrol({ [by]: 2 }), enrol({ [by]: 1 }, { workspaceId: OTHER }), enrol({ [by]: 1 }, { status: "finished" })];
      expect(await go(), by).toMatchObject({ sequencesStopped: 2 });
      expect(gone.map(place), by).toEqual(["exited record_deleted", "exited record_deleted"]);
      expect(rows("enrollments").find((e) => e.id === gone[1]).resumeAt, by).toBeNull();
      expect(stay.map(place), by).toEqual(["active", "active", "finished"]);
    }
  });

  it("the same number under another kind is somebody else", async () => {
    const other = [enrol({ contactId: 1 }), enrol({ prospectId: 1 })];
    await caller().leads.delete({ id: 1 });
    expect(other.map(place)).toEqual(["active", "active"]);
  });

  it("counted by sequence, not by person", async () => {
    enrol({ leadId: 1 }); enrol({ leadId: 2 });
    expect(await caller().leads.bulkDelete({ ids: [1, 2] })).toEqual({ deleted: 2, tasksCancelled: 0, sequencesStopped: 1 });
  });

  it("the engine ends the ones left from before, and files no task about nobody", async () => {
    rows("sequences").push({ id: 60, workspaceId: WS, name: "Calls", status: "active", steps: [{ type: "task", taskTitle: "Call them" }], settings: {}, ownerUserId: ME });
    const gone = [enrol({ contactId: 70 }), enrol({ leadId: 70 }), enrol({ prospectId: 70 })], here = [enrol({ contactId: 2 }), enrol({ leadId: 2 }), enrol({ prospectId: 2 })];
    rows("leads").push({ id: 70, workspaceId: OTHER });
    await processEnrollments();
    expect(gone.map(place)).toEqual(Array(3).fill("exited record_deleted"));
    expect(here.map(place)).toEqual(Array(3).fill("active"));
    expect(rows("tasks").map((t) => `${t.relatedType} ${t.relatedId}`).sort()).toEqual(["contact 2", "lead 2", "prospect 2"]);
  });

  it("the sequence lists them without a link to nowhere, and with nothing coming next", async () => {
    rows("sequences").push({ id: 60, workspaceId: WS, name: "Calls", status: "active", steps: [], settings: {}, ownerUserId: ME });
    enrol({ leadId: 1 }); enrol({ leadId: 2 }); enrol({ prospectId: 1 }); enrol({ prospectId: 2 });
    await caller().leads.delete({ id: 1 });
    await caller().prospects.delete({ prospectId: 1 });
    const list = await caller().sequences.listEnrollments({ sequenceId: 60 });
    expect(list.map((e: any) => [e.leadId ?? e.prospectId, e.personName, e.leadHref, e.personId, e.exitReason]).sort()).toEqual([
      [1, null, null, null, "record_deleted"], [1, null, null, null, "record_deleted"],
      [2, "Ben L2", "/leads/2", null, null], [2, "Cy P2", null, 2, null],
    ]);
    const tab = read("client/src/pages/usip/SequenceEditor.tsx");
    expect(tab).toContain('e?.status === "active" && e?.nextActionAt && ` · Next ');
    expect(tab).toContain('e?.exitReason === GONE_EXIT_REASON ? "Deleted record"');
  });

  it("the sequence says why", () => {
    expect(exitReasonLabel("record_deleted")).toBe("Their record was deleted");
    expect(exitReasonLabel("booked_meeting")).toBe("Booked a meeting");
  });
});

describe("deleting a company", () => {
  it("ends its contacts' sequences", async () => {
    const [theirs, other] = [enrol({ contactId: 1 }), enrol({ contactId: 2 })];
    expect(await caller().accounts.delete({ id: 1 })).toMatchObject({ sequencesStopped: 1 });
    expect([theirs, other].map(place)).toEqual(["exited record_deleted", "active"]);
  });

  it("cancels the tasks about its contacts and deals too, and keeps a copy of both", async () => {
    const gone = [task("account", 1), task("contact", 1), task("opportunity", 1)], stay = [task("contact", 2), task("opportunity", 2)];
    expect(await caller().accounts.delete({ id: 1 })).toEqual({ ok: true, tasksCancelled: 3, sequencesStopped: 0 });
    expect([...gone, ...stay].map(status)).toEqual(["cancelled", "cancelled", "cancelled", "open", "open"]);
    expect([rows("contacts"), rows("opportunities")].map((t) => t.map((r) => r.id))).toEqual([[2], [2]]);
    const [kept] = audits("account");
    expect(kept.before).toMatchObject({ id: 1, name: "Company 1" });
    expect(kept.after.deletedWithIt).toMatchObject({ contacts: [{ id: 1, email: "c1@example.com" }], opportunities: [{ id: 1, name: "Deal 1" }] });
  });

  it("leaves no People row pointing at a contact that went with it", async () => {
    await caller().accounts.delete({ id: 1 });
    expect(rows("prospects").map((p) => p.linkedContactId)).toEqual([null, 2]);
  });
});

describe("what the boxes and the messages say", () => {
  it("what ended, only when something did", () => {
    expect(withLetGo("Lead deleted", { tasksCancelled: 0, sequencesStopped: 0 })).toBe("Lead deleted");
    expect(withLetGo("Lead deleted", undefined)).toBe("Lead deleted");
    expect(withLetGo("Lead deleted", { tasksCancelled: 1, sequencesStopped: 0 })).toBe("Lead deleted: 1 open task cancelled");
    expect(withLetGo("Lead deleted", { tasksCancelled: 0, sequencesStopped: 1 })).toBe("Lead deleted: stopped in 1 sequence");
    expect(withLetGo("12 leads deleted", { tasksCancelled: 1200, sequencesStopped: 3 })).toBe("12 leads deleted: 1,200 open tasks cancelled, stopped in 3 sequences");
  });

  it("every box that deletes a record says what ends, and every message goes through the one that counts", () => {
    const FILES: Array<[string, string[], number]> = [
      ["client/src/components/usip/RecordDrawer.tsx", ["${OPPORTUNITY_DELETE_SCOPE}. ${OPEN_TASKS_GO}", "${COMPANY_DELETE_SCOPE}. Sequences stop writing to its contacts, and open tasks about any of them are cancelled.", "permanently deleted. ${PERSON_GOES}"], 1],
      ["client/src/components/usip/people/SelectionToolbar.tsx", ["Campaigns and sequences stop writing to them, and open tasks about them are cancelled.", "${DELETED_PEOPLE} This cannot be undone.`", "${DELETED_PEOPLE} This cannot be undone here"], 1],
      ["client/src/pages/usip/Leads.tsx", ["This lead will be permanently deleted. ${PERSON_GOES}", "${total.toLocaleString()}. ${PERSON_GOES}", "description: `${PERSON_GOES} This cannot be undone.`"], 2],
      ["client/src/pages/usip/OpportunityDetail.tsx", ["${OPPORTUNITY_DELETE_SCOPE}. ${OPEN_TASKS_GO}"], 1],
      ["client/src/pages/usip/ProposalDetail.tsx", ["every pricing version. ${OPEN_TASKS_GO}"], 1],
      ["client/src/pages/usip/Proposals.tsx", ["every pricing version. ${OPEN_TASKS_GO}"], 1],
    ];
    for (const [f, boxes, messages] of FILES) {
      const src = read(f);
      for (const b of boxes) expect(src, f).toContain(b);
      expect((src.match(/recordDeleted\(utils, /g) ?? []).length, f).toBe(messages);
    }
    expect([OPEN_TASKS_GO, PERSON_GOES]).toEqual(["Open tasks about it are cancelled.", "Sequences stop writing to them, and open tasks about them are cancelled."]);
    expect(COMPANY_DELETE_SCOPE).toBe("along with its contacts, its deals and everything on them, and its customer record");
  });

  it("tasks and sequences are read again only when some ended", () => {
    const src = read("client/src/lib/recordDeleted.ts");
    expect(src).toContain("if (r.tasksCancelled) void invalidateTaskReads(utils);");
    expect(src).toContain("if (r.sequencesStopped) invalidateEnrollmentReads(utils);");
  });
});
