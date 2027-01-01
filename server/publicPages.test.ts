/**
 * The pages people outside open from a link (2027-01-01): a form, a landing
 * page, a booking, a chat, a proposal, an agreement.
 *
 * A connection that dropped for a second read "may have been paused or removed"
 * or "invalid or has expired", and the visitor left. A chat message that failed
 * was gone from the box. And a form asked for a stranger's address without
 * saying who was asking.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any }));
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { invalidateArchivedWorkspaceCache } from "./_core/workspaceArchive";
import { isPassingFault } from "../client/src/lib/queryRetry";
import { publicFieldProps } from "../client/src/lib/publicFields";

const WS = 2, HOST = 7, TOKEN = "m".repeat(64);
const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const visitor = () => appRouter.createCaller({
  user: null, req: { protocol: "https", ip: "198.51.100.7", headers: {}, socket: { remoteAddress: "10.0.0.1" } }, res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const link = (over: Record<string, unknown> = {}) => rows("booking_links").push({
  id: 3, workspaceId: WS, userId: HOST, slug: "pat-abc", title: "Intro", active: true, durationMin: 30, bookingCount: 0, startHour: 9, endHour: 17, workDays: "1,2,3,4,5", timezone: "UTC", ...over,
});
const meeting = (over: Record<string, unknown> = {}) => rows("meetings").push({
  id: 9, workspaceId: WS, ownerUserId: HOST, title: "Intro", status: "cancelled", scheduledAt: new Date(Date.now() + 3 * 864e5), durationMin: 30,
  contactEmail: "sam@visitor.example", contactName: "Sam", meetingUrl: null, relatedType: null, relatedId: null, manageToken: TOKEN, createdAt: new Date(), updatedAt: new Date(), ...over,
});

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  invalidateArchivedWorkspaceCache();
  rows("workspaces").push({ id: WS, name: "Example Media", slug: "ex", ownerUserId: HOST, archivedAt: null, plan: "trial", timezone: "UTC" });
  rows("users").push({ id: HOST, openId: "local:7", name: "Pat Host", email: "pat@team.example", role: "user", loginMethod: "password" });
  rows("workspace_members").push({ id: 1, workspaceId: WS, userId: HOST, role: "admin", deactivatedAt: null, inviteToken: null, lastActiveAt: new Date(), createdAt: new Date() });
});

describe("a passing fault is not a dead link", () => {
  it("a dropped connection, a busy server or a limit passes; an answer about the link doesn't", () => {
    for (const e of [{ message: "Failed to fetch" }, { data: { httpStatus: 500 } }, { data: { httpStatus: 503 } }, { data: { httpStatus: 429 } }, { data: { httpStatus: 408 } }]) expect(isPassingFault(e), JSON.stringify(e)).toBe(true);
    for (const e of [null, undefined, { data: { httpStatus: 404 } }, { data: { httpStatus: 400 } }, { data: { httpStatus: 403 } }]) expect(isPassingFault(e), JSON.stringify(e)).toBe(false);
  });
  it("each page offers Try again before it says the link is dead", () => {
    for (const [page, dead] of [
      ["PublicForm", "Form not available"], ["LandingPage", "Page not available"], ["BookingPage", "Booking link not available"], ["ChatPage", "Chat unavailable"],
      ["AgreementSign", "This signing link isn't available."], ["ProposalPortal", "Proposal Not Found"], ["MeetingPickPage", "This link isn't valid any more"], ["BookingManagePage", "This booking link isn't valid any more"],
    ] as const) {
      const src = read(`client/src/pages/${page}.tsx`);
      const fault = src.search(/&& isPassingFault\([\w.]+\)[\s\S]{0,140}?<PublicLoadFailed what="[^"]+" query=\{\w+\} \/>/);
      expect(fault, page).toBeGreaterThan(-1);
      expect(src.indexOf(dead), page).toBeGreaterThan(fault);
      // The app's own rule tries a blip again; these had turned it off.
      expect(src, page).not.toContain("retry: false");
    }
    const box = read("client/src/components/usip/PublicLoadFailed.tsx");
    expect(box).toContain("onClick={() => query.refetch()}");
    expect(box).toContain("Try again");
  });
});

describe("who is asking", () => {
  it("a form, a landing page and a booking page name the company", async () => {
    rows("forms").push({ id: 7, workspaceId: WS, publicId: "p7", title: "T", fields: [], status: "active", redirectUrl: null });
    rows("landing_pages").push({ id: 8, workspaceId: WS, slug: "reading", status: "published", name: "R", headline: "R", sections: [], formFields: [], showBookingCta: false, createdByUserId: HOST });
    link();
    expect((await visitor().forms.getByPublicId({ publicId: "p7" }))?.from).toBe("Example Media");
    expect((await visitor().landingPages.getBySlug({ slug: "reading" })).from).toBe("Example Media");
    expect((await visitor().bookingLinks.getPublic({ slug: "pat-abc" })).from).toBe("Example Media");
    expect(read("client/src/pages/PublicForm.tsx")).toContain("`Your answers go to ${form.data.from}. `");
    expect(read("client/src/pages/BookingPage.tsx")).toContain("{link.data.from ? ` · ${link.data.from}` : \"\"}");
    expect(read("client/src/pages/LandingPage.tsx")).toContain("{page.data.from ? `${page.data.from} · ` : \"\"}Powered by Velocity");
  });
});

describe("a cancelled booking", () => {
  const view = async () => (await visitor().bookingLinks.manageGet({ token: TOKEN }))!;
  it("offers the way back to the host's open times", async () => {
    link(); meeting();
    expect((await view()).bookAgain).toBe("/b/pat-abc");
    expect(read("client/src/pages/BookingManagePage.tsx")).toContain("<a href={d.bookAgain}>Book another time</a>");
  });
  it("not from a paused link, nor of a host who has left, nor while the meeting stands", async () => {
    link({ active: false }); meeting();
    expect((await view()).bookAgain).toBeNull();
    rows("booking_links")[0].active = true;
    rows("workspace_members")[0].deactivatedAt = new Date();
    expect((await view()).bookAgain).toBeNull();
    rows("workspace_members")[0].deactivatedAt = null;
    rows("meetings")[0].status = "scheduled";
    expect((await view()).bookAgain).toBeNull();
  });
});

describe("what a visitor types", () => {
  it("the browser may fill in the plain fields, and a web address needs no https", () => {
    expect(publicFieldProps("email")).toEqual({ type: "email", autoComplete: "email" });
    expect(publicFieldProps("phone")).toEqual({ type: "tel", autoComplete: "tel" });
    expect(publicFieldProps("first_name")).toEqual({ type: "text", autoComplete: "given-name" });
    expect(publicFieldProps("company")).toEqual({ type: "text", autoComplete: "organization" });
    expect(publicFieldProps("website").type).toBe("text");
    for (const k of ["budget", "constructor", ""]) expect(publicFieldProps(k)).toEqual({ type: "text" });
    for (const p of ["PublicForm", "LandingPage"]) expect(read(`client/src/pages/${p}.tsx`)).toContain("{...publicFieldProps(f.key)}");
  });
  it("a chat message that fails goes back into the box, and a blip doesn't end the conversation", () => {
    const chat = read("client/src/pages/ChatPage.tsx");
    const failed = chat.slice(chat.indexOf("onError: (err: any) => {\n        setMessages"), chat.indexOf("const confirmBooking"));
    expect(failed).toContain('m.at(-1)?.role === "visitor" ? m.slice(0, -1) : m');
    expect(failed).toContain("setDraft((d) => d || text);");
    expect(chat).toContain("} else if (!resume.isError) {\n      forgetToken(slug);");
  });
  it("the chat's box stays above a phone's own bar", () => {
    expect(read("client/src/pages/ChatPage.tsx")).toContain('className="h-dvh flex flex-col bg-background"');
    expect(read("client/src/components/ChatLauncher.tsx")).not.toContain("100vh");
    // On somebody else's site an older browser keeps the line before it.
    expect(read("server/chatWidget.ts")).toContain("height:calc(100vh - 100px);height:calc(100dvh - 100px)");
  });
  it("a landing page with nothing beside its form puts the form in the middle", () => {
    expect(read("client/src/pages/LandingPage.tsx")).toContain('sections.length ? "max-w-3xl grid md:grid-cols-5 gap-10" : "max-w-md"');
  });
});
