/**
 * Introducer credit (MissionForge review I4, step 6). IntroducedBy names the
 * people whose confirmed introductions led to a company, a deal or a person;
 * it shows nothing when there are none. IntroducersReport is what each
 * introducer brought and won over the last year.
 */
import { trpc } from "@/lib/trpc";
import { Handshake } from "lucide-react";

const fmtDate = (d: Date | string | null) => (d ? new Date(d).toLocaleDateString() : "");
const money = (n: number) => n.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 0 });

export function IntroducedBy({ accountId, opportunityId, email }: { accountId?: number; opportunityId?: number; email?: string | null }) {
  const enabled = !!(accountId || opportunityId || email);
  const { data } = trpc.introductions.creditFor.useQuery(
    { accountId, opportunityId, email: email || undefined },
    { enabled },
  );
  if (!enabled || !data?.length) return null;
  const seen = new Set<string>();
  const people = data.filter((r) => {
    const k = (r.introducerEmail ?? r.introducerName ?? "").toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return (
    <div className="rounded-xl border bg-card p-3 text-xs" data-introduced-by="">
      <p className="flex items-center gap-1.5 font-semibold text-foreground"><Handshake className="size-3.5" /> Introduced by</p>
      <ul className="mt-1 space-y-0.5">
        {people.map((r) => (
          <li key={r.id} className="text-foreground">
            <span className="font-medium">{r.introducerName || r.introducerEmail || "Someone"}</span>
            {r.introducerName && r.introducerEmail && <span className="text-muted-foreground"> · {r.introducerEmail}</span>}
            {r.introducedName && <span className="text-muted-foreground"> · introduced {r.introducedName}</span>}
            <span className="text-muted-foreground"> · {fmtDate(r.introducedAt)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function IntroducersReport() {
  const { data, isLoading } = trpc.introductions.introducers.useQuery({ days: 365 });
  if (isLoading) return <p className="text-xs text-muted-foreground">Loading…</p>;
  if (!data?.length) return <p className="text-xs text-muted-foreground">No confirmed introductions in the last year yet. Confirm one under "To act on" and it counts here.</p>;
  return (
    <div className="rounded-xl border bg-card p-3" data-introducers="">
      <p className="text-xs text-muted-foreground">Confirmed introductions in the last 12 months, and the deals they led to. Link a deal to an introduction to give it credit.</p>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-left text-muted-foreground">
              <th className="py-1 pr-3 font-medium">Introducer</th>
              <th className="py-1 pr-3 font-medium text-right">Introductions</th>
              <th className="py-1 pr-3 font-medium text-right">Companies</th>
              <th className="py-1 pr-3 font-medium text-right">Deals</th>
              <th className="py-1 pr-3 font-medium text-right">Won</th>
              <th className="py-1 pr-3 font-medium text-right">Won value</th>
              <th className="py-1 font-medium">Last</th>
            </tr>
          </thead>
          <tbody>
            {data.map((r) => (
              <tr key={r.key} className="border-t">
                <td className="py-1 pr-3 text-foreground"><span className="font-medium">{r.name}</span>{r.email && r.email !== r.name && <span className="text-muted-foreground"> · {r.email}</span>}</td>
                <td className="py-1 pr-3 text-right tabular-nums">{r.introductions}</td>
                <td className="py-1 pr-3 text-right tabular-nums">{r.companies}</td>
                <td className="py-1 pr-3 text-right tabular-nums">{r.deals}</td>
                <td className="py-1 pr-3 text-right tabular-nums">{r.won}</td>
                <td className="py-1 pr-3 text-right tabular-nums">{r.wonValue ? money(r.wonValue) : "—"}</td>
                <td className="py-1 text-muted-foreground">{fmtDate(r.lastAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
