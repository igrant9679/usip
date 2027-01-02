/**
 * What Settings → Sharing and the settings pages show (owner, 2026-12-31): a
 * tick for every mailbox and group of settings under every workspace, "just
 * like it works with sharing the Keys", and whose the followed settings are.
 * The rules behind them: lentMailboxes, sharedInbox and sharedSettings tests.
 */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ admin: true, followed: [] as unknown, groups: [] as unknown, boxes: undefined as unknown }));
vi.mock("@/lib/trpc", () => {
  const mutation = { useMutation: () => ({ mutate: () => {}, isPending: false }) };
  return { trpc: {
    useUtils: () => ({ invalidate: async () => {} }),
    sendingAccounts: { delete: mutation },
    voiceAgents: { remove: mutation },
    workspaceSharing: {
      mailboxes: { useQuery: () => ({ data: h.boxes, isLoading: false, error: null }) },
      shareMailboxes: mutation, unshareMailboxes: mutation,
      voiceAgents: { useQuery: () => ({ data: undefined, isLoading: false, error: null }) }, shareVoiceAgents: mutation, unshareVoiceAgents: mutation,
      followed: { useQuery: () => ({ data: h.followed }) },
      settings: { useQuery: () => ({ data: h.groups, isLoading: false, error: null }) },
      shareSettings: mutation, unshareSettings: mutation, stopFollowing: mutation,
    },
  } };
});
vi.mock("@/hooks/useWorkspaceRole", () => ({ useWorkspaceRole: () => ({ isAdmin: h.admin }) }));
vi.mock("wouter", () => ({ Link: ({ href, children }: { href: string; children: unknown }) => createElement("a", { href }, children as never) }));

vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ current: { id: 4, name: "Lender Co" } }) }));
vi.mock("../client/src/components/usip/settings/KeySharingCard", () => ({ KeySharingCard: () => createElement("i", null, "KEYS") }));

import { FollowsNote } from "../client/src/components/usip/settings/FollowsNote";
import { FollowedSettingsCard, SettingsSharingCard } from "../client/src/components/usip/settings/SharedSettings";
import { sendgridAnswers } from "../client/src/components/usip/settings/SendgridAnswers";
import { SharingSection, shareMailboxesQuestion, stopMailboxesQuestion } from "../client/src/components/usip/settings/SharingSection";

const text = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").replace(/ ([.,])/g, "$1").trim();
const group = (id: string, label: string, more: object = {}) => ({ id, label, inText: label.toLowerCase(), what: `About ${label}.`, from: null, sharedWith: [], cannot: [], ...more });
const BORROWER = { id: 7, name: "Borrower Org" }, THIRD = { id: 2, name: "Third Media" };
const card = () => renderToStaticMarkup(createElement(SettingsSharingCard, { here: "Lender Co", workspaces: [BORROWER, THIRD] }));
/** A tick box as it stands: on, half (some of them) or off, and whether it can be pressed. */
const tick = (html: string, what: string, row: string, w: { id: number }) => {
  const b = html.match(new RegExp(`<button[^>]*id="share-${what}-${row}-${w.id}"[^>]*>`))![0];
  return `${{ true: "on", false: "off", mixed: "half" }[b.match(/aria-checked="(\w+)"/)![1] as "true"]}${/\bdisabled=""/.test(b) ? ", fixed" : ""}`;
};

beforeEach(() => { h.admin = true; h.followed = []; h.groups = []; h.boxes = undefined; });

describe("the note on a page that edits settings", () => {
  const f = (group: string, label: string, from = "Lender Co") => ({ group, label, from });

  it("is not there where nothing on the page is followed, or while that is not known", () => {
    h.followed = [f("autopilots", "Autopilots")];
    expect(renderToStaticMarkup(createElement(FollowsNote, { groups: ["company", "brand"] }))).toBe("");
    h.followed = undefined;
    expect(renderToStaticMarkup(createElement(FollowsNote, { groups: ["autopilots"] }))).toBe("");
  });

  it("says whose they are, and to an admin how to stop", () => {
    h.followed = [f("company", "Company profile"), f("brand", "Brand"), f("autopilots", "Autopilots")];
    expect(text(createElement(FollowsNote, { groups: ["company", "brand"] }))).toBe("“Company profile” and “Brand” follow Lender Co, so they are changed there. To change them here, stop following under Sharing.");
    h.admin = false;
    expect(text(createElement(FollowsNote, { groups: ["brand"] }))).toBe("“Brand” follows Lender Co, so it is changed there.");
  });

  it("names each workspace when there are two", () => {
    h.admin = false;
    h.followed = [f("region", "Time zone and currency"), f("sending", "Sending rules", "Third Media")];
    expect(text(createElement(FollowsNote, { groups: ["region", "sending"] }))).toBe("“Time zone and currency” follows Lender Co, so it is changed there. “Sending rules” follows Third Media, so it is changed there.");
  });

  it("stands on every page that edits a group", () => {
    const where: Array<[string, string]> = [
      ["components/usip/settings/BrandingSection.tsx", '["company", "brand"]'],
      ["components/usip/settings/SignatureSection.tsx", '["brand"]'],
      ["pages/usip/BrandVoice.tsx", '["brand"]'],
      ["pages/usip/Settings.tsx", '["region", "sending", "autopilots"]'],
      ["pages/usip/Settings.tsx", '["models"]'],
      ["pages/usip/Settings.tsx", '["sending"]'],
      ["pages/usip/Settings.tsx", '["autopilots"]'],
      ["pages/usip/SettingsHub.tsx", '["sending"]'],
      ["pages/usip/SettingsHub.tsx", '["campaigns"]'],
      ["pages/usip/ARESettings.tsx", '["campaigns"]'],
      ["pages/usip/WorkflowsV2.tsx", '["autopilots"]'],
    ];
    for (const [file, groups] of where) expect(readFileSync(`client/src/${file}`, "utf8"), `${file} ${groups}`).toContain(`<FollowsNote groups={${groups}}`);
  });
});

