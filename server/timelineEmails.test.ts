/**
 * The emails somebody was sent are on their timeline (2026-12-31), a
 * campaign's and, since 2027-01-01, those written by hand from a mailbox.
 * It read "No activity yet. Calls, meetings, emails, and notes will appear
 * here" for people a campaign had written to. Run through the real router
 * against the SQL-evaluating fake; the people are made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { onceEach } from "../client/src/components/usip/EntityDetail";
import { DrawerTimeline } from "../client/src/components/usip/detail/DrawerTimeline";

const WS = 2, OTHER = 5;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const api = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "a@lsi.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } }, res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const timeline = (relatedType: string, relatedId: number) => api().activities.list({ relatedType, relatedId });
const day = (iso: string) => new Date(`${iso}T15:00:00Z`);
const sent = (id: number, over: Record<string, unknown> = {}) => rows("email_log").push({
  id, workspaceId: WS, source: "campaign", sourceLabel: "Counties", toEmail: "pat@pine.example", subject: `Subject ${id}`, bodyPreview: "Hello Pat", status: "sent", sentAt: day("2026-12-09"), bouncedAt: null, ...over });

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS });
  rows("prospects").push({ id: 100, workspaceId: WS, email: "Pat@Pine.example" });
  rows("contacts").push({ id: 5, workspaceId: WS, email: "pat@pine.example" });
  rows("leads").push({ id: 7, workspaceId: WS, email: "pat@pine.example" });
});

describe("the timeline", () => {
  it("holds a campaign's emails among what was logged, newest first", async () => {
    sent(1, { sentAt: day("2026-12-09") });
    sent(2, { sentAt: day("2026-12-16") });
    rows("activities").push({ id: 50, workspaceId: WS, type: "call", relatedType: "prospect", relatedId: 100, subject: "A call", body: null, occurredAt: day("2026-12-12"), createdAt: day("2026-12-12") });
    const got = await timeline("prospect", 100);
    expect(got.map((a) => [a.id, a.type, a.subject])).toEqual([[-2, "email", "Subject 2"], [50, "call", "A call"], [-1, "email", "Subject 1"]]);
    expect(got[0]!.body).toBe("Sent by the campaign Counties.\n\nHello Pat");
    expect(got[0]!.occurredAt).toEqual(day("2026-12-16"));
  });

  it("and what a colleague wrote from a mailbox, with who and from where", async () => {
    sent(1, { source: "mailbox", sourceLabel: null, fromEmail: "ada@lender.example", userId: 9 });
    sent(2, { source: "mailbox", fromEmail: null, sourceLabel: "Forward", sentAt: day("2026-12-16") });
    const got = await timeline("prospect", 100);
    expect(got.map((a) => a.body)).toEqual(["Written by hand.\n\nHello Pat", "Written by hand, from ada@lender.example.\n\nHello Pat"]);
    expect(got.map((a) => a.actorUserId ?? null)).toEqual([null, 9]);
  });

  it("and the emails that carried a proposal, which were on the proposal only", async () => {
    sent(1, { source: "proposal", sourceLabel: "Proposal #12", fromEmail: "ada@lender.example", userId: 9 });
    sent(2, { source: "proposal", sourceLabel: null, fromEmail: null, sentAt: day("2026-12-16") });
    expect((await timeline("prospect", 100)).map((a) => a.body)).toEqual(["Sent for a proposal.\n\nHello Pat", "Sent for Proposal #12, from ada@lender.example.\n\nHello Pat"]);
  });

  it("the same on their lead's page and their contact's", async () => {
    sent(1);
    for (const [type, id] of [["lead", 7], ["contact", 5]] as const) expect((await timeline(type, id)).map((a) => a.id), type).toEqual([-1]);
  });

  it("not one that never left, another kind that has its own row, another person's or another workspace's", async () => {
    sent(1, { status: "failed" });
    sent(2, { source: "sequence" });
    sent(3, { toEmail: "sam@pine.example" });
    sent(4, { workspaceId: OTHER });
    expect(await timeline("prospect", 100)).toEqual([]);
  });

  it("says when one came back, and does without a name or a preview", async () => {
    sent(1, { bouncedAt: day("2026-12-10"), sourceLabel: null, bodyPreview: null });
    expect((await timeline("prospect", 100))[0]!.body).toBe("Came back undelivered. Sent by the campaign.");
  });

  it("no address, or another kind of record: only what was logged", async () => {
    sent(1, { toEmail: "" });
    rows("prospects")[0].email = null;
    expect(await timeline("prospect", 100)).toEqual([]);
    expect(await timeline("account", 100)).toEqual([]);
    rows("prospects").push({ id: 200, workspaceId: OTHER, email: "pat@pine.example" });
    sent(2);
    expect(await timeline("prospect", 200)).toEqual([]);
  });
});

describe("Remove sample data", () => {
  it("asks in the dialog, with the count; nothing under the card waits for a second press", () => {
    const s = readFileSync("client/src/pages/usip/Settings.tsx", "utf8");
    expect(s).not.toContain("showSample");
    expect(s).toMatch(/onClick=\{\(\) => confirmAction\(\{\s*title: `Delete \$\{sampleTotal\.toLocaleString\(\)\} sample record[\s\S]{0,260}\}, \(\) => removeSample\.mutate\(\)\)\}/);
  });
});

describe("on the page", () => {
  it("a person and their contact both bring the same email: it shows once", () => {
    const a = { id: -1 }, b = { id: 50 };
    expect(onceEach([a, b, { id: -1 }])).toEqual([a, b]);
    expect(readFileSync("client/src/components/usip/EntityDetail.tsx", "utf8")).toContain("? onceEach([...(own ?? []), ...linked]).sort(byNewest((a) => a.occurredAt ?? a.createdAt)) : own");
  });

  it("an email that went out has nothing to delete; a logged call does", () => {
    const draw = (id: number) => renderToStaticMarkup(createElement(DrawerTimeline, { rows: [{ id, type: "email", subject: "Hello", body: "x" }], onDelete: () => {} }));
    expect(draw(-1)).not.toContain("Delete activity");
    expect(draw(50)).toContain("Delete activity");
  });
});
