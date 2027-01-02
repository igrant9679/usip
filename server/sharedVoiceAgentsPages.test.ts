/**
 * What the pages show of shared voice agents (owner, 2027-01-02): the card on
 * Settings → Sharing, what is asked before sharing and stopping, and how a
 * borrowed agent stands on Settings → Voice agents. The rules behind them:
 * lentVoiceAgents.test.ts.
 */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ overview: undefined as any, error: null as any, agents: [] as any[], limits: undefined as any }));
vi.mock("@/lib/trpc", () => {
  const mutation = { useMutation: () => ({ mutate: () => {}, mutateAsync: async () => {}, isPending: false }) };
  const query = (data: () => unknown) => ({ useQuery: () => ({ data: data(), isLoading: false, error: h.error }) });
  return { trpc: {
    useUtils: () => ({}),
    profile: { getMe: query(() => ({ role: "admin" })) },
    team: { list: query(() => []) },
    prospects: { list: query(() => undefined) },
    aiCalls: { testCall: mutation },
    workspaceSharing: { voiceAgents: query(() => h.overview), shareVoiceAgents: mutation, unshareVoiceAgents: mutation },
    voiceAgents: {
      list: query(() => h.agents), listVoices: query(() => undefined), listCalls: query(() => []), plivoNumbers: query(() => []),
      getSettings: query(() => ({ configured: false, masked: "", sharedFrom: null, model: null })),
      plivoStatus: query(() => ({ configured: false, aiCallsPausedAt: null, limits: h.limits })),
      create: mutation, update: mutation, remove: mutation, setPlivoNumbers: mutation, saveSettings: mutation, testKey: mutation,
      savePlivo: mutation, testPlivo: mutation, setAiCallsPaused: mutation, setAiCallLimits: mutation, useSharedWords: mutation,
    },
  } };
});
vi.mock("../client/src/components/usip/settings/KeySharingCard", () => ({ KeySharingCard: () => null, VOICE_KEY_KINDS: [] }));
vi.mock("@/lib/leaveGuard", () => ({ useUnsavedChangesGuard: () => {} }));

import { BorrowedVoiceAgentsCard, removeAgentQuestion, shareAgentsQuestion, stopAgentsQuestion, VoiceAgentSharingCard } from "../client/src/components/usip/settings/SharedVoiceAgents";
import { VoiceAgentsSection } from "../client/src/components/usip/settings/VoiceAgentsSection";

const plain = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").replace(/ ([.,])/g, "$1").trim();
const text = (el: ReturnType<typeof createElement>) => plain(renderToStaticMarkup(el));
const BORROWER = { id: 7, name: "Borrower Org", paused: false }, THIRD = { id: 4, name: "Third Media", paused: false };
const agent = (id: number, more: object = {}) => ({ id, name: `Agent ${id}`, active: true, numbers: ["+12025550110", "+12025550111"], transferNumber: null, namesUs: false, cannot: null, sharedWith: [], ...more });
const overview = (own: unknown[], more: object = {}) => ({ pausedHere: false, lacks: { phoneAccount: false, voiceKey: false }, workspaces: [BORROWER, THIRD], own, borrowed: [], ...more });
const card = () => renderToStaticMarkup(createElement(VoiceAgentSharingCard, { here: "Lender Co" }));
const tick = (html: string, row: string, w: { id: number }) => {
  const b = html.match(new RegExp(`<button[^>]*id="share-voice-agent-${row}-${w.id}"[^>]*>`))![0];
  return `${{ true: "on", false: "off", mixed: "half" }[b.match(/aria-checked="(\w+)"/)![1] as "true"]}${/\bdisabled=""/.test(b) ? ", fixed" : ""}`;
};

