/**
 * New opportunity — the one dialog the Pipeline board and the Deals board use
 * (audit 2026-10-20, R36, R103).
 *
 * What it fixes: with no accounts the bare select sent account 0; it listed
 * archived accounts, every account in the workspace at once; the stage
 * defaulted to "discovery" whether or not the pipeline had one; and an empty
 * Win % became 0. Now the account is searched (server side, 50 at a time,
 * archived left out) and required; the stage defaults to the pipeline's first
 * open stage; and an empty Win % takes that stage's default on the server.
 */
import { useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { invalidateDealReads } from "@/lib/crmCache";
import { invalidateCampaignReads } from "@/lib/entityCache";
import { outOfCampaigns } from "@/lib/outOfCampaigns";
import { Field, FormDialog } from "@/components/usip/Common";
import { Label } from "@/components/ui/label";
import { CompanyPick } from "@/components/usip/CompanyPick";
import { DealProductField } from "@/components/usip/DealProduct";
import { aboutIn } from "@/lib/dealEdit";
import { printableName } from "@shared/fieldHygiene";

export type DialogStage = { id: string; label: string; isWon: boolean; isLost: boolean; defaultWinProb?: number | null };

/** The stage a new deal starts in: the pipeline's first open stage. */
export function firstOpenStage(stages: DialogStage[]): DialogStage | undefined {
  return stages.find((s) => !s.isWon && !s.isLost) ?? stages[0];
}

/** The create input from the form, or why it can't be sent. */
export function newOpportunityInput(
  f: { get(name: string): FormDataEntryValue | null },
  pipelineId: number | undefined,
): { ok: true; input: { name: string; accountId: number; contactId?: number; value: number; stage: string; winProb?: number; pipelineId?: number; productId?: number | null; closeDate?: string } } | { ok: false; message: string } {
  const accountId = Number(f.get("accountId") ?? "");
  if (!Number.isInteger(accountId) || accountId <= 0) return { ok: false, message: "Choose the company this deal is with." };
  const stage = String(f.get("stage") ?? "");
  if (!stage) return { ok: false, message: "Choose a stage." };
  const wp = String(f.get("winProb") ?? "").trim();
  return {
    ok: true,
    input: {
      name: String(f.get("name") ?? "").trim(),
      accountId,
      contactId: Number(f.get("contactId") ?? "") || undefined,
      value: Number(f.get("value") ?? 0),
      stage,
      // Empty means "the stage's default", which the server knows.
      winProb: wp === "" ? undefined : Number(wp),
      pipelineId,
      productId: aboutIn(f),
      // A calendar date, "YYYY-MM-DD" (R16).
      closeDate: String(f.get("closeDate") ?? "") || undefined,
    },
  };
}

export function NewOpportunityDialog({ open, onOpenChange, stages, pipelineId, productId, onCreated }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  stages: DialogStage[];
  pipelineId: number | undefined;
  /** What it starts on: what the board's pipeline is for, or the product being looked at. */
  productId?: number | null;
  onCreated?: (id: number) => void;
}) {
  const utils = trpc.useUtils();
  const [accountId, setAccountId] = useState<number | null>(null);
  // Who it is with (2027-01-01): their replies are the deal's, and its page names them.
  const { data: company } = trpc.accounts.getWithContacts.useQuery({ id: accountId! }, { enabled: open && !!accountId });
  const people = company?.contacts ?? [];
  const start = firstOpenStage(stages);
  const [stage, setStage] = useState<string | undefined>(undefined);
  const stageId = stage && stages.some((s) => s.id === stage) ? stage : start?.id;
  const stageDefault = stages.find((s) => s.id === stageId)?.defaultWinProb;

  const create = trpc.opportunities.create.useMutation({
    onSuccess: (r) => {
      // Every read a new deal changes, not just the boards (R31).
      invalidateDealReads(utils);
      onOpenChange(false);
      setStage(undefined);
      setAccountId(null);
      toast.success(r.movedTo ? `Deal created in ${r.movedTo}` : "Deal created", { description: outOfCampaigns(r.stopped) });
      if (r.stopped) void invalidateCampaignReads(utils);
      onCreated?.(r.id);
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="New deal"
      isPending={create.isPending}
      onSubmit={(f) => {
        const r = newOpportunityInput(f, pipelineId);
        if (!r.ok) { toast.error(r.message); return; }
        create.mutate(r.input);
      }}
    >
      <Field name="name" label="Name" required />
      <CompanyPick onPick={setAccountId} />
      {people.length > 0 && (
        <div className="space-y-1">
          <Label htmlFor="contactId">Person (optional)</Label>
          <select key={accountId} id="contactId" name="contactId" className="w-full text-sm rounded-md border bg-background px-3 py-2 h-10" defaultValue="">
            <option value="">Nobody yet</option>
            {people.map((c) => <option key={c.id} value={String(c.id)}>{printableName(c.firstName, c.lastName) || c.email}{c.title ? `, ${c.title}` : ""}</option>)}
          </select>
        </div>
      )}
      <div className="grid grid-cols-3 gap-3">
        {/* It started at 10000, so a deal saved in a hurry put an invented amount in the forecast (2027-01-01). */}
        <Field name="value" label="Value ($)" type="money" placeholder="If known" />
        <div className="space-y-1">
          <Label htmlFor="stage">Stage</Label>
          <select id="stage" name="stage" value={stageId ?? ""} onChange={(e) => setStage(e.target.value)} className="w-full text-sm rounded-md border bg-background px-3 py-2 h-10">
            {stages.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        </div>
        <Field name="winProb" label="Win %" type="number" min={0} max={100}
          placeholder={stageDefault != null ? `${stageDefault} (stage default)` : "Stage default"} />
      </div>
      <Field name="closeDate" label="Expected close date" type="date" />
      <DealProductField suggested={productId} />
    </FormDialog>
  );
}
