/**
 * ARE ICP Agent — Enhanced
 *
 * Sections:
 *   1. PageHeader with confidence badge and Regenerate CTA
 *   2. ICP profile visual breakdown — industries, titles, geographies as tag clouds
 *   3. Buying triggers with weight bars, pain points with frequency dots
 *   4. Tech stack and company size / revenue ranges
 *   5. Override wizard — inline dialog to adjust any ICP dimension
 *   6. Version history timeline — previous ICP versions with expandable diff
 */
import { chipStyle, chipText } from "@/lib/chipText";
import { Shell, PageHeader, StatCard, EmptyState } from "@/components/usip/Shell";
import { ResearchSubNav } from "@/components/usip/research/ResearchFields";
import { IcpFallbackCard } from "@/components/usip/research/IcpFallbackCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { trpc } from "@/lib/trpc";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";
import { icpLabels, icpWeighted, type IcpListKind } from "@shared/icpShape";
import {
  AlertTriangle,
  Brain,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  History,
  Loader2,
  MapPin,
  Pencil,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Target,
  TrendingUp,
  Users,
  Wrench,
  Zap,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { confirmAction } from "@/components/usip/Common";
import { useSourceBudgets } from "@/components/usip/SpendPreview";
import { aiCallText } from "@shared/spendPreview";
import { FailedLoadsBanner } from "@/components/usip/QueryState";
import { invalidateCampaignReads } from "@/lib/entityCache";
import { ProductSelect, useProductChoices } from "@/components/usip/ProductSelect";
import { urlParam, useUrlState } from "@/lib/urlState";
import { plainText } from "@shared/htmlText";

/* ─── helpers ────────────────────────────────────────────────────────────── */
// ICP lists are stored as weighted objects ({title, weight, …}); read them
// through the shared reader (2026-10-14: converting each item with String()
// showed "[object Object]" chips here, and the Override dialog saved them back).
const listOf = (v: unknown, kind: IcpListKind): string[] => icpLabels(v, kind);

/* ─── Confidence badge ───────────────────────────────────────────────────── */
function ConfidenceBadge({ score }: { score: number }) {
  const color =
    score >= 70 ? "#34D399" : score >= 40 ? "#F59E0B" : "#F87171";
  const label =
    score >= 70 ? "High confidence" : score >= 40 ? "Medium confidence" : "Low confidence";
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium"
      style={chipStyle(color)}
    >
      <div className="size-1.5 rounded-full" style={{ backgroundColor: color }} />
      {label} ({score}%)
    </span>
  );
}

/* ─── Tag cloud ──────────────────────────────────────────────────────────── */
function TagCloud({ items, color = "#60A5FA" }: { items: string[]; color?: string }) {
  if (items.length === 0)
    return <div className="text-xs text-muted-foreground italic">None specified</div>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map((item, i) => (
        <span
          key={i}
          className="inline-flex items-center rounded-lg px-2.5 py-1 text-xs font-medium"
          style={{
            backgroundColor: color + "18",
            color: chipText(color),
            border: `1px solid ${color}30`,
          }}
        >
          {item}
        </span>
      ))}
    </div>
  );
}

/* ─── Section card ───────────────────────────────────────────────────────── */
function IcpSection({
  icon: Icon,
  title,
  color,
  children,
}: {
  icon: React.ElementType;
  title: string;
  color: string;
  children: React.ReactNode;
}) {
  return (
    <Card className="bg-card border">
      <CardHeader className="pb-2 pt-4 px-4">
        <div className="flex items-center gap-2">
          <div
            className="size-7 rounded-lg flex items-center justify-center"
            style={{ backgroundColor: color + "22" }}
          >
            <Icon className="size-3.5" style={{ color }} />
          </div>
          <CardTitle className="text-sm font-semibold">{title}</CardTitle>
        </div>
      </CardHeader>
      <CardContent className="px-4 pb-4">{children}</CardContent>
    </Card>
  );
}

/* ─── Bullet list ────────────────────────────────────────────────────────── */
function BulletList({ items, color }: { items: string[]; color: string }) {
  if (items.length === 0)
    return <div className="text-xs text-muted-foreground italic">None specified</div>;
  return (
    <ul className="space-y-1.5">
      {items.map((item, i) => (
        <li key={i} className="flex items-start gap-2 text-sm">
          <span
            className="mt-1.5 size-1.5 rounded-full shrink-0"
            style={{ backgroundColor: color }}
          />
          <span className="text-muted-foreground leading-relaxed">{item}</span>
        </li>
      ))}
    </ul>
  );
}

