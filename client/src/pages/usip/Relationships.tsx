/**
 * Relationships, a tab of Companies (owner, 2027-01-01): every company you
 * are in business or in conversation with, the weakest first, each with what
 * costs it points and the one thing to do about it. Scored from what is on
 * record (services/relationships.ts); the same score as on the company's page.
 */
import { useState } from "react";
import { HeartPulse } from "lucide-react";
import { Link } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { CheckIn, CheckInAway, CheckInMenu } from "@/components/usip/CheckIn";
import { BAND_LABEL, BAND_STYLE } from "@/components/usip/RelationshipHealthCard";
import { EmptyState, PageHeader, QueryError, Shell } from "@/components/usip/Shell";
import { useReadOnlyWorkspace } from "@/hooks/useReadOnlyWorkspace";
import { useStageLabel } from "@/lib/stageLabels";
import { trpc, type RouterOutputs } from "@/lib/trpc";
import { urlParam, useUrlState } from "@/lib/urlState";
import { cn } from "@/lib/utils";

type Relationship = RouterOutputs["relationshipHealth"]["all"]["rows"][number];
type Band = Relationship["band"];
const LABEL: Record<Band, string> = { ...BAND_LABEL, new: "New" };
const STYLE: Record<Band, string> = { ...BAND_STYLE, new: "bg-muted text-foreground" };
const BANDS: readonly Band[] = ["at_risk", "watch", "healthy", "new"];
/** Beside those, the ones somebody snoozed or deleted: out of every other choice. */
const SHOWS = ["any", ...BANDS, "away"] as const;
const A_PAGE = 50;

/** Where the next step is taken: a message to write, or the page the step belongs on. */
export function stepPlace(r: Pick<Relationship, "accountId" | "band" | "deal" | "next">): "write" | { href: string; label: string } {
  // Nobody has written to a new one yet: a check-in would speak of a silence there never was.
  if (r.band !== "new" && r.next && ["recency", "cadence", "two_way"].includes(r.next.key)) return "write";
  return r.deal ? { href: `/opportunities/${r.deal.id}`, label: "Open the deal" } : { href: `/v2/companies/${r.accountId}`, label: "Open the company" };
}

export function RelationshipRow({ r, owner, readOnly }: { r: Relationship; owner: string | null; readOnly: boolean }) {
  const stageLabel = useStageLabel();
  const place = stepPlace(r);
  return (
    <li className="space-y-1.5 rounded-xl border bg-card p-3" data-relationship={r.band}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]">
          <Link href={`/v2/companies/${r.accountId}`} className="text-sm font-medium text-foreground hover:underline">{r.name}</Link>
          <p className="text-xs text-muted-foreground">
            {r.customer && "Customer · "}
            {r.deal && <><Link href={`/opportunities/${r.deal.id}`} className="text-foreground hover:underline">{r.deal.name}</Link> ({stageLabel(r.deal.stage)}) · </>}
            {r.daysSinceTouch === null ? "No contact yet" : r.daysSinceTouch === 0 ? "In touch today" : `Last contact ${r.daysSinceTouch} ${r.daysSinceTouch === 1 ? "day" : "days"} ago`}
            {owner && ` · ${owner}`}
          </p>
        </div>
        <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium", STYLE[r.band])}>{r.band === "new" ? LABEL.new : `${r.score} · ${LABEL[r.band]}`}</span>
      </div>
      {r.reasons.length > 0 && r.band !== "new" && <p className="text-xs text-muted-foreground">{r.reasons.join(" · ")}</p>}
      {r.away ? <CheckInAway accountId={r.accountId} until={r.away.until} readOnly={readOnly} /> : r.next && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 flex-1 basis-56 text-xs text-foreground"><span className="font-medium">Next step:</span> {r.next.text}</p>
          {place !== "write" ? (
            <div className="flex items-center gap-1">
              <Button asChild size="sm" variant="outline"><Link href={place.href}>{place.label}</Link></Button>
              {!readOnly && <CheckInMenu accountId={r.accountId} name={r.name} />}
            </div>
          ) : !readOnly && <CheckIn accountId={r.accountId} name={r.name} />}
        </div>
      )}
    </li>
  );
}

