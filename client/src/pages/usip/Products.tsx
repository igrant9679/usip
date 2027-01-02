import { Button } from "@/components/ui/button";
import { ConfirmButton, Section, StatusPill } from "@/components/usip/Common";
import { ProductDialog, type ProductForm } from "@/components/usip/ProductDialog";
import { ProductsCompared } from "@/components/usip/ProductResults";
import { groupsOf } from "@/pages/usip/ProductDetail";
import { productPriceText } from "@shared/productProfile";
import { PROPOSALS_STRIP } from "@/lib/pageStrips";
import { EmptyState, PageHeader, QueryError, Shell, TableSkeleton, SubNav } from "@/components/usip/Shell";
import { PINNED_ACTIONS } from "@/components/usip/ListKit";
import { cn } from "@/lib/utils";
import { trpc } from "@/lib/trpc";
import { Archive, ArchiveRestore, Package, Pencil, Plus, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Link, useLocation } from "wouter";

export default function Products() {
  const utils = trpc.useUtils();
  const { data, isLoading, error, refetch } = trpc.products.list.useQuery();
  // Who says who it is for, and what sells it: read beside the list, which doesn't wait for it.
  const usage = trpc.products.usage.useQuery();
  const described = new Set(usage.data?.described ?? []);
  const campaignsOf = new Map((usage.data?.campaigns ?? []).map((c) => [c.productId, c.n]));
  const sequencesOf = new Map((usage.data?.sequences ?? []).map((c) => [c.productId, c.n]));
  const [, navigate] = useLocation();
  const rows = useMemo(() => [...(data ?? [])].sort((a, b) => (a.category ?? "\uffff").localeCompare(b.category ?? "\uffff") || a.name.localeCompare(b.name)), [data]);
  // Products can be edited (audit 2026-10-20, R75): a typo in a price or a
  // name could only be fixed by deleting the product, which broke every line
  // that used it.
  const [box, setBox] = useState<"new" | ProductForm | null>(null);
  const setActive = trpc.products.update.useMutation({
    onSuccess: (_d, vars) => { utils.products.list.invalidate(); toast.success(vars.patch.active ? "Product restored" : "Product archived"); },
    onError: (e) => toast.error(e.message),
  });
  // Refused by the server while a deal or quote line uses the product (R75);
  // its message says to archive instead.
  const del = trpc.products.delete.useMutation({ onSuccess: () => { utils.products.invalidate(); toast.success("Product deleted"); }, onError: (e) => toast.error(e.message) });

  return (
    <Shell title="Product catalog">
      <PageHeader title="Product catalog" description="The products and services you sell. Each can say what it does, what it costs and who it is for, and a campaign that sells one looks for that product's customers and writes about it alone. Active products can also be added to quotes and deals; archive one to take it off new ones." pageKey="products"
        icon={<Package className="size-5" />}
      >
        <Button onClick={() => setBox("new")}><Plus className="size-4" /> New product</Button>
      </PageHeader>
      <SubNav items={PROPOSALS_STRIP} />
      <div className="p-4 md:p-5 space-y-5">
        <Section title={`Products (${data?.length ?? 0})`}>
          {error ? <QueryError message={error.message} onRetry={() => refetch()} /> : isLoading ? <TableSkeleton rows={6} /> : (data ?? []).length === 0 ? <EmptyState icon={Package} title="No products yet" description="Add what you sell. A campaign can then look for that product's own customers and write about it, and quotes and deals can use its price." /> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-secondary/50 text-xs uppercase">
                  <tr><th className="text-left p-2">Name</th><th className="text-left p-2">Group</th><th className="text-left p-2">Price</th><th className="text-left p-2">Who it is for</th><th className="text-right p-2">Campaigns</th><th className="text-right p-2">Sequences</th><th className="text-left p-2">Status</th><th className={cn(PINNED_ACTIONS, "bg-[color-mix(in_srgb,var(--secondary)_50%,var(--card))] p-2")}><span className="sr-only">Actions</span></th></tr>
                </thead>
                <tbody>
                  {rows.map((p) => (
                    <tr key={p.id} className="border-t">
                      <td className="p-2 min-w-40">
                        <Link href={`/products/${p.id}`} className="font-medium hover:underline">{p.name}</Link>
                        <div className="text-xs text-muted-foreground">{p.kind === "service" ? "Service" : "Product"} · <span className="font-mono">{p.sku}</span></div>
                      </td>
                      <td className="p-2 text-muted-foreground">{p.category ?? "—"}</td>
                      <td className="p-2 whitespace-nowrap tabular-nums">{productPriceText(p) || "—"}</td>
                      <td className="p-2">{!usage.data ? "" : described.has(p.id)
                        ? <Link href={`/are/icp?product=${p.id}`} className="underline">Its own profile</Link>
                        : <span className="text-muted-foreground">Not said yet</span>}</td>
                      <td className="p-2 text-right tabular-nums">{usage.data ? campaignsOf.get(p.id) ?? 0 : ""}</td>
                      <td className="p-2 text-right tabular-nums">{usage.data ? sequencesOf.get(p.id) ?? 0 : ""}</td>
                      <td className="p-2"><StatusPill tone={p.active ? "success" : "muted"}>{p.active ? "active" : "archived"}</StatusPill></td>
                      <td className={cn(PINNED_ACTIONS, "bg-card p-2")}>
                        <Button aria-label={`Edit ${p.name}`} size="sm" variant="ghost" onClick={() => setBox(p)}><Pencil className="size-3.5" /></Button>
                        {p.active
                          ? <ConfirmButton size="sm" variant="ghost" destructive={false} ariaLabel={`Archive ${p.name}`} title={`Archive "${p.name}"?`}
                              description="It leaves the product picker for new quotes. Deals and quotes that already have it keep their lines, and its campaigns and sequences go on. You can restore it here."
                              confirmLabel="Archive" onConfirm={() => setActive.mutate({ id: p.id, patch: { active: false } })}><Archive className="size-3.5" /></ConfirmButton>
                          : <Button aria-label={`Restore ${p.name}`} size="sm" variant="ghost" disabled={setActive.isPending} onClick={() => setActive.mutate({ id: p.id, patch: { active: true } })}><ArchiveRestore className="size-3.5" /></Button>}
                        <ConfirmButton size="sm" variant="ghost" ariaLabel={`Delete ${p.name}`} title={`Delete "${p.name}"?`}
                          description="Removes the product and its customer profile for good. Its lists, segments and email templates stay, for any product. One that a campaign, sequence, form, landing page or chat sells, or that is on a deal or quote, can't be deleted: archive it instead."
                          confirmLabel="Delete" onConfirm={() => del.mutate({ id: p.id })}><Trash2 className="size-3.5" /></ConfirmButton>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>
        <ProductsCompared products={rows} />
      </div>

      {box !== null && (
        <ProductDialog key={box === "new" ? "new" : box.id} product={box === "new" ? null : box} groups={groupsOf(data)}
          onClose={() => setBox(null)} onSaved={box === "new" ? (id) => navigate(`/products/${id}`) : undefined} />
      )}
    </Shell>
  );
}
