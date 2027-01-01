/**
 * A form filled in wrongly answers with a sentence (2026-12-31). The error a
 * refused call carries is the checker's list as JSON, and some 790 places
 * show an error's message as it comes.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { inputMessage, type InputIssue } from "@shared/inputMessage";
import { checkerIssues, memberMessage } from "./_core/memberError";
import { appRouter } from "./routers";
import { readableErrorMessage } from "../client/src/lib/trpcErrorMessage";

const say = (schema: z.ZodType, value: unknown, labels?: Record<string, string>) => {
  const r = schema.safeParse(value);
  if (r.success) throw new Error("nothing was refused");
  return inputMessage(r.error.issues as InputIssue[], labels);
};
const field = (key: string, type: z.ZodType, value: unknown) => say(z.object({ [key]: type }), { [key]: value });

/** What only a checker would say. */
const CHECKER = /expected (?:string|number|array|object|boolean|int|one of|nonoptional|record|date)|received |undefined|\bNaN\b|>=|<=|[{}[\]]|"code"|Invalid (?:input|option|string)|must match pattern/;

describe("the sentences", () => {
  it.each<[string, string, z.ZodType, unknown]>([
    ["Fill in the first name.", "firstName", z.string().min(1), ""],
    ["Fill in the first name.", "firstName", z.string(), undefined],
    ["Fill in the job title.", "jobTitle", z.string(), null],
    ["The note is too long: 5,000 characters at most.", "note", z.string().max(5000), "x".repeat(5001)],
    ["The search needs at least 2 characters.", "search", z.string().min(2), "a"],
    ["The country must be exactly 2 characters.", "country", z.string().length(2), "USA"],
    ["Check the email: it doesn't look like a full email address.", "email", z.string().email(), "someone@"],
    ["The recipient must be an email address.", "recipient", z.string().email(), "someone"],
    ["The web address must be a full web address, starting with https://.", "url", z.string().url(), "example.com"],
    ["The daily limit must be 40 or less.", "dailyLimit", z.number().max(40), 90],
    ["The daily limit must be 1 or more.", "dailyLimit", z.number().min(1), 0],
    ["The amount must be more than 0.", "amount", z.number().positive(), 0],
    ["The amount must be a number.", "amount", z.number(), "12"],
    ["Fill in the amount.", "amount", z.number(), null],
    ["The seats must be a whole number.", "seats", z.number().int(), 1.5],
    ["The score must be a multiple of 5.", "score", z.number().multipleOf(5), 3],
    ["Choose the campaign.", "campaignId", z.number(), undefined],
    ["Choose the campaign.", "campaignId", z.number().positive(), 0],
    ["Nothing is chosen for the campaigns.", "campaignIds", z.array(z.number()).min(1), []],
    ["Nothing is chosen for the attendees.", "attendeesIds", z.array(z.number()).min(1), []],
    ["Fill in the \"to\" field.", "to", z.string().min(1), ""],
    ["The Revenue Engine minimum ICP score must be 100 or less.", "areMinIcpScore", z.number().max(100), 101],
    ["The tags: 2 at most.", "tags", z.array(z.string()).max(2), ["a", "b", "c"]],
    ["Choose one of the options for the stage.", "stage", z.enum(["won", "lost"]), "maybe"],
    ["Check the due date: we can't read it as a date.", "dueAt", z.string().datetime(), "soon"],
    ["Check the start time: something isn't right there.", "startTime", z.string().regex(/^\d\d:\d\d$/), "noon"],
    ["The LinkedIn web address must be a full web address, starting with https://.", "linkedinUrl", z.string().url(), "in/someone"],
    ["Check the body: something isn't right there.", "body", z.string(), 5],
    ["Check the body: something isn't right there.", "body", z.string().refine(() => false), "x"],
  ])("%s", (sentence, key, type, value) => {
    expect(field(key, type, value)).toBe(sentence);
  });

  it("wording somebody wrote for a check is kept as written", () => {
    expect(field("name", z.string().min(1, "Give the list a name"), "")).toBe("Give the list a name");
    expect(field("day", z.string().regex(/^x$/, "Pick a day"), "y")).toBe("Pick a day");
    expect(say(z.object({ a: z.string() }).refine(() => false, "Choose one audience."), { a: "x" })).toBe("Choose one audience.");
  });

  it("says which one, in a list", () => {
    const steps = z.object({ steps: z.array(z.object({ subject: z.string().min(1) })) });
    expect(say(steps, { steps: [{ subject: "Hello" }, { subject: "" }] })).toBe("Fill in the subject (number 2).");
    expect(field("emails", z.array(z.string().email()), ["a@example.com", "b"])).toBe("Check the emails (number 2): it doesn't look like a full email address.");
  });

  it("several at once: three, then how many more, and none twice", () => {
    const form = z.object({ a: z.string().min(1), b: z.string().min(1, "Name the event"), c: z.string().min(1), d: z.string().min(1), e: z.string().min(1) });
    expect(say(form, { a: "", b: "", c: "", d: "", e: "" })).toBe("Fill in the a. Name the event. Fill in the c. And 2 more.");
    expect(say(z.object({ a: z.string().min(1), b: z.string().min(1) }), { a: "", b: "" })).toBe("Fill in the a. Fill in the b.");
    expect(say(z.object({ name: z.string().min(1).regex(/x/) }), { name: "" })).toBe("Fill in the name.");
    expect(inputMessage([{ code: "too_small", origin: "string", minimum: 1, path: ["name"] }, { code: "too_small", origin: "string", minimum: 1, path: ["name"] }])).toBe("Fill in the name.");
  });

  it("one sentence a field, unless somebody worded each (2027-01-01)", () => {
    const link = z.union([z.string().url().refine((u) => /^https:/.test(u), "Use an https:// meeting link"), z.literal("")]);
    expect(field("meetingUrl", link, "zoom.us/j/1")).toBe("The meeting web address must be a full web address, starting with https://.");
    expect(field("meetingUrl", link, "http://zoom.us/j/1")).toBe("Use an https:// meeting link");
    const password = z.string().min(10, "Use at least 10 characters.").regex(/\d/, "Add a number.");
    expect(field("password", password, "short")).toBe("Use at least 10 characters. Add a number.");
  });

  it("nothing a person typed: reload the page", () => {
    expect(say(z.object({ a: z.string() }), undefined)).toBe("This page may be out of date. Reload it and try again.");
    expect(say(z.object({}).strict(), { extra: 1 })).toBe("This page may be out of date. Reload it and try again.");
    expect(field("item", z.object({}).strict(), { extra: 1 })).toBe("This page may be out of date. Reload it and try again.");
    expect(inputMessage([])).toBe("This page may be out of date. Reload it and try again.");
  });

  it("a page's own name for a field is used as it is", () => {
    const err = { message: "The firmo title weight must be 40 or less.", data: { inputIssues: [{ origin: "number", code: "too_big", maximum: 40, inclusive: true, path: ["firmoTitleWeight"], message: "Too big: expected number to be <=40" }] } };
    expect(readableErrorMessage(err, { firmoTitleWeight: "Title seniority weight" })).toBe("Title seniority weight must be 40 or less.");
    expect(readableErrorMessage({ message: "Not allowed" }, {})).toBe("Not allowed");
    expect(readableErrorMessage({ message: "Not allowed", data: { inputIssues: null } }, {})).toBe("Not allowed");
  });
});

