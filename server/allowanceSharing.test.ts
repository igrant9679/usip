/**
 * Owner, 2026-12-29, on what prospect data an extra workspace gets: "have
 * them share the first workspace's monthly amount".
 *
 * A plan's number belongs to one workspace, and a workspace with no plan is
 * unlimited (the platform owner's own). workspace.create made every extra
 * workspace with no plan, so anyone who signed up for a Trial could make a
 * second one and take shared prospect data without limit.
 *
 * Held here:
 *   1. a workspace a member makes draws on the month AND the day of the one
 *      it was made from, however many are made and from whichever of them;
 *   2. the platform owner's stay unlimited, and so does every workspace that
 *      was there before;
 *   3. a plan change reaches all of them at once; an ended membership closes
 *      them with it, a renewal reopens those and no others, and nobody makes
 *      a new one from a membership that is over;
 *   4. what cannot be read or linked is never unlimited;
 *   5. every door that makes a workspace says whose amount it uses;
 *   6. the screens say it is shared;
 *   7. (owner, the same day: "stop ended memberships from taking shared data")
 *      an ended membership takes nothing on a shared or lent key, by hand
 *      either, in any of its workspaces, until it is renewed; its own keys,
 *      and every workspace no membership is behind, work as before.
 *
 * Real routers and services against the SQL-evaluating fake.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  process.env.VITE_APP_ID = process.env.VITE_APP_ID || "allowance-sharing-test-app";
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "e".repeat(64);
  return {
    db: null as any,
    audits: [] as Array<Record<string, any>>,
    failRead: null as null | { table: string; error: Error },
    failWrite: null as null | { op: "insert" | "update"; table: string },
    beforeUpdate: null as null | ((table: string) => void),
    card: undefined as unknown,
  };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({
  ...(await a<typeof import("./audit")>()),
  recordAudit: async (e: Record<string, any>) => { h.audits.push(e); },
}));
vi.mock("./seedHelpContent", async (a) => ({ ...(await a<typeof import("./seedHelpContent")>()), seedHelpContent: async () => {} }));
vi.mock("@/lib/trpc", () => ({ trpc: { spend: { allowance: { useQuery: () => ({ data: h.card }) } } } }));

import { getTableName } from "drizzle-orm";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { encryptSecret } from "./_core/crypto";
import { invalidateArchivedWorkspaceCache } from "./_core/workspaceArchive";
import { allowanceAccountOf, workspacesSharing } from "./services/allowanceSharing";
import { allowanceFor, dailyUsedToday, holdAllowance, membershipPlanOf, setMembershipPlan, tryConsume } from "./services/prospectAllowance";
import { invalidatePoolCache } from "./services/prospectPool";
import { singleSourceFor, sourceChoices } from "./services/prospectSourceChoice";
import { eligibleFor } from "./services/prospectSources/registry";
import { countMatches, startRun } from "./services/prospectSources/searchRuns";
import { quickenrichFindEmailByLinkedIn } from "./services/quickenrich";
import { lookupOutside, waitForRun } from "./services/recordLookup";
import { emptyCriteria } from "@shared/prospectSources";
import { membershipEnded, membershipState, provisionMembership, updateMembership } from "./services/membership";
import { ARTICLES } from "./seedHelpContent";
import { MEMBERSHIP_ENDED_CREATE_MESSAGE, MEMBERSHIP_ENDED_RESTORE_MESSAGE, parseProvision } from "@shared/membership";
import {
  ALLOWANCE_ENDED_REASON, ALLOWANCE_UNKNOWN_REASON, PLAN_MONTHLY_LIMIT, allowanceLauncherLine, allowanceNewWorkspaceLine, allowancePeriod, allowanceSharedLine, allowanceUsedUpReason, buildAllowance, planDailyCap,
} from "@shared/prospectAllowance";
import { workspaceSharedAllowance } from "../drizzle/schema";
import { ProspectAllowanceCard } from "../client/src/components/usip/settings/ProspectAllowanceCard";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
/** The text between two anchors, both required (an anchor that is gone fails, it is never -1). */
const between = (src: string, from: string, to: string) => {
  const a = src.indexOf(from);
  expect(a, `anchor "${from}"`).toBeGreaterThan(-1);
  const b = src.indexOf(to, a + from.length);
  expect(b, `anchor "${to}"`).toBeGreaterThan(-1);
  return src.slice(a, b);
};

/** The platform owner's workspace, whose keys are the shared pool. */
const LSI = 2;
const OWNER = 1, MEMBER = 5, NEWCOMER = 7;

