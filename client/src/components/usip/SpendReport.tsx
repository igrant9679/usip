/**
 * The cost report (audit 2026-10-20, Phase 3) on Settings → Billing.
 *
 * One line per vendor, unit, model and paying key, one column per UTC day,
 * because that is how each vendor's usage page counts: a week of these
 * columns is what gets checked against Anthropic's, Reoon's and QuickEnrich's
 * own dashboards. Dollars only where a list price is on file.
 *
 * The platform owner (users.role 'admin') also sees every workspace, the
 * shared keys' totals, and the per-workspace switches for the deployment's
 * Reoon and QuickEnrich keys (owner decision 2026-10-27: opt-in), and sets
 * each workspace's membership plan, which is its monthly prospect-data
 * allowance (owner approved 2026-11-25; shared/prospectAllowance.ts).
 */
import { Fragment, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Section } from "@/components/usip/Common";
import { DeleteWorkspacePanel, DeletionsList } from "@/components/usip/WorkspaceDeletion";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { METER_LABEL, VENDOR_LABEL, type SpendSummary } from "@shared/spendReport";
import { useSourceNames } from "@/lib/sourceNames";
import { useUnsavedChangesGuard } from "@/lib/leaveGuard";
import { isProspectDatabase } from "@shared/prospectSources";

/** A vendor as this viewer may read it: a prospect source is "Source N" to members (owner 2026-11-25). */
function useVendorLabel(): (v: string) => string {
  const names = useSourceNames();
  return (v) => (isProspectDatabase(v) ? names.label(v) : VENDOR_LABEL[v] ?? v);
}
import { formatUsd } from "@shared/researchModels";
import { READ_ONLY_DAYS, membershipDay } from "@shared/membership";
import { MEMBERSHIP_PLANS, PLAN_LABEL, isMembershipPlan, planDailyCap, planOptionLabel, resetDayShort, type MembershipPlan } from "@shared/prospectAllowance";

const n = (v: number) => v.toLocaleString();

