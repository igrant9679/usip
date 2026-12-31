/**
 * A mailbox's hourly limit says what sending does (2026-12-31).
 *
 * Every mailbox carries an hourly number, 6 unless somebody typed another, and
 * sending goes by it only once somebody chose it. The Mailboxes page showed the
 * number either way: 30 mailboxes read "6" and had no hourly limit. And a number
 * typed in the setup and left without Complete, or given in an imported file,
 * was kept, shown and ignored.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any }));
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { assertSendAllowed } from "./sendLimits";
import { hourlyLimitOf, hourlyLimitText } from "@shared/mailboxLimits";
import { parseMailboxCsv } from "../client/src/lib/mailboxCsv";
import { OPT_OUT_EXAMPLE, optOutTurnedOn } from "../client/src/lib/optOutExample";

const read = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");
const between = (s: string, a: string, b: string) => { const i = s.indexOf(a); expect(i, a).toBeGreaterThan(-1); const j = s.indexOf(b, i); expect(j, b).toBeGreaterThan(i); return s.slice(i, j); };
const WS = 2, ADMIN = 20;
const box = () => (h.db.rowsOf("sending_accounts") as any[]).find((r) => r.id === 5);
const caller = () => appRouter.createCaller({
  user: h.db.rowsOf("users")[0],
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) }, socket: { remoteAddress: "127.0.0.1" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  h.db.rowsOf("workspaces").push({ id: WS, name: "Demo", slug: "demo", ownerUserId: ADMIN, archivedAt: null, plan: "trial" });
  h.db.rowsOf("users").push({ id: ADMIN, openId: "local:20", name: "Sam Chen", email: "sam@example.com", loginMethod: "password", role: "user", sessionVersion: 0, mfaTotpEnabledAt: null, createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() });
  h.db.rowsOf("workspace_members").push({ id: 1, workspaceId: WS, userId: ADMIN, role: "admin", deactivatedAt: null, lastActiveAt: new Date(), createdAt: new Date() });
  h.db.rowsOf("sending_accounts").push({ id: 5, workspaceId: WS, provider: "generic_smtp", fromEmail: "alex@example.com", dailySendLimit: 500, hourlySendLimit: 6, sendingLimitsCompleted: false, enabled: true });
});
/** Eight emails from the mailbox in the last quarter of an hour. */
const eightSent = () => { for (let i = 0; i < 8; i++) h.db.rowsOf("email_log").push({ id: i + 1, workspaceId: WS, sendingAccountId: 5, status: "sent", sentAt: new Date(Date.now() - 900_000) }); };

