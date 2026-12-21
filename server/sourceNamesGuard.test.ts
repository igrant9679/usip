/**
 * Anonymous source names (owner 2026-11-25): "Name the sources Source 1, 2,
 * 3 etc. and give a brief description of source but don't give the actual
 * true name of the source." Only the platform owner reads a vendor's name,
 * and (owner 2026-12-18) LSI Media's admins while in LSI Media: "I don't want
 * the other users to see the actual names of the sources accept for Admins in
 * the LSI Media Workspace (they can see the names)."
 *
 * Two kinds of check, because a name in the source is not what renders:
 *   1. GUARDS over member-facing strings: client code outside comments, the
 *      help articles and tours, Elsie's digest and her action descriptions.
 *      The allowed exceptions are the cards for a workspace's OWN key (where
 *      that vendor's key is pasted), which render only inside
 *      OwnSourceKeysGate (for viewers who see names), and the platform
 *      owner's section.
 *   2. CALL SITES: the helper the screens use, the describe router as a
 *      member and as the platform owner, and the log sink, each run.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "9".repeat(64);
  return { db: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { encryptSecret } from "./_core/crypto";
import { ARTICLES, TOURS } from "./seedHelpContent";
import { OPERATOR_ARTICLES } from "./seedHelpOperatorManual";
import { PRODUCT_KNOWLEDGE } from "./productKnowledge";
import { ACTION_DESCRIPTIONS, READ_ONLY_PATHS } from "./services/assistantActionCatalog";
import { appRouter } from "./routers";
import { LSI_MEDIA_WORKSPACE_ID, forMembers, invalidatePoolCache, seesVendorNames } from "./services/prospectPool";
import { makeSourceNamer, shareableKeysFor } from "../client/src/lib/sourceNames";
import { anonymizeVendorText, namesAVendor, vendorPattern } from "@shared/sourceNames";
import { describeEnrichmentError } from "@shared/enrichmentErrorLabel";
import { ARE_SOURCES } from "@shared/areSources";

const ROOT = join(__dirname, "..");
const VENDOR_WORD = /(?<![A-Za-z])(QuickEnrich|Quick Enrich|Apollo|WarmySender|Warmy Sender|LeadOcean|Lead Ocean|A-Leads|CluGTM|Cleanlist)(?![A-Za-z])/;
const VENDORS_ANY_CASE = /apollo|quick[\s-]?enrich|warmy[\s-]?sender|lead[\s-]?ocean|a-?leads|clu[\s-]?gtm|cleanlist/i;

/** A file's code with every <OwnSourceKeysGate> … </OwnSourceKeysGate> region cut. */
function cutGates(s: string): string {
  return s.replace(/<OwnSourceKeysGate>[\s\S]*?<\/OwnSourceKeysGate>/g, "");
}

/** A file's code with its comments removed, and its allowed regions cut. */
function memberFacingCode(rel: string): string {
  let s = readFileSync(join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");
  // The own-key cards, which render only inside the gate (viewers who see names).
  s = cutGates(s);
  // The platform owner's section of the billing screen (users.role 'admin' only).
  if (rel.endsWith("SpendReport.tsx")) s = s.slice(0, s.indexOf("function SharedKeyCell("));
  return s
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

function clientFiles(): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(join(ROOT, d))) {
      const p = `${d}/${f}`;
      if (statSync(join(ROOT, p)).isDirectory()) walk(p);
      else if (/\.(tsx?|ts)$/.test(f)) out.push(p);
    }
  };
  walk("client/src");
  return out;
}

/** The cards where a workspace pastes its OWN key for a vendor: the vendor's name belongs there. */
const OWN_KEY_CARDS = new Set([
  "client/src/components/usip/settings/ApolloSourceCard.tsx",
  "client/src/components/usip/settings/QuickEnrichSourceCard.tsx",
  "client/src/components/usip/settings/WarmySenderSourceCard.tsx",
  "client/src/components/usip/settings/LeadOceanSourceCard.tsx",
  "client/src/components/usip/settings/TableSourceKeyCard.tsx",
  // Lending this workspace's own keys to another workspace of the same admin.
  "client/src/components/usip/settings/KeySharingCard.tsx",
]);

