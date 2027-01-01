/**
 * New proposal, in two steps. It was the Proposals page's own; a deal and a
 * company start one from their page too, with what they already know filled in
 * (2027-01-01).
 */
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import { Building2, ClipboardList, UserCheck } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { invalidateProposalReads } from "@/lib/entityCache";
import { useStageLabel } from "@/lib/stageLabels";
import { BriefReader, type BriefResult } from "@/components/usip/BriefReader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DEFAULT_PROPOSAL_SECTIONS, PROJECT_TYPE_SUGGESTIONS } from "@shared/proposalSections";

/** What the page it is started from already knows. Read once, when the box is made. */
export type ProposalStart = {
  title?: string;
  contact?: { id: number; name: string; email: string | null } | null;
  accountId?: number | null;
  dealId?: number | null;
  budget?: string;
};

const BLANK = {
  title: "",
  clientName: "",
  clientEmail: "",
  clientWebsite: "",
  orgAbbr: "",
  projectType: "",
  rfpDeadline: "",
  completionDate: "",
  expiresAt: "",
  budget: "",
  description: "",
};

export function NewProposalDialog({ open, onClose, onCreated, start }: {
  open: boolean;
  onClose: () => void;
  onCreated: (id: number) => void;
  start?: ProposalStart;
}) {
  const { current } = useWorkspace();
  const stageLabel = useStageLabel();
  const [step, setStep] = useState(1);
  const [form, setForm] = useState({
    ...BLANK, title: start?.title ?? "", budget: start?.budget ?? "", clientName: start?.contact?.name ?? "", clientEmail: start?.contact?.email ?? "",
  });

  // Contacts search for pre-fill
  const [contactSearch, setContactSearch] = useState("");
  // Track which account id to fetch when a contact with accountId is selected
  const [selectedContactAccountId, setSelectedContactAccountId] = useState<number | null>(start?.accountId ?? null);
  // What the proposal is FOR (audit 2026-10-20, R25): the contact picked, their
  // company, and the deal accepting it closes. The wizard sent none of these,
  // so accepting a proposal made here never closed a deal.
  const [linkedContact, setLinkedContact] = useState<{ id: number; name: string } | null>(start?.contact ?? null);
  const [dealId, setDealId] = useState<number | null>(start?.dealId ?? null);
  const { data: dealOptions } = trpc.proposals.dealOptions.useQuery(
    { accountId: selectedContactAccountId! },
    { enabled: selectedContactAccountId !== null },
  );

  // Use trpc.contacts.list with search param (NOT trpc.contacts.search which doesn't exist)
  const { data: contactResults } = trpc.contacts.list.useQuery(
    { search: contactSearch },
    { enabled: !!current && contactSearch.length >= 2 },
  );

  // Fetch the linked account when a contact with accountId is selected
  const { data: linkedAccount } = trpc.accounts.get.useQuery(
    { id: selectedContactAccountId! },
    { enabled: selectedContactAccountId !== null },
  );

  // When linked account data arrives, fill org name and website into the form
  useEffect(() => {
    if (!linkedAccount) return;
    setForm((f) => ({
      ...f,
      clientName: linkedAccount.name || f.clientName,
      clientWebsite: linkedAccount.domain
        ? `https://${linkedAccount.domain}`
        : f.clientWebsite,
    }));
  }, [linkedAccount]);

  const utils = trpc.useUtils();
  const createMutation = trpc.proposals.create.useMutation({
    onSuccess: (data) => {
      toast.success("Proposal created");
      invalidateProposalReads(utils);
      onCreated(data.id);
      handleClose();
    },
    onError: (e) => toast.error(e.message),
  });

  // Started from the client's brief (proposals step 2): what it found, until created.
  const [brief, setBrief] = useState<BriefResult | null>(null);
  const [briefOpen, setBriefOpen] = useState(false);
  const [useBriefSections, setUseBriefSections] = useState(true);
  function applyBrief(r: BriefResult) {
    setBrief(r);
    setBriefOpen(false);
    setUseBriefSections(!!r.sections?.length);
    // Fills only what is blank: nothing typed is replaced.
    setForm((f) => ({
      ...f,
      title: f.title || r.facts.title || "",
      clientName: f.clientName || r.facts.clientName || "",
      description: f.description || r.facts.summary || "",
      rfpDeadline: f.rfpDeadline || r.facts.deadline || "",
      budget: f.budget || (r.facts.budget != null ? String(r.facts.budget) : ""),
    }));
  }

  function handleClose() {
    setStep(1);
    setBrief(null);
    setBriefOpen(false);
    setForm(BLANK);
    setContactSearch("");
    setSelectedContactAccountId(null);
    setLinkedContact(null);
    setDealId(null);
    onClose();
  }

  function applyContact(c: any) {
    // Pre-fill contact name and email immediately (contacts have firstName, lastName, email, accountId)
    setForm((f) => ({
      ...f,
      clientName: `${c.firstName ?? ""} ${c.lastName ?? ""}`.trim() || f.clientName,
      clientEmail: c.email || f.clientEmail,
    }));
    setContactSearch("");
    setLinkedContact({ id: c.id, name: `${c.firstName ?? ""} ${c.lastName ?? ""}`.trim() || c.email || `Contact #${c.id}` });
    setDealId(null);
    // If the contact has a linked account, trigger account lookup for org name + website
    setSelectedContactAccountId(c.accountId ?? null);
  }

  function clearContact() {
    setLinkedContact(null);
    setSelectedContactAccountId(null);
    setDealId(null);
  }

  const step1Valid = form.title.trim() && form.clientName.trim();
  // The template whose sections it starts with ("" = the standard eight).
  const templates = trpc.proposalLibrary.templates.useQuery(undefined, { enabled: open });
  const [templateId, setTemplateId] = useState("");

  function handleSubmit() {
    createMutation.mutate({
      title: form.title,
      clientName: form.clientName,
      clientEmail: form.clientEmail || undefined,
      clientWebsite: form.clientWebsite || undefined,
      orgAbbr: form.orgAbbr || undefined,
      projectType: form.projectType || undefined,
      rfpDeadline: form.rfpDeadline || undefined,
      completionDate: form.completionDate || undefined,
      expiresAt: form.expiresAt || undefined,
      budget: form.budget ? parseFloat(form.budget) : undefined,
      description: form.description || undefined,
      contactId: linkedContact?.id,
      accountId: selectedContactAccountId ?? undefined,
      linkedOpportunityId: dealId ?? undefined,
      templateId: templateId ? Number(templateId) : undefined,
      requirements: brief?.requirements.length ? brief.requirements : undefined,
      sectionPlan: brief?.sections?.length && useBriefSections ? brief.sections : undefined,
      briefText: brief?.briefText || undefined,
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && handleClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ClipboardList className="size-5 text-primary" />
            New Proposal — Step {step} of 2
          </DialogTitle>
        </DialogHeader>

        {/* Step indicator */}
        <div className="flex gap-2 mb-1">
          {[1, 2].map((s) => (
            <div
              key={s}
              className={cn(
                "h-1 flex-1 rounded-full transition-colors",
                s <= step ? "bg-primary" : "bg-muted",
              )}
            />
          ))}
        </div>

        {step === 1 && (
          <div className="space-y-4">
            {/* Start from the client's brief (proposals step 2). */}
            <div className="rounded-lg border border-dashed p-3" data-wizard-brief="">
              {brief ? (
                <div className="space-y-1 text-xs">
                  <p className="font-medium text-foreground">
                    From the brief: {brief.requirements.length} {brief.requirements.length === 1 ? "requirement" : "requirements"}
                    {brief.sections?.length ? `, ${brief.sections.length} suggested sections` : ""}. Blank fields below were filled in from it.
                  </p>
                  {!!brief.sections?.length && (
                    <label className="flex items-center gap-2 text-muted-foreground">
                      <input type="checkbox" checked={useBriefSections} onChange={(e) => setUseBriefSections(e.target.checked)} />
                      Use its sections: {brief.sections.map((s) => s.label).join(" · ")}
                    </label>
                  )}
                  <button type="button" className="text-primary hover:underline" onClick={() => setBrief(null)}>Remove the brief</button>
                </div>
              ) : briefOpen ? (
                <BriefReader onResult={applyBrief} />
              ) : (
                <button type="button" className="w-full text-left text-sm" onClick={() => setBriefOpen(true)}>
                  <span className="font-medium text-foreground">Start from the client&apos;s brief</span>
                  <span className="block text-xs text-muted-foreground">Upload their RFP or paste their email: the AI fills in the details, lists their requirements and suggests the sections.</span>
                </button>
              )}
            </div>
            <div>
              <Label>Proposal Title *</Label>
              <Input aria-label="Proposal Title"
                placeholder="e.g. Q3 Digital Marketing Campaign"
                value={form.title}
                onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
                className="mt-1"
              />
            </div>

            {/* Contact search pre-fill */}
            <div>
              <Label>Search Existing Contact (optional)</Label>
              <Input aria-label="Search Existing Contact (optional)"
                placeholder="Type name or email to search contacts..."
                value={contactSearch}
                onChange={(e) => setContactSearch(e.target.value)}
                className="mt-1"
              />
              {contactResults && contactResults.length > 0 && contactSearch.length >= 2 && (
                <div className="border rounded-md mt-1 max-h-36 overflow-y-auto bg-card">
                  {contactResults.slice(0, 5).map((c: any) => (
                    <button
                      key={c.id}
                      className="w-full text-left px-3 py-2 text-sm hover:bg-muted flex items-center gap-2"
                      onClick={() => applyContact(c)}
                    >
                      <Building2 className="size-3.5 text-muted-foreground shrink-0" />
                      <span className="font-medium">{c.firstName} {c.lastName}</span>
                      <span className="text-muted-foreground text-xs truncate">{c.email}</span>
                    </button>
                  ))}
                </div>
              )}
              {(linkedContact || linkedAccount) && (
                <div className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground">
                  <UserCheck className="size-3.5 shrink-0" />
                  <span className="truncate">
                    For <span className="font-medium text-foreground">{linkedContact?.name ?? linkedAccount?.name}</span>
                    {linkedContact && linkedAccount?.name ? <> at <span className="font-medium text-foreground">{linkedAccount.name}</span></> : null}
                  </span>
                  <button type="button" className="ml-auto underline hover:text-foreground" onClick={clearContact}>Clear</button>
                </div>
              )}
            </div>

            {/* The deal accepting this proposal closes won (R25). Only the
                company's open deals: a closed one is never moved. */}
            {selectedContactAccountId !== null && (
              <div>
                <Label htmlFor="proposal-deal">Deal (optional)</Label>
                <select
                  id="proposal-deal"
                  className="mt-1 h-9 w-full rounded-md border bg-background px-2 text-sm"
                  value={dealId ?? ""}
                  onChange={(e) => setDealId(e.target.value ? Number(e.target.value) : null)}
                >
                  <option value="">No deal — accepting creates a won deal for the company</option>
                  {(dealOptions ?? []).map((d) => (
                    <option key={d.id} value={d.id}>{d.name} · {stageLabel(d.stage)}</option>
                  ))}
                </select>
                <p className="text-xs text-muted-foreground mt-1">
                  {dealId ? "Accepting the proposal closes this deal as won." : "Pick an open deal and accepting the proposal closes it as won."}
                </p>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <Label>Client / Org Name *</Label>
                <Input aria-label="Client / Org Name"
                  placeholder="Acme Corp"
                  value={form.clientName}
                  onChange={(e) => setForm((f) => ({ ...f, clientName: e.target.value }))}
                  className="mt-1"
                />
              </div>
              <div>
                <Label>Org Abbreviation</Label>
                <Input aria-label="Org Abbreviation"
                  placeholder="ACME"
                  maxLength={32}
                  value={form.orgAbbr}
                  onChange={(e) => setForm((f) => ({ ...f, orgAbbr: e.target.value }))}
                  className="mt-1"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <Label>Client Email</Label>
                <Input aria-label="Client Email"
                  type="email"
                  placeholder="client@example.com"
                  value={form.clientEmail}
                  onChange={(e) => setForm((f) => ({ ...f, clientEmail: e.target.value }))}
                  className="mt-1"
                />
              </div>
              <div>
                <Label>Client Website</Label>
                <Input aria-label="Client Website"
                  placeholder="https://example.com"
                  value={form.clientWebsite}
                  onChange={(e) => setForm((f) => ({ ...f, clientWebsite: e.target.value }))}
                  className="mt-1"
                />
              </div>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <div>
              <Label htmlFor="proposal-template">Sections</Label>
              <Select value={templateId || "standard"} onValueChange={(v) => setTemplateId(v === "standard" ? "" : v)}>
                <SelectTrigger id="proposal-template" className="mt-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="standard">Standard: {DEFAULT_PROPOSAL_SECTIONS.length} sections</SelectItem>
                  {(templates.data ?? []).map((t) => (
                    <SelectItem key={t.id} value={String(t.id)}>{t.name}: {t.sections.length} {t.sections.length === 1 ? "section" : "sections"}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="mt-1 text-xs text-muted-foreground">
                Templates live in the <Link href="/proposals/library" className="text-primary hover:underline">proposal library</Link>. You can change a proposal&apos;s sections after.
              </p>
            </div>
            <div>
              <Label htmlFor="proposal-project-type">Project type</Label>
              <Input id="proposal-project-type" list="proposal-project-types" value={form.projectType} maxLength={120}
                onChange={(e) => setForm((f) => ({ ...f, projectType: e.target.value }))}
                placeholder="e.g. Implementation" className="mt-1" />
              <datalist id="proposal-project-types">
                {PROJECT_TYPE_SUGGESTIONS.map((t) => <option key={t} value={t} />)}
              </datalist>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <Label>RFP Deadline</Label>
                <Input aria-label="RFP Deadline"
                  type="date"
                  value={form.rfpDeadline}
                  onChange={(e) => setForm((f) => ({ ...f, rfpDeadline: e.target.value }))}
                  className="mt-1"
                />
              </div>
              <div>
                <Label>Completion Date</Label>
                <Input aria-label="Completion Date"
                  type="date"
                  value={form.completionDate}
                  onChange={(e) => setForm((f) => ({ ...f, completionDate: e.target.value }))}
                  className="mt-1"
                />
              </div>
            </div>
            <div>
              <Label>Proposal Expiry Date <span className="text-muted-foreground font-normal">(optional)</span></Label>
              <Input aria-label="Proposal Expiry Date"
                type="date"
                value={form.expiresAt}
                onChange={(e) => setForm((f) => ({ ...f, expiresAt: e.target.value }))}
                className="mt-1"
              />
              <p className="text-xs text-muted-foreground mt-1">If set, the proposal will be automatically marked as Not Accepted after this date.</p>
            </div>

            <div>
              <Label>Budget ($)</Label>
              <Input aria-label="Budget ($)" aria-describedby="proposal-budget-seen"
                type="number"
                placeholder="50000"
                value={form.budget}
                onChange={(e) => setForm((f) => ({ ...f, budget: e.target.value }))}
                className="mt-1"
              />
              <p id="proposal-budget-seen" className="text-xs text-muted-foreground mt-1">{start?.budget && form.budget === start.budget ? "What the deal is worth. " : ""}The client sees this amount on the proposal. Leave it empty to show none.</p>
            </div>

            <div>
              <Label>Project Description</Label>
              <Textarea aria-label="Project Description"
                placeholder="Brief overview of the project scope and goals..."
                value={form.description}
                onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                className="mt-1 min-h-[80px]"
              />
            </div>
          </div>
        )}

        <DialogFooter className="gap-2">
          {step === 1 ? (
            <>
              <Button variant="ghost" onClick={handleClose}>Cancel</Button>
              <Button
                onClick={() => setStep(2)}
                disabled={!step1Valid}
                className="bg-primary hover:bg-primary/90 text-primary-foreground"
              >
                Next
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={() => setStep(1)}>Back</Button>
              <Button
                onClick={handleSubmit}
                disabled={createMutation.isPending}
                className="bg-primary hover:bg-primary/90 text-primary-foreground"
              >
                {createMutation.isPending ? "Creating..." : "Create Proposal"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
