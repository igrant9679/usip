/**
 * sendingInfrastructure.test.ts
 * Sending accounts: the create schema, the reputation ladder, the daily stats
 * and which adapter each provider gets. Which mailbox an email leaves from is
 * in sendingFixes.test.ts; the rotation engine once tested here was called by
 * nothing and is gone (sweep 2026-12-12, item 23).
 */
import { describe, it, expect } from "vitest";
import { AccountCreateInput, reputationTierFromRate } from "./routers/sendingAccounts";

// ─── Provider Validation ─────────────────────────────────────────────────────

describe("Provider validation (the real create schema)", () => {
  // This block used to check a LOCAL list that had drifted badly from the
  // shipped enum — it contained "gmail_oauth" (never a real provider) and
  // asserted "sendgrid" was INVALID while the product was selling SendGrid
  // sending. Validated against AccountCreateInput itself now.
  const base = { name: "A", fromEmail: "a@x.com" };

  it("accepts every provider the enum ships, sendgrid included", () => {
    for (const p of ["outlook_oauth", "amazon_ses", "generic_smtp", "google_oauth", "sendgrid"]) {
      expect(AccountCreateInput.safeParse({ ...base, provider: p }).success).toBe(true);
    }
  });

  it("rejects unknown providers", () => {
    for (const p of ["mailgun", "gmail_oauth", ""]) {
      expect(AccountCreateInput.safeParse({ ...base, provider: p }).success).toBe(false);
    }
  });
});

// ─── Reputation Tier ─────────────────────────────────────────────────────────

// 2026-09-20: this block used to define its OWN deriveReputationTier with
// PERCENT thresholds 1/3/5 and assert against it — a mirror test passing
// against itself, in the one file whose header condemns exactly that, while the
// shipped ladder takes a 0-1 FRACTION and cuts at 0.02/0.05/0.10. It now
// imports the real function, so the thresholds an operator sees are the ones
// under test.
describe("Reputation tier derivation", () => {
  it("0 bounces → excellent", () => expect(reputationTierFromRate(0)).toBe("excellent"));
  it("1.9% → excellent", () => expect(reputationTierFromRate(0.019)).toBe("excellent"));
  it("2% → good", () => expect(reputationTierFromRate(0.02)).toBe("good"));
  it("4.9% → good", () => expect(reputationTierFromRate(0.049)).toBe("good"));
  it("5% → fair", () => expect(reputationTierFromRate(0.05)).toBe("fair"));
  it("9.9% → fair", () => expect(reputationTierFromRate(0.099)).toBe("fair"));
  it("10% → poor", () => expect(reputationTierFromRate(0.10)).toBe("poor"));
  it("100% → poor", () => expect(reputationTierFromRate(1)).toBe("poor"));
});

// ─── Warmup Status ────────────────────────────────────────────────────────────

describe("Warmup status field", () => {
  const WARMUP_STATUSES = ["not_started", "in_progress", "completed", "paused"] as const;
  type WarmupStatus = typeof WARMUP_STATUSES[number];

  function isValidWarmupStatus(s: string): s is WarmupStatus {
    return (WARMUP_STATUSES as readonly string[]).includes(s);
  }

  it("accepts all valid warmup statuses", () => {
    for (const s of WARMUP_STATUSES) {
      expect(isValidWarmupStatus(s)).toBe(true);
    }
  });

  it("rejects invalid warmup status", () => {
    expect(isValidWarmupStatus("active")).toBe(false);
    expect(isValidWarmupStatus("")).toBe(false);
  });
});

// ─── Connection Status ────────────────────────────────────────────────────────

describe("Connection status transitions", () => {
  const VALID_STATUSES = ["connected", "disconnected", "error", "pending"] as const;
  type ConnectionStatus = typeof VALID_STATUSES[number];

  function isValidConnectionStatus(s: string): s is ConnectionStatus {
    return (VALID_STATUSES as readonly string[]).includes(s);
  }

  it("accepts all valid connection statuses", () => {
    for (const s of VALID_STATUSES) {
      expect(isValidConnectionStatus(s)).toBe(true);
    }
  });

  it("rejects invalid status", () => {
    expect(isValidConnectionStatus("ok")).toBe(false);
    expect(isValidConnectionStatus("active")).toBe(false);
  });
});

