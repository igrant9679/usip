/**
 * The People list shows more of each person (2027-01-01).
 *
 * The name column is pinned, so its width is taken from every other column. It
 * was as wide as the longest name with its marks beside it: 439 of the 822 px
 * the table had, so a person's score and company were off screen.
 */
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

(globalThis as any).React = await import("react");
vi.mock("@/lib/trpc", () => {
  const any: any = new Proxy(() => any, { get: (_t, k) => (k === "data" ? undefined : k === Symbol.toPrimitive ? () => "" : any), apply: () => any });
  return { trpc: any };
});
vi.mock("wouter", () => ({ Link: (p: any) => createElement("a", { href: p.href, title: p.title, className: p.className }, p.children), useLocation: () => ["/", () => {}] }));

const { COLUMN_REGISTRY, COLUMN_KEYS } = await import("../client/src/components/usip/people/peopleShared");
const html = (n: ReactNode) => renderToStaticMarkup(createElement("div", null, n));
const person = (over: Record<string, unknown> = {}) => ({ id: 7, firstName: "Ada", lastName: "Example", title: null, company: null, companyDomain: null, email: null, emailStatus: null, phone: null, linkedinUrl: null, city: null, state: null, country: null, industry: null, companyIndustry: null, companyEmployees: null, ...over }) as any;
const inCampaign = { enrollments: { 7: { campaigns: [{ campaignId: 3, campaignName: "Example counties", sequenceStatus: "active" }], sequences: [] } } };

describe("the name column", () => {
  it("has a width of its own in the table, and cuts a long name short", () => {
    const out = html(COLUMN_REGISTRY.name.cell(person(), {}));
    expect(out).toContain("md:max-w-[230px]");
    expect(out).toMatch(/<div class="truncate [^"]*" title="Ada Example">Ada Example<\/div>/);
  });

  it("the marks are under the name, not beside it", () => {
    const out = html(COLUMN_REGISTRY.name.cell(person({ linkedinUrl: "https://linkedin.example/in/ada" }), inCampaign));
    const [name, marks] = out.split('title="Ada Example">Ada Example</div>');
    expect(name).not.toContain("Example counties");
    expect(marks).toMatch(/^<div class="mt-0\.5 flex [^"]*empty:hidden[^"]*">/);
    expect(marks).toContain("Open LinkedIn profile");
    expect(marks).toContain("In: Example counties");
  });

  it("with no marks the line under the name is empty, so it takes no room", () => {
    expect(html(COLUMN_REGISTRY.name.cell(person(), {}))).toMatch(/empty:hidden[^"]*"><\/div>/);
  });
});

describe("what a card on a phone leaves out", () => {
  const known = person({ title: "Director", company: "Example County", companyDomain: "county.example", phone: "555 0100", city: "Springfield", companyIndustry: "Government", companyEmployees: 0 });
  const score = { scoreCell: { score: 0, rating: "cold" } };

  it("only what is not known: a score or a headcount of 0 is known", () => {
    const left = (p: any, ctx: any) => COLUMN_KEYS.filter((k) => COLUMN_REGISTRY[k].empty?.(p, ctx));
    expect(left(known, score)).toEqual(["keywords"]); // no one's keywords reach the row
    expect([...left(person(), {})].sort()).toEqual(["company", "employees", "industries", "keywords", "links", "location", "phone", "title", "velocityScore"]);
  });

  it("the email line stays: that there is none is worth knowing", () => {
    expect(COLUMN_REGISTRY.emails.empty).toBeUndefined();
    expect(html(COLUMN_REGISTRY.emails.cell(person(), {}))).toContain("—");
  });

  it("a part of a place, a company's page or its industry is enough", () => {
    expect(COLUMN_REGISTRY.location.empty!(person({ country: "United States" }), {})).toBe(false);
    expect(COLUMN_REGISTRY.links.empty!(person({ linkedinUrl: "https://linkedin.example/in/ada" }), {})).toBe(false);
    expect(COLUMN_REGISTRY.industries.empty!(person({ industry: "Education" }), {})).toBe(false);
  });
});
