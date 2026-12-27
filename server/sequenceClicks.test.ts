/**
 * "If clicked" says when clicks can't be counted (owner, 2026-12-26).
 *
 * Only a mailbox someone signed in to reports clicks. A sequence sending from
 * a mail server's mailbox or SendGrid sent everyone down No, and the step
 * looked fine. Pinned here: which mailbox the answer looks at (the one the
 * send would take), the workspace switch, the words on the step, and that the
 * editor asks for it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any }));
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db }));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { conditionWarnings, type ClickReporting } from "@shared/sequenceBranch";

const WS = 2;
const OTHER_WS = 4;
const REP = 21;
const COLLEAGUE = 22;
const rows = (t: string) => h.db.rowsOf(t) as any[];

/** A mailbox set up with its server's details, unless told otherwise. */
const mailbox = (id: number, over: Record<string, unknown> = {}) =>
  rows("sending_accounts").push({ id, workspaceId: WS, name: `Box ${id}`, provider: "generic_smtp", fromEmail: `box${id}@lsi.example`, enabled: true, isDefault: false, unipileAccountId: null, ...over });
/** The mailbox this person signed in to. */
const signedIn = (id: number, userId: number, over: Record<string, unknown> = {}, ws = WS) => {
  rows("unipile_accounts").push({ id, workspaceId: ws, userId, unipileAccountId: `uni-${id}`, provider: "OUTLOOK" });
  mailbox(id, { workspaceId: ws, provider: "outlook_oauth", unipileAccountId: `uni-${id}`, ...over });
};
const campaign = (over: Record<string, unknown>) =>
  rows("campaigns").push({ id: rows("campaigns").length + 1, workspaceId: WS, sequenceId: 1, status: "live", senderType: "account", sendingAccountId: null, senderPoolId: null, ...over });
const pool = (...accountIds: number[]) => accountIds.forEach((accountId, i) => rows("sender_pool_members").push({ id: i + 1, poolId: 9, accountId, position: i, weight: 1 }));

function ask(id = 1, ws = WS) {
  return appRouter.createCaller({
    user: { id: REP, name: "Rep", email: "rep@lsi.example", role: "user" },
    req: { protocol: "https", headers: { "x-workspace-id": String(ws) }, socket: { remoteAddress: "127.0.0.1" } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext).sequences.clickReporting({ id });
}
const clicks = async () => (await ask())?.clicks;

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "rep", [OTHER_WS]: "rep" }, wsId: () => WS });
  rows("sequences").push({ id: 1, workspaceId: WS, name: "Outreach", ownerUserId: REP, assignedToUserId: null, steps: [], isTemplate: false });
});