describe("the mailboxes", () => {
  const mailbox = (id: number, more: object = {}) => ({ id, fromEmail: `box${id}@lender.example`, enabled: true, dailySendLimit: 50, answers: { to: "inbox" }, cannot: null, sharedWith: [], ...more });
  const to = (...w: Array<{ id: number; name: string }>) => ({ sharedWith: w.map((x) => ({ workspaceId: x.id, name: x.name })) });
  const page = (own: unknown[], workspaces: unknown[] = [{ ...BORROWER, paused: false }, { ...THIRD, paused: false }]) => {
    h.boxes = { pausedHere: false, workspaces, own, borrowed: [] };
    return renderToStaticMarkup(createElement(SharingSection));
  };

  it("have a column for every workspace, and a tick of their own in each", () => {
    const html = page([mailbox(1, to(BORROWER)), mailbox(2, to(BORROWER, THIRD)), mailbox(3)]);
    expect([...html.matchAll(/<th scope="col"[^>]*>([^<]+)</g)].map((m) => m[1]).slice(0, 3)).toEqual(["Mailbox", "Borrower Org", "Third Media"]);
    expect([1, 2, 3].map((id) => [tick(html, "mailbox", String(id), BORROWER), tick(html, "mailbox", String(id), THIRD)])).toEqual([["on", "off"], ["on", "on"], ["off", "off"]]);
    expect(html).toContain('aria-label="Share box3@lender.example with Third Media"');
  });

  it("can be ticked all at once, which shows a dash while only some are", () => {
    expect(tick(page([mailbox(1, to(BORROWER)), mailbox(2)]), "mailbox", "all", BORROWER)).toBe("half");
    expect(tick(page([mailbox(1, to(BORROWER)), mailbox(2)]), "mailbox", "all", THIRD)).toBe("off");
    expect(tick(page([mailbox(1, to(BORROWER)), mailbox(2, to(BORROWER))]), "mailbox", "all", BORROWER)).toBe("on");
    // One mailbox needs no row for all of them.
    expect(page([mailbox(1)])).not.toContain("share-mailbox-all");
  });

  it("open folded when there are many, and all of them can still be ticked", () => {
    const many = Array.from({ length: 30 }, (_, i) => mailbox(i + 1, i === 29 ? to(BORROWER) : {}));
    const html = page(many);
    expect([...html.matchAll(/id="share-mailbox-\d+-7"/g)]).toHaveLength(6);
    expect(html).toContain("Show the other 24");
    expect(html).toContain("All 30 mailboxes");
    // One that is folded away counts for the row that stands for all of them.
    expect(tick(html, "mailbox", "all", BORROWER)).toBe("half");
    expect(page(many.slice(0, 10))).not.toContain("Show the other");
  });

  it("that can't be shared say why and are left out of all", () => {
    const own = mailbox(2, { cannot: "Somebody's own mailbox: only they send from it." });
    const html = page([mailbox(1, to(BORROWER)), own]);
    expect(tick(html, "mailbox", "2", BORROWER)).toBe("off, fixed");
    expect(html.replace(/&#x27;/g, "'")).toContain("Somebody's own mailbox: only they send from it.");
    expect(tick(html, "mailbox", "all", BORROWER)).toBe("on");
    expect(tick(page([own, { ...own, id: 3 }]), "mailbox", "all", BORROWER)).toBe("off, fixed");
  });

  it("and settings need somebody to share with; keys and what is used from others show all the same", () => {
    const html = page([mailbox(1)], []);
    expect(html).toContain("You are not an admin of any other workspace");
    expect(html).not.toContain("share-mailbox-");
    expect(html).toContain("KEYS");
  });

  it("the box says how many, for whom, and where answers go", () => {
    const target = { ...BORROWER, paused: false };
    const ask = (boxes: unknown[], paused = false) => { const q = shareMailboxesQuestion("Lender Co", paused, target, boxes as never); return `${q.title} ${text(q.description as never)}`; };
    expect(ask([mailbox(1), mailbox(2)])).toBe("Share 2 mailboxes with Borrower Org? Borrower Org can send its campaigns, sequences and other email from them. Answers come to Borrower Org's own Inbox in Velocity.");
    expect(ask([mailbox(1), mailbox(2, { answers: { to: "itself" } })])).toContain("Answers go where each mailbox sends them now, until Borrower Org sets its own Reply-to.");
    const named = mailbox(3, { answers: { to: "address", address: "pat@lender.example", orInbox: true } });
    for (const boxes of [[named], [named, mailbox(1)]]) expect(ask(boxes)).toMatch(/until Borrower Org sets its own Reply-to\. Once Borrower Org clears that Reply-to on its Sending accounts page, they come to its own Inbox in Velocity\.$/);
    expect(ask([mailbox(3, { answers: { to: "address", address: "pat@lender.example", orInbox: false } })])).toMatch(/^Share .* Answers go to pat@lender\.example, as now, until Borrower Org sets its own Reply-to\.$/);
    expect(ask([mailbox(1)], true)).toContain("Lender Co's email is paused and Borrower Org's is not");
    expect(stopMailboxesQuestion(target, [mailbox(1), mailbox(2)] as never)).toMatchObject({ title: "Stop sharing 2 mailboxes with Borrower Org?", description: "Campaigns and sequences in Borrower Org stop sending from them at once. Answers to what it already sent still come to its Inbox." });
    expect(stopMailboxesQuestion(target, [mailbox(1, { answers: { to: "itself" } })] as never).description).toBe("Campaigns and sequences in Borrower Org stop sending from it at once.");
  });
});

describe("where a SendGrid mailbox's answers go, on its form", () => {
  const off = { configured: false, replyAddress: null }, on = { configured: true, replyAddress: "r-abc@reply.lender.example" };

  it("says one thing, and the true one", () => {
    expect(sendgridAnswers("", on)).toEqual({ here: true, text: "Answers come to your Inbox in Velocity." });
    expect(sendgridAnswers(" R-abc@reply.lender.example ", on)!.here).toBe(true);
    expect(sendgridAnswers("pat@lender.example", on)).toEqual({ here: false, text: "Answers go to pat@lender.example. They show in Velocity only if that is a mailbox Velocity reads. To get them in your Inbox, leave Reply-to blank." });
    expect(sendgridAnswers("pat@lender.example", off)!.text).toMatch(/leave Reply-to blank and set a reply domain/);
    expect(sendgridAnswers("", off)!.text).toMatch(/go to the From address/);
    expect(sendgridAnswers("", undefined)).toBeNull();
    // With an inbox entered on the form, Velocity reads it; an address or the reply domain still comes first.
    expect(sendgridAnswers("", off, true)).toMatchObject({ here: true, text: expect.stringMatching(/Velocity reads the inbox entered below/) });
    expect(sendgridAnswers("pat@lender.example", off, true)!.here).toBe(false);
    expect(sendgridAnswers("", on, true)!.text).toBe("Answers come to your Inbox in Velocity.");
  });

  it("and the page no longer says the opposite", () => {
    expect(readFileSync("client/src/pages/usip/SendingAccounts.tsx", "utf8")).toMatch(/isSendGrid && <SendgridAnswers replyTo=\{form\.replyTo\}/);
    for (const f of ["client/src/pages/usip/SendingAccounts.tsx", "server/seedHelpContent.ts"]) expect(readFileSync(f, "utf8")).not.toMatch(/Replies (won't|will not) appear in Velocity/);
  });
});

describe("the settings", () => {
  it("have a tick for each workspace that follows them", () => {
    h.groups = [group("company", "Company profile", { sharedWith: [{ workspaceId: 7, name: "Borrower Org" }] }), group("brand", "Brand", { sharedWith: [{ workspaceId: 2, name: "Third Media" }] })];
    const html = card();
    expect(["company", "brand", "all"].map((id) => [tick(html, "setting", id, BORROWER), tick(html, "setting", id, THIRD)])).toEqual([["on", "off"], ["off", "on"], ["half", "half"]]);
  });

  it("can't tick what this workspace follows itself, or what another can't take, and says why", () => {
    h.groups = [group("company", "Company profile", { from: "Third Media" }), group("brand", "Brand", { cannot: [{ workspaceId: 7, why: "Borrower Org shares its own with another workspace." }] }), group("region", "Time zone and currency", { sharedWith: [{ workspaceId: 7, name: "Borrower Org" }] })];
    const html = card();
    expect(["company", "brand", "region", "all"].map((id) => [tick(html, "setting", id, BORROWER), tick(html, "setting", id, THIRD)])).toEqual([["off, fixed", "off, fixed"], ["off, fixed", "off"], ["on", "off"], ["on", "off"]]);
    expect(html).toContain("Follows Third Media here");
    expect(html).toContain("Borrower Org shares its own with another workspace.");
  });

  it("lists what this workspace follows, each with a way out, and nothing when it follows none", () => {
    h.groups = [group("company", "Company profile", { from: "Third Media" }), group("brand", "Brand")];
    expect(text(createElement(FollowedSettingsCard, { here: "Lender Co" }))).toBe("Settings Lender Co follows Company profile From Third Media · changed there Stop following");
    h.groups = [group("brand", "Brand")];
    expect(renderToStaticMarkup(createElement(FollowedSettingsCard, { here: "Lender Co" }))).toBe("");
  });
});
