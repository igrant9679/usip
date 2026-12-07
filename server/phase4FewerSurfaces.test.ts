/**
 * Phase 4 of the seams audit (owner: "Start phase 4", 2026-09-02): fewer
 * surfaces, same information. A fold has two failure directions (the
 * dead-wiring class): the new home renders the surface but old links 404 or
 * drop their params, or the links work but some nav surface still points at
 * a page that no longer exists. Both directions are pinned, following the
 * Find Prospects → Data Enrichment precedent (findProspectsFold.test.ts).
 */
import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { TOOLS, PRIMARY_TOOLS } from "../client/src/lib/toolRegistry";
import { savedRedirectUrl } from "../client/src/pages/usip/SavedRedirect";

const read = (...p: string[]) => readFileSync(join(__dirname, ...p), "utf8");
const client = (...p: string[]) => read("..", "client", "src", ...p);
const hrefOf = (label: string) => TOOLS.find((t) => t.label === label)?.href;

describe("folded pages point INTO their absorbing page (registry direction)", () => {
  it("Email Drafts and AI Pipeline are filters of Emails", () => {
    // The feed's own filter vocabulary: "awaiting" = pending_review / ai_pending_review / approved,
    // and source narrows to sequence drafts vs AI-written drafts.
    // Renamed for what they hold (layout step 1, 2026-12-06); the old names
    // stay as palette keywords, and both are links on the Emails card.
    expect(hrefOf("Sequence drafts to review")).toBe("/v2/emails?status=awaiting&source=sequence");
    expect(hrefOf("AI drafts to approve")).toBe("/v2/emails?status=awaiting&source=ai_draft");
    for (const l of ["Sequence drafts to review", "AI drafts to approve"]) expect(TOOLS.find((t) => t.label === l)?.tabOf, l).toBe("/v2/emails");
  });
  it("Data Health is a tab of Data Enrichment; Saved People/Companies are Lists by type; Pipeline Alerts is the Deals strip", () => {
    // Labels in sentence case since layout step 1 (2026-12-06); each is a link
    // on its absorbing page's card (tabOf), not a card of its own.
    expect(hrefOf("Data health")).toBe("/v2/data-enrichment?tab=data-health-center");
    expect(hrefOf("Saved people")).toBe("/v2/lists?type=people");
    expect(hrefOf("Saved companies")).toBe("/v2/lists?type=companies");
    // 2026-11-08 (CONB, U13): the Deals board folded into /pipeline, strip and all.
    expect(hrefOf("Pipeline alerts")).toBe("/pipeline#alerts");
    expect(TOOLS.find((t) => t.label === "Data health")?.tabOf).toBe("/v2/data-enrichment");
    expect(TOOLS.find((t) => t.label === "Saved people")?.tabOf).toBe("/v2/lists");
    expect(TOOLS.find((t) => t.label === "Pipeline alerts")?.tabOf).toBe("/pipeline");
  });
  it("consumer-less libraries left the registry; the live Segment Rules page joined it", () => {
    expect(hrefOf("Email Builder")).toBeUndefined();
    expect(hrefOf("Snippets")).toBeUndefined();
    // Labelled as its page is headed since layout step 1 (2026-12-06).
    // A tab of Lists since 2026-12-07; /segment-rules redirects to it.
    expect(hrefOf("Auto-enroll rules")).toBe("/v2/lists/auto-enroll");
  });
  it("Sending accounts names the cluster; none of the folded entries is on the rail", () => {
    // "Email Sending" until layout step 1 (2026-12-06): the card is named as
    // its page is headed, and the cluster's pages are links on it.
    // Since layout step 3 (2026-12-06) the cluster is the Sending group of
    // Settings: each page is a hub section, listed on the Settings card.
    expect(hrefOf("Sending accounts")).toBe("/v2/settings/sending-accounts");
    for (const h of ["/v2/settings/sending-accounts", "/v2/settings/sender-pools", "/v2/settings/deliverability", "/v2/settings/suppressions", "/v2/settings/connected-accounts"]) {
      expect(TOOLS.find((t) => t.href === h)?.tabOf, h).toBe("/v2/settings");
    }
    const rail = new Set(PRIMARY_TOOLS.map((t) => t.href));
    for (const h of ["/email-drafts", "/ai-pipeline", "/data-health", "/pipeline-alerts", "/v2/saved-people", "/v2/saved-companies", "/sender-pools", "/v2/deliverability", "/email-suppressions"]) {
      expect(rail.has(h), h).toBe(false);
    }
  });
});

