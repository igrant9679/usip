/**
 * A visitor who meets a failure on our side (2026-12-31).
 *
 * They have no account and nobody to tell: a person who could not book, or
 * whose form was not saved, was gone and the workspace never knew. The failure
 * is kept for the workspace whose page it was, its owner is told once a day for
 * each place, and a form that saved nothing says so instead of "thank you".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any, broken: new Set<string>() }));
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./services/workflowEngine", () => ({ fireRecordCreated: async () => {} }));
vi.mock("./services/leadBridge", () => ({ bridgeLeadToRecords: async () => {} }));
vi.mock("./services/policyNotify", () => ({ notifyLeadRouted: async () => {} }));

import { TRPCError } from "@trpc/server";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { resetClientErrorLimits } from "./clientErrors";
import { failedCall, keepVisitorFailure, resetKeptFailures } from "./failedCalls";
import { appRouter } from "./routers";
import { NOT_RECORDED, formScope, issueSubmitToken, landingScope } from "./services/publicCaptureGuard";
import { VISITOR_PLACES, visitorPlaceOf } from "@shared/visitorPlaces";
import { whereIt } from "../client/src/pages/usip/EngineStatus";

const WS = 2, OWNER = 1, DAY = 86_400_000;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const settled = () => new Promise((r) => setTimeout(r, 30));
const anon = { user: null, req: { headers: {}, socket: { remoteAddress: "127.0.0.1" } }, res: {} } as unknown as TrpcContext;

/** A visitor's call as the server runs it: a refusal goes through tRPC's onError. */
async function visit(path: string, call: (c: ReturnType<typeof appRouter.createCaller>) => Promise<unknown>): Promise<{ ok: unknown } | { error: TRPCError }> {
  try { return { ok: await call(appRouter.createCaller(anon)) }; }
  catch (e) { await failedCall({ error: e as TRPCError, path, ctx: anon }); return { error: e as TRPCError }; }
  finally { await settled(); }
}
const form = (data: Record<string, string> = { email: "vee@visitor.example" }) =>
  visit("forms.submit", (c) => c.forms.submit({ publicId: "pub80", data, submitToken: issueSubmitToken(formScope("pub80"), Date.now() - 10_000) }));
const page = () =>
  visit("landingPages.submit", (c) => c.landingPages.submit({ slug: "spring", data: { email: "vee@visitor.example" }, submitToken: issueSubmitToken(landingScope("spring"), Date.now() - 10_000) }));

