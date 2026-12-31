/**
 * Whose task it is (2026-12-31, from trying Home on the live site). A task
 * whose deal had been deleted opened "Deal not found", and the others said
 * "opportunity" or "prospect" where a name belongs.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any, queries: {} as Record<string, unknown> }));
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("@/lib/trpc", () => {
  const proc = (path: string) => ({ useQuery: () => h.queries[path] ?? { data: undefined, isError: false }, useMutation: () => ({ mutate: () => {} }) });
  return { trpc: new Proxy({ useUtils: () => ({}) } as Record<string, unknown>, { get: (t, r: string) => (r in t ? t[r] : new Proxy({}, { get: (_u, p: string) => proc(`${r}.${p}`) })) }) };
});
vi.mock("wouter", async () => {
  const { createElement: el } = await import("react");
  return { Link: ({ href, children, className }: any) => el("a", { href, className }, children) };
});

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { withTaskRecords } from "./services/taskRecords";
import { taskRecordHref, taskRecordName, taskWithoutRecord } from "../client/src/lib/taskRecord";
import { SendingStatusBar } from "../client/src/components/usip/SendingStatusBar";

const WS = 2, OTHER = 3;
const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const tasksFor = (input: any = {}) => appRouter.createCaller({
  user: { id: 21, openId: "u", email: "rep@lsi.example", name: "Rep", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } }, res: { clearCookie: () => {} },
} as unknown as TrpcContext).tasks.list(input) as Promise<any[]>;
const task = (id: number, relatedType: string | null, relatedId: number | null) =>
  rows("tasks").push({ id, workspaceId: WS, title: `Task ${id}`, status: "open", type: "todo", priority: "normal", source: "manual", ownerUserId: 21, relatedType, relatedId, dueAt: null, snoozedUntil: null, completedAt: null, createdAt: new Date(), updatedAt: new Date() });

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true }); h.queries = {};
  rows("workspaces").push({ id: WS, name: "W", archivedAt: null });
  rows("workspace_members").push({ id: 1, workspaceId: WS, userId: 21, role: "manager", deactivatedAt: null });
  rows("accounts").push({ id: 1, workspaceId: WS, name: "Hillside Schools" });
  rows("contacts").push({ id: 1, workspaceId: WS, firstName: "Ada", lastName: "Example, PMP", email: "ada@school.example" });
  rows("leads").push({ id: 1, workspaceId: WS, firstName: "", lastName: "", email: "bo@school.example" });
  rows("opportunities").push({ id: 1, workspaceId: WS, name: "New website" }, { id: 2, workspaceId: OTHER, name: "Somebody else's deal" });
  rows("prospects").push({ id: 1, workspaceId: WS, firstName: "Cal", lastName: "Orr", email: "cal@pine.example" });
  rows("proposals").push({ id: 1, workspaceId: WS, title: "Site proposal" });
});

describe("the task list says whose each task is", () => {
  it("by the record's own name, without credentials, or its address when it has none", async () => {
    for (const [i, type] of ["account", "contact", "lead", "opportunity", "prospect", "proposal"].entries()) task(i + 1, type, 1);
    const got = await tasksFor();
    expect(got.map((t) => [t.relatedType, t.recordName, t.recordGone])).toEqual([
      ["account", "Hillside Schools", false], ["contact", "Ada Example", false], ["lead", "bo@school.example", false],
      ["opportunity", "New website", false], ["prospect", "Cal Orr", false], ["proposal", "Site proposal", false],
    ]);
  });

  it("a record that was deleted, or is another workspace's, is gone; no record at all is not", async () => {
    task(1, "opportunity", 50); task(2, "opportunity", 2); task(3, null, null); task(4, "mailbox_thread", 9); task(5, "constructor", 1);
    const got = await tasksFor();
    expect(got.map((t) => [t.id, t.recordName, t.recordGone])).toEqual([[1, null, true], [2, null, true], [3, null, false], [4, null, false], [5, null, false]]);
  });

  it("asks for one record's own tasks without looking its name up again", async () => {
    task(1, "opportunity", 50); task(2, "opportunity", 1);
    expect((await tasksFor({ relatedType: "opportunity", relatedId: 50 })).map((t) => [t.id, t.recordGone])).toEqual([[1, false]]);
  });

  it("a long list is asked for in parts, each id once", async () => {
    const asked: number[] = [];
    const db = { select: () => ({ from: () => ({ where: async () => { asked.push(1); return []; } }) }) };
    const many = Array.from({ length: 400 }, (_, i) => ({ relatedType: "opportunity", relatedId: (i % 310) + 1 }));
    const got = await withTaskRecords(db as never, WS, many);
    expect(asked).toHaveLength(3); // 310 different deals, 150 at a time
    expect(got).toHaveLength(400);
    expect(await withTaskRecords(db as never, WS, [])).toEqual([]);
    expect(asked).toHaveLength(3);
  });
});

describe("what the pages make of it", () => {
  it("a deleted record has no link, and the page says why", () => {
    const gone = { relatedType: "opportunity", relatedId: 50, recordName: null, recordGone: true };
    expect(taskRecordHref(gone)).toBeNull();
    expect(taskWithoutRecord(gone)).toBe("The deal was deleted");
    expect(taskWithoutRecord({ ...gone, relatedType: "prospect" })).toBe("The person was deleted");
    expect(taskWithoutRecord({ relatedType: null, relatedId: null })).toBe("No linked record");
    expect(taskRecordName({ relatedType: "prospect", relatedId: 1, recordName: "Cal Orr" })).toBe("Cal Orr");
    // Where the name isn't known, its kind in the app's own words.
    expect(taskRecordName({ relatedType: "opportunity", relatedId: 1 })).toBe("deal");
    expect(taskRecordName({ relatedType: "constructor", relatedId: 1 })).toBe("");
  });

  it("Tasks, Calls and Home show the name, never the table's word for it", () => {
    for (const f of ["TasksV2", "Calls", "Tasks"]) {
      const src = read(`client/src/pages/usip/${f}.tsx`);
      expect(src, f).toContain("{taskRecordName(");
      expect(src, f).not.toMatch(/<Link href=\{href\}[^\n]*\.relatedType\}/);
    }
    expect(read("client/src/pages/usip/Home.tsx")).toContain("secondary={[t.recordGone ? taskWithoutRecord(t) : t.recordName ? taskRecordName(t) : null,");
  });
});

it("the notice of what holds sends keeps its height on a long page", () => {
  h.queries["sendingStatus.current"] = { data: { blocks: [{ key: "window", label: "Outside send window", detail: "opens at 6", href: null, tone: "wait", surfaces: ["social"] }] } };
  const html = renderToStaticMarkup(createElement(SendingStatusBar, { surface: "social" }));
  expect(html).toContain("Outside send window");
  expect(html).toMatch(/^<div role="status"[^>]*class="flex shrink-0 /);
});

it("the sort box opens on the sort in effect, and Apply waits for a change", () => {
  const src = read("client/src/components/usip/people/SortMenu.tsx");
  expect(src).toContain('if (o) { setField(current?.field ?? ""); setDir(current?.dir ?? "desc"); }');
  expect(src).toContain("disabled={!field || (field === current?.field && dir === current?.dir)}");
});

it("the whole text box takes a click, not only its first line", () => {
  const area = read("client/src/components/usip/RichTextEditorImpl.tsx").split("<EditorContent")[1]!.split("/>")[0]!;
  // Its height is a minimum, so a share of it ("min-h-full") came to nothing.
  expect(area).toContain('className="flex flex-col flex-1 overflow-y-auto ');
  expect(area).toContain("[&>.ProseMirror]:grow [&>.ProseMirror]:shrink-0 [&>.ProseMirror]:px-4 [&>.ProseMirror]:py-3");
  expect(area).not.toContain("min-h-full");
});

it("Engine status keeps its text clear of the cards' edges", () => {
  const src = read("client/src/pages/usip/EngineStatus.tsx");
  expect(src).toContain('<Section title={title}><div className="p-4">{children}</div></Section>');
  expect(src.match(/<Section /g)).toHaveLength(1);
  expect(src.match(/<Block /g)).toHaveLength(5);
});
