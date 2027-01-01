/**
 * A long chat with Elsie, or with the Help Center's helper, goes on from its
 * last message (2027-01-01). Both read the FIRST 24 (or 10) messages back, so
 * past a dozen questions they had never seen the answer being asked about.
 * Run through the real routers; the model is a stand-in that notes what it is
 * shown.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "a".repeat(64);
  return { db: null as any, sent: [] as any[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async (params: any) => {
    h.sent.push(params.messages.map((m: any) => ({ ...m })));
    return { choices: [{ message: { content: params.task === "help" ? JSON.stringify({ answer: "Sure.", citedArticleIds: [], confidence: 0.9 }) : "Sure." } }] };
  },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { CHAT_CUT } from "./services/chatMemory";

const WS = 5, ME = 1, CHAT = 50;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const api = () => appRouter.createCaller({
  user: { id: ME, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

/** `n` questions and their answers, all within one second, as a quick chat's are. */
const chatted = (n: number, conversationId = CHAT, word = "") => {
  const createdAt = new Date("2026-12-31T12:00:00Z");
  for (let i = 1; i <= n; i++) for (const role of ["user", "assistant"]) {
    rows("ai_help_messages").push({ id: rows("ai_help_messages").length + 1, conversationId, role, body: `${word}${role === "user" ? "question" : "answer"} ${i}`, createdAt });
  }
};
const HELPERS = [
  ["Elsie", 24, () => api().assistant.chat({ conversationId: CHAT, message: "And the second one?" })],
  ["the Help Center", 10, () => api().helpCenter.askAI({ conversationId: CHAT, message: "And the second one?" })],
] as const;
const shown = () => { const [system, ...talk] = h.sent[0]; return { system: String(system.content), talk: talk.map((m: any) => m.content), roles: talk.map((m: any) => m.role) }; };

beforeEach(() => {
  h.sent = [];
  h.db = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS });
  rows("ai_help_conversations").push({ id: CHAT, workspaceId: WS, userId: ME, lastMessageAt: new Date() }, { id: 51, workspaceId: WS, userId: ME, lastMessageAt: new Date() });
});

describe.each(HELPERS)("%s in a long chat", (_name, most, ask) => {
  it("is shown the last messages, oldest first, then the question", async () => {
    chatted(30);
    await ask();
    const { talk, roles } = shown();
    expect(talk).toHaveLength(most + 1);
    expect(talk.slice(-3)).toEqual(["question 30", "answer 30", "And the second one?"]);
    expect(talk[0]).toBe(`question ${31 - most / 2}`);
    expect(roles.slice(0, 2)).toEqual(["user", "assistant"]);
  });

  it("is told that the beginning is missing, and only then", async () => {
    chatted(most / 2);
    await ask();
    expect(shown().talk).toHaveLength(most + 1);
    expect(shown().system).not.toContain(CHAT_CUT);
    h.sent = [];
    await ask(); // the question above and its answer are two more
    expect(shown().talk[0]).toBe("question 2");
    expect(shown().system).toContain(CHAT_CUT);
  });

  it("never opens with an answer whose question was cut off", async () => {
    chatted(30);
    // One that failed: a question nobody answered puts the cut in the middle of a pair.
    rows("ai_help_messages").push({ id: 999, conversationId: CHAT, role: "user", body: "did that work?", createdAt: new Date() });
    await ask();
    const { talk, roles } = shown();
    expect(roles[0]).toBe("user");
    expect(talk).toHaveLength(most); // one fewer: the answer that would have opened it
    expect(talk.slice(-2)).toEqual(["did that work?", "And the second one?"]);
  });

  it("reads this chat and no other", async () => {
    chatted(2);
    chatted(3, 51, "other ");
    await ask();
    expect(shown().talk).toEqual(["question 1", "answer 1", "question 2", "answer 2", "And the second one?"]);
  });
});