beforeEach(() => {
  const db = makeSqlFakeDb({ realMembers: true });
  const insert = db.insert.bind(db);
  h.broken = new Set();
  (db as any).insert = (t: any) => {
    if (h.broken.has(getTableName(t))) throw Object.assign(new Error("Table is full"), { code: "ER_RECORD_FILE_FULL", errno: 1114, sqlState: "HY000", sqlMessage: "Table is full" });
    return insert(t);
  };
  h.db = db;
  rows("workspaces").push({ id: WS, name: "LSI", slug: "lsi", ownerUserId: OWNER, archivedAt: null });
  rows("users").push({ id: OWNER, openId: "o1", name: "Owner", role: "user", sessionVersion: 0, mfaTotpEnabledAt: null });
  rows("workspace_members").push({ id: 1, workspaceId: WS, userId: OWNER, role: "super_admin", deactivatedAt: null, inviteToken: null });
  rows("forms").push({ id: 80, workspaceId: WS, publicId: "pub80", title: "Contact", status: "active", fields: [{ key: "email", label: "Email", type: "email" }], autoCreateLead: true, autoRoute: false, createdByUserId: OWNER, submitCount: 0 });
  rows("landing_pages").push({ id: 7, workspaceId: WS, slug: "spring", name: "Spring", status: "published", formFields: [{ key: "email", label: "Email", type: "email" }], autoCreateLead: true, autoRoute: false, createdByUserId: OWNER, submitCount: 0 });
  resetKeptFailures(); resetClientErrorLimits();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("a form or landing page that could not save", () => {
  for (const [name, submit, table, call] of [["form", form, "form_submissions", "forms.submit"], ["landing page", page, "landing_page_submissions", "landingPages.submit"]] as const) {
    it(`${name}: nothing was saved, so the visitor is asked to send it again`, async () => {
      h.broken = new Set(["leads", table]);
      const r = await submit();
      expect((r as any).error).toMatchObject({ code: "INTERNAL_SERVER_ERROR", message: NOT_RECORDED });
      expect(rows("client_errors").map((x) => [x.workspaceId, x.userId, x.kind, x.path])).toContainEqual([WS, 0, "visitor", call]);
    });

    it(`${name}: one of the two was saved, so it is a thank you, and the other is known`, async () => {
      for (const broken of ["leads", table]) {
        resetKeptFailures(); rows("client_errors").length = 0;
        h.broken = new Set([broken]);
        expect((await submit() as any).ok).toMatchObject({ ok: true });
        expect(rows("client_errors").map((x) => [x.kind, x.path])).toEqual([["visitor", call]]);
      }
      expect(rows("leads")).toHaveLength(1);
      expect(rows(table)).toHaveLength(1);
    });

    it(`${name}: all well, nothing is kept and nobody is told`, async () => {
      expect((await submit() as any).ok).toMatchObject({ ok: true });
      expect(rows("client_errors")).toEqual([]);
      expect(rows("notifications")).toEqual([]);
    });
  }
});

describe("whose page it was", () => {
  it("a call that breaks after it found the page is kept for that workspace", async () => {
    // The booking page's own reads fail once the link is known.
    rows("booking_links").push({ id: 5, workspaceId: WS, userId: OWNER, slug: "owner", active: true, durationMin: 30, title: "Intro" });
    const select = h.db.select.bind(h.db); let n = 0;
    h.db.select = (...a: unknown[]) => { if (++n === 3) throw new TypeError("Cannot read properties of undefined (reading 'hours')"); return select(...a); };
    const r = await visit("bookingLinks.getPublic", (c) => c.bookingLinks.getPublic({ slug: "owner" }));
    expect((r as any).error.code).toBe("INTERNAL_SERVER_ERROR");
    expect(rows("client_errors")).toEqual([expect.objectContaining({ workspaceId: WS, userId: 0, kind: "visitor", path: "bookingLinks.getPublic", message: "TypeError: Cannot read properties of undefined (reading 'hours')" })]);
  });

  it("a page that does not exist belongs to nobody, and is no failure", async () => {
    const r = await visit("bookingLinks.getPublic", (c) => c.bookingLinks.getPublic({ slug: "nobody" }));
    expect((r as any).error.code).toBe("NOT_FOUND");
    expect(rows("client_errors")).toEqual([]);
  });

  it("every public call on a visitor's page says whose it is, or stands here with the reason it need not", () => {
    const exempt = new Set([
      // Counters: nothing is lost when a view is not counted.
      "forms.recordView", "landingPages.recordView", "proposals.recordView",
      // By token, through meetingByManageToken and meetingByToken, which say it.
      "bookingLinks.manageGet", "bookingLinks.manageCancel", "bookingLinks.manageReschedule", "meetingPicks.get", "meetingPicks.confirm", "meetingPicks.decline",
      // Their own account's links: no workspace's page.
      "accountVerification.confirm", "accountVerification.resendFromLink", "admin.inviteLinkPreview", "admin.acceptInvitePreview", "profile.confirmEmailChange",
    ]);
    const silent: string[] = [];
    for (const f of readdirSync(join(__dirname, "routers")).filter((n) => n.endsWith(".ts") && !n.endsWith(".test.ts"))) {
      const src = readFileSync(join(__dirname, "routers", f), "utf8").replace(/\r\n/g, "\n");
      for (const m of Array.from(src.matchAll(/\n  (\w+): publicProcedure/g))) {
        const rest = src.slice(m.index! + 5), next = rest.search(/\n  \w+: \w*[pP]rocedure/);
        const body = next < 0 ? rest : rest.slice(0, next), call = `${f.replace(".ts", "")}.${m[1]}`;
        if (!exempt.has(call) && !/\bvisiting\(/.test(body)) silent.push(call);
      }
    }
    expect(silent).toEqual([]);
    for (const [file, fn] of [["routers/bookingLinks.ts", "async function meetingByManageToken("], ["services/meetingScheduler.ts", "async function meetingByToken("]]) {
      const src = readFileSync(join(__dirname, file), "utf8").replace(/\r\n/g, "\n"), at = src.indexOf(fn);
      expect(at, fn).toBeGreaterThan(-1);
      expect(src.slice(at, src.indexOf("\n}\n", at))).toContain("if (m) visiting(m.workspaceId);");
    }
  });
});

describe("the workspace is told", () => {
  const fail = (at: number, where = "bookingLinks.book", message = "no answer") => keepVisitorFailure(WS, where, new Error(message), at);

  it("its owner, once a day for each place, with the way to what failed", async () => {
    const t = Date.now() - 2 * DAY;
    await fail(t); await fail(t + 600_000, "bookingLinks.book", "another reason"); await fail(t + 700_000, "bookingLinks.getPublic");
    expect(rows("notifications").map((n) => [n.userId, n.title, n.relatedType])).toEqual([[OWNER, "Something failed for a visitor on your booking page", "engine_status"]]);
    await fail(t + 800_000, "forms.submit");
    expect(rows("notifications").map((n) => n.title).at(-1)).toBe("Something failed for a visitor on a form");
    await fail(t + DAY + 60_000);
    expect(rows("notifications")).toHaveLength(3);
  });

  it("two at the same moment are one notice", async () => {
    await Promise.all([fail(Date.now()), fail(Date.now(), "bookingLinks.book", "another reason")]);
    expect(rows("client_errors")).toHaveLength(2);
    expect(rows("notifications")).toHaveLength(1);
  });

  it("a flood of different failures stops at 20 in ten minutes", async () => {
    const t = Date.now();
    for (let i = 0; i < 30; i++) await fail(t + i, "forms.submit", `reason ${String.fromCharCode(97 + (i % 26))}${i}`);
    expect(rows("client_errors")).toHaveLength(20);
  });

  it("says the place in words, on the page too", () => {
    expect(visitorPlaceOf("agreementSign.sign")).toBe("agreementSign");
    expect(visitorPlaceOf("constructor.x")).toBe("other");
    expect(visitorPlaceOf("something.else")).toBe("other");
    expect(whereIt({ kind: "visitor", paths: ["bookingLinks.book", "bookingLinks.getPublic", "forms.submit"] })).toBe(` · on ${VISITOR_PLACES.bookingLinks}, ${VISITOR_PLACES.forms}`);
    expect(whereIt({ kind: "server", paths: ["people.list"] })).toBe(" · in people.list");
    expect(whereIt({ kind: "error", paths: ["/v2/people"] })).toBe(" · on /v2/people");
    expect(whereIt({ kind: "visitor", paths: [] })).toBe("");
    const src = readFileSync(join(__dirname, "routers.ts"), "utf8");
    for (const place of Object.keys(VISITOR_PLACES)) if (place !== "other") expect(src, place).toMatch(new RegExp(`\\b${place}\\b`));
  });
});

describe("failures the visitor is not shown", () => {
  const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
  const after = (src: string, log: string) => { const at = src.indexOf(log); expect(at, log).toBeGreaterThan(-1); return src.slice(at, at + 400); };

  it("the chat's stock line, a chat's lead and a booking's lead are kept too", () => {
    expect(after(read("server/services/chatAgent.ts"), "[chatAgent] turn failed:")).toContain('void keepVisitorFailure(input.workspaceId, "chatAgents.send", e);');
    expect(after(read("server/routers/chatAgents.ts"), "[chatAgents] lead insert failed:")).toContain('void keepVisitorFailure(agent.workspaceId, "chatAgents.send", e);');
    expect(after(read("server/routers/bookingLinks.ts"), "[bookingLinks] lead insert failed:")).toContain('void keepVisitorFailure(link.workspaceId, "bookingLinks.book", e);');
  });

  it("the notice leads to Engine status", () => {
    expect(after(read("client/src/pages/usip/Inbox.tsx"), 'n.relatedType === "engine_status" && (')).toContain('<Link href="/engine-status"');
  });
});
