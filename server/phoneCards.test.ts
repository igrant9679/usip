/**
 * Mailboxes, customers and a list's people on a phone (2027-01-01).
 *
 * At 375 wide the mailboxes table showed the address and nothing else: limits,
 * deliverability, the warm-up switch and "See details" were past the right
 * edge. A customer's renewal and its Delete were too, and so was everything
 * about a person on a list but the name. On a phone they are cards now, made
 * from the same parts as the table's row.
 */
import { createElement } from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ phone: true, role: "admin", data: {} as Record<string, any> }));
vi.mock("@/hooks/useMobile", () => ({ useIsMobile: () => h.phone }));
vi.mock("@/lib/trpc", () => {
  const leaf = (path: string): any => new Proxy({}, { get: (_t, k: string) =>
    k === "useQuery" ? () => ({ data: h.data[path], isLoading: false, isFetched: true, error: null, refetch: () => {} })
      : k === "useMutation" ? () => ({ mutate: () => {}, isPending: false }) : leaf(`${path}.${k}`) });
  return { trpc: new Proxy({}, { get: (_t, ns: string) => (ns === "useUtils" ? () => leaf("utils") : leaf(ns)) }) };
});
vi.mock("wouter", () => ({ Link: ({ href, children }: any) => createElement("a", { href }, children), useLocation: () => ["/x", () => {}], useParams: () => ({ id: "7" }), useSearch: () => "" }));
vi.mock("@/components/usip/Shell", () => ({
  Shell: ({ children }: any) => createElement("main", null, children), PageHeader: () => null, SubNav: () => null, StatCard: () => null, TableSkeleton: () => null, QueryError: () => null,
  EmptyState: ({ title }: any) => createElement("p", null, title), useAccentColor: () => "#14b89a",
}));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ current: { id: 1, role: h.role, name: "Lender Media" } }) }));
vi.mock("@/components/usip/people/LinkedInEnrichment", () => ({ LinkedInUpdateIndicator: () => null, useEnrichJob: () => ({ start: () => {}, running: false }) }));
vi.mock("@/contexts/ThemeContext", () => ({ useTheme: () => ({ theme: "light" }) }));
vi.mock("@/components/usip/RecordDrawer", () => ({ RecordDrawer: () => null }));

import { TooltipProvider } from "../client/src/components/ui/tooltip";
import { MailboxesSection } from "../client/src/components/usip/settings/MailboxesSection";
import Customers from "../client/src/pages/usip/Customers";
import ListDetail from "../client/src/pages/usip/ListDetail";

const read = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");
const show = (page: any) => renderToStaticMarkup(createElement(TooltipProvider, null, createElement(page)));
/** The cards of one list, as plain text. */
const cards = (html: string, label: string) => {
  const list = html.split(`<ul aria-label="${label}"`)[1] ?? html.split(new RegExp(`<ul[^>]*aria-label="${label}"`))[1];
  expect(list, label).toBeDefined();
  return list.split("</ul>")[0].split(/<li(?=[ >])/).slice(1);
};
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/^[^>]*>/, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

beforeEach(() => {
  h.phone = true; h.role = "admin"; h.data = {
    "sendingAccounts.list": [
      { id: 1, fromEmail: "pat@lender.example", fromName: "Pat of Lender", provider: "smtp", isDefault: true, sentToday: 3, dailySendLimit: 50, hourlySendLimit: 20, sendingLimitsCompleted: true, warmupStatus: "not_started", lastTestedAt: null },
      { id: 2, fromEmail: "team@lender.example", fromName: null, provider: "smtp", sentToday: 0, dailySendLimit: 50, hourlySendLimit: 6, sendingLimitsCompleted: false, warmupStatus: "not_started", lastTestedAt: new Date().toISOString() },
    ],
    "cs.search": { rows: [{ id: 4, healthTier: "at_risk", healthScore: 42, arr: "120000", contractEnd: "2030-02-19T00:00:00Z", account: { name: "Example County Schools" } }], total: 1 },
    "recordLists.get": { id: 7, name: "County people", kind: "people", entity: "people" },
    "recordLists.members": { rows: [{ memberId: 9, recordType: "prospect", recordId: 31, addedAt: new Date(), record: { firstName: "Bo", lastName: "Short", title: "Superintendent", company: "Example County Schools", email: "bo@county.example", city: "Springfield", state: "Illinois" } }], total: 1 },
  };
});

