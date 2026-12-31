/**
 * What a walk through the live pages turned up (2026-12-31).
 *
 *   - a campaign step that hasn't gone yet reads the way its person will read
 *     it, on the Emails page and in the campaign's message preview
 *   - an email that hasn't gone isn't said to be "Sent", nor to have a mailbox
 *     nobody recorded
 *   - Renewals and QBRs read the companies of their customers, not every one
 *   - every page names itself in the browser's tab
 *   - a proposal that closes tomorrow says tomorrow
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, reads: [] as Array<{ keys: string[]; ids: number[] }> };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));

import { dateWord, mailboxToCome } from "@shared/emailActivity";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { expiryNotice } from "../client/src/lib/proposalExpiry";
import { appRouter } from "./routers";
import { applyMerge } from "./areEngine";
import { stepAsListed, stepAsRead, underCurrentName } from "./services/are/stepText";

const WS = 2, OTHER = 4;
const caller = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "a@lsi.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const rows = (t: string) => h.db.rowsOf(t) as any[];

beforeEach(() => {
  const fake = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS });
  h.reads = [];
  h.db = new Proxy(fake, {
    get(t: any, k) {
      if (k !== "select") return t[k];
      return (projection?: Record<string, unknown>) => {
        const b = t.select(projection);
        const then = b.then.bind(b);
        b.then = (res: any, rej: any) => then((got: any[]) => { h.reads.push({ keys: Object.keys(projection ?? got[0] ?? {}), ids: got.map((r) => r.id) }); res(got); }, rej);
        return b;
      };
    },
  });
});

describe("a step that hasn't gone yet, as its person will read it", () => {
  const TEXT = { subject: "Best of luck with {{company}}'s next chapter", body: "Hi {{first_name}},\n\nBook a time here: {{bookingLink}}\n\nBest,\n{{senderName}}" };
  beforeEach(() => {
    rows("are_campaigns").push({ id: 3, workspaceId: WS, name: "Autumn" });
    rows("prospect_queue").push(
      { id: 5, workspaceId: WS, email: "kim@hill.example", firstName: "KIMM", lastName: "Lane", companyName: "Hill Foundation", title: "Director", personProspectId: 70 },
      { id: 6, workspaceId: WS, email: "sam@lake.example", firstName: "Sam", lastName: "Reed", companyName: "<UNKNOWN>", title: null, personProspectId: 71 },
    );
    rows("prospects").push({ id: 70, workspaceId: WS, firstName: "Kim", lastName: "Lane" }, { id: 71, workspaceId: OTHER, firstName: "Theirs", lastName: "Name" });
    for (const [id, who] of [[1, 5], [2, 6]]) rows("are_execution_queue").push({
      id, workspaceId: WS, campaignId: 3, prospectQueueId: who, channel: "email", status: "scheduled", stepIndex: 0, openCount: 0,
      scheduledAt: new Date(Date.UTC(2027, 0, id)), executedAt: null, openedAt: null, failureReason: null, sendingAccountId: null, messageContent: TEXT,
    });
  });

  it("in the Emails list: the company, and the name People holds now; nobody else's name, no company made up", async () => {
    const { rows: got } = await caller().emailActivity.list({ direction: "outbound", source: "campaign", status: "scheduled", limit: 10, offset: 0 } as any);
    const by = Object.fromEntries(got.map((r) => [r.id, r]));
    expect(by[1].subject).toBe("Best of luck with Hill Foundation's next chapter");
    expect(by[1].preview).toContain("Hi Kim,");
    // The other workspace's person is not this one's, and "<UNKNOWN>" is no company.
    expect(by[2].preview).toContain("Hi Sam,");
    expect(by[2].subject).toBe("Best of luck with your company's next chapter");
  });

  it("in the side panel, with the same words", async () => {
    const got = await caller().emailActivity.get({ kind: "queued", id: 1 }) as any;
    expect(got.subject).toBe("Best of luck with Hill Foundation's next chapter");
    expect(got.body).toContain("Hi Kim,");
    expect(got.body).toContain("Book a time here: [booking link]");
    expect(got.body).toContain("Best,\n[sender's name]");
  });

  it("in the campaign's preview, signed by the mailbox that is next", async () => {
    rows("sending_accounts").push({ id: 8, workspaceId: WS, name: "Box", fromName: "Pat Hill", fromEmail: "pat@lsi.example", enabled: true, connectionStatus: "connected", dailySendLimit: 50, createdAt: new Date(0) });
    const got = await caller().are.execution.getMessage({ executionQueueId: 1 });
    expect(got.subject).toBe("Best of luck with Hill Foundation's next chapter");
    expect(got.body).toContain("Hi Kim,");
    expect(got.body).toContain("Best,\nPat Hill");
  });

  it("in the campaign's list of signals: the subject alone, filled; a signal without an email has none", async () => {
    rows("are_signal_log").push(
      { id: 1, workspaceId: WS, campaignId: 3, prospectQueueId: 5, executionQueueId: 1, signalType: "email_open", processedAt: new Date(Date.UTC(2027, 0, 9)) },
      { id: 2, workspaceId: WS, campaignId: 3, prospectQueueId: 6, executionQueueId: null, signalType: "email_reply", processedAt: new Date(Date.UTC(2027, 0, 8)) },
    );
    const got = await caller().are.execution.getSignalLog({ campaignId: 3 });
    expect(got.map((s) => [s.id, s.firstName, s.messageContent])).toEqual([
      [1, "KIMM", { subject: "Best of luck with Hill Foundation's next chapter" }],
      [2, "Sam", null],
    ]);
    expect(Object.keys(got[0]).filter((k) => /^(reader|now)/.test(k))).toEqual([]);
  });

  it("showing one makes no booking link", async () => {
    await caller().emailActivity.get({ kind: "queued", id: 1 });
    expect(rows("booking_links")).toHaveLength(0);
  });

  it("is the engine's own filling, but for the link and who signs", () => {
    const p = { firstName: "Kim", lastName: "Lane", companyName: "Hill", title: "Director" };
    const text = "{{firstName}} {{last_name}}, {{title}} at {{company}} {{nothing}}";
    expect(stepAsRead(text, p)).toBe(applyMerge(text, p, "x"));
    expect(stepAsRead("Best,\n{{senderName}}", p)).toBe("Best,\n{{senderName}}");
    expect(stepAsRead(null, p)).toBeNull();
    // A list says whose words are still to come.
    expect(stepAsListed("Best,\n{{sender_name}} ({{senderEmail}}) {{nothing}}", p)).toBe("Best,\n[sender's name] ([sender's address]) ");
    expect(stepAsListed(null, p)).toBeNull();
    expect(underCurrentName(p, { firstName: "", lastName: "Other" })).toBe(p);
    expect(readFileSync("server/areEngine.ts", "utf8")).toContain("return underCurrentName(p, person);");
  });
});

describe("what the Emails panel says about an email that hasn't gone", () => {
  const row = (kind: string, status: string, direction = "outbound") => ({ kind, status, direction }) as any;
  it("its date is the one it has", () => {
    expect([row("log", "sent"), row("log", "bounced"), row("log", "failed"), row("queued", "scheduled"), row("queued", "paused"), row("queued", "skipped"), row("draft", "approved"), row("inbound", "received", "inbound")].map(dateWord))
      .toEqual(["Sent", "Sent", "Tried", "Scheduled", "Scheduled", "Stopped", "Written", "Received"]);
  });
  it("its mailbox is still to be picked; one that has gone may have none on record", () => {
    expect([row("queued", "scheduled"), row("draft", "pending_review")].map(mailboxToCome)).toEqual(["Picked when it goes out", "Picked when it goes out"]);
    expect([row("queued", "failed"), row("queued", "skipped"), row("draft", "rejected")].map(mailboxToCome)).toEqual(Array(3).fill("None: it didn't go out"));
    expect([row("log", "sent"), row("log", "failed"), row("queued", "sent")].map(mailboxToCome)).toEqual([null, null, null]);
    const page = readFileSync("client/src/pages/usip/EmailsV2.tsx", "utf8");
    expect(page).toContain("<Fact label={dateWord(row)}>");
    expect(page).toContain(") : mailboxToCome(row) ? (");
  });
});

describe("Renewals and QBRs", () => {
  it("read the companies of their customers, in this workspace, and no others", async () => {
    for (let id = 1; id <= 40; id++) rows("accounts").push({ id, workspaceId: id === 9 ? OTHER : WS, name: `Company ${id}` });
    for (const [id, accountId] of [[1, 7], [2, 7], [3, 12], [4, 9]]) rows("customers").push({ id, workspaceId: WS, accountId, renewalStage: "early", contractEnd: null, healthScore: id, arr: "0" });
    for (const read of ["list", "renewalsBoard"] as const) {
      h.reads = [];
      const got = await caller().cs[read]() as any[];
      expect(got.map((c) => c.account?.name ?? null)).toEqual(["Company 7", "Company 7", "Company 12", null]);
      expect(h.reads.filter((r) => r.ids.includes(7) && r.ids.length > 1).map((r) => [...r.ids].sort((a, b) => a - b))).toEqual([[7, 12]]);
    }
  });
  it("and none at all without customers", async () => {
    rows("accounts").push({ id: 1, workspaceId: WS, name: "Company 1" });
    expect(await caller().cs.renewalsBoard()).toEqual([]);
    expect(h.reads.some((r) => r.keys.includes("name") && r.ids.includes(1))).toBe(false);
  });
});

describe("the browser's tab", () => {
  it("every page in the app's frame gives its title", () => {
    const pages: string[] = [];
    const walk = (dir: string) => { for (const f of readdirSync(dir)) { const p = join(dir, f); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx$/.test(f)) pages.push(p); } };
    walk("client/src/pages");
    const framed = pages.map((p) => ({ p, src: readFileSync(p, "utf8") })).filter(({ src }) => /import \{[^}]*\bShell\b[^}]*\} from "@\/components\/usip\/Shell"/.test(src));
    expect(framed.length).toBeGreaterThan(50);
    expect(framed.filter(({ src }) => /<Shell\s*>/.test(src)).map(({ p }) => p)).toEqual([]);
  });
});

describe("a proposal about to close", () => {
  const NY = "America/New_York";
  const at = (now: string, closes: string, tz = NY) => expiryNotice(closes, tz, Date.parse(now))?.text ?? null;
  it("tomorrow is tomorrow, however few hours that is", () => {
    // 6 PM on the 30th in New York; it closes at noon on the 31st.
    expect(at("2026-12-30T23:00:00Z", "2026-12-31T17:00:00Z")).toMatch(/^This proposal expires tomorrow \(.*31.*\)\. Please review and accept before it closes\.$/);
    expect(at("2026-12-31T14:00:00Z", "2026-12-31T17:00:00Z")).toMatch(/expires today \(/);
  });
  it("counts calendar days in the sender's zone, and is quiet more than a week ahead", () => {
    expect(at("2026-12-29T14:00:00Z", "2027-01-01T04:59:00Z")).toMatch(/expires in 2 days, on .*31/);
    expect(at("2026-12-29T14:00:00Z", "2027-01-01T04:59:00Z", "UTC")).toMatch(/expires in 3 days, on /);
    expect(at("2026-12-24T14:00:00Z", "2026-12-31T17:00:00Z")).toMatch(/in 7 days/);
    expect(at("2026-12-23T14:00:00Z", "2026-12-31T17:00:00Z")).toBeNull();
  });
  it("says so once it has closed", () => {
    expect(expiryNotice("2026-12-31T17:00:00Z", NY, Date.parse("2026-12-31T17:00:01Z"))).toEqual({ expired: true, text: "This proposal has expired and is no longer available for acceptance." });
  });
});