describe("whether clicks on a sequence's emails reach Velocity", () => {
  it("none, from a mail server's mailbox, SendGrid, or no mailbox at all", async () => {
    expect(await clicks()).toBe("none");
    mailbox(1, { isDefault: true });
    mailbox(2, { provider: "sendgrid" });
    expect(await clicks()).toBe("none");
  });

  it("counted, when the rep it sends as signed in to a mailbox", async () => {
    mailbox(1, { isDefault: true });
    signedIn(2, REP);
    expect(await clicks()).toBe("counted");
  });

  it("goes by the rep it is assigned to, not its owner", async () => {
    signedIn(2, REP);
    rows("sequences")[0].assignedToUserId = COLLEAGUE;
    expect(await clicks()).toBe("some");
    signedIn(3, COLLEAGUE);
    expect(await clicks()).toBe("counted");
  });

  it("some, when only a colleague signed in to one: by hand, it goes from whoever sends it", async () => {
    mailbox(1);
    signedIn(2, COLLEAGUE);
    expect(await clicks()).toBe("some");
  });

  it("a switched-off mailbox, or one in another workspace, doesn't count", async () => {
    signedIn(2, REP, { enabled: false });
    signedIn(3, REP, {}, OTHER_WS);
    signedIn(4, COLLEAGUE, { enabled: false });
    expect(await clicks()).toBe("none");
  });

  it("a live campaign's sender comes before the rep's own mailbox", async () => {
    mailbox(1);
    signedIn(2, REP);
    campaign({ sendingAccountId: 1 });
    expect(await clicks()).toBe("none");
    rows("campaigns")[0].sendingAccountId = 2;
    expect(await clicks()).toBe("counted");
  });

  it("only a campaign using this sequence, in this workspace, decides", async () => {
    mailbox(1);
    signedIn(2, REP);
    campaign({ sendingAccountId: 1, sequenceId: 7 });
    campaign({ sendingAccountId: 1, workspaceId: OTHER_WS });
    expect(await clicks()).toBe("counted");
  });

  it("a campaign's pool: some when it mixes, by its switched-on mailboxes only", async () => {
    mailbox(1);
    signedIn(2, REP);
    pool(1, 2);
    campaign({ senderType: "pool", senderPoolId: 9 });
    expect(await clicks()).toBe("some");
    rows("sending_accounts").find((r) => r.id === 1).enabled = false;
    expect(await clicks()).toBe("counted");
    rows("sending_accounts").find((r) => r.id === 1).enabled = true;
    rows("sending_accounts").find((r) => r.id === 2).enabled = false;
    expect(await clicks()).toBe("none");
  });

  it("falls to the rep's own mailbox when the campaign is not running or its mailbox is off, as the send does", async () => {
    mailbox(1);
    signedIn(2, REP);
    campaign({ sendingAccountId: 1, status: "paused" });
    expect(await clicks()).toBe("counted");
    rows("campaigns")[0].status = "scheduled";
    expect(await clicks()).toBe("none");
    rows("sending_accounts").find((r) => r.id === 1).enabled = false;
    expect(await clicks()).toBe("counted");
  });

  it("off, when the workspace switched click tracking off; the mailbox is said first", async () => {
    const settings = { id: 1, workspaceId: WS, emailOpenTracking: true, emailClickTracking: false };
    rows("workspace_settings").push(settings);
    expect(await clicks()).toBe("none");
    signedIn(2, REP);
    expect(await clicks()).toBe("off");
    settings.emailClickTracking = true;
    settings.emailOpenTracking = false;
    expect(await clicks()).toBe("counted");
  });

  it("answers nothing for another workspace's sequence", async () => {
    rows("sequences").push({ id: 2, workspaceId: OTHER_WS, name: "Theirs", ownerUserId: REP, assignedToUserId: null, steps: [], isTemplate: false });
    expect(await ask(2)).toBeNull();
  });
});

describe("what the step says", () => {
  const email = { type: "email", subject: "Hi", body: "Hi" };
  const wait = { type: "wait", days: 2 };
  const cond = (check: string) => ({ type: "condition", check, yes: "next", no: "end" });
  const said = (check: string, clicks?: ClickReporting) => conditionWarnings([email, wait, cond(check), email], 2, { clicks });

  it("a different sentence for each reason, and nothing when clicks are counted or not known yet", () => {
    expect(said("clicked", "none")).toEqual(["This sequence doesn't send from a mailbox that reports clicks, so everyone goes to No. Only a mailbox someone signed in to, such as Outlook, reports them."]);
    expect(said("clicked", "some")).toEqual(["Some of the mailboxes this sequence can send from don't report clicks. Anyone emailed from one of those goes to No, even if they clicked."]);
    expect(said("clicked", "off")).toEqual(["Click tracking is switched off for this workspace, so everyone goes to No. An admin can switch it on in Settings → Profile → Email settings."]);
    expect(said("clicked", "counted")).toEqual([]);
    expect(said("clicked")).toEqual([]);
  });

  it("only on the question about clicks", () => {
    expect(said("opened", "none")).toEqual([]);
    expect(said("booked_meeting", "none")).toEqual([]);
  });

  it("with no email before it, only that is said", () => {
    expect(conditionWarnings([cond("clicked"), email], 0, { clicks: "none" })).toEqual(["There's no email before this step, so the answer is always No."]);
  });

  it("the editor asks only when a step asks about clicks, and hands the answer to the step", () => {
    const src = readFileSync(join(__dirname, "..", "client/src/pages/usip/SequenceEditor.tsx"), "utf8");
    const at = src.indexOf("const clicksQ = trpc.sequences.clickReporting.useQuery(");
    expect(at).toBeGreaterThan(-1);
    expect(src.slice(at, at + 260)).toContain('steps.some((s) => s.type === "condition" && s.check === "clicked")');
    expect(src).toContain("clicks={clicksQ.data?.clicks}");
    expect(src).toContain("conditionWarnings(allSteps, index, { stopsOnBooking: bookingStops, clicks });");
    expect(src).toContain("Opens and clicks that look like mail scanners don't count.");
  });
});