/* ─── Range bar ──────────────────────────────────────────────────────────── */
function RangeBar({
  min,
  max,
  absMax,
  label,
  color,
}: {
  min: number;
  max: number;
  absMax: number;
  label: string;
  color: string;
}) {
  const left = (min / absMax) * 100;
  const width = ((max - min) / absMax) * 100;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-medium tabular-nums">
          {min.toLocaleString()} – {max.toLocaleString()}
        </span>
      </div>
      <div className="h-2 rounded-full bg-muted overflow-hidden relative">
        <div
          className="absolute h-full rounded-full"
          style={{
            left: `${left}%`,
            width: `${Math.max(width, 4)}%`,
            backgroundColor: color,
          }}
        />
      </div>
    </div>
  );
}

/* ─── Override dialog ────────────────────────────────────────────────────── */
/** Names for the pinned fields (server/services/are/icpPins.ts). */
const PIN_LABEL: Record<string, string> = {
  targetIndustries: "industries", targetTitles: "job titles", targetGeographies: "geographies",
  targetTechStack: "tech stack", antiPatterns: "anti-patterns", targetCompanySizeMin: "smallest size",
  targetCompanySizeMax: "largest size", targetRevenueMin: "lowest revenue", targetRevenueMax: "highest revenue",
};
/**
 * Whether a person wrote this version and nothing was inferred for it: a
 * confidence of 0% from 0 won deals would read as a bad score, when it is no
 * score at all. An inferred version always has its reasoning.
 */
export const writtenByHand = (v: { confidenceScore?: number | null; sampleWonDeals?: number | null; aiRationale?: string | null } | null | undefined) =>
  !!v && !v.confidenceScore && !v.sampleWonDeals && !v.aiRationale;

/**
 * Edits the profile, or writes the first one when `icp` is null (2026-12-31):
 * "Say who you sell to" on a new workspace's setup list comes here, where
 * there are no deals yet for the AI to learn from.
 */
