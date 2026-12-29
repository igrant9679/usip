/**
 * What an AI call was about (owner ask 2026-12-29): read once, after the
 * call; only promises that are in the transcript become tasks; a test call
 * files nothing; a model that fails is tried again and never costs the call.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { notifications, tasks, voiceCalls } from "../drizzle/schema";

type Row = Record<string, any>;
const h = vi.hoisted(() => ({ call: null as any, inserts: [] as any[], sets: [] as any[], mayFile: true, answer: "" as string | Error, sent: [] as any[], owner: 7 as number | null, sweep: [] as any[] }));

/** Applies updates to the one row; a claim wins only when the row's state allows it. */
const fakeDb = {
  select: (cols?: Row) => ({
    from: () => {
      const rows = () => (cols ? h.sweep : h.call ? [{ ...h.call }] : []);
      const q: any = { where: () => q, limit: async () => rows() };
      return q;
    },
  }),
  insert: (table: unknown) => ({ values: async (v: Row) => { h.inserts.push({ table, v }); return [{ insertId: 1 }, []]; } }),
  update: (table: unknown) => ({
    set: (v: Row) => ({
      where: async () => {
        expect(table).toBe(voiceCalls);
        h.sets.push(v);
        if (v.insightsState === "working") {
          if (h.call.insightsState !== "pending" || h.call.insightsTries >= 3) return [{ affectedRows: 0 }, []];
          h.call.insightsTries++;
        }
        const { insightsTries: _t, ...rest } = v;
        Object.assign(h.call, rest);
        return [{ affectedRows: 1 }, []];
      },
    }),
  }),
};
vi.mock("./db", () => ({ getDb: async () => fakeDb }));
vi.mock("./_core/llm", () => ({
  contentText: (c: unknown) => String(c),
  invokeLLM: async (a: unknown) => {
    h.sent.push(a);
    if (h.answer instanceof Error) throw h.answer;
    return { choices: [{ message: { content: h.answer } }] };
  },
}));
vi.mock("./_core/activeMembers", () => ({ activeOwnerOrNull: async (_w: number, id: number | null) => (id === 7 ? h.owner : null), workspaceNotifyUserId: async () => 99 }));
vi.mock("./_core/workspaceArchive", () => ({ archivedWorkspaceIds: async () => new Set([13]) }));
vi.mock("./services/autoTaskCap", () => ({ mayFileAutoTask: async () => h.mayFile }));

import { clipForModel, summarizeCall, sweepCallInsights, transcriptFields } from "./services/callInsights";
import { callText, OUTCOME_MAX, parseCallInsights } from "@shared/callInsights";

const TRANSCRIPT = [
  "Agent: Hi, this is Elsi, an AI assistant for LSI Media. This call is transcribed. How can I help?",
  "Caller: Our site has been down since this morning and nobody has called me back.",
  "Agent: I'm sorry. I will have the team call you back this afternoon.",
].join("\n");
const answer = (over: Row = {}) => JSON.stringify({
  summary: "The caller's site is down and they want a call back.",
  reason: "Site down since this morning",
  category: "support", mood: "frustrated", urgency: "high",
  followUps: [{ title: "Call the customer back about the outage", dueInDays: 0, quote: "I will have the team call you back this afternoon" }],
  ...over,
});
const NOW = Date.parse("2026-12-29T18:00:00Z");
const filed = (t: unknown) => h.inserts.filter((i) => i.table === t).map((i) => i.v);

