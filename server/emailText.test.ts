/**
 * The words of a received email (2026-12-31): an email that comes as HTML only
 * is stored, shown, searched and judged by its words, and one with a picture
 * in its signature fits the column. Runs the real save path on a fake
 * database; the emails are made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "c".repeat(64);
  return { db: null as any, wsId: 2, llm: [] as any[], signals: [] as any[], provider: [] as any[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./_core/activeMembers", async (a) => ({
  ...(await a<typeof import("./_core/activeMembers")>()),
  activeOwnerOrNull: async (_ws: number, u: number | null | undefined) => u ?? null,
  workspaceNotifyUserId: async () => 1,
}));
vi.mock("./campaignCounters", async (a) => ({ ...(await a<typeof import("./campaignCounters")>()), bumpCampaignCounter: async () => {} }));
vi.mock("./routers/are/execution", async (a) => ({
  ...(await a<typeof import("./routers/are/execution")>()),
  processSignal: async (...args: any[]) => { h.signals.push(args); },
}));
vi.mock("./lib/unipile", async (a) => ({
  ...(await a<typeof import("./lib/unipile")>()),
  listEmails: async () => ({ items: h.provider }),
}));
vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async (params: any) => {
    h.llm.push(params);
    return { choices: [{ message: { content: JSON.stringify({ replyClass: "willing_to_meet", sentiment: "positive", confidence: 90, reasoning: "", suggestedReply: "", returnsAt: "" }) } }] };
  },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { processInboundReply } from "./inboundReplyPoller";
import { classifyReply } from "./services/replyClassifier";
import { emailText, replyText, storableBodies } from "./services/emailText";
import { waitingOnYou } from "./services/waitingOnYou";
import { UnipileMailAdapter } from "./unipileMailAdapter";

const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = () => appRouter.createCaller({
  user: { id: 1, openId: "u1", email: "u1@lsi.example", name: "Sam Rep", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": "2" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

/** What Outlook sends: thousands of characters of styling before the first word, and no plain-text part. */
const WORDS = "Hi Sam,\n\nYes, let's talk. Tuesday at 2 works for me & the team.\n\nPat";
const STYLING = `<!--[if gte mso 9]><xml><o:shapedefaults v:ext="edit" spidmax="1026" /></xml><![endif]-->`
  + `<style><!-- @font-face {font-family:"Cambria Math"; panose-1:2 4 5 3 5 4 6 3 2 4;} ${"p.MsoNormal, li.MsoNormal {margin:0in; font-size:11.0pt;} ".repeat(60)} --></style>`;
const OUTLOOK = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta charset="utf-8"><title>Re</title>${STYLING}</head>`
  + `<body lang="EN-US"><div class="WordSection1"><p class="MsoNormal">Hi Sam,<o:p></o:p></p><p class="MsoNormal"><o:p>&nbsp;</o:p></p>`
  + `<p class="MsoNormal">Yes, let&#8217;s talk. Tuesday at 2 works for me &amp;\r\n the team.</p><p class="MsoNormal">&nbsp;</p><p class="MsoNormal">Pat</p></div></body></html>`;
const PLAIN_WORDS = WORDS.replace("let's", "let’s");
const LOGO = `data:image/png;base64,${"iVBORw0KGgo+/A=".repeat(6000)}`;

const mail = (over: Partial<Parameters<typeof processInboundReply>[0]> = {}) => processInboundReply({
  workspaceId: 2, sendingAccountId: 11, userId: 1, fromEmail: "pat@pike.example", fromName: "Pat Pike",
  subject: "Re: Hello", bodyText: "", bodyHtml: OUTLOOK, messageId: `<m${Math.random()}@pike>`,
  inReplyTo: "", references: "", receivedAt: new Date(), ...over,
});

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { 2: "admin" }, wsId: () => h.wsId });
  h.llm = [];
  h.signals = [];
  rows("workspaces").push({ id: 2, name: "LSI Media" });
  rows("users").push({ id: 1, name: "Sam Rep", email: "sam@lsi.example" });
  rows("sending_accounts").push({ id: 11, workspaceId: 2, name: "Sam", fromEmail: "sam@lsi.example", enabled: true });
  rows("contacts").push({ id: 40, workspaceId: 2, firstName: "Pat", lastName: "Pike", email: "pat@pike.example", title: "COO", accountId: null });
});

