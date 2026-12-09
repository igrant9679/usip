/**
 * Rough edges, batch 2 (review 2026-12-09): the words members read.
 *
 *  12 · No internal name reaches the screen: "ARE" (the code's name for the
 *       Revenue Engine), the raw signal `meeting_booked`, the error code
 *       `reoon_key_missing`, "(stub)".
 *  13 · One name per thing: a deal is a deal (not "opportunity" on one button
 *       and "deal" beside it), a person is a person, and a page's tab title
 *       and its heading say the same.
 *  14 · No option that leads nowhere: the campaign wizard offers only the
 *       channels the engine sends, and the CRM card that pointed to a page
 *       with no CRM on it is gone (pinned in teamWorkspaceAccess.test.ts).
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8").replace(/\r\n/g, "\n");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

/** Source with comments removed: block, JSX and line comments (not "://"). */
function code(src: string): string {
  return src
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

describe("no internal names on screen (12)", () => {
  it('no client string or JSX text says "ARE"', () => {
    const hits: string[] = [];
    for (const file of walk(join(ROOT, "client", "src"))) {
      const lines = code(readFileSync(file, "utf8")).split("\n");
      lines.forEach((line, i) => {
        if (/^\s*import\b/.test(line) || /\bfrom\s+["']/.test(line)) return;
        if (/(^|[^A-Za-z0-9_./-])ARE(?![A-Za-z0-9_])/.test(line)) hits.push(`${relative(ROOT, file)}:${i + 1}: ${line.trim().slice(0, 120)}`);
      });
    }
    expect(hits).toEqual([]);
  });

  it("the guard above does find one (it is not blind)", () => {
    const probe = code('const a = 1; // ARE in a comment\n<p>Open ARE hub</p>\n/* ARE */');
    expect(probe.split("\n").filter((l) => /(^|[^A-Za-z0-9_./-])ARE(?![A-Za-z0-9_])/.test(l))).toEqual(["<p>Open ARE hub</p>"]);
  });

  it("the Revenue Engine's pages, nav and messages use its name", () => {
    expect(read("client/src/components/usip/are/AreSubNav.tsx")).toContain('{ href: "/are/settings", label: "Settings",');
    expect(read("client/src/lib/toolRegistry.ts")).toContain('{ href: "/are/settings", label: "Revenue Engine settings",');
    const settings = read("client/src/pages/usip/ARESettings.tsx");
    expect(settings).toContain('title="Revenue Engine settings" pageKey="are-settings"');
    expect(settings).toContain('toast.success("Revenue Engine settings saved");');
    const inbox = read("client/src/pages/usip/Inbox.tsx");
    expect(inbox).toContain('are_event:        { label: "Revenue Engine", icon: Bot,');
    expect(inbox).toContain('f === "are_event" ? "Revenue Engine" :');
    expect(read("client/src/pages/usip/WorkflowsV2.tsx")).toContain("Open the Revenue Engine</Link>");
  });

  it("no raw signal, error code or (stub) in what members read", () => {
    const detail = read("client/src/pages/usip/ARECampaignDetail.tsx");
    expect(detail).not.toMatch(/<code[^>]*>meeting_booked<\/code>/);
    expect(detail).toContain("Active: the next meeting a prospect books will create a discovery-stage deal in the pipeline.");
    expect(code(read("client/src/components/usip/settings/ReoonVerifierCard.tsx"))).not.toContain("reoon_key_missing");
    const registry = code(read("client/src/components/usip/settings/ProspectSourceRegistryCard.tsx"));
    expect(registry).not.toContain("(stub)");
    expect(registry).toContain('!s.implemented ? "not available yet"');
  });
});

describe("one name per thing (13)", () => {
  it("a deal is a deal on the Pipeline, its dialog and its page", () => {
    const pipeline = code(read("client/src/pages/usip/Pipeline.tsx"));
    expect(pipeline).not.toContain("New opportunity");
    expect(pipeline).toContain('<Plus className="size-4" /> New deal</Button>');
    expect(read("client/src/components/usip/NewOpportunityDialog.tsx")).toContain('      title="New deal"\n');
    const detail = read("client/src/pages/usip/OpportunityDetail.tsx");
    expect(detail).not.toContain('<Shell title="Opportunity">');
    expect(detail.match(/<Shell title="Deal">/g)?.length).toBe(3);
  });

  it("a person is a person, with the shared not-found state", () => {
    const src = read("client/src/pages/usip/ProspectDetail.tsx");
    expect(src).not.toContain('<Shell title="Prospect">');
    expect(src).not.toContain("Prospect not found.");
    expect(src).toContain('<Shell title="Person"><NotFoundState what="person" backHref="/v2/people" backLabel="Back to People" /></Shell>');
  });

  for (const [file, title] of [
    ["client/src/pages/usip/Products.tsx", "Product catalog"],
    ["client/src/pages/usip/LeadScoring.tsx", "Lead scoring"],
    ["client/src/pages/usip/QBRs.tsx", "QBRs"],
  ] as const) {
    it(`${file.split("/").pop()}: the tab title and the heading say "${title}"`, () => {
      const src = read(file);
      const shell = src.match(/<Shell title="([^"]+)">\s*<PageHeader title="([^"]+)"/);
      expect(shell, file).not.toBeNull();
      expect([shell![1], shell![2]]).toEqual([title, title]);
    });
  }
});

describe("no option that leads nowhere (14)", () => {
  it("the campaign wizard offers only channels the engine sends, by their names", () => {
    const src = read("client/src/pages/usip/ARECampaigns.tsx");
    expect(code(src)).not.toContain("(unavailable)");
    expect(src).toContain("{WIZARD_CHANNELS.filter((ch) => isSendableChannel(ch)).map((ch) => (");
    expect(src).toContain('const CHANNEL_LABEL: Record<(typeof WIZARD_CHANNELS)[number], string> = { email: "Email", linkedin: "LinkedIn", sms: "SMS", voice: "Phone" };');
    expect(src).toContain('<span className="text-xs text-foreground">{CHANNEL_LABEL[ch]}</span>');
    expect(src).not.toMatch(/capitalize">\s*\{ch\}/);
    // The note under them still says why there is no SMS or phone.
    expect(src).toContain("The engine sends email and LinkedIn. SMS and phone cannot be sent");
  });
});