beforeEach(() => {
  h.call = { id: 5, workspaceId: 2, direction: "inbound", transcript: TRANSCRIPT, status: "completed", startedAt: new Date(NOW), insightsState: "pending", insightsTries: 0, userId: 7, testedByUserId: null, relatedType: "contact", relatedId: 31 };
  h.inserts = []; h.sets = []; h.sent = []; h.mayFile = true; h.answer = answer(); h.owner = 7; h.sweep = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("which calls are read", () => {
  it("one where the other person spoke, on either phone line", () => {
    expect(transcriptFields(TRANSCRIPT.split("\n"))).toEqual({ transcript: TRANSCRIPT, insightsState: "pending" });
    expect(transcriptFields(["assistant: Hello, how can I help you today?", "user: I have a question about my bill"]).insightsState).toBe("pending");
    expect(transcriptFields(["Agent: Hello? Is anybody there? I will try again another time."]).insightsState).toBe("skipped");
    expect(transcriptFields([])).toEqual({});
  });
  it("not a machine's greeting", async () => {
    h.call.status = "voicemail";
    expect(await summarizeCall(5, NOW)).toBe("skipped");
    expect(h.sent).toHaveLength(0);
  });
  it("a very long call keeps its start and its end", () => {
    const t = `START${"x".repeat(60_000)}END`;
    const c = clipForModel(t);
    expect(c.length).toBeLessThan(41_000);
    expect(c.startsWith("START")).toBe(true);
    expect(c.endsWith("END")).toBe(true);
  });
});

describe("what comes of it", () => {
  it("the summary is stored, and the promise is a task for the call's owner on the caller's record", async () => {
    expect(await summarizeCall(5, NOW)).toBe("done");
    expect(h.call.insights).toMatchObject({ category: "support", mood: "frustrated", urgency: "high" });
    expect(filed(tasks)).toHaveLength(1);
    expect(filed(tasks)[0]).toMatchObject({
      workspaceId: 2, ownerUserId: 7, title: "Call the customer back about the outage", type: "follow_up", status: "open",
      priority: "high", source: "ai", autoSource: "voice_call", relatedType: "contact", relatedId: 31, dueAt: new Date(NOW),
    });
    expect(filed(notifications)[0]).toMatchObject({ userId: 7, kind: "system", title: "Urgent call: Site down since this morning", relatedType: "voice_call", relatedId: 5 });
  });

  it("a promise that is not in the transcript is dropped", async () => {
    h.answer = answer({ followUps: [{ title: "Refund them", dueInDays: 1, quote: "We will refund you the full amount" }, { title: "No quote given", dueInDays: 1, quote: "" }] });
    await summarizeCall(5, NOW);
    expect(h.call.insights.followUps).toEqual([]);
    expect(filed(tasks)).toHaveLength(0);
  });

  it("no time said: due tomorrow; not urgent: no alert", async () => {
    h.answer = answer({ urgency: "normal", followUps: [{ title: "Call back", dueInDays: null, quote: "I will have the team call you back this afternoon" }] });
    await summarizeCall(5, NOW);
    expect(filed(tasks)[0]).toMatchObject({ priority: "normal", dueAt: new Date(NOW + 86_400_000) });
    expect(filed(notifications)).toHaveLength(0);
  });

  it("a test call is summarised and files nothing", async () => {
    h.call.testedByUserId = 7;
    expect(await summarizeCall(5, NOW)).toBe("done");
    expect(h.call.insights.summary).toContain("site is down");
    expect(h.inserts).toHaveLength(0);
  });

  it("an owner who has left: the task goes to the workspace's owner", async () => {
    h.owner = null;
    await summarizeCall(5, NOW);
    expect(filed(tasks)[0].ownerUserId).toBe(99);
  });

  it("stops at the day's cap on automatic tasks", async () => {
    h.mayFile = false;
    await summarizeCall(5, NOW);
    expect(filed(tasks)).toHaveLength(0);
    expect(h.call.insightsState).toBe("done");
  });
});

describe("once, and never at the cost of the call", () => {
  it("a second reader files nothing", async () => {
    await summarizeCall(5, NOW);
    expect(await summarizeCall(5, NOW)).toBe("not_claimed");
    expect(filed(tasks)).toHaveLength(1);
  });
  it("the row is done before a task is filed", async () => {
    const seen: string[] = [];
    const push = h.inserts.push.bind(h.inserts);
    h.inserts.push = ((x: any) => { seen.push(h.call.insightsState); return push(x); }) as never;
    await summarizeCall(5, NOW);
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set(["done"]));
  });
  it("a model that fails is tried three times, then given up on", async () => {
    h.answer = new Error("no key");
    expect(await summarizeCall(5, NOW)).toBe("failed");
    expect(h.call.insightsState).toBe("pending");
    await summarizeCall(5, NOW);
    await summarizeCall(5, NOW);
    expect(h.call.insightsState).toBe("failed");
    expect(await summarizeCall(5, NOW)).toBe("not_claimed");
    expect(h.sent).toHaveLength(3);
  });
  it("an answer with no summary is a failure, not an empty summary", async () => {
    h.answer = answer({ summary: " " });
    expect(await summarizeCall(5, NOW)).toBe("failed");
    expect(h.call.insights).toBeUndefined();
  });
  it("the sweep leaves an archived workspace alone", async () => {
    h.sweep = [{ id: 5, workspaceId: 13 }];
    expect(await sweepCallInsights(NOW)).toBe(0);
    h.sweep = [{ id: 5, workspaceId: 2 }];
    expect(await sweepCallInsights(NOW)).toBe(1);
  });
});

describe("what is shown", () => {
  it("unknown values from a model fall back, and nonsense is not a summary", () => {
    expect(parseCallInsights({ summary: "S", category: "sales!!", mood: "ecstatic", urgency: "now", followUps: "x" }))
      .toEqual({ summary: "S", reason: "", category: "other", mood: "neutral", urgency: "normal", followUps: [] });
    expect(parseCallInsights(null)).toBeNull();
    expect(parseCallInsights({ category: "support" })).toBeNull();
  });
  it("the whole transcript when the outcome was cut short", () => {
    expect(callText({ outcome: "Result: x\n\nAgent: hi", transcript: "Agent: hi" })).toBe("Result: x\n\nAgent: hi");
    expect(callText({ outcome: "y".repeat(OUTCOME_MAX), transcript: "FULL" })).toBe("FULL");
  });
});