const pill = (on: boolean) => cn("inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-medium", on ? "border-primary bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:text-foreground");

export default function Relationships() {
  const { user } = useAuth();
  const readOnly = !!useReadOnlyWorkspace();
  const [who, setWho] = useUrlState("who", urlParam.oneOf(["me", "all"] as const, "me"));
  const [band, setBand] = useUrlState("health", urlParam.oneOf(SHOWS, "any"));
  const [shown, setShown] = useState(A_PAGE);
  const q = trpc.relationshipHealth.all.useQuery({ who });
  const team = trpc.team.list.useQuery(undefined, { enabled: who === "all" }).data as Array<{ userId: number; name: string | null }> | undefined;
  const rows = q.data?.rows ?? [];
  const shownAs = (b: (typeof SHOWS)[number]) => rows.filter((r) => b === "away" ? r.away : !r.away && (b === "any" || r.band === b));
  const picked = shownAs(band);
  const ownerName = (id: number | null) => who === "me" ? null : id === null ? "Nobody's" : id === user?.id ? "Yours" : team?.find((m) => m.userId === id)?.name ?? null;
  return (
    <Shell title="Relationships">
      <div className="flex h-full flex-col" data-tour-id="relationships">
        <PageHeader title="Relationships" pageKey="relationships" icon={<HeartPulse className="size-5" />}
          description="Companies with an open deal, a contract or a recent conversation, the weakest first, and the one thing to do about each." />
        <div className="flex-1 space-y-3 overflow-auto p-4 md:p-6">
          <div className="flex flex-wrap items-center gap-2">
            <div role="radiogroup" aria-label="Whose relationships" className="inline-flex rounded-md border bg-card p-0.5">
              {(["me", "all"] as const).map((v) => (
                <button key={v} type="button" role="radio" aria-checked={who === v} onClick={() => { setShown(A_PAGE); setWho(v); }}
                  className={cn("h-7 rounded px-2.5 text-xs font-medium", who === v ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
                  {v === "me" ? "Mine" : "Everyone's"}
                </button>
              ))}
            </div>
            {rows.length > 0 && (
              <div role="group" aria-label="How they are doing" className="flex flex-wrap gap-1.5">
                {SHOWS.map((b) => {
                  const n = shownAs(b).length;
                  if (!n && b !== band) return null;
                  return (
                    <button key={b} type="button" aria-pressed={band === b} className={pill(band === b)} onClick={() => { setShown(A_PAGE); setBand(b); }}>
                      {b === "any" ? "All" : b === "away" ? "Put away" : LABEL[b]} <span className="tabular-nums">{n.toLocaleString()}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          {q.isError && !q.data ? <QueryError message={q.error.message} onRetry={() => q.refetch()} what="the relationships" />
            : !q.data ? <p className="text-sm text-muted-foreground" aria-busy="true">Working them out…</p>
            : rows.length === 0 ? (
              <EmptyState icon={HeartPulse} title={who === "me" ? "None of these are yours yet" : "No relationships yet"}
                description={who === "me" ? "A company shows here once you own its deal, look after it as a customer, or own its record." : "A company shows here once it has an open deal, is a customer, or answered or met you in the last 90 days."}
                action={who === "me" ? <Button size="sm" variant="outline" onClick={() => setWho("all")}>Show everyone's</Button> : undefined} />
            ) : picked.length === 0 ? <p className="text-sm text-muted-foreground">{band === "any" ? "All of them are put away right now." : `None of them is ${band === "away" ? "put away" : LABEL[band].toLowerCase()} right now.`}</p>
            : <ul className="space-y-2">{picked.slice(0, shown).map((r) => <RelationshipRow key={r.accountId} r={r} owner={ownerName(r.ownerUserId)} readOnly={readOnly} />)}</ul>}
          {picked.length > shown && <Button size="sm" variant="outline" onClick={() => setShown(shown + A_PAGE)}>Show more ({(picked.length - shown).toLocaleString()} left)</Button>}
          {(q.data?.more ?? 0) > 0 && <p className="text-xs text-muted-foreground">{q.data!.more.toLocaleString()} more companies are live than are scored at once. Those with an open deal come first.</p>}
        </div>
      </div>
    </Shell>
  );
}