describe("guards: no member-facing string names a prospect source's vendor", () => {
  it("client screens, outside the own-key cards and the platform owner's section", () => {
    const hits: string[] = [];
    for (const rel of clientFiles()) {
      if (OWN_KEY_CARDS.has(rel)) continue;
      memberFacingCode(rel).split("\n").forEach((line, i) => {
        if (VENDOR_WORD.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 140)}`);
      });
    }
    expect(hits, "name the source through useSourceNames (\"Source N\") instead").toEqual([]);
  });

  it("the guard sees the shape it is for", () => {
    expect(VENDOR_WORD.test(`<span>Rows from Apollo are free</span>`)).toBe(true);
    expect(VENDOR_WORD.test(`<ApolloSourceCard />`)).toBe(false);
    expect(memberFacingCode("client/src/pages/usip/ARESettings.tsx")).not.toContain("ApolloSourceCard variant");
    // A card outside the gate is not cut.
    expect(cutGates(`<OwnSourceKeysGate><ApolloSourceCard /></OwnSourceKeysGate><LeadOceanSourceCard />`)).toBe("<LeadOceanSourceCard />");
  });

  // Owner 2026-12-18: the cards that name a vendor show only to the viewers who see names.
  const OWN_KEY_TAGS = /<(ApolloSourceCard|QuickEnrichSourceCard|WarmySenderSourceCard|LeadOceanSourceCard|TableSourceKeyCard|OwnKeysOptionalHeading)\b/;

  it("every own-key card renders only inside OwnSourceKeysGate", () => {
    const hits: string[] = [];
    let rendered = 0;
    for (const rel of clientFiles()) {
      if (OWN_KEY_CARDS.has(rel)) continue;
      const raw = readFileSync(join(ROOT, rel), "utf8").replace(/\r\n/g, "\n").replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
      if (OWN_KEY_TAGS.test(raw)) rendered++;
      cutGates(raw).split("\n").forEach((line, i) => {
        if (OWN_KEY_TAGS.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 140)}`);
      });
    }
    expect(hits, "wrap the card in <OwnSourceKeysGate>").toEqual([]);
    // Settings → Data sources and Revenue Engine → Settings both render them.
    expect(rendered).toBeGreaterThanOrEqual(2);
  });

  it("the gate shows its cards only to a viewer who sees names, and the key-sharing panel drops the source rows for everyone else", () => {
    const gate = readFileSync(join(ROOT, "client/src/components/usip/settings/OwnSourceKeysGate.tsx"), "utf8");
    expect(gate).toMatch(/useSourceNames\(\)\.seesNames \? <>\{children\}<\/> : null/);
    const sharing = readFileSync(join(ROOT, "client/src/components/usip/settings/KeySharingCard.tsx"), "utf8");
    expect(sharing).toMatch(/const keys = shareableKeysFor\([\s\S]*?, seesNames\);/);
    const rows = [{ kind: "anthropic" }, { kind: "apollo" }, { kind: "leadocean" }, { kind: "quickenrich" }, { kind: "warmysender" }, { kind: "reoon" }, { kind: "xai" }];
    expect(shareableKeysFor(rows, false).map((r) => r.kind)).toEqual(["anthropic", "reoon", "xai"]);
    expect(shareableKeysFor(rows, true)).toEqual(rows);
  });

  // 2026-12-18: the first live searches showed each result's raw slug ("aleads") in its Source badge.
  it("a source's raw slug is never printed: every place that shows one asks useSourceNames", () => {
    const hits: string[] = [];
    for (const rel of clientFiles()) {
      memberFacingCode(rel).split("\n").forEach((line, i) => {
        if (/\{[\w.?!]+\.sourceSlug\}/.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 140)}`);
        // A bare {slug} as text (">{slug}"), not key={slug} or `${slug}`: the run line printed one until 2026-12-21.
        if (/>\s*\{slug\}/.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 140)}`);
      });
    }
    expect(hits).toEqual([]);
    const shown: Array<[string, RegExp]> = [
      ["client/src/pages/usip/SourceSearch.tsx", /\{sourceNames\.label\(r\.sourceSlug\)\}/],
      ["client/src/components/usip/settings/ProspectSourceRegistryCard.tsx", /\{sourceNames\.label\(x\.sourceSlug\)\}/],
      ["client/src/pages/usip/FindProspects.tsx", /\{sourceNames\.label\(String\(f\.source\)\)\}/],
      ["client/src/pages/usip/DataHealth.tsx", /\{sourceNames\.label\(s\.source\)\}/],
      ["client/src/pages/usip/CompanyProfile.tsx", /\{sourceNames\.label\(String\(o\.provider\)\)\}/],
      ["client/src/pages/usip/AREApprovals.tsx", /const sourceLabel = \(s: string\) => sourceNames\.label\(s\)/],
    ];
    for (const [rel, re] of shown) {
      const code = memberFacingCode(rel);
      expect(code, rel).toMatch(re);
      // Printed, not an attribute value such as key={s.source}.
      expect(code, rel).not.toMatch(/(?<!=)\{(?:(?:r|x)\.sourceSlug|f\.source|s\.source|o\.provider)\}/);
    }
  });

  // The owner's 5-person check of 2026-12-21 showed "leadocean: 5 net-new / 5" above the results.
  it("a search run's per-source line uses the names, and leaves out vendors that are not built", () => {
    const search = memberFacingCode("client/src/pages/usip/SourceSearch.tsx");
    expect(search).toContain(".filter(([slug]) => isProspectDatabase(slug)).map(([slug, p]) => (");
    expect(search).toContain('<span key={slug} className="mr-2">{sourceNames.label(slug)}: ');
    const card = memberFacingCode("client/src/components/usip/settings/ProspectSourceRegistryCard.tsx");
    expect(card).toContain("Object.keys(per).filter((slug) => isProspectDatabase(slug)).map((slug) => {");
    expect(card).toContain('<span className="font-medium">{sourceNames.label(slug)}</span>');
  });

  it("help articles, tours, the operator's manual, Elsie's digest and her action descriptions", () => {
    const texts: Array<[string, string]> = [
      ...ARTICLES.map((a) => [`article ${a.slug}`, `${a.title} ${a.summary} ${a.bodyMarkdown}`] as [string, string]),
      ...TOURS.flatMap((t) => t.steps.map((st) => [`tour ${t.name} / ${st.title}`, `${st.title} ${st.bodyMarkdown}`] as [string, string])),
      ...OPERATOR_ARTICLES.map((a) => [`manual ${a.slug}`, `${a.title} ${a.summary ?? ""} ${a.bodyMarkdown}`] as [string, string]),
      ["productKnowledge", PRODUCT_KNOWLEDGE],
      ...Object.entries(ACTION_DESCRIPTIONS).map(([k, v]) => [`action ${k}`, v] as [string, string]),
      ...Object.entries(READ_ONLY_PATHS).map(([k, v]) => [`read ${k}`, v] as [string, string]),
    ];
    const hits = texts.filter(([, t]) => VENDORS_ANY_CASE.test(t)).map(([k, t]) => `${k}: …${t.slice(Math.max(0, t.search(VENDORS_ANY_CASE) - 40), t.search(VENDORS_ANY_CASE) + 40)}…`);
    expect(hits).toEqual([]);
  });

  it("the shared labels a screen might fall back to name no vendor", () => {
    for (const s of ARE_SOURCES) expect(`${s.label} ${s.description}`, s.id).not.toMatch(VENDORS_ANY_CASE);
    expect(describeEnrichmentError("quickenrich: no_match")).toMatchObject({ label: "Not in the prospect database", detail: "prospect database: no_match" });
    expect(describeEnrichmentError("quickenrich hit failed Reoon verification (invalid)")?.label).not.toMatch(VENDORS_ANY_CASE);
  });
});

