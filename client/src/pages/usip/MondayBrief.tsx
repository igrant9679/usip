/**
 * The Monday brief (MissionForge review section 5, step 6): last week's
 * numbers, relationships going quiet, this week's deadlines and each
 * person's top three, worked out now. "Put it in my drafts" adds it to the
 * email drafts for review; an admin can have it drafted to the owner every
 * Monday morning. It is never sent by itself.
 */
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { trpc } from "@/lib/trpc";
import { QueryError } from "@/components/usip/Shell";
import { cn } from "@/lib/utils";
import { formatCalendarDate } from "@shared/calendarDate";
import { formatAmount } from "@shared/money";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";
import { Mail } from "lucide-react";
import { toast } from "sonner";

const day = (d: Date | string) => new Date(d).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

export default function MondayBrief() {
  const utils = trpc.useUtils();
  const { data, isLoading, error, refetch } = trpc.mondayBrief.preview.useQuery();
  const settings = trpc.mondayBrief.getSettings.useQuery();
  const { isAdmin } = useWorkspaceRole();
  const draft = trpc.mondayBrief.draftToMe.useMutation({ onSuccess: () => toast.success("In your email drafts, for review. Nothing was sent."), onError: (e) => toast.error(e.message) });
  const set = trpc.mondayBrief.setSettings.useMutation({ onSuccess: () => { toast.success("Saved"); utils.mondayBrief.getSettings.invalidate(); }, onError: (e) => toast.error(e.message) });
  if (error) return <div className="p-4"><QueryError message={error.message} onRetry={() => refetch()} what="the Monday brief" /></div>;
  if (isLoading || !data) return <div className="p-4 text-xs text-muted-foreground">Working out this week's brief…</div>;
  const b = data.brief;
  const mode = settings.data?.mode ?? "off";
  return (
    <div className="mx-auto max-w-4xl space-y-4 p-4 md:p-5" data-monday-brief="">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm text-muted-foreground">Week of {formatCalendarDate(b.weekOf)}. Worked out from the records now; no AI.</p>
        <Button size="sm" variant="outline" className="ml-auto gap-1.5" disabled={draft.isPending} onClick={() => draft.mutate()}>
          <Mail className="size-3.5" /> {draft.isPending ? "Adding…" : "Put it in my drafts"}
        </Button>
      </div>
      <div className="rounded-xl border bg-card p-3">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xs font-medium text-foreground">Every Monday at 7 AM</p>
          <div role="radiogroup" aria-label="Monday brief" className="inline-flex rounded-md border bg-card p-0.5">
            {(["off", "draft"] as const).map((v) => (
              <button key={v} type="button" role="radio" aria-checked={mode === v} disabled={!isAdmin || set.isPending} onClick={() => set.mutate({ mode: v })}
                className={cn("h-6 px-2.5 rounded text-xs font-medium disabled:opacity-60", mode === v ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
                {v === "off" ? "Off" : "Draft it to the owner"}
              </button>
            ))}
          </div>
          <p className="text-[11px] text-muted-foreground">It goes in the email drafts for review, in the workspace's time zone. It is never sent by itself.{!isAdmin && " An admin can change this."}</p>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          ["Won last week", `${b.numbers.wonCount} · ${formatAmount(b.numbers.wonValue, { currency: data.currency })}`],
          ["New deals", String(b.numbers.newDeals)],
          ["Meetings held", String(b.numbers.meetingsHeld)],
          ["Activities logged", String(b.numbers.activities)],
        ].map(([k, v]) => (
          <div key={k} className="rounded-xl border bg-card p-3">
            <p className="text-[11px] text-muted-foreground">{k}</p>
            <p className="text-lg font-semibold text-foreground">{v}</p>
          </div>
        ))}
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="rounded-xl border bg-card p-3">
          <p className="text-xs font-semibold text-foreground">Going quiet</p>
          {!b.quiet.length ? <p className="mt-1 text-xs text-muted-foreground">Nothing going quiet.</p> : (
            <ul className="mt-1 space-y-0.5 text-xs">
              {b.quiet.map((q) => (
                <li key={q.accountId}><Link href={`/v2/companies/${q.accountId}`} className="text-blue-600 hover:underline dark:text-blue-400">{q.name}</Link>
                  <span className="text-muted-foreground">{q.dealName ? ` · ${q.dealName}` : ""} · {q.daysSinceTouch == null ? "no contact on record" : `${q.daysSinceTouch} days since the last contact`}</span></li>
              ))}
            </ul>
          )}
        </div>
        <div className="rounded-xl border bg-card p-3">
          <p className="text-xs font-semibold text-foreground">This week's deadlines</p>
          {!b.deadlines.length ? <p className="mt-1 text-xs text-muted-foreground">None.</p> : (
            <ul className="mt-1 space-y-0.5 text-xs">
              {b.deadlines.map((d) => (
                <li key={`${d.kind}-${d.id}`}><span className="text-muted-foreground">{day(d.due)} · </span>
                  {d.kind === "deal" ? <Link href={`/opportunities/${d.id}`} className="text-blue-600 hover:underline dark:text-blue-400">Deal closes: {d.title}</Link>
                    : d.kind === "agreement" ? <span>Agreement ends: {d.title}</span> : <span>{d.title}</span>}</li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <div className="rounded-xl border bg-card p-3">
        <p className="text-xs font-semibold text-foreground">Top three each</p>
        {!b.topThree.length ? <p className="mt-1 text-xs text-muted-foreground">No open tasks.</p> : (
          <div className="mt-1 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {b.topThree.map((p) => (
              <div key={p.userId}>
                <p className="text-xs font-medium text-foreground">{p.name}</p>
                <ol className="mt-0.5 list-decimal space-y-0.5 pl-4 text-xs">
                  {p.items.map((i) => <li key={i.taskId}>{i.title}{i.due && <span className="text-muted-foreground"> · due {day(i.due)}</span>}</li>)}
                </ol>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
