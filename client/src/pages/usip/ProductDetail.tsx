/**
 * One product or service: what it does, what it costs, who it is for and the
 * campaigns and sequences that sell it (owner, 2027-01-01: several products in one
 * workspace, each with its own customers).
 */
import { useState, type ReactNode } from "react";
import { Link, useParams } from "wouter";
import { ExternalLink, Globe, Package, Pencil, Target } from "lucide-react";
import { isNotFoundError } from "@/components/usip/QueryState";
import { trpc } from "@/lib/trpc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DetailFact, DetailHeader, DetailSection, RecordLayout, RecordPage } from "@/components/usip/DetailShell";
import { ProductDialog } from "@/components/usip/ProductDialog";
import { CoverageBar } from "@/components/usip/settings/knowledge/Coverage";
import { WhatItBrought } from "@/components/usip/ProductResults";
import { QueryError, Shell } from "@/components/usip/Shell";
import { usePermissions } from "@/hooks/usePermissions";
import { useProductView } from "@/hooks/useProductView";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";
import { areStatusLabel } from "@shared/areCampaignLabels";
import { productPriceText } from "@shared/productProfile";

const site = (url: string) => url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");

/** The pages that hold what people come in through. They have no address of their own per form, page or chat. */
const WAY_IN = {
  form: { label: "Form", href: "/v2/inbound/forms" },
  page: { label: "Landing page", href: "/v2/inbound/landing-pages" },
  chat: { label: "Website chat", href: "/v2/inbound/chat-agents" },
} as const;

const KEPT = [
  { key: "lists", one: "list", many: "lists", href: "/v2/lists" },
  { key: "segments", one: "segment", many: "segments", href: "/v2/lists/segments" },
  { key: "templates", one: "email template", many: "email templates", href: "/email-builder" },
] as const;

function Chips({ label, items, none }: { label: string; items: string[]; none: string }) {
  return (
    <div>
      <div className="text-[11px] text-muted-foreground mb-1">{label}</div>
      {items.length === 0
        ? <p className="text-[13px] text-muted-foreground">{none}</p>
        : <div className="flex flex-wrap gap-1.5">{items.map((i) => <span key={i} className="rounded-full border bg-muted/40 px-2 py-0.5 text-xs">{i}</span>)}</div>}
    </div>
  );
}

const Words = ({ text, empty }: { text: string | null; empty: ReactNode }) =>
  text?.trim() ? <p className="whitespace-pre-wrap text-sm leading-relaxed">{text}</p> : <p className="text-sm text-muted-foreground">{empty}</p>;

