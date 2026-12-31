import { useState, useMemo } from "react";
import { trpc } from "@/lib/trpc";
import { Shell, PageHeader } from "@/components/usip/Shell";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Progress } from "@/components/ui/progress";
import { PACE_LABEL, paceStatus } from "@shared/quotaPace";
import { Pencil, Plus, Trash2, TrendingUp } from "lucide-react";
import { toast } from "sonner";
import { ConfirmButton } from "@/components/usip/Common";
import { fiscalQuotaPeriodLabel, quotaPeriodLabel } from "@shared/quotaPeriod";
import { useRevenueSettings } from "@/components/usip/WorkspaceCurrencySync";
import { formatAmount } from "@shared/money";
import { FailedLoadsBanner } from "@/components/usip/QueryState";
import { targetName } from "@/lib/targetName";

// The shared money format (R98).
function fmt$(n: number) {
  return formatAmount(n);
}

/**
 * Attainment, with the pace marker (MissionForge review, step 6): a tick at
 * how much of the period has gone, and whether attainment is ahead of it,
 * on pace or behind.
 */
function AttainmentBar({ label, pct, elapsedPct }: { label: string; pct: number | null; elapsedPct?: number | null }) {
  if (pct === null) return null;
  const color = pct >= 100 ? "bg-emerald-500" : pct >= 75 ? "bg-blue-500" : pct >= 50 ? "bg-amber-500" : "bg-red-400";
  const pace = paceStatus(pct, elapsedPct ?? null);
  return (
    <div className="space-y-1" data-pace={pace ?? undefined}>
      <div className="flex justify-between text-xs text-muted-foreground">
        <span>{label}</span>
        <span>
          {pace && pace !== "done" && <span className={pace === "behind" ? "text-red-600 dark:text-red-400" : pace === "ahead" ? "text-emerald-700 dark:text-emerald-400" : ""}>{PACE_LABEL[pace]} · </span>}
          <span className={pct >= 100 ? "text-emerald-700 dark:text-emerald-400 font-semibold" : ""}>{pct}%</span>
        </span>
      </div>
      <div className="relative h-2 rounded-full bg-muted overflow-hidden">
        <div className={`h-full rounded-full transition-all ${color}`} style={{ width: `${Math.min(pct, 100)}%` }} />
        {elapsedPct != null && elapsedPct > 0 && elapsedPct < 100 && (
          <div className="absolute inset-y-0 w-0.5 bg-foreground/60" style={{ left: `${elapsedPct}%` }} title={`${elapsedPct}% of the period has gone`} aria-hidden />
        )}
      </div>
    </div>
  );
}

