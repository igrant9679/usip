/**
 * The published Terms, section 17: after a membership ends its workspaces stay
 * available read-only for 30 days, so people can still export; then the data
 * is deleted, and the owner is told by email (owner, 2026-12-29).
 *
 * Held here:
 *   1. for 30 days the owner opens, reads and exports, and changes nothing, in
 *      every workspace on the plan, through every door;
 *   2. it stays read-only after the 30 days until somebody deletes it;
 *   3. a workspace an admin archived by hand works as it did, and so does one
 *      the platform owner reopened;
 *   4. a renewal gives everything back;
 *   5. the platform owner, and nobody else, sees which are due for deletion;
 *   6. the owner is written to when it ends and 7 days before it is due, once
 *      each, from the platform's own sender, and again if the mail failed.
 *
 * Real routers and services against the SQL-evaluating fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  process.env.VITE_APP_ID = process.env.VITE_APP_ID || "ended-membership-test-app";
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "e".repeat(64);
  return {
    db: null as any,
    mails: [] as Array<{ from: number; to: string; subject: string; text: string; html: string }>,
    mailOk: true,
    current: null as any,
    list: undefined as any,
  };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./seedHelpContent", async (a) => ({ ...(await a<typeof import("./seedHelpContent")>()), seedHelpContent: async () => {} }));
vi.mock("./emailDelivery", async (a) => ({
  ...(await a<typeof import("./emailDelivery")>()),
  sendSystemEmail: async (from: number, o: any) => {
    if (!h.mailOk) return { ok: false, reason: "the provider said no" };
    h.mails.push({ from, to: o.to, subject: o.subject, text: o.text, html: o.html });
    return { ok: true, delivered: 1 };
  },
}));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ current: h.current?.workspace }) }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    workspace: { current: { useQuery: (_: unknown, o: { enabled: boolean }) => ({ data: o.enabled ? h.current : undefined }) } },
    spend: { endedMemberships: { useQuery: () => h.list }, deletions: { useQuery: () => ({ data: undefined }) }, continueDeletion: { useMutation: () => ({}) } },
    dangerZone: { exportUrl: { useMutation: () => ({ isPending: false }) } },
    useUtils: () => ({}),
  },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { workspaceDoorRefusal } from "./_core/workspace";
import { invalidateArchivedWorkspaceCache } from "./_core/workspaceArchive";
import { invalidatePoolCache } from "./services/prospectPool";
import { provisionMembership, updateMembership } from "./services/membership";
import { noticeMail, sweepMembershipNotices } from "./services/membershipNotices";
import {
  DEFAULT_MEMBERSHIP_SITE_URL, MEMBERSHIP_ENDED_CREATE_MESSAGE, MEMBERSHIP_ENDED_RESTORE_MESSAGE, READ_ONLY_ALLOWED,
  parseProvision, readOnlyMessage, readOnlyWindow,
} from "@shared/membership";
import { ReadOnlyBanner } from "../client/src/components/usip/ReadOnlyBanner";
import { EndedMembershipsSection } from "../client/src/components/usip/SpendReport";

const rows = (t: string) => h.db.rowsOf(t) as any[];
const LSI = 2;
const OWNER = 1, MEMBER = 5, COLLEAGUE = 6;
const DAY = 86_400_000;
const START = new Date("2027-01-01T09:00:00Z");
/** Move the clock to so many days after the membership ended. */
const daysLater = (d: number) => vi.setSystemTime(new Date(START.getTime() + d * DAY));

const user = (id: number, over: Record<string, unknown> = {}) => ({
  id, openId: `local:${id}`, name: `User ${id}`, email: `user${id}@example.com`, loginMethod: "password", role: "user",
  passwordHash: "$2a$12$fixturehashfixturehashfixturehashfixturehashfixturehash", mfaTotpSecret: null, mfaTotpEnabledAt: null,
  sessionVersion: 0, emailVerifiedAt: new Date("2026-11-01T00:00:00Z"), emailVerifyTokenHash: null, ...over,
});
const joins = (workspaceId: number, userId: number, role = "super_admin") =>
  rows("workspace_members").push({ id: 500 + rows("workspace_members").length, workspaceId, userId, role, deactivatedAt: null, inviteToken: null, inviteExpiresAt: null, title: null, createdAt: new Date() });