export default function ProductDetail() {
  const id = Number(useParams<{ id: string }>().id);
  const valid = Number.isInteger(id) && id > 0;
  const q = trpc.products.get.useQuery({ id }, { enabled: valid });
  const list = trpc.products.list.useQuery();
  const { isManager: canDescribe, isAdmin: canTeach } = useWorkspaceRole();
  const { can } = usePermissions();
  const view = useProductView();
  const known = trpc.knowledgeBase.coverage.useQuery(undefined, { enabled: valid }).data?.products.find((x) => x.id === id);
  const [editing, setEditing] = useState(false);
  const p = q.data;

  if (q.error && !p && !isNotFoundError(q.error)) return <Shell title="Product"><QueryError what="this product" message={q.error.message} onRetry={() => { void q.refetch(); }} /></Shell>;
  if (valid && q.isLoading) return <Shell title="Product"><div className="p-6 space-y-3">{Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-16 rounded-lg bg-muted/50 animate-pulse" />)}</div></Shell>;
  if (!p) return <Shell title="Product"><div className="p-10 text-center text-sm text-muted-foreground">There is no such product here. <Link href="/products" className="underline">Open the product catalog</Link></div></Shell>;

  const price = productPriceText(p);
  const size = p.icp && (p.icp.sizeMin || p.icp.sizeMax)
    ? p.icp.sizeMin && p.icp.sizeMax ? `${p.icp.sizeMin.toLocaleString()} to ${p.icp.sizeMax.toLocaleString()}` : p.icp.sizeMin ? `${p.icp.sizeMin.toLocaleString()} or more` : `up to ${p.icp.sizeMax!.toLocaleString()}`
    : null;
  const icpHref = `/are/icp?product=${p.id}`;
  const knowsHref = `/v2/settings/knowledge?product=${p.id}`;
  const documentsHref = `${knowsHref}&tab=documents`;

  // The page it opens may be showing another product's: this one's would not be on it.
  const notHidden = () => { if (view.productId != null && view.productId !== p.id) view.set(p.id); };
  const kept = KEPT.filter((k) => p.kept[k.key] > 0);

  return (
    <Shell title={p.name}>
      <RecordPage>
        <DetailHeader
          back={{ href: "/products", label: "Product catalog" }}
          icon={<Package className="size-5" />}
          title={p.name}
          badges={<>
            <Badge variant="outline" className="text-[11px]">{p.kind === "service" ? "Service" : "Product"}</Badge>
            {p.category && <Badge variant="secondary" className="text-[11px]">{p.category}</Badge>}
            {!p.active && <Badge variant="outline" className="text-[11px]">Archived</Badge>}
          </>}
          meta={p.websiteUrl && (
            <a href={p.websiteUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline">
              <Globe className="size-3.5" />{site(p.websiteUrl)}
            </a>
          )}
          actions={<>
            <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setEditing(true)}><Pencil className="size-3.5" /> Edit</Button>
            {canDescribe && <Button asChild size="sm" className="gap-1.5"><Link href={icpHref}><Target className="size-3.5" /> {p.icp ? "Change who it is for" : "Say who it is for"}</Link></Button>}
          </>}
        />
        <RecordLayout
          factsLabel={`About ${p.name}`}
          facts={<>
            <DetailSection title="Price">
              <p className="text-sm">{price || "Nobody has set one"}</p>
              {p.priceOnRequest && <p className="mt-1 text-xs text-muted-foreground">The AI never states or guesses a price for it.</p>}
            </DetailSection>
            <DetailSection title="Links the AI may give">
              {p.links.length === 0
                ? <p className="text-sm text-muted-foreground">None{p.websiteUrl ? " but the website" : ""}. A video, a demo or a page worth sending: add it under Edit, and a reply gives it where it answers what somebody asked.</p>
                : <ul className="space-y-1.5">{p.links.map((l) => (
                    <li key={l.url} className="text-sm"><a href={l.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline">{l.label} <ExternalLink className="size-3" /></a></li>
                  ))}</ul>}
            </DetailSection>
            <DetailSection title="Catalog">
              <DetailFact label="Code" value={p.sku} />
            </DetailSection>
          </>}
        >
          <div className="space-y-5">
            <WhatItBrought productId={p.id} />
            <DetailSection title="What it does for the buyer">
              <Words text={p.valueProposition} empty="Nothing yet. Campaign emails lead with this, so a sentence or two here goes a long way." />
            </DetailSection>
            <DetailSection title="About it">
              <Words text={p.description} empty="Nothing yet. The AI states nothing about it that isn't written here." />
            </DetailSection>
            <DetailSection title="Who it is for" action={p.icp && <Link href={icpHref} className="text-xs underline">Open the full profile</Link>}>
              {p.icp ? (
                <div className="space-y-3">
                  <Chips label="Job titles" items={p.icp.titles} none="Anybody" />
                  <Chips label="Industries" items={p.icp.industries} none="Any" />
                  <Chips label="Places" items={p.icp.places} none="Anywhere" />
                  {size && <DetailFact label="Employees" value={size} />}
                  {p.icp.leftOut.length > 0 && <Chips label="Not for" items={p.icp.leftOut} none="" />}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Nobody has said yet, so its campaigns look for the people the whole workspace sells to.
                  {canDescribe ? <> <Link href={icpHref} className="underline">Say who it is for</Link></> : " A manager can say who it is for."}
                </p>
              )}
            </DetailSection>
            <DetailSection title="What the AI knows about it" tag={p.documents.length ? String(p.documents.length) : undefined}
              action={<Link href={knowsHref} className="text-xs underline">{canTeach ? "Add or change" : "Open"}</Link>}>
              {known && (
                <div className="mb-3 space-y-1.5">
                  <div className="flex items-center gap-3">
                    <CoverageBar known={known.known} of={known.of} className="flex-1" />
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{known.known} of {known.of} known</span>
                  </div>
                  {known.missing.length > 0 && <p className="text-xs text-muted-foreground">Still missing: {known.missing.slice(0, 4).map((m) => m.label.toLowerCase()).join(", ")}{known.missing.length > 4 ? ` and ${known.missing.length - 4} more` : ""}.</p>}
                </div>
              )}
              {p.documents.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {p.knowledgeSummary?.trim() ? "An overview, and no documents." : "No documents yet."} Product sheets, prices and FAQs added here are used when the AI writes about it, and in nothing else.{" "}
                  {canTeach ? <Link href={documentsHref} className="underline">Add documents or web pages</Link> : "An admin can add them."}
                </p>
              ) : (
                <ul className="divide-y divide-border">
                  {p.documents.map((d) => (
                    <li key={d.id} className="flex items-center gap-2 py-1.5">
                      <span className="min-w-0 break-words text-sm">{d.title}</span>
                      {(d.status !== "ready" || !d.enabled) && <Badge variant="outline" className="text-[10px] shrink-0">{d.status === "failed" ? "Couldn't be read" : d.status === "processing" ? "Being read" : "Off"}</Badge>}
                    </li>
                  ))}
                </ul>
              )}
            </DetailSection>
            <DetailSection title="Campaigns that sell it" tag={p.campaigns.length ? String(p.campaigns.length) : undefined}
              action={p.active && <Link href={`/are/campaigns?new=1&product=${p.id}`} className="text-xs underline">New campaign</Link>}>
              {p.campaigns.length === 0 ? (
                <p className="text-sm text-muted-foreground">None yet. One that is running already can take it on under its Settings.</p>
              ) : (
                <ul className="divide-y divide-border">
                  {p.campaigns.map((c) => (
                    <li key={c.id} className="flex items-center gap-2 py-1.5">
                      <Link href={`/are/campaigns/${c.id}`} className="min-w-0 break-words text-sm font-medium hover:underline">{c.name}</Link>
                      <Badge variant="outline" className="text-[10px] shrink-0">{areStatusLabel(c.status)}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </DetailSection>
            <DetailSection title="Sequences that sell it" tag={p.sequences.length ? String(p.sequences.length) : undefined}
              action={p.active && can("manage_sequences") && <Link href={`/v2/sequences?new=1&product=${p.id}`} className="text-xs underline">New sequence</Link>}>
              {p.sequences.length === 0 ? (
                <p className="text-sm text-muted-foreground">None yet. One you have already can take it on under its Settings.</p>
              ) : (
                <ul className="divide-y divide-border">
                  {p.sequences.map((s) => (
                    <li key={s.id} className="flex items-center gap-2 py-1.5">
                      <Link href={`/v2/sequences/${s.id}`} className="min-w-0 break-words text-sm font-medium hover:underline">{s.name}</Link>
                      <Badge variant="outline" className="text-[10px] shrink-0 capitalize">{s.status}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </DetailSection>
            {p.waysIn.length > 0 && (
              <DetailSection title="Forms, pages and chats that sell it" tag={String(p.waysIn.length)}>
                <ul className="divide-y divide-border">
                  {p.waysIn.map((w) => (
                    <li key={`${w.kind}-${w.id}`} className="flex items-center gap-2 py-1.5">
                      <Link href={WAY_IN[w.kind].href} onClick={notHidden} className="min-w-0 break-words text-sm font-medium hover:underline">{w.name}</Link>
                      <span className="text-[11px] text-muted-foreground shrink-0">{WAY_IN[w.kind].label}</span>
                      {!w.live && <Badge variant="outline" className="text-[10px] shrink-0">Off</Badge>}
                    </li>
                  ))}
                </ul>
              </DetailSection>
            )}
            {kept.length > 0 && (
              <DetailSection title="Kept for it">
                <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                  {kept.map((k) => <li key={k.key}><Link href={k.href} onClick={() => view.set(p.id)} className="font-medium hover:underline">{p.kept[k.key]} {p.kept[k.key] === 1 ? k.one : k.many}</Link></li>)}
                </ul>
              </DetailSection>
            )}
          </div>
        </RecordLayout>
      </RecordPage>
      {editing && <ProductDialog product={p} groups={groupsOf(list.data)} onClose={() => setEditing(false)} />}
    </Shell>
  );
}

/** The groups in use, for the box that asks for one. */
export function groupsOf(products: Array<{ category: string | null }> | undefined): string[] {
  return Array.from(new Set((products ?? []).map((p) => p.category?.trim()).filter((c): c is string => !!c))).sort((a, b) => a.localeCompare(b));
}
