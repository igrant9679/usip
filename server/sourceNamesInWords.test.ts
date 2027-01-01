/**
 * Prospect sources where a sentence lists them (2026-12-31). The owner's rule
 * (2026-11-25, 2026-12-18): a member reads "Source N"; only the platform owner,
 * and LSI Media's admins in LSI Media, read a vendor's name. Four places still
 * printed one, because each joined a campaign's source IDS into words and an id
 * IS the vendor's name: the check before a campaign is activated, the sending
 * status bar, the campaign wizard's review, and whatever Elsie repeated from
 * what she looked up. The tick boxes had the opposite fault: every prospect
 * database was called "Prospect source", so nobody could tell them apart.
 *
 * And the replacement itself was too eager: "Apollo" is also what companies are
 * called, and a notice about one of them read "Source 4".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "9".repeat(64);
  return { db: null as any, turns: [] as any[], sent: [] as any[], names: undefined as any, plan: undefined as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async (params: any) => {
    h.sent.push(params.messages.map((m: any) => ({ ...m })));
    return { choices: [{ message: h.turns.shift() ?? { content: "Done." } }] };
  },
}));
vi.mock("@/lib/trpc", () => ({ trpc: { prospectSources: { names: { useQuery: () => ({ data: h.names }) }, choices: { useQuery: () => ({ data: h.plan }) } } } }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { areNotify } from "./routers/are/notify";
import { LSI_MEDIA_WORKSPACE_ID, forMembers, invalidatePoolCache, sourceListFor } from "./services/prospectPool";
import { asElsieMaySay, sourcesLine } from "./services/elsieSources";
import { anonymizeVendorText } from "@shared/sourceNames";
import { ARE_SOURCES, campaignSources } from "@shared/areSources";
import { isProspectDatabase } from "@shared/prospectSources";
import { ONE_SOURCE_NOTE, makeSourceNamer, offeredSources, sourceChoices, sourceTicked, toggledOffered } from "../client/src/lib/sourceNames";
import { CampaignSourcesCard } from "../client/src/components/usip/are/CampaignSourcesCard";

const ROOT = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");
const VENDORS = /apollo|quick[\s-]?enrich|warmy[\s-]?sender|lead[\s-]?ocean|\ba-?leads\b|clu[\s-]?gtm/i;
const LSI = LSI_MEDIA_WORKSPACE_ID, OTHER = 5, ME = 1;
const SLUGS: Array<[string, number]> = [["quickenrich", 1], ["leadocean", 2], ["warmysender", 3], ["apollo", 4], ["aleads", 5], ["clugtm", 6]];

const rows = (t: string) => h.db.rowsOf(t) as any[];
/** ME, an admin of both workspaces and not the platform owner, working in one. */
const caller = (wsId: number) => appRouter.createCaller({
  user: { id: ME, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(wsId) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

beforeEach(() => {
  h.turns = []; h.sent = []; h.names = undefined; h.plan = undefined;
  h.db = makeSqlFakeDb({ realMembers: true });
  invalidatePoolCache();
  rows("users").push({ id: ME, name: "Me", email: "o@example.com" });
  for (const id of [LSI, OTHER]) {
    rows("workspace_members").push({ id, workspaceId: id, userId: ME, role: "admin", deactivatedAt: null, inviteToken: null, lastActiveAt: new Date() });
    rows("workspaces").push({ id, name: `W${id}`, slug: `w${id}`, ownerUserId: ME, archivedAt: null, plan: "trial" });
    rows("workspace_settings").push({ workspaceId: id, timezone: "America/New_York", apolloApiKeyEnc: "enc:xxx", apolloDailyPullCap: 10 });
    rows("are_campaigns").push({ id: 100 + id, workspaceId: id, ownerUserId: ME, name: "C", status: "paused", channelsEnabled: { email: true }, prospectSources: ["internal", "linkedin", "quickenrich", "leadocean", "apollo"], archivedAt: null });
    rows("ai_help_conversations").push({ id: 50 + id, workspaceId: id, userId: ME, lastMessageAt: new Date() });
  }
  rows("prospect_pool_sources").push(...SLUGS.map(([slug, n]) => ({ slug, shared: true, monthlyCeiling: null, sourceNumber: n, description: "B2B contact database" })));
});

describe("the check before a campaign is activated", () => {
  const detail = async (ws: number) => (await caller(ws).are.campaigns.preflight({ id: 100 + ws })).checks.find((c) => c.key === "sources")!.detail;

  it("lists its sources by the names this person may read", async () => {
    expect(await detail(OTHER)).toBe("Discovery searches Internal CRM, LinkedIn, Source 1, Source 2, Source 4.");
    expect(await detail(LSI)).toMatch(/^Discovery searches Internal CRM, LinkedIn, QuickEnrich.*, LeadOcean.*, Apollo.*\.$/);
    // The same admin, one role lower, reads what every member reads.
    rows("workspace_members").find((m) => m.workspaceId === LSI).role = "manager";
    expect(await detail(LSI)).not.toMatch(VENDORS);
  });
});

describe("the sending status bar", () => {
  const blocks = async (ws: number) => {
    const day = new Date();
    rows("are_scrape_jobs").push({ id: ws, workspaceId: ws, sourceType: "apollo", resultCount: 10, scrapedAt: day });
    rows("prospect_source_budget_ledger").push({
      id: ws, workspaceId: ws, sourceSlug: "warmysender", bucket: "leads", granularity: "monthly", periodKey: "x",
      unitsLimit: 500, unitsConsumed: 500, unitsReserved: 0, heldAt: null, resetsAt: new Date(day.getTime() + 5 * 86_400_000),
    });
    return (await caller(ws).sendingStatus.current()).blocks.filter((b) => /cap/.test(b.key) && b.surfaces.includes("are"));
  };

  it("names a used-up source as this person may read it", async () => {
    const member = await blocks(OTHER);
    expect(member.map((b) => b.label)).toEqual(["Source 4 cap reached", "Source 3 cap reached"]);
    for (const b of member) expect(`${b.label} ${b.detail}`).not.toMatch(VENDORS);
    expect(member[0].detail).toContain("Source 4's daily record cap is used (10/10)");
    const admin = await blocks(LSI);
    expect(admin.map((b) => b.label).join()).toMatch(/Apollo.* cap reached,WarmySender.* cap reached/);
  });
});

describe("the boxes that pick a campaign's sources", () => {
  const namer = (seesNames: boolean) => ({ seesNames, sources: SLUGS.map(([slug, number]) => ({ slug, number, label: seesNames ? `Vendor ${slug}` : `Source ${number}`, description: "B2B contact database" })) });

  it("every box has its own name, and a member reads no vendor", () => {
    const member = sourceChoices(makeSourceNamer(namer(false)));
    // Our own channels, then Source 1, 2, 3…: the shared list's order read "Source 6, 2, 3, 1".
    expect(member.map((s) => s.label)).toEqual(["Internal CRM", "Google Business", "LinkedIn", "News & trigger events", "Source 1", "Source 2", "Source 3", "Source 4"]);
    expect(member.map((s) => s.id).sort()).toEqual(ARE_SOURCES.map((s) => s.id).sort());
    // Before the names arrive, the shared list's own order.
    expect(sourceChoices(makeSourceNamer(undefined)).map((s) => s.id)).toEqual(ARE_SOURCES.map((s) => s.id));
    expect(new Set(member.map((s) => s.label)).size).toBe(member.length);
    for (const s of member) expect(`${s.label} ${s.description}`, s.id).not.toMatch(VENDORS);
    expect(sourceChoices(makeSourceNamer(namer(true))).find((s) => s.id === "leadocean")!.label).toBe("Vendor leadocean");
  });

  it("the campaign's Settings tab prints them", () => {
    h.names = namer(false);
    const html = renderToStaticMarkup(createElement(CampaignSourcesCard, { stored: ["quickenrich"], draft: null, onChange: () => {} }));
    for (const s of ARE_SOURCES.filter((x) => isProspectDatabase(x.id))) {
      expect(html).toContain(`>Source ${SLUGS.find(([slug]) => slug === s.id)![1]}<`);
    }
    expect(html).not.toContain(">Prospect source<");
    expect(html).not.toMatch(VENDORS);
  });

  it("a workspace on a plan is offered the one database it searches, and a tick there stands for it", () => {
    const names = makeSourceNamer(namer(false));
    const labels = (single: string | null) => offeredSources(names, single).map((s) => s.label);
    const OWN = ["Internal CRM", "Google Business", "LinkedIn", "News & trigger events"];
    expect(labels(null)).toEqual([...OWN, "Source 1", "Source 2", "Source 3", "Source 4"]);
    expect(labels("leadocean")).toEqual([...OWN, "Source 2"]);
    // One a campaign's own list can't name is still the one it searches.
    expect(labels("aleads")).toEqual([...OWN, "Source 5"]);
    for (const s of offeredSources(names, "aleads")) expect(`${s.label} ${s.description}`, s.id).not.toMatch(VENDORS);

    const stored = ["internal", "quickenrich", "apollo"];
    expect(sourceTicked(stored, "leadocean", "leadocean")).toBe(true);
    expect(sourceTicked(stored, "leadocean", null)).toBe(false);
    expect(sourceTicked(["internal"], "leadocean", "leadocean")).toBe(false);
    expect(toggledOffered(stored, "leadocean", "leadocean")).toEqual(["internal"]);
    expect(toggledOffered(["internal"], "leadocean", "leadocean")).toEqual(["internal", "leadocean"]);
    expect(toggledOffered(["internal"], "internal", "leadocean")).toEqual([]);
    expect(toggledOffered(stored, "apollo", null)).toEqual(["internal", "quickenrich"]);
    // What is stored for it has to survive the server's own reading, or discovery would go off.
    const put = toggledOffered(["internal"], "aleads", "aleads");
    expect(campaignSources(put)).toHaveLength(2);
    expect(sourceTicked(put, "aleads", "aleads")).toBe(true);

    h.names = namer(false);
    h.plan = { onPlan: true, current: "leadocean", choices: [] };
    const html = renderToStaticMarkup(createElement(CampaignSourcesCard, { stored, draft: null, onChange: () => {} }));
    expect(html).toContain(">Source 2<");
    expect(html).not.toContain(">Source 1<");
    expect(html).toContain(ONE_SOURCE_NOTE);
    // On no plan nothing changes, and the note is not there.
    h.plan = { onPlan: false, current: null, choices: [] };
    const free = renderToStaticMarkup(createElement(CampaignSourcesCard, { stored, draft: null, onChange: () => {} }));
    expect(free).toContain(">Source 1<");
    expect(free).not.toContain("On your plan");
  });

  it("the wizard's boxes and its review use the same names", () => {
    const src = read("client/src/pages/usip/ARECampaigns.tsx");
    expect(src).toContain("{offeredSources(sourceNames, singleSource).map((s) => (");
    expect(src).toContain("<div><dt>Sources</dt><dd>{offeredSources(sourceNames, singleSource).filter((s) => sourceTicked(form.prospectSources, s.id, singleSource)).map((s) => s.label).join(\", \")");
  });

  it("no code joins source ids into words, or prints the shared list's one label for four databases", () => {
    const hits: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(join(ROOT, d))) {
        const p = `${d}/${f}`;
        if (statSync(join(ROOT, p)).isDirectory()) { walk(p); continue; }
        if (!/\.tsx?$/.test(f) || /\.test\.ts$/.test(f)) continue;
        read(p).split("\n").forEach((line, i) => {
          // `sources.join(", ")` and `prospectSources.join(", ")`; joining image addresses or prompt parts uses another glue.
          if (/\b(?:prospectS|scraperS|s)ources\.join\(\s*["'], ["']\s*\)/.test(line)) hits.push(`${p}:${i + 1}: ${line.trim().slice(0, 120)}`);
          if (d.startsWith("client/") && /ARE_SOURCES\.map\(\(\w+\) => \($/.test(line.trim().replace(/^\{/, ""))) hits.push(`${p}:${i + 1}: ${line.trim().slice(0, 120)}`);
        });
      }
    };
    for (const d of ["server", "shared", "client/src"]) walk(d);
    expect(hits, "use sourceListFor (server) or sourceChoices / useSourceNames (client)").toEqual([]);
  });
});

describe("what Elsie says", () => {
  const chat = (ws: number, message: string) => caller(ws).assistant.chat({ conversationId: 50 + ws, message });
  const uses = (name: string, args: unknown) => ({ content: "", tool_calls: [{ id: "c1", type: "function", function: { name, arguments: JSON.stringify(args) } }] });
  const prompt = () => String(h.sent[0][0].content);

  it("is told what each source is called for the person she is talking to", async () => {
    await chat(OTHER, "Which sources do we use?");
    expect(prompt()).toContain("Source 1 (id quickenrich)");
    expect(prompt()).toContain("which this user may not be told");
    h.sent = [];
    await chat(LSI, "Which sources do we use?");
    expect(prompt()).toMatch(/PROSPECT SOURCES: QuickEnrich[^,]* \(id quickenrich\)/);
    expect(prompt()).toContain("This user may read these names.");
  });

  it("an id or a vendor's name she repeats is replaced before a member reads it, and in what is kept", async () => {
    const said = "This campaign searches quickenrich, LeadOcean and apollo. Apollo's cap is 500.";
    const clean = "This campaign searches Source 1, Source 2 and Source 4. Source 4's cap is 500.";
    h.turns = [{ content: said }];
    expect((await chat(OTHER, "Which sources does it use?")).answer).toBe(clean);
    expect(rows("ai_help_messages").filter((m) => m.role === "assistant").map((m) => m.body)).toEqual([clean]);
    h.turns = [{ content: said }];
    expect((await chat(LSI, "Which sources does it use?")).answer).toBe(said);
  });

  it("a question's buttons are read the same way", async () => {
    h.turns = [uses("ask_user", { question: "Search quickenrich or apollo?", options: ["quickenrich", "apollo"] })];
    const r = await chat(OTHER, "Find people");
    expect(r.question).toEqual({ text: "Search Source 1 or Source 4?", options: ["Source 1", "Source 4"] });
    expect(r.answer).toBe("Search Source 1 or Source 4?");
  });

  it("a company called Apollo keeps its name when she was reading about it", async () => {
    h.turns = [{ content: "Apollo has two open deals. The campaign searches apollo." }];
    expect((await chat(OTHER, "How is Apollo doing?")).answer).toBe("Apollo has two open deals. The campaign searches Source 4.");
  });

  it("if the names can't be read, the prompt still forbids the ids and the words are still replaced", async () => {
    h.db = null;
    invalidatePoolCache();
    expect(await sourcesLine({ seesNames: false })).toContain("which this user may not be told");
    expect(await asElsieMaySay("It searches quickenrich.", "", { seesNames: false })).not.toMatch(VENDORS);
  });

  it("a card and its result are read the same way (the two other places she writes)", () => {
    const src = read("server/routers/assistant.ts");
    expect(src).toContain("description = await asElsieMaySay(description, change ? description : JSON.stringify(args), viewer);");
    expect(src.indexOf("description = await asElsieMaySay(")).toBeLessThan(src.indexOf("await db.insert(aiAssistantProposals).values({"));
    const confirm = src.slice(src.indexOf("  confirmAction: workspaceProcedure"), src.indexOf("  declineAction: workspaceProcedure"));
    expect(confirm).toContain("summary = await asElsieMaySay(summary, summary, { seesNames: seesVendorNames(ctx) });");
    expect(confirm.indexOf("summary = await asElsieMaySay(")).toBeLessThan(confirm.indexOf("resultSummary: summary.slice"));
  });
});

describe("a company called Apollo", () => {
  const vendors = SLUGS.map(([slug, n]) => ({ slug, label: `Source ${n}` }));
  const member = (s: string) => anonymizeVendorText(s, vendors);
  const aboutCompanies = (s: string) => anonymizeVendorText(s, vendors, { aboutCompanies: true });

  it("the source is still replaced wherever our own text names it", () => {
    for (const [said, read] of [
      ["Apollo skipped — daily record cap reached (5/5).", "Source 4 skipped — daily record cap reached (5/5)."],
      ["Apollo's free API search masks it", "Source 4's free API search masks it"],
      ["today's Apollo record cap is used up", "today's Source 4 record cap is used up"],
      ["the Apollo search failed: HTTP 422 from api.apollo.io/v1", "the Source 4 search failed: HTTP 422 from api.Source 4/v1"],
      ["Apollo API key", "Source 4 API key"], ["Apollo People Search", "Source 4 People Search"],
      ["Found by Apollo.", "Found by Source 4."], ["apollo, quickenrich", "Source 4, Source 1"], ["APOLLO", "Source 4"],
    ]) expect(member(said), said).toBe(read);
  });

  it("another company's name and address are left alone", () => {
    for (const s of ["Ana Example at Apollo Theatre Group replied", "ana@apollo.example wrote back", "https://www.apollo.example/team", "Apollonia Example", "ana@apollotheatre.example"]) {
      expect(member(s), s).toBe(s);
      expect(aboutCompanies(s), s).toBe(s);
    }
    // Exactly "Apollo": a company where the text is about companies, the source elsewhere.
    expect(aboutCompanies("Ana Example at Apollo opened your email.")).toBe("Ana Example at Apollo opened your email.");
    expect(aboutCompanies("Found through apollo and Apollo.io, then QuickEnrich")).toBe("Found through Source 4 and Source 4, then Source 1");
  });

  it("a campaign notice about a person there says where they work", async () => {
    await areNotify({ workspaceId: OTHER, eventType: "meeting_booked", title: "ARE: Meeting booked", body: "Ana Example at Apollo booked a meeting. Found by QuickEnrich.", relatedId: 100 + OTHER, relatedType: "are_campaign" } as never);
    expect(rows("notifications").map((n) => n.body)).toEqual(["Ana Example at Apollo booked a meeting. Found by Source 1."]);
    // Our own text elsewhere still reads "Source 4".
    expect(await forMembers("Apollo search failed")).toBe("Source 4 search failed");
  });
});

it("a source nobody numbered is never its id", async () => {
  expect(await sourceListFor(["news", "zoominfo"], { seesNames: false })).toEqual([ARE_SOURCES.find((s) => s.id === "news")!.label, "zoominfo"]);
});
