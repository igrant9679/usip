/**
 * A deal from a meeting that took place, from a person's page or from a
 * company's (2027-01-01). Who it is with is known there; only a name, and an
 * amount where one was said, are asked for.
 */
import { Link, useLocation } from "wouter";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { outOfCampaigns } from "@/lib/outOfCampaigns";
import { invalidateCompanyReads, invalidateCampaignReads, invalidateDealReads, invalidateMeetingReads, invalidatePeopleReads } from "@/lib/entityCache";
import { Field, FormDialog } from "@/components/usip/Common";
import { Label } from "@/components/ui/label";
import { DealProductField } from "@/components/usip/DealProduct";
import { aboutIn } from "@/lib/dealEdit";

export type MetWith = { id: number; title: string; contactName?: string | null; company?: string | null; relatedType?: string | null };

/** What a started deal changes beside the deals themselves, and the way to it. */
function useStarted(onClose: () => void) {
  const utils = trpc.useUtils();
  const [, setLocation] = useLocation();
  return (id: number, stopped: number, said = "Deal started") => {
    if (stopped) void invalidateCampaignReads(utils);
    void invalidateMeetingReads(utils);
    // Somebody who was only in People is now a contact, at a company.
    void invalidatePeopleReads(utils);
    void invalidateCompanyReads(utils);
    onClose();
    toast.success(said, { description: outOfCampaigns(stopped), action: { label: "Open deal", onClick: () => setLocation(`/opportunities/${id}`) } });
  };
}

/** Deals that are open there already: said, so that nobody makes the same one twice. */
export function OpenAlready({ deals }: { deals: Array<{ id: number; name: string }> }) {
  if (!deals.length) return null;
  return (
    <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
      Open already: {deals.slice(0, 3).map((d, i) => (
        <span key={d.id}>{i > 0 && ", "}<Link href={`/opportunities/${d.id}`} className="font-medium underline">{d.name}</Link></span>
      ))}{deals.length > 3 && ` and ${deals.length - 3} more`}. Start another only if this is something else.
    </p>
  );
}

function ValueAndDate() {
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field name="value" label="Value ($)" type="money" placeholder="If known" />
      <Field name="closeDate" label="Expected close date" type="date" />
    </div>
  );
}
const termsIn = (f: { get(name: string): FormDataEntryValue | null }) => ({ name: String(f.get("name") ?? "").trim(), value: Number(f.get("value") ?? 0), closeDate: String(f.get("closeDate") ?? "") || undefined, productId: aboutIn(f) });

export function StartDealDialog({ meeting, onClose }: { meeting: MetWith | null; onClose: () => void }) {
  const utils = trpc.useUtils();
  const started = useStarted(onClose);
  const start = trpc.meetings.startDeal.useMutation({
    onSuccess: (r) => { void invalidateDealReads(utils); started(r.id, r.stopped, r.already ? "They are on a deal already" : undefined); },
    onError: (e) => toast.error(e.message),
  });
  const known = trpc.meetings.beforeDeal.useQuery({ id: meeting?.id ?? 0 }, { enabled: !!meeting, retry: false, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false });
  // The fields start from what is known, so the box waits for it; without an answer it asks for all of it.
  if (!meeting || known.isLoading) return null;
  const company = known.data?.company ?? meeting.company;
  // Somebody in People, or typed in by hand, may not be a contact yet; only the second can lack a company.
  const unlinked = !meeting.relatedType;
  const joins = unlinked || meeting.relatedType === "prospect";
  const who = [meeting.contactName, company].filter(Boolean).join(" at ");
  return (
    <FormDialog
      key={meeting.id} open onOpenChange={(o) => { if (!o) onClose(); }}
      title="Start a deal" submitLabel={start.isPending ? "Starting…" : "Start deal"} isPending={start.isPending}
      onSubmit={(f) => start.mutate({ id: meeting.id, company: String(f.get("company") ?? "").trim() || company || undefined, ...termsIn(f) })}
    >
      <p className="text-sm text-muted-foreground">
        {who ? <>With <span className="text-foreground">{who}</span>. </> : null}It starts in the first stage of your pipeline
        {joins ? ", and they join your contacts and companies if they aren't there yet" : ""}.
      </p>
      <OpenAlready deals={known.data?.open ?? []} />
      <Field name="name" label="Name" required defaultValue={company || meeting.contactName || meeting.title} />
      {unlinked && !company && <Field name="company" label="Company" required />}
      <DealProductField suggested={known.data?.productId} />
      <ValueAndDate />
    </FormDialog>
  );
}

export type PersonHere = { kind: "prospect" | "contact"; id: number; name: string };

/** From a person's page (`person`), or from a company's, with its people to choose from. */
export function StartDealHereDialog({ person, joins = false, company, people = [], openDeals, onClose }: {
  person?: PersonHere;
  /** They are only in People until this deal. */
  joins?: boolean;
  company: { id?: number; name: string };
  people?: PersonHere[];
  openDeals: Array<{ id: number; name: string }>;
  onClose: () => void;
}) {
  const utils = trpc.useUtils();
  const started = useStarted(onClose);
  const start = trpc.opportunities.start.useMutation({
    onSuccess: (r) => { void invalidateDealReads(utils); started(r.id, r.stopped); },
    onError: (e) => toast.error(e.message),
  });
  // What they are being sold, where the page knows who it is with. From a company's, nothing says.
  const about = trpc.opportunities.aboutWhat.useQuery({ kind: person?.kind ?? "prospect", id: person?.id ?? 0 }, { enabled: !!person, retry: false });
  const who = [person?.name, company.name].filter(Boolean).join(" at ");
  return (
    <FormDialog
      open onOpenChange={(o) => { if (!o) onClose(); }}
      title="Start a deal" submitLabel={start.isPending ? "Starting…" : "Start deal"} isPending={start.isPending}
      onSubmit={(f) => {
        const [kind, id] = String(f.get("person") ?? "").split(":");
        const picked = person ?? people.find((p) => p.kind === kind && p.id === Number(id));
        start.mutate({ person: picked && { kind: picked.kind, id: picked.id }, accountId: company.id, ...termsIn(f) });
      }}
    >
      <p className="text-sm text-muted-foreground">
        With <span className="text-foreground">{who}</span>. It starts in the first stage of your pipeline{joins ? ", and they join your contacts and companies if they aren't there yet" : ""}.
      </p>
      <OpenAlready deals={openDeals} />
      <Field name="name" label="Name" required defaultValue={company.name || person?.name} />
      {!person && people.length > 0 && (
        <div className="space-y-1">
          <Label htmlFor="person">Person (optional)</Label>
          <select id="person" name="person" className="w-full text-sm rounded-md border bg-background px-3 py-2 h-10" defaultValue="">
            <option value="">Nobody yet</option>
            {people.map((p) => <option key={`${p.kind}:${p.id}`} value={`${p.kind}:${p.id}`}>{p.name}</option>)}
          </select>
        </div>
      )}
      <DealProductField suggested={about.data?.productId} />
      <ValueAndDate />
    </FormDialog>
  );
}