// ─── Daily Stats Aggregation ──────────────────────────────────────────────────

describe("Daily stats aggregation", () => {
  type DailyStat = { date: string; sentCount: number; deliveredCount: number; bouncedCount: number; openCount: number; clickCount: number };

  function aggregateStats(stats: DailyStat[]) {
    return stats.reduce(
      (acc, s) => ({
        totalSent: acc.totalSent + s.sentCount,
        totalDelivered: acc.totalDelivered + s.deliveredCount,
        totalBounced: acc.totalBounced + s.bouncedCount,
        totalOpens: acc.totalOpens + s.openCount,
        totalClicks: acc.totalClicks + s.clickCount,
      }),
      { totalSent: 0, totalDelivered: 0, totalBounced: 0, totalOpens: 0, totalClicks: 0 },
    );
  }

  it("aggregates empty stats to zeros", () => {
    const result = aggregateStats([]);
    expect(result).toEqual({ totalSent: 0, totalDelivered: 0, totalBounced: 0, totalOpens: 0, totalClicks: 0 });
  });

  it("aggregates single day correctly", () => {
    const result = aggregateStats([{ date: "2026-04-23", sentCount: 100, deliveredCount: 95, bouncedCount: 5, openCount: 40, clickCount: 10 }]);
    expect(result.totalSent).toBe(100);
    expect(result.totalBounced).toBe(5);
    expect(result.totalOpens).toBe(40);
  });

  it("aggregates multiple days correctly", () => {
    const stats: DailyStat[] = [
      { date: "2026-04-21", sentCount: 50, deliveredCount: 48, bouncedCount: 2, openCount: 20, clickCount: 5 },
      { date: "2026-04-22", sentCount: 75, deliveredCount: 72, bouncedCount: 3, openCount: 30, clickCount: 8 },
      { date: "2026-04-23", sentCount: 100, deliveredCount: 95, bouncedCount: 5, openCount: 40, clickCount: 10 },
    ];
    const result = aggregateStats(stats);
    expect(result.totalSent).toBe(225);
    expect(result.totalBounced).toBe(10);
    expect(result.totalOpens).toBe(90);
    expect(result.totalClicks).toBe(23);
  });

  it("computes bounce rate from aggregated stats", () => {
    const stats: DailyStat[] = [
      { date: "2026-04-23", sentCount: 100, deliveredCount: 95, bouncedCount: 5, openCount: 40, clickCount: 10 },
    ];
    const agg = aggregateStats(stats);
    const bounceRate = agg.totalSent > 0 ? (agg.totalBounced / agg.totalSent) * 100 : 0;
    expect(bounceRate).toBe(5);
  });
});

// ─── Adapter dispatch — a pool member must reach ITS transport ──────────────
//
// Pool selection is provider-agnostic (it filters on enabled + daily limit
// only), so the guarantee that a SendGrid pool member actually sends through
// SendGrid lives entirely in createEmailAdapter's dispatch order. If that
// order regresses, a SendGrid account silently falls into the SMTP adapter
// and every send fails "SMTP not configured" — the pool would look healthy
// and deliver nothing.
import { createEmailAdapter, SendGridAdapter, ImapSmtpAdapter } from "./emailAdapter";

const acct = (o: Record<string, unknown>) =>
  ({ id: 1, workspaceId: 1, name: "t", fromEmail: "t@x.com", enabled: true, ...o }) as never;

describe("Adapter dispatch (createEmailAdapter)", () => {
  it("provider=sendgrid → SendGridAdapter, even if a unipileAccountId is somehow set", () => {
    expect(createEmailAdapter(acct({ provider: "sendgrid" }))).toBeInstanceOf(SendGridAdapter);
    // Ordering is deliberate: the sendgrid check precedes the unipile bridge.
    expect(
      createEmailAdapter(acct({ provider: "sendgrid", unipileAccountId: "u1" })),
    ).toBeInstanceOf(SendGridAdapter);
  });

  // The unipile branch is not asserted here: its lazy CJS require() does not
  // resolve under vitest's ESM transform. The two cases below pin the ordering
  // that matters for pools — sendgrid first, SMTP as the final fallback.
  it("anything else → ImapSmtpAdapter", () => {
    expect(createEmailAdapter(acct({ provider: "generic_smtp" }))).toBeInstanceOf(ImapSmtpAdapter);
  });
});
