/**
 * Snooze or delete a check-in or a task (owner, 2027-01-02).
 *
 *   1. how long a check-in stays away
 *   2. every list of check-ins, the autopilot and the Monday brief leave it out
 *   3. who may, and in which workspace
 *   4. a task: only one that is to be done
 *   5. the menus, wherever a task or a check-in is shown
 *
 * The real routers and services run on the SQL fake; the companies are made up.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "p".repeat(64);
  return { db: null as any, ws: 2, audits: [] as any[], calls: [] as any[], health: undefined as any, options: {} as Record<string, any>, toasts: [] as any[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async (x: any) => { h.audits.push(x); } }));
// Every procedure the menus call, with what it was given and what it does after.
vi.mock("@/lib/trpc", () => {
  const at = (path: string[]): any => new Proxy(() => {}, {
    get: (_t, k: string) => {
      if (k === "useMutation") return (o: any) => { h.options[path.join(".")] = o; return { isPending: false, mutate: (v: any) => h.calls.push([path.join("."), v]) }; };
      if (k === "useQuery") return () => ({ data: path.join(".") === "relationshipHealth.forAccount" ? h.health : undefined });
      if (k === "invalidate") return async () => { h.calls.push([`refresh ${path.join(".")}`]); };
      return at(k === "useUtils" ? [] : [...path, k]);
    },
    apply: () => at([]),
  });
  return { trpc: at([]) };
});
vi.mock("sonner", () => ({ toast: { success: (...a: any[]) => h.toasts.push(a), error: (...a: any[]) => h.toasts.push(["error", ...a]) } }));
vi.mock("@/components/usip/ReplyComposer", () => ({ ReplyComposer: () => null }));
// A closed menu draws nothing: here each one is open, and its lines are buttons that can be pressed.
const pressed = vi.hoisted(() => new Map<string, () => void>());
vi.mock("@/components/ui/dropdown-menu", async () => {
  const React = await import("react");
  const words = (c: any): string => React.Children.toArray(c).map((x: any) => (typeof x === "string" ? x : typeof x === "number" ? String(x) : "")).join("").trim();
  const box = (kind: string) => ({ children }: any) => React.createElement("div", { "data-kind": kind }, children);
  return {
    DropdownMenu: box("menu"), DropdownMenuContent: box("content"), DropdownMenuSub: box("sub"), DropdownMenuSubContent: box("subcontent"), DropdownMenuSubTrigger: box("subtrigger"), DropdownMenuLabel: box("label"),
    DropdownMenuTrigger: ({ children }: any) => children, DropdownMenuSeparator: () => React.createElement("hr"),
    DropdownMenuItem: ({ children, onClick }: any) => { pressed.set(words(children), onClick); return React.createElement("button", null, children); },
  };
});

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { invalidateStageIndex } from "./_core/stageSemantics";
import { invalidateArchivedWorkspaceCache } from "./_core/workspaceArchive";
import { appRouter } from "./routers";
import { checkInsAway, stillAway } from "./services/checkInHolds";
import { followUpCandidates } from "./services/followUpAutopilot";
import { buildMondayBrief } from "./services/mondayBrief";
import { CheckIn, CheckInAway, CheckInMenu } from "../client/src/components/usip/CheckIn";
import { RelationshipHealthCard } from "../client/src/components/usip/RelationshipHealthCard";
import { dayIn, dayWords, morningOf, taskWaits } from "../client/src/components/usip/SnoozeItems";
import { TaskMenu, deleteQuestion } from "../client/src/components/usip/TaskMenu";

const WS = 2, OTHER = 4, ME = 1, DAY = 86_400_000;
const PIKE = 30, OAK = 31, THEIRS = 32;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const ago = (days: number) => new Date(Date.now() - days * DAY);
const ahead = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const api = (ws = WS) => {
  h.ws = ws;
  return appRouter.createCaller({
    user: { id: ME, openId: "u", email: "a@ourfirm.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: { protocol: "https", headers: { "x-workspace-id": String(ws) } }, res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
};
const touch = (accountId: number, days: number) => rows("activities").push({ id: 1000 + rows("activities").length, workspaceId: WS, relatedType: "account", relatedId: accountId, type: "note", occurredAt: ago(days) });
const quiet = async () => (await api().relationshipHealth.goingQuiet({ all: true })).map((r) => r.accountId).sort();
const hold = (accountId: number) => rows("check_in_holds").find((r) => r.accountId === accountId);

beforeEach(() => {
  invalidateStageIndex(WS); invalidateArchivedWorkspaceCache();
  Object.assign(h, { audits: [], calls: [], health: undefined, options: {}, toasts: [] });
  pressed.clear();
  h.db = makeSqlFakeDb({ roles: { [WS]: "rep", [OTHER]: "rep" }, wsId: () => h.ws });
  for (const [id, name] of [[WS, "Ours"], [OTHER, "Another"]] as const) rows("workspaces").push({ id, name, slug: String(id), ownerUserId: ME, archivedAt: null, plan: "trial" });
  rows("users").push({ id: ME, name: "Ada Example", email: "a@ourfirm.example" });
  for (const [id, workspaceId, name] of [[PIKE, WS, "Pike Co"], [OAK, WS, "Oak Co"], [THEIRS, OTHER, "Theirs"]] as const) {
    rows("accounts").push({ id, workspaceId, name, ownerUserId: ME, archivedAt: null });
    rows("contacts").push({ id: id + 10, workspaceId, firstName: "Pat", lastName: name, email: `pat${id}@x.example`, accountId: id });
    rows("opportunities").push({ id: id + 30, workspaceId, accountId: id, name: `${name} deal`, stage: "proposal", ownerUserId: ME, stageEnteredAt: ago(50), createdAt: ago(90), updatedAt: ago(1) });
    rows("crm_pipeline_stages").push({ id, workspaceId, key: "proposal", isWon: false, isLost: false });
  }
  touch(PIKE, 30); touch(OAK, 40);
});

describe("how long a check-in stays away", () => {
  const now = Date.UTC(2027, 0, 10, 12);
  const at = (day: number) => Date.UTC(2027, 0, day, 12);

  it("snoozed: until its day, whoever is in touch meanwhile", () => {
    const hold = { until: new Date(at(12)), heldAt: new Date(at(5)) };
    expect(stillAway(hold, at(1), now)).toBe(true);
    expect(stillAway(hold, at(9), now)).toBe(true);
    expect(stillAway({ ...hold, until: new Date(now) }, at(1), now)).toBe(false);
    expect(stillAway({ ...hold, until: new Date(at(9)) }, at(1), now)).toBe(false);
  });

  it("deleted: until somebody is in touch after that, however long it takes", () => {
    const hold = { until: null, heldAt: new Date(at(5)) };
    expect(stillAway(hold, null, now)).toBe(true);
    expect(stillAway(hold, at(1), now + 300 * DAY)).toBe(true);
    expect(stillAway(hold, at(5), now)).toBe(true);
    expect(stillAway(hold, at(6), now)).toBe(false);
  });
});

describe("put away, a check-in is in no list", () => {
  it("snoozed: gone from Going quiet, and back when its time is up", async () => {
    expect(await quiet()).toEqual([PIKE, OAK]);
    const until = ahead(7);
    await api().relationshipHealth.putAwayCheckIn({ accountId: PIKE, until });
    expect(hold(PIKE)).toMatchObject({ workspaceId: WS, accountId: PIKE, byUserId: ME });
    expect(new Date(hold(PIKE).until).toISOString()).toBe(until);
    expect(await quiet()).toEqual([OAK]);
    hold(PIKE).until = ago(0.01);
    expect(await quiet()).toEqual([PIKE, OAK]);
  });

  it("deleted: gone until somebody is in touch and it goes quiet again", async () => {
    await api().relationshipHealth.putAwayCheckIn({ accountId: PIKE, until: null });
    expect(hold(PIKE).until).toBeNull();
    expect(await quiet()).toEqual([OAK]);
    // Deleted two months ago, a note three weeks and a half ago, and nothing since.
    hold(PIKE).heldAt = ago(60);
    expect(await quiet()).toEqual([PIKE, OAK]);
  });

  it("the last word counts, and one company has one", async () => {
    await api().relationshipHealth.putAwayCheckIn({ accountId: PIKE, until: null });
    hold(PIKE).heldAt = ago(60); hold(PIKE).byUserId = 9;
    await api().relationshipHealth.putAwayCheckIn({ accountId: PIKE, until: ahead(3) });
    expect(rows("check_in_holds")).toHaveLength(1);
    expect(hold(PIKE).until).not.toBeNull();
    expect(hold(PIKE).byUserId).toBe(ME);
    await api().relationshipHealth.putAwayCheckIn({ accountId: PIKE, until: null });
    expect(hold(PIKE).until).toBeNull();
    expect(Date.now() - new Date(hold(PIKE).heldAt).getTime()).toBeLessThan(60_000);
    expect(await quiet()).toEqual([OAK]);
  });

  it("brought back, it is there again, and the other's stays away", async () => {
    for (const accountId of [PIKE, OAK]) await api().relationshipHealth.putAwayCheckIn({ accountId, until: null });
    expect(await quiet()).toEqual([]);
    await api().relationshipHealth.bringBackCheckIn({ accountId: PIKE });
    expect(await quiet()).toEqual([PIKE]);
  });

  it("the Follow-up Autopilot writes it no check-in, and the others still get theirs", async () => {
    const asked = async () => (await followUpCandidates(h.db, WS)).filter((c) => c.kind === "quiet").map((c) => c.label).sort();
    expect(await asked()).toEqual(["Check-in: Oak Co", "Check-in: Pike Co"]);
    await api().relationshipHealth.putAwayCheckIn({ accountId: PIKE, until: ahead(7) });
    expect(await asked()).toEqual(["Check-in: Oak Co"]);
  });

  it("nor is it in the Monday brief", async () => {
    const named = async () => (await buildMondayBrief(h.db, WS)).quiet.map((q) => q.accountId).sort();
    expect(await named()).toEqual([PIKE, OAK]);
    await api().relationshipHealth.putAwayCheckIn({ accountId: OAK, until: null });
    expect(await named()).toEqual([PIKE]);
  });

  it("a company's page and the relationships say it is away, with the same score as before", async () => {
    const before = await api().relationshipHealth.forAccount({ accountId: PIKE });
    expect(before?.away).toBeNull();
    await api().relationshipHealth.putAwayCheckIn({ accountId: PIKE, until: null });
    const after = await api().relationshipHealth.forAccount({ accountId: PIKE });
    expect(after).toMatchObject({ score: before!.score, quiet: true, away: { until: null, byUserId: ME } });
    const all = (await api().relationshipHealth.all({ who: "all" })).rows;
    expect(all.find((r) => r.accountId === PIKE)?.away).toMatchObject({ until: null });
    expect(all.find((r) => r.accountId === OAK)?.away).toBeNull();
  });
});

describe("who may, and where", () => {
  it("only a company of this workspace, and only a later day", async () => {
    await expect(api().relationshipHealth.putAwayCheckIn({ accountId: THEIRS, until: null })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(api().relationshipHealth.putAwayCheckIn({ accountId: PIKE, until: ago(1).toISOString() })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(rows("check_in_holds")).toHaveLength(0);
    expect(h.audits).toHaveLength(0);
  });

  it("another workspace's are neither read nor brought back", async () => {
    await api(OTHER).relationshipHealth.putAwayCheckIn({ accountId: THEIRS, until: null });
    // A row of theirs that names a company of ours, which nothing should ever write.
    rows("check_in_holds").push({ id: 99, workspaceId: OTHER, accountId: PIKE, until: null, heldAt: new Date(), byUserId: 9 });
    expect((await checkInsAway(h.db, WS, [{ accountId: PIKE, lastTouchAt: null }])).size).toBe(0);
    await api().relationshipHealth.bringBackCheckIn({ accountId: PIKE });
    await expect(api().relationshipHealth.bringBackCheckIn({ accountId: THEIRS })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.audits.filter((a) => a.workspaceId === WS).map((a) => a.entityId)).toEqual([PIKE]);
    expect(rows("check_in_holds").map((r) => r.accountId).sort()).toEqual([PIKE, THEIRS]);
  });

  it("is on record with who did it", async () => {
    await api().relationshipHealth.putAwayCheckIn({ accountId: PIKE, until: ahead(2) });
    await api().relationshipHealth.putAwayCheckIn({ accountId: PIKE, until: null });
    await api().relationshipHealth.bringBackCheckIn({ accountId: PIKE });
    expect(h.audits.map((a) => [a.action, a.entityType, a.entityId, a.actorUserId])).toEqual([["update", "check_in", PIKE, ME], ["delete", "check_in", PIKE, ME], ["update", "check_in", PIKE, ME]]);
  });

  it("asks nothing where there is no company to ask about", async () => {
    const select = vi.spyOn(h.db, "select");
    expect((await checkInsAway(h.db, WS, [])).size).toBe(0);
    expect(select).not.toHaveBeenCalled();
  });

  it("not somebody who may only read", () => {
    const router = read("server/routers/relationshipHealth.ts");
    for (const p of ["putAwayCheckIn", "bringBackCheckIn"]) expect(router).toContain(`  ${p}: repProcedure`);
  });
});

describe("a task", () => {
  const task = (id: number, status: string, workspaceId = WS) => rows("tasks").push({ id, workspaceId, title: `Task ${id}`, type: "todo", priority: "normal", status, source: "manual", ownerUserId: ME, dueAt: ago(1), snoozedUntil: null, relatedType: null, relatedId: null });

  it.each(["open", "in_progress", "snoozed"])("that is %s is snoozed, and due on that day", async (status) => {
    task(1, status);
    const until = ahead(3);
    await api().tasks.snooze({ id: 1, snoozedUntil: until });
    expect(rows("tasks")[0]).toMatchObject({ status: "snoozed", snoozedUntil: new Date(until), dueAt: new Date(until) });
  });

  // It would have come back open: done twice, or approved by nobody.
  it.each(["done", "cancelled", "draft"])("that is %s is left as it is", async (status) => {
    task(1, status);
    await expect(api().tasks.snooze({ id: 1, snoozedUntil: ahead(3) })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(rows("tasks")[0]).toMatchObject({ status, snoozedUntil: null });
  });

  it("of another workspace, or until no day at all, is not snoozed", async () => {
    task(1, "open", OTHER); task(2, "open");
    await expect(api().tasks.snooze({ id: 1, snoozedUntil: ahead(3) })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(api().tasks.snooze({ id: 2, snoozedUntil: "some day" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(rows("tasks").map((t) => t.status)).toEqual(["open", "open"]);
  });
});

describe("the days on offer", () => {
  it("next Monday only where it isn't tomorrow, in three days or in a week", () => {
    const labels = (day: number) => taskWaits(new Date(2027, 0, day)).map((w) => w.label);
    expect(labels(5)).toEqual(["Tomorrow", "In 3 days", "Next Monday", "In a week"]); // a Tuesday
    expect(labels(2)).toEqual(["Tomorrow", "Next Monday", "In 3 days", "In a week"]); // a Saturday
    for (const day of [3, 1, 4]) expect(labels(day), `January ${day}`).toEqual(["Tomorrow", "In 3 days", "In a week"]); // Sunday, Friday, Monday
    for (let day = 1; day <= 14; day++) for (const w of taskWaits(new Date(2027, 0, day))) if (w.label === "Next Monday") expect(new Date(2027, 0, day + w.days).getDay()).toBe(1);
  });

  it("a day is its morning at nine, over the end of a month and a change of clocks", () => {
    expect(dayIn(3, new Date(2027, 0, 30, 23, 30))).toBe("2027-02-02");
    expect(dayIn(1, new Date(2027, 2, 13, 23, 30))).toBe("2027-03-14");
    const at = new Date(morningOf("2027-03-14"));
    expect([at.getMonth(), at.getDate(), at.getHours()]).toEqual([2, 14, 9]);
    expect(dayWords(dayIn(7))).toMatch(/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat), [A-Z][a-z]{2} \d{1,2}$/);
  });
});

describe("the menus", () => {
  const draw = (el: any) => renderToStaticMarkup(createElement(Router, { ssrPath: "/x" } as any, el));

  it("a check-in: snooze for a while or until a day, or delete", () => {
    const html = draw(createElement(CheckIn, { accountId: PIKE, name: "Pike Co" }));
    expect(html).toContain("Draft a check-in");
    expect(html).toContain('aria-label="Snooze or delete the check-in with Pike Co"');
    expect([...pressed.keys()]).toEqual(["For a week", "For two weeks", "For a month", "Choose a day…", "Delete check-in"]);
    pressed.get("For two weeks")!(); pressed.get("Delete check-in")!();
    expect(h.calls).toEqual([["relationshipHealth.putAwayCheckIn", { accountId: PIKE, until: morningOf(dayIn(14)) }], ["relationshipHealth.putAwayCheckIn", { accountId: PIKE, until: null }]]);
  });

  it("says what was done, offers Undo, and asks every list again", async () => {
    draw(createElement(CheckInMenu, { accountId: PIKE, name: "Pike Co" }));
    const { onSuccess } = h.options["relationshipHealth.putAwayCheckIn"];
    await onSuccess({ ok: true }, { accountId: PIKE, until: morningOf("2027-02-01") });
    await onSuccess({ ok: true }, { accountId: PIKE, until: null });
    expect(h.toasts.map((t) => t[0])).toEqual([`Check-in snoozed until ${dayWords("2027-02-01")}`, "Check-in deleted"]);
    expect(h.calls.filter((c) => c[0] === "refresh relationshipHealth")).toHaveLength(2);
    h.toasts[1][1].action.onClick();
    expect(h.calls.at(-1)).toEqual(["relationshipHealth.bringBackCheckIn", { accountId: PIKE }]);
    await h.options["relationshipHealth.bringBackCheckIn"].onSuccess();
    expect(h.calls.at(-1)).toEqual(["refresh relationshipHealth"]);
  });

  it("put away, it says until when, and can be brought back unless the workspace may only be read", () => {
    const snoozed = draw(createElement(CheckInAway, { accountId: PIKE, until: morningOf("2027-02-01") }));
    expect(snoozed).toContain(`Check-in snoozed until ${dayWords("2027-02-01")}.`);
    expect(snoozed).toContain("Bring it back");
    expect(draw(createElement(CheckInAway, { accountId: PIKE, until: null }))).toContain("Check-in deleted. It comes back once");
    expect(draw(createElement(CheckInAway, { accountId: PIKE, until: null, readOnly: true }))).not.toContain("Bring it back");
  });

  it("a company's page shows the check-in, or that it is away", () => {
    const card = (away: unknown) => {
      h.health = { accountId: PIKE, accountName: "Pike Co", score: 20, band: "at_risk", parts: [], nextStep: null, quiet: true, daysSinceTouch: 30, away };
      return draw(createElement(RelationshipHealthCard, { accountId: PIKE }));
    };
    expect(card(null)).toContain("Draft a check-in");
    const away = card({ until: null, byUserId: ME });
    expect(away).toContain("Check-in deleted.");
    expect(away).not.toContain("Draft a check-in");
  });

  it("a task: snooze, its own lines, then delete, which asks first", () => {
    const html = draw(createElement(TaskMenu, { task: { id: 7, title: "Send the quote" } }, "between"));
    expect(html).toContain('aria-label="Snooze or delete “Send the quote”"');
    expect(html.indexOf("In a week")).toBeLessThan(html.indexOf("between"));
    expect(html.indexOf("between")).toBeLessThan(html.indexOf("Delete task"));
    pressed.get("Tomorrow")!();
    expect(h.calls).toEqual([["tasks.snooze", { id: 7, snoozedUntil: morningOf(dayIn(1)) }]]);
    vi.spyOn(console, "error").mockImplementation(() => {}); // no one is there to ask
    pressed.get("Delete task")!();
    expect(h.calls).toHaveLength(1);
  });

  it("a closed task has nothing to snooze, only to delete", () => {
    const html = draw(createElement(TaskMenu, { task: { id: 7, title: "Send the quote" }, closed: true }, "between"));
    expect(html).toContain('aria-label="Delete “Send the quote”"');
    expect(html).not.toContain("between");
    expect([...pressed.keys()]).toEqual(["Delete task"]);
  });

  it("deleting says that it is for good, and that an autopilot may suggest its own again", () => {
    expect(deleteQuestion({ id: 7, title: "Send the quote" })).toMatchObject({ confirmLabel: "Delete", destructive: true });
    expect(deleteQuestion({ id: 7, title: "Send the quote" }).description).toContain("permanently deleted");
    expect(deleteQuestion({ id: 7, title: "x", source: "manual" }).description).not.toContain("autopilot");
    expect(deleteQuestion({ id: 7, title: "x", source: "ai" }).description).toContain("cancel it instead");
  });

  it("stand wherever a task or a check-in is listed", () => {
    for (const [file, what] of [
      ["pages/usip/Home.tsx", "menu={<TaskMenu task={t} />}"], ["pages/usip/Calls.tsx", "<TaskMenu task={c}"], ["pages/usip/Tasks.tsx", "<TaskMenu task={t}"],
      ["pages/usip/TasksV2.tsx", "<TaskSnoozeItem task={t}"], ["pages/usip/TasksV2.tsx", "<TaskDeleteItem task={t} />"],
      ["components/usip/home/ThisWeekView.tsx", "<TaskSnoozeItem task={i}"], ["components/usip/home/ThisWeekView.tsx", "<TaskDeleteItem task={{ ...i, source: t.source }} />"], ["components/usip/home/ThisWeekView.tsx", "<CheckInMenu accountId={r.accountId}"],
      ["components/usip/GoingQuietPanel.tsx", "<CheckIn accountId={r.accountId} name={r.accountName} />"],
    ] as const) expect(read(`client/src/${file}`), `${file}: ${what}`).toContain(what);
  });
});