function currentPeriod() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export default function Quota() {
  const [period, setPeriod] = useState(currentPeriod);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<any>(null);
  const [form, setForm] = useState({ userId: "", periodType: "monthly", revenueTarget: "", dealsTarget: "", activitiesTarget: "" });

  const { data: members = [], isLoading: membersLoading } = trpc.team.list.useQuery(undefined);
  const { data: targets = [] } = trpc.quota.list.useQuery({ period });
  const utils = trpc.useUtils();

  // Every quota read, not just this list (R31): the cards' attainment and
  // other pages showing a target kept the old one for 30 seconds.
  const setQuota = trpc.quota.set.useMutation({
    onSuccess: () => { utils.quota.invalidate(); setDialogOpen(false); toast.success("Quota saved"); },
    onError: (e) => toast.error(e.message),
  });
  const removeQuota = trpc.quota.remove.useMutation({
    onSuccess: () => { utils.quota.invalidate(); toast.success("Quota removed"); },
    onError: (e) => toast.error(e.message),
  });

  const activeMembers = members.filter((m: any) => !m.deactivatedAt);
  // Editing the target of somebody deactivated: the box named nobody.
  const choices = editTarget ? members.filter((m: any) => m.userId === editTarget.userId) : activeMembers;

  function openAdd() {
    setEditTarget(null);
    setForm({ userId: "", periodType: "monthly", revenueTarget: "", dealsTarget: "", activitiesTarget: "" });
    setDialogOpen(true);
  }
  function openEdit(t: any) {
    setEditTarget(t);
    setForm({
      userId: String(t.userId),
      periodType: t.periodType,
      revenueTarget: String(t.revenueTarget),
      dealsTarget: String(t.dealsTarget),
      activitiesTarget: String(t.activitiesTarget),
    });
    setDialogOpen(true);
  }
  function handleSave() {
    if (!form.userId) return;
    setQuota.mutate({
      userId: Number(form.userId),
      period,
      periodType: form.periodType as any,
      revenueTarget: Number(form.revenueTarget) || 0,
      dealsTarget: Number(form.dealsTarget) || 0,
      activitiesTarget: Number(form.activitiesTarget) || 0,
      // Add refuses to overwrite an existing target (R102); Edit replaces it.
      onlyIfNew: editTarget ? undefined : true,
    });
  }

  // Generate period options: last 12 months + next 3
  const periodOptions = useMemo(() => {
    const opts: string[] = [];
    const now = new Date();
    for (let i = -12; i <= 3; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
      opts.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
    }
    return opts;
  }, []);

  return (
    <Shell title="Quota Management">
      <PageHeader title="Quota Management" description="Set and track revenue, deal count, and activity quotas per rep and per period. See attainment as it stands whenever you open the page, and spot reps trending below target." pageKey="quota"
        icon={<TrendingUp className="size-5" />}
      >
        <div className="flex items-center gap-3">
          <Select value={period} onValueChange={setPeriod}>
            <SelectTrigger className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {periodOptions.map((p) => (
                <SelectItem key={p} value={p}>{quotaPeriodLabel(p)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button onClick={openAdd} size="sm">
            <Plus className="h-4 w-4 mr-1" /> Add Target
          </Button>
        </div>
      </PageHeader>
      {/* A failed load says so instead of showing an empty page (audit X1.6). */}
      <div className="px-4 md:px-6 pt-2 empty:hidden"><FailedLoadsBanner /></div>
      <div className="p-4 md:p-5 max-w-5xl mx-auto space-y-6">

        {/* Quota cards */}
        {targets.length === 0 && (
          <Card className="flex items-center justify-center h-48">
            <div className="text-center text-muted-foreground">
              <TrendingUp className="h-10 w-10 mx-auto mb-3 opacity-30" />
              <p className="text-sm">No quota targets set for {quotaPeriodLabel(period)}</p>
              <Button variant="outline" size="sm" className="mt-3" onClick={openAdd}>Set first target</Button>
            </div>
          </Card>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 @5xl/page:grid-cols-3 gap-4">
          {targets.map((t: any) => {
            const name = targetName(members, t.userId, membersLoading);
            return (
              <QuotaCard
                key={t.id}
                target={t}
                name={name}
                workspaceId={t.workspaceId}
                period={period}
                onEdit={() => openEdit(t)}
                onRemove={() => removeQuota.mutate({ id: t.id })}
              />
            );
          })}
        </div>

        {/* Add/Edit dialog */}
        <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{editTarget ? "Edit Quota Target" : "Add Quota Target"}</DialogTitle>
            </DialogHeader>
            <div className="space-y-4 py-2">
              <div className="space-y-1.5">
                <Label>Team Member</Label>
                <Select value={form.userId} onValueChange={(v) => setForm((f) => ({ ...f, userId: v }))} disabled={!!editTarget}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select member…" />
                  </SelectTrigger>
                  <SelectContent>
                    {choices.map((m: any) => (
                      <SelectItem key={m.userId} value={String(m.userId)}>
                        {targetName(members, m.userId)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Period Type</Label>
                {/* The type decides the stored period (month, quarter or year), so
                    changing it on an existing target would leave the old one behind. */}
                <Select value={form.periodType} onValueChange={(v) => setForm((f) => ({ ...f, periodType: v }))} disabled={!!editTarget}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="monthly">Monthly</SelectItem>
                    <SelectItem value="quarterly">Quarterly</SelectItem>
                    <SelectItem value="annual">Annual</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div className="space-y-1.5">
                  <Label>Revenue ($)</Label>
                  <Input aria-label="Revenue ($)" type="number" min="0" step="0.01" inputMode="decimal" value={form.revenueTarget} onChange={(e) => setForm((f) => ({ ...f, revenueTarget: e.target.value }))} placeholder="0" />
                </div>
                <div className="space-y-1.5">
                  <Label>Deals</Label>
                  <Input aria-label="Deals" type="number" min="0" value={form.dealsTarget} onChange={(e) => setForm((f) => ({ ...f, dealsTarget: e.target.value }))} placeholder="0" />
                </div>
                <div className="space-y-1.5">
                  <Label>Activities</Label>
                  <Input aria-label="Activities" type="number" min="0" value={form.activitiesTarget} onChange={(e) => setForm((f) => ({ ...f, activitiesTarget: e.target.value }))} placeholder="0" />
                </div>
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
              <Button onClick={handleSave} disabled={setQuota.isPending || !form.userId}>Save</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </Shell>
  );
}

function QuotaCard({ target, name, workspaceId, period, onEdit, onRemove }: any) {
  // The target's OWN period: a quarterly target is stored once for its quarter
  // ("2026-Q4") and measured over all three months, whichever one is picked.
  const { data: progress } = trpc.quota.progress.useQuery({ userId: target.userId, period: target.period });
  // Quarters and years are the workspace's fiscal ones (F29).
  const fyStart = useRevenueSettings().data?.fiscalYearStartMonth ?? 1;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <CardTitle className="text-base truncate">{name}</CardTitle>
          <div className="flex gap-1 shrink-0">
            <Button aria-label="Edit quota" variant="ghost" size="icon" className="h-7 w-7" onClick={onEdit}><Pencil className="h-3.5 w-3.5" /></Button>
            {/* Asks first (R76, R102): one click removed the target. */}
            <ConfirmButton ariaLabel="Delete quota" variant="ghost" size="icon" className="h-7 w-7 text-red-500 hover:text-red-800 dark:hover:text-red-300"
              title={`Delete ${name}'s ${target.periodType} target?`}
              description={`The ${fiscalQuotaPeriodLabel(target.period, fyStart)} target is removed and its attainment stops showing here. Deals and activities are not touched.`}
              confirmLabel="Delete" onConfirm={onRemove}><Trash2 className="h-3.5 w-3.5" /></ConfirmButton>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="w-fit text-xs">{target.periodType}</Badge>
          {progress?.range && <span className="text-xs text-muted-foreground">{progress.range.label}</span>}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Targets */}
        <div className="grid grid-cols-3 gap-2 text-center">
          <div>
            <p className="text-xs text-muted-foreground">Revenue</p>
            <p className="text-sm font-semibold">{fmt$(Number(target.revenueTarget))}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Deals</p>
            <p className="text-sm font-semibold">{target.dealsTarget}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Activities</p>
            <p className="text-sm font-semibold">{target.activitiesTarget}</p>
          </div>
        </div>

        {/* Attainment */}
        {progress && (
          <div className="space-y-2.5 pt-1 border-t">
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Attainment</p>
            <AttainmentBar label={`Revenue: ${fmt$(progress.actual.revenue)}`} pct={progress.attainment.revenue} elapsedPct={progress.elapsedPct} />
            <AttainmentBar label={`Deals: ${progress.actual.deals}`} pct={progress.attainment.deals} elapsedPct={progress.elapsedPct} />
            <AttainmentBar label={`Activities: ${progress.actual.activities}`} pct={progress.attainment.activities} elapsedPct={progress.elapsedPct} />
            {progress.elapsedPct > 0 && progress.elapsedPct < 100 && (
              <p className="text-[11px] text-muted-foreground">The tick is where you'd be on an even pace: {progress.elapsedPct}% of {progress.range.label} has gone.</p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
