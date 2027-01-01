/**
 * An empty page says how it fills (2027-01-01).
 *
 * Every page of a workspace with nothing in it was opened and read. Customers
 * said "No customers" next to "Select a customer", Renewals showed seven empty
 * columns, Workflow rules said to click a rule on the left, Emails said to
 * clear filters that weren't set, and Data tools said "100% missing email"
 * about nobody. None of them had a next step.
 */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { HealthRing } from "../client/src/components/usip/HealthRing";
import { NoCustomersYet } from "../client/src/components/usip/NoCustomersYet";

// The box that adds one asks the server; here it is only that the button is offered.
vi.mock("@/components/usip/CustomerContract", () => ({ AddCustomer: () => "Add a customer" }));

const page = (name: string) => readFileSync(`client/src/pages/usip/${name}.tsx`, "utf8").replace(/\r\n/g, "\n");

describe("no customers yet", () => {
  it("says what makes one, and opens the pipeline", () => {
    const html = renderToStaticMarkup(createElement(Router, { ssrPath: "/customers" }, createElement(NoCustomersYet)));
    expect(html).toContain("A company becomes a customer when you win a deal with it, or when you add it yourself.");
    expect(html).toContain("Add a customer");
    expect(html).toMatch(/<a [^>]*href="\/pipeline"[^>]*>Open Pipeline<\/a>/);
    // What it says is what happens: a won deal is what files the customer.
    expect(readFileSync("server/services/wonToCustomer.ts", "utf8")).toContain("db.insert(customers)");
  });

  it("on all three pages, and only while there are none", () => {
    const customers = page("Customers");
    expect(customers).toContain('query ? <EmptyState icon={Heart} title="No customers match" /> : <NoCustomersYet />');
    expect(customers).toContain('{!selected ? (total > 0 && <EmptyState icon={Heart} title="Select a customer" />) :');
    const renewals = page("Renewals");
    expect(renewals).toContain('(data ?? []).length === 0 ? <div data-tour-id="renewals-board"><NoCustomersYet /></div> : (');
    const qbrs = page("QBRs");
    expect(qbrs).toContain("customers?.length === 0 ? <NoCustomersYet /> : <EmptyState");
    expect(qbrs).toContain("{customers?.length !== 0 && <Button onClick={() => setOpen(true)}>");
  });
});

describe("the other pages a newcomer opens", () => {
  it.each<[string, string, string]>([
    ["Companies", "Companies come with the people you import or find, or you add one yourself.", 'setLocation("/v2/data-enrichment?tab=import-contacts")}><Upload className="size-4" /> Import people</Button>'],
    ["Leads", "land here. You can also add one by hand.", '<Link href="/v2/inbound/forms">Make a form</Link>'],
    ["Workflows", "A rule acts when something happens", 'action={<Button size="sm" onClick={() => setOpenNew(true)}>'],
  ])("%s has a first step", (name, words, step) => {
    const src = page(name);
    const at = src.indexOf(words);
    expect(at).toBeGreaterThan(-1);
    expect(src.slice(at, at + 900)).toContain(step);
  });

  it("asks to select a rule only when there is one", () => {
    expect(page("Workflows")).toContain('{!rule ? (!!data?.length && <EmptyState icon={Workflow} title="Select a rule"');
  });

  it("a page speaks of its filters only when some are set", () => {
    expect(page("EmailsV2")).toContain('body={activeCount > 0 ? "Try clearing the filters." : "Every email');
  });

  it("nobody in People is nobody missing an email", () => {
    const ring = (total: number | undefined, pct?: number) => renderToStaticMarkup(createElement(HealthRing, { total, pct, count: pct === undefined ? undefined : 4, color: "red", have: "have an email", missing: "missing email" }));
    expect(ring(0, 0)).toContain("No people yet");
    expect(ring(0, 0)).not.toContain("missing email");
    expect(ring(10, 40)).toMatch(/40% have an email.*60% missing email/);
    // Nor while the numbers are on their way, nor when they can't be had.
    expect(ring(undefined)).toContain("—");
    expect(ring(undefined)).not.toMatch(/%|No people/);
    const src = page("DataEnrichment");
    for (const m of ["pctWithEmail", "pctWithPhone", "pctEnriched"]) expect(src).toContain(`<HealthRing total={metrics?.total} pct={metrics?.${m}}`);
    expect(src).not.toMatch(/metrics\?\.\w+ \?\? 0/);
  });
});