describe("old links survive the move (URL direction)", () => {
  it("saved-* redirect into Lists with the type preserved", () => {
    expect(savedRedirectUrl("people")).toBe("/v2/lists?type=people");
    expect(savedRedirectUrl("companies")).toBe("/v2/lists?type=companies");
    const app = client("App.tsx");
    expect(app).toContain('<Route path="/v2/saved-people"><AuthGate><SavedRedirect entityType="people" /></AuthGate></Route>');
    expect(app).toContain('<Route path="/v2/saved-companies"><AuthGate><SavedRedirect entityType="companies" /></AuthGate></Route>');
    expect(existsSync(join(__dirname, "..", "client", "src", "pages", "usip", "SavedRecordsV2.tsx"))).toBe(false);
  });
  it("Lists honours ?type=, Emails honours ?status=/?source=/?direction=, Deals carries the #alerts anchor", () => {
    expect(client("pages", "usip", "Lists.tsx")).toContain('new URLSearchParams(useSearch()).get("type")');
    const emails = client("pages", "usip", "EmailsV2.tsx");
    expect(emails).toContain('useState(initial.get("status") || "all")');
    expect(emails).toContain('useState(initial.get("source") || "all")');
    expect(client("pages", "usip", "DealsV2.tsx")).toContain('<div id="alerts"');
    // The one deal board carries it now (U13, 2026-11-08).
    expect(client("pages", "usip", "Pipeline.tsx")).toContain('<div id="alerts"');
  });
  it("the editor pages are retired: their tools render inside the Emails drawer, the routes are gone", () => {
    // Phase 4's final step (2026-09-15): /email-drafts and /ai-pipeline no
    // longer exist as pages. Both directions of the fold are pinned — the
    // drawer actually hosts every editor tool (not just a link), and no
    // route or page file survives to drift.
    const app = client("App.tsx");
    for (const r of ['path="/data-health"', 'path="/pipeline-alerts"', 'path="/segment-rules"']) expect(app).toContain(r);
    for (const r of ['path="/email-drafts"', 'path="/ai-pipeline"']) expect(app).not.toContain(r);
    expect(existsSync(join(__dirname, "..", "client", "src", "pages", "usip", "EmailDrafts.tsx"))).toBe(false);
    expect(existsSync(join(__dirname, "..", "client", "src", "pages", "usip", "AIPipelineQueue.tsx"))).toBe(false);
    expect(client("pages", "usip", "EmailsV2.tsx")).toContain("<DraftEditorTools");
    const tools = client("components", "usip", "emails", "DraftEditorTools.tsx");
    for (const s of [
      "subjectAB.generate", "subjectAB.select", "emailDrafts.update", "smtpConfig.previewResolved",
      "smtpConfig.getTrackingStats", "aiPipeline.regenerateDraft", "aiPipeline.scoreDraft",
      "aiPipeline.approveDraft", "aiPipeline.runBulk",
    ]) expect(tools).toContain(s);
  });
});

describe("clusters link to themselves", () => {
  it("Sending Accounts' SubNav reaches all four email-sending pages", () => {
    const sa = client("pages", "usip", "SendingAccounts.tsx");
    for (const h of ['"/v2/settings/sender-pools"', '"/v2/settings/deliverability"', '"/v2/settings/suppressions"']) expect(sa).toContain(h);
  });
  it("Lead Routing's SubNav reaches Lead Scoring", () => {
    // 2026-11-06 (audit P123): the cluster's items moved to one list that Lead
    // Scoring renders too, so the two pages can't differ again.
    expect(client("lib", "leadAssignmentNav.ts")).toContain('{ href: "/v2/settings/lead-scoring", label: "Lead Scoring"');
    expect(client("pages", "usip", "LeadRouting.tsx")).toContain("<SubNav items={LEAD_ASSIGNMENT_NAV} />");
  });
});
