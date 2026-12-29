/**
 * "(unknown)" is never printed (owner, 2026-12-29).
 *
 * Velocity stores "(unknown)" where a person has no last name on file, and
 * scrapers leave "<UNKNOWN>". Campaign emails cleaned both; a sequence, a
 * one-off email to a contact or a lead, and a meeting invite printed them:
 * "Dear Jon (unknown)".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, sent: [] as any[], prompts: [] as string[], invites: [] as any[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./sendLimits", async (a) => ({ ...(await a<typeof import("./sendLimits")>()), assertSendAllowed: async () => {} }));
vi.mock("./mergeVars", async (a) => ({ ...(await a<typeof import("./mergeVars")>()), resolveBookingUrl: async () => "" }));
vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async (o: any) => { h.prompts.push(JSON.stringify(o.messages)); throw new Error("no model in tests"); },
}));
vi.mock("./emailAdapter", async (a) => ({
  ...(await a<typeof import("./emailAdapter")>()),
  createEmailAdapter: () => ({ sendEmail: async (input: unknown) => { h.sent.push(input); return { messageId: "m1" }; } }),
}));

import { isPlaceholderToken, printableName } from "@shared/fieldHygiene";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { applyMerge } from "./areEngine";
import { resolveMergeVars } from "./mergeVars";
import { deliverEmailDraft } from "./routers/sequences";
import { createMeetingProposal } from "./services/meetingScheduler";
import { generatePatterns } from "./services/scraper/emailPatterns";
import { generateInviteNote } from "./services/socialAutopilot";
import { dealRecipient } from "./services/relationshipHealth";

const WS = 2;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "a@lsi.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
  h.sent = []; h.prompts = [];
  rows("workspaces").push({ id: WS, name: "LSI", slug: "lsi", ownerUserId: 1, archivedAt: null, plan: "trial" });
  rows("users").push({ id: 1, name: "A", email: "a@lsi.example", emailSignature: null });
  rows("workspace_settings").push({ workspaceId: WS, blockInvalidEmailsFromSequences: false, outboundPaused: false });
  rows("sending_accounts").push({ id: 5, workspaceId: WS, userId: 1, ownerUserId: 1, enabled: true, provider: "smtp", fromEmail: "a@lsi.example", fromName: "A", name: "A", connectionStatus: "connected", dailySendLimit: 500, isDefault: true });
  const who = { workspaceId: WS, firstName: "Jon", lastName: "(unknown)", title: "Clerk" };
  rows("contacts").push({ id: 8, ...who, email: "jon@elm.example", accountId: null });
  rows("leads").push({ id: 70, ...who, email: "jon@elm.example", company: "Elm", ownerUserId: 1, status: "new" });
});

describe("a name as it may be printed", () => {
  it("leaves out whatever only marks a missing part", () => {
    for (const last of ["(unknown)", "<UNKNOWN>", "unknown", "N/A", "none", "—", "(company)", "(prospect)", "[not found]", "", null, undefined]) expect(printableName("Jon", last), String(last)).toBe("Jon");
    expect(printableName("<UNKNOWN>", "<UNKNOWN>")).toBe("");
    expect(printableName("(company)", "(unknown)")).toBe("");
  });
  it("cleans one that was joined and stored earlier", () => {
    expect(printableName("Jon (unknown)")).toBe("Jon");
    expect(printableName("<UNKNOWN> <UNKNOWN>")).toBe("");
  });
  it("keeps real names, however short or odd", () => {
    expect(printableName(" Jon ", "Pine")).toBe("Jon Pine");
    for (const last of ["Na", "Null", "Ng", "Unknownski", "Pine (Elm)", "O'Pine", "Pine-Elm"]) expect(printableName("Jon", last), last).toBe(`Jon ${last}`);
    expect(isPlaceholderToken("NA")).toBe(true);
    expect(printableName("Jon", "NA")).toBe("Jon");
  });
});

describe("every email that fills in a name", () => {
  const body = "Dear {{fullName}}, [{{firstName}}] [{{lastName}}] [{{lastName|friend}}]";
  const right = "Dear Jon, [Jon] [] [friend]";
  const text = () => String(h.sent[0]?.textBody ?? h.sent[0]?.bodyText ?? h.sent[0]?.text ?? h.sent[0]?.bodyHtml ?? h.sent[0]?.html ?? JSON.stringify(h.sent[0]));

  it("the preview, and a campaign", () => {
    expect(resolveMergeVars(body, { contact: { firstName: "Jon", lastName: "(unknown)" } } as never)).toBe(right);
    expect(applyMerge("Hi {{firstName}} {{lastName}}.", { firstName: "(company)", lastName: "(unknown)" } as never)).toBe("Hi there .");
    expect(applyMerge("Hi {{firstName}} {{lastName}}", { firstName: "Jon", lastName: "Pine" } as never)).toBe("Hi Jon Pine");
  });
  it("one to a contact, and one to a lead", async () => {
    await caller().contacts.sendAdHocEmail({ contactIds: [8], subject: "For {{fullName}}", body } as never);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].subject).toBe("For Jon");
    expect(text()).toContain(right);
    h.sent = [];
    await caller().leads.sendAdHocEmail({ leadId: 70, subject: "For {{fullName}}", body } as never);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].subject).toBe("For Jon");
    expect(text()).toContain(right);
  });
  it("a sequence's, whose own words are left alone", async () => {
    rows("email_drafts").push({
      id: 94, workspaceId: WS, subject: "For {{fullName}}", body: `${body} Your status was (unknown).`, toContactId: 8, toLeadId: null, toProspectId: null, toEmail: "jon@elm.example",
      sequenceId: null, enrollmentId: null, status: "approved", aiGenerated: false, createdByUserId: 1, createdAt: new Date(), sentAt: null, sendingAccountId: null, sendClaimedAt: null,
    });
    await deliverEmailDraft({ workspaceId: WS, userId: 1, draftId: 94 });
    expect(h.sent[0].subject).toBe("For Jon");
    expect(text()).toContain(`${right} Your status was (unknown).`);
  });
  it("a meeting invite: the name, the words and what the AI is told", async () => {
    await createMeetingProposal(WS, { ownerUserId: 1, relatedType: "contact", relatedId: 8, name: "Jon (unknown)", firstName: "Jon", email: "jon@elm.example", company: "Elm", source: "manual" } as never);
    await createMeetingProposal(WS, { ownerUserId: 1, relatedType: "contact", relatedId: 9, name: "<UNKNOWN> <UNKNOWN>", firstName: "<UNKNOWN>", email: "x@elm.example", company: "Elm", source: "manual" } as never);
    const [jon, nobody] = rows("meetings");
    expect(jon).toMatchObject({ contactName: "Jon", inviteMessage: expect.stringMatching(/^Hi Jon,/) });
    expect(nobody).toMatchObject({ contactName: "there", inviteMessage: expect.stringMatching(/^Hi there,/) });
    expect(h.prompts.length).toBeGreaterThan(0);
    expect(h.prompts.join()).not.toMatch(/unknown\)|<unknown>/i);
  });
  it("a LinkedIn invitation", async () => {
    expect(await generateInviteNote(WS, { name: "<UNKNOWN> <UNKNOWN>" })).toMatch(/^Hi there,/);
    expect(await generateInviteNote(WS, { name: "Jon (unknown)" })).toMatch(/^Hi Jon,/);
  });
});

describe("what the AI is told, and the messages with no test of their own above", () => {
  it("a follow-up on a deal", async () => {
    rows("contacts")[0].accountId = 30;
    expect(await dealRecipient(h.db, WS, { accountId: 30, deal: null } as never)).toMatchObject({ id: 8, name: "Jon" });
  });
  it("each of them takes the name from the one rule", () => {
    const uses: Array<[string, string, number]> = [
      ["routers/are/prospects.ts", "- Name: ${printableName(", 3],
      ["routers/are/signalEnhancement.ts", "Prospect: ${printableName(firstName, prospect.lastName)}", 1],
      ["routers/sequences.ts", "Recipient: ${printableName(", 2],
      ["routers/emailAssist.ts", "Recipient: ${printableName(input.recipientName)}", 1],
      ["routers/aiPipeline.ts", "const fullName = printableName(firstName, lastName);", 1],
      ["routers/aiPipeline.ts", 'Hi ${printableName(firstName) || "there"},', 1],
      ["services/referralHandler.ts", "const fullName = printableName(extracted.name)", 1],
      ["services/followUpAutopilot.ts", "toName: printableName(m.contactName) || null", 1],
      ["services/meetingReminders.ts", 'const name = printableName(m.contactName) || "there";', 1],
      ["services/meetingScheduler.ts", "name: printableName(m.contactName) || undefined }] : undefined", 1],
      ["services/voiceRelay.ts", "person.name = printableName(person.name) || null;", 1],
    ];
    for (const [file, text, times] of uses) expect(readFileSync(join(__dirname, file), "utf8").split(text).length - 1, `${file}: ${text}`).toBe(times);
  });
});

describe("a guessed address", () => {
  it("is not made from a missing last name", () => {
    for (const last of ["(unknown)", "<UNKNOWN>", "n/a", ""]) expect(generatePatterns("Jon", last, "elm.example"), last).toEqual([]);
    expect(generatePatterns("Jon", "Pine", "elm.example").map((p) => p.email)).toContain("jon.pine@elm.example");
  });
});
