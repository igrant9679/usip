/**
 * Convert a lead, choosing what it becomes (audit 2026-10-20, R8).
 *
 * The Convert button used to act at once: a NEW account and contact every
 * time (a second person from Acme made a second Acme) and an invented
 * $25,000 deal. This dialog shows the accounts the lead may already be and a
 * contact that already has its address, picks the match by default, and
 * creates a deal only when asked — with the value typed here.
 */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { invalidateLeadReads } from "@/lib/entityCache";
import { OpenAlready } from "@/components/usip/StartDealDialog";
import { ProductField } from "@/components/usip/ProductSelect";

type Converted = { accountId: number; contactId: number; opportunityId: number | null };

export function ConvertLeadDialog({
  leadId,
  onOpenChange,
  onConverted,
  dealToo = false,
}: {
  /** The lead to convert; null keeps the dialog closed. */
  leadId: number | null;
  onOpenChange: (open: boolean) => void;
  onConverted?: (r: Converted) => void;
  /** Opened to start a deal: that box begins ticked. */
  dealToo?: boolean;
}) {
  const open = leadId != null;
  const utils = trpc.useUtils();
  const preview = trpc.leads.convertPreview.useQuery({ id: leadId ?? 0 }, { enabled: open });
  const [account, setAccount] = useState<string>("new");
  const [contact, setContact] = useState<string>("new");
  const [withDeal, setWithDeal] = useState(false);
  const [dealName, setDealName] = useState("");
  const [dealValue, setDealValue] = useState("");
  const [about, setAbout] = useState<number | null>(null);
  // Who owns what the convert creates (audit 2026-10-20, F31): "lead" keeps
  // the lead's owner, which the server applies when no one is picked.
  const [owner, setOwner] = useState<string>("lead");
  const { data: team } = trpc.team.list.useQuery(undefined, { enabled: open });
  // A product with a pipeline to itself has its deals there.
  const { data: pipelines } = trpc.crmPipelines.list.useQuery(undefined, { enabled: open });
  const ownPipeline = about == null ? undefined : pipelines?.find((p) => p.productId === about);
  const members = ((team ?? []) as Array<{ userId: number; name: string | null; deactivatedAt?: unknown }>).filter((m) => !m.deactivatedAt);

  // Default to the matches once they load, for each lead opened.
  useEffect(() => {
    const d = preview.data;
    if (!d) return;
    setAccount(d.accountMatches[0] ? String(d.accountMatches[0].id) : "new");
    setContact(d.contactMatch ? String(d.contactMatch.id) : "new");
    setWithDeal(dealToo);
    setDealName(`${d.newAccountName} – New deal`);
    setDealValue("");
    setAbout(d.productId);
    setOwner("lead");
  }, [preview.data, leadId]);
  const leadOwnerName = members.find((m) => m.userId === preview.data?.leadOwnerUserId)?.name;

  const convert = trpc.leads.convert.useMutation({
    onSuccess: (r) => {
      invalidateLeadReads(utils);
      utils.workspace.summary.invalidate();
      toast.success(r.opportunityId ? "Converted — deal created" : "Converted");
      onOpenChange(false);
      onConverted?.(r);
    },
    onError: (e) => toast.error("Convert failed", { description: e.message }),
  });

  const d = preview.data;
  const submit = () => {
    if (!leadId) return;
    // Left empty it is not known yet, as in the other deal boxes (2027-01-01).
    if (withDeal && !(Number(dealValue) >= 0)) {
      toast.error("The deal's value has to be a number, or empty if it isn't known yet.");
      return;
    }
    convert.mutate({
      id: leadId,
      accountId: account === "new" ? null : Number(account),
      contactId: contact === "new" ? null : Number(contact),
      createOpportunity: withDeal,
      opportunityValue: withDeal ? Number(dealValue) : undefined,
      opportunityName: withDeal && dealName.trim() ? dealName.trim() : undefined,
      productId: withDeal ? about : undefined,
      ownerUserId: owner === "lead" ? undefined : Number(owner),
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>Convert lead</DialogTitle></DialogHeader>
        {!d ? (
          <div className="text-sm text-muted-foreground py-6">{preview.isError ? preview.error.message : "Looking for matching records…"}</div>
        ) : d.alreadyConverted ? (
          <div className="text-sm text-muted-foreground py-6">This lead was already converted.</div>
        ) : (
          <div className="space-y-4 text-sm">
            <fieldset className="space-y-1.5">
              <legend className="font-medium mb-1">Company</legend>
              {d.accountMatches.map((a) => (
                <label key={a.id} className="flex items-center gap-2">
                  <input type="radio" name="account" checked={account === String(a.id)} onChange={() => setAccount(String(a.id))} />
                  <span>Use <strong>{a.name}</strong>{a.domain ? ` (${a.domain})` : ""} <span className="text-muted-foreground">— same {a.reason}</span></span>
                </label>
              ))}
              <label className="flex items-center gap-2">
                <input type="radio" name="account" checked={account === "new"} onChange={() => setAccount("new")} />
                <span>Create a new company <strong>{d.newAccountName}</strong></span>
              </label>
            </fieldset>
            <fieldset className="space-y-1.5">
              <legend className="font-medium mb-1">Person</legend>
              {d.contactMatch && (
                <label className="flex items-center gap-2">
                  <input type="radio" name="contact" checked={contact === String(d.contactMatch.id)} onChange={() => setContact(String(d.contactMatch!.id))} />
                  <span>Use the existing person <strong>{d.contactMatch.firstName} {d.contactMatch.lastName}</strong> ({d.contactMatch.email})</span>
                </label>
              )}
              <label className="flex items-center gap-2">
                <input type="radio" name="contact" checked={contact === "new"} onChange={() => setContact("new")} />
                {d.inPeople ? <span>Use <strong>{d.inPeople.name}</strong>, who is in People already</span> : <span>Create a new person</span>}
              </label>
            </fieldset>
            <fieldset className="space-y-2">
              <label className="flex items-center gap-2 font-medium">
                <input type="checkbox" checked={withDeal} onChange={(e) => setWithDeal(e.target.checked)} />
                Also create a deal
              </label>
              {withDeal && <OpenAlready deals={d.openDeals.filter((o) => String(o.accountId) === account)} />}
              {withDeal && (
                <div className="grid grid-cols-1 gap-2 pl-6 sm:grid-cols-[1fr_9rem]">
                  <div className="space-y-1">
                    <Label htmlFor="convert-deal-name">Deal name</Label>
                    <Input id="convert-deal-name" value={dealName} onChange={(e) => setDealName(e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="convert-deal-value">Value ($)</Label>
                    <Input id="convert-deal-value" type="number" step="0.01" min="0" inputMode="decimal" value={dealValue} onChange={(e) => setDealValue(e.target.value)} placeholder="If known" />
                  </div>
                  <div className="sm:col-span-2 empty:hidden"><ProductField id="convert-deal-product" label="What it is about" labelClassName="text-sm" value={about} onChange={setAbout} /></div>
                  <p className="text-xs sm:col-span-2 text-muted-foreground">Goes in the first stage of {ownPipeline ? ownPipeline.name : "the default pipeline"}.</p>
                </div>
              )}
            </fieldset>
            <div className="space-y-1">
              <Label htmlFor="convert-owner">Owner of the new records</Label>
              <select id="convert-owner" value={owner} onChange={(e) => setOwner(e.target.value)} className="h-9 w-full rounded-md border bg-background px-2 text-sm">
                <option value="lead">
                  {d.leadOwnerUserId ? `The lead's owner${leadOwnerName ? ` (${leadOwnerName})` : ""}` : d.leadOwnerLeft ? "You (the lead's owner no longer works here)" : "You (nobody owns this lead yet)"}
                </option>
                {members.filter((m) => m.userId !== d.leadOwnerUserId).map((m) => (
                  <option key={m.userId} value={String(m.userId)}>{m.name ?? `User ${m.userId}`}</option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground">A new person and deal go to them. A new company does too, except that with the lead's owner kept, a territory rule that names an owner takes it.</p>
            </div>
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={submit} disabled={!d || d.alreadyConverted || convert.isPending}>{convert.isPending ? "Converting…" : "Convert"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