describe("which errors are a refused form", () => {
  const zodError = z.object({ name: z.string() }).safeParse({}).error!;
  it("a call's own input, and nothing else", () => {
    expect(checkerIssues(new TRPCError({ code: "BAD_REQUEST", cause: zodError }))).toMatchObject({ refused: true, issues: [{ path: ["name"] }] });
    // Our own code checked something of its own: not the member's to put right.
    expect(checkerIssues(new TRPCError({ code: "INTERNAL_SERVER_ERROR", cause: zodError }))).toMatchObject({ refused: false });
    // Somebody worded it.
    expect(checkerIssues(new TRPCError({ code: "BAD_REQUEST", message: "Pick a day.", cause: zodError }))).toBeNull();
    expect(checkerIssues(new TRPCError({ code: "BAD_REQUEST", message: "Pick a day." }))).toBeNull();
    expect(checkerIssues(zodError)).toBeNull();
  });
  it("the assistant still reads the list: it needs the exact names to correct its next call", () => {
    expect(memberMessage(zodError)).toContain('"name"');
  });
});

describe("every form the app has", () => {
  const procedures = Object.entries((appRouter as unknown as { _def: { procedures: Record<string, { _def: { inputs?: unknown[] } }> } })._def.procedures);
  const values = [undefined, null, "", "x", "x".repeat(70_000), -1, 1.5, 1e15, true, [], [null], {}, { a: 1 }];

  it("answers a wrong value with words, never the checker's own", () => {
    let refused = 0;
    const bad: string[] = [];
    for (const [path, p] of procedures) {
      for (const schema of (p._def.inputs ?? []) as z.ZodType[]) {
        if (typeof schema?.safeParse !== "function") continue;
        const keys = Object.keys((schema as { shape?: object }).shape ?? {});
        for (const v of [undefined, {}, ...values.map((x) => Object.fromEntries(keys.map((k) => [k, x])))]) {
          const r = schema.safeParse(v);
          if (r.success) continue;
          refused++;
          for (const i of r.error.issues) {
            const text = inputMessage([i as InputIssue]);
            if (CHECKER.test(text) || text.length > 300) bad.push(`${path}: ${text.slice(0, 200)}`);
          }
        }
      }
    }
    expect([...new Set(bad)]).toEqual([]);
    // The walk really reached the app: well over a thousand calls take input.
    expect(refused).toBeGreaterThan(5_000);
  });
});
