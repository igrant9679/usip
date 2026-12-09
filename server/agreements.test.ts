/**
 * Agreements (MissionForge review section 4, step 6): NDA and contract
 * records on a company or deal, the public signing link, and the reminders
 * to the owner (10 days unsigned, 30 days before the end date).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any, wsId: 2, active: new Set<string>(["2:1", "2:7", "4:1"]), notifyUser: 1 as number | null, archived: new Set<number>() }));

vi.mock("./db", async (importActual) => ({
  ...(await importActual<typeof import("./db")>()),
  getDb: async () => h.db,
}));
vi.mock("./audit", () => ({ recordAudit: async () => undefined }));
vi.mock("./_core/activeMembers", async (importActual) => ({
  ...(await importActual<typeof import("./_core/activeMembers")>()),
  activeOwnerOrNull: async (ws: number, uid: number | null | undefined) => (uid != null && h.active.has(`${ws}:${uid}`) ? uid : null),
  workspaceNotifyUserId: async () => h.notifyUser,
}));
vi.mock("./_core/workspaceArchive", async (importActual) => ({
  ...(await importActual<typeof import("./_core/workspaceArchive")>()),
  archivedWorkspaceIds: async () => h.archived,
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { runAgreementReminders, runAgreementRemindersAllWorkspaces } from "./services/agreements";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const DAY = 86_400_000;

function caller(ws: number, userId = 1) {
  h.wsId = ws;
  return appRouter.createCaller({
    user: { id: userId, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: { protocol: "https", headers: { "x-workspace-id": String(ws), "x-forwarded-for": "203.0.113.9" }, socket: { remoteAddress: "203.0.113.9" } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
}
const visitor = () => appRouter.createCaller({ user: null, req: { protocol: "https", headers: { "x-forwarded-for": "198.51.100.4" }, socket: { remoteAddress: "198.51.100.4" } }, res: { clearCookie: () => {} } } as unknown as TrpcContext);

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { 2: "admin", 4: "rep" }, wsId: () => h.wsId });
  h.active = new Set(["2:1", "2:7", "4:1"]);
  h.notifyUser = 1;
  h.archived = new Set();
  rows("workspaces").push({ id: 2, name: "LSI Media" }, { id: 4, name: "CommunityForce" });
  rows("accounts").push({ id: 10, workspaceId: 2, name: "Pike County" }, { id: 11, workspaceId: 4, name: "Theirs" });
  rows("opportunities").push({ id: 20, workspaceId: 2, name: "Pike site", accountId: 10, stage: "proposal" });
});

const NDA = { title: "Mutual NDA", kind: "nda" as const, body: "Each side keeps the other's information confidential for two years." };

describe("records", () => {
  it("adds one to a company in this workspace, as a draft owned by its maker", async () => {
    const { id } = await caller(2).agreements.create({ ...NDA, accountId: 10, endDate: "2027-12-31" });
    const a = rows("agreements").find((r) => r.id === id);
    expect(a).toMatchObject({ workspaceId: 2, accountId: 10, status: "draft", ownerUserId: 1 });
    expect(a.shareToken ?? null).toBeNull();
    expect(new Date(a.endDate).toISOString().slice(0, 10)).toBe("2027-12-31");
    const list = await caller(2).agreements.list({ accountId: 10 });
    expect(list).toHaveLength(1);
    expect(list[0]).not.toHaveProperty("body");
    expect(list[0]).toMatchObject({ hasBody: true, signUrl: null });
  });

  it("refuses another workspace's company or deal, and one with neither", async () => {
    await expect(caller(2).agreements.create({ ...NDA, accountId: 11 })).rejects.toThrow();
    await expect(caller(4).agreements.create({ ...NDA, opportunityId: 20 })).rejects.toThrow();
    await expect(caller(2).agreements.create({ ...NDA })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(rows("agreements")).toHaveLength(0);
  });

  it("lists only this workspace's, for the company or deal asked", async () => {
    rows("agreements").push(
      { id: 1, workspaceId: 2, accountId: 10, opportunityId: 20, title: "On the deal", status: "draft", createdAt: new Date() },
      { id: 2, workspaceId: 2, accountId: 10, opportunityId: null, title: "On the company", status: "draft", createdAt: new Date() },
      { id: 3, workspaceId: 4, accountId: 10, opportunityId: 20, title: "Theirs", status: "draft", createdAt: new Date() },
    );
    expect((await caller(2).agreements.list({ accountId: 10 })).map((a) => a.title).sort()).toEqual(["On the company", "On the deal"]);
    expect((await caller(2).agreements.list({ opportunityId: 20 })).map((a) => a.title)).toEqual(["On the deal"]);
    expect(await caller(2).agreements.list({})).toEqual([]);
  });

  it("fixes the text and signer once sent, but the end date can still change", async () => {
    const { id } = await caller(2).agreements.create({ ...NDA, accountId: 10 });
    await caller(2).agreements.update({ id, body: "Revised text." });
    expect(rows("agreements")[0].body).toBe("Revised text.");
    await caller(2).agreements.markSent({ id });
    await expect(caller(2).agreements.update({ id, body: "Sneaky change." })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller(2).agreements.update({ id, signerName: "Someone else" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(rows("agreements")[0].body).toBe("Revised text.");
    rows("agreements")[0].remindedExpiryAt = new Date();
    await caller(2).agreements.update({ id, endDate: "2028-01-31" });
    expect(rows("agreements")[0].remindedExpiryAt).toBeNull();
    await expect(caller(4).agreements.update({ id, title: "x" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("a new end date in the future revives an expired one", async () => {
    rows("agreements").push({ id: 5, workspaceId: 2, accountId: 10, title: "Old MSA", status: "expired", endDate: new Date(Date.now() - DAY) });
    await caller(2).agreements.update({ id: 5, endDate: new Date(Date.now() + 400 * DAY).toISOString().slice(0, 10) });
    expect(rows("agreements")[0].status).toBe("signed");
  });
});

describe("sending and signing", () => {
  async function sent() {
    const { id } = await caller(2).agreements.create({ ...NDA, accountId: 10, signerName: "Pat Lee" });
    const { signUrl } = await caller(2).agreements.markSent({ id });
    const token = signUrl.split("/sign/")[1];
    return { id, token, signUrl };
  }

  it("Mark as sent makes a link and sends nothing; only a draft can be sent, and only with text or a link", async () => {
    const { id, token, signUrl } = await sent();
    expect(signUrl).toMatch(/\/sign\/[A-Za-z0-9_-]{32}$/);
    expect(rows("agreements")[0]).toMatchObject({ status: "sent", shareToken: token });
    expect(rows("agreements")[0].sentAt).toBeInstanceOf(Date);
    await expect(caller(2).agreements.markSent({ id })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(rows("email_log") ?? []).toHaveLength(0);
    const empty = await caller(2).agreements.create({ title: "Blank", kind: "contract", accountId: 10 });
    await expect(caller(2).agreements.markSent({ id: empty.id })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await caller(2).agreements.list({ accountId: 10 })).find((a) => a.id === id)!.signUrl).toBe(signUrl);
  });

  it("the signer sees the text and signs once; the name, email, time and address are kept and the owner told", async () => {
    const { token } = await sent();
    const v = await visitor().agreementSign.view({ token });
    expect(v).toMatchObject({ title: "Mutual NDA", from: "LSI Media", body: NDA.body, signerName: "Pat Lee", signed: null });
    expect(await visitor().agreementSign.sign({ token, signedName: "Pat Lee", signedEmail: "pat@pike.example", agree: true })).toEqual({ ok: true, alreadySigned: false });
    const a = rows("agreements")[0];
    expect(a).toMatchObject({ status: "signed", signedName: "Pat Lee", signedEmail: "pat@pike.example" });
    expect(a.signedIp).toBeTruthy();
    expect(rows("notifications")).toEqual([expect.objectContaining({ workspaceId: 2, userId: 1, title: "Signed: Mutual NDA", relatedType: "agreement" })]);
    expect(await visitor().agreementSign.sign({ token, signedName: "Someone Else", agree: true })).toEqual({ ok: true, alreadySigned: true });
    expect(rows("agreements")[0].signedName).toBe("Pat Lee");
    expect(rows("notifications")).toHaveLength(1);
    expect((await visitor().agreementSign.view({ token })).signed).toMatchObject({ name: "Pat Lee" });
  });

  it("a departed owner's signed notice goes to the workspace's standing recipient", async () => {
    const { token } = await sent();
    rows("agreements")[0].ownerUserId = 99;
    h.notifyUser = 7;
    await visitor().agreementSign.sign({ token, signedName: "Pat Lee", agree: true });
    expect(rows("notifications")[0].userId).toBe(7);
  });

  it("a draft, cancelled or unknown link can't be seen or signed", async () => {
    const { id, token } = await sent();
    await caller(2).agreements.cancel({ id });
    // Its link is no longer offered for copying.
    expect((await caller(2).agreements.list({ accountId: 10 }))[0].signUrl).toBeNull();
    await expect(visitor().agreementSign.view({ token })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(visitor().agreementSign.sign({ token, signedName: "Pat Lee", agree: true })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(rows("agreements")[0].status).toBe("cancelled");
    await expect(visitor().agreementSign.view({ token: "x".repeat(32) })).rejects.toMatchObject({ code: "NOT_FOUND" });
    rows("agreements").push({ id: 9, workspaceId: 2, title: "Draft", status: "draft", shareToken: "d".repeat(32) });
    await expect(visitor().agreementSign.view({ token: "d".repeat(32) })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("signing needs the tick and a name", async () => {
    const { token } = await sent();
    await expect(visitor().agreementSign.sign({ token, signedName: "Pat Lee", agree: false as never })).rejects.toThrow();
    await expect(visitor().agreementSign.sign({ token, signedName: "P", agree: true })).rejects.toThrow();
    expect(rows("agreements")[0].status).toBe("sent");
  });

  it("signed elsewhere is recorded by a rep; signed ones can't be cancelled or deleted", async () => {
    const { id } = await caller(2).agreements.create({ ...NDA, accountId: 10 });
    await caller(2).agreements.markSigned({ id, signedName: "Pat Lee", signedOn: "2026-12-01" });
    expect(rows("agreements")[0]).toMatchObject({ status: "signed", signedName: "Pat Lee" });
    await expect(caller(2).agreements.markSigned({ id, signedName: "Again" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller(2).agreements.cancel({ id })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller(2).agreements.remove({ id })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(rows("agreements")).toHaveLength(1);
  });

  it("deletes only drafts and cancelled ones, in this workspace", async () => {
    const { id } = await caller(2).agreements.create({ ...NDA, accountId: 10 });
    await expect(caller(4).agreements.remove({ id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await caller(2).agreements.remove({ id });
    expect(rows("agreements")).toHaveLength(0);
  });
});

describe("reminders", () => {
  const now = new Date("2026-12-09T12:00:00Z");
  const base = { workspaceId: 2, accountId: 10, ownerUserId: 7, remindedUnsignedAt: null, remindedExpiryAt: null };

  it("tells the owner once: 10 days unsigned, 30 days before the end; marks past-end ones expired", async () => {
    rows("agreements").push(
      { ...base, id: 1, title: "Sent 11 days ago", status: "sent", sentAt: new Date(now.getTime() - 11 * DAY) },
      { ...base, id: 2, title: "Sent 9 days ago", status: "sent", sentAt: new Date(now.getTime() - 9 * DAY) },
      { ...base, id: 3, title: "Ends in 20 days", status: "signed", endDate: new Date(now.getTime() + 20 * DAY) },
      { ...base, id: 4, title: "Ends in 40 days", status: "signed", endDate: new Date(now.getTime() + 40 * DAY) },
      { ...base, id: 5, title: "Ended yesterday", status: "signed", endDate: new Date(now.getTime() - DAY), remindedExpiryAt: new Date(now.getTime() - 29 * DAY) },
      { ...base, id: 6, title: "No end date", status: "signed", endDate: null },
      { ...base, id: 7, title: "Theirs", workspaceId: 4, status: "sent", sentAt: new Date(now.getTime() - 30 * DAY) },
    );
    expect(await runAgreementReminders(h.db, 2, now)).toEqual({ unsigned: 1, expiring: 1, expired: 1 });
    expect(rows("notifications").map((n) => [n.userId, n.title, n.relatedId])).toEqual([
      [7, "Not signed yet: Sent 11 days ago", 1],
      [7, "Ending 2026-12-29: Ends in 20 days", 3],
    ]);
    expect(rows("agreements").find((a) => a.id === 5).status).toBe("expired");
    expect(rows("agreements").find((a) => a.id === 7).remindedUnsignedAt).toBeNull();
    // Once each.
    expect(await runAgreementReminders(h.db, 2, now)).toEqual({ unsigned: 0, expiring: 0, expired: 0 });
    expect(rows("notifications")).toHaveLength(2);
  });

  it("a departed owner's reminder goes to the standing recipient", async () => {
    rows("agreements").push({ ...base, id: 1, ownerUserId: 99, title: "Sent long ago", status: "sent", sentAt: new Date(now.getTime() - 15 * DAY) });
    h.notifyUser = 1;
    await runAgreementReminders(h.db, 2, now);
    expect(rows("notifications")[0].userId).toBe(1);
  });

  it("the daily run skips archived workspaces", async () => {
    rows("agreements").push(
      { ...base, id: 1, title: "Live", status: "sent", sentAt: new Date(now.getTime() - 15 * DAY) },
      { ...base, id: 2, workspaceId: 4, ownerUserId: 1, title: "Archived", status: "sent", sentAt: new Date(now.getTime() - 15 * DAY) },
    );
    h.archived = new Set([4]);
    expect(await runAgreementRemindersAllWorkspaces(now)).toBe(1);
    expect(rows("notifications").map((n) => n.workspaceId)).toEqual([2]);
  });

  it("runs on a timer, and the pages carry the panel and the public route", () => {
    expect(read("server/_core/index.ts")).toContain("setInterval(runAgreementReminders, 6 * 60 * 60 * 1000);");
    expect(read("client/src/App.tsx")).toContain('<Route path="/sign/:token"><AgreementSign /></Route>');
    expect(read("client/src/pages/usip/CompanyProfile.tsx")).toContain("<AgreementsPanel accountId={id} />");
    expect(read("client/src/pages/usip/OpportunityDetail.tsx")).toContain("<AgreementsPanel opportunityId={o.id}");
  });
});
