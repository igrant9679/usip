/**
 * CompanyProfile (/v2/companies/:id) — the full company/account profile.
 *
 * The record layout (layout step 5 part 3, 2026-12-07), shared with the
 * person page: the header (logo, identity, firmographics, score, stage +
 * actions); on the left the facts (company details, customer health, custom
 * fields); in the centre tabs opening on Activities — Activities, Notes,
 * Files, People (prospects + contacts auto-linked via the company
 * association layer), Deals, Tasks and Research (research, AI brief, brand
 * identity, enrichment history). Reads via the `companies` router; logo falls
 * back to favicon/initials.
 */
import { useMemo, useState } from "react";
import { useRoute, useLocation } from "wouter";
import { QueryError, Shell, useAccentColor } from "@/components/usip/Shell";
import { isNotFoundError } from "@/components/usip/QueryState";
import { AddToMenu } from "@/components/usip/AddToMenu";
// AccountDetail (the legacy second company page over the same row) retired
// in phase 5: its opportunities, custom fields, tasks, activities, notes and
// files live here now, so /accounts/:id can redirect to this profile.
import { CustomFieldsPanel } from "@/components/usip/CustomFieldsPanel";
import { EntityDetailTabs } from "@/components/usip/EntityDetail";
import { DetailHeader, DetailSection, RecordLayout, RecordPage } from "@/components/usip/DetailShell";
import { useUrlState, urlParam } from "@/lib/urlState";
import { RelatedTasks } from "@/pages/usip/Tasks";
import { Link } from "wouter";
import { trpc } from "@/lib/trpc";
import { useSourceNames } from "@/lib/sourceNames";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";
import { companyOutreachTargets } from "@/lib/companyPeople";
import { AccountBriefPanel } from "@/components/usip/company/AccountBriefPanel";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { CompanyAvatar } from "@/components/usip/company/CompanyAvatar";
import { CompanyResearchCard } from "@/components/usip/company/CompanyResearchCard";
import { confirmAction, StatusPill } from "@/components/usip/Common";
import {
  Globe, Link2, ExternalLink, Users, Building2, MapPin, DollarSign, Briefcase,
  RefreshCw, Archive, ArchiveRestore, ArrowLeft, Sparkles, Calendar, Gauge, BadgeCheck, Lock, HeartPulse, Pencil, Phone, Plus, UserRound,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { pressable } from "@/lib/pressable";
import { dealAmount, formatAmount } from "@shared/money";
import { RecordRenewalOrChurn } from "@/components/usip/RecordRenewalOrChurn";
import { EditContract } from "@/components/usip/CustomerContract";
import { formatCalendarDate } from "@shared/calendarDate";
import { healthShown, isUnscored } from "@shared/customerHealth";
import { npsOf } from "@shared/nps";
import { RENEWAL_STAGE_LABELS } from "@shared/renewalStage";
import { invalidateCompanyReads } from "@/lib/entityCache";
import { RelationshipHealthCard } from "@/components/usip/RelationshipHealthCard";
import { AgreementsPanel } from "@/components/usip/AgreementsPanel";
import { RecordProposals } from "@/components/usip/RecordProposals";
import { useStageLabel } from "@/lib/stageLabels";
import { AccountPlanPanel } from "@/components/usip/AccountPlanPanel";
import { IntroducedBy } from "@/components/usip/IntroducedBy";
import { EmailAddress } from "@/components/usip/WriteEmail";
import { CompanyStartDeal } from "@/components/usip/PersonDeals";
import { CompanyDialog } from "@/components/usip/CompanyDialog";
import { AddPersonDialog } from "@/components/usip/AddPersonDialog";
import { useReadOnlyWorkspace } from "@/hooks/useReadOnlyWorkspace";

const RATING_STYLE: Record<string, string> = {
  excellent: "bg-emerald-100 text-emerald-800", good: "bg-blue-100 text-blue-800",
  fair: "bg-amber-100 text-amber-800", not_a_fit: "bg-gray-100 text-gray-600",
};

/** The centre's tabs, kept in the address as ?tab= (layout step 5 part 3). */
const COMPANY_TABS = ["activities", "notes", "files", "people", "deals", "tasks", "research"] as const;
type CompanyTab = (typeof COMPANY_TABS)[number];

// The shared compact format (R98); nothing shown for no amount.
function fmtMoney(n?: number | null) {
  return n ? formatAmount(n, { compact: true }) : null;
}

export default function CompanyProfile() {
  const [, params] = useRoute("/v2/companies/:id");
  const [, setLocation] = useLocation();
  const accent = useAccentColor();
  // The workspace role, which companies.enrich and archive check (R10). The
  // platform role this read hid both from every workspace manager and admin.
  const { isManager: canManage, isAdmin } = useWorkspaceRole();
  const id = Number(params?.id);
  const utils = trpc.useUtils();

  const { data: c, isLoading, error, refetch } = trpc.companies.get.useQuery({ accountId: id }, { enabled: Number.isFinite(id) });
  const { data: contacts } = trpc.companies.contacts.useQuery({ accountId: id }, { enabled: Number.isFinite(id) });
  // This company's deals, asked of the server; it loaded every deal in the
  // workspace and filtered here (audit 2026-10-20, R66).
  // The list is capped at 200 unless asked (X4.1); a company page asks for up to 1,000 of its own deals.
  const { data: companyOpps } = trpc.opportunities.list.useQuery({ accountId: id, limit: 1000 }, { enabled: Number.isFinite(id) && id > 0 });
  const opps = (companyOpps ?? []) as any[];
  const stageLabel = useStageLabel();
  const readOnly = useReadOnlyWorkspace();
  const [box, setBox] = useState<"edit" | "person" | null>(null);
  const { data: team = [] } = trpc.team.list.useQuery();
  const { data: history } = trpc.companies.enrichmentHistory.useQuery({ accountId: id }, { enabled: Number.isFinite(id) });
  const [tab, setTab] = useUrlState("tab", urlParam.oneOf(COMPANY_TABS, "activities"));

  const enrich = trpc.companies.enrich.useMutation({
    onSuccess: (r) => { toast.success(`Enriched — ${r.fieldsUpdated.length} field(s) updated`); invalidateCompanyReads(utils); },
    onError: (e) => toast.error(e.message),
  });
  const archive = trpc.companies.archive.useMutation({
    onSuccess: () => { toast.success("Company archived"); setLocation("/v2/companies"); },
    onError: (e) => toast.error(e.message),
  });
  const restore = trpc.companies.restore.useMutation({
    onSuccess: () => { toast.success("Company restored"); invalidateCompanyReads(utils); },
    onError: (e) => toast.error(e.message),
  });
  // Each kind of row in its own list, each person once (R3).
  const targets = useMemo(() => companyOutreachTargets((contacts ?? []) as any[]), [contacts]);

  const hq = useMemo(() => c ? [c.hqCity, c.hqState, c.hqCountry].filter(Boolean).join(", ") || c.region || null : null, [c]);

  // A failed load and a missing company are different facts (audit X1.6).
  if (error && !c && !isNotFoundError(error)) return <Shell title="Company"><QueryError what="this company" message={error.message} onRetry={() => { void refetch(); }} /></Shell>;
  if (isLoading) return <Shell title="Company"><div className="p-6 space-y-3">{Array.from({ length: 5 }).map((_, i) => <div key={i} className="h-16 rounded-lg bg-muted/50 animate-pulse" />)}</div></Shell>;
  if (!c) return <Shell title="Company"><div className="p-10 text-center text-sm text-muted-foreground">Company not found. <button className="text-blue-600 dark:text-blue-400 hover:underline" onClick={() => setLocation("/v2/companies")}>Back to companies</button></div></Shell>;

  const score = c.score as { value: number | null; rating: string | null } | undefined;

  return (
    <Shell title={c.name}>
      <RecordPage style={{ ["--co-accent" as any]: accent }}>
        {/* The shared detail header (layout step 5 part 3): the same markup
            this page drew by hand, now the one the person page uses. */}
        <DetailHeader
          back={{ href: "/v2/companies", label: "Companies" }}
          avatar={<CompanyAvatar name={c.name} domain={c.domain} logoUrl={c.logo?.url} faviconUrl={c.logo?.faviconUrl} size="lg" />}
          title={c.name}
          tourId="page-company-detail"
          badges={<>
            {score?.rating && <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${RATING_STYLE[score.rating] ?? RATING_STYLE.not_a_fit}`}>{score.value != null ? Math.round(score.value) : "–"} {score.rating.replace("_", " ")}</span>}
            {c.accountStage && <Badge variant="outline" className="text-[11px]">{c.accountStage}</Badge>}
            {c.dataStatus && <Badge variant="secondary" className="text-[11px] capitalize">{c.dataStatus}</Badge>}
            {(c as any).archivedAt && <Badge variant="outline" className="text-[11px] border-amber-500/50 text-amber-700 dark:text-amber-400">Archived</Badge>}
          </>}
          meta={<>
            {c.domain && <a href={`https://${c.domain}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline"><Globe className="size-3.5" />{c.domain}</a>}
            {c.linkedinCompanyUrl && <a href={c.linkedinCompanyUrl.startsWith("http") ? c.linkedinCompanyUrl : `https://${c.linkedinCompanyUrl}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline"><Link2 className="size-3.5" />LinkedIn</a>}
            {c.industry && <span className="inline-flex items-center gap-1"><Briefcase className="size-3.5" />{c.industry}</span>}
            <span className="inline-flex items-center gap-1"><Users className="size-3.5" />{c.contactCount} contact{c.contactCount === 1 ? "" : "s"}</span>
          </>}
          actions={<>
            {!readOnly && <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setBox("edit")}><Pencil className="size-3.5" /> Edit</Button>}
            {canManage && <Button size="sm" className="gap-1.5" disabled={enrich.isPending} onClick={() => enrich.mutate({ accountId: id })}><RefreshCw className={`size-3.5 ${enrich.isPending ? "animate-spin" : ""}`} /> Enrich</Button>}
            {/* Put this company's people into outreach from here (seams
                audit, phase 2) — the profile could only "Find people" before,
                which opened People unfiltered and enrolled no one. */}
            {targets.count > 0 && (
              <AddToMenu prospectIds={targets.prospectIds} contactIds={targets.contactIds} label={`Add ${targets.count} ${targets.count === 1 ? "person" : "people"} to…`} />
            )}
            <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setLocation(`/v2/people?q=${encodeURIComponent(c.name ?? "")}`)}><Sparkles className="size-3.5" /> Find people</Button>
            {isAdmin && ((c as any).archivedAt
              ? <Button size="sm" variant="outline" className="gap-1.5" disabled={restore.isPending} onClick={() => restore.mutate({ accountId: id })}><ArchiveRestore className="size-3.5" /> Restore</Button>
              : <Button aria-label="Archive company" size="sm" variant="outline" className="gap-1.5 text-red-600 dark:text-red-400" onClick={() => { confirmAction({ title: `Archive ${c.name}?`, description: "The company is hidden from active views. You can restore it from Companies → Archived.", confirmLabel: "Archive", destructive: false }, () => { archive.mutate({ accountId: id }); }); }}><Archive className="size-3.5" /></Button>)}
          </>}
        />

        {/* The record layout (layout step 5 part 3): facts on the left,
            activity in the centre, the actions in the header above. */}
        <RecordLayout
          factsLabel={`About ${c.name}`}
          facts={<>
            <DetailSection title="Company details">
              <div className="grid grid-cols-2 gap-4 text-sm">
                <Detail icon={Briefcase} label="Industry" value={c.industry} />
                <Detail icon={Users} label="Employees" value={c.employeeCount ? c.employeeCount.toLocaleString() : c.employeeBand} />
                <Detail icon={DollarSign} label="Revenue" value={fmtMoney(c.revenue == null ? null : Number(c.revenue)) ?? c.revenueBand} />
                <Detail icon={MapPin} label="Headquarters" value={hq} />
                <Detail icon={Globe} label="Website" value={c.websiteUrl || c.domain} />
                <Detail icon={Phone} label="Phone" value={c.companyPhone} />
                <Detail icon={UserRound} label="Owner" value={team.find((m) => m.userId === c.ownerUserId)?.name} />
                <Detail icon={Building2} label="Founded" value={c.foundedYear ? String(c.foundedYear) : null} />
                <Detail icon={Gauge} label="Company score" value={score?.value != null ? `${Math.round(score.value)} (${score.rating?.replace("_", " ")})` : null} />
                <Detail icon={Calendar} label="Last enriched" value={c.lastEnrichedAt ? new Date(c.lastEnrichedAt).toLocaleDateString() : null} />
                <Detail icon={Building2} label="Legal name" value={(c as any).legalName} />
              </div>
              {c.description && <p className="mt-3 text-[13px] text-muted-foreground whitespace-pre-wrap">{c.description}</p>}
            </DetailSection>

            {/* Customer health and ARR, as stored (U26), with the renewal or
                churn recorded from here (F36). Nothing for a non-customer. */}
            <CustomerHealthCard accountId={id} accountName={c.name} />

            {/* Relationship health (MissionForge review, step 4): the score
                from contact, deals and proposals, its reasons, the next step,
                and a check-in when it is going quiet. */}
            <RelationshipHealthCard accountId={id} />

            {/* Agreements (MissionForge review, step 6): NDAs and contracts,
                the signing link, reminders to the owner. */}
            {/* Introducer credit (MissionForge review I4): shows nothing without one. */}
            <IntroducedBy accountId={id} />

            <DetailSection title="Proposals">
              <RecordProposals accountId={id} start={{ accountId: id, title: `Proposal for ${c.name}` }} />
            </DetailSection>

            <DetailSection title="Agreements">
              <AgreementsPanel accountId={id} />
            </DetailSection>

            {/* Account plan (MissionForge review, step 6): written from the
                records on a click, then the team's to edit and export. */}
            <DetailSection title="Account plan">
              <AccountPlanPanel accountId={id} companyName={c.name} />
            </DetailSection>

            <CustomFieldsPanel entityType="account" entityId={id} />
          </>}
        >
          {/* activities · notes · files — the shared CRM tabs — then the
              company's own lists. */}
          <EntityDetailTabs
            entityType="account"
            entityId={id}
            value={tab}
            onValueChange={(v) => setTab(v as CompanyTab)}
            moreTabs={[
              {
                value: "people",
                label: `People (${contacts?.length ?? 0})`,
                content: (
                  <section className="rounded-lg border border-border">
                    <div className="flex items-center justify-between px-4 py-2.5 border-b border-border">
                      <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">People at this company ({contacts?.length ?? 0})</div>
                      {/* People filtered to this company, with every People filter and bulk action (audit 2026-10-20, F36). */}
                      <div className="flex items-center gap-1.5">
                        <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setLocation(`/v2/people?companyId=${id}`)}>Open in People</Button>
                        {!readOnly && !c.archivedAt && <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={() => setBox("person")}><Plus className="size-3.5" /> Add a person</Button>}
                      </div>
                    </div>
                    {contacts && contacts.length > 0 ? (
                      <div className="overflow-x-auto"><table className="w-full text-sm">
                        <thead className="text-left text-[11px] uppercase tracking-wide text-muted-foreground border-b border-border/60">
                          <tr><th className="px-4 py-1.5 font-medium">Name</th><th className="px-2 py-1.5 font-medium">Title</th><th className="px-2 py-1.5 font-medium">Email</th><th className="px-2 py-1.5 font-medium">Type</th></tr>
                        </thead>
                        <tbody>
                          {contacts.map((p: any) => (
                            <tr key={`${p.kind}-${p.id}`} className="border-b border-border/50 hover:bg-muted/40 cursor-pointer" {...pressable(() => setLocation(p.kind === "prospect" ? `/prospects/${p.id}` : `/contacts/${p.id}`), { row: true })}>
                              <td className="px-4 py-1.5 font-medium">{p.firstName} {p.lastName}</td>
                              <td className="px-2 py-1.5 text-muted-foreground max-w-[220px] truncate">{p.title || "—"}</td>
                              <td className="px-2 py-1.5 text-muted-foreground">{p.email ? <EmailAddress email={p.email} name={`${p.firstName} ${p.lastName}`.trim()} className="hover:text-foreground hover:underline" /> : "—"}</td>
                              <td className="px-2 py-1.5"><Badge variant="outline" className="text-[10px] capitalize">{p.kind}</Badge></td>
                            </tr>
                          ))}
                        </tbody>
                      </table></div>
                    ) : <div className="px-4 py-6 text-[13px] text-muted-foreground">No linked people yet.</div>}
                  </section>
                ),
              },
              {
                value: "deals",
                label: `Deals (${opps.length})`,
                content: (
                  <section className="rounded-lg border border-border">
                    <div className="flex items-center justify-between px-4 py-2.5 border-b border-border">
                      <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Deals ({opps.length})</div>
                      <div className="flex items-center gap-1.5">
                        <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setLocation("/pipeline")}>Open pipeline</Button>
                        {!(c as any).archivedAt && <CompanyStartDeal company={{ id, name: c.name }} people={(contacts ?? []) as any[]} />}
                      </div>
                    </div>
                    {opps.length > 0 ? (
                      <ul className="divide-y divide-border">
                        {opps.map((o: any) => (
                          <li key={o.id} className="px-4 py-2.5 flex items-center gap-3 text-sm">
                            <div className="flex-1 min-w-0">
                              <Link href={`/opportunities/${o.id}`} className="font-medium hover:underline truncate block">{o.name}</Link>
                              <div className="text-xs text-muted-foreground">{stageLabel(o.stage)} · {dealAmount(o.value)} · {o.winProb}%</div>
                            </div>
                          </li>
                        ))}
                      </ul>
                    ) : <div className="px-4 py-6 text-[13px] text-muted-foreground">No deals for this company yet.</div>}
                  </section>
                ),
              },
              { value: "tasks", label: "Tasks", content: <RelatedTasks entityType="account" entityId={id} /> },
              {
                value: "research",
                label: "Research",
                content: <>
                  {/* brand identity (company-enrichment stack) */}
                  <CompanyResearchCard account={c as any} />
                  {/* The AI Account Brief lived only in the drawer's retired
                      account view (R47). */}
                  <section className="rounded-lg border border-border p-4">
                    <AccountBriefPanel accountId={id} />
                  </section>
                  <BrandIdentityCard accountId={id} account={c as any} isAdmin={isAdmin} />
                  <section className="rounded-lg border border-border p-4">
                    <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">Enrichment history</div>
                    {history && history.length > 0 ? (
                      <div className="space-y-1.5">
                        {history.map((h: any) => (
                          <div key={h.id} className="flex items-center justify-between text-xs">
                            <span className="text-muted-foreground">{h.sourceVendor} · {h.status}{Array.isArray(h.fieldsUpdated) && h.fieldsUpdated.length ? ` · ${h.fieldsUpdated.length} field(s)` : ""}</span>
                            <span className="text-muted-foreground">{new Date(h.createdAt).toLocaleDateString()}</span>
                          </div>
                        ))}
                      </div>
                    ) : <p className="text-[13px] text-muted-foreground">Not enriched yet.</p>}
                  </section>
                </>,
              },
            ]}
          />
        </RecordLayout>
      </RecordPage>
      {box === "edit" && <CompanyDialog company={c} onClose={() => setBox(null)} />}
      {box === "person" && <AddPersonDialog company={{ id, name: c.name }} onClose={() => setBox(null)} />}
    </Shell>
  );
}

/**
 * Brand identity — the reconciler's face on the profile. Shows the verified
 * confidence + any manual override; admins can run a reconcile now, pin an
 * override (fields the reconciler must never touch), or clear it. The
 * observation list is the audit trail behind the canonical record.
 */
function BrandIdentityCard({ accountId, account, isAdmin }: {
  accountId: number;
  account: { brandConfidence?: number | null; brandVerifiedAt?: string | Date | null; brandOverride?: { name?: string; domain?: string; reason?: string } | null; name: string; domain?: string | null };
  isAdmin: boolean;
}) {
  const utils = trpc.useUtils();
  const sourceNames = useSourceNames();
  const [editing, setEditing] = useState(false);
  const [ovName, setOvName] = useState("");
  const [ovDomain, setOvDomain] = useState("");
  const { data: observations } = trpc.companies.brandObservations.useQuery({ accountId }, { enabled: Number.isFinite(accountId) });

  const invalidate = () => {
    invalidateCompanyReads(utils);
  };
  const reconcile = trpc.companies.reconcileBrand.useMutation({
    onSuccess: (r) => {
      const label = r.action === "applied" ? `verified (${r.confidence})${r.changes.length ? ` — updated ${r.changes.join(", ")}` : ""}`
        : r.action === "corroborated" ? `corroborated (${r.confidence})${r.changes.length ? ` — updated ${r.changes.join(", ")}` : ""}`
        : r.action === "candidate" ? `candidate only (${r.confidence}) — nothing changed`
        : r.action === "skipped_no_search" ? "brand search not configured"
        : "no confident match";
      toast.success(`Brand reconcile: ${label}`);
      invalidate();
    },
    onError: (e) => toast.error(e.message),
  });
  const setOverride = trpc.companies.setBrandOverride.useMutation({
    onSuccess: () => { toast.success("Brand override pinned"); setEditing(false); invalidate(); },
    onError: (e) => toast.error(e.message),
  });
  const removeOverride = trpc.companies.removeBrandOverride.useMutation({
    onSuccess: () => { toast.success("Brand override removed"); invalidate(); },
    onError: (e) => toast.error(e.message),
  });

  const override = account.brandOverride ?? null;
  return (
    <section className="rounded-lg border border-border p-4">
      <div className="flex items-center justify-between flex-wrap gap-2 mb-2">
        <div className="flex items-center gap-2">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Brand identity</div>
          {account.brandConfidence != null && (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 text-emerald-800 px-2 py-0.5 text-[11px] font-medium">
              <BadgeCheck className="size-3" /> {account.brandConfidence}
              {account.brandVerifiedAt ? ` · ${new Date(account.brandVerifiedAt).toLocaleDateString()}` : ""}
            </span>
          )}
          {override && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 text-amber-800 px-2 py-0.5 text-[11px] font-medium" title={override.reason || "Manually pinned — the reconciler never touches these fields"}>
              <Lock className="size-3" /> {[override.name && "name", override.domain && "domain"].filter(Boolean).join(" + ")} pinned
            </span>
          )}
        </div>
        {isAdmin && (
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" className="gap-1.5 h-7 text-xs" disabled={reconcile.isPending}
              onClick={() => reconcile.mutate({ accountId })}>
              <RefreshCw className={`size-3 ${reconcile.isPending ? "animate-spin" : ""}`} /> Resolve brand
            </Button>
            {override
              ? <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={removeOverride.isPending} onClick={() => removeOverride.mutate({ accountId })}>Unpin</Button>
              : <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => { setEditing((v) => !v); setOvName(account.name); setOvDomain(account.domain ?? ""); }}>Pin…</Button>}
          </div>
        )}
      </div>
      {editing && isAdmin && (
        <div className="mb-3 flex items-end gap-2 flex-wrap rounded-md bg-muted/40 p-2.5">
          <div className="min-w-[180px]">
            <div className="text-[11px] text-muted-foreground mb-1">Name</div>
            <Input aria-label="Name" className="h-7 text-xs" value={ovName} onChange={(e) => setOvName(e.target.value)} placeholder={account.name} />
          </div>
          <div className="min-w-[180px]">
            <div className="text-[11px] text-muted-foreground mb-1">Domain</div>
            <Input aria-label="Domain" className="h-7 text-xs" value={ovDomain} onChange={(e) => setOvDomain(e.target.value)} placeholder="acme.com" />
          </div>
          <Button size="sm" className="h-7 text-xs" disabled={setOverride.isPending || (!ovName.trim() && !ovDomain.trim())}
            onClick={() => setOverride.mutate({ accountId, ...(ovName.trim() ? { name: ovName.trim() } : {}), ...(ovDomain.trim() ? { domain: ovDomain.trim() } : {}) })}>
            Pin
          </Button>
          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setEditing(false)}>Cancel</Button>
        </div>
      )}
      {observations && observations.length > 0 ? (
        <div className="space-y-1.5">
          {observations.slice(0, 5).map((o: any) => (
            <div key={o.id} className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground truncate max-w-[70%]">
                {sourceNames.label(String(o.provider))} · {o.matchBasis.replace("_", " ")} · {o.matchConfidence}
                {o.rawName ? ` · ${o.rawName}` : ""}{o.normalizedDomain ? ` (${o.normalizedDomain})` : ""}
              </span>
              <span className="text-muted-foreground shrink-0">{new Date(o.observedAt).toLocaleDateString()}</span>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-[13px] text-muted-foreground">No brand observations yet{isAdmin ? " — Resolve brand queries Brand Search and records what it finds" : ""}.</p>
      )}
    </section>
  );
}

/**
 * The company as a customer (audit 2026-10-20, U26): health and ARR from the
 * customer record, as stored — no new scoring — with the contract's end and
 * its renewal stage, and Record renewal or churn (F36). A company that is not
 * a customer shows nothing.
 */
export function CustomerHealthCard({ accountId, accountName }: { accountId: number; accountName: string }) {
  const { data: cust } = trpc.cs.forAccount.useQuery({ accountId }, { enabled: Number.isFinite(accountId) && accountId > 0 });
  if (!cust) return null;
  const churned = cust.renewalStage === "churned";
  const health = healthShown(cust);
  return (
    <section className="rounded-lg border border-border p-4" aria-label="Customer health and ARR">
      <div className="flex items-center gap-2 mb-3">
        <HeartPulse className="size-4 text-muted-foreground" />
        <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Customer</div>
        <StatusPill tone={health.tone}>{health.label}</StatusPill>
        <Link href={`/customers?customer=${cust.id}`} className="ml-auto text-xs text-blue-600 dark:text-blue-400 hover:underline">Open in Customers</Link>
      </div>
      <div className="grid grid-cols-2 gap-3 text-[13px]">
        <Detail icon={Gauge} label="Health score" value={isUnscored(cust) ? null : `${cust.healthScore} / 100`} />
        <Detail icon={DollarSign} label={churned ? "ARR (churned)" : "ARR"} value={churned ? `${formatAmount(Number(cust.arr ?? 0))} lost` : formatAmount(cust.activeArr)} />
        <Detail icon={Calendar} label="Contract ends" value={cust.contractEnd ? formatCalendarDate(cust.contractEnd) : null} />
        <Detail icon={RefreshCw} label="Renewal" value={RENEWAL_STAGE_LABELS[cust.renewalStage as keyof typeof RENEWAL_STAGE_LABELS] ?? cust.renewalStage} />
      </div>
      <div className="mt-2 text-xs text-muted-foreground">
        Usage {cust.usageScore} · Engagement {cust.engagementScore} · Support {cust.supportScore} · NPS {npsOf(cust) ?? "—"}
        {churned && cust.churnReason ? ` · Churned: ${cust.churnReason}` : ""}
      </div>
      <div className="mt-3 flex flex-wrap gap-2"><RecordRenewalOrChurn customer={cust} accountName={accountName} /><EditContract customer={cust} /></div>
    </section>
  );
}

function Detail({ icon: Icon, label, value }: { icon: any; label: string; value?: string | null }) {
  return (
    <div className="flex items-start gap-2">
      <Icon className="size-4 mt-0.5 shrink-0 text-muted-foreground" />
      <div className="min-w-0">
        <div className="text-[11px] text-muted-foreground">{label}</div>
        <div className="break-words">{value || <span className="text-muted-foreground">—</span>}</div>
      </div>
    </div>
  );
}