beforeEach(() => { h.overview = undefined; h.error = null; h.agents = []; h.limits = undefined; vi.stubGlobal("window", { location: { origin: "https://velocity.example" } }); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("the card on Sharing", () => {
  it("has a tick for every agent under every workspace, and says what stands in the way", () => {
    h.overview = overview([
      agent(1, { sharedWith: [{ workspaceId: 7, name: "Borrower Org", ownWords: true }] }),
      agent(2, { active: false, numbers: [] }),
      agent(3, { cannot: "Answers for one person here and places no calls." }),
    ]);
    const html = card();
    expect(["1", "2", "3", "all"].map((id) => [tick(html, id, BORROWER), tick(html, id, THIRD)])).toEqual([["on", "off"], ["off", "off"], ["off, fixed", "off, fixed"], ["half", "off"]]);
    expect(plain(html)).toContain("On · +1 202-555-0110 + 1 more · says its own words in Borrower Org");
    expect(plain(html)).toContain("Paused here, so nobody can call with it · no number yet, so it can't call");
    expect(plain(html)).toContain("Answers for one person here and places no calls.");
    expect(html).toContain('aria-label="Share Agent 2 with Third Media"');
  });

  it("says what a shared agent would wait for, and only then", () => {
    h.overview = overview([agent(1)]);
    expect(plain(card())).not.toContain("wait until it does");
    h.overview = overview([agent(1)], { lacks: { phoneAccount: true, voiceKey: true } });
    expect(plain(card())).toContain("Lender Co doesn't have a phone account and an xAI key of its own yet. Calls with a shared agent wait until it does, under Settings → Voice agents.");
  });

  it("says when there is nothing to share, and when it could not be read", () => {
    h.overview = overview([]);
    expect(plain(card())).toContain("Lender Co has no voice agent of its own to share yet.");
    h.overview = undefined;
    expect(plain(card())).toContain("Loading voice agents");
    h.error = { message: "no answer" };
    expect(card()).toMatch(/role="alert"[^>]*>Could not load the voice agents: no answer/);
  });

  it("lists the borrowed ones with a way out, and nothing when there are none", () => {
    h.overview = overview([], { borrowed: [{ id: 9, name: "Riley", active: true, numbers: ["+12025550110"], from: "Lender Co" }] });
    expect(text(createElement(BorrowedVoiceAgentsCard, { here: "Borrower Org" }))).toBe("Voice agents shared with Borrower Org Riley From Lender Co · on · +1 202-555-0110 Stop using");
    h.overview = overview([]);
    expect(renderToStaticMarkup(createElement(BorrowedVoiceAgentsCard, { here: "Borrower Org" }))).toBe("");
  });
});

describe("what is asked first", () => {
  const ask = (agents: unknown[], paused = false, target = BORROWER) => { const q = shareAgentsQuestion("Lender Co", paused, target, agents as never); return `${q.title} ${text(q.description as never)}`; };

  it("sharing: who pays, whom it speaks for, and what to read through", () => {
    expect(ask([agent(1)])).toBe("Share Agent 1 with Borrower Org? Borrower Org can call its own people with it, and it speaks for Borrower Org. Each call is approved there first. It goes out from Lender Co's number, Lender Co's phone and voice accounts pay for it, and it counts toward Lender Co's calling limits. It starts with what Lender Co tells it to say. Read that through in Borrower Org, under Settings → Voice agents, before approving a call. Somebody who rings the number back reaches whichever workspace called them last.");
    expect(ask([agent(1, { namesUs: true, transferNumber: "+12025550190" })])).toMatch(/tells it to say, which names Lender Co\. .* put through to \+1 202-555-0190, until Borrower Org sets its own phone\.$/);
    expect(ask([agent(1), agent(2)])).toMatch(/^Share 2 voice agents with Borrower Org\? .* with them, and they speak for/);
  });

  it("sharing: that a pause here does not hold the other workspace", () => {
    expect(ask([agent(1)], true)).toContain("Lender Co's AI calls are paused and Borrower Org's are not");
    for (const q of [ask([agent(1)]), ask([agent(1)], true, { ...BORROWER, paused: true })]) expect(q).not.toContain("are paused and");
  });

  it("stopping and removing: who loses what", () => {
    expect(stopAgentsQuestion(BORROWER, [agent(1)] as never)).toMatchObject({ title: "Stop sharing Agent 1 with Borrower Org?", confirmLabel: "Stop sharing" });
    expect(removeAgentQuestion({ name: "Riley", sharedBy: "Lender Co" })).toMatchObject({ title: "Stop using Riley?", confirmLabel: "Stop using" });
    expect(removeAgentQuestion({ name: "Riley", sharedWith: ["Borrower Org", "Third Media"] }).description).toBe("Its call history is kept. Borrower Org, Third Media lose it too.");
    expect(removeAgentQuestion({ name: "Riley" })).toMatchObject({ title: "Delete Riley?", description: "Its call history is kept." });
  });
});

describe("Settings → Voice agents", () => {
  const row = (more: object) => ({ id: 1, name: "Riley", voice: "ara", purpose: "outbound_outreach", status: "active", plivoNumber: "+12025550110", plivoExtraNumbers: null, phoneNumber: null, canManage: true, sharedBy: null, sharedWith: [], ownWords: false, namesLender: false, ...more });
  const page = (...agents: object[]) => { h.agents = agents; return renderToStaticMarkup(createElement(VoiceAgentsSection)); };

  it("marks a borrowed agent, and offers to stop using it rather than to delete it", () => {
    const html = page(row({ sharedBy: "Lender Co", namesLender: true }));
    expect(html).toContain("Shared by Lender Co");
    expect(html).toContain('aria-label="Stop using Riley"');
    expect(html).not.toContain('aria-label="Delete Riley"');
    expect(plain(html)).toContain("What it is told to say names Lender Co. Read it through before it calls for this workspace.");
  });

  it("does not ask for an account where only borrowed agents call", () => {
    const html = plain(page(row({ sharedBy: "Lender Co" })));
    expect(html).toContain("Agents shared by Lender Co use the xAI key of the workspace that shares them");
    expect(html).toContain("Agents shared by Lender Co use the Plivo account of the workspace that shares them");
    expect(html).not.toContain("add your xAI API key to activate agents");
    expect(html).toContain("A call with an agent shared by Lender Co counts toward the limits there as well.");
  });

  it("is as it was for a workspace that shares nothing, and tells a lender whose calls count", () => {
    const alone = plain(page(row({})));
    expect(alone).toContain("Not connected — add your xAI API key to activate agents.");
    expect(alone).not.toMatch(/Agents shared by|counts toward the limits there|count here too/);
    const lender = page(row({ sharedWith: ["Borrower Org"] }));
    expect(lender).toContain("Shared with Borrower Org");
    expect(lender).toContain('aria-label="Delete Riley"');
    expect(plain(lender)).toContain("Calls other workspaces make with your shared agents count here too.");
  });

  it("names whose agent it is where one is chosen or listed", () => {
    expect(readFileSync("client/src/components/usip/people/SelectionToolbar.tsx", "utf8")).toContain("a.sharedBy ? ` · shared by ${a.sharedBy}`");
    expect(readFileSync("client/src/pages/usip/Calls.tsx", "utf8")).toContain("a.sharedBy ? ` · shared by ${a.sharedBy}`");
  });
});