function OverrideDialog({
  icp,
  product,
  open,
  onClose,
}: {
  icp: any;
  /** Whose customers these are; null = the whole workspace's (2027-01-01). */
  product: { id: number; name: string; about: string } | null;
  open: boolean;
  onClose: () => void;
}) {
  const utils = trpc.useUtils();
  const first = !icp;
  const [industries, setIndustries] = useState(
    listOf(icp?.targetIndustries, "industry").join(", ")
  );
  const [titles, setTitles] = useState(
    listOf(icp?.targetTitles, "title").join(", ")
  );
  const [geos, setGeos] = useState(
    listOf(icp?.targetGeographies, "geography").join("\n")
  );
  const [tech, setTech] = useState(
    listOf(icp?.targetTechStack, "technology").join(", ")
  );
  const [antiPatterns, setAntiPatterns] = useState(
    listOf(icp?.antiPatterns, "antiPattern").join(", ")
  );
  const [sizeMin, setSizeMin] = useState(String(icp?.targetCompanySizeMin ?? ""));
  const [sizeMax, setSizeMax] = useState(String(icp?.targetCompanySizeMax ?? ""));

  // A save is a new version, pinned against the next inference (A20), so
  // history refreshes too.
  const override = trpc.are.icp.override.useMutation({
    onSuccess: (r) => {
      toast.success(
        first ? product ? `Saved. Campaigns that sell ${product.name} look for these people.` : "Saved. Campaigns with no targeting of their own search for these people."
        : product ? `Saved as version ${r.version}.`
        : r.pinned.length > 0 ? `ICP saved as version ${r.version}. Your edits are kept when it is regenerated.`
        : "The AI sets every field again from the next regeneration.",
      );
      invalidateCampaignReads(utils);
      utils.products.invalidate();
      utils.setup.status.invalidate(); // a step of the setup list on Home
      onClose();
    },
    onError: (e) => toast.error(e.message),
  });
  const pinned = Object.keys((icp?.manualOverrides ?? {}) as Record<string, unknown>);

  // The campaign wizard's helper: one sentence in, job titles, industries and places out.
  const [audience, setAudience] = useState(product?.about ?? "");
  const suggest = trpc.are.campaigns.generateTargeting.useMutation({
    onSuccess: (t) => {
      if (t.targetTitles.length + t.targetIndustries.length + t.targetGeographies.length === 0) {
        toast.error("Nothing came back for that. Say a little more, for example who they are and where.");
        return;
      }
      if (t.targetTitles.length) setTitles(t.targetTitles.join(", "));
      if (t.targetIndustries.length) setIndustries(t.targetIndustries.join(", "));
      if (t.targetGeographies.length) setGeos(t.targetGeographies.join("\n"));
      toast.success("Filled in below. Read it through, change what isn't right, then save.");
    },
    onError: (e) => toast.error(e.message),
  });
  const empty = !industries.trim() && !titles.trim() && !geos.trim();

  function toArray(s: string, sep: string | RegExp = ",") {
    return s
      .split(sep)
      .map((x) => x.trim())
      .filter(Boolean);
  }

  function handleSave() {
    override.mutate({
      // The version this dialog was opened on: a save over a newer one is refused.
      baseProfileId: icp?.id ?? null,
      productId: product?.id ?? null,
      targetIndustries: toArray(industries),
      targetTitles: toArray(titles),
      targetGeographies: toArray(geos, /\n/),
      targetTechStack: toArray(tech),
      antiPatterns: toArray(antiPatterns),
      targetCompanySizeMin: sizeMin ? parseInt(sizeMin) : undefined,
      targetCompanySizeMax: sizeMax ? parseInt(sizeMax) : undefined,
    });
  }

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="sm:max-w-lg max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Pencil className="size-4 text-primary" /> {product ? `Who is ${product.name} for?` : first ? "Who do you sell to?" : "Override ICP Profile"}
          </DialogTitle>
          <p className="text-sm text-muted-foreground">
            {product
              ? `Campaigns that sell ${product.name} look for these people wherever their own targeting is blank. Separate values with commas, and put each place on a line of its own. What you leave empty is open: no places means anywhere.`
              : first
              ? "Campaigns with no targeting of their own search for these people. Fill in what you know and leave the rest empty; you can change it at any time."
              : "Manually adjust any ICP dimension. Comma-separate multiple values (geographies: one per line). Values you keep keep their weight from the AI. Saving makes a new version, and the fields you change are kept when the ICP is regenerated, until you let the AI set them again."}
          </p>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {first && (
            <form
              className="rounded-lg border bg-muted/30 p-3 space-y-1.5"
              onSubmit={(e) => { e.preventDefault(); if (audience.trim().length >= 3 && !suggest.isPending) suggest.mutate({ description: audience.trim() }); }}
            >
              <Label htmlFor="icp-audience" className="text-xs font-medium">Say it in a sentence</Label>
              <div className="flex gap-2 flex-wrap">
                <Input
                  id="icp-audience"
                  value={audience}
                  onChange={(e) => setAudience(e.target.value)}
                  maxLength={500}
                  placeholder="e.g. finance directors at colleges in Ohio"
                  className="text-sm flex-1 min-w-48"
                />
                <Button type="submit" variant="outline" disabled={audience.trim().length < 3 || suggest.isPending} className="gap-1.5">
                  {suggest.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
                  Fill in the boxes
                </Button>
              </div>
              <p className="text-[11px] text-muted-foreground">The AI turns it into job titles, industries and places below. Nothing is saved until you press Save.</p>
            </form>
          )}
          <div className="space-y-1.5">
            <Label className="text-xs font-medium">Target Industries</Label>
            <Textarea aria-label="Target Industries"
              value={industries}
              onChange={(e) => setIndustries(e.target.value)}
              placeholder="e.g. SaaS, Fintech, Healthcare IT"
              className="text-sm resize-none h-16"
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs font-medium">Target Job Titles</Label>
            <Textarea aria-label="Target Job Titles"
              value={titles}
              onChange={(e) => setTitles(e.target.value)}
              placeholder="e.g. VP Sales, Head of Revenue, CRO"
              className="text-sm resize-none h-16"
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs font-medium">Target Geographies <span className="font-normal text-muted-foreground">(one per line)</span></Label>
            <Textarea aria-label="Target Geographies"
              value={geos}
              onChange={(e) => setGeos(e.target.value)}
              placeholder={"e.g.\nUnited States\nKentucky, United States\nGermany"}
              className="text-sm resize-none h-20"
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs font-medium">Target Tech Stack</Label>
            <Input aria-label="Target Tech Stack"
              value={tech}
              onChange={(e) => setTech(e.target.value)}
              placeholder="e.g. Salesforce, HubSpot, Outreach"
              className="text-sm"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs font-medium">Company Size Min (employees)</Label>
              <Input aria-label="Company Size Min (employees)"
                value={sizeMin}
                onChange={(e) => setSizeMin(e.target.value)}
                placeholder="e.g. 50"
                type="number"
                className="text-sm"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs font-medium">Company Size Max</Label>
              <Input aria-label="Company Size Max"
                value={sizeMax}
                onChange={(e) => setSizeMax(e.target.value)}
                placeholder="e.g. 500"
                type="number"
                className="text-sm"
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs font-medium text-destructive">
              Anti-patterns (disqualifiers)
            </Label>
            <Textarea aria-label="Anti-patterns (disqualifiers)"
              value={antiPatterns}
              onChange={(e) => setAntiPatterns(e.target.value)}
              placeholder="e.g. Early-stage startups, Government, Non-profit"
              className="text-sm resize-none h-16 border-destructive/30"
            />
          </div>
        </div>

        {!product && pinned.length > 0 && (
          <p className="text-[11px] text-muted-foreground">
            Kept from your edits: {pinned.map((f) => PIN_LABEL[f] ?? f).join(", ")}.{" "}
            <button type="button" className="underline hover:text-foreground" disabled={override.isPending}
              onClick={() => override.mutate({ baseProfileId: icp?.id, releasePins: true })}>
              Let the AI set these again
            </button>
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={handleSave} disabled={override.isPending || (first && empty)} className="gap-1.5">
            {override.isPending ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="size-3.5" />
            )}
            {first || product ? "Save" : "Save Override"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ─── Confidence trend sparkline ─────────────────────────────────────────── */
function ConfidenceTrend({ history }: { history: Array<{ version: number; confidenceScore: number; generatedAt: string }> }) {
  if (!history || history.length < 2) return null;
  const sorted = [...history].sort((a, b) => a.version - b.version);
  const maxScore = Math.max(...sorted.map(h => h.confidenceScore), 1);
  const width = 220;
  const height = 48;
  const pad = 6;
  const innerW = width - pad * 2;
  const innerH = height - pad * 2;
  const pts = sorted.map((h, i) => {
    const x = pad + (i / (sorted.length - 1)) * innerW;
    const y = pad + (1 - h.confidenceScore / maxScore) * innerH;
    return `${x},${y}`;
  });
  const polyline = pts.join(" ");
  const latest = sorted[sorted.length - 1];
  const prev = sorted[sorted.length - 2];
  const delta = latest.confidenceScore - prev.confidenceScore;
  return (
    <div className="flex items-center gap-3 px-4 py-3 rounded-xl border bg-card">
      <div>
        <div className="text-xs text-muted-foreground mb-1">Confidence Trend</div>
        <svg width={width} height={height} className="overflow-visible">
          <polyline points={polyline} fill="none" stroke="#A78BFA" strokeWidth="2" strokeLinejoin="round" />
          {sorted.map((h, i) => {
            const x = pad + (i / (sorted.length - 1)) * innerW;
            const y = pad + (1 - h.confidenceScore / maxScore) * innerH;
            return <circle key={i} cx={x} cy={y} r="3" fill="#A78BFA" />;
          })}
        </svg>
      </div>
      <div className="text-right">
        <div className="text-lg font-bold" style={{ color: chipText(delta >= 0 ? "#34D399" : "#F87171") }}>
          {delta >= 0 ? "+" : ""}{delta}%
        </div>
        <div className="text-xs text-muted-foreground">vs prev version</div>
      </div>
    </div>
  );
}

/* ─── Version diff view ──────────────────────────────────────────────────── */
function VersionDiff({ a, b }: { a: any; b: any }) {
  const fields: Array<{ label: string; key: string; kind: IcpListKind }> = [
    { label: "Industries", key: "targetIndustries", kind: "industry" },
    { label: "Titles", key: "targetTitles", kind: "title" },
    { label: "Geographies", key: "targetGeographies", kind: "geography" },
    { label: "Tech Stack", key: "targetTechStack", kind: "technology" },
    { label: "Anti-Patterns", key: "antiPatterns", kind: "antiPattern" },
  ];
  return (
    <div className="rounded-xl border bg-card overflow-hidden">
      <div className="grid grid-cols-2 divide-x">
        <div className="px-3 py-2 bg-muted/30 text-xs font-semibold text-muted-foreground">v{a.version} (older)</div>
        <div className="px-3 py-2 bg-primary/5 text-xs font-semibold text-primary">v{b.version} (newer)</div>
      </div>
      {fields.map(({ label, key, kind }) => {
        const aItems = listOf(a[key], kind);
        const bItems = listOf(b[key], kind);
        const added = bItems.filter(x => !aItems.includes(x));
        const removed = aItems.filter(x => !bItems.includes(x));
        const unchanged = aItems.filter(x => bItems.includes(x));
        if (aItems.length === 0 && bItems.length === 0) return null;
        return (
          <div key={key} className="border-t">
            <div className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground bg-muted/20">{label}</div>
            <div className="grid grid-cols-2 divide-x">
              <div className="px-3 py-2 text-xs space-y-1">
                {aItems.map((item, i) => (
                  <div key={i} className={removed.includes(item) ? "line-through text-rose-700 dark:text-rose-400" : "text-muted-foreground"}>{item}</div>
                ))}
              </div>
              <div className="px-3 py-2 text-xs space-y-1">
                {unchanged.map((item, i) => <div key={i} className="text-muted-foreground">{item}</div>)}
                {added.map((item, i) => <div key={i} className="text-emerald-700 dark:text-emerald-400 font-medium">+ {item}</div>)}
              </div>
            </div>
          </div>
        );
      })}
      {(a.confidenceScore != null || b.confidenceScore != null) && (
        <div className="border-t grid grid-cols-2 divide-x">
          <div className="px-3 py-2 text-xs text-muted-foreground">Confidence: {a.confidenceScore ?? "—"}%</div>
          <div className="px-3 py-2 text-xs font-medium" style={{ color: chipText((b.confidenceScore ?? 0) >= (a.confidenceScore ?? 0) ? "#34D399" : "#F87171") }}>
            Confidence: {b.confidenceScore ?? "—"}% {(b.confidenceScore ?? 0) > (a.confidenceScore ?? 0) ? "▲" : (b.confidenceScore ?? 0) < (a.confidenceScore ?? 0) ? "▼" : ""}
          </div>
        </div>
      )}
    </div>
  );
}

/* ─── Version history row ────────────────────────────────────────────────── */
function VersionRow({ v, isActive, onRestore, isRestoring }: { v: any; isActive: boolean; onRestore?: () => void; isRestoring?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const rationale = v.rationale ?? v.icpRationale ?? v.aiRationale ?? "";
  const signals = listOf(v.topConversionSignals, "signal");
  const industries = listOf(v.targetIndustries, "industry");

  return (
    <div
      className={`rounded-xl border overflow-hidden ${
        isActive ? "border-primary/30 bg-primary/5" : "border-border bg-card"
      }`}
    >
      <button
        className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-muted/30 transition-colors"
        onClick={() => setExpanded(!expanded)}
      >
        <div
          className={`size-2 rounded-full shrink-0 ${
            isActive ? "bg-emerald-400" : "bg-muted-foreground/30"
          }`}
        />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium">Version {v.version}</span>
            {isActive && (
              <Badge
                variant="outline"
                className="text-[10px] px-1.5 py-0 h-4 border-emerald-500/30 text-emerald-700 dark:text-emerald-400 bg-emerald-500/10"
              >
                Active
              </Badge>
            )}
            {v.confidenceScore != null && !writtenByHand(v) && (
              <ConfidenceBadge score={v.confidenceScore} />
            )}
            {Object.keys(v.manualOverrides ?? {}).length > 0 && (
              <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4">Edited by hand</Badge>
            )}
          </div>
          <div className="text-xs text-muted-foreground mt-0.5">
            {new Date(v.generatedAt).toLocaleDateString([], {
              year: "numeric",
              month: "short",
              day: "numeric",
            })}
            {industries.length > 0 &&
              ` · ${industries.slice(0, 2).join(", ")}${industries.length > 2 ? ` +${industries.length - 2}` : ""}`}
          </div>
        </div>
        {expanded ? (
          <ChevronDown className="size-4 text-muted-foreground shrink-0" />
        ) : (
          <ChevronRight className="size-4 text-muted-foreground shrink-0" />
        )}
      </button>

      {expanded && (
        <div className="px-4 pb-4 pt-0 border-t space-y-3">
          {rationale && (
            <div className="pt-3">
              <div className="text-xs font-medium text-muted-foreground mb-1">AI Rationale</div>
              <p className="text-xs text-muted-foreground leading-relaxed">{rationale}</p>
            </div>
          )}
          {industries.length > 0 && (
            <div>
              <div className="text-xs font-medium text-muted-foreground mb-1.5">Industries</div>
              <TagCloud items={industries} color="#60A5FA" />
            </div>
          )}
          {signals.length > 0 && (
            <div>
              <div className="text-xs font-medium text-muted-foreground mb-1.5">Conversion signals</div>
              <BulletList items={signals} color="#F59E0B" />
            </div>
          )}
          {!isActive && onRestore && (
            <div className="pt-2 border-t">
              <Button
                size="sm"
                variant="outline"
                className="gap-1.5 text-xs bg-violet-500/10 border-violet-500/30 text-violet-600 dark:text-violet-400 hover:bg-violet-500/20"
                onClick={(e) => { e.stopPropagation(); onRestore(); }}
                disabled={isRestoring}
              >
                {isRestoring ? <Loader2 className="size-3 animate-spin" /> : <RotateCcw className="size-3" />}
                Restore this version
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ─── Main page ──────────────────────────────────────────────────────────── */
export default function AREIcpAgent() {
  const utils = trpc.useUtils();
  // Whose customers: the whole workspace's, or one product's (owner, 2027-01-01). In the address, so a link opens it.
  const products = useProductChoices();
  const [productId, setProductId] = useUrlState("product", urlParam.id());
  const row = productId == null ? undefined : products.all.find((p) => p.id === productId);
  const product = row ? { id: row.id, name: row.name, about: plainText(row.valueProposition || row.description).slice(0, 500) } : null;
  const gone = productId != null && products.loaded && !row;
  const whose = { productId };
  const { data: icp, isLoading } = trpc.are.icp.getCurrent.useQuery(whose);
  const { data: history, isLoading: loadingHistory } = trpc.are.icp.getHistory.useQuery(whose);
  const [overrideOpen, setOverrideOpen] = useState(false);
  // Regenerate, override and restore are a manager's on the server (A36).
  const canChange = useWorkspaceRole().isManager;

  const regenerate = trpc.are.icp.regenerate.useMutation({
    onSuccess: () => {
      toast.success("ICP regeneration started — this may take a moment");
      setTimeout(() => invalidateCampaignReads(utils), 5000);
    },
    onError: (e) => toast.error(e.message),
  });
  // One model call over the won and lost deals: said, with the month's AI
  // budget, before it runs (audit 2026-10-20, F8: "Infer").
  const icpBudgets = useSourceBudgets(canChange);
  const askRegenerate = () => confirmAction({
    title: "Run ICP inference now?",
    description: aiCallText(1, icpBudgets.data?.ai, "over up to 200 won and 100 lost deals"),
    confirmLabel: "Run inference",
    destructive: false,
  }, () => regenerate.mutate());
  const [restoringId, setRestoringId] = useState<number | null>(null);
  const [diffPair, setDiffPair] = useState<[any, any] | null>(null);
  const restore = trpc.are.icp.restore.useMutation({
    onSuccess: (_, vars) => {
      toast.success("ICP version restored successfully");
      setRestoringId(null);
      invalidateCampaignReads(utils);
    },
    onError: (e) => { toast.error(e.message); setRestoringId(null); },
  });

  /* parse ICP fields */
  const industries = listOf(icp?.targetIndustries, "industry");
  const titles = listOf(icp?.targetTitles, "title");
  const geos = listOf(icp?.targetGeographies, "geography");
  const techStack = listOf(icp?.targetTechStack, "technology");
  const antiPatterns = listOf(icp?.antiPatterns, "antiPattern");
  // What went with won deals, as the AI scored it (topConversionSignals:
  // [{signal, correlation_score}]). This page used to read buying-trigger
  // and pain-point lists, columns icp_profiles has never had, so both panels
  // were always empty (2026-10-14).
  const signals = icpWeighted(icp?.topConversionSignals, "signal");
  const maxWeight = signals.reduce((m, t) => Math.max(m, t.weight ?? 0), 0) || 1;

  return (
    <Shell title="ICP Agent">
      {/* ── Header ── */}
      <PageHeader
        title={product ? `Who ${product.name} is for` : "ICP Agent"} pageKey="are-icp-agent"
        description={productId == null
          ? "Your Ideal Customer Profile, inferred by the AI from won and lost deals and from how contacted prospects replied, and re-inferred on the schedule set in Revenue Engine settings. Fields you edit by hand are kept."
          : "The customers of this one product, written by your team. Its campaigns look for these people and score everyone against them; the AI doesn't change it."}
      
        icon={<Target className="size-5" />}
      >
        {icp?.confidenceScore != null && !writtenByHand(icp) && (
          <ConfidenceBadge score={icp.confidenceScore} />
        )}
        {/* With no profile yet the two ways to get one are in the middle of the page. */}
        {canChange && icp && (
          <>
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 text-xs"
              onClick={() => setOverrideOpen(true)}
            >
              <Pencil className="size-3.5" /> {product ? "Change" : "Override"}
            </Button>
            {/* A won deal doesn't say which product it was for, so the AI learns the workspace's profile only. */}
            {productId == null && <Button
              size="sm"
              className="gap-1.5 text-xs"
              onClick={askRegenerate}
              disabled={regenerate.isPending}
            >
              {regenerate.isPending ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <RefreshCw className="size-3.5" />
              )}
              {regenerate.isPending ? "Regenerating…" : "Regenerate ICP"}
            </Button>}
          </>
        )}
      </PageHeader>
      {/* A failed load says so instead of showing an empty page (audit X1.6). */}
      <div className="px-4 md:px-6 pt-2 empty:hidden"><FailedLoadsBanner /></div>
      <ResearchSubNav />

      <div className="p-4 md:p-6 space-y-8 max-w-6xl mx-auto">
        {(products.any || productId != null) && (
          <Card>
            <CardContent className="pt-5 flex flex-col sm:flex-row sm:items-center gap-3 text-sm">
              <div className="flex-1 min-w-0">
                <Label htmlFor="icp-product" className="font-medium">Whose customers</Label>
                <div className="text-xs text-muted-foreground">
                  Each product can have a profile of its own. A campaign that sells it goes by that one alone, and by the whole workspace's until there is one.
                </div>
              </div>
              <ProductSelect id="icp-product" value={gone ? null : productId} onChange={(id) => { setDiffPair(null); setProductId(id); }} none="The whole workspace's" className="w-full sm:w-[17rem]" />
            </CardContent>
          </Card>
        )}
        {productId == null && <IcpFallbackCard />}
        {isLoading ? (
          <div className="flex items-center gap-2 text-muted-foreground py-24 justify-center">
            <Loader2 className="size-5 animate-spin" /> Loading ICP profile…
          </div>
        ) : gone ? (
          <EmptyState icon={Target} title="That product is not here any more" description="Choose another above, or the whole workspace's." />
        ) : !icp && productId != null ? (
          <EmptyState
            icon={Target}
            title={`Nobody has said who ${product?.name ?? "this"} is for yet`}
            description={canChange
              ? "Until somebody does, its campaigns look for the people the whole workspace sells to."
              : "A manager writes it here. Until then its campaigns look for the people the whole workspace sells to."}
            action={canChange && product &&
              <Button onClick={() => setOverrideOpen(true)} className="gap-1.5"><Pencil className="size-4" /> Describe {product.name}'s customers</Button>}
          />
        ) : !icp ? (
          <EmptyState
            icon={Target}
            title="Nobody has said who you sell to yet"
            description={canChange
              ? "Write it yourself now. Once you have won and lost deals, the AI learns from them too, and keeps what you wrote."
              : "A manager writes it here. Once there are won and lost deals, the AI learns from them too."}
            action={canChange &&
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button onClick={() => setOverrideOpen(true)} className="gap-1.5">
                  <Pencil className="size-4" /> Describe who you sell to
                </Button>
                <Button variant="outline" onClick={askRegenerate} disabled={regenerate.isPending} className="gap-1.5">
                  {regenerate.isPending ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
                  Learn it from past deals
                </Button>
              </div>
            }
          />
        ) : (
          <>
            {/* ── Confidence + meta stats ── */}
            <section>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {writtenByHand(icp) ? (
                  <StatCard label="Source" value="By hand" hint={product ? "written by your team" : "the AI learns from your deals later"} />
                ) : <StatCard
                  label="Confidence Score"
                  value={`${icp.confidenceScore ?? 0}%`}
                  hint="AI inference quality"
                  tone={
                    (icp.confidenceScore ?? 0) >= 70
                      ? "success"
                      : (icp.confidenceScore ?? 0) >= 40
                      ? "warning"
                      : "danger"
                  }
                />}
                <StatCard label="Version" value={icp.version ?? 1} hint="current profile version" />
                <StatCard label="Industries" value={industries.length} hint="target verticals" />
                <StatCard label="Job Titles" value={titles.length} hint="target personas" />
              </div>
            </section>

            {/* ── AI Rationale ── */}
            {icp.aiRationale && (
              <section>
                <div className="flex items-center gap-2 mb-3">
                  <Brain className="size-4 text-violet-500" />
                  <h2 className="text-sm font-semibold">AI Rationale</h2>
                </div>
                <Card className="bg-muted/30 border-dashed">
                  <CardContent className="pt-4 pb-4">
                    <p className="text-sm text-muted-foreground leading-relaxed">
                      {icp.aiRationale}
                    </p>
                  </CardContent>
                </Card>
              </section>
            )}

            {/* ── Core profile grid ── */}
            <section>
              <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-4">
                Target Profile
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <IcpSection icon={Building2} title="Industries" color="#60A5FA">
                  <TagCloud items={industries} color="#60A5FA" />
                </IcpSection>
                <IcpSection icon={Users} title="Job Titles" color="#A78BFA">
                  <TagCloud items={titles} color="#A78BFA" />
                </IcpSection>
                <IcpSection icon={MapPin} title="Geographies" color="#34D399">
                  <TagCloud items={geos} color="#34D399" />
                </IcpSection>
                <IcpSection icon={Wrench} title="Tech Stack" color="#F59E0B">
                  <TagCloud items={techStack} color="#F59E0B" />
                </IcpSection>
                <IcpSection icon={AlertTriangle} title="Anti-patterns (Disqualifiers)" color="#F87171">
                  <TagCloud items={antiPatterns} color="#F87171" />
                  <p className="mt-3 text-[11px] text-muted-foreground">
                    These lower a prospect's score only in campaigns with no job titles or industries of their own.
                  </p>
                </IcpSection>
                <IcpSection icon={TrendingUp} title="Company Sizing" color="#FB923C">
                  <div className="space-y-3">
                    {icp.targetCompanySizeMin != null && icp.targetCompanySizeMax != null ? (
                      <RangeBar
                        min={icp.targetCompanySizeMin}
                        max={icp.targetCompanySizeMax}
                        absMax={icp.targetCompanySizeMax * 1.5}
                        label="Employees"
                        color="#FB923C"
                      />
                    ) : null}
                    {icp.targetRevenueMin != null && icp.targetRevenueMax != null ? (
                      <RangeBar
                        min={parseFloat(icp.targetRevenueMin)}
                        max={parseFloat(icp.targetRevenueMax)}
                        absMax={parseFloat(icp.targetRevenueMax) * 1.5}
                        label="Revenue ($)"
                        color="#FB923C"
                      />
                    ) : null}
                    {icp.targetCompanySizeMin == null && icp.targetRevenueMin == null && (
                      <div className="text-xs text-muted-foreground italic">Not yet inferred</div>
                    )}
                  </div>
                </IcpSection>
              </div>
            </section>

            {/* ── Conversion signals ── */}
            {signals.length > 0 && (
              <section>
                <div className="flex items-center gap-2 mb-4">
                  <Zap className="size-4 text-amber-500" />
                  <h2 className="text-sm font-semibold">Conversion signals</h2>
                  <span className="text-xs text-muted-foreground">
                    — what went with won deals, as the AI scored it
                  </span>
                </div>
                <Card className="bg-card border">
                  <CardContent className="pt-4 pb-4 space-y-3">
                    {signals.map((t, i) => (
                      <div key={i} className="space-y-1">
                        <div className="flex items-center justify-between text-sm">
                          <span className="font-medium">{t.label}</span>
                          {t.weight != null && (
                            <span className="text-xs text-muted-foreground tabular-nums">{t.weight}</span>
                          )}
                        </div>
                        {t.weight != null && (
                          <div className="h-2 rounded-full bg-muted overflow-hidden">
                            <div
                              className="h-full rounded-full bg-amber-400 transition-all"
                              style={{ width: `${Math.max(0, (t.weight / maxWeight) * 100)}%` }}
                            />
                          </div>
                        )}
                      </div>
                    ))}
                  </CardContent>
                </Card>
              </section>
            )}
          </>
        )}

        {/* ── Version history ── */}
        <section>
          <div className="flex items-center gap-2 mb-4">
            <History className="size-4 text-muted-foreground" />
            <h2 className="text-sm font-semibold">Version History</h2>
            {loadingHistory && (
              <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
            )}
          </div>

          {!history || history.length === 0 ? (
            <div className="text-sm text-muted-foreground italic">No previous versions yet.</div>
          ) : (
            <div className="space-y-4">
              {history.length >= 2 && (
                <ConfidenceTrend
                  history={history.map(h => ({
                    version: h.version,
                    confidenceScore: h.confidenceScore ?? 0,
                    generatedAt: h.generatedAt ? String(h.generatedAt) : "",
                  }))}
                />
              )}
              {history.length >= 2 && (
                <div className="flex items-center gap-2">
                  <button
                    className="text-xs text-violet-600 dark:text-violet-400 hover:text-violet-800 dark:hover:text-violet-300 underline underline-offset-2"
                    onClick={() => {
                      const sorted = [...history].sort((a, b) => b.version - a.version);
                      setDiffPair(diffPair ? null : [sorted[1], sorted[0]]);
                    }}
                  >
                    {diffPair ? "Hide diff view" : "Compare last 2 versions"}
                  </button>
                </div>
              )}
              {diffPair && <VersionDiff a={diffPair[0]} b={diffPair[1]} />}
              <div className="space-y-2">
                {[...history].sort((a, b) => b.version - a.version).map((v) => (
                  <VersionRow
                    key={v.id}
                    v={v}
                    isActive={!!v.isActive}
                    onRestore={canChange ? () => { setRestoringId(v.id); restore.mutate({ id: v.id }); } : undefined}
                    isRestoring={restoringId === v.id}
                  />
                ))}
              </div>
            </div>
          )}
        </section>

        {/* ── How it works ── */}
        {productId == null && <section>
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-4">
            How the ICP Agent Works
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {[
              {
                step: "01",
                title: "Reads your CRM",
                color: "#60A5FA",
                // What inferIcp reads, no more (A73): up to 200 won and 100 lost deals,
                // their accounts and contact titles, and reply rates by segment.
                desc: "The agent reads up to 200 won and 100 lost deals, their companies and the titles of the people on them, and how contacted prospects replied, by segment.",
              },
              {
                step: "02",
                title: "LLM Pattern Extraction",
                color: "#A78BFA",
                desc: "An LLM looks for the patterns in that summary: which industries and sizes win, which titles champion deals, what goes with losses.",
              },
              {
                step: "03",
                title: "Structured ICP Output",
                color: "#34D399",
                desc: "The result is a new version: industries, titles, places, company size, tech signals, anti-patterns and conversion signals, with a confidence score. Fields you set by hand are carried over unchanged.",
              },
            ].map(({ step, title, desc, color }) => (
              <div key={step} className="rounded-xl border bg-card p-4 space-y-2">
                <div className="flex items-center gap-2">
                  <div
                    className="text-[10px] font-bold font-mono px-1.5 py-0.5 rounded"
                    style={chipStyle(color)}
                  >
                    {step}
                  </div>
                  <span className="text-sm font-semibold">{title}</span>
                </div>
                <p className="text-xs text-muted-foreground leading-relaxed">{desc}</p>
              </div>
            ))}
          </div>
        </section>}
      </div>

      {/* ── Override dialog ── */}
      {icp !== undefined && canChange && (productId == null || product) && (
        // Keyed by version (A20): the form is built from the version it opened on,
        // so a new version means a new form, never stale values over it.
        <OverrideDialog key={`${productId ?? "all"}-${icp?.id ?? "first"}`} icp={icp} product={product} open={overrideOpen} onClose={() => setOverrideOpen(false)} />
      )}
    </Shell>
  );
}
