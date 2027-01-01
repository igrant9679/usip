/**
 * /prospects/:id — full profile page for a single saved prospect.
 *
 * The record layout (layout step 5 part 3, 2026-12-07), shared with the
 * company page:
 *   - Header : name + confidence chip + verification + quick actions
 *              (Add to, Re-enrich, Edit, Approve, Archive, back to list)
 *   - Left   : the facts — outreach so far, contact details, work, custom fields, the
 *              priority score and the discovery run that found them
 *   - Centre : tabs, opening on Activities — Activities, Notes, Files (the
 *              person's own and their CRM contact's), Tasks, LinkedIn,
 *              Campaigns (one dossier per campaign) and Sources (every
 *              source URL, and the verification notes)
 */
import { useState } from "react";
import { useParams, Link, useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { QueryError, Shell } from "@/components/usip/Shell";
import { NotFoundState, isNotFoundError } from "@/components/usip/QueryState";
import { DetailHeader, DetailSection, RecordLayout, RecordPage, LifecycleStepper } from "@/components/usip/DetailShell";
import { IntroducedBy } from "@/components/usip/IntroducedBy";
import { EntityDetailTabs } from "@/components/usip/EntityDetail";
import { RelatedTasks } from "@/pages/usip/Tasks";
import { useUrlState, urlParam } from "@/lib/urlState";
import { AddToMenu } from "@/components/usip/AddToMenu";
import { ProfileImageUploader, ProfileImageSourceBadge } from "@/components/usip/ProspectAvatar";
import { OutreachStanding } from "@/components/usip/people/OutreachStanding";
import { EmailAddress, SendEmailButton } from "@/components/usip/WriteEmail";
import { PersonDeals } from "@/components/usip/PersonDeals";
import { LinkedInEnrichmentFullPanel } from "@/components/usip/people/LinkedInEnrichment";
import { ProspectScoringPanel } from "@/components/usip/scoring/ProspectScoringPanel";
import { IntelligenceDossier } from "@/components/usip/are/IntelligenceDossier";
import { CustomFieldsPanel } from "@/components/usip/CustomFieldsPanel";
import { confirmAction } from "@/components/usip/Common";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { toast } from "sonner";
import { confirmPaidLookup, useSourceBudgets } from "@/components/usip/SpendPreview";
import {
  User,
  ArrowLeft,
  Pencil,
  Archive,
  ArchiveRestore,
  ShieldCheck,
  RefreshCw,
  ExternalLink,
  Linkedin,
  Mail,
  Phone,
  MapPin,
  Briefcase,
  Building2,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  Loader2,
  Globe,
  Calendar,
} from "lucide-react";
import { invalidateCompanyReads, invalidatePeopleReads } from "@/lib/entityCache";

/** The centre's tabs, kept in the address as ?tab= (layout step 5 part 3). */
const PERSON_TABS = ["activities", "notes", "files", "tasks", "linkedin", "campaigns", "sources"] as const;
type PersonTab = (typeof PERSON_TABS)[number];

function tierStyle(tier: string | null) {
  if (tier === "high") return { c: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-400", Icon: CheckCircle2 };
  if (tier === "medium") return { c: "bg-amber-500/15 text-amber-800 dark:text-amber-400", Icon: AlertTriangle };
  if (tier === "low") return { c: "bg-red-500/15 text-red-700 dark:text-red-400", Icon: AlertCircle };
  return { c: "bg-muted text-muted-foreground", Icon: AlertCircle };
}

interface EditDraft {
  firstName: string;
  lastName: string;
  title: string;
  company: string;
  companyDomain: string;
  linkedinUrl: string;
  email: string;
  phone: string;
  city: string;
  state: string;
  country: string;
  /** IANA zone (F18): where recipient-time sequences schedule this person. */
  timezone: string;
  industry: string;
}

export default function ProspectDetail() {
  const { id: idStr } = useParams<{ id: string }>();
  const id = Number(idStr);
  const [, setLocation] = useLocation();
  const utils = trpc.useUtils();

  const { data: p, isLoading, error, refetch } = trpc.prospects.get.useQuery({ id }, { enabled: !Number.isNaN(id) });
  // Campaign membership + the queueId key each membership's dossier lives
  // under — same proc the People list rows use (owner ask 2026-09-20).
  const { data: enrollments } = trpc.prospects.enrollmentsFor.useQuery(
    { ids: [id] },
    { enabled: !Number.isNaN(id) && id > 0 },
  );
  // A changed address comes back unverified (R51); say so where Verify is.
  const update = trpc.prospects.update.useMutation({
    onSuccess: (r) => { toast.success(r.emailUnverified ? "Saved — the new email is unverified until you verify it" : "Saved"); invalidatePeopleReads(utils); invalidateCompanyReads(utils); setEditing(null); },
    onError: (e) => toast.error(e.message),
  });
  const archive = trpc.prospects.archive.useMutation({
    onSuccess: () => { toast.success("Archived — hidden from People until restored"); invalidatePeopleReads(utils); },
    onError: (e) => toast.error(e.message),
  });
  const unarchive = trpc.prospects.unarchive.useMutation({
    onSuccess: () => { toast.success("Restored to People, back in review"); invalidatePeopleReads(utils); },
    onError: (e) => toast.error(e.message),
  });
  // Verify on the person page (R47, R51): the contact page that had it is
  // retired, and an edited address needs it. prospects.verifyEmail is manager+.
  const { isManager } = useWorkspaceRole();
  // What a Verify spends, said before it runs (audit 2026-10-20, F8).
  const budgets = useSourceBudgets();
  const verify = trpc.prospects.verifyEmail.useMutation({
    // Says so when the second verifier decided (services/secondVerifier).
    onSuccess: (r) => { toast.success(`Email ${r.status.replace(/_/g, " ")}${r.verifier === "warmysender" ? " · decided by the second verifier, Reoon could not" : ""}`); invalidatePeopleReads(utils); },
    onError: (e) => toast.error(e.message),
  });
  const approve = trpc.prospects.review.useMutation({
    onSuccess: (r) => {
      toast.success(r.updated ? "Approved" : "Already decided elsewhere");
      invalidatePeopleReads(utils);
    },
    onError: (e) => toast.error(e.message),
  });
  // A background run now (audit 2026-10-20, P72): the toast names the run, and
  // the run's page follows it to the end.
  const reEnrich = trpc.prospects.reEnrich.useMutation({
    onSuccess: (r) => {
      toast.success(r.joinedRunning ? `Re-enrich is already running (run #${r.runId}).` : `Re-enrich started (run #${r.runId}); this person updates when it finishes.`, {
        action: { label: "Open run", onClick: () => setLocation(`/v2/people?tab=net-new&runId=${r.runId}`) },
      });
      utils.discovery.listRuns.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  const [editing, setEditing] = useState<EditDraft | null>(null);
  const [tab, setTab] = useUrlState("tab", urlParam.oneOf(PERSON_TABS, "activities"));

  // A failed load and a missing person are different facts (audit X1.6).
  if (error && !p && !isNotFoundError(error)) {
    return <Shell title="Person"><QueryError what="this person" message={error.message} onRetry={() => { void refetch(); }} /></Shell>;
  }
  if (isLoading) {
    return <Shell title="Person"><div className="p-4 md:p-5 text-center text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin inline mr-2" /> Loading…</div></Shell>;
  }
  if (!p) {
    return <Shell title="Person"><NotFoundState what="person" backHref="/v2/people" backLabel="Back to People" /></Shell>;
  }

  const sourceUrls = (p.sourceUrls as string[] | null) ?? [];
  const fullName = `${p.firstName} ${p.lastName}`.trim();
  // The company record this person is linked to, for the Company fact's link.
  const accountId = (p as { accountId?: number | null }).accountId ?? null;
  const campaigns = (enrollments?.[id]?.campaigns ?? []) as any[];
  const { c: tierClass, Icon: TierIcon } = tierStyle(p.confidenceTier);

  const startEdit = () => setEditing({
    firstName: p.firstName ?? "",
    lastName: p.lastName ?? "",
    title: p.title ?? "",
    company: p.company ?? "",
    companyDomain: p.companyDomain ?? "",
    linkedinUrl: p.linkedinUrl ?? "",
    email: p.email ?? "",
    phone: p.phone ?? "",
    city: p.city ?? "",
    state: p.state ?? "",
    country: p.country ?? "",
    timezone: (p as { timezone?: string | null }).timezone ?? "",
    industry: p.industry ?? "",
  });

  return (
    <Shell title={fullName}>
      <RecordPage>
      {/* v2 detail shell (phase 5): the avatar + identity + verification
          banner that used to be two stacked cards ARE the header now. The
          avatar appears only here, on the full profile — never in results. */}
      <DetailHeader
        back={{ href: "/v2/people", label: "People" }}
        avatar={<ProfileImageUploader image={p.profile_image} name={fullName} prospectId={id} size="lg" />}
        title={fullName}
        tourId="page-prospect-detail"
        badges={<>
          {/* How sure the finder was of these details. Most people were never graded: "—/100 · unscored" said nothing, beside a fit score further down. */}
          {p.confidenceScore != null && <Badge className={`text-[11px] gap-1 ${tierClass}`} title="How sure Velocity is that these details are right"><TierIcon className="size-3" /> {p.confidenceScore}/100 · {p.confidenceTier ?? "unscored"}</Badge>}
          {p.verificationStatus === "verified" && <Badge variant="outline" className="text-[11px] border-emerald-500/40 text-emerald-700 dark:text-emerald-400">verified</Badge>}
          {p.verificationStatus === "needs_review" && <Badge variant="outline" className="text-[11px] border-amber-500/40 text-amber-700 dark:text-amber-400">needs review</Badge>}
          {p.verificationStatus === "rejected" && <Badge variant="outline" className="text-[11px] border-destructive/40 text-destructive">archived</Badge>}
          {p.linkedinUrlVerified && <Badge variant="outline" className="text-[11px] border-emerald-500/40 text-emerald-700 dark:text-emerald-400 gap-1"><Linkedin className="size-2.5" /> LinkedIn verified</Badge>}
          {p.profile_image?.url ? <ProfileImageSourceBadge source={p.profile_image.source_type} /> : null}
          {/* The CRM spine (phase 6): where this person is, derived server-side. */}
          {(p as any).lifecycle && (
            <LifecycleStepper
              stage={(p as any).lifecycle.stage}
              hrefs={{
                lead: (p as any).lifecycle.leadId ? `/leads/${(p as any).lifecycle.leadId}` : undefined,
                opportunity: (p as any).lifecycle.opportunityId ? `/opportunities/${(p as any).lifecycle.opportunityId}` : undefined,
                customer: (p as any).lifecycle.customerId ? `/customers?customer=${(p as any).lifecycle.customerId}` : undefined,
              }}
            />
          )}
        </>}
        meta={<>
          {p.title && <span className="inline-flex items-center gap-1"><Briefcase className="size-3.5" />{p.title}</span>}
          {p.company && (accountId
            ? <Link href={`/v2/companies/${accountId}`} className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline"><Building2 className="size-3.5" />{p.company}</Link>
            : <span className="inline-flex items-center gap-1"><Building2 className="size-3.5" />{p.company}</span>)}
          {p.email && <EmailAddress email={p.email} name={fullName} className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline"><Mail className="size-3.5" />{p.email}</EmailAddress>}
          {p.linkedinUrl && <a href={p.linkedinUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline"><Linkedin className="size-3.5" />LinkedIn</a>}
          {p.lastEnrichedAt && <span className="inline-flex items-center gap-1"><Calendar className="size-3.5" />Enriched {new Date(p.lastEnrichedAt).toLocaleDateString()}</span>}
        </>}
        actions={<>
          {p.email && <SendEmailButton email={p.email} name={fullName} />}
          <AddToMenu prospectIds={[id]} />
          <Button variant="outline" size="sm" onClick={() => confirmAction({ title: `Re-enrich ${fullName}?`, cost: { kind: "discovery" }, confirmLabel: "Run", destructive: false }, () => reEnrich.mutate({ id }))} disabled={reEnrich.isPending} className="gap-1.5">
            {reEnrich.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
            Re-enrich
          </Button>
          <Button variant="outline" size="sm" onClick={startEdit} className="gap-1.5"><Pencil className="size-3.5" /> Edit</Button>
          {/* Awaiting review, the page can approve as well as archive (audit 2026-10-20, P17). */}
          {p.verificationStatus === "needs_review" && (
            <Button variant="outline" size="sm" onClick={() => approve.mutate({ ids: [id], decision: "verified" })} disabled={approve.isPending} className="gap-1.5">
              <CheckCircle2 className="size-3.5" /> Approve
            </Button>
          )}
          {/* Asked first, and undoable (R64): one click hid the person. */}
          {p.verificationStatus === "rejected" ? (
            <Button variant="outline" size="sm" onClick={() => unarchive.mutate({ id })} disabled={unarchive.isPending} className="gap-1.5">
              <ArchiveRestore className="size-3.5" /> Restore
            </Button>
          ) : (
            <Button variant="outline" size="sm" disabled={archive.isPending} className="gap-1.5 text-destructive"
              onClick={() => confirmAction({ title: `Archive ${fullName}?`, description: "They're hidden from People and from outreach pickers. Restore them from People → Stage → Archived.", confirmLabel: "Archive", destructive: false }, () => { archive.mutate({ id }); })}>
              <Archive className="size-3.5" /> Archive
            </Button>
          )}
        </>}
      />

      {/* The record layout (layout step 5 part 3): facts on the left,
          activity in the centre, the actions in the header above. */}
      <RecordLayout
        factsLabel={`About ${fullName}`}
        facts={<>
          {/* Whether anybody has written to them, and what has, had or left them out (2026-12-31).
              First: it is what to know before using the address, which the header shows. */}
          <DetailSection title="Outreach">
            <OutreachStanding personId={id} email={p.email} />
          </DetailSection>

          <PersonDeals personId={p.id} name={fullName} />

          <DetailSection title="Contact">
            <div className="space-y-3 text-sm">
              <ProfileField icon={Mail} label="Email">
                {p.email ? (
                  <span className="inline-flex items-center gap-2 flex-wrap">
                    <EmailAddress email={p.email} name={fullName} className="hover:underline break-all" />
                    <Badge variant="outline" className="text-[10px] font-normal">{p.emailStatus ? p.emailStatus.replace(/_/g, " ") : "unverified"}</Badge>
                    {isManager && (
                      <Button variant="ghost" size="sm" className="h-6 px-1.5 text-[11px] gap-1" disabled={verify.isPending} onClick={() => confirmPaidLookup({ title: `Verify ${p.email}?`, vendor: "Reoon", count: 1, unit: "daily credit", allowance: budgets.data?.reoon.allowance ?? null, note: "The verdict is saved on this person; an invalid address is reported, never removed.", confirmLabel: "Verify" }, () => verify.mutate({ prospectId: id }))}>
                        {verify.isPending ? <Loader2 className="size-3 animate-spin" /> : <ShieldCheck className="size-3" />} Verify
                      </Button>
                    )}
                  </span>
                ) : <Muted />}
              </ProfileField>
              <ProfileField icon={Phone} label="Phone">
                {p.phone ? <a className="hover:underline" href={`tel:${p.phone}`}>{p.phone}</a> : <Muted />}
              </ProfileField>
              <ProfileField icon={Linkedin} label="LinkedIn">
                {p.linkedinUrl ? <ExtLink href={p.linkedinUrl}>{p.linkedinUrl}</ExtLink> : <Muted />}
              </ProfileField>
              <ProfileField icon={MapPin} label="Location">
                {[p.city, p.state, p.country].filter(Boolean).join(", ") || <Muted />}
              </ProfileField>
            </div>
          </DetailSection>

          {/* Introducer credit (MissionForge review I4): shows nothing without one. */}
          <IntroducedBy email={p.email} />

          <DetailSection title="Work">
            <div className="space-y-3 text-sm">
              <ProfileField icon={Briefcase} label="Title">{p.title || <Muted />}</ProfileField>
              {/* The company's own page when the person is linked to one. */}
              <ProfileField icon={Building2} label="Company">
                {p.company
                  ? (accountId ? <Link href={`/v2/companies/${accountId}`} className="hover:underline">{p.company}</Link> : p.company)
                  : <Muted />}
              </ProfileField>
              <ProfileField icon={Globe} label="Company domain">
                {p.companyDomain ? <ExtLink href={p.companyDomain.startsWith("http") ? p.companyDomain : `https://${p.companyDomain}`}>{p.companyDomain}</ExtLink> : <Muted />}
              </ProfileField>
              <ProfileField icon={Building2} label="Industry">{p.companyIndustry || p.industry || <Muted />}</ProfileField>
            </div>
          </DetailSection>

          {/* The CRM contact's custom fields, shown nowhere since the contact
              pages were retired (R47). Renders nothing when none are defined. */}
          {p.contactId ? <CustomFieldsPanel entityType="contact" entityId={p.contactId} /> : null}

          {/* Velocity Priority Score — explainable fit + priority breakdown */}
          <DetailSection title="Velocity priority score">
            <ProspectScoringPanel objectType="person" objectId={id} />
          </DetailSection>

          {/* Discovery run trail */}
          {p.lastDiscoveryRunId && (
            <DetailSection title="Discovery run" tag="the pipeline run that last touched this person">
              <Link href={`/v2/people?tab=net-new&runId=${p.lastDiscoveryRunId}`}>
                <Button variant="outline" size="sm" className="gap-1.5 text-xs">
                  Run #{p.lastDiscoveryRunId} <ExternalLink className="size-3" />
                </Button>
              </Link>
            </DetailSection>
          )}
        </>}
      >
        {/* Activities, Notes and Files are the person's own, and what was
            logged on their CRM contact before the contact pages retired. */}
        <EntityDetailTabs
          entityType="prospect"
          entityId={id}
          also={p.contactId ? { entityType: "contact", entityId: p.contactId } : null}
          value={tab}
          onValueChange={(v) => setTab(v as PersonTab)}
          moreTabs={[
            { value: "tasks", label: "Tasks", content: <RelatedTasks entityType="prospect" entityId={id} /> },
            // LinkedIn enrichment (Unipile) — optional metadata, daily-checked
            { value: "linkedin", label: "LinkedIn", content: <LinkedInEnrichmentFullPanel prospectId={id} /> },
            /* Campaign intelligence — the enrichment dossier(s) this person's
               campaign membership produced (owner ask 2026-09-20). The dossier
               is keyed per campaign queue row (a person can be in one campaign
               at a time, but history can leave several), so one section renders
               per enrolled campaign. */
            ...(campaigns.length > 0 ? [{
              value: "campaigns",
              label: `Campaigns (${campaigns.length})`,
              content: campaigns.map((c: any) => (
                <DetailSection key={c.queueId} title={`Campaign intelligence — ${c.campaignName}`}
                  tag="the AI's enrichment dossier for this person in this campaign: hooks, trigger events, pain signals and the written sequence">
                  <div className="flex items-center justify-between mb-2">
                    <Badge variant="outline" className="text-[10px] capitalize">{String(c.sequenceStatus ?? "").replace(/_/g, " ")}</Badge>
                    <Link href={`/are/campaigns/${c.campaignId}`} className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1">
                      Open campaign <ExternalLink className="size-3" />
                    </Link>
                  </div>
                  <IntelligenceDossier prospect={{ id: c.queueId }} />
                </DetailSection>
              )),
            }] : []),
            {
              value: "sources",
              label: "Sources",
              content: <>
                {/* Evidence panel */}
                <DetailSection title="Evidence — every source URL" tag="the public pages the discovery pipeline pulled this person's data from; open any to verify the claim">
                  <div>
                    {sourceUrls.length === 0 ? (
                      <div className="text-xs text-muted-foreground italic">No source URLs recorded — this prospect predates Discovery v2 or was created manually.</div>
                    ) : (
                      <ul className="space-y-1.5">
                        {sourceUrls.map((u, i) => (
                          <li key={u + i} className="flex items-center gap-2 text-xs">
                            <span className="text-muted-foreground tabular-nums w-6 shrink-0">{i + 1}.</span>
                            <ExternalLink className="size-3 text-muted-foreground shrink-0" />
                            <ExtLink href={u} className="truncate">{u}</ExtLink>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </DetailSection>

                {/* Verification notes */}
                {p.verificationNotes && (
                  <DetailSection title="Verification notes" tag={<span className="inline-flex items-center gap-1"><AlertTriangle className="size-3 text-amber-500" /> why the pipeline flagged this person</span>}>
                    <div className="text-xs whitespace-pre-wrap bg-muted/40 rounded p-3 font-mono leading-relaxed">{p.verificationNotes}</div>
                  </DetailSection>
                )}
              </>,
            },
          ]}
        />
      </RecordLayout>
      </RecordPage>

      {/* Edit dialog */}
      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="max-w-[calc(100%-2rem)] sm:max-w-2xl max-h-[90dvh] overflow-y-auto">
          <DialogHeader><DialogTitle>Edit prospect</DialogTitle></DialogHeader>
          {editing && (
            <div className="grid gap-3 sm:grid-cols-2">
              {(["firstName","lastName","title","company","companyDomain","industry","email","phone","linkedinUrl","city","state","country","timezone"] as const).map((k) => (
                <div key={k} className="space-y-1.5">
                  <Label className="text-xs capitalize">{k.replace(/([A-Z])/g, " $1")}</Label>
                  <Input aria-label={k.replace(/([A-Z])/g, " $1")} value={(editing as any)[k]} onChange={(e) => setEditing({ ...editing, [k]: e.target.value })} />
                </div>
              ))}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
            <Button
              onClick={() => editing && update.mutate({ id, ...editing })}
              disabled={update.isPending}
              className="gap-1.5"
            >
              {update.isPending && <Loader2 className="size-3.5 animate-spin" />}
              Save changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Shell>
  );
}

/* ─── Small helpers ─────────────────────────────────────────────────── */
function ProfileField({ icon: Icon, label, children }: { icon: any; label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground"><Icon className="size-3" />{label}</div>
      <div className="text-sm font-medium break-words">{children}</div>
    </div>
  );
}
function Muted() {
  return <span className="text-muted-foreground italic font-normal">—</span>;
}
/**
 * Capped at its container (max-w-full min-w-0), so a long address ends in an
 * ellipsis: in the record layout's facts column a LinkedIn URL ran past the
 * column's edge (seen live 2026-12-07).
 */
function ExtLink({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={`inline-flex max-w-full min-w-0 items-center gap-1 hover:underline ${className ?? ""}`}>
      <span className="truncate">{children}</span>
    </a>
  );
}