function withFailures(db: any) {
  const { select, insert, update } = { select: db.select.bind(db), insert: db.insert.bind(db), update: db.update.bind(db) };
  db.select = (...args: any[]) => {
    const chain = select(...args);
    const from = chain.from.bind(chain);
    chain.from = (table: any) => {
      if (h.failRead && getTableName(table) === h.failRead.table) throw h.failRead.error;
      return from(table);
    };
    return chain;
  };
  const guarded = (op: "insert" | "update", real: (t: any) => any) => (table: any) => {
    if (h.failWrite?.op === op && h.failWrite.table === getTableName(table)) throw new Error(`simulated failure: ${op} ${h.failWrite.table}`);
    return real(table);
  };
  db.insert = guarded("insert", insert);
  db.update = guarded("update", update);
  return db;
}

const user = (id: number, over: Record<string, unknown> = {}) => ({
  id, openId: `local:${id}`, name: `User ${id}`, email: `user${id}@example.com`, loginMethod: "password", role: "user",
  passwordHash: "$2a$12$fixturehashfixturehashfixturehashfixturehashfixturehash", mfaTotpSecret: null, mfaTotpEnabledAt: null,
  sessionVersion: 0, emailVerifiedAt: new Date("2026-11-01T00:00:00Z"), emailVerifyTokenHash: null, ...over,
});
const joins = (workspaceId: number, userId: number, role = "super_admin") =>
  rows("workspace_members").push({ id: 500 + rows("workspace_members").length, workspaceId, userId, role, deactivatedAt: null, inviteToken: null, inviteExpiresAt: null, title: null, createdAt: new Date() });

