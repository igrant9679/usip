/**
 * A person's outreach at a glance: whether anybody has written to them, which
 * campaigns and sequences have, had or left them out and why, and what keeps
 * automatic outreach away (2026-12-31). Reads only.
 */
import { CircleSlash, Megaphone, Workflow } from "lucide-react";
import { Link } from "wouter";
import { outreachHeadline, outreachStop, placeLine } from "@shared/outreach";
import { trpc } from "@/lib/trpc";

/** Shown at once; the rest behind "Show all". */
const FEW = 4;

export function OutreachStanding({ personId }: { personId: number }) {
  const q = trpc.prospects.outreach.useQuery({ id: personId }, { staleTime: 30_000 });
  if (q.isError && !q.data) return <p className="text-xs text-muted-foreground">Couldn't read their outreach. <button type="button" className="underline" onClick={() => void q.refetch()}>Try again</button></p>;
  if (!q.data) return <p className="text-xs text-muted-foreground">Loading…</p>;
  const o = q.data, stop = outreachStop(o);
  const row = (p: (typeof o.places)[number]) => {
    const Icon = p.kind === "campaign" ? Megaphone : Workflow;
    return (
      <li key={`${p.kind}:${p.id}`} className="flex items-start gap-2 text-xs">
        <Icon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <Link href={p.kind === "campaign" ? `/are/campaigns/${p.id}` : `/v2/sequences/${p.id}`} className="break-words font-medium hover:underline">{p.name}</Link>
          <div className="break-words text-muted-foreground">{placeLine(p, o)}</div>
        </div>
      </li>
    );
  };
  return (
    <div className="space-y-2 text-sm">
      <p>
        {outreachHeadline(o)}
        {/* Theirs on the Emails page, which holds what Velocity sent and what came back. */}
        {o.addresses.length > 0 && (o.sent > 0 || o.answeredAt) && <>{" "}<Link href="/v2/emails" state={{ search: o.addresses.join(" ") }} className="text-primary hover:underline">See the emails</Link></>}
      </p>
      {stop && <p className="flex items-start gap-1.5 text-xs text-amber-800 dark:text-amber-300"><CircleSlash className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" /><span className="min-w-0">{stop}</span></p>}
      {o.places.length > 0 && <ul className="space-y-2">{o.places.slice(0, FEW).map(row)}</ul>}
      {o.places.length > FEW && (
        <details>
          <summary className="cursor-pointer py-1 text-xs text-muted-foreground hover:text-foreground">{o.places.length - FEW} more</summary>
          <ul className="mt-1 space-y-2">{o.places.slice(FEW).map(row)}</ul>
        </details>
      )}
    </div>
  );
}