describe("an email's HTML as its words", () => {
  it("an Outlook email: none of its styling, all of its words, line by line", () => {
    expect(OUTLOOK.indexOf("Hi Sam")).toBeGreaterThan(3000);
    expect(emailText(OUTLOOK)).toBe(PLAIN_WORDS);
  });
  it("lists, tables, marks and links read naturally, and hidden padding goes", () => {
    expect(emailText("<div>One&nbsp;&ndash; two</div><ul><li>First</li><li>Second</li></ul>")).toBe("One – two\n\n- First\n\n- Second");
    expect(emailText("<table><tr><td>Total</td><td>$5</td></tr></table>")).toBe("Total $5");
    expect(emailText('See <a href="https://safelinks.example/?url=aHR0cHM6">the plan</a>.')).toBe("See the plan.");
    expect(emailText("Hello&zwnj;&#8203;&#847;\u200B there &bogus; &#0; &#xD800;")).toBe("Hello there &bogus;");
  });
  it("one cut short in its styling gives what came before it; one with no </head> keeps its words", () => {
    expect(emailText("<p>Hi</p><style>p {margin:0}")).toBe("Hi");
    expect(emailText("<p>Hi</p><!-- cut")).toBe("Hi");
    expect(emailText("<html><head><meta charset=x><style>p{}</style><body><p>Still here</p>")).toBe("Still here");
    expect(emailText("<header>Kept</header>")).toBe("Kept");
    expect(emailText(null)).toBe("");
  });
  it("a hostile one can't hold the server up", () => {
    for (const piece of ["<style>", "<!--", "<head ", "<br ", "<li ", "</p ", "<", "&a", "data:a/b;base64,", "<title><style>"]) {
      const t0 = performance.now();
      emailText(piece.repeat(Math.ceil(400_000 / piece.length)));
      expect(performance.now() - t0, piece).toBeLessThan(1500);
    }
  });
});

describe("the outside-mail warning", () => {
  const alert = "[SECURITY Alert: Please use caution - This email originated from outside of Example Inc. DO NOT click links.]";
  it("is left out of what they said, in brackets or on a line of its own", () => {
    expect(replyText({ bodyText: `${alert}\n\nYes please.` })).toBe("Yes please.");
    expect(replyText({ bodyText: "CAUTION: External sender. Think before you click.\n\nYes please." })).toBe("Yes please.");
    expect(replyText({ bodyHtml: `<p>${alert}</p><p>Yes please.</p>` })).toBe("Yes please.");
  });
  it("their own words are never taken for one, and a warning alone still shows", () => {
    for (const own of ["[Attached: the plan]\nHere it is.", "This email is to confirm Tuesday.\nPat", "Warning: we are closed Monday.\nPat", "External review is done.\nPat"]) {
      expect(replyText({ bodyText: own })).toBe(own);
    }
    expect(replyText({ bodyText: alert })).toBe(alert);
  });
  it("a text part wins over the HTML; a blank one doesn't", () => {
    expect(replyText({ bodyText: "From the text", bodyHtml: "<p>From the HTML</p>" })).toBe("From the text");
    expect(replyText({ bodyText: " \r\n ", bodyHtml: "<p>From the HTML</p>" })).toBe("From the HTML");
  });
});

describe("what the columns can hold", () => {
  const bytes = (s: string) => Buffer.byteLength(s, "utf8");
  it("a logo in the signature goes, the words around it stay", () => {
    const s = storableBodies({ bodyText: "", bodyHtml: `<p>Yes</p><img src="${LOGO}"><p>Pat</p>` });
    expect(s.bodyHtml).toBe('<p>Yes</p><img src=""><p>Pat</p>');
    expect(s.bodyText).toBe("Yes\nPat");
  });
  it("a very long thread is cut at a whole character, under the 65,535 bytes a column holds", () => {
    const s = storableBodies({ bodyText: "é€😀".repeat(20_000), bodyHtml: `<p>${"é€😀".repeat(20_000)}</p>` });
    for (const b of [s.bodyText, s.bodyHtml]) {
      expect(bytes(b)).toBeLessThanOrEqual(65_535);
      expect(bytes(b)).toBeGreaterThan(64_000);
      expect(b).not.toContain("\uFFFD");
    }
  });
  it("an ordinary email is stored exactly as it came", () => {
    const d = { bodyText: "Hi  there\r\n", bodyHtml: `<p>Hi</p><img src="data:image/gif;base64,R0lGOD=">` };
    expect(storableBodies(d)).toEqual(d);
  });
});

