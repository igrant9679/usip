/**
 * One reply vocabulary, everywhere (owner report 2026-08-28).
 *
 * Before: every surface picked its own emailReplies scope and they all
 * disagreed — Conversations/Home said 0, the Emails tab said 74,943 (the
 * owner's entire private inbox), and a genuine campaign reply was viewable
 * NOWHERE because the poller matched it to the ARE queue but never persisted
 * the match.
 *
 * The contract now: services/replyScope.ts is the ONE definition
 * (draft-matched OR campaign-matched), migration 0174 persists the campaign
 * linkage, and every reply surface uses the shared scope.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (...p: string[]) => readFileSync(join(__dirname, ...p), "utf8");

const scope = read("services", "replyScope.ts");
const schema = read("..", "drizzle", "schema.ts");
const migrations = read("_core", "rawMigrations.ts");
const poller = read("inboundReplyPoller.ts");

describe("the shared scope and its plumbing exist", () => {
  it("replyScope defines genuine = draftId OR campaignId, OR an email one of us wrote by hand (0486)", () => {
    expect(scope).toMatch(/or\(isNotNull\(emailReplies\.draftId\), isNotNull\(emailReplies\.campaignId\), isNotNull\(emailReplies\.answersLogId\)\)/);
    // The plain-SQL copy says the same.
    expect(scope).toContain("GENUINE_REPLY_SQL = \"((`draftId` IS NOT NULL OR `campaignId` IS NOT NULL OR `answersLogId` IS NOT NULL)");
  });

  it("email_replies carries the campaign linkage columns (0174)", () => {
    for (const col of ['prospectId: int("prospectId")', 'prospectQueueId: int("prospectQueueId")', 'campaignId: int("campaignId")']) {
      // The columns must be inside the emailReplies table definition.
      const tbl = schema.slice(schema.indexOf("export const emailReplies"), schema.indexOf("export const", schema.indexOf("export const emailReplies") + 10));
      expect(tbl).toContain(col);
    }
    expect(migrations).toContain("0174_email_replies_campaign_linkage");
    // Backfill uses the same match rule as the live poller: workspace + email,
    // newest queue row wins.
    expect(migrations).toMatch(/MAX\(id\) maxId FROM `prospect_queue`/);
  });

  it("the poller persists the queue match instead of using it transiently", () => {
    expect(poller).toContain("prospectQueueId: matchedQueueRow?.id ?? null");
    expect(poller).toContain("campaignId: matchedQueueRow?.campaignId ?? null");
    expect(poller).toContain("prospectId: matchedProspectId");
  });
});

describe("every reply surface uses the shared scope", () => {
  // 2026-11-07 (audit 2026-10-20, F44): the COUNTS moved into the one metrics
  // module, services/activityMetrics.ts — conversations' header (replySummary),
  // attention's 24h digest and the Emails page's inbound total (countReplies),
  // Home's sparkline (dailyCounts). Each surface keeps its own listing scope
  // and must call the module for the count; the module carries the scope, and
  // is pinned below like any other surface.
  const surfaces: Array<[string, string[], number]> = [
    // [file, path segments, minimum genuineReplyScope() call-sites]
    ["conversations list", ["routers", "conversations.ts"], 1],
    ["attention unhandled", ["routers", "attention.ts"], 2],
    ["emailActivity feed", ["routers", "emailActivity.ts"], 1],
    ["activityMetrics counts (replies, reply rates)", ["services", "activityMetrics.ts"], 3],
    ["replyClassifier sweep", ["services", "replyClassifier.ts"], 1],
    ["leadScoring engagement", ["routers", "leadScoring.ts"], 1],
    ["performanceMetrics attribution", ["services", "performanceMetrics.ts"], 1],
    ["personHistory call context", ["services", "personHistory.ts"], 1],
  ];
  for (const [label, segs, min] of surfaces) {
    it(`${label} calls genuineReplyScope()`, () => {
      const src = read(...segs);
      const calls = (src.match(/genuineReplyScope\(\)/g) ?? []).length;
      expect(calls, `${label}: expected >= ${min} call-sites`).toBeGreaterThanOrEqual(min);
    });
  }

  // 2026-11-07 (F44): trend7d buckets workspace days through the metrics
  // module; its replies read genuineRepliesWhere, the shared scope.
  it("trend7d's replies series reads the shared scope", () => {
    const ws = read("routers", "workspace.ts");
    expect(ws).toContain('dailyCounts(db, ctx.workspace.id, "replies", 7, tz, nowMs)');
    const m = read("services", "activityMetrics.ts");
    const fn = m.slice(m.indexOf("export async function dailyCounts("), m.indexOf("/* ── Leads"));
    expect(fn).toContain("genuineRepliesWhere(ws, { start: since })");
    const where = m.slice(m.indexOf("export function genuineRepliesWhere("), m.indexOf("export async function countReplies("));
    expect(where).toContain("genuineReplyScope()");
  });

  it("the reply counts on those surfaces are the module's", () => {
    expect(read("routers", "conversations.ts")).toContain("return replySummary(db, ctx.workspace.id);");
    expect(read("routers", "attention.ts")).toContain("countReplies(db, ws, { start: since })");
    expect(read("routers", "emailActivity.ts")).toContain("countReplies(db, wsId),");
  });

  it("no surface file re-derives the scope inline against draftId alone", () => {
    // conversations + attention + emailActivity must not carry their own
    // isNotNull(draftId) reply filters any more (joins on draftId for
    // draft-specific breakdowns live elsewhere and are allowed).
    for (const segs of [["routers", "conversations.ts"], ["routers", "attention.ts"]] as const) {
      expect(read(...segs)).not.toContain("isNotNull(emailReplies.draftId)");
    }
  });
});