function caller(userId: number, ws: number) {
  return appRouter.createCaller({
    user: rows("users").find((x) => x.id === userId),
    req: { protocol: "https", headers: { "x-workspace-id": String(ws) }, socket: { remoteAddress: "127.0.0.1" } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
}
async function refusal(p: Promise<unknown>): Promise<{ code?: string; message: string }> {
  try { await p; } catch (e: any) { return { code: e.code, message: e.message }; }
  throw new Error("expected a refusal, but it resolved");
}
const workspace = (id: number) => rows("workspaces").find((w) => w.id === id);
async function buy(externalId = "sub-1") {
  const p = parseProvision({ externalId, email: `user${MEMBER}@example.com`, plan: "contributor", workspaceName: "Acme" });
  if (!p.ok) throw new Error(p.error);
  return (await provisionMembership(p.value)).workspaceId;
}
const site = (status: "ended" | "active", externalId = "sub-1") => updateMembership({ externalId, plan: null, status } as never);
const make = async (from: number, name = "Client Co") => (await caller(MEMBER, from).workspace.create({ name })).id;
/** An ordinary change: a new task. */
const change = (userId: number, ws: number) => caller(userId, ws).tasks.create({ title: "Call them" });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  h.db = makeSqlFakeDb({ realMembers: true });
  h.mails = []; h.mailOk = true; h.current = null; h.list = { data: undefined };
  invalidateArchivedWorkspaceCache();
  invalidatePoolCache();
  delete process.env.MEMBERSHIP_SITE_URL;
  rows("workspaces").push({ id: LSI, name: "LSI Media", slug: "lsi", ownerUserId: OWNER, archivedAt: null, plan: "trial", logoUrl: null });
  rows("users").push(user(OWNER, { role: "admin" }), user(MEMBER), user(COLLEAGUE));
  joins(LSI, OWNER);
  rows("workspace_settings").push({ workspaceId: LSI, membershipPlan: null });
});
afterEach(() => { vi.useRealTimers(); });

describe("1. for 30 days: open, read, export, change nothing", () => {
  it("the owner reads and is told until which day, and no change is made in any workspace on the plan", async () => {
    const first = await buy();
    const second = await make(first);
    await change(MEMBER, first);
    await site("ended");
    for (const ws of [first, second]) {
      const seen = await caller(MEMBER, ws).workspace.current();
      expect(seen.readOnly).toMatchObject({ endedAt: START, until: new Date(START.getTime() + 30 * DAY), renewUrl: DEFAULT_MEMBERSHIP_SITE_URL });
      expect(seen.readOnly!.message).toContain("Until 31 January 2027");
      const before = rows("tasks").length;
      expect(await refusal(change(MEMBER, ws))).toEqual({ code: "FORBIDDEN", message: seen.readOnly!.message });
      expect(rows("tasks")).toHaveLength(before);
    }
    expect(await caller(MEMBER, first).tasks.list({})).toHaveLength(1);
  });

  it("exports still run", async () => {
    const first = await buy();
    await site("ended");
    expect(await caller(MEMBER, first).dangerZone.exportUrl()).toEqual({ url: `/api/workspace-export?workspaceId=${first}` });
  });

  it("every mutation is refused but the listed ones, and every listed one exists", async () => {
    const procedures = appRouter._def.procedures as Record<string, any>;
    for (const path of Array.from(READ_ONLY_ALLOWED)) expect(procedures[path]?._def.type, path).toBe("mutation");
    // Nothing that sends, spends, connects or deletes is on the list.
    expect(Array.from(READ_ONLY_ALLOWED).filter((p) => /send|delete|remove|import|enrich|connect|generate(?!Pdf|BackupCodes)|save|create/i.test(p.split(".")[1])))
      .toEqual(["workspace.create"]);
  });

  it("the two that answer for themselves still refuse the member, in their own words", async () => {
    const first = await buy();
    await site("ended");
    expect((await refusal(caller(MEMBER, first).dangerZone.unarchiveWorkspace())).message).toBe(MEMBERSHIP_ENDED_RESTORE_MESSAGE);
    expect((await refusal(caller(MEMBER, first).workspace.create({ name: "Another" }))).message).toBe(MEMBERSHIP_ENDED_CREATE_MESSAGE);
  });

  it("the AI stream door is closed and the file door stays open", async () => {
    const first = await buy();
    const me = rows("users").find((u) => u.id === MEMBER);
    await site("ended");
    expect(await workspaceDoorRefusal(h.db, me, first, "127.0.0.1", { writes: true })).toMatch(/nothing here can be changed/);
    expect(await workspaceDoorRefusal(h.db, me, first, "127.0.0.1")).toBeNull();
  });

  it("a membership that cannot be read refuses the change instead of allowing it", async () => {
    const first = await buy();
    await site("ended");
    const select = h.db.select.bind(h.db);
    const { membershipLinks } = await import("../drizzle/schema");
    h.db.select = (...a: any[]) => {
      const chain = select(...a);
      const from = chain.from.bind(chain);
      chain.from = (t: any) => { if (t === membershipLinks) throw new Error("connection lost"); return from(t); };
      return chain;
    };
    await refusal(change(MEMBER, first));
    expect(rows("tasks")).toHaveLength(0);
    // Reading still works: only the banner is missing.
    expect((await caller(MEMBER, first).workspace.current()).readOnly).toBeNull();
  });
});

describe("2. after the 30 days", () => {
  it("it is still there, still read-only, and says it is due to be deleted", async () => {
    const first = await buy();
    await site("ended");
    daysLater(45);
    expect((await refusal(change(MEMBER, first))).message).toMatch(/due to be deleted\. Export what you need now/);
    expect(workspace(first)).toBeTruthy();
    expect((await caller(MEMBER, first).workspace.current()).workspace.id).toBe(first);
  });
});

describe("3. what this leaves alone", () => {
  it("a workspace archived by hand: its super admin changes and restores it, with a membership running or with none", async () => {
    const paid = await buy();
    const extra = await make(paid);
    for (const [ws, who] of [[paid, MEMBER], [extra, MEMBER], [LSI, OWNER]] as const) {
      await caller(who, ws).dangerZone.archiveWorkspace();
      expect((await caller(who, ws).workspace.current()).readOnly, String(ws)).toBeNull();
      await change(who, ws);
      await caller(who, ws).dangerZone.unarchiveWorkspace();
      expect(workspace(ws).archivedAt).toBeNull();
    }
    expect(rows("tasks")).toHaveLength(3);
  });

  it("everyone below super admin is refused an archived workspace as before", async () => {
    const first = await buy();
    joins(first, COLLEAGUE, "admin");
    await site("ended");
    expect((await refusal(caller(COLLEAGUE, first).workspace.current())).message).toMatch(/^This workspace is archived/);
  });

  it("one the platform owner reopened by hand can be changed; closed again, it gets its 30 days from then", async () => {
    const first = await buy();
    joins(first, OWNER);
    await site("ended");
    daysLater(20);
    await caller(OWNER, first).dangerZone.unarchiveWorkspace();
    expect((await caller(MEMBER, first).workspace.current()).readOnly).toBeNull();
    await change(MEMBER, first);
    daysLater(40);
    await caller(MEMBER, first).dangerZone.archiveWorkspace();
    expect((await caller(MEMBER, first).workspace.current()).readOnly!.until).toEqual(new Date(START.getTime() + 70 * DAY));
  });

  it("one with a second membership still running is not read-only", async () => {
    const first = await buy();
    await site("ended");
    rows("membership_links").push({ ...rows("membership_links")[0], id: 99, externalId: "sub-9", status: "active", endedAt: null });
    expect((await caller(MEMBER, first).workspace.current()).readOnly).toBeNull();
    expect(await caller(OWNER, LSI).spend.endedMemberships()).toEqual([]);
  });
});

describe("4. a renewal", () => {
  it("gives every workspace back, even after the 30 days", async () => {
    const first = await buy();
    const second = await make(first);
    await site("ended");
    daysLater(33);
    await site("active");
    for (const ws of [first, second]) {
      expect((await caller(MEMBER, ws).workspace.current()).readOnly).toBeNull();
      await change(MEMBER, ws);
    }
    expect(rows("tasks")).toHaveLength(2);
    expect(await caller(OWNER, LSI).spend.endedMemberships()).toEqual([]);
  });
});

describe("5. the platform owner's list", () => {
  it("shows each one, when it is due, who is written to and what was sent", async () => {
    const first = await buy();
    const second = await make(first);
    expect(await caller(OWNER, LSI).spend.endedMemberships()).toEqual([]);
    await site("ended");
    await sweepMembershipNotices();
    daysLater(29);
    const list = await caller(OWNER, LSI).spend.endedMemberships();
    expect(list.map((w) => w.id).sort()).toEqual([first, second].sort());
    expect(list[0]).toMatchObject({ due: false, emails: [`user${MEMBER}@example.com`], told: { ended: START, deleteSoon: null } });
    daysLater(30);
    expect((await caller(OWNER, LSI).spend.endedMemberships()).every((w) => w.due)).toBe(true);
    // Listing deletes nothing.
    expect(workspace(first)).toBeTruthy();
  });

  it("is the platform owner's alone", async () => {
    const first = await buy();
    expect((await refusal(caller(MEMBER, first).spend.endedMemberships())).code).toBe("FORBIDDEN");
  });

  it("the section says due for deletion, and is hidden while there are none", () => {
    h.list = { data: [] };
    expect(renderToStaticMarkup(createElement(EndedMembershipsSection))).toBe("");
    h.list = { data: [{ id: 9, name: "Acme", endedAt: START, until: new Date(START.getTime() + 30 * DAY), due: true, emails: ["user5@example.com"], told: { ended: START, deleteSoon: null } }] };
    const html = renderToStaticMarkup(createElement(EndedMembershipsSection));
    expect(html).toContain("Due for deletion since 31 January 2027");
    expect(html).toContain("Deletion warning: not sent");
  });
});

describe("6. the emails", () => {
  it("one when it ends and one 7 days before, each once, naming every workspace, from the platform's sender", async () => {
    const first = await buy();
    await make(first);
    await site("ended");
    expect(await sweepMembershipNotices()).toEqual({ sent: 1, failed: 0 });
    expect(h.mails[0]).toMatchObject({ from: LSI, to: `user${MEMBER}@example.com`, subject: "Your Velocity membership has ended: read-only until 31 January 2027" });
    expect(h.mails[0].text).toContain("- Acme: read-only until 31 January 2027");
    expect(h.mails[0].text).toContain("- Client Co: read-only until 31 January 2027");
    await sweepMembershipNotices();
    daysLater(22.9);
    await sweepMembershipNotices();
    expect(h.mails).toHaveLength(1);
    daysLater(23);
    await sweepMembershipNotices();
    await sweepMembershipNotices();
    expect(h.mails).toHaveLength(2);
    expect(h.mails[1].subject).toBe("Your Velocity workspaces will be due for deletion on 31 January 2027");
    daysLater(31);
    await sweepMembershipNotices();
    expect(h.mails).toHaveLength(2);
  });

  it("a mail that did not go out is tried again", async () => {
    await buy();
    await site("ended");
    h.mailOk = false;
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await sweepMembershipNotices()).toEqual({ sent: 0, failed: 1 });
    quiet.mockRestore();
    expect(rows("membership_notices")).toHaveLength(0);
    h.mailOk = true;
    expect(await sweepMembershipNotices()).toEqual({ sent: 1, failed: 0 });
  });

  it("another server that claimed it first sends it, and this one does not", async () => {
    await buy();
    await site("ended");
    const insert = h.db.insert.bind(h.db);
    const { membershipNotices } = await import("../drizzle/schema");
    h.db.insert = (t: any) => (t === membershipNotices
      ? { values: () => Promise.reject(Object.assign(new Error("Duplicate entry"), { code: "ER_DUP_ENTRY" })) }
      : insert(t));
    expect(await sweepMembershipNotices()).toEqual({ sent: 0, failed: 0 });
    expect(h.mails).toHaveLength(0);
  });

  it("someone else who made a workspace on the plan is written to about that one, and the member about both", async () => {
    const first = await buy();
    joins(first, COLLEAGUE);
    await caller(COLLEAGUE, first).workspace.create({ name: "Theirs" });
    await site("ended");
    await sweepMembershipNotices();
    const to = (id: number) => h.mails.find((m) => m.to === `user${id}@example.com`)!.text;
    expect(h.mails).toHaveLength(2);
    expect(to(MEMBER)).toMatch(/Acme[\s\S]*Theirs/);
    expect(to(COLLEAGUE)).not.toContain("Acme");
  });

  it("nobody is written to after a renewal, at a made-up address, for a workspace archived by hand, or while email is paused", async () => {
    const first = await buy();
    await caller(MEMBER, first).dangerZone.archiveWorkspace();
    expect(await sweepMembershipNotices()).toEqual({ sent: 0, failed: 0 });
    await site("ended");
    await site("active");
    expect(await sweepMembershipNotices()).toEqual({ sent: 0, failed: 0 });
    await site("ended");
    rows("users").find((u) => u.id === MEMBER).email = "rehearsal@velocity.invalid";
    expect(await sweepMembershipNotices()).toEqual({ sent: 0, failed: 0 });
    rows("users").find((u) => u.id === MEMBER).email = "user5@example.com";
    rows("workspace_settings").find((s) => s.workspaceId === LSI).outboundPausedAt = new Date();
    daysLater(0.1); // the pause is read once a minute
    expect(await sweepMembershipNotices()).toEqual({ sent: 0, failed: 0 });
    expect(rows("membership_notices")).toHaveLength(0);
  });

  it("names are escaped in the mail", () => {
    const w = readOnlyWindow(START, START);
    const m = noticeMail("ended", { name: "<b>Eve</b>", list: [{ name: "<img src=x>", window: w }], appUrl: "https://app.example/", renewUrl: "https://site.example/" });
    expect(m.html).not.toContain("<img");
    expect(m.html).not.toContain("<b>Eve");
  });
});

describe("7. on screen", () => {
  it("the banner shows in a read-only workspace only", () => {
    const window = readOnlyWindow(START, START);
    h.current = { workspace: { id: 9, archivedAt: START }, readOnly: { ...window, message: readOnlyMessage(window), renewUrl: DEFAULT_MEMBERSHIP_SITE_URL } };
    const html = renderToStaticMarkup(createElement(ReadOnlyBanner));
    expect(html).toContain("Until 31 January 2027");
    expect(html).toContain(DEFAULT_MEMBERSHIP_SITE_URL);
    h.current = { workspace: { id: 9, archivedAt: START }, readOnly: null };
    expect(renderToStaticMarkup(createElement(ReadOnlyBanner))).toBe("");
    h.current = { workspace: { id: 9, archivedAt: null }, readOnly: null };
    expect(renderToStaticMarkup(createElement(ReadOnlyBanner))).toBe("");
  });
});
