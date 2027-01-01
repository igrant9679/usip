/**
 * An agreement can be read by the people who made it (2027-01-01).
 *
 * Its text went in once and only the signer ever saw it again: the list said
 * who signed and when, not what. A draft with a typo had to be deleted and
 * typed again, the notice that it was signed led nowhere, and the signer lost
 * their copy on the day the agreement ended.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any, wsId: 2, audits: [] as any[] }));
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db }));
vi.mock("./audit", () => ({ recordAudit: async (a: unknown) => { h.audits.push(a); } }));
vi.mock("./_core/activeMembers", async (a) => ({ ...(await a<typeof import("./_core/activeMembers")>()), activeOwnerOrNull: async (_w: number, u: number | null) => u, workspaceNotifyUserId: async () => 1 }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { noticeLink } from "../client/src/lib/noticeLink";

const DAY = 864e5;
const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const req = (ip: string, ws?: number) => ({ protocol: "https", headers: { "x-forwarded-for": ip, ...(ws ? { "x-workspace-id": String(ws) } : {}) }, socket: { remoteAddress: ip } });
const member = (ws = 2) => {
  h.wsId = ws;
  return appRouter.createCaller({
    user: { id: 1, openId: "u", email: "pat@team.example", name: "Pat", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: req("203.0.113.9", ws), res: { clearCookie: () => {} },
  } as unknown as TrpcContext).agreements;
};
const signer = () => appRouter.createCaller({ user: null, req: req("198.51.100.4"), res: { clearCookie: () => {} } } as unknown as TrpcContext).agreementSign;
const TEXT = "Each side keeps the other's information to itself for two years.";

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { 2: "admin", 4: "rep" }, wsId: () => h.wsId });
  h.audits = [];
  rows("workspaces").push({ id: 2, name: "Example Media" }, { id: 4, name: "Another Company" });
  rows("accounts").push({ id: 10, workspaceId: 2, name: "Example County" });
});

async function onALink() {
  const { id } = await member().create({ title: "Mutual NDA", kind: "nda", body: TEXT, documentUrl: "https://files.example/nda.pdf", signerName: "Sam Signer", accountId: 10 });
  const token = (await member().markSent({ id })).signUrl.split("/sign/")[1]!;
  return { id, token };
}

describe("the team reads it", () => {
  it("in full, with the link its signer has, and never as another workspace", async () => {
    const { id, token } = await onALink();
    const a = await member().get({ id });
    expect(a).toMatchObject({ title: "Mutual NDA", body: TEXT, signerName: "Sam Signer", status: "sent", copyUrl: null });
    expect(a.signUrl).toContain(`/sign/${token}`);
    expect(a).not.toHaveProperty("shareToken");
    await expect(member(4).get({ id })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("once signed: who, their email, when and from where, and a link to the copy", async () => {
    const { id, token } = await onALink();
    await signer().sign({ token, signedName: "Sam Signer", signedEmail: "sam@county.example", agree: true });
    const a = await member().get({ id });
    expect(a).toMatchObject({ signedName: "Sam Signer", signedEmail: "sam@county.example", signedIp: "198.51.100.4", signUrl: null });
    expect(a.copyUrl).toContain(`/sign/${token}`);
    expect((await member().list({ accountId: 10 }))[0]).toMatchObject({ signUrl: null, copyUrl: a.copyUrl });
    // The audit log says it happened, on whose word and from where.
    expect(h.audits.at(-1)).toMatchObject({ workspaceId: 2, actorUserId: null, entityType: "agreement", entityId: id, after: { status: "signed", signedName: "Sam Signer" }, ip: "198.51.100.4" });
  });
  it("a cancelled one offers no link at all", async () => {
    const { id } = await onALink();
    await member().cancel({ id });
    expect(await member().get({ id })).toMatchObject({ body: TEXT, signUrl: null, copyUrl: null });
  });
});

describe("what was sent to be signed stays as it was", () => {
  it("the title and the document too; the dates still move", async () => {
    const { id, token } = await onALink();
    for (const change of [{ title: "Another title" }, { documentUrl: "https://files.example/other.pdf" }]) {
      await expect(member().update({ id, ...change })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    await signer().sign({ token, signedName: "Sam Signer", agree: true });
    await expect(member().update({ id, documentUrl: "https://files.example/other.pdf" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(rows("agreements")[0]).toMatchObject({ title: "Mutual NDA", documentUrl: "https://files.example/nda.pdf" });
    await member().update({ id, endDate: "2028-01-31" });
    expect(new Date(rows("agreements")[0].endDate).toISOString().slice(0, 10)).toBe("2028-01-31");
  });
  it("one signed on paper may still get a link to the scan", async () => {
    const { id } = await member().create({ title: "Paper contract", kind: "contract", accountId: 10 });
    await member().markSigned({ id, signedName: "Sam Signer" });
    await member().update({ id, documentUrl: "https://files.example/scan.pdf" });
    expect(rows("agreements")[0].documentUrl).toBe("https://files.example/scan.pdf");
  });
});

describe("the signer keeps their copy", () => {
  it("after the end date, with the day it ended, and can't sign it twice", async () => {
    const { token } = await onALink();
    expect((await signer().view({ token }))).toMatchObject({ signed: null, ended: null });
    await signer().sign({ token, signedName: "Sam Signer", agree: true });
    Object.assign(rows("agreements")[0], { status: "expired", endDate: new Date(Date.now() - DAY) });
    const v = await signer().view({ token });
    expect(v).toMatchObject({ body: TEXT, signed: { name: "Sam Signer" } });
    expect(v.ended).toBeInstanceOf(Date);
    expect(await signer().sign({ token, signedName: "Someone Else", agree: true })).toEqual({ ok: true, alreadySigned: true });
    expect(rows("agreements")[0].signedName).toBe("Sam Signer");
  });
  it("prints whole, and the button says what is missing", () => {
    const page = read("client/src/pages/AgreementSign.tsx");
    expect(page).toContain("print:max-h-none print:overflow-visible");
    expect(page).toContain("onClick={() => window.print()}");
    expect(page).toContain("Type your full name and tick the box to sign.");
  });
});

describe("the way there", () => {
  it("a notice opens the agreement on its deal, or on its company", () => {
    expect(noticeLink({ relatedType: "agreement", relatedId: 5 })).toEqual({ href: "/agreements/5", label: "Open the agreement" });
    expect(noticeLink({ relatedType: "agreement", relatedId: null })).toBeNull();
    expect(read("client/src/App.tsx")).toContain('<Route path="/agreements/:id"><AuthGate><AgreementRedirect /></AuthGate></Route>');
    expect(read("client/src/pages/usip/AgreementRedirect.tsx")).toContain("`/opportunities/${q.data.opportunityId}` : `/v2/companies/${q.data.accountId}`}?agreement=${id}`");
    expect(read("client/src/components/usip/AgreementsPanel.tsx")).toContain('useUrlState("agreement", urlParam.id())');
  });
  it("one signed on paper takes the day it was signed, with one way back", async () => {
    const { id } = await member().create({ title: "Paper contract", kind: "contract", accountId: 10 });
    await member().markSigned({ id, signedName: "Sam Signer", signedOn: "2026-03-04" });
    expect(new Date(rows("agreements")[0].signedAt).toISOString().slice(0, 10)).toBe("2026-03-04");
    const panel = read("client/src/components/usip/AgreementsPanel.tsx");
    const form = panel.slice(panel.indexOf("{signing === a.id ? ("), panel.indexOf(") : <div"));
    expect(form).toContain("signedOn: signedOn || null");
    expect(form).toContain("max={today()}");
    expect(form).not.toContain("Cancel");
  });
  it("a draft opens in the fields it was made in, filled", () => {
    const panel = read("client/src/components/usip/AgreementsPanel.tsx");
    expect(panel).toContain("values={draft.data}");
    expect(panel).toContain("onSave={(f) => saveDraft.mutate({ id: editing, ...f })}");
    const form = read("client/src/components/usip/AgreementDialogs.tsx");
    for (const f of ["title", "body", "documentUrl", "signerName", "signerEmail"]) expect(form).toMatch(new RegExp(`name="${f}"[^\\n]*defaultValue=\\{values\\?\\.${f}`));
  });
});