describe("the mailboxes", () => {
  it("say everything the table says, in a card each", () => {
    const html = show(MailboxesSection);
    expect(html).not.toContain("<table");
    const [first, second] = cards(html, "Mailboxes");
    expect(words(first)).toMatch(/pat@lender\.example Default .*Pat of Lender .*Daily limit 3 \/ 50 Hourly limit 20 Deliverability .+ Warmup Start warm up Setup .*See details/);
    for (const c of [first, second]) { expect(c).toContain('role="switch"'); expect(c).toMatch(/aria-label="Actions for (pat|team)@lender\.example"/); }
    // No limit in force is said, and setting one is a press away; a test that never ran takes no line.
    expect(second).toContain('aria-label="Set an hourly limit for team@lender.example"');
    expect(words(first)).not.toContain("Last synced");
    expect(words(second)).toContain("Last synced");
  });
  it("stay a table on a computer", () => {
    h.phone = false;
    const html = show(MailboxesSection);
    expect(html).not.toContain('<ul aria-label="Mailboxes"');
    expect(html.match(/<tr /g)!.length).toBeGreaterThanOrEqual(2);
    expect(html).toContain("sticky right-0");
  });
});

describe("the customers", () => {
  it("are cards with their health in words, a way to sort them, and Delete for a manager", () => {
    const html = show(Customers);
    const [c] = cards(html, "Customers");
    expect(words(c)).toMatch(/Example County Schools At risk .*Health 42 ARR \$120,000 Renewal /);
    expect(c).toContain("Delete customer");
    const sort = html.split('aria-label="Sort customers"')[1].split("</select>")[0];
    expect([...sort.matchAll(/value="(\w+)"/g)].map((m) => m[1])).toEqual(["health", "arr", "renewal", "name", "nps"]);
    h.role = "rep";
    expect(cards(show(Customers), "Customers")[0]).not.toContain("Delete customer");
  });
  it("say their health in words on a computer too", () => {
    h.phone = false;
    const html = show(Customers);
    expect(html).toContain("<table");
    expect(html).toContain("At risk");
    expect(html).not.toContain("at_risk");
  });
  it("one pressed opens below the cards, and the page goes there", () => {
    const src = read("client/src/pages/usip/Customers.tsx");
    expect(src).toContain('onOpen={(c: any) => { setSelected(c.id); detailBox.current?.scrollIntoView({ block: "start" }); }}');
    expect(src).toContain('<div ref={detailBox} className="scroll-mt-4 space-y-4">');
  });
});

describe("a list's people", () => {
  it("are cards with a tick box, what is known, and the button that takes them off", () => {
    const html = show(ListDetail);
    expect(html).not.toContain("<table");
    const all = cards(html, "People on this list");
    expect(all[0]).toContain("Select all on this page");
    expect(words(all[1])).toMatch(/Bo Short .*Title Superintendent Company Example County Schools Email bo@county\.example Location Springfield, Illinois/);
    expect(all[1]).toContain('aria-label="Remove from list"');
    expect(all[1]).toContain('role="checkbox"');
  });
  it("on a computer the button stays in reach, pinned to the right edge", () => {
    h.phone = false;
    const html = show(ListDetail);
    const cell = html.split('aria-label="Remove from list"')[0].split("<td").pop()!;
    expect(cell).toContain("sticky right-0");
    expect(cell).toContain("bg-background");
  });
});

describe("what scrolls or wraps", () => {
  it("a deal alert's words and buttons go under each other on a phone", () => {
    const src = read("client/src/pages/usip/PipelineAlerts.tsx");
    expect(src.match(/<div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">/g)).toHaveLength(2);
    expect(src.match(/<div className="-ml-2 flex flex-wrap gap-x-2 sm:ml-auto">/g)).toHaveLength(2);
    expect(src).not.toContain('<div className="ml-auto flex gap-2">');
  });
  it("the buttons for ticked rows: a list's, and a workspace's members'", () => {
    for (const f of ["ListDetail", "Team"]) {
      const bar = read(`client/src/pages/usip/${f}.tsx`).match(/<div className="([^"]+)" data-ticked-bar>/);
      expect(bar?.[1].split(" "), f).toContain("flex-wrap");
    }
    expect(read("client/src/pages/usip/Team.tsx")).toContain('<div className="flex flex-wrap items-center gap-1 sm:ml-auto">\n                <span className="text-xs text-muted-foreground mr-1">Change role to:</span>');
  });
  it("the key names stay while the workspaces scroll", () => {
    const src = read("client/src/components/usip/settings/KeySharingCard.tsx");
    expect(src).toContain('<th className="sticky left-0 z-[1] bg-card py-2 pr-3 font-medium">Key</th>');
    expect(src).toContain('<td className="sticky left-0 z-[1] bg-card py-2 pr-3 font-medium">{k.label}</td>');
  });
});