describe("the hourly limit", () => {
  it("is the number somebody chose, and none until then", () => {
    expect(hourlyLimitOf({ hourlySendLimit: 6, sendingLimitsCompleted: false })).toBeNull();
    expect(hourlyLimitOf({ hourlySendLimit: 6, sendingLimitsCompleted: true })).toBe(6);
    expect(hourlyLimitOf({ hourlySendLimit: 0, sendingLimitsCompleted: true })).toBeNull();
    expect([{ hourlySendLimit: 6 }, { hourlySendLimit: 6, sendingLimitsCompleted: true }, { hourlySendLimit: 0, sendingLimitsCompleted: true }].map(hourlyLimitText)).toEqual(["Not set", "6", "No limit"]);
  });

  it("holds a mailbox back as soon as a number is saved, however it was saved", async () => {
    eightSent();
    await expect(assertSendAllowed(WS, 5)).resolves.toBeUndefined();
    await caller().sendingAccounts.update({ id: 5, hourlySendLimit: 7 });
    expect(box()).toMatchObject({ hourlySendLimit: 7, sendingLimitsCompleted: true, dailySendLimit: 500 });
    await expect(assertSendAllowed(WS, 5)).rejects.toThrow("hit its hourly limit (8/7)");
    await caller().sendingAccounts.update({ id: 5, hourlySendLimit: 0 });
    await expect(assertSendAllowed(WS, 5)).resolves.toBeUndefined();
  });

  it("isn't switched on by saving something else", async () => {
    await caller().sendingAccounts.update({ id: 5, dailySendLimit: 80 });
    expect(box()).toMatchObject({ dailySendLimit: 80, hourlySendLimit: 6, sendingLimitsCompleted: false });
  });

  it("comes in with a file that names one, and not with one that doesn't", async () => {
    await caller().sendingAccounts.bulkCreateSmtp({ rows: [{ fromEmail: "a@example.com", hourlySendLimit: 9 }, { fromEmail: "b@example.com" }] });
    const got = (h.db.rowsOf("sending_accounts") as any[]).filter((r) => r.id !== 5).map((r) => [r.fromEmail, r.hourlySendLimit, r.sendingLimitsCompleted]);
    expect(got).toEqual([["a@example.com", 9, true], ["b@example.com", 6, false]]);
  });

  it("is read by one rule on the page and on both ways of sending", () => {
    expect(between(read("server/sendLimits.ts"), "export async function assertSendAllowed", "hit its hourly limit")).toContain("const hourly = hourlyLimitOf(acct);");
    expect(between(read("server/emailDelivery.ts"), "3b. ", "hourlyBlocked++")).toContain("const limit = hourlyLimitOf(cand.a);");
    const table = read("client/src/components/usip/settings/MailboxesSection.tsx");
    // Nothing ever found an alias, so nothing counts or refreshes them.
    for (const f of ["client/src/components/usip/settings/MailboxesSection.tsx", "client/src/components/usip/settings/GuidedMailboxSetup.tsx", "server/routers/sendingAccounts.ts", "server/seedHelpContent.ts"]) expect(read(f), f).not.toMatch(/refresh ?aliases|email alias\{/i);
    expect(table).toContain('{a.fromName && <div className="truncate text-xs text-muted-foreground">{a.fromName}</div>}');
    expect(table).toContain("hourlyLimitText(a)");
    expect(table).not.toMatch(/a\.hourlySendLimit|orwarding/);
    expect(table).toContain('colSpan={9}');
    const heads = table.match(/\{\[("Mailbox"[^\]]*)\]\.map/)![1].split(",");
    expect(heads).toHaveLength(9);
  });

  it("typed in the setup and left behind applies too, and looking changes nothing", () => {
    const step = between(read("client/src/components/usip/settings/GuidedMailboxSetup.tsx"), "function LimitsStep(", "\n  return (\n");
    expect(step).toContain("if (v.dailySendLimit !== (acct.dailySendLimit ?? 50)) patch.dailySendLimit = v.dailySendLimit;");
    expect(step).toContain("if (v.hourlySendLimit !== (acct.hourlySendLimit ?? 6)) Object.assign(patch, { hourlySendLimit: v.hourlySendLimit, sendingLimitsCompleted: true });");
    expect(step).toContain("if (Object.keys(patch).length) void save(patch);");
    expect(step).toContain("hourlySendLimit: Math.min(1000, Number(hourly) || 0),");
  });
});

describe("a file of mailboxes", () => {
  it("keeps a password with a comma or a quote, and reads a file with semicolons", () => {
    const head = "Email Address,First Name,Last Name,SMTP Host,SMTP Port,SMTP Password,Daily Limit,Hourly Limit";
    const { rows, skipped } = parseMailboxCsv(`${head}\r\nAlex@Example.com,Alex,Rivera,smtp.example.com,587,"a,b""c",50,6\r\nnot an address,,,,,,,\r\n`);
    expect(rows).toEqual([expect.objectContaining({ fromEmail: "alex@example.com", fromName: "Alex Rivera", smtpHost: "smtp.example.com", smtpPort: 587, smtpPassword: 'a,b"c', dailySendLimit: 50, hourlySendLimit: 6 })]);
    expect(skipped).toBe(1);
    expect(parseMailboxCsv("Email;SMTP Host;Hourly\nsam@example.com;smtp.example.com;\n").rows[0]).toMatchObject({ fromEmail: "sam@example.com", smtpHost: "smtp.example.com", hourlySendLimit: undefined });
  });
  it("still reads the sample, and says what is wrong with a file it can't", () => {
    expect(parseMailboxCsv(read("client/public/mailbox-import-sample.csv")).rows).toHaveLength(2);
    expect(parseMailboxCsv("Email Address\n").error).toMatch(/header row and at least one/);
    expect(parseMailboxCsv("Name,Host\nAlex,x\n").error).toMatch(/No email column/);
    expect(parseMailboxCsv("Email\n" + Array.from({ length: 101 }, (_, i) => `m${i}@example.com`).join("\n")).error).toMatch(/101 accounts/);
  });
});

describe("the opt-out line", () => {
  it("has words from the moment it is switched on, in both places", () => {
    expect(optOutTurnedOn("  ")).toBe(OPT_OUT_EXAMPLE);
    expect(optOutTurnedOn("Stop <%here%>.")).toBe("Stop <%here%>.");
    expect(read("client/src/components/usip/settings/GuidedMailboxSetup.tsx")).toContain("const m = v ? optOutTurnedOn(msg) : msg; setEnabled(v); setMsg(m); commit(v, m);");
    expect(read("client/src/pages/usip/SettingsHub.tsx")).toContain("setOptOut({ enabled: v, message: v ? optOutTurnedOn(optOut.message) : optOut.message })");
    for (const f of ["components/usip/settings/GuidedMailboxSetup.tsx", "pages/usip/SettingsHub.tsx"]) expect(read(`client/src/${f}`), f).toContain('"Nothing is added while this is empty. "');
  });
});

describe("the mailbox setup", () => {
  it("covers the window, with its hints on top", () => {
    const w = read("client/src/components/usip/settings/GuidedMailboxSetup.tsx");
    const shell = between(w, "return createPortal(\n", 'aria-label="Guided mailbox setup"');
    expect(shell).toContain('className="fixed inset-0 z-[90]');
    expect(w).toContain("    </TooltipProvider>,\n    document.body,\n  );");
    expect(between(w, "function InfoTip(", "\n}\n")).toContain('className="z-[110] ');
  });
});

describe("a page inside Settings", () => {
  it("lays its columns out by the room it has, not by the window", () => {
    const hub = read("client/src/pages/usip/SettingsHub.tsx");
    expect(between(hub, "function Embedded(", "\n}\n")).toContain('<div className="@container/page flex-1 min-h-0 flex flex-col">{children}</div>');
    // Beside two menus at 1024 px a page has about 530: three columns were 144 wide.
    for (const f of ["BrandVoice", "Deliverability", "LeadScoring", "LinkedInLimits"]) {
      const src = read(`client/src/pages/usip/${f}.tsx`);
      expect(src, f).toMatch(/@[23]xl\/page:grid-cols-[34]/);
      expect(src, f).not.toMatch(/\b(lg|xl):(grid-cols|col-span)-/);
    }
  });
  it("a mailbox added under Sending accounts starts at the recommended 50 a day", () => {
    const src = read("client/src/pages/usip/SendingAccounts.tsx");
    expect(src).toContain('  dailySendLimit: "50",\n');
    expect(src).toContain("parseInt(form.dailySendLimit) || 50,");
  });
});

describe("an address with no page", () => {
  it("keeps somebody signed in inside the app", () => {
    const app = read("client/src/App.tsx");
    expect(between(app, "function UnknownAddress() {", "\n}\n")).toContain("return user ? <AuthGate><UnknownPage /></AuthGate> : <NotFound />;");
    expect(app).toContain("<Route><UnknownAddress /></Route>");
    const page = read("client/src/pages/usip/UnknownPage.tsx");
    expect(page).toContain('<Shell title="Page not found">');
    expect(page).toContain("onClick={openCommandPalette}");
    expect(read("client/src/pages/NotFound.tsx")).not.toMatch(/(slate|blue|red)-\d/);
  });
});
