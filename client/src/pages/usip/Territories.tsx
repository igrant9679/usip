import { Button } from "@/components/ui/button";
import { ConfirmButton, Field, FormDialog, Section, SelectField } from "@/components/usip/Common";
import { EmptyState, PageHeader, Shell, SubNav } from "@/components/usip/Shell";
import { LEAD_ASSIGNMENT_NAV } from "@/lib/leadAssignmentNav";
import { Badge } from "@/components/ui/badge";
import { trpc } from "@/lib/trpc";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";
import { Map, Pencil, Plus, Trash2, Zap } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { FailedLoadsBanner } from "@/components/usip/QueryState";
import { newRuleInput, ruleFrom, rulePatch, type RuleRow } from "@/lib/territoryRule";

/**
 * What the rules do, and only that (audit 2026-10-20, R42). The page said they
 * routed new leads and accounts on creation, and showed a per-territory
 * "Rules" JSON that nothing ever read. The JSON is gone from the page; the
 * routing rules are the rules.
 */
export const TERRITORIES_DESCRIPTION =
  "Group accounts into territories and give each a rep. Routing rules give a new account its territory and owner when it is created, including from a converted lead, and Lead Routing's Geography and Industry rules take their owner from them. Matching ignores case.";

/** The owner a rule names, once they aren't in the workspace any more. */
const GONE = "Someone who has left";