describe("the helper, at its call sites", () => {
  const POOL = 1, WS = 5;
  const rows = (t: string) => h.db.rowsOf(t) as any[];
  const caller = (role: "admin" | "user") => appRouter.createCaller({
    user: { id: 1, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role, createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);

  beforeEach(() => {
    h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
    invalidatePoolCache();
    for (const id of [POOL, WS]) rows("workspaces").push({ id, name: `W${id}`, slug: `w${id}`, ownerUserId: 1, archivedAt: null, plan: "trial" });
    rows("workspace_settings").push({ workspaceId: POOL, quickenrichApiKeyEnc: encryptSecret("pool-qe") }, { workspaceId: WS });
    rows("platform_settings").push({ settingKey: "prospectPool", value: { workspaceId: POOL } });
    rows("prospect_pool_sources").push(
      { slug: "quickenrich", shared: true, monthlyCeiling: 9000, sourceNumber: 1, description: "B2B contact database" },
      { slug: "apollo", shared: false, monthlyCeiling: null, sourceNumber: 2, description: "People and companies" },
    );
  });

  it("the client namer: members read \"Source N\", the platform owner the vendor", () => {
    const sources = [{ slug: "quickenrich", number: 1, label: "Source 1", description: "B2B contact database" }];
    const member = makeSourceNamer({ seesNames: false, sources });
    expect(member.label("quickenrich")).toBe("Source 1");
    expect(member.label("linkedin")).toBe("LinkedIn");
    expect(member.text("QuickEnrich returned 5 people")).toBe("Source 1 returned 5 people");
    // Before the names load, a prospect database is never its vendor.
    expect(makeSourceNamer(undefined).label("apollo")).toBe("Prospect source");
    expect(makeSourceNamer(undefined).text("Apollo's free search")).toBe("a prospect source's free search");
    expect(member.seesNames).toBe(false);
    expect(makeSourceNamer(undefined).seesNames).toBe(false);
    const owner = makeSourceNamer({ seesNames: true, sources: [{ ...sources[0], label: "QuickEnrich" }] });
    expect(owner.label("quickenrich")).toBe("QuickEnrich");
    expect(owner.text("QuickEnrich returned 5 people")).toBe("QuickEnrich returned 5 people");
  });

  it("the describe router: a member reads Source N and no vendor site; the platform owner reads both", async () => {
    const asMember = await caller("user").prospectSources.describe();
    const qe = asMember.find((s) => s.slug === "quickenrich")!;
    expect(qe.displayName).toBe("Source 1");
    expect(qe.docsUrl).toBe("");
    expect(JSON.stringify(asMember.map((s) => [s.displayName, s.docsUrl, s.credential.validationError]))).not.toMatch(VENDORS_ANY_CASE);
    const asOwner = await caller("admin").prospectSources.describe();
    expect(asOwner.find((s) => s.slug === "quickenrich")!.displayName).toMatch(/QuickEnrich/);
    const names = await caller("user").prospectSources.names();
    // An admin of a workspace other than LSI Media reads Source N too.
    expect(names.seesNames).toBe(false);
    expect((await caller("admin").prospectSources.names()).seesNames).toBe(true);
    expect(names.sources.map((n) => n.label)).toEqual(expect.arrayContaining(["Source 1", "Source 2"]));
  });

  it("the sinks rewrite an adapter's own words before members read them", async () => {
    expect(await forMembers("QuickEnrich search failed: HTTP 422 from quickenrich")).toBe("Source 1 search failed: HTTP 422 from Source 1");
    expect(await forMembers("Apollo's free API search masks it")).toBe("Source 2's free API search masks it");
    // The engine's log sink, run.
    rows("are_campaigns").push({ id: 3, workspaceId: WS, name: "C", status: "active", targetProspectCount: 1, prospectSources: [], icpOverrides: {}, discoveryQueryState: null });
    const { runDiscovery } = await import("./areEngine");
    await runDiscovery({ id: 3, workspaceId: WS, name: "C", status: "active", targetProspectCount: 1, prospectSources: ["quickenrich"], icpOverrides: {}, discoveryQueryState: null } as never, 1).catch(() => 0);
    const logs = rows("are_engine_logs").map((r) => String(r.message)).join("\n");
    expect(logs).not.toMatch(VENDORS_ANY_CASE);
  });

  it("derives a pattern for a source added later from its name alone", () => {
    expect(namesAVendor("CluGTM found 3", [{ slug: "clugtm", displayName: "CluGTM" }])).toBe(true);
    expect(anonymizeVendorText("A-Leads refused the key", [{ slug: "aleads", displayName: "A-Leads", label: "Source 5" }])).toBe("Source 5 refused the key");
    expect(vendorPattern("hunter", "Hunter")).toBeNull();
    expect(anonymizeVendorText("Found email for Hunter Smith", [{ slug: "hunter", displayName: "Hunter", label: "Source 6" }])).toBe("Found email for Hunter Smith");
  });
});

describe("LSI Media's admins read the true names, in LSI Media only (owner 2026-12-18)", () => {
  const POOL = 1, OTHER = 5;
  const LSI = LSI_MEDIA_WORKSPACE_ID;
  const rows = (t: string) => h.db.rowsOf(t) as any[];
  const roles: Record<number, string> = {};
  let here = LSI;
  const caller = (wsId: number, userRole: "admin" | "user" = "user") => {
    here = wsId;
    return appRouter.createCaller({
      user: { id: 1, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: userRole, createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
      req: { protocol: "https", headers: { "x-workspace-id": String(wsId) } },
      res: { clearCookie: () => {} },
    } as unknown as TrpcContext);
  };

  beforeEach(() => {
    for (const k of Object.keys(roles)) delete roles[Number(k)];
    h.db = makeSqlFakeDb({ roles, wsId: () => here });
    invalidatePoolCache();
    for (const id of [POOL, LSI, OTHER]) rows("workspaces").push({ id, name: `W${id}`, slug: `w${id}`, ownerUserId: 1, archivedAt: null, plan: "trial" });
    rows("workspace_settings").push({ workspaceId: POOL, quickenrichApiKeyEnc: encryptSecret("pool-qe") }, { workspaceId: LSI }, { workspaceId: OTHER });
    rows("platform_settings").push({ settingKey: "prospectPool", value: { workspaceId: POOL } });
    rows("prospect_pool_sources").push({ slug: "quickenrich", shared: true, monthlyCeiling: 9000, sourceNumber: 1, description: "B2B contact database" });
  });

  it("is LSI Media, workspace 2", () => {
    expect(LSI_MEDIA_WORKSPACE_ID).toBe(2);
  });

  it("the rule: the platform owner anywhere; an admin or super_admin of LSI Media in LSI Media; nobody else", () => {
    const user = { role: "user" };
    expect(seesVendorNames({ user: { role: "admin" }, workspace: { id: OTHER }, member: { role: "rep" } })).toBe(true);
    expect(seesVendorNames({ user, workspace: { id: LSI }, member: { role: "admin" } })).toBe(true);
    expect(seesVendorNames({ user, workspace: { id: LSI }, member: { role: "super_admin" } })).toBe(true);
    for (const role of ["manager", "rep", "", "owner", null]) {
      expect(seesVendorNames({ user, workspace: { id: LSI }, member: { role } }), String(role)).toBe(false);
    }
    // The same admin, working in another workspace, reads Source N there.
    expect(seesVendorNames({ user, workspace: { id: OTHER }, member: { role: "admin" } })).toBe(false);
    expect(seesVendorNames({ user, workspace: { id: OTHER }, member: { role: "super_admin" } })).toBe(false);
    expect(seesVendorNames({ user, workspace: null, member: null })).toBe(false);
    expect(seesVendorNames({ user, workspace: { id: LSI }, member: null })).toBe(false);
  });

  it("names and describe: an LSI Media admin reads the vendors; its manager, and an admin elsewhere, read Source N", async () => {
    roles[LSI] = "admin";
    roles[OTHER] = "admin";
    const lsiNames = await caller(LSI).prospectSources.names();
    expect(lsiNames.seesNames).toBe(true);
    expect(lsiNames.sources.find((s) => s.slug === "quickenrich")!.label).toMatch(/QuickEnrich/);
    const lsiDescribe = await caller(LSI).prospectSources.describe();
    expect(lsiDescribe.find((s) => s.slug === "quickenrich")!.displayName).toMatch(/QuickEnrich/);

    const elsewhere = await caller(OTHER).prospectSources.names();
    expect(elsewhere.seesNames).toBe(false);
    expect(elsewhere.sources.find((s) => s.slug === "quickenrich")!.label).toBe("Source 1");
    const elsewhereDescribe = await caller(OTHER).prospectSources.describe();
    expect(elsewhereDescribe.find((s) => s.slug === "quickenrich")!.displayName).toBe("Source 1");
    expect(JSON.stringify(elsewhereDescribe.map((s) => [s.displayName, s.docsUrl]))).not.toMatch(VENDORS_ANY_CASE);

    roles[LSI] = "manager";
    const manager = await caller(LSI).prospectSources.names();
    expect(manager.seesNames).toBe(false);
    expect(JSON.stringify(manager.sources.map((s) => s.label))).not.toMatch(VENDORS_ANY_CASE);

    // The platform owner reads them in any workspace, whatever their role there.
    roles[OTHER] = "rep";
    expect((await caller(OTHER, "admin").prospectSources.names()).seesNames).toBe(true);
  });
});
