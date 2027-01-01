/**
 * A product or service the workspace sells, in the words people read
 * (owner, 2027-01-01). Shared, so the catalog, the product's own page and the
 * email writers say the same price.
 */
export const PRODUCT_KINDS = ["product", "service"] as const;
export type ProductKind = (typeof PRODUCT_KINDS)[number];

/** A link the AI may give for this product, and nothing it makes up. */
export type ProductLink = { label: string; url: string };
export const MAX_PRODUCT_LINKS = 12;

const PER = { one_time: "once", monthly: "a month", annual: "a year" } as const;

/** "$125 a month", "On request", or "" when nobody has said (a price of 0). */
export function productPriceText(p: { listPrice?: string | number | null; billingCycle?: string | null; priceOnRequest?: boolean | null }): string {
  if (p.priceOnRequest) return "On request";
  const n = Number(p.listPrice ?? 0);
  if (!Number.isFinite(n) || n <= 0) return "";
  const money = n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: Number.isInteger(n) ? 0 : 2 });
  const per = PER[(p.billingCycle ?? "annual") as keyof typeof PER];
  return per ? `${money} ${per}` : money;
}

/** What a list of links holds once anything that isn't one is left out. */
export function productLinksOf(v: unknown): ProductLink[] {
  return Array.isArray(v)
    ? v.filter((l): l is ProductLink => !!l && typeof l === "object" && typeof (l as ProductLink).label === "string" && /^https?:\/\//i.test(String((l as ProductLink).url ?? "")))
      .slice(0, MAX_PRODUCT_LINKS)
    : [];
}