export default function Territories() {
  const utils = trpc.useUtils();
  const { data } = trpc.territories.list.useQuery();
  const { data: rules } = trpc.crmTerritoryRules.list.useQuery();
  const { data: members } = trpc.team.list.useQuery();
  const [open, setOpen] = useState(false);
  const [ruleOpen, setRuleOpen] = useState(false);
  // Territories and their rules are a manager's to change (R37).
  const canEdit = useWorkspaceRole().isManager;
  const create = trpc.territories.create.useMutation({ onSuccess: () => { utils.territories.list.invalidate(); setOpen(false); toast.success("Territory created"); }, onError: (e) => toast.error(e.message) });
  const del = trpc.territories.delete.useMutation({ onSuccess: () => utils.territories.list.invalidate(), onError: (e) => toast.error(e.message) });
  const createRule = trpc.crmTerritoryRules.create.useMutation({
    onSuccess: () => { utils.crmTerritoryRules.list.invalidate(); setRuleOpen(false); toast.success("Rule created"); },
    onError: (e) => toast.error(e.message),
  });
  // Both could only be deleted and made again, which unlinks every account in a territory (2027-01-01).
  const [renaming, setRenaming] = useState<{ id: number; name: string } | null>(null);
  const [editingRule, setEditingRule] = useState<(RuleRow & { id: number }) | null>(null);
  const rename = trpc.territories.update.useMutation({
    onSuccess: () => { utils.territories.list.invalidate(); setRenaming(null); toast.success("Territory renamed"); },
    onError: (e) => toast.error(e.message),
  });
  const updateRule = trpc.crmTerritoryRules.update.useMutation({
    onSuccess: () => { utils.crmTerritoryRules.list.invalidate(); setEditingRule(null); toast.success("Rule saved. It applies to accounts created from now on."); },
    onError: (e) => toast.error(e.message),
  });
  const delRule = trpc.crmTerritoryRules.delete.useMutation({ onSuccess: () => utils.crmTerritoryRules.list.invalidate(), onError: (e) => toast.error(e.message) });
  const routingCount = (territoryId: number) => {
    const n = (rules ?? []).filter((r) => r.territoryId === territoryId).length;
    return n === 0 ? "No routing rule assigns it" : `${n} routing rule${n === 1 ? "" : "s"} assign${n === 1 ? "s" : ""} it`;
  };

  // The same boxes for a new rule and for a change to one. An owner who has left stays named, so saving doesn't drop them unseen.
  const ruleFields = (r?: RuleRow | null) => {
    const owners = (members ?? []).map((m: any) => ({ value: String(m.userId), label: m.name ?? `User ${m.userId}` }));
    if (r?.ownerUserId && !owners.some((o) => o.value === String(r.ownerUserId))) owners.push({ value: String(r.ownerUserId), label: GONE });
    return (
      <>
        <Field name="name" label="Rule name" required placeholder="EMEA Enterprise" defaultValue={r?.name} />
        <Field name="priority" label="Priority (lower = higher precedence)" type="number" defaultValue={r?.priority ?? 100} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field name="industry" label="Industry equals" placeholder="any" defaultValue={r?.industry ?? ""} />
          <Field name="country" label="Country/region equals" placeholder="any" defaultValue={r?.country ?? ""} />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field name="state" label="State equals" placeholder="any" defaultValue={r?.state ?? ""} />
          <Field name="companyContains" label="Company name contains" placeholder="any" defaultValue={r?.companyContains ?? ""} />
        </div>
        <SelectField name="territoryId" label="Assign to territory" defaultValue={r?.territoryId ? String(r.territoryId) : ""}
          options={[{ value: "", label: "— None —" }, ...((data ?? []).map((t: any) => ({ value: String(t.id), label: t.name })))]} />
        <SelectField name="ownerUserId" label="Assign to owner" defaultValue={r?.ownerUserId ? String(r.ownerUserId) : ""}
          options={[{ value: "", label: "— Skip —" }, ...owners]} />
      </>
    );
  };

  return (
    <Shell title="Territories">
      <PageHeader title="Territories" description={TERRITORIES_DESCRIPTION} pageKey="territories"
        icon={<Map className="size-5" />}
      >
        {canEdit && <Button variant="outline" onClick={() => setRuleOpen(true)}><Zap className="size-4" /> New routing rule</Button>}
        {canEdit && <Button onClick={() => setOpen(true)}><Plus className="size-4" /> New territory</Button>}
      </PageHeader>
      {/* A failed load says so instead of showing an empty page (audit X1.6). */}
      <div className="px-4 md:px-6 pt-2 empty:hidden"><FailedLoadsBanner /></div>
      <SubNav items={LEAD_ASSIGNMENT_NAV} />
      <div className="p-4 md:p-5 space-y-6">
        <Section title={`Territories (${data?.length ?? 0})`}>
          {(data ?? []).length === 0 ? <EmptyState icon={Map} title="No territories yet" /> : (
            <ul className="divide-y">
              {data!.map((t) => (
                <li key={t.id} className="p-3 flex items-center text-sm">
                  <div className="flex-1">
                    <div className="font-medium">{t.name}</div>
                    <div className="text-xs text-muted-foreground mt-0.5">{routingCount(t.id)}</div>
                  </div>
                  {canEdit && <Button variant="ghost" size="icon-sm" aria-label={`Rename territory ${t.name}`} onClick={() => setRenaming({ id: t.id, name: t.name })}><Pencil className="size-3.5" /></Button>}
                  {/* Asks first, with what points at it (R76); deleting unlinks those rules and the accounts in it (R42). */}
                  {canEdit && (() => {
                    const ruleCount = (rules ?? []).filter((r: any) => r.territoryId === t.id).length;
                    return (
                      <ConfirmButton ariaLabel="Delete territory" title={`Delete territory "${t.name}"?`}
                        description={`${ruleCount ? `${ruleCount} routing rule${ruleCount === 1 ? " assigns" : "s assign"} it: ${ruleCount === 1 ? "it keeps its owner and stops" : "they keep their owner and stop"} assigning a territory. ` : ""}Accounts in it are left with no territory and keep their owner.`}
                        confirmLabel="Delete" disabled={del.isPending} onConfirm={() => del.mutate({ id: t.id })}>
                        <Trash2 className="size-3.5" />
                      </ConfirmButton>
                    );
                  })()}
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title={`Routing rules (${rules?.length ?? 0})`} description="First match wins, lowest priority number first. A blank condition matches anything; text matches ignoring case.">
          {(rules ?? []).length === 0 ? <EmptyState icon={Zap} title="No rules" description="Add a rule to auto-route new accounts." /> : (
            <ul className="divide-y rounded-lg border bg-card">
              {(rules ?? []).map((r) => {
                const terr = (data ?? []).find((t: any) => t.id === r.territoryId);
                const owner = (members ?? []).find((m: any) => m.userId === r.ownerUserId);
                const conds = [
                  r.industry && `industry=${r.industry}`,
                  r.country && `country=${r.country}`,
                  r.state && `state=${r.state}`,
                  r.companyContains && `company~"${r.companyContains}"`,
                ].filter(Boolean).join(" · ") || "any";
                return (
                  <li key={r.id} className="p-3 flex items-center gap-3 text-sm">
                    <Badge variant="outline" className="shrink-0">P{r.priority}</Badge>
                    {/* On a phone, where it leads goes below: side by side the two ran into each other. */}
                    <div className="flex-1 min-w-0 sm:flex sm:items-center sm:gap-3">
                      <div className="min-w-0 sm:flex-1">
                        <div className="font-medium break-words">{r.name}</div>
                        <div className="text-xs text-muted-foreground break-words">{conds}</div>
                      </div>
                      <div className="text-xs text-muted-foreground sm:text-right">
                        → {terr?.name ?? "(no territory)"} / {(owner as any)?.name ?? (r.ownerUserId ? GONE : "(no owner)")}
                      </div>
                    </div>
                    {canEdit && <Button variant="ghost" size="icon-sm" aria-label={`Edit rule ${r.name}`} onClick={() => setEditingRule(r)}><Pencil className="size-3.5" /></Button>}
                    {canEdit && (
                      <ConfirmButton ariaLabel="Delete rule" title={`Delete rule "${r.name}"?`}
                        description="New accounts it would have matched go to the next rule that matches, or stay with whoever creates them."
                        confirmLabel="Delete" disabled={delRule.isPending} onConfirm={() => delRule.mutate({ id: r.id })}>
                        <Trash2 className="size-3.5" />
                      </ConfirmButton>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Section>
      </div>

      <FormDialog open={ruleOpen} onOpenChange={setRuleOpen} title="New routing rule" isPending={createRule.isPending}
        onSubmit={(f) => createRule.mutate(newRuleInput(ruleFrom(f)))}>
        {ruleFields()}
      </FormDialog>

      <FormDialog open={!!editingRule} onOpenChange={(v) => { if (!v) setEditingRule(null); }} title="Edit routing rule" submitLabel="Save rule" isPending={updateRule.isPending}
        onSubmit={(f) => {
          if (!editingRule) return;
          const patch = rulePatch(editingRule, ruleFrom(f));
          if (Object.keys(patch).length === 0) { setEditingRule(null); return; }
          updateRule.mutate({ id: editingRule.id, patch });
        }}>
        {ruleFields(editingRule)}
      </FormDialog>

      <FormDialog open={!!renaming} onOpenChange={(v) => { if (!v) setRenaming(null); }} title="Rename territory" submitLabel="Rename" isPending={rename.isPending}
        onSubmit={(f) => { const name = String(f.get("name") ?? "").trim(); if (renaming && name) rename.mutate({ id: renaming.id, patch: { name } }); }}>
        <Field name="name" label="Name" required defaultValue={renaming?.name} />
        <p className="text-xs text-muted-foreground">Its accounts and routing rules stay with it.</p>
      </FormDialog>

      <FormDialog open={open} onOpenChange={setOpen} title="New territory" isPending={create.isPending}
        onSubmit={(f) => create.mutate({ name: String(f.get("name")) })}>
        <Field name="name" label="Name" required />
        <p className="text-xs text-muted-foreground">Then add a routing rule that assigns accounts to it.</p>
      </FormDialog>
    </Shell>
  );
}
