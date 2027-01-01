/**
 * The top bar's product switch: one product's records, or all of them. Shown
 * on the pages that obey it, in a workspace that has products. On a narrow bar
 * the list's own filters hold the same choice ("What it sells").
 */
import { Package } from "lucide-react";
import { ProductSelect } from "@/components/usip/ProductSelect";
import { ChoiceRows, FilterGroup } from "@/components/usip/ListKit";
import { useProductView } from "@/hooks/useProductView";

export function ProductSwitch() {
  const view = useProductView();
  if (!view.products.any) return null;
  return (
    <div className="hidden @3xl/bar:flex min-w-0 shrink items-center gap-1" data-product-switch title={view.name ? `Showing ${view.name} only` : "Showing every product"}>
      <Package aria-hidden className={view.productId == null ? "size-4 shrink-0 text-muted-foreground" : "size-4 shrink-0 text-primary"} />
      <ProductSelect value={view.productId} onChange={view.set} none="All products" label="Product to show"
        className="h-8 min-w-0 max-w-44 border-0 bg-transparent px-1.5 text-sm shadow-none hover:bg-secondary dark:bg-transparent" />
    </div>
  );
}

/**
 * The same on a page whose list has no filters, while the top bar is too narrow
 * for it. The bar is the page less its padding (2rem), so it has room from 48rem
 * and the page hands over at 50: at 48, a window of 1024 showed neither (2027-01-01).
 */
export function ProductSwitchHere() {
  const view = useProductView();
  if (!view.products.any) return null;
  return (
    <div className="flex min-w-0 items-center gap-2 @min-[50rem]/page:hidden" data-product-switch-here>
      <Package aria-hidden className={view.productId == null ? "size-4 shrink-0 text-muted-foreground" : "size-4 shrink-0 text-primary"} />
      <ProductSelect value={view.productId} onChange={view.set} none="All products" label="Product to show" className="h-8 w-full min-w-0 max-w-xs text-sm" />
    </div>
  );
}

/** The same choice among a list's filters, where a phone finds it. */
export function ProductFilterGroup({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const view = useProductView();
  if (!view.products.any) return null;
  const options: [string, string][] = [["", "Any product"],
    ...view.products.all.filter((p) => p.active || p.id === view.productId).map((p): [string, string] => [String(p.id), p.name])];
  return (
    <FilterGroup id="product" label="What it sells" icon={Package} count={view.productId == null ? 0 : 1} open={open} onToggle={onToggle}>
      <ChoiceRows value={view.productId == null ? "" : String(view.productId)} options={options} onChange={(v) => view.set(v ? Number(v) : null)} />
    </FilterGroup>
  );
}
