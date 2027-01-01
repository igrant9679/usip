/**
 * /leads/:id — lead profile with score history + convert CTA.
 *
 * v2 detail shell (phase 5, 2026-09-02): DetailHeader + DetailSection from
 * components/usip/DetailShell — the same vocabulary as CompanyProfile, so
 * opening a lead from the list no longer flips the design language.
 */
import { useState } from "react";
import { useParams, Link, useLocation } from "wouter";
import { ConvertLeadDialog } from "@/components/usip/ConvertLeadDialog";
import { trpc } from "@/lib/trpc";
import { CustomFieldsPanel } from "@/components/usip/CustomFieldsPanel";
import { Shell, QueryError } from "@/components/usip/Shell";
import { NotFoundState, isNotFoundError } from "@/components/usip/QueryState";
import { DetailHeader, DetailSection, DetailFact, DetailBody } from "@/components/usip/DetailShell";
import { EntityDetailTabs } from "@/components/usip/EntityDetail";
import { RelatedTasks } from "@/pages/usip/Tasks";
import { AddToMenu } from "@/components/usip/AddToMenu";
import { EditLeadDialog } from "@/components/usip/EditLeadDialog";
import { EnquirySection, EnquiryWords } from "@/components/usip/Enquiry";
import { SendEmailModal } from "@/components/usip/SendEmailModal";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Target, Mail, Phone, Briefcase, Zap, Building2, Pencil } from "lucide-react";
import { invalidateLeadReads } from "@/lib/entityCache";
import { printableName } from "@shared/fieldHygiene";
import { leadSourceLabel } from "@shared/leadFilters";

