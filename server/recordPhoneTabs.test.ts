/**
 * Record pages at phone width, and the tab rows (owner, 2026-12-08: "do the
 * phone sweep on record pages too. Can you make the 'inner' buttons wider and
 * stand out so people know that they are part of the navigation?").
 *
 * Measured live at 375: six record pages scrolled sideways inside the app's
 * main area (88 to 622px).
 * - The shared record header (person, contact, company, account, lead) kept
 *   its actions at full width beside the name, so the name truncated to
 *   nothing; the actions take their own row on a phone now.
 * - A campaign's page body was 997px: a page's body is a column flex box, so
 *   a centred max-w-* mx-auto box sized itself to its widest line.
 * - A sequence's and a proposal's header buttons and tabs ran off the screen.
 * Tabs: the tinted pills with a dot read as filter chips; a tab is a 40px
 * button with a border, and the current one is filled in the palette colour.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");

describe("record pages fit a phone", () => {
  // Beside the name only where both have room: wrapping asks for 36rem of name first (recordPageRoom.test.ts).
  it("the record header puts its actions under the name on a phone", () => {
    const src = read("client/src/components/usip/DetailShell.tsx");
    expect(src).toContain('className="flex flex-wrap items-start gap-x-4 gap-y-3" data-detail-header-row=""');
    expect(src).toContain('{actions && <div className="flex items-center gap-2 flex-wrap">{actions}</div>}');
    expect(src).not.toContain("flex items-center gap-2 shrink-0 flex-wrap justify-end");
  });

  it("a centred page box fills the page body's width", () => {
    expect(read("client/src/components/PageTransition.tsx")).toContain('data-page-body=""');
    const css = read("client/src/index.css");
    const at = css.indexOf('[data-page-body] > .mx-auto[class*="max-w-"] {');
    expect(at).toBeGreaterThan(-1);
    expect(css.slice(at, at + 80)).toContain("width: 100%;");
  });

  it("a sequence's and a proposal's header actions wrap and their tabs scroll", () => {
    const seq = read("client/src/pages/usip/SequenceEditor.tsx");
    expect(seq).toContain('<div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 mb-1.5">');
    expect(seq).toContain('{...tablistProps("Sequence sections")} className="flex items-center gap-1 overflow-x-auto');
    const prop = read("client/src/pages/usip/ProposalDetail.tsx");
    expect(prop).toContain('<div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 md:px-6 py-4 border-b border-border shrink-0">');
    expect(prop).toContain('<TabsList className="max-w-full overflow-x-auto');
  });

  it("small record-page controls get the touch area", () => {
    expect(read("client/src/pages/usip/Tasks.tsx")).toContain('className="tap size-5 rounded-md border');
    // Cancel is in the row's menu since 2027-01-02, beside Snooze and Delete.
    expect(read("client/src/pages/usip/Tasks.tsx")).toContain("Cancel task</DropdownMenuItem>");
    expect(read("client/src/components/usip/TaskMenu.tsx")).toContain("className={`tap size-7 shrink-0 ${className}`}");
    expect(read("client/src/components/usip/CheckIn.tsx")).toContain('className="tap size-7 shrink-0"');
    expect(read("client/src/components/usip/home/ThisWeekView.tsx")).toContain('className="tap size-7 shrink-0"');
    expect(read("client/src/components/usip/DetailShell.tsx")).toContain('className="tap text-xs text-muted-foreground');
    expect(read("client/src/components/usip/CommunicationsSwitch.tsx")).toContain('className="tap font-semibold');
    expect(read("client/src/components/usip/Elsie.tsx")).toContain('aria-label="Dismiss" className="tap ');
    const camp = read("client/src/pages/usip/ARECampaignDetail.tsx");
    expect(camp.split('className="tap inline-flex h-3.5 w-3.5').length - 1).toBe(2);
    expect(camp).toContain('className="tap inline-flex size-4 shrink-0');
  });
});

describe("tabs look like navigation", () => {
  const shell = read("client/src/components/usip/Shell.tsx");
  const start = shell.indexOf("export function SubNavPill(");
  const pill = shell.slice(start, shell.indexOf("\n}\n", start));

  it("a tab is a full-size bordered button and the current one is filled", () => {
    expect(start).toBeGreaterThan(-1);
    expect(shell).toContain('export const SUB_NAV_TAB = "inline-flex shrink-0 items-center justify-center whitespace-nowrap h-10 px-5 min-w-[8.5rem] md:flex-1 md:max-w-[16rem] rounded-lg border text-sm');
    expect(pill).toContain('"bg-primary text-primary-foreground border-primary font-semibold shadow-sm"');
    expect(pill).toContain('"bg-card text-foreground/80 border-border font-medium');
    expect(pill).not.toContain("rounded-full"); // the dot is gone
  });

  it("both tab rows scroll sideways on a phone and open on the current tab", () => {
    expect(shell).toContain('export const SUB_NAV_ROW = "relative flex items-center gap-2 overflow-x-auto');
    const hub = read("client/src/components/usip/ModuleHub.tsx");
    expect(hub).toContain("const rowRef = useActiveTabInView<HTMLElement>();");
    expect(hub).toContain("className={cn(SUB_NAV_ROW, inHeader");
    expect(shell).toContain('<nav ref={rowRef} className={cn(SUB_NAV_ROW, "px-4 md:px-6 py-3.5 shrink-0")}');
    expect(shell).toContain("row.scrollLeft = Math.max(0, tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2);");
  });
});

describe("dark mode: text on an accent fill", () => {
  it("in-app accent fills take the palette's dark text in dark mode", () => {
    const files = ["client/src/components/usip/ListKit.tsx", "client/src/pages/usip/People.tsx", "client/src/pages/usip/InboxWorkspace.tsx", "client/src/pages/usip/ChatAgents.tsx", "client/src/pages/usip/DataEnrichment.tsx"];
    for (const f of files) {
      const lines = read(f).split("\n");
      lines.forEach((l, i) => {
        const near = lines.slice(i, i + 2).join(" ");
        if (/backgroundColor: (accent|ACCENT)\b/.test(near) && /(?<![\w:-])text-white(?![\w/-])/.test(l)) expect(l, `${f}:${i + 1}`).toContain("dark:text-primary-foreground");
      });
    }
    expect(read("client/src/pages/usip/InboxWorkspace.tsx")).toContain('"bg-black/15"');
  });
});

describe("Home's Pipeline view opens with the last 24 hours", () => {
  // Owner, 2026-12-08: "Can we add some items across the top of the screen
  // above the Sales Funnel? there a lot of blank space there."
  const src = read("client/src/pages/usip/Dashboard.tsx");
  const at = src.indexOf('data-home-glance=""');
  const strip = src.slice(at, src.indexOf("<UpdatedAgo at={dataUpdatedAt} />", at));

  it("the strip sits in the Refresh row, above the funnel, from the attention query", () => {
    expect(at).toBeGreaterThan(-1);
    expect(strip.length).toBeGreaterThan(200);
    expect(src.slice(at).indexOf("<UpdatedAgo at={dataUpdatedAt} />")).toBeLessThan(src.slice(at).indexOf("Sales funnel"));
    for (const k of ["emailsSent", "repliesReceived", "meetingsBooked", "prospectsDiscovered"]) expect(strip).toContain(`attention?.digest24h.${k}`);
    expect(src.split("trpc.attention.summary.useQuery()").length - 1).toBe(1); // no second request
  });

  it("each count opens its page, and what needs you opens Today", () => {
    for (const h of ['href: "/v2/emails"', 'href: "/v2/inbox"', 'href: "/v2/meetings"', 'href: "/v2/people"']) expect(strip).toContain(h);
    expect(strip).toContain("(attention?.totalNeedingYou ?? 0) > 0 && (");
    expect(strip).toContain('<Link href="/v2/home?view=today"');
  });
});

describe("the last two record-page overflows (live check of #129)", () => {
  it("the lifecycle stepper and a campaign's prospect actions wrap", () => {
    expect(read("client/src/components/usip/DetailShell.tsx")).toContain('<div className="inline-flex flex-wrap items-center gap-1" role="list" aria-label={`Lifecycle:');
    expect(read("client/src/pages/usip/ARECampaignDetail.tsx")).toContain('<div className="flex flex-wrap items-center gap-2" data-prospects-actions="">');
  });
});