function caller(userId: number, ws: number | null) {
  return appRouter.createCaller({
    user: rows("users").find((x) => x.id === userId),
    req: { protocol: "https", headers: ws == null ? {} : { "x-workspace-id": String(ws) }, socket: { remoteAddress: "127.0.0.1" } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
}
async function refusal(p: Promise<unknown>): Promise<{ code?: string; status?: number; message: string }> {
  try { await p; } catch (e: any) { return { code: e.code, status: e.status, message: e.message }; }
  throw new Error("expected a refusal, but it resolved");
}

const workspace = (id: number) => rows("workspaces").find((w) => w.id === id);
const link = (id: number) => rows("workspace_shared_allowance").find((l) => l.workspaceId === id);
const settings = (id: number) => rows("workspace_settings").find((s) => s.workspaceId === id);
const monthUsed = (ws: number) => rows("prospect_allowance_usage").find((r) => r.workspaceId === ws)?.used ?? 0;
const setUsed = (ws: number, used: number) => {
  rows("prospect_allowance_usage").push({ id: 900 + ws, workspaceId: ws, period: allowancePeriod(), used });
};
const people = (n: number, tag: string) => Array.from({ length: n }, (_, i) => ({ linkedinUrl: `https://www.linkedin.com/in/${tag}-${i}` }));
const make = async (userId: number, from: number, name = "Client Co") => (await caller(userId, from).workspace.create({ name })).id;

/** Someone who signed up in the app: their own Trial workspace. */
const signUp = async () => (await caller(NEWCOMER, null).workspace.createOwn({ name: "Fresh Start" })).id;
/** A membership bought on the site by someone with an account. */
async function buy(plan = "contributor") {
  const p = parseProvision({ externalId: "sub-1", email: `user${MEMBER}@example.com`, plan });
  if (!p.ok) throw new Error(p.error);
  return (await provisionMembership(p.value)).workspaceId;
}
const site = (change: { plan?: string; status?: string }) =>
  updateMembership({ externalId: "sub-1", plan: (change.plan ?? null) as never, status: (change.status ?? null) as never });

beforeEach(() => {
  h.db = withFailures(makeSqlFakeDb({ realMembers: true, beforeUpdate: (t) => h.beforeUpdate?.(t) }));
  h.audits = []; h.failRead = null; h.failWrite = null; h.beforeUpdate = null; h.card = undefined;
  invalidateArchivedWorkspaceCache();
  invalidatePoolCache();
  process.env.SELF_SERVE_SIGNUP = "trial";
  delete process.env.QUICKENRICH_API_KEY;
  rows("workspaces").push({ id: LSI, name: "LSI Media", slug: "lsi", ownerUserId: OWNER, archivedAt: null, plan: "trial", logoUrl: null });
  rows("users").push(user(OWNER, { role: "admin" }), user(MEMBER), user(NEWCOMER));
  joins(LSI, OWNER);
  rows("workspace_settings").push({ workspaceId: LSI, membershipPlan: null, quickenrichApiKeyEnc: encryptSecret("pool-qe-key"), apolloApiKeyEnc: encryptSecret("pool-apollo-key") });
  // The pool every workspace borrows from, with no ceiling: only a plan holds anything back.
  rows("platform_settings").push({ settingKey: "prospectPool", value: { workspaceId: LSI } });
  for (const slug of ["quickenrich", "apollo"]) rows("prospect_pool_sources").push({ slug, shared: true, monthlyCeiling: null, sourceNumber: null, description: null });
});

describe("1. a workspace a member makes shares the first one's amount", () => {
  it("someone on a Trial cannot get more data by making more workspaces", async () => {
    const first = await signUp();
    const second = await make(NEWCOMER, first);
    expect(await membershipPlanOf(second)).toBe("trial");

    // 20 in the first, then 20 asked for in the second: the day's 25 is one day between them.
    await (await holdAllowance(first, "quickenrich", 20)).settle(people(20, "a"));
    const hold = await holdAllowance(second, "quickenrich", 20);
    expect(hold).toMatchObject({ metered: true, granted: planDailyCap("trial") - 20 });
    await hold.settle(people(5, "b"));
    expect((await holdAllowance(second, "quickenrich", 1)).granted).toBe(0);
    expect((await holdAllowance(first, "quickenrich", 1)).granted).toBe(0);
    // Every unit is on the first workspace's month; the second has none of its own.
    expect(monthUsed(first)).toBe(25);
    expect(rows("prospect_allowance_usage").map((r) => r.workspaceId)).toEqual([first]);
    expect(new Set(rows("prospect_allowance_daily").map((r) => r.workspaceId))).toEqual(new Set([first]));
    expect(await dailyUsedToday(second, "quickenrich")).toBe(25);
  });

  it("the last units of the month go to whichever asks first, and never pass the plan's number", async () => {
    const first = await signUp();
    const second = await make(NEWCOMER, first);
    setUsed(first, 245);
    const [a, b] = await Promise.all([holdAllowance(first, "quickenrich", 5), holdAllowance(second, "quickenrich", 5)]);
    expect(a.granted + b.granted).toBe(5);
    expect(monthUsed(first)).toBe(PLAN_MONTHLY_LIMIT.trial);
    const none = await holdAllowance(second, "quickenrich", 5);
    expect(none.granted).toBe(0);
    // It says why, though this workspace may have used nothing itself.
    expect(none.reason).toMatch(/^Prospect data for this month is used up \(250 of 250\)\. That amount is shared by 2 workspaces\. It resets on /);
    // The same through the counter alone.
    expect(await tryConsume(second, 1)).toBe(0);
  });

  it("what is not delivered goes back to the shared amount", async () => {
    const first = await signUp();
    const second = await make(NEWCOMER, first);
    await (await holdAllowance(second, "quickenrich", 10)).settle(people(3, "c"));
    expect(monthUsed(first)).toBe(3);
    expect(await dailyUsedToday(first, "quickenrich")).toBe(3);
  });

  it("one made from a made one shares the same amount, all the way back", async () => {
    const first = await signUp();
    const second = await make(NEWCOMER, first);
    const third = await make(NEWCOMER, second);
    expect(link(third)).toMatchObject({ sharesWith: first });
    expect(await allowanceAccountOf(third)).toEqual({ accountId: first, plan: "trial" });
    setUsed(first, 240);
    for (const ws of [first, second, third]) {
      expect(await allowanceFor(ws)).toMatchObject({ plan: "trial", used: 240, remaining: 10, sharedBy: 3 });
    }
  });

  it("each workspace still counts its own people: one saved in two of them counts twice", async () => {
    const first = await signUp();
    const second = await make(NEWCOMER, first);
    const same = people(1, "same");
    await (await holdAllowance(first, "quickenrich", 1)).settle(same);
    await (await holdAllowance(second, "quickenrich", 1)).settle(same);
    expect(monthUsed(first)).toBe(2);
    await (await holdAllowance(second, "quickenrich", 1)).settle(same);
    expect(monthUsed(first)).toBe(2);
  });

  it("finds people through one prospect source, as every workspace on a plan does", async () => {
    const second = await make(NEWCOMER, await signUp());
    expect(await singleSourceFor(second)).not.toBeNull();
  });

  it("still takes a super admin to make one", async () => {
    const first = await signUp();
    joins(first, MEMBER, "admin");
    expect(await refusal(caller(MEMBER, first).workspace.create({ name: "Side Door" }))).toMatchObject({ code: "FORBIDDEN" });
    expect(rows("workspaces")).toHaveLength(2);
  });
});

describe("2. the platform owner's workspaces, and those already there", () => {
  it("one the platform owner makes is unlimited and linked to nothing", async () => {
    const id = await make(OWNER, LSI);
    expect(rows("workspace_shared_allowance")).toEqual([]);
    expect(await allowanceFor(id)).toEqual({ plan: null });
    expect(await tryConsume(id, 9000)).toBe(9000);
    expect((await holdAllowance(id, "quickenrich", 400)).granted).toBe(400);
    expect(rows("prospect_allowance_usage")).toEqual([]);
  });

  it("even when they make it while working in a member's workspace", async () => {
    const first = await signUp();
    joins(first, OWNER);
    const id = await make(OWNER, first);
    expect(link(id)).toBeUndefined();
    expect(await allowanceFor(id)).toEqual({ plan: null });
  });

  it("a workspace that was there before, on no plan and never linked, keeps no limit", async () => {
    rows("workspaces").push({ id: 40, name: "Earlier", slug: "earlier", ownerUserId: OWNER, archivedAt: null, plan: "trial", logoUrl: null });
    rows("workspace_settings").push({ workspaceId: 40, membershipPlan: null });
    expect(await allowanceAccountOf(40)).toEqual({ accountId: 40, plan: null });
    expect(await tryConsume(40, 9000)).toBe(9000);
    expect(await singleSourceFor(40)).toBeNull();
  });

  it("someone else's, made from one of the platform owner's, has what that one has: no limit until it is given a plan", async () => {
    joins(LSI, MEMBER);
    const id = await make(MEMBER, LSI);
    expect(link(id)).toMatchObject({ sharesWith: LSI });
    expect(await allowanceFor(id)).toEqual({ plan: null });
    settings(LSI).membershipPlan = "member";
    expect(await allowanceFor(id)).toMatchObject({ plan: "member", limit: 1000 });
  });

  it("the platform owner can put one on its own plan, and taking it off shares again", async () => {
    const first = await signUp();
    const second = await make(NEWCOMER, first);
    setUsed(first, 250);
    await caller(OWNER, LSI).spend.setMembershipPlan({ workspaceId: second, plan: "steward" });
    expect(await allowanceFor(second)).toEqual(buildAllowance("steward", 0, allowancePeriod()));
    expect(await workspacesSharing(first)).toEqual([]);
    const row = async (id: number) => (await caller(OWNER, LSI).spend.platform({ days: 7 })).workspaces.find((w) => w.id === id)!;
    expect((await row(second)).sharesWith).toEqual({ id: first, name: "Fresh Start", now: false });

    await caller(OWNER, LSI).spend.setMembershipPlan({ workspaceId: second, plan: null });
    expect(await allowanceFor(second)).toMatchObject({ plan: "trial", used: 250, remaining: 0, sharedBy: 2 });
    expect((await row(second)).sharesWith).toEqual({ id: first, name: "Fresh Start", now: true });
    expect((await row(first)).sharesWith).toBeNull();
    expect((await row(LSI)).sharesWith).toBeNull();
  });
});

describe("3. when the first workspace's plan changes, or its membership ends", () => {
  it("an upgrade and a downgrade reach every workspace at once, with what was used kept", async () => {
    const first = await buy("contributor");
    const second = await make(MEMBER, first);
    setUsed(first, 1200);
    expect(await allowanceFor(second)).toMatchObject({ plan: "contributor", limit: 3000, used: 1200 });
    await site({ plan: "steward" });
    expect(await allowanceFor(second)).toMatchObject({ plan: "steward", limit: 5000, used: 1200, remaining: 3800 });
    await site({ plan: "member" });
    expect(await allowanceFor(second)).toMatchObject({ plan: "member", remaining: 0 });
    expect((await holdAllowance(second, "quickenrich", 1)).granted).toBe(0);
    // Nothing was copied onto it.
    expect(settings(second).membershipPlan ?? null).toBeNull();
    // The site reads what all of them took.
    expect((await membershipState("sub-1")).usage).toMatchObject({ used: 1200, limit: 1000 });
  });

  it("an ended membership archives them with it, its owner can restore none, and a renewal reopens them", async () => {
    const first = await buy();
    const second = await make(MEMBER, first);
    const third = await make(MEMBER, second);
    await site({ status: "ended" });
    for (const id of [first, second, third]) {
      expect(workspace(id).archivedAt, String(id)).toBeInstanceOf(Date);
      expect(await membershipEnded(id)).toBe(true);
      expect(await refusal(caller(MEMBER, id).dangerZone.unarchiveWorkspace())).toMatchObject({ code: "FORBIDDEN", message: MEMBERSHIP_ENDED_RESTORE_MESSAGE });
    }
    // Each one's own log says why.
    for (const id of [second, third]) {
      expect(h.audits).toContainEqual(expect.objectContaining({ workspaceId: id, action: "update", after: { via: "membership_site", archived: true, sharesPlanOfWorkspace: first } }));
    }
    await site({ status: "active" });
    for (const id of [first, second, third]) {
      expect(workspace(id).archivedAt, String(id)).toBeNull();
      expect(await membershipEnded(id)).toBe(false);
    }
    expect(rows("workspace_shared_allowance").every((l) => l.closedWith == null)).toBe(true);
    // The platform owner's was never touched.
    expect(workspace(LSI).archivedAt).toBeNull();
  });

  it("a renewal leaves alone one its owner had archived, and one restored by hand and archived again", async () => {
    const first = await buy();
    const archivedBefore = await make(MEMBER, first);
    const restoredByHand = await make(MEMBER, first);
    const theirs = new Date("2026-12-01T00:00:00Z");
    workspace(archivedBefore).archivedAt = theirs;
    await site({ status: "ended" });
    expect(workspace(archivedBefore).archivedAt).toBe(theirs);
    expect(link(archivedBefore).closedWith ?? null).toBeNull();
    // The platform owner restores the other for them, and they archive it later.
    joins(restoredByHand, OWNER);
    await caller(OWNER, restoredByHand).dangerZone.unarchiveWorkspace();
    expect(workspace(restoredByHand).archivedAt).toBeNull();
    await caller(MEMBER, restoredByHand).dangerZone.archiveWorkspace();
    await site({ status: "active" });
    expect(workspace(first).archivedAt).toBeNull();
    expect(workspace(archivedBefore).archivedAt).toBe(theirs);
    expect(workspace(restoredByHand).archivedAt).toBeInstanceOf(Date);
    // Now that the membership is active they can restore it themselves.
    await caller(MEMBER, archivedBefore).dangerZone.unarchiveWorkspace();
    expect(workspace(archivedBefore).archivedAt).toBeNull();
  });

  it("one the platform owner put on a plan of its own stays open", async () => {
    const first = await buy();
    const second = await make(MEMBER, first);
    settings(second).membershipPlan = "member";
    await site({ status: "ended" });
    expect(workspace(first).archivedAt).toBeInstanceOf(Date);
    expect(workspace(second).archivedAt).toBeNull();
    expect(await membershipEnded(second)).toBe(false);
  });

  it("no new workspace is made from a membership that is over, from any of its workspaces", async () => {
    const first = await buy();
    const second = await make(MEMBER, first);
    await site({ status: "ended" });
    const before = rows("workspaces").length;
    for (const from of [first, second]) {
      expect(await refusal(caller(MEMBER, from).workspace.create({ name: "Carry On" }))).toMatchObject({ code: "FORBIDDEN", message: MEMBERSHIP_ENDED_CREATE_MESSAGE });
    }
    expect(rows("workspaces")).toHaveLength(before);
    await site({ status: "active" });
    expect(link(await make(MEMBER, first))).toMatchObject({ sharesWith: first });
  });

  it("an ending that could not close them all is not recorded as ended, and the site's retry finishes it", async () => {
    const first = await buy();
    const second = await make(MEMBER, first);
    h.failWrite = { op: "update", table: "workspace_shared_allowance" };
    await refusal(site({ status: "ended" }));
    expect(rows("membership_links")[0].status).toBe("active");
    h.failWrite = null;
    await site({ status: "ended" });
    expect(rows("membership_links")[0].status).toBe("ended");
    expect(workspace(second).archivedAt).toBeInstanceOf(Date);
  });

  it("archiving the first workspace by hand closes nothing else: its membership is still paid for", async () => {
    const first = await buy();
    const second = await make(MEMBER, first);
    await caller(MEMBER, first).dangerZone.archiveWorkspace();
    expect(workspace(second).archivedAt).toBeNull();
    expect((await holdAllowance(second, "quickenrich", 3)).granted).toBe(3);
    expect(monthUsed(first)).toBe(3);
  });
});

describe("4. what cannot be read or linked is never unlimited", () => {
  it("a workspace that could not be linked opens to nobody and is archived", async () => {
    const first = await signUp();
    h.failWrite = { op: "insert", table: "workspace_shared_allowance" };
    expect(await refusal(caller(NEWCOMER, first).workspace.create({ name: "Half Made" }))).toMatchObject({ message: "Could not create the workspace." });
    const orphan = rows("workspaces").find((w) => w.name === "Half Made");
    expect(orphan.archivedAt).toBeInstanceOf(Date);
    expect(rows("workspace_members").some((m) => m.workspaceId === orphan.id)).toBe(false);
  });

  it("the link is there before the first member is: nobody can open it unlinked", () => {
    const fn = between(read("server/services/workspaceCreation.ts"), "export async function createWorkspace(", "\n}\n");
    const linked = fn.indexOf("await linkSharedAllowance(db,");
    const joined = fn.indexOf("db.insert(workspaceMembers)");
    expect(linked).toBeGreaterThan(-1);
    expect(joined).toBeGreaterThan(-1);
    expect(linked).toBeLessThan(joined);
  });

  it("a link that cannot be read stops shared data and says so", async () => {
    const second = await make(NEWCOMER, await signUp());
    h.failRead = { table: "workspace_shared_allowance", error: Object.assign(new Error("lost"), { code: "ER_LOCK_DEADLOCK", sqlMessage: "deadlock" }) };
    expect(await holdAllowance(second, "quickenrich", 5)).toMatchObject({ granted: 0, reason: ALLOWANCE_UNKNOWN_REASON });
    expect(await caller(NEWCOMER, second).spend.allowance()).toEqual({ plan: null, unreadable: true });
  });

  it("before its migration lands nobody is linked, so the workspaces already there work as they did", async () => {
    h.failRead = { table: "workspace_shared_allowance", error: Object.assign(new Error("wrapped"), { cause: Object.assign(new Error("no table"), { code: "ER_NO_SUCH_TABLE", errno: 1146, sqlMessage: "no such table" }) }) };
    expect(await allowanceFor(LSI)).toEqual({ plan: null });
    settings(LSI).membershipPlan = "member";
    expect(await allowanceFor(LSI)).toEqual(buildAllowance("member", 0, allowancePeriod()));
  });

  it("a first workspace that is gone, or links that go in a circle, are unknown and not unlimited", async () => {
    rows("workspace_shared_allowance").push({ workspaceId: 60, sharesWith: 61, closedWith: null }, { workspaceId: 70, sharesWith: 71, closedWith: null }, { workspaceId: 71, sharesWith: 70, closedWith: null });
    await expect(allowanceAccountOf(60)).rejects.toThrow(/does not exist/);
    await expect(allowanceAccountOf(70)).rejects.toThrow(/circle/);
    expect(await holdAllowance(60, "quickenrich", 5)).toMatchObject({ granted: 0, reason: ALLOWANCE_UNKNOWN_REASON });
  });
});

describe("5. every door that makes a workspace says whose amount it uses", () => {
  it("only two places insert one, and the other is the platform owner's own first workspace", () => {
    const files = execFileSync("git", ["grep", "-l", "insert(workspaces)", "--", "server/*.ts"], { cwd: ROOT, encoding: "utf8" })
      .split("\n").map((f) => f.trim()).filter((f) => f && !f.endsWith(".test.ts"));
    expect(files.sort()).toEqual(["server/seed.ts", "server/services/workspaceCreation.ts"]);
    // seed.ts makes one only for the platform owner, or on a database with no workspace at all.
    const may = between(read("server/seed.ts"), "export async function mayBootstrapOwnWorkspace(", "\n}\n");
    expect(may).toContain('if (user.role === "admin") return true;');
    expect(may).toContain("return !any;");
  });

  it("the shared maker will not take a caller that does not say", () => {
    const src = read("server/services/workspaceCreation.ts");
    expect(between(src, "export type NewWorkspace = {", "\n};\n")).toContain("\n  allowance: NewWorkspaceAllowance;\n");
    // "unlimited" is written in one place, and only the platform owner keeps it.
    const create = between(read("server/routers/workspace.ts"), "create: workspaceProcedure", "rename: workspaceProcedure");
    expect(create).toContain("if (!isPlatformOwner(ctx.user)) {");
    const unlimited = execFileSync("git", ["grep", "-l", 'kind: "unlimited" }', "--", "server/*.ts"], { cwd: ROOT, encoding: "utf8" })
      .split("\n").map((f) => f.trim()).filter((f) => f && !f.endsWith(".test.ts"));
    expect(unlimited.sort()).toEqual(["server/routers/workspace.ts", "server/services/workspaceCreation.ts"]);
  });

  it("the two sign-up doors put the workspace on its own plan, linked to nothing", async () => {
    const trial = await signUp();
    const bought = await buy();
    expect(settings(trial).membershipPlan).toBe("trial");
    expect(settings(bought).membershipPlan).toBe("contributor");
    expect(rows("workspace_shared_allowance")).toEqual([]);
  });
});

describe("6. the screens, the words and the schema", () => {
  const a = { ...buildAllowance("contributor", 412, "2026-12"), sharedBy: 3 };

  it("says it is shared only when it is", () => {
    expect(allowanceSharedLine(a)).toBe("This amount is shared by 3 workspaces, so the number above is what all of them have used.");
    expect(allowanceSharedLine(buildAllowance("contributor", 412, "2026-12"))).toBeNull();
    expect(allowanceUsedUpReason(buildAllowance("contributor", 3000, "2026-12"))).toBe("Prospect data for this month is used up (3,000 of 3,000). It resets on 1 January.");
    expect(allowanceNewWorkspaceLine(a)).toBe("It shares this workspace's prospect data on the Contributor plan: 3,000 a month between them, 2,588 left this month.");
  });

  it("Settings → Data sources says how many share it", () => {
    h.card = a;
    expect(renderToStaticMarkup(createElement(ProspectAllowanceCard))).toContain("shared by 3 workspaces");
    h.card = buildAllowance("contributor", 412, "2026-12");
    expect(renderToStaticMarkup(createElement(ProspectAllowanceCard))).not.toContain("shared by");
  });

  it("the New workspace dialog says what it gets, but not to the platform owner", () => {
    const dialog = between(read("client/src/components/usip/Shell.tsx"), "function NewWorkspaceDialog({", "\n}\n");
    expect(dialog).toContain('enabled: open && !!user && user.role !== "admin"');
    expect(dialog).toContain("allowance.data?.plan ? allowanceNewWorkspaceLine(allowance.data) : null");
    expect(dialog).toContain("{shares && <p");
  });

  it("the platform owner's picker names whose amount it shares in place of No plan", () => {
    const cell = between(read("client/src/components/usip/SpendReport.tsx"), "function MembershipPlanCell({", "\n}\n");
    expect(cell).toContain("{sharesWith ? `Shares ${sharesWith.name}'s amount` : \"No plan (not counted)\"}");
    expect(cell).toContain("!sharesWith?.now && isMembershipPlan(allowance.plan)");
  });

  it("the help says it: shared, not one each, and what happens when the membership ends", () => {
    const body = (slug: string) => ARTICLES.find((x) => x.slug === slug)!.bodyMarkdown;
    expect(body("prospect-data-allowance")).toContain("**More than one workspace.**");
    const workspaces = ARTICLES.find((x) => x.bodyMarkdown.includes("**What it shares: your plan's prospect data.**"));
    expect(workspaces?.bodyMarkdown).toContain("five client workspaces have 3,000 between them, not 3,000 each");
  });

  it("the migration makes the table the schema describes, one row a workspace", () => {
    const sql = between(read("server/_core/rawMigrations.ts"), '"0470_shared_allowance.sql"', "},");
    for (const col of Object.values(workspaceSharedAllowance).map((c: any) => c?.name).filter((n): n is string => typeof n === "string")) {
      expect(sql, col).toContain(`\`${col}\``);
    }
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS `workspace_shared_allowance`");
    expect(sql).toContain("`workspaceId` int NOT NULL PRIMARY KEY");
  });
});

describe("7. an ended membership takes no shared prospect data", () => {
  const criteria = { ...emptyCriteria(), jobTitles: ["Finance Director"] };
  const who = { linkedinUrl: "https://www.linkedin.com/in/someone-0" };
  const vendorCalls = () => vi.mocked(globalThis.fetch).mock.calls.length;
  /** Whether a search here may use the source, and if not, why. */
  const search = async (ws: number) => {
    const { eligible, skipped } = await eligibleFor(ws, criteria, { only: ["quickenrich"] });
    return eligible.length > 0 ? "runs" : skipped.find((s) => s.slug === "quickenrich");
  };
  const STOPPED = { reason: "membership_ended", detail: ALLOWANCE_ENDED_REASON };

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("no vendor may be asked"); }));
    return () => vi.unstubAllGlobals();
  });

  it("nothing is held or searched in any of its workspaces, and a renewal gives back what was left", async () => {
    const first = await buy();
    const second = await make(MEMBER, first);
    await (await holdAllowance(first, "quickenrich", 10)).settle(people(10, "a"));
    for (const id of [first, second]) expect(await search(id), String(id)).toBe("runs");

    await site({ status: "ended" });
    for (const id of [first, second]) {
      expect(await holdAllowance(id, "quickenrich", 5), String(id)).toMatchObject({ metered: true, granted: 0, reason: ALLOWANCE_ENDED_REASON });
      expect(await search(id), String(id)).toMatchObject(STOPPED);
    }
    expect(monthUsed(first)).toBe(10);

    await site({ status: "active" });
    for (const id of [first, second]) {
      expect((await holdAllowance(id, "quickenrich", 5)).granted, String(id)).toBe(5);
      expect(await search(id), String(id)).toBe("runs");
    }
    expect(monthUsed(first)).toBe(20);
  });

  it("its owner, by hand in the archived workspace: a search, a count, a lookup and an email lookup ask no vendor", async () => {
    const first = await buy();
    await (await holdAllowance(first, "quickenrich", 1)).settle([who]);
    await site({ status: "ended" });
    // They can still open it.
    expect(await caller(MEMBER, first).spend.allowance()).toMatchObject({ plan: "contributor", ended: true });
    const { runId } = await startRun(first, MEMBER, criteria, 25, ["quickenrich"]);
    const view = await waitForRun(first, runId, 5000);
    expect(view?.run).toMatchObject({ status: "complete", recordsReturned: 0 });
    expect((view!.run.perSource as any).quickenrich).toEqual({ skipped: "membership_ended", detail: ALLOWANCE_ENDED_REASON });
    await expect(countMatches(first, criteria, ["quickenrich"])).rejects.toThrow(ALLOWANCE_ENDED_REASON);
    const looked = await lookupOutside({ workspaceId: first, userId: MEMBER, isAdmin: true }, "Acme Foundation", "company");
    expect(looked.notes).toContain(ALLOWANCE_ENDED_REASON);
    // Not even for somebody it had paid for before.
    expect(await quickenrichFindEmailByLinkedIn("pool-qe-key", who.linkedinUrl, { workspaceId: first, feature: "test" }))
      .toMatchObject({ email: null, reason: "allowance_exhausted", note: ALLOWANCE_ENDED_REASON });
    expect(vendorCalls()).toBe(0);
  });

  it("a key lent to it, or the deployment's own, is stopped like the pool's", async () => {
    const first = await buy();
    rows("workspace_key_shares").push({ id: 1, ownerWorkspaceId: LSI, targetWorkspaceId: first, keyKind: "quickenrich" });
    rows("prospect_pool_sources").find((r) => r.slug === "quickenrich").shared = false;
    invalidatePoolCache();
    expect((await holdAllowance(first, "quickenrich", 1)).granted).toBe(1);
    expect((await holdAllowance(first, "quickenrich", 1, { apiKey: "deployment-key" })).granted).toBe(1);
    await site({ status: "ended" });
    expect(await holdAllowance(first, "quickenrich", 1)).toMatchObject({ granted: 0, reason: ALLOWANCE_ENDED_REASON });
    expect(await holdAllowance(first, "quickenrich", 1, { apiKey: "deployment-key" })).toMatchObject({ granted: 0, reason: ALLOWANCE_ENDED_REASON });
    expect(await search(first)).toMatchObject(STOPPED);
  });

  it("a key of its own keeps working", async () => {
    const first = await buy();
    settings(first).quickenrichApiKeyEnc = encryptSecret("their-own-key");
    await site({ status: "ended" });
    expect(await holdAllowance(first, "quickenrich", 40)).toMatchObject({ metered: false, granted: 40, reason: null });
    expect(await search(first)).toBe("runs");
  });

  it("taking it off its plan, or restoring it by hand, does not turn shared data back on: a renewal does", async () => {
    const first = await buy();
    const second = await make(MEMBER, first);
    joins(second, OWNER);
    await site({ status: "ended" });
    await setMembershipPlan(first, null);
    await caller(OWNER, second).dangerZone.unarchiveWorkspace();
    expect(workspace(second).archivedAt).toBeNull();
    for (const id of [first, second]) {
      expect(await holdAllowance(id, "quickenrich", 5), String(id)).toMatchObject({ granted: 0, reason: ALLOWANCE_ENDED_REASON });
      expect(await search(id), String(id)).toMatchObject(STOPPED);
    }
  });

  it("leaves alone every workspace that membership is not behind", async () => {
    const first = await buy();
    const onItsOwnPlan = await make(MEMBER, first);
    settings(onItsOwnPlan).membershipPlan = "member";
    const trial = await signUp();
    // One the platform owner made for a client: on no plan, linked to nothing.
    const client = await make(OWNER, LSI);
    await site({ status: "ended" });
    for (const id of [onItsOwnPlan, trial, client]) {
      expect((await holdAllowance(id, "quickenrich", 5)).granted, String(id)).toBe(5);
      expect(await search(id), String(id)).toBe("runs");
      expect(await allowanceFor(id), String(id)).not.toHaveProperty("ended");
    }
    expect((await holdAllowance(LSI, "quickenrich", 5000)).granted).toBe(5000);
  });

  it("when it cannot be read whether it has ended, nothing shared is used and it does not say it has", async () => {
    const first = await buy();
    settings(LSI).membershipPlan = null;
    h.failRead = { table: "membership_links", error: Object.assign(new Error("lost"), { code: "ER_LOCK_DEADLOCK", sqlMessage: "deadlock" }) };
    expect(await holdAllowance(first, "quickenrich", 5)).toMatchObject({ granted: 0, reason: ALLOWANCE_UNKNOWN_REASON });
    expect(await search(first)).toMatchObject({ reason: "membership_unreadable", detail: ALLOWANCE_UNKNOWN_REASON });
    expect(await caller(MEMBER, first).spend.allowance()).toEqual({ plan: null, unreadable: true });
    // The platform owner's own keys never ask.
    expect((await holdAllowance(LSI, "quickenrich", 5)).granted).toBe(5);
    expect(await search(LSI)).toBe("runs");
  });

  it("the screens say so in place of a number that cannot be used", async () => {
    const first = await buy();
    setUsed(first, 3000);
    await site({ status: "ended" });
    const a = await allowanceFor(first);
    if (!a.plan) throw new Error("expected a plan");
    h.card = a;
    const card = renderToStaticMarkup(createElement(ProspectAllowanceCard));
    expect(card).toContain(ALLOWANCE_ENDED_REASON);
    // Not "it resets on the 1st": it would not.
    expect(card).not.toMatch(/resets|used this month|3,000/);
    expect(allowanceLauncherLine(a)).toBe("Prospect data: off until the membership is renewed");
    expect(allowanceNewWorkspaceLine(a)).toMatch(/^This membership has ended/);
    const { choices } = await sourceChoices(first);
    expect(choices.length).toBeGreaterThan(0);
    expect(choices.every((c) => !c.hasRoom && c.roomNote === "off until the membership is renewed")).toBe(true);
    expect((await caller(MEMBER, first).attention.summary()).prospectDataUsedUp).toBeNull();
    await site({ status: "active" });
    expect((await caller(MEMBER, first).attention.summary()).prospectDataUsedUp).toMatchObject({ used: 3000 });
  });

  it("the help and the site's contract say it", () => {
    expect(ARTICLES.find((x) => x.slug === "prospect-data-allowance")!.bodyMarkdown).toContain("**When the membership ends.** Our prospect databases stop for every workspace on that membership");
    expect(read("docs/membership-api.md")).toContain("Our prospect databases stop for it too, searches included, until `active`");
  });
});
