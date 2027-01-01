/**
 * productProfile — what the workspace says about one thing it sells, and how
 * the campaign's email writers are told it (owner, 2027-01-01: several
 * products in one workspace, each sold to other people).
 */
import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { products } from "../../drizzle/schema";
import { productLinksOf, productPriceText, type ProductLink } from "@shared/productProfile";
import type { getDb } from "../db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

const refuse = (message: string) => new TRPCError({ code: "BAD_REQUEST", message });

/** A typed web address, as one that opens. Blank is none; anything that isn't one is refused. */
export function webAddress(raw: string | null | undefined): string | null {
  const typed = raw?.trim();
  if (!typed) return null;
  let url: URL | null = null;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(typed) ? typed : `https://${typed}`); } catch { /* said below */ }
  if (!url || !/^https?:$/.test(url.protocol) || !/^[^.\s]+(\.[^.\s]+)+$/.test(url.hostname) || url.username || url.password) {
    throw refuse(`"${typed.slice(0, 80)}" isn't a web address. One looks like example.org.`);
  }
  return url.toString();
}

/** The typed links, each with words and an address. A row left empty is no link. */
export function typedLinks(links: Array<{ label: string; url: string }>): ProductLink[] {
  return links
    .map((l) => ({ label: l.label.trim(), url: l.url.trim() }))
    .filter((l) => l.label || l.url)
    .map((l) => {
      if (!l.url) throw refuse(`"${l.label}" has no address yet.`);
      const url = webAddress(l.url)!;
      return { label: l.label || new URL(url).hostname, url };
    });
}

/** A catalog code from the name, for somebody who keeps none: "County Grants Pro" → COUNTY-GRANTS-PRO, then -2. */
export function skuFor(name: string, taken: Iterable<string>): string {
  const used = new Set(Array.from(taken, (s) => s.toUpperCase()));
  const base = name.normalize("NFKD").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").toUpperCase().slice(0, 40) || "ITEM";
  for (let n = 1; ; n++) {
    const sku = n === 1 ? base : `${base}-${n}`;
    if (!used.has(sku)) return sku;
  }
}

export type ProductFacts = {
  id: number;
  name: string;
  kind: string;
  description: string | null;
  valueProposition: string | null;
  websiteUrl: string | null;
  links: ProductLink[];
  price: string;
  /** The overview of its own documents (Settings → Knowledge base). */
  knowledgeSummary: string | null;
};

/** What the writers are told about a campaign's product; null when it sells none in particular. */
export async function productFacts(db: Pick<Db, "select">, workspaceId: number, productId: number | null | undefined): Promise<ProductFacts | null> {
  if (productId == null) return null;
  const [p] = await db.select().from(products)
    .where(and(eq(products.id, productId), eq(products.workspaceId, workspaceId))).limit(1);
  if (!p) return null;
  return {
    id: p.id, name: p.name, kind: p.kind, description: p.description?.trim() || null, valueProposition: p.valueProposition?.trim() || null,
    websiteUrl: p.websiteUrl, links: productLinksOf(p.links), price: productPriceText(p),
    knowledgeSummary: p.knowledgeSummary?.trim() || null,
  };
}

/** The product as facts, one per line: what the writer reads and what its claims are checked against. */
export function productFactLines(p: ProductFacts): string {
  return [
    `Name: ${p.name} (a ${p.kind === "service" ? "service" : "product"})`,
    p.valueProposition ? `What it does for the buyer: ${p.valueProposition.slice(0, 1500)}` : null,
    p.description ? `About it: ${p.description.slice(0, 2500)}` : null,
    p.price && p.price !== "On request" ? `Price: ${p.price}` : "Price: none to give. Never state or guess one.",
    p.websiteUrl ? `Website: ${p.websiteUrl}` : null,
    ...p.links.map((l) => `Link: ${l.label} ${l.url}`),
  ].filter(Boolean).join("\n");
}
