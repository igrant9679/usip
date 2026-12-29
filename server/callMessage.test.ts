/**
 * Calls from customers (owner ask 2026-12-29): the agent works out what the
 * call is about instead of steering everyone to a meeting, takes a message,
 * and the message becomes one task and one notice.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { contacts, customers, notifications, tasks, voiceCalls } from "../drizzle/schema";

type Row = Record<string, any>;
const h = vi.hoisted(() => ({ call: null as any, inserts: [] as any[], customer: null as any, accountId: null as number | null }));
const fakeDb = {
  select: () => ({
    from: (table: unknown) => {
      const rows = () => (table === voiceCalls ? [h.call] : table === customers ? (h.customer ? [h.customer] : []) : table === contacts ? [{ accountId: h.accountId }] : []);
      const q: any = { where: () => q, limit: async () => rows() };
      return q;
    },
  }),
  insert: (table: unknown) => ({ values: async (v: Row) => { h.inserts.push({ table, v }); return [{ insertId: 1 }, []]; } }),
  update: () => ({
    set: (v: Row) => ({
      where: async () => {
        if ("messageFiledAt" in v && (!h.call.message || h.call.messageFiledAt)) return [{ affectedRows: 0 }, []];
        Object.assign(h.call, v);
        return [{ affectedRows: 1 }, []];
      },
    }),
  }),
};
vi.mock("./db", () => ({ getDb: async () => fakeDb }));
vi.mock("./_core/activeMembers", () => ({ activeOwnerOrNull: async (_w: number, id: number | null) => id, workspaceNotifyUserId: async () => 99 }));

import { callerIsCustomer, fileCallMessage, messageFromArgs } from "./services/callMessage";
import { buildCallInstructions, callTools } from "./services/voiceCallScript";

const NOW = Date.parse("2026-12-29T18:00:00Z");
const MSG = { name: "Dana Lee", number: "+14155550100", about: "The November invoice is wrong", bestTime: "after two", urgent: false };
const filed = (t: unknown) => h.inserts.filter((i) => i.table === t).map((i) => i.v);

beforeEach(() => {
  h.call = { id: 5, workspaceId: 2, userId: 7, message: { ...MSG }, messageFiledAt: null, testedByUserId: null, relatedType: "contact", relatedId: 31 };
  h.inserts = []; h.customer = null; h.accountId = null;
});

describe("taking the message", () => {
  it("uses the number they rang from unless they give another", () => {
    expect(messageFromArgs({ name: "Dana", about: "Invoice", urgent: true }, "14155550100"))
      .toEqual({ message: { name: "Dana", number: "+14155550100", about: "Invoice", bestTime: null, urgent: true } });
    expect((messageFromArgs({ about: "Invoice", callback_number: "(703) 797 1086" }, "14155550100") as any).message.number).toBe("+17037971086");
  });
  it("sends the agent back for what is missing", () => {
    expect(messageFromArgs({ about: "  " }, "14155550100")).toHaveProperty("error");
    expect(messageFromArgs({ about: "x", callback_number: "797 1086" }, "14155550100")).toHaveProperty("error");
    expect((messageFromArgs({ about: "x" }, "anonymous") as any).error).toContain("hidden");
    expect((messageFromArgs({ about: "x" }, null) as any).error).toContain("hidden");
  });
  it("only a plain true is urgent", () => {
    expect((messageFromArgs({ about: "x", urgent: "no" }, "14155550100") as any).message.urgent).toBe(false);
  });
});

describe("what comes of it", () => {
  it("one task to call back, and one notice with the number", async () => {
    expect(await fileCallMessage(5, NOW)).toBe(true);
    expect(filed(tasks)).toEqual([expect.objectContaining({
      title: "Call Dana Lee back: The November invoice is wrong", type: "call", priority: "high", status: "open",
      ownerUserId: 7, relatedType: "contact", relatedId: 31, dueAt: new Date(NOW + 86_400_000),
    })]);
    expect(filed(tasks)[0].description).toContain("Number: +1 415-555-0100\nBest time: after two");
    expect(filed(notifications)).toEqual([expect.objectContaining({ userId: 7, title: "Message from Dana Lee", relatedType: "voice_call", relatedId: 5 })]);
  });
  it("an urgent one is due now, and says so", async () => {
    h.call.message.urgent = true;
    await fileCallMessage(5, NOW);
    expect(filed(tasks)[0]).toMatchObject({ priority: "urgent", dueAt: new Date(NOW) });
    expect(filed(notifications)[0].title).toBe("Urgent message from Dana Lee");
  });
  it("is filed once however many times the call is closed", async () => {
    await fileCallMessage(5, NOW);
    expect(await fileCallMessage(5, NOW)).toBe(false);
    expect(h.inserts).toHaveLength(2);
  });
  it("no message, nothing filed; a test call files no task", async () => {
    h.call.message = null;
    expect(await fileCallMessage(5, NOW)).toBe(false);
    expect(h.inserts).toHaveLength(0);
    h.call.message = { ...MSG };
    h.call.testedByUserId = 7;
    await fileCallMessage(5, NOW);
    expect(filed(tasks)).toHaveLength(0);
    expect(filed(notifications)[0].title).toBe("Test call: Message from Dana Lee");
  });
});

describe("is the caller a customer?", () => {
  it("when their company is one, and has not churned", async () => {
    expect(await callerIsCustomer(2, "contact", 31)).toBe(false);
    h.accountId = 8;
    expect(await callerIsCustomer(2, "contact", 31)).toBe(false);
    h.customer = { stage: "early" };
    expect(await callerIsCustomer(2, "contact", 31)).toBe(true);
    h.customer = { stage: "churned" };
    expect(await callerIsCustomer(2, "contact", 31)).toBe(false);
    expect(await callerIsCustomer(2, null, null)).toBe(false);
  });
});

describe("what the agent is told on a call it answers", () => {
  const base = { agentName: "Elsi", ownerName: "Idris Grant", companyName: "LSI Media", canBook: true, canSearch: true };
  const inbound = buildCallInstructions({ ...base, direction: "inbound" });

  it("finds out the reason first, and does what suits it", () => {
    expect(inbound).toContain("Find out who is calling and what they need");
    for (const kind of ["Help with something they already have from us", "A bill, a payment or a refund", "A complaint", "Interested in what we offer", "Anything else"]) {
      expect(inbound).toContain(`   - ${kind}`);
    }
    expect(inbound).toContain("Offer a meeting only to someone interested in what we offer, or who asks for one.");
    expect(inbound).not.toContain("If they would like to talk further, offer a 30-minute meeting");
  });
  it("never settles money on the phone", () => {
    expect(inbound).toContain("never agree to a refund, a credit or a new due date");
    expect(inbound).toContain("Never take card or bank details");
  });
  it("can still book for someone who wants to buy, and takes a message when it cannot", () => {
    expect(inbound).toContain("suggest a 30-minute meeting with Idris Grant. To book: call find_meeting_times");
    const noCalendar = buildCallInstructions({ ...base, canBook: false, direction: "inbound" });
    expect(noCalendar).toContain("take a message so Idris Grant can follow up");
    expect(noCalendar).not.toContain("find_meeting_times");
  });
  it("knows an existing customer", () => {
    const person = { name: "Dana Lee", company: "Acme" };
    expect(buildCallInstructions({ ...base, direction: "inbound", person: { ...person, customer: true } })).toContain("Already a customer of ours: yes\nFACTS>>");
    expect(buildCallInstructions({ ...base, direction: "inbound", person: { ...person, customer: false } })).not.toContain("Already a customer");
  });
  it("calls we place are as they were: no triage, no message tool", () => {
    const outbound = buildCallInstructions({ ...base, direction: "outbound" });
    expect(outbound).not.toContain("take_message");
    expect(outbound).not.toContain("A bill, a payment or a refund");
    const results = (tools: any[]) => tools.find((t) => t.name === "end_call").parameters.properties.result.enum;
    expect(callTools(true, true).map((t) => t.name)).not.toContain("take_message");
    expect(results(callTools(true))).not.toContain("message_taken");
    const answering = callTools(true, true, { messages: true });
    expect(answering.map((t) => t.name)).toContain("take_message");
    expect(results(answering)).toEqual(expect.arrayContaining(["answered", "message_taken"]));
  });
});