describe("a reply that comes as HTML only", () => {
  const campaignPerson = () => rows("prospect_queue").push({ id: 70, workspaceId: 2, campaignId: 9, email: "pat@pike.example" });

  it("is saved with its words, and the timeline, the campaign and the reply reader get them", async () => {
    campaignPerson();
    await mail();
    const saved = rows("email_replies").at(-1);
    expect(saved.bodyText).toBe(PLAIN_WORDS);
    expect(saved.bodyHtml).toBe(OUTLOOK);
    expect(rows("activities").find((a) => a.relatedType === "contact")?.body).toBe(PLAIN_WORDS);
    expect(h.signals.at(-1)[4].body).toBe(PLAIN_WORDS);
    await classifyReply(2, saved);
    expect(h.llm.at(-1).messages[0].content).toContain("Tuesday at 2 works for me");
    expect(h.llm.at(-1).messages[0].content).not.toContain("MsoNormal");
  });
  it("with a logo, a long subject and a long name, it still fits", async () => {
    await mail({ bodyHtml: `<p>Yes</p><img src="${LOGO}">`, subject: "s".repeat(900), fromName: "n".repeat(300) });
    const saved = rows("email_replies").at(-1);
    expect(Buffer.byteLength(saved.bodyHtml, "utf8")).toBeLessThan(65_535);
    expect(saved).toMatchObject({ bodyText: "Yes" });
    expect(saved.subject).toHaveLength(500);
    expect(saved.fromName).toHaveLength(200);
  });
  it("one saved before this, with no text, reads the same everywhere a person looks", async () => {
    rows("email_replies").push({
      id: 500, workspaceId: 2, sendingAccountId: 11, userId: 1, fromEmail: "pat@pike.example", fromName: "Pat Pike", subject: "Re: Hello",
      bodyText: "", bodyHtml: OUTLOOK, contactId: 40, leadId: null, accountId: null, draftId: null, campaignId: 9, prospectQueueId: 70, replyClass: null,
      handledAt: null, receivedAt: new Date(Date.now() - 3600_000), createdAt: new Date(),
    });
    await classifyReply(2, rows("email_replies").at(-1));
    expect(h.llm.at(-1).messages[0].content).toContain("Tuesday at 2 works for me");
    const [listed] = await caller().conversations.list({});
    expect(listed).toMatchObject({ id: 500, bodyText: PLAIN_WORDS });
    // The page never shows the HTML, and a long list of it is megabytes.
    expect(listed).not.toHaveProperty("bodyHtml");
    const one = await caller().conversations.get({ id: 500 });
    expect(one).toMatchObject({ id: 500, bodyText: PLAIN_WORDS });
    expect(one).not.toHaveProperty("bodyHtml");
    const [waiting] = await waitingOnYou(h.db, 2, { userId: 1 });
    expect(waiting.preview).toBe(PLAIN_WORDS.replace(/\s+/g, " "));
  });
});

describe("the Mailbox, for an account that sends no plain text", () => {
  const open = async () => {
    h.provider = [{ id: "e1", thread_id: "t1", subject: "Hello", date: new Date().toISOString(), from_attendee: { identifier: "pat@pike.example", display_name: "Pat Pike" }, to_attendees: [], body: OUTLOOK, read_date: null }];
    return new UnipileMailAdapter({ id: 11, unipileAccountId: "U1", workspaceId: 2 } as any).getThread("t1");
  };
  it("a message carries its words as well as its HTML", async () => {
    const [m] = await open();
    expect(m.bodyText).toBe(PLAIN_WORDS);
    expect(m.bodyHtml).toBe(OUTLOOK);
  });
  it("and the AI drafting an answer is given them", async () => {
    const [m] = await open();
    rows("sending_accounts")[0].userId = 1;
    await caller().mailbox.aiDraftReply({ accountId: 11, messages: [{ fromEmail: m.fromEmail, fromName: m.fromName, subject: m.subject, bodyText: m.bodyText }] });
    const asked = h.llm.at(-1).messages.at(-1).content;
    expect(asked).toContain("Tuesday at 2 works for me");
  });
});