export function SpendTable({ summary, empty }: { summary: SpendSummary; empty: string }) {
  const vendorLabel = useVendorLabel();
  if (summary.lines.length === 0) return <div className="p-4 text-sm text-muted-foreground">{empty}</div>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b text-muted-foreground">
            <th className="text-left font-medium px-3 py-2">Vendor</th>
            <th className="text-left font-medium px-3 py-2">Unit</th>
            <th className="text-left font-medium px-3 py-2">Model</th>
            <th className="text-left font-medium px-3 py-2">Key</th>
            {summary.days.map((d) => (
              <th key={d} className="text-right font-medium px-2 py-2 whitespace-nowrap">{d.slice(5)}</th>
            ))}
            <th className="text-right font-medium px-3 py-2">Total</th>
            <th className="text-right font-medium px-3 py-2">Est. cost</th>
          </tr>
        </thead>
        <tbody>
          {summary.lines.map((l) => (
            <tr key={`${l.vendor}|${l.meter}|${l.model}|${l.keySource}`} className="border-b last:border-0">
              <td className="px-3 py-1.5 whitespace-nowrap">{vendorLabel(l.vendor)}</td>
              <td className="px-3 py-1.5 whitespace-nowrap">{METER_LABEL[l.meter] ?? l.meter}</td>
              <td className="px-3 py-1.5 whitespace-nowrap text-muted-foreground">{l.model || "—"}</td>
              <td className="px-3 py-1.5 whitespace-nowrap">{l.keySource === "shared" ? "Shared" : "Own"}</td>
              {summary.days.map((d) => (
                <td key={d} className="text-right px-2 py-1.5 tabular-nums">{l.perDay[d] ? n(l.perDay[d]) : ""}</td>
              ))}
              <td className="text-right px-3 py-1.5 tabular-nums font-medium">{n(l.total)}</td>
              <td className="text-right px-3 py-1.5 tabular-nums">{l.estUsd === null ? "—" : formatUsd(l.estUsd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TopFeatures({ summary }: { summary: SpendSummary }) {
  const vendorLabel = useVendorLabel();
  const top = summary.features.slice(0, 8);
  if (top.length === 0) return null;
  return (
    <div className="px-4 py-3 border-t text-xs space-y-1">
      <div className="font-medium">Where it went</div>
      {top.map((f) => (
        <div key={`${f.vendor}|${f.feature}|${f.meter}`} className="flex gap-2">
          <span className="text-muted-foreground w-28 shrink-0">{vendorLabel(f.vendor)}</span>
          <span className="flex-1 truncate">{f.feature}</span>
          <span className="tabular-nums">{n(f.total)} {f.meter === "tokens" ? "tokens" : (METER_LABEL[f.meter] ?? f.meter).toLowerCase()}</span>
        </div>
      ))}
    </div>
  );
}

function PeriodPicker({ days, setDays }: { days: number; setDays: (d: number) => void }) {
  return (
    <div className="flex gap-1">
      {[7, 30].map((d) => (
        <Button key={d} size="sm" variant={days === d ? "default" : "outline"} onClick={() => setDays(d)}>
          {d} days
        </Button>
      ))}
    </div>
  );
}

/**
 * This calendar month at a glance (audit 2026-10-20, F8: "a monthly spend
 * card"): each vendor's units since the 1st, and the priced total. The table
 * below keeps the per-day detail a vendor dashboard is checked against.
 */
export function MonthSpendCard() {
  const vendorLabel = useVendorLabel();
  const q = trpc.spend.month.useQuery();
  if (q.isLoading) return <div className="p-4 text-sm text-muted-foreground">Loading this month…</div>;
  if (q.error) return <div className="p-4 text-sm text-red-600 dark:text-red-400">This month's spend could not load: {q.error.message}</div>;
  const s = q.data!;
  // One row per vendor and unit, summed across models and keys.
  const totals = new Map<string, { vendor: string; meter: string; total: number; estUsd: number | null }>();
  for (const l of s.lines) {
    const k = `${l.vendor}|${l.meter}`;
    const t = totals.get(k) ?? { vendor: l.vendor, meter: l.meter, total: 0, estUsd: null };
    t.total += l.total;
    if (l.estUsd !== null) t.estUsd = (t.estUsd ?? 0) + l.estUsd;
    totals.set(k, t);
  }
  const rows = Array.from(totals.values());
  return (
    <div className="p-4 space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <div className="text-sm font-medium">{s.month} so far</div>
        <div className="text-sm tabular-nums">{s.estUsd > 0 ? `${formatUsd(s.estUsd)} priced at list` : "No priced usage"}</div>
      </div>
      {rows.length === 0 ? (
        <div className="text-xs text-muted-foreground">Nothing paid for this month.</div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 text-xs">
          {rows.map((r) => (
            <div key={`${r.vendor}|${r.meter}`} className="flex justify-between gap-2">
              <span className="text-muted-foreground truncate">{vendorLabel(r.vendor)} · {METER_LABEL[r.meter] ?? r.meter}</span>
              <span className="tabular-nums shrink-0">{n(r.total)}{r.estUsd !== null ? ` · ${formatUsd(r.estUsd)}` : ""}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function SpendSection() {
  const [days, setDays] = useState(7);
  const q = trpc.spend.report.useQuery({ days });
  const { user } = useAuth();
  return (
    <>
      <Section title="This month" description="Paid usage since the 1st (UTC days, as the vendors count them). Dollars only where a list price is on file.">
        <MonthSpendCard />
      </Section>
      <Section
        title="Paid usage"
        description="What this workspace spent with each vendor, per day (UTC, as the vendors count it). Est. cost is shown only where a list price is on file."
        right={<PeriodPicker days={days} setDays={setDays} />}
      >
        {q.isLoading && <div className="p-4 text-sm text-muted-foreground">Loading…</div>}
        {q.error && <div className="p-4 text-sm text-red-600 dark:text-red-400">{q.error.message}</div>}
        {q.data && (
          <>
            <SpendTable summary={q.data} empty="Nothing paid for in this period." />
            {q.data.estUsd > 0 && (
              <div className="px-4 py-2 border-t text-xs text-muted-foreground">
                Priced lines total {formatUsd(q.data.estUsd)} at list price. "Own" is billed to this workspace's key; "Shared" to the platform's.
              </div>
            )}
            <TopFeatures summary={q.data} />
          </>
        )}
      </Section>
      {user?.role === "admin" && <><ProspectPoolSection /><PlatformSpendSection /><EndedMembershipsSection /></>}
    </>
  );
}

function SharedKeyCell({
  workspaceId, vendor, allowed, cap, usedToday, ownKey, configured,
}: {
  workspaceId: number; vendor: "reoon" | "quickenrich"; allowed: boolean; cap: number | null;
  usedToday: number; ownKey: boolean; configured: boolean;
}) {
  const utils = trpc.useUtils();
  const [capText, setCapText] = useState(cap === null ? "" : String(cap));
  const save = trpc.spend.setSharedKey.useMutation({
    onSuccess: () => { utils.spend.platform.invalidate(); toast.success("Saved"); },
    onError: (e) => toast.error(e.message),
  });
  const capValue = capText.trim() === "" ? null : Math.max(0, Math.floor(Number(capText) || 0));
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <Switch aria-label="Allow shared key"
          checked={allowed}
          disabled={!configured || save.isPending}
          onCheckedChange={(v) => save.mutate({ workspaceId, vendor, allowed: v, dailyCap: capValue })}
        />
        <span className="text-xs">{ownKey ? "Own key (shared unused)" : allowed ? `${n(usedToday)} today` : "Off"}</span>
      </div>
      {allowed && (
        <div className="flex items-center gap-1">
          <Input aria-label="Monthly cap"
            className="h-7 w-24 text-xs"
            type="number"
            min={0}
            placeholder="No cap"
            value={capText}
            onChange={(e) => setCapText(e.target.value)}
          />
          <Button size="sm" variant="outline" className="h-7" disabled={save.isPending} onClick={() => save.mutate({ workspaceId, vendor, allowed, dailyCap: capValue })}>
            Set cap
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * One workspace's membership plan: the picker saves at once (spend.
 * setMembershipPlan), and the line under it is this month's prospect data.
 * "No plan" = nothing counted or held back, which every workspace is until a
 * plan is picked here. One a member made from another workspace shares that
 * one's amount instead (owner 2026-12-29), and the picker says whose.
 */
function MembershipPlanCell({
  workspaceId, allowance, sharesWith,
}: {
  workspaceId: number;
  sharesWith: { name: string; now: boolean } | null;
  allowance: { plan: string | null; used?: number; limit?: number; resetsOn?: string; unreadable?: boolean };
}) {
  const utils = trpc.useUtils();
  const save = trpc.spend.setMembershipPlan.useMutation({
    onSuccess: (r) => {
      utils.spend.platform.invalidate();
      toast.success(
        r.plan ? `Plan set to ${PLAN_LABEL[r.plan]}`
        : sharesWith ? `Plan removed: it shares ${sharesWith.name}'s amount again`
        : "Plan removed: nothing is counted for this workspace",
      );
    },
    onError: (e) => toast.error(e.message),
  });
  const current: MembershipPlan | "" = !sharesWith?.now && isMembershipPlan(allowance.plan) ? allowance.plan : "";
  return (
    <div className="space-y-1">
      <select
        aria-label="Membership plan"
        className="h-7 rounded-md border bg-background px-1.5 text-xs"
        value={current}
        disabled={save.isPending}
        onChange={(e) => save.mutate({ workspaceId, plan: e.target.value === "" ? null : (e.target.value as MembershipPlan) })}
      >
        <option value="">{sharesWith ? `Shares ${sharesWith.name}'s amount` : "No plan (not counted)"}</option>
        {MEMBERSHIP_PLANS.map((p) => <option key={p} value={p}>{planOptionLabel(p)}</option>)}
      </select>
      <div className="text-[11px] text-muted-foreground">
        {allowance.unreadable
          ? "Allowance could not be read"
          : allowance.plan && allowance.limit != null
            ? `${n(Math.min(allowance.used ?? 0, allowance.limit))} of ${n(allowance.limit)} used · resets ${allowance.resetsOn ? resetDayShort(allowance.resetsOn) : "on the 1st"} · ${isMembershipPlan(allowance.plan) ? n(planDailyCap(allowance.plan)) : "?"} a day per source on shared keys`
            : "Unlimited, uncounted"}
      </div>
    </div>
  );
}

/**
 * The shared prospect pool, for the platform owner only (owner 2026-11-25):
 * which workspace's prospect-source keys every workspace may use, and per
 * source its TRUE name (this is the one screen that shows it), whether it is
 * shared, its monthly platform ceiling (the vendor account's real allowance),
 * what was used this month, and the number and description members see
 * instead of the name. Each field saves on its own.
 */
function ProspectPoolSection() {
  const utils = trpc.useUtils();
  const q = trpc.spend.pool.useQuery();
  const setWs = trpc.spend.setPoolWorkspace.useMutation({
    onSuccess: () => { utils.spend.pool.invalidate(); toast.success("Pool workspace saved"); },
    onError: (e) => toast.error(e.message),
  });
  const d = q.data;
  return (
    <Section
      title="Shared prospect pool (platform owner)"
      description="Every workspace may use the pool workspace's key for each source switched on here, after its own key and any key lent to it. Members see each source as its number and description, never its name. The monthly ceiling is the vendor account's real allowance. Every workspace's use counts toward it, the pool workspace's own included, in campaigns, searches and email lookups. Where the source says what it charged, that is what counts: some charge twice for one person, once for the search and once for the email. Once it is reached the source rests for all of them until the month turns. Every source starts shared, with the known ceilings and the approved descriptions. Numbers follow the ceilings (highest first, Apollo last) until you set one; leave the number empty to go back to following them."
    >
      {q.error && <div className="p-4 text-sm text-red-600 dark:text-red-400">{q.error.message}</div>}
      {d && (
        <div className="space-y-3 p-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-medium">Pool workspace</span>
            <select
              aria-label="Pool workspace"
              className="h-7 rounded-md border bg-background px-1.5 text-xs"
              value={d.poolWorkspaceId ?? ""}
              disabled={setWs.isPending}
              onChange={(e) => setWs.mutate({ workspaceId: e.target.value === "" ? null : Number(e.target.value) })}
            >
              <option value="">None (nothing is shared)</option>
              {d.workspaces.map((w) => <option key={w.id} value={w.id}>{w.name} #{w.id}</option>)}
            </select>
            {d.poolArchived && <span className="text-amber-700 dark:text-amber-400">That workspace is archived: it lends nothing.</span>}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="text-left font-medium px-3 py-2">Source (true name)</th>
                  <th className="text-left font-medium px-3 py-2">Shared</th>
                  <th className="text-left font-medium px-3 py-2">Monthly ceiling</th>
                  <th className="text-right font-medium px-3 py-2">Used this month</th>
                  <th className="text-left font-medium px-3 py-2">Number and description members see</th>
                </tr>
              </thead>
              <tbody>
                {d.sources.map((s) => <PoolSourceRow key={`${s.slug}:${s.storedNumber}:${s.monthlyCeiling}:${s.description}`} s={s} />)}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Section>
  );
}

function PoolSourceRow({ s }: {
  s: { slug: string; trueName: string; shared: boolean; monthlyCeiling: number | null; usedThisMonth: number; number: number; storedNumber: number | null; description: string; poolHasKey: boolean };
}) {
  const utils = trpc.useUtils();
  const [ceiling, setCeiling] = useState(s.monthlyCeiling == null ? "" : String(s.monthlyCeiling));
  const [num, setNum] = useState(s.storedNumber == null ? "" : String(s.storedNumber));
  const [desc, setDesc] = useState(s.description);
  const save = trpc.spend.setPoolSource.useMutation({
    onSuccess: () => { utils.spend.pool.invalidate(); toast.success("Saved"); },
    onError: (e) => toast.error(e.message),
  });
  const slug = s.slug as "warmysender" | "quickenrich" | "apollo" | "leadocean" | "hunter" | "lemlist";
  const used = s.monthlyCeiling != null && s.usedThisMonth >= s.monthlyCeiling;
  const ceilingChanged = ceiling.trim() !== (s.monthlyCeiling == null ? "" : String(s.monthlyCeiling));
  const nameChanged = num.trim() !== (s.storedNumber == null ? "" : String(s.storedNumber)) || desc.trim() !== s.description.trim();
  useUnsavedChangesGuard(ceilingChanged || nameChanged);
  return (
    <tr className="border-b last:border-0 align-top">
      <td className="px-3 py-2">
        <div className="font-medium">{s.trueName}</div>
        <div className="text-muted-foreground">{s.poolHasKey ? "pool workspace has a key" : "pool workspace has no key"}</div>
      </td>
      <td className="px-3 py-2">
        <Switch aria-label={`Share ${s.trueName} with every workspace`} checked={s.shared} disabled={save.isPending}
          onCheckedChange={(v) => save.mutate({ slug, shared: v })} />
      </td>
      <td className="px-3 py-2">
        <div className="flex items-center gap-1">
          <Input aria-label={`${s.trueName} monthly ceiling`} className="h-7 w-24 text-xs" type="number" min={0} placeholder="Not set"
            value={ceiling} onChange={(e) => setCeiling(e.target.value)} />
          <Button size="sm" variant="outline" className="h-7" disabled={save.isPending || !ceilingChanged}
            onClick={() => save.mutate({ slug, monthlyCeiling: ceiling.trim() === "" ? null : Math.max(0, Math.floor(Number(ceiling) || 0)) })}>
            Set
          </Button>
        </div>
      </td>
      <td className={`px-3 py-2 text-right tabular-nums ${used ? "text-amber-700 dark:text-amber-400" : ""}`}>
        {n(s.usedThisMonth)}{s.monthlyCeiling != null ? ` of ${n(s.monthlyCeiling)}` : ""}{used ? " · used up" : ""}
      </td>
      <td className="px-3 py-2">
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-muted-foreground">Source</span>
          <Input aria-label={`${s.trueName} public number`} className="h-7 w-14 text-xs" type="number" min={1} max={99}
            placeholder={String(s.number)} title={s.storedNumber == null ? "Follows the ceilings" : "Set by you"}
            value={num} onChange={(e) => setNum(e.target.value)} />
          <Input aria-label={`${s.trueName} public description`} className="h-7 w-56 text-xs" maxLength={255}
            value={desc} onChange={(e) => setDesc(e.target.value)} />
          <Button size="sm" variant="outline" className="h-7" disabled={save.isPending || !nameChanged}
            onClick={() => save.mutate({ slug, number: num.trim() === "" ? null : Math.max(1, Math.min(99, Math.floor(Number(num) || 1))), description: desc.trim() || null })}>
            Save
          </Button>
        </div>
      </td>
    </tr>
  );
}

/**
 * Workspaces whose membership has ended, for the platform owner: read-only
 * for 30 days, then due for deletion (Terms, section 17). Nothing deletes by
 * itself. Hidden while there are none.
 */
export function EndedMembershipsSection() {
  const q = trpc.spend.endedMemberships.useQuery();
  const deletions = trpc.spend.deletions.useQuery();
  const [deleting, setDeleting] = useState<number | null>(null);
  if (!q.error && !q.data?.length && !deletions.error && !deletions.data?.length) return null;
  return (
    <Section
      title="Ended memberships (platform owner)"
      description={`A workspace is read-only for ${READ_ONLY_DAYS} days after its membership ends, then it is due for deletion. Nothing is deleted by itself, and until somebody deletes it, a renewal reopens it.`}
    >
      {q.error && <div className="p-4 text-sm text-red-600 dark:text-red-400">Ended memberships could not load: {q.error.message}</div>}
      {q.data && q.data.length > 0 && (
        <div className="relative overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b text-muted-foreground">
                <th className="text-left font-medium px-3 py-2">Workspace</th>
                <th className="text-left font-medium px-3 py-2">Ended</th>
                <th className="text-left font-medium px-3 py-2">Now</th>
                <th className="text-left font-medium px-3 py-2">Owner</th>
                <th className="text-left font-medium px-3 py-2">Emails sent</th>
                <th><span className="sr-only">Delete</span></th>
              </tr>
            </thead>
            <tbody>
              {q.data.map((w) => (
                <Fragment key={w.id}>
                <tr className="border-b last:border-0 align-top">
                  <td className="px-3 py-2">{w.name} <span className="text-muted-foreground">#{w.id}</span></td>
                  <td className="px-3 py-2 whitespace-nowrap">{membershipDay(w.endedAt)}</td>
                  <td className="px-3 py-2">
                    {w.due
                      ? <span className="font-medium text-rose-700 dark:text-rose-400">Due for deletion since {membershipDay(w.until)}</span>
                      : <>Read-only until {membershipDay(w.until)}</>}
                  </td>
                  <td className="px-3 py-2">{w.emails.join(", ") || "No address"}</td>
                  <td className="px-3 py-2">
                    <div>{w.told.ended ? `Ended: ${membershipDay(w.told.ended)}` : "Ended: not sent"}</div>
                    <div>{w.told.deleteSoon ? `Deletion warning: ${membershipDay(w.told.deleteSoon)}` : "Deletion warning: not sent"}</div>
                  </td>
                  <td className="px-3 py-2 text-right">
                    {w.due && deleting !== w.id && (
                      <Button size="sm" variant="outline" className="h-7 text-rose-700 dark:text-rose-400" onClick={() => setDeleting(w.id)}>Delete…</Button>
                    )}
                  </td>
                </tr>
                {deleting === w.id && <tr className="border-b last:border-0"><td colSpan={6}><DeleteWorkspacePanel workspaceId={w.id} name={w.name} onClose={() => setDeleting(null)} /></td></tr>}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <DeletionsList />
    </Section>
  );
}

function PlatformSpendSection() {
  const [days, setDays] = useState(7);
  const q = trpc.spend.platform.useQuery({ days });
  const d = q.data;
  return (
    <>
      <Section
        title="Shared keys (platform owner)"
        description="The deployment's own Reoon and QuickEnrich accounts. A workspace without its own key may use them only when switched on here; a daily cap counts that workspace's paid units on the shared key (blank = none). The membership plan sets how many prospect records a month a workspace may take from shared or lent keys (its own keys never count); with no plan nothing is counted."
        right={<PeriodPicker days={days} setDays={setDays} />}
      >
        {q.error && <div className="p-4 text-sm text-red-600 dark:text-red-400">{q.error.message}</div>}
        {d && (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="text-left font-medium px-3 py-2">Workspace</th>
                  <th className="text-left font-medium px-3 py-2">Membership plan</th>
                  <th className="text-left font-medium px-3 py-2">Shared Reoon key</th>
                  <th className="text-left font-medium px-3 py-2">Shared QuickEnrich key</th>
                  <th className="min-w-24 text-right font-medium px-3 py-2">Est. AI cost ({days} days)</th>
                </tr>
              </thead>
              <tbody>
                {d.workspaces.map((w) => (
                  <tr key={w.id} className="border-b last:border-0 align-top">
                    <td className="px-3 py-2">
                      {w.name} <span className="text-muted-foreground">#{w.id}{w.archived ? " · archived" : ""}</span>
                    </td>
                    <td className="px-3 py-2">
                      <MembershipPlanCell workspaceId={w.id} allowance={w.allowance} sharesWith={w.sharesWith} />
                    </td>
                    <td className="px-3 py-2">
                      <SharedKeyCell key={`r${w.sharedReoonDailyCap}`} workspaceId={w.id} vendor="reoon" allowed={w.sharedReoonKey} cap={w.sharedReoonDailyCap}
                        usedToday={w.sharedUsedToday.reoon} ownKey={w.ownReoonKey} configured={d.sharedKeysConfigured.reoon} />
                    </td>
                    <td className="px-3 py-2">
                      <SharedKeyCell key={`q${w.sharedQuickenrichDailyCap}`} workspaceId={w.id} vendor="quickenrich" allowed={w.sharedQuickenrichKey} cap={w.sharedQuickenrichDailyCap}
                        usedToday={w.sharedUsedToday.quickenrich} ownKey={w.ownQuickenrichKey} configured={d.sharedKeysConfigured.quickenrich} />
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{w.summary.estUsd > 0 ? formatUsd(w.summary.estUsd) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      {d && (
        <Section
          title="Billed to the platform's keys"
          description="Every workspace's use of the deployment's own keys, per day: compare this with each vendor's usage page for the platform account."
        >
          <SpendTable summary={d.sharedKeys} empty="Nothing billed to the shared keys in this period." />
        </Section>
      )}
      {d && d.unattributed.lines.length > 0 && (
        <Section
          title="Not attributed to a workspace"
          description="Paid calls made with no workspace to bill. Each one names the feature that made it; there should be none."
        >
          <SpendTable summary={d.unattributed} empty="" />
          <TopFeatures summary={d.unattributed} />
        </Section>
      )}
    </>
  );
}
