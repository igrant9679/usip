/**
 * What an AI call was about, above its transcript (owner ask 2026-12-29).
 * Shown wherever a call opens: Calls, and Conversations → Agent calls.
 */
import { CATEGORY_LABEL, MOOD_LABEL, URGENCY_LABEL, callText, parseCallInsights } from "@shared/callInsights";
import { cn } from "@/lib/utils";

export type CallDetailRow = {
  outcome?: string | null;
  transcript?: string | null;
  insights?: unknown;
  insightsState?: string | null;
  testedByUserId?: number | null;
};

const chip = "rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-muted-foreground";

export function CallDetail({ call }: { call: CallDetailRow }) {
  const insights = parseCallInsights(call.insights);
  const text = callText(call);
  const reading = call.insightsState === "pending" || call.insightsState === "working";
  return (
    <div className="space-y-3">
      {insights ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={chip}>{CATEGORY_LABEL[insights.category]}</span>
            <span className={cn(chip, (insights.mood === "angry" || insights.mood === "frustrated") && "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300")}>
              {MOOD_LABEL[insights.mood]}
            </span>
            {insights.urgency === "high" ? (
              <span className={cn(chip, "bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300")}>{URGENCY_LABEL.high}</span>
            ) : null}
          </div>
          {insights.reason ? <p className="text-xs font-medium">{insights.reason}</p> : null}
          <p className="text-xs leading-relaxed text-foreground/90">{insights.summary}</p>
          {insights.followUps.length > 0 ? (
            <div className="text-xs">
              <div className="font-medium">{call.testedByUserId ? "Promised on the call (no tasks from a test)" : "Promised on the call"}</div>
              <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-foreground/90">
                {insights.followUps.map((f, i) => <li key={i}>{f.title}</li>)}
              </ul>
            </div>
          ) : null}
        </div>
      ) : reading ? (
        <p className="text-xs text-muted-foreground">Writing the summary…</p>
      ) : call.insightsState === "failed" ? (
        <p className="text-xs text-muted-foreground">The summary could not be written. The transcript is below.</p>
      ) : null}
      {text ? (
        <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-foreground/90">{text}</pre>
      ) : (
        <p className="text-xs text-muted-foreground">No transcript recorded for this call.</p>
      )}
    </div>
  );
}
