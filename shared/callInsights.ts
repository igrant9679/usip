/**
 * callInsights.ts — what an AI phone call was about (owner ask 2026-12-29:
 * the agent should "interpret" calls from customers).
 *
 * Read from the transcript once the call is over (server/services/
 * callInsights.ts), shown on the call wherever calls are listed.
 */

export const CALL_CATEGORIES = ["support", "billing", "complaint", "new_business", "other"] as const;
export const CALL_MOODS = ["happy", "neutral", "frustrated", "angry"] as const;
export const CALL_URGENCIES = ["low", "normal", "high"] as const;

export type CallCategory = (typeof CALL_CATEGORIES)[number];
export type CallMood = (typeof CALL_MOODS)[number];
export type CallUrgency = (typeof CALL_URGENCIES)[number];

export type CallInsights = {
  summary: string;
  /** Why they called, or why the call mattered to them, in a few words. */
  reason: string;
  category: CallCategory;
  mood: CallMood;
  urgency: CallUrgency;
  /** What our side promised to do. */
  followUps: { title: string; dueInDays: number | null }[];
};

export const CATEGORY_LABEL: Record<CallCategory, string> = {
  support: "Support",
  billing: "Billing",
  complaint: "Complaint",
  new_business: "New business",
  other: "Other",
};
export const MOOD_LABEL: Record<CallMood, string> = { happy: "Happy", neutral: "Neutral", frustrated: "Frustrated", angry: "Angry" };
export const URGENCY_LABEL: Record<CallUrgency, string> = { low: "Not urgent", normal: "Normal", high: "Urgent" };

const oneOf = <T extends string>(all: readonly T[], v: unknown, fallback: T): T =>
  (all as readonly string[]).includes(String(v)) ? (v as T) : fallback;

/** Stored (or model) JSON as CallInsights, or null when there is no summary in it. */
export function parseCallInsights(v: unknown): CallInsights | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const summary = String(o.summary ?? "").trim().slice(0, 1200);
  if (!summary) return null;
  const followUps = (Array.isArray(o.followUps) ? o.followUps : [])
    .map((f: any) => ({
      title: String(f?.title ?? "").replace(/\s+/g, " ").trim().slice(0, 200),
      dueInDays: Number.isInteger(f?.dueInDays) && f.dueInDays >= 0 && f.dueInDays <= 90 ? (f.dueInDays as number) : null,
    }))
    .filter((f) => f.title)
    .slice(0, 5);
  return {
    summary,
    reason: String(o.reason ?? "").replace(/\s+/g, " ").trim().slice(0, 160),
    category: oneOf(CALL_CATEGORIES, o.category, "other"),
    mood: oneOf(CALL_MOODS, o.mood, "neutral"),
    urgency: oneOf(CALL_URGENCIES, o.urgency, "normal"),
    followUps,
  };
}

/** The most `outcome` holds; past it, the transcript is the only full copy. */
export const OUTCOME_MAX = 8000;

/**
 * How soon a call list should look again (ms). A test call sat at "Queued" on
 * an open page after it had ended (2026-12-30): quickly while a call is live
 * or its summary is being written, otherwise often enough to show a new one.
 */
export function callsRefreshMs(rows: readonly Record<string, any>[] | undefined, nowMs = Date.now()): number {
  const since = (v: unknown) => (v ? nowMs - new Date(v as string).getTime() : Infinity);
  const moving = (rows ?? []).some((c) =>
    (["queued", "ringing", "in_progress"].includes(c.status) && since(c.startedAt ?? c.createdAt) < 3 * 3_600_000) ||
    (["pending", "working"].includes(c.insightsState) && since(c.endedAt) < 5 * 60_000));
  return moving ? 5_000 : 30_000;
}

/** The text to show for a call: its outcome, or the whole transcript when that was cut short. */
export function callText(c: { outcome?: string | null; transcript?: string | null }): string {
  if (c.transcript && (c.outcome ?? "").length >= OUTCOME_MAX) return c.transcript;
  return c.outcome || c.transcript || "";
}