export default function LeadDetail() {
  const { id: idStr } = useParams<{ id: string }>();
  const id = Number(idStr);
  const [, setLocation] = useLocation();
  const utils = trpc.useUtils();
  const validId = Number.isInteger(id) && id > 0;
  const { data: lead, isLoading, error, refetch } = trpc.leads.get.useQuery({ id }, { enabled: validId });
  // Converting asks what the lead becomes first (R8) — see ConvertLeadDialog.
  const [converting, setConverting] = useState(false);
  // The lead's own page can edit it (R81); it was read-only.
  const [editing, setEditing] = useState(false);
  // Answering from here: the page had their address as a link into another program (2027-01-01).
  const [writing, setWriting] = useState(false);
  const { data: enquiries } = trpc.activities.enquiries.useQuery({ relatedType: "lead", relatedId: id }, { enabled: validId });
  const asked = enquiries?.find((e) => e.wrote || e.answers.length);
  const afterConvert = ({ accountId, contactId, opportunityId }: { accountId: number; contactId: number; opportunityId: number | null }) => {
    invalidateLeadReads(utils);
    if (opportunityId) setLocation(`/opportunities/${opportunityId}`);
    else if (contactId) setLocation(`/contacts/${contactId}`);
    else if (accountId) setLocation(`/accounts/${accountId}`);
  };

  // A failed load and a missing lead are different facts (audit X1.6): both read "Lead not found".
  if (!validId) return <Shell title="Lead"><NotFoundState what="lead" backHref="/v2/inbound/leads" backLabel="Back to leads" /></Shell>;
  if (error && !lead && !isNotFoundError(error)) return <Shell title="Lead"><QueryError what="this lead" message={error.message} onRetry={() => { void refetch(); }} /></Shell>;
  if (isLoading) return <Shell title="Lead"><div className="p-6 space-y-3">{Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-16 rounded-lg bg-muted/50 animate-pulse" />)}</div></Shell>;
  if (!lead) return <Shell title="Lead"><NotFoundState what="lead" backHref="/v2/inbound/leads" backLabel="Back to leads" /></Shell>;

  const converted = lead.status === "converted";
  const name = `${lead.firstName} ${lead.lastName}`.trim();

  const overview = (
    <div className="space-y-5">
      <EnquirySection relatedType="lead" relatedId={lead.id}
        action={lead.email ? <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setWriting(true)}><Mail className="size-3.5" /> Write back</Button> : undefined} />
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <DetailSection title="Lead details">
          <div className="grid grid-cols-2 gap-4">
            <DetailFact icon={Briefcase} label="Title" value={lead.title} />
            <DetailFact icon={Building2} label="Company" value={lead.company} />
            <DetailFact icon={Mail} label="Email" value={lead.email ? <button type="button" title="Write to them" className="max-w-full truncate hover:underline" onClick={() => setWriting(true)}>{lead.email}</button> : null} />
            <DetailFact icon={Phone} label="Phone" value={lead.phone} />
            <DetailFact label="Source" value={lead.source ? leadSourceLabel(lead.source) : null} />
            <DetailFact label="Score" value={`${lead.score}${lead.grade ? ` · grade ${lead.grade}` : ""}`} />
          </div>
        </DetailSection>
        <DetailSection title="AI next action" tag={<Zap className="size-3" />}>
          {lead.aiNextAction ? (
            <>
              <div className="text-[13px]">{lead.aiNextAction}</div>
              {lead.aiNextActionNote && <div className="text-xs text-muted-foreground mt-1">{lead.aiNextActionNote}</div>}
            </>
          ) : <div className="text-xs text-muted-foreground">No AI suggestion yet.</div>}
          {!converted ? (
            <div className="pt-3">
              <Button size="sm" onClick={() => setConverting(true)}>Convert…</Button>
              <p className="text-[11px] text-muted-foreground mt-1">Pick the company and person it becomes (an existing match, or new), and a deal if there is one.</p>
              <ConvertLeadDialog leadId={converting ? lead.id : null} onOpenChange={setConverting} onConverted={afterConvert} />
            </div>
          ) : (
            <div className="text-xs text-muted-foreground pt-3">
              Converted →{" "}
              {lead.convertedAccountId && <Link className="hover:underline" href={`/accounts/${lead.convertedAccountId}`}>company</Link>}
              {lead.convertedContactId && <> · <Link className="hover:underline" href={`/contacts/${lead.convertedContactId}`}>person</Link></>}
              {lead.convertedOpportunityId && <> · <Link className="hover:underline" href={`/opportunities/${lead.convertedOpportunityId}`}>deal</Link></>}
            </div>
          )}
        </DetailSection>
      </div>
      <CustomFieldsPanel entityType="lead" entityId={lead.id} />
      <RelatedTasks entityType="lead" entityId={lead.id} />
    </div>
  );

  return (
    <Shell title={name}>
      <div className="flex flex-col h-full min-h-0">
        <DetailHeader
          back={{ href: "/v2/inbound/leads", label: "Leads" }}
          icon={<Target />}
          title={name}
          tourId="page-lead-detail"
          badges={<>
            <Badge variant="outline" className="text-[11px]">{lead.status}</Badge>
            {lead.grade && <Badge className="text-[11px]">Grade {lead.grade}</Badge>}
            <Badge variant="secondary" className="text-[11px]">Score {lead.score}</Badge>
          </>}
          meta={<>
            {lead.title && <span className="inline-flex items-center gap-1"><Briefcase className="size-3.5" />{lead.title}</span>}
            {lead.company && <span className="inline-flex items-center gap-1"><Building2 className="size-3.5" />{lead.company}</span>}
            {lead.email && <button type="button" title="Write to them" className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline" onClick={() => setWriting(true)}><Mail className="size-3.5" />{lead.email}</button>}
          </>}
          actions={<>
            {lead.email && <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setWriting(true)}><Mail className="size-3.5" /> Send email</Button>}
            <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setEditing(true)}><Pencil className="size-3.5" /> Edit</Button>
            <AddToMenu leadIds={[lead.id]} />
          </>}
        />
        <EditLeadDialog lead={lead} open={editing} onOpenChange={setEditing} />
        <SendEmailModal open={writing} onOpenChange={setWriting} leadIds={[lead.id]} to={printableName(lead.firstName, lead.lastName) || lead.email || undefined}>
          {asked && (
            <div className="space-y-1.5 rounded-md border bg-muted/30 p-3 max-h-40 overflow-y-auto">
              <div className="text-xs text-muted-foreground">What they wrote</div>
              <EnquiryWords enquiry={asked} />
            </div>
          )}
        </SendEmailModal>
        <DetailBody>
          <EntityDetailTabs entityType="lead" entityId={lead.id} overview={overview} />
        </DetailBody>
      </div>
    </Shell>
  );
}
