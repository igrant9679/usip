/**
 * A page header's buttons stay on the screen (2026-12-30).
 *
 * From lg up the header row could not wrap and its buttons could not shrink,
 * so what didn't fit ran off the right edge. Live at 1024 wide: Connect
 * Account was 1,100 px out of view behind five set-up buttons, a campaign's
 * Clone, Archive and Delete 490 px, and Suppressions and Lead scoring lost the
 * end of their last button. The row's own rule is in onePageHeader.test.ts;
 * here, that no page puts its buttons back in a box that can't wrap.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".tsx") ? [join(dir, e.name)] : []);

/** What a page puts inside its header: the source between <PageHeader …> and </PageHeader>. */
function headerBodies(src: string): string[] {
  const out: string[] = [];
  for (const m of Array.from(src.matchAll(/<(PageHeader|ListPageHeader|PageTitleRow)\b/g))) {
    let i = m.index!, depth = 0, quoted = false;
    for (; i < src.length; i++) {
      const c = src[i];
      if (quoted) { if (c === '"') quoted = false; continue; }
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === '"' && depth === 0) quoted = true;
      else if (c === ">" && depth === 0) break;
    }
    if (src[i - 1] === "/") continue;
    const end = src.indexOf(`</${m[1]}>`, i);
    if (end > 0) out.push(src.slice(i + 1, end));
  }
  return out;
}

/** The boxes in a header that hold three or more buttons and can't wrap. */
function stuckRows(body: string): string[] {
  const out: string[] = [];
  for (const m of Array.from(body.matchAll(/<div className="([^"]*)"/g))) {
    const cls = m[1].split(/\s+/);
    if (!cls.includes("flex") || cls.includes("flex-wrap") || cls.includes("flex-col")) continue;
    // To the div's own closing tag.
    let depth = 0, end = body.length;
    for (const t of Array.from(body.slice(m.index!).matchAll(/<div\b[^>]*?(\/)?>|<\/div>/g))) {
      if (t[0] === "</div>") depth--; else if (!t[1]) depth++;
      if (depth === 0) { end = m.index! + t.index!; break; }
    }
    if ((body.slice(m.index!, end).match(/<Button\b/g) ?? []).length >= 3) out.push(m[1]);
  }
  return out;
}

describe("the guard itself", () => {
  const page = (cls: string, n: number) => `<PageHeader title="X" onOpen={() => a > b}>\n<div className="${cls}">${"<Button>b</Button>".repeat(n)}</div>\n</PageHeader>`;
  it("finds three buttons in a row that can't wrap, and nothing else", () => {
    expect(headerBodies(page("flex gap-2", 3)).flatMap(stuckRows)).toEqual(["flex gap-2"]);
    expect(headerBodies(page("flex flex-wrap gap-2", 3)).flatMap(stuckRows)).toEqual([]);
    expect(headerBodies(page("flex gap-2", 2)).flatMap(stuckRows)).toEqual([]);
    expect(headerBodies('<PageHeader title="X" />')).toEqual([]);
  });
});

describe("every page's header", () => {
  const files = walk(join(ROOT, "client/src"));
  it("is read: dozens of pages put something in one", () => {
    expect(files.filter((f) => headerBodies(readFileSync(f, "utf8")).length > 0).length).toBeGreaterThan(30);
  });

  it("has no box of three or more buttons that can't wrap", () => {
    const offenders = files
      .map((f) => [f.slice(ROOT.length + 1).replace(/\\/g, "/"), headerBodies(readFileSync(f, "utf8").replace(/\r\n/g, "\n")).flatMap(stuckRows)] as const)
      .filter(([f, rows]) => rows.length > 0);
    expect(offenders).toEqual([]);
  });
});

describe("Connected Accounts", () => {
  const page = read("client/src/pages/usip/ConnectedAccounts.tsx");
  const start = page.indexOf('<HeaderActions keep={1} desktopKeep={1} label="More account actions" pinned={');
  const body = page.slice(start, page.indexOf("</HeaderActions>", start));
  const pinned = body.slice(0, body.indexOf("        }>\n"));
  const rest = body.slice(pinned.length);

  it("Connect Account is the pinned button, never folded away", () => {
    expect(start).toBeGreaterThan(-1);
    expect(pinned).toContain("onClick={() => setConnectOpen(true)}");
    expect(pinned).toContain("Connect Account");
    expect(rest).not.toContain("setConnectOpen");
  });

  it("the one-time set-up buttons fold into More, for admins only, as the server allows", () => {
    const admin = rest.slice(rest.indexOf("{isAdmin && ("));
    const before = rest.slice(0, rest.indexOf("{isAdmin && ("));
    expect(before).toContain("Refresh");
    const router = read("server/routers/unipile.ts");
    for (const name of ["registerMailWebhook", "registerCalendarWebhook", "registerEmailTrackingWebhook", "registerMessagingWebhook", "registerUsersWebhook"]) {
      expect(admin, name).toContain(`onClick={() => ${name}.mutate({ origin: window.location.origin })}`);
      expect(before, name).not.toContain(name);
      expect(router, name).toContain(`  ${name}: adminWsProcedure`);
    }
    expect(page).toContain("const isAdmin = isAdminRole(useWorkspace().current?.role);");
  });
});
