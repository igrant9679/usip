/**
 * What the workspace's products have brought (owner, 2027-01-01): one
 * product's numbers on its own page, and all of them side by side in the
 * catalog. Both read `products.results`, so they can't disagree.
 */
import { Link } from "wouter";
import { trpc, type RouterOutputs } from "@/lib/trpc";
import { fmt$, Section } from "@/components/usip/Common";
import { DetailSection } from "@/components/usip/DetailShell";
import { useProductView } from "@/hooks/useProductView";

type Result = RouterOutputs["products"]["results"][number];

/** Of those written to, how many did; nothing where nobody was. */
export const share = (n: number, of: number): string | null => (of > 0 && n > 0 ? `${n / of < 0.01 ? "under 1" : Math.round((n / of) * 100)}%` : null);
const deals = (d: { count: number; value: number }) => (d.count && d.value ? fmt$(d.value) : null);
const broughtAny = (r: Result) => r.written + r.booked + r.open.count + r.won.count > 0;

const PEOPLE = "Counted since each campaign and sequence began. Somebody in two of them counts in both.";

/** On a product's own page. */
export function WhatItBrought({ productId }: { productId: number }) {
  const q = trpc.products.results.useQuery();
  const view = useProductView();
  if (!q.data) return null;
  const r = q.data.find((x) => x.productId === productId);
  const figures: Array<{ label: string; n: number; more: string | null }> = r ? [
    { label: "People written to", n: r.written, more: null },
    { label: "Answered", n: r.answered, more: share(r.answered, r.written) },
    { label: "Interested", n: r.interested, more: share(r.interested, r.written) },
    { label: "Booked a meeting", n: r.booked, more: share(r.booked, r.written) },
    { label: "Open deals", n: r.open.count, more: deals(r.open) },
    { label: "Deals won", n: r.won.count, more: deals(r.won) },
  ] : [];
  return (
    <DetailSection title="What it has brought"
      action={r && r.open.count + r.won.count > 0 && <Link href="/pipeline" onClick={() => view.set(productId)} className="text-xs underline">Its deals</Link>}>
      {!r || !broughtAny(r) ? (
        <p className="text-sm text-muted-foreground">Nothing yet. Once a campaign or sequence that sells it has written to somebody, or a deal is about it, the numbers are here.</p>
      ) : (<>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 @md/page:grid-cols-3">
          {figures.map((f) => (
            <div key={f.label} className="min-w-0">
              <dt className="text-[11px] text-muted-foreground">{f.label}</dt>
              <dd className="tabular-nums"><span className="text-lg font-semibold">{f.n.toLocaleString()}</span>{f.more && <span className="ml-1.5 text-xs text-muted-foreground">{f.more}</span>}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 text-[11px] text-muted-foreground">{PEOPLE}</p>
      </>)}
    </DetailSection>
  );
}

/** Side by side, in the catalog: where two or more have brought something. */
export function ProductsCompared({ products }: { products: Array<{ id: number; name: string }> }) {
  const { data } = trpc.products.results.useQuery();
  const rows = products.map((p) => ({ p, r: data?.find((x) => x.productId === p.id) })).filter((x): x is { p: { id: number; name: string }; r: Result } => !!x.r && broughtAny(x.r));
  if (rows.length < 2) return null;
  const n = (v: number, more: string | null) => <td className="p-2 text-right tabular-nums whitespace-nowrap">{v.toLocaleString()}{more && <span className="ml-1 text-xs text-muted-foreground">{more}</span>}</td>;
  return (
    <Section title="What each has brought">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-secondary/50 text-xs uppercase">
            <tr><th className="text-left align-bottom p-2">Name</th>{["People written to", "Answered", "Interested", "Booked a meeting", "Open deals", "Deals won"].map((h) => <th key={h} className="text-right align-bottom p-2">{h}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map(({ p, r }) => (
              <tr key={p.id} className="border-t">
                <td className="p-2 min-w-40"><Link href={`/products/${p.id}`} className="font-medium hover:underline">{p.name}</Link></td>
                {n(r.written, null)}
                {n(r.answered, share(r.answered, r.written))}
                {n(r.interested, share(r.interested, r.written))}
                {n(r.booked, share(r.booked, r.written))}
                {n(r.open.count, deals(r.open))}
                {n(r.won.count, deals(r.won))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="p-2 text-[11px] text-muted-foreground">{PEOPLE} What no product is named on is not here.</p>
    </Section>
  );
}
