/**
 * Room to read a person, a company, a lead or a deal (2027-01-01). In a 1024px
 * window a person's five buttons kept their line, the details got a column of
 * 113px, and the record under the header 135px of height. On a phone the
 * header stayed put and left 240 of 812px. And what was logged on somebody's
 * contact showed on their page only when the person had been "Saved".
 * The people are made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "d".repeat(64);
  return { db: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db }));
vi.mock("../client/src/components/usip/Shell", () => ({ useAccentColor: () => "#2563eb" }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { invalidateStageIndex } from "./_core/stageSemantics";
import { DetailBody, DetailFact, DetailHeader, LifecycleStepper, RecordLayout, RecordPage } from "../client/src/components/usip/DetailShell";

const WS = 4, OTHER = 9;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const get = (id: number) => appRouter.createCaller({
  user: { id: 2, openId: "u2", name: "Ada Hill", email: "ada@us.example", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } }, res: { clearCookie: () => {} },
} as unknown as TrpcContext).prospects.get({ id });
const person = (id: number, over: Record<string, unknown> = {}) => rows("prospects").push({ id, workspaceId: WS, firstName: "Nora", lastName: "Quill", email: `n${id}@west.example`, linkedLeadId: null, linkedContactId: null, accountId: null, ...over });
const contact = (id: number, over: Record<string, unknown> = {}) => rows("contacts").push({ id, workspaceId: WS, firstName: "Nora", lastName: "Quill", email: `c${id}@west.example`, accountId: null, personProspectId: null, ...over });

describe("a person's contact", () => {
  beforeEach(() => { invalidateStageIndex?.(WS); h.db = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS }); });

  it("is found from either side; the person's own link goes first, and is not filled in", async () => {
    person(1); contact(70, { personProspectId: 1 });
    person(2, { linkedContactId: 71 }); contact(71); contact(72, { personProspectId: 2 });
    expect(await get(1)).toMatchObject({ contactId: 70, linkedContactId: null });
    expect(await get(2)).toMatchObject({ contactId: 71, linkedContactId: 71 });
    // "Saved" on People means somebody saved them (owner, 2026-08-12).
    expect(rows("prospects").map((p) => p.linkedContactId)).toEqual([null, 71]);
  });

  it("is nobody else's, and nobody's for somebody without one", async () => {
    person(1); contact(70, { personProspectId: 5 }); contact(71, { personProspectId: 1, workspaceId: OTHER });
    expect((await get(1)).contactId).toBeNull();
  });

  const deal = (id: number, stage: string, workspaceId = WS) => {
    rows("opportunities").push({ id, workspaceId, accountId: 80, name: `Deal ${id}`, stage, pipelineId: 1 });
    rows("opportunity_contact_roles").push({ id, workspaceId: WS, opportunityId: id, contactId: 70, role: "other", isPrimary: true });
  };
  const steps = async () => { const { stage, opportunityId } = (await get(1)).lifecycle; return [stage, opportunityId]; };

  it("says they are on a deal, when their contact is", async () => {
    person(1); contact(70, { personProspectId: 1 });
    expect(await steps()).toEqual(["prospect", null]);
    deal(33, "discovery");
    expect(await steps()).toEqual(["opportunity", 33]);
  });

  it("but not for a deal that was lost, or is gone: the one still going is named", async () => {
    person(1); contact(70, { personProspectId: 1 });
    deal(40, "lost"); deal(41, "discovery", OTHER);
    rows("opportunity_contact_roles").push({ id: 42, workspaceId: WS, opportunityId: 4242, contactId: 70, role: "other", isPrimary: true });
    expect(await steps()).toEqual(["prospect", null]);
    deal(12, "proposal");
    expect(await steps()).toEqual(["opportunity", 12]);
  });

  it("and the customer their company is, never another workspace's", async () => {
    person(1, { accountId: 80 });
    rows("customers").push({ id: 7, workspaceId: OTHER, accountId: 80 }, { id: 8, workspaceId: WS, accountId: 81 });
    expect((await get(1)).lifecycle).toMatchObject({ stage: "prospect", customerId: null });
    rows("customers").push({ id: 9, workspaceId: WS, accountId: 80 });
    expect((await get(1)).lifecycle).toMatchObject({ stage: "customer", customerId: 9 });
  });

  it("brings its activity, notes, files and fields to their page", () => {
    const page = readFileSync("client/src/pages/usip/ProspectDetail.tsx", "utf8");
    expect(page).toContain('also={p.contactId ? { entityType: "contact", entityId: p.contactId } : null}');
    expect(page).toContain('{p.contactId ? <CustomFieldsPanel entityType="contact" entityId={p.contactId} /> : null}');
    expect(page).not.toMatch(/p\.linkedContactId/);
  });
});

describe("a record's page", () => {
  const html = (el: any, props: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(Router, { ssrPath: "/x" } as any, createElement(el, props, "X")));
  const classes = (s: string, mark: string) => (s.match(new RegExp(`<div[^>]*${mark}[^>]*>`))![0].match(/class="([^"]*)"/)![1] ?? "").split(" ");

  it("puts the buttons under the name unless the name keeps 36rem beside them", () => {
    const s = html(DetailHeader, { back: { href: "/v2/people", label: "People" }, title: "Nora Quill", actions: createElement("button", null, "Edit") });
    const row = s.slice(s.indexOf("data-detail-header-row"));
    expect(classes(s, "data-detail-header-row")).toEqual(expect.arrayContaining(["flex", "flex-wrap"]));
    expect(row).toContain("min-w-0 grow basis-[36rem]");
    // The window's width says nothing about the page's: no md:, lg: in the row.
    expect(row).not.toMatch(/\b(sm|md|lg|xl):/);
    expect(row).toMatch(/<div class="flex items-center gap-2 flex-wrap"><button>Edit/);
  });

  it("shows a long name whole in a narrow page, and a fact whole everywhere", () => {
    const name = html(DetailHeader, { back: { href: "/x", label: "Deals" }, title: "Reading program for the whole county, phase one" });
    expect(name).toMatch(/<h1 title="Reading program for the whole county, phase one" class="[^"]*\bbreak-words @3xl\/page:truncate">/);
    expect(name).not.toMatch(/<h1[^>]* truncate\b/);
    expect(html(DetailFact, { label: "Website", value: "https://a-long-county-name.example" })).toContain('<div class="text-[13px] break-words">https://');
    expect(readFileSync("client/src/pages/usip/CompanyProfile.tsx", "utf8")).toContain('<div className="break-words">{value || ');
  });

  it("scrolls as a whole in a narrow page, and under its header in a wide one", () => {
    const page = classes(html(RecordPage), "data-record-page");
    expect(page).toEqual(expect.arrayContaining(["h-full", "min-h-0", "overflow-y-auto", "@3xl/page:overflow-hidden"]));
    for (const under of [classes(html(RecordLayout, { facts: "F", factsLabel: "About" }), "data-record-layout"), classes(html(DetailBody), "")]) {
      expect(under).toEqual(expect.arrayContaining(["grow", "shrink-0", "@3xl/page:flex-1", "@3xl/page:min-h-0"]));
      // No scroll of its own inside the page's.
      for (const own of ["overflow-y-auto", "flex-1", "min-h-0"]) expect(under).not.toContain(own);
    }
    expect(classes(html(DetailBody), "")).toContain("@3xl/page:overflow-y-auto");
  });

  it("and a page's number tiles go by the page's width too: beside Assist or in a small window their names were cut", () => {
    const pages = readdirSync("client/src/pages/usip", { recursive: true }).map(String).filter((f) => f.endsWith(".tsx"));
    expect(pages.length).toBeGreaterThan(60);
    const byWindow = pages.flatMap((f) => Array.from(
      readFileSync(`client/src/pages/usip/${f}`, "utf8").matchAll(/className="(grid [^"]*\b(?:sm|md|lg):grid-cols-[5-9][^"]*)"[^>]*>\s*(?:\{[^}]*\}\s*)?<(?:StatCard|MetricCard)/g), (m) => `${f}: ${m[1]}`));
    expect(byWindow).toEqual([]);
  });

  it("a step that was reached opens its record; one still ahead, or without a record, opens nothing", () => {
    const s = html(LifecycleStepper, { stage: "opportunity", hrefs: { opportunity: "/opportunities/3", customer: "/customers?customer=9" } });
    expect([...s.matchAll(/<button[^>]*title="([^"]*)"/g)].map((m) => m[1])).toEqual(["Open the opportunity"]);
  });

  it("a person's page leads to their company and to that customer, not to the whole list", () => {
    const src = readFileSync("client/src/pages/usip/ProspectDetail.tsx", "utf8").replace(/\r\n/g, "\n");
    const header = src.slice(src.indexOf("meta={<>"), src.indexOf("actions={<>"));
    expect(header).toMatch(/\{p\.company && \(accountId\s+\? <Link href=\{`\/v2\/companies\/\$\{accountId\}`\}[\s\S]*\{p\.company\}<\/Link>\s+: <span/);
    expect(src).toContain("customer: (p as any).lifecycle.customerId ? `/customers?customer=${(p as any).lifecycle.customerId}` : undefined,");
  });

  it("is what all four are", () => {
    for (const f of ["ProspectDetail", "CompanyProfile", "LeadDetail", "OpportunityDetail"]) {
      const src = readFileSync(`client/src/pages/usip/${f}.tsx`, "utf8");
      expect(src, f).toMatch(/<RecordPage[\s\S]*<DetailHeader[\s\S]*<\/RecordPage>/);
      expect(src, f).not.toContain("flex flex-col h-full min-h-0");
    }
  });
});
