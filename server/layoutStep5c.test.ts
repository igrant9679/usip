/**
 * Layout step 5 part 3 (2026-12-07): one record layout for a person and a
 * company — the facts in a column on the left, the activity in the centre,
 * the actions in the header.
 *
 *   - RecordLayout (DetailShell) is the one arrangement: a labelled facts
 *     column and a main column.
 *   - EntityDetailTabs opens on Activities when there is no Overview, puts
 *     a record's own lists after Files, keeps the open tab in the address,
 *     and shows a linked record's activity, notes and files with the page's
 *     own (a person's CRM contact, whose pages are retired).
 *   - Notes can be kept on a person: crmNotes takes "prospect", for this
 *     workspace's people only.
 *   - ProspectDetail and CompanyProfile both use it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return {
    db: null as any,
    /** Query results keyed "path:kind:id" — the record the read is about. */
    data: {} as Record<string, unknown>,
    roles: {} as Record<number, string>,
  };
});

vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("@/lib/trpc", () => {
  const noop: any = new Proxy(() => undefined, { get: () => noop, apply: () => undefined });
  const node = (path: string[]): any => new Proxy({}, {
    get(_t, key: string) {
      if (key === "useQuery") {
        return (input: any, opts?: { enabled?: boolean }) => {
          if (opts?.enabled === false) return { data: undefined, isLoading: false };
          const kind = input?.relatedType ?? input?.entityType;
          const id = input?.relatedId ?? input?.entityId;
          return { data: h.data[`${path.join(".")}:${kind}:${id}`] ?? h.data[path.join(".")], isLoading: false };
        };
      }
      if (key === "useMutation") return () => ({ mutate: () => {}, isPending: false });
      if (key === "useUtils") return () => noop;
      return node([...path, key]);
    },
  });
  return { trpc: node([]) };
});
vi.mock("@/components/usip/Shell", () => ({
  useAccentColor: () => "#123456",
  EmptyState: ({ title }: any) => createElement("div", { "data-empty": title }),
}));
vi.mock("@/components/usip/Common", () => ({ confirmAction: () => {} }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { RecordLayout } from "../client/src/components/usip/DetailShell";
import { EntityDetailTabs } from "../client/src/components/usip/EntityDetail";

const WS = 2, OTHER = 9;
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];

function caller(role = "rep") {
  h.roles[WS] = role;
  return appRouter.createCaller({
    user: { id: 1, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
}
async function refusal(p: Promise<unknown>) {
  try { await p; } catch (e: any) { return e; }
  throw new Error("expected a refusal");
}

beforeEach(() => {
  h.roles = { [WS]: "rep" };
  h.db = makeSqlFakeDb({ roles: h.roles, wsId: () => WS });
  h.data = {};
});

/** The trigger markup for one tab, and whether it is the open one. */
const trigger = (html: string, label: string) => {
  const at = html.indexOf(`>${label}</button>`) >= 0 ? html.lastIndexOf("<button", html.indexOf(`>${label}</button>`)) : html.lastIndexOf("<button", html.indexOf(label));
  return html.slice(at, html.indexOf("</button>", at));
};
const isOpen = (html: string, label: string) => trigger(html, label).includes('data-state="active"');

describe("RecordLayout — facts on the left, activity in the centre", () => {
  it("renders a labelled facts column and a main column, in that order", () => {
    const html = renderToStaticMarkup(createElement(RecordLayout, {
      factsLabel: "About Ada",
      facts: createElement("p", null, "FACTS"),
    }, createElement("p", null, "CENTRE")));
    expect(html).toContain("data-record-layout");
    expect(html).toContain('<aside aria-label="About Ada" data-record-facts');
    expect(html).toContain("data-record-main");
    expect(html.indexOf("FACTS")).toBeGreaterThan(html.indexOf("data-record-facts"));
    expect(html.indexOf("CENTRE")).toBeGreaterThan(html.indexOf("data-record-main"));
    expect(html.indexOf("data-record-main")).toBeGreaterThan(html.indexOf("FACTS"));
    // Two columns where the page has room for them, whatever the window; stacked (facts above) below that.
    expect(html).toContain("@3xl/page:grid-cols-[minmax(280px,340px)_minmax(0,1fr)]");
    expect(html).not.toMatch(/\b(md|lg|xl):/);
  });
});

describe("EntityDetailTabs on a record page", () => {
  const tabs = (props: Record<string, unknown>) => renderToStaticMarkup(createElement(EntityDetailTabs, { entityType: "prospect", entityId: 5, ...props } as any));

  it("without an Overview it opens on Activities and has no Overview tab", () => {
    const html = tabs({});
    expect(html).not.toContain(">Overview</button>");
    expect(isOpen(html, "Activities")).toBe(true);
    expect(isOpen(html, "Notes")).toBe(false);
  });

  it("with an Overview it opens there, as the lead and deal pages do", () => {
    const html = tabs({ overview: createElement("p", null, "OV") });
    expect(isOpen(html, "Overview")).toBe(true);
    expect(isOpen(html, "Activities")).toBe(false);
    expect(html).toContain("OV");
  });

  it("puts the record's own tabs after Files and opens the one in the address", () => {
    const more = [{ value: "deals", label: "Deals (2)", content: createElement("p", null, "DEALS") }];
    const html = tabs({ moreTabs: more, value: "deals" });
    expect(html.indexOf("Deals (2)")).toBeGreaterThan(html.indexOf(">Files"));
    expect(isOpen(html, "Deals (2)")).toBe(true);
    expect(html).toContain("DEALS");
  });

  it("a tab in the address that this record lacks opens Activities", () => {
    const html = tabs({ value: "campaigns" });
    expect(isOpen(html, "Activities")).toBe(true);
  });

  it("shows the linked contact's activity with the person's own, newest first", () => {
    h.data["activities.list:prospect:5"] = [{ id: 1, type: "call", subject: "OWN-OLD", occurredAt: "2026-11-01T10:00:00Z" }];
    h.data["activities.list:contact:31"] = [{ id: 2, type: "email", subject: "LINKED-NEW", occurredAt: "2026-12-01T10:00:00Z" }];
    const html = tabs({ also: { entityType: "contact", entityId: 31 } });
    expect(html).toContain("OWN-OLD");
    expect(html).toContain("LINKED-NEW");
    expect(html.indexOf("LINKED-NEW")).toBeLessThan(html.indexOf("OWN-OLD"));
  });

  it("without a linked record only the person's own activity shows", () => {
    h.data["activities.list:prospect:5"] = [{ id: 1, type: "call", subject: "OWN-ONLY", occurredAt: "2026-11-01T10:00:00Z" }];
    h.data["activities.list:contact:31"] = [{ id: 2, type: "email", subject: "NOT-LINKED", occurredAt: "2026-12-01T10:00:00Z" }];
    const html = tabs({});
    expect(html).toContain("OWN-ONLY");
    expect(html).not.toContain("NOT-LINKED");
  });
});

describe("notes on a person", () => {
  const person = (id: number, workspaceId = WS) => ({ id, workspaceId, firstName: `P${id}`, lastName: "Person", email: null, linkedContactId: null });

  it("a note can be kept on this workspace's person, and is listed there", async () => {
    rows("prospects").push(person(5));
    const r = await caller().crmNotes.create({ entityType: "prospect", entityId: 5, body: "Met at the expo" });
    expect(r.id).toBeGreaterThan(0);
    const listed = await caller().crmNotes.list({ entityType: "prospect", entityId: 5 });
    expect(listed.map((n: any) => n.body)).toEqual(["Met at the expo"]);
  });

  it("another workspace's person is refused", async () => {
    rows("prospects").push(person(6, OTHER));
    const e = await refusal(caller().crmNotes.create({ entityType: "prospect", entityId: 6, body: "x" }));
    expect(e.code).toBe("BAD_REQUEST");
    expect(rows("crm_notes")).toHaveLength(0);
  });
});

describe("the person and company pages use the record layout", () => {
  const person = read("client/src/pages/usip/ProspectDetail.tsx");
  const company = read("client/src/pages/usip/CompanyProfile.tsx");

  it("both draw DetailHeader above a RecordLayout with the CRM tabs in the centre", () => {
    for (const src of [person, company]) {
      expect(src).toContain('from "@/components/usip/DetailShell"');
      expect(src).toContain("<DetailHeader");
      expect(src).toContain("<RecordLayout");
      expect(src).toMatch(/<RecordLayout[\s\S]*<EntityDetailTabs[\s\S]*<\/RecordLayout>/);
      expect(src).not.toContain("<DetailBody");
    }
  });

  it("the person's tabs are their own records plus their CRM contact's, kept in ?tab=", () => {
    expect(person).toContain('entityType="prospect"');
    expect(person).toContain('also={p.contactId ? { entityType: "contact", entityId: p.contactId } : null}');
    expect(person).toContain('const PERSON_TABS = ["activities", "notes", "files", "tasks", "linkedin", "campaigns", "sources"] as const;');
    expect(person).toContain('useUrlState("tab", urlParam.oneOf(PERSON_TABS, "activities"))');
    expect(person).toContain('<RelatedTasks entityType="prospect" entityId={id} />');
    // Campaigns appears only for someone in a campaign.
    expect(person).toContain("...(campaigns.length > 0 ? [{");
  });

  it("the person's facts column holds contact, work, custom fields and the score", () => {
    const from = person.indexOf("facts={<>"), to = person.indexOf("</>}\n      >");
    expect(from).toBeGreaterThan(0);
    expect(to).toBeGreaterThan(from);
    const facts = person.slice(from, to);
    for (const e of ['<DetailSection title="Contact">', '<DetailSection title="Work">', "<CustomFieldsPanel", "<ProspectScoringPanel"]) expect(facts).toContain(e);
    expect(facts).not.toContain("<LinkedInEnrichmentFullPanel");
    expect(facts).not.toContain("<IntelligenceDossier");
    // The Company fact opens the company's record when there is one.
    expect(facts).toContain("<Link href={`/v2/companies/${accountId}`}");
    // A long address ends in an ellipsis instead of running past the column.
    expect(person).toContain('className={`inline-flex max-w-full min-w-0 items-center gap-1 hover:underline ${className ?? ""}`}');
  });

  it("the company's tabs are People, Deals, Tasks and Research after the CRM ones, kept in ?tab=", () => {
    expect(company).toContain('const COMPANY_TABS = ["activities", "notes", "files", "people", "deals", "tasks", "research"] as const;');
    expect(company).toContain('useUrlState("tab", urlParam.oneOf(COMPANY_TABS, "activities"))');
    for (const e of ['value: "people"', 'value: "deals"', 'value: "tasks"', 'value: "research"']) expect(company).toContain(e);
    expect(company).toContain('back={{ href: "/v2/companies", label: "Companies" }}');
    // The page's second Activity list read the same rows as the tab.
    expect(company).not.toContain("companies.activity.useQuery");
  });

  it("the company's facts column holds the details, customer health and custom fields", () => {
    const from = company.indexOf("facts={<>"), to = company.indexOf("</>}\n        >");
    expect(from).toBeGreaterThan(0);
    expect(to).toBeGreaterThan(from);
    const facts = company.slice(from, to);
    for (const e of ['<DetailSection title="Company details">', "<CustomerHealthCard", '<CustomFieldsPanel entityType="account"']) expect(facts).toContain(e);
    expect(facts).not.toContain("<AccountBriefPanel");
    expect(company).toContain('<div className="grid grid-cols-2 gap-3 text-[13px]">');
  });
});
