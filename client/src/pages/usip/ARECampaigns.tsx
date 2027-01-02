/**
 * ARE Campaigns — list and create autonomous prospecting campaigns
 */
import { Shell, useAccentColor } from "@/components/usip/Shell";
import { accentText } from "@/lib/accentFill";
import { SendingStatusBar } from "@/components/usip/SendingStatusBar";
import { ProductSelect } from "@/components/usip/ProductSelect";
import { ProductFilterGroup } from "@/components/usip/ProductSwitch";
import { CampaignProductDialog } from "@/components/usip/are/CampaignProductDialog";
import { useProductView } from "@/hooks/useProductView";
import { OutreachExplainer } from "@/components/usip/OutreachExplainer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { RichTextEditor } from "@/components/usip/RichTextEditor";
import { Checkbox } from "@/components/ui/checkbox";
import { trpc } from "@/lib/trpc";
import {
  Archive,
  ArchiveRestore,
  Copy,
  ArrowLeft,
  ArrowRight,
  Bot,
  CheckCircle2,
  Loader2,
  Pause,
  Package,
  Play,
  Plus,
  Radar,
  Rocket,
  Target,
  Trash2,
  X,
  Zap,
  Megaphone,
  MoreHorizontal,
  Activity,
  Sparkles,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ARE_SOURCE_IDS, ARE_DEFAULT_SOURCES, DISCOVERY_OFF_NOTE } from "@shared/areSources";
import { startRefusal, type StartRefusal } from "@shared/startRefusal";
import { ONE_SOURCE_NOTE, offeredSources, sourceTicked, toggledOffered, useSingleSource, useSourceNames } from "@/lib/sourceNames";
import { isSendableChannel } from "@shared/areSequenceSteps";

import { Link, useLocation } from "wouter";
import { toast } from "sonner";
import { confirmAction } from "@/components/usip/Common";
import { askLaunchOnUtc } from "@/components/usip/are/launchTimezone";
import { useCampaignSwitch } from "@/components/usip/are/activateConfirm";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { ROLE_RANK, rankOf } from "@shared/roleRank";
import { APPROVE_THRESHOLD_START, approveThresholdSummary } from "@shared/areApproveThreshold";
import { EMPLOYEE_BANDS, employeeRangeOf, personaToTargeting, wizardDefaults, type EmployeeBand } from "./areCampaignsModel";
import { AreSubNav } from "@/components/usip/are/AreSubNav";
import { areAutonomyLabel, areStatusLabel, areCampaignIsCompleted, ARE_COMPLETED_HINT } from "@shared/areCampaignLabels";
import { inLineParts } from "@shared/campaignInLine";
import { isSampleCampaign } from "@shared/sampleCampaign";
import { invalidateCampaignReads } from "@/lib/entityCache";
import { pressable } from "@/lib/pressable";
import { useIsMobile } from "@/hooks/useMobile";
import {
  ChoiceRows, FilterGroup, FilterRail, LIST_ACTIONS_TD, LIST_ACTIONS_TH, LIST_BODY, LIST_ROW, LIST_SECTION, LIST_TD, LIST_TH,
  ListEmpty, ListHead, ListLoading, ListPage, ListPageHeader, ListPager, ListTable, ListToolbar, ListViews,
} from "@/components/usip/ListKit";
import { RecordCards } from "@/components/usip/RecordCards";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

const WIZARD_CHANNELS = ["email", "linkedin", "sms", "voice"] as const;
// Channel names as members read them (not the stored key, CSS-capitalised).
const CHANNEL_LABEL: Record<(typeof WIZARD_CHANNELS)[number], string> = { email: "Email", linkedin: "LinkedIn", sms: "SMS", voice: "Phone" };

const CAMPAIGN_PAGE = 50;

/**
 * The status filter on the list (layout step 5): are.campaigns.list takes one
 * status. "Completed" lists campaigns whose every prospect has finished with
 * no step waiting (@shared/areCampaignLabels areCampaignIsCompleted), whatever
 * their status, since nothing sets the status itself.
 */
type CampaignStatusFilter = "" | "draft" | "active" | "paused" | "completed";
const CAMPAIGN_STATUS_CHOICES = [["", "Any status"], ["active", "Active"], ["paused", "Paused"], ["draft", "Draft"], ["completed", "Completed"]] as const;

const STATUS_COLOR: Record<string, string> = {
  draft: "#94A3B8",
  active: "#34D399",
  paused: "#F59E0B",
  completed: "#60A5FA",
};

// EMPLOYEE_BANDS: areCampaignsModel.ts, beside the persona mapping that reads them (A62).

/** Persona picker for the wizard step 2 — applies a saved/preset persona's
 *  targeting fields onto the form in one click. */
function PersonaApplyPicker({ onApply }: { onApply: (p: any) => void }) {
  const { data: saved = [] } = trpc.personas.list.useQuery();
  const { data: presets = [] } = trpc.personas.listPresets.useQuery();
  const [value, setValue] = useState<string>("");
  const apply = (v: string) => {
    setValue(v);
    if (v.startsWith("saved:")) {
      const id = Number(v.slice(6));
      const p = saved.find((x: any) => x.id === id);
      if (p) onApply(p);
    } else if (v.startsWith("preset:")) {
      const key = v.slice(7);
      const p = presets.find((x: any) => x.key === key);
      if (p) onApply(p);
    }
  };
  if (saved.length === 0 && presets.length === 0) return null;
  return (
    <div>
      <Label className="text-xs text-muted-foreground mb-1.5 block">Apply persona (optional)</Label>
      <Select value={value} onValueChange={apply}>
        <SelectTrigger className="text-sm"><SelectValue placeholder="Choose a persona to auto-fill targeting…" /></SelectTrigger>
        <SelectContent>
          {saved.length > 0 && (
            <>
              <div className="px-2 py-1 text-[10px] uppercase text-muted-foreground">Your personas</div>
              {saved.map((p: any) => (
                <SelectItem key={"s" + p.id} value={`saved:${p.id}`}>{p.name}</SelectItem>
              ))}
            </>
          )}
          {presets.length > 0 && (
            <>
              <div className="px-2 py-1 text-[10px] uppercase text-muted-foreground">Presets</div>
              {presets.map((p: any) => (
                <SelectItem key={"p" + p.key} value={`preset:${p.key}`}>{p.name}</SelectItem>
              ))}
            </>
          )}
        </SelectContent>
      </Select>
    </div>
  );
}

/** Chip-style multi-value text input used by the wizard targeting step. */
function TagInput({
  values,
  onChange,
  placeholder,
}: {
  values: string[];
  onChange: (v: string[]) => void;
  placeholder?: string;
}) {
  const [input, setInput] = useState("");
  const add = () => {
    const v = input.trim();
    if (v && !values.includes(v)) onChange([...values, v]);
    setInput("");
  };
  return (
    <div className="space-y-1.5">
      {values.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {values.map((v) => (
            <Badge key={v} variant="secondary" className="gap-1 pl-2 pr-1 py-0.5 text-xs">
              {v}
              <button
                onClick={() => onChange(values.filter((x) => x !== v))}
                className="hover:bg-muted-foreground/20 rounded p-0.5"
                title="Remove"
                type="button"
              >
                <X className="size-2.5" />
              </button>
            </Badge>
          ))}
        </div>
      )}
      <div className="flex gap-1">
        <Input aria-label={placeholder}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              add();
            }
          }}
          placeholder={placeholder}
          className="text-sm h-8"
        />
        <Button aria-label="Add" type="button" size="sm" variant="outline" onClick={add} disabled={!input.trim()}>
          <Plus className="size-3" />
        </Button>
      </div>
    </div>
  );
}

export default function ARECampaigns() {
  const [, navigate] = useLocation();
  const utils = trpc.useUtils();
  // A page at a time, with the count (audit 2026-10-20, A62): the list showed
  // the newest 50 and nothing said there were more.
  const [listPage, setListPage] = useState(1);
  // Archived campaigns (F15) have their own view; the list shows the rest.
  const [showArchived, setShowArchived] = useState(false);
  // Layout step 5 (2026-12-06): the list template's filter column and views.
  const accent = useAccentColor();
  const phone = useIsMobile();
  const [hideFilters, setHideFilters] = useState(false);
  const [filtersSheet, setFiltersSheet] = useState(false);
  const [statusFilter, setStatusFilter] = useState<CampaignStatusFilter>("");
  const [statusOpen, setStatusOpen] = useState(true);
  // Which product's campaigns (owner, 2027-01-01): offered where there are products to choose from.
  const productView = useProductView();
  const products = productView.products;
  const productFilter = productView.productId;
  const [productOpen, setProductOpen] = useState(true);
  const filters = { archived: showArchived, ...(statusFilter ? { status: statusFilter } : {}), ...(productFilter != null ? { productId: productFilter } : {}) };
  const filterCount = (statusFilter ? 1 : 0) + (productFilter != null ? 1 : 0);
  const clearFilters = () => { setStatusFilter(""); if (productFilter != null) productView.set(null); };
  useEffect(() => setListPage(1), [showArchived, statusFilter, productFilter]);
  const { data: campaigns, isLoading, isPlaceholderData } = trpc.are.campaigns.list.useQuery(
    { limit: CAMPAIGN_PAGE, offset: (listPage - 1) * CAMPAIGN_PAGE, ...filters },
    { placeholderData: (prev) => prev },
  );
  const { data: campaignCount } = trpc.are.campaigns.count.useQuery(filters);
  const listPages = Math.max(1, Math.ceil((campaignCount?.total ?? 0) / CAMPAIGN_PAGE));
  // Who each would write to if it ran: read after the list, which doesn't wait for it.
  const inLineIds = showArchived ? [] : (campaigns ?? []).filter((c) => !isSampleCampaign(c.name)).map((c) => c.id);
  const { data: inLineRows } = trpc.are.campaigns.inLine.useQuery({ ids: inLineIds }, { enabled: inLineIds.length > 0, placeholderData: (prev) => prev });
  const inLineOf = new Map((inLineRows ?? []).map((r) => [r.id, inLineParts(r)]));
  // ?new=1 (the hub's New Campaign, A76) opens the wizard, once.
  const [showCreate, setShowCreate] = useState(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("new") === "1");
  // &product=ID (a product's own page) starts it on that product, that once.
  const startProduct = useRef(typeof window === "undefined" ? null : Number(new URLSearchParams(window.location.search).get("product")) || null);
  useEffect(() => {
    if (showCreate && new URLSearchParams(window.location.search).get("new") === "1") navigate("/are/campaigns", { replace: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ARE Settings → "Default Scraper Sources" is the workspace default for new
  // campaigns. This read is the thing that makes that description true — and it
  // was itself dead until 2026-07-29: it called `trpc.admin.getSettings`, and
  // there is no `admin` router (it mounts as `settings`). tRPC builds paths at
  // runtime, so it compiled, 404'd, and silently fell through to the hardcoded
  // list — exactly the state the comment claimed to have fixed.
  // Same procedure ARESettings.tsx reads and invalidates on save, so changing
  // the default there is reflected here rather than in a second opinion.
  const wsSettingsQ = trpc.settings.getAreSettings.useQuery();
  const wsSettings = wsSettingsQ.data;
  // Still loading, or failed: the wizard starts on the most manual values and
  // says so (audit 2026-10-20, A17).
  const defaultsMissing = !wsSettings;
  const defaultsFailed = !wsSettings && !!wsSettingsQ.error;
  // What this person calls each prospect source ("Source N"); the boxes and the review use it.
  const sourceNames = useSourceNames();
  const singleSource = useSingleSource(showCreate);
  const defaultSources = useMemo(() => {
    const saved = ((wsSettings as any)?.areScraperSources ?? null) as Record<string, boolean> | null;
    if (!saved) return [...ARE_DEFAULT_SOURCES];
    // ARE_DEFAULT_SOURCES, not every source: "on" in the workspace mask means a
    // source MAY run, and a source that bills its previews still has to be ticked.
    const picked = ARE_DEFAULT_SOURCES.filter((id) => saved[id] ?? true);
    // An all-off workspace default would silently create campaigns that can
    // never source anything; treat that as "unset" instead.
    return picked.length > 0 ? picked : [...ARE_DEFAULT_SOURCES];
  }, [wsSettings]);

  /**
   * The REST of the ARE Settings "defaults for new campaigns" block. Sources
   * above were wired on 2026-07-29; their five siblings were not, and the
   * settings page states plainly that "New campaigns will inherit this autonomy
   * mode", "will have these channels pre-selected" and "inherit this sequence
   * structure". None of that was true — the wizard hardcoded its own values and
   * never read any of them, so the whole block was write-only: saved, echoed
   * back on the settings page, and applied nowhere.
   *
   * The autonomy one mattered most. The column defaults to `batch_approval` and
   * the wizard hardcoded `"full"`, so a workspace that deliberately chose
   * review_release still got new campaigns created FULLY AUTONOMOUS. A safety
   * setting that silently inverts is worse than no setting.
   *
   * The fallbacks were the values the wizard used to hardcode — Full Auto at a
   * 60 threshold — so a slow or failed settings read made a campaign that
   * approved and sent on its own. They are the most manual ones now
   * (areCampaignsModel.wizardDefaults; A16, A17).
   */
  const wsDefaults = useMemo(() => wizardDefaults(wsSettings), [wsSettings]);

  const [step, setStep] = useState(1);
  const TOTAL_STEPS = 4;
  const blankForm = () => ({
    name: "",
    description: "",
    autonomyMode: wsDefaults.autonomyMode,
    goalType: "reply" as "meeting_booked" | "reply" | "opportunity_created",
    targetProspectCount: 100,
    dailySendCap: wsDefaults.dailySendCap,
    autoApproveThreshold: wsDefaults.autoApproveThreshold,
    prospectSources: [...defaultSources] as string[],
    channelsEnabled: { ...wsDefaults.channelsEnabled },
    // Per-campaign targeting (stored as icpOverrides on save)
    targetTitles: [] as string[],
    targetIndustries: [] as string[],
    targetGeographies: [] as string[],
    employeeBand: "any" as EmployeeBand,
    keywords: [] as string[],
    // From an applied persona (A62): its id, and its size when no band fits it.
    personaId: null as number | null,
    /** What it sells; its blanks come from that product's own customers. */
    productId: startProduct.current ?? productView.startOn,
    personaEmployeeMin: null as number | null,
    personaEmployeeMax: null as number | null,
  });
  const [form, setForm] = useState(blankForm);
  // AI targeting generation — describe the audience, AI fills the filters.
  const [aiAudience, setAiAudience] = useState("");
  const genTargeting = trpc.are.campaigns.generateTargeting.useMutation({
    onSuccess: (t) => {
      setForm((f) => ({
        ...f,
        targetTitles: t.targetTitles.length ? t.targetTitles : f.targetTitles,
        targetIndustries: t.targetIndustries.length ? t.targetIndustries : f.targetIndustries,
        targetGeographies: t.targetGeographies.length ? t.targetGeographies : f.targetGeographies,
        keywords: t.keywords.length ? t.keywords : f.keywords,
      }));
      toast.success("AI filled your targeting — review and tweak below.");
    },
    onError: (e) => toast.error(e.message),
  });

  // Reset wizard whenever the dialog reopens.
  useEffect(() => {
    if (showCreate) {
      setStep(1);
      setForm(blankForm());
      setRefused(null);
    } else startProduct.current = null;
  }, [showCreate]);
  // Defaults that arrive after the wizard opened are applied while the person
  // has not reached the step that shows them (A17); after that their choices stand.
  useEffect(() => {
    if (!showCreate || !wsSettings || step >= 3) return;
    setForm((f) => ({
      ...f,
      autonomyMode: wsDefaults.autonomyMode,
      dailySendCap: wsDefaults.dailySendCap,
      autoApproveThreshold: wsDefaults.autoApproveThreshold,
      prospectSources: [...defaultSources],
      channelsEnabled: { ...wsDefaults.channelsEnabled },
    }));
  }, [wsSettings]); // eslint-disable-line react-hooks/exhaustive-deps

  // A first launch on the UTC default asks first (A31); a yes sends it again with confirmTimezone.
  const retryCreate = useRef<((v: any) => void) | null>(null);
  // Why the last Launch was refused, and where "Save as draft and …" goes next.
  const [refused, setRefused] = useState<StartRefusal | null>(null);
  const goNext = useRef<string | null>(null);
  useEffect(() => setRefused(null), [step]);
  const create = trpc.are.campaigns.create.useMutation({
    onSuccess: (data) => {
      toast.success(
        // Every 3 minutes, inside the send window (A73): the copy said every
        // 10 minutes and round the clock.
        data.launched
          ? "Campaign launched. The engine runs it now and then every 3 minutes; email goes out only inside your send window."
          : goNext.current
            ? "Campaign saved as draft. Activate it from Campaigns once this is done."
            : "Campaign saved as draft. Activate it whenever you're ready.",
      );
      invalidateCampaignReads(utils);
      setShowCreate(false);
      navigate(goNext.current ?? `/are/campaigns/${data.id}`);
    },
    onError: (e, vars) => {
      if (askLaunchOnUtc(e.message, () => retryCreate.current?.({ ...vars, confirmTimezone: true }))) return;
      // What is missing stays in the box, with the way to put it right.
      const why = startRefusal(e.message);
      setRefused(why);
      if (!why) toast.error(e.message);
    },
  });
  retryCreate.current = create.mutate;

  // The same confirm as the campaign page (A52): Activate starts real sending.
  const campaignSwitch = useCampaignSwitch();
  // Delete is an admin's since F15 (archive is the everyday way out); the server refuses anyone else.
  const { current: currentWs } = useWorkspace();
  const canDelete = rankOf(currentWs?.role ?? "rep") >= ROLE_RANK.admin;

  // Archive, unarchive and clone (F15). Archive pauses an active campaign.
  const archive = trpc.are.campaigns.archive.useMutation({
    onSuccess: (r) => {
      toast.success(r.paused ? "Campaign paused and archived. Nothing more is sent from it; Unarchive brings it back." : "Campaign archived. Unarchive brings it back.");
      invalidateCampaignReads(utils);
    },
    onError: (e) => toast.error(e.message),
  });
  const unarchive = trpc.are.campaigns.unarchive.useMutation({
    onSuccess: () => {
      toast.success("Campaign unarchived. It is back in the list, as it was; activate it when you are ready.");
      invalidateCampaignReads(utils);
    },
    onError: (e) => toast.error(e.message),
  });
  const clone = trpc.are.campaigns.clone.useMutation({
    onSuccess: (r) => {
      toast.success(`"${r.name}" created as a draft. Nothing runs until you activate it.`);
      invalidateCampaignReads(utils);
      navigate(`/are/campaigns/${r.id}`);
    },
    onError: (e) => toast.error(e.message),
  });

  const deleteCampaign = trpc.are.campaigns.delete.useMutation({
    onSuccess: (r) => {
      toast.success(`Campaign deleted. ${r.stepsStopped} unsent step${r.stepsStopped === 1 ? "" : "s"} stopped; ${r.peopleReleased} ${r.peopleReleased === 1 ? "person is" : "people are"} free to join another campaign.`);
      invalidateCampaignReads(utils);
    },
    onError: (e) => toast.error(e.message),
  });

  const toggleSource = (id: string) => {
    setForm((f) => ({ ...f, prospectSources: toggledOffered(f.prospectSources, id, singleSource) }));
  };

  // Build the create payload — folds the wizard's targeting fields into
  // icpOverrides (where the engine's discovery phase reads them).
  const submitCampaign = (launch: boolean, next: string | null = null) => {
    goNext.current = next;
    const icpOverrides = {
      targetTitles: form.targetTitles,
      targetIndustries: form.targetIndustries,
      targetGeographies: form.targetGeographies,
      ...employeeRangeOf(form.employeeBand, form.personaEmployeeMin, form.personaEmployeeMax),
      keywords: form.keywords,
    };
    create.mutate({
      name: form.name,
      description: form.description || undefined,
      autonomyMode: form.autonomyMode,
      goalType: form.goalType,
      targetProspectCount: form.targetProspectCount,
      dailySendCap: form.dailySendCap,
      // Only Full Auto has a threshold (A16): a Batch campaign stores none, so
      // switching it to Full Auto later does not start approving at a number
      // nobody chose for it.
      autoApproveThreshold: form.autonomyMode === "full" ? form.autoApproveThreshold : null,
      prospectSources: form.prospectSources,
      channelsEnabled: form.channelsEnabled,
      // The wizard has no field for these two, so they come straight from the
      // workspace defaults. Without them the settings page's "New campaigns
      // inherit this sequence structure" was simply false — the server's own
      // zod default won every time.
      sequenceTemplate: wsDefaults.sequenceTemplate,
      signalToOpportunityEnabled: wsDefaults.signalToOpportunityEnabled,
      icpOverrides,
      // The persona the targeting came from, so its research reaches the writers.
      ...(form.personaId != null ? { personaId: form.personaId } : {}),
      productId: form.productId,
      launch,
    });
  };

  type CampaignRow = NonNullable<typeof campaigns>[number];
  // Whose "What it sells" is being changed, from its menu (owner, 2027-01-02).
  const [selling, setSelling] = useState<CampaignRow | null>(null);
  const campaignName = (c: CampaignRow, width = "") => (
    <span className="flex min-w-0 items-center gap-2">
      <span className="size-2.5 rounded-full shrink-0" style={{ backgroundColor: STATUS_COLOR[c.status] ?? "#94A3B8" }} />
      <Link href={`/are/campaigns/${c.id}`} onClick={(e) => e.stopPropagation()} title={c.name}
        className={`font-medium text-foreground underline-offset-2 hover:underline ${width ? `truncate ${width}` : "min-w-0 break-words"}`}>{c.name}</Link>
    </span>
  );
  const campaignBadges = (c: CampaignRow) => (
    <>
      <Badge variant="outline" className="text-[10px]">{areStatusLabel(c.status)}</Badge>
      {products.nameOf(c.productId) && <Badge variant="outline" data-campaign-product className="text-[10px]" title="What this campaign sells">{products.nameOf(c.productId)}</Badge>}
      {/* Every prospect finished, nothing waiting: what the Completed filter lists (@shared/areCampaignLabels). */}
      {c.status !== "completed" && areCampaignIsCompleted(c) && (
        <Badge variant="outline" data-campaign-completed className="text-[10px]" style={{ borderColor: STATUS_COLOR.completed, color: accentText(STATUS_COLOR.completed) }} title={ARE_COMPLETED_HINT}>Completed</Badge>
      )}
      <Badge variant="secondary" className="text-[10px]">{areAutonomyLabel(c.autonomyMode)}</Badge>
    </>
  );
  // Which to start, or what an active one is doing: who is next, and who waits for what.
  const campaignInLine = (c: CampaignRow) => {
    const l = inLineOf.get(c.id);
    if (!l) return null;
    const link = "underline-offset-2 hover:underline";
    return (
      <span data-in-line className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground tabular-nums">
        <span className={l.total ? "font-medium text-foreground" : undefined} title="People who get their next message, or their first, while the campaign runs">{l.line}</span>
        {l.toApprove && <><span aria-hidden>·</span><Link href={`/are/campaigns/${c.id}#lists`} className={link} onClick={(e) => e.stopPropagation()} title="People waiting for somebody's approval">{l.toApprove}</Link></>}
        {l.held && <><span aria-hidden>·</span><Link href={`/are/campaigns/${c.id}?hold=1#lists`} className={link} onClick={(e) => e.stopPropagation()} title="Their address is not marked valid, so their email waits">{l.held}</Link></>}
      </span>
    );
  };
  // A campaign's own actions: the table's last column and a phone card's footer.
  // The one used most is a button; the rest are in the menu (2027-01-01).
  const campaignActions = (c: CampaignRow) => (
    <>
      {c.archivedAt ? (
        <Button size="sm" variant="ghost" className="gap-1 text-xs" disabled={unarchive.isPending} onClick={() => unarchive.mutate({ id: c.id })}>
          <ArchiveRestore className="size-3" /> Unarchive
        </Button>
      ) : c.status === "active" ? (
        <Button size="sm" variant="ghost" className="text-amber-700 dark:text-amber-400 hover:text-amber-800 dark:hover:text-amber-300 gap-1 text-xs"
          onClick={() => campaignSwitch.pause(c.id)}>
          <Pause className="size-3" /> Pause
        </Button>
      ) : c.status === "paused" || c.status === "draft" ? (
        <Button size="sm" variant="ghost" className="text-emerald-700 dark:text-emerald-400 hover:text-emerald-800 dark:hover:text-emerald-300 gap-1 text-xs"
          disabled={campaignSwitch.isPending}
          onClick={() => campaignSwitch.start(c)}>
          <Play className="size-3" /> Activate
        </Button>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button aria-label={`Actions for ${c.name}`} variant="ghost" size="icon-sm"><MoreHorizontal className="size-4" /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => navigate(`/are/campaigns/${c.id}`)}><ArrowRight className="size-4 mr-2" /> Open</DropdownMenuItem>
          {!c.archivedAt && <DropdownMenuItem title="Choose the product or service this campaign is about" onClick={() => setSelling(c)}><Package className="size-4 mr-2" /> What it sells</DropdownMenuItem>}
          <DropdownMenuItem disabled={clone.isPending} title="Copy this campaign's setup into a new draft" onClick={() => clone.mutate({ id: c.id })}>
            <Copy className="size-4 mr-2" /> Clone
          </DropdownMenuItem>
          {!c.archivedAt && (
            <DropdownMenuItem disabled={archive.isPending} onClick={() => confirmAction({
              title: `Archive "${c.name}"?`,
              description: c.status === "active"
                ? "It is paused and leaves the list: nothing more is sent from it. Its people, steps and replies are kept, and Unarchive brings it back."
                : "It leaves the list. Its people, steps and replies are kept, and Unarchive brings it back.",
              confirmLabel: "Archive",
              destructive: false,
            }, () => archive.mutate({ id: c.id }))}>
              <Archive className="size-4 mr-2" /> Archive
            </DropdownMenuItem>
          )}
          {canDelete && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-destructive focus:text-destructive" disabled={deleteCampaign.isPending} onClick={() => confirmAction({
                title: `Delete "${c.name}"?`,
                description: "The campaign is deleted and its unsent steps are stopped. The people still in it are taken out, so they can be added to another campaign; what was already sent to them stays in their history. This cannot be undone.",
                confirmLabel: "Delete",
              }, () => { deleteCampaign.mutate({ id: c.id }); })}>
                <Trash2 className="size-4 mr-2" /> Delete
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );

  return (
    <Shell title="Campaigns" byProduct>
      {selling && <CampaignProductDialog key={selling.id} campaign={selling} onClose={() => setSelling(null)} />}
      <ListPage accent={accent}>
        <ListPageHeader
          icon={Megaphone}
          title="Campaigns"
          accent={accent}
          pageKey="are-campaigns"
          purpose="Create and manage autonomous outbound campaigns that source, score, and sequence prospects. The AI handles enrichment, copywriting, and send scheduling end-to-end."
        >
          <Button size="sm" onClick={() => setShowCreate(true)} className="h-7 gap-1.5">
            <Plus className="size-3.5" /> New Campaign
          </Button>
        </ListPageHeader>
        <AreSubNav />
        {/* What is holding sends right now, if anything (audit 2026-10-20, U1). */}
        <SendingStatusBar surface="are" />
        {/* Which is which: sequences vs campaigns vs a campaign's sequences (owner ask 2026-09-04). */}
        <div className="shrink-0 px-4 py-3"><OutreachExplainer current="campaigns" /></div>
        {/* Archived campaigns (F15) have their own view. */}
        <ListViews
          label="Which campaigns"
          accent={accent}
          value={showArchived ? "archived" : "campaigns"}
          onChange={(v) => setShowArchived(v === "archived")}
          views={[
            { id: "campaigns", label: "Campaigns", hint: "Every campaign that is not archived", count: showArchived ? undefined : campaignCount?.total },
            { id: "archived", label: "Archived", hint: "Campaigns put away without deleting them", count: showArchived ? campaignCount?.total : undefined },
          ]}
        />

        <div className="flex flex-1 min-h-0">
          {(phone || !hideFilters) && (
            <FilterRail open={filtersSheet} onOpenChange={setFiltersSheet} activeCount={filterCount} onClearAll={clearFilters}>
              <FilterGroup id="status" label="Status" icon={Activity} count={statusFilter ? 1 : 0} open={statusOpen} onToggle={() => setStatusOpen((o) => !o)}>
                <ChoiceRows value={statusFilter} options={CAMPAIGN_STATUS_CHOICES} onChange={setStatusFilter} />
              </FilterGroup>
              <ProductFilterGroup open={productOpen} onToggle={() => setProductOpen((o) => !o)} />
            </FilterRail>
          )}

          <section className={LIST_SECTION}>
            <ListToolbar
              phone={phone}
              filtersHidden={hideFilters}
              onFilters={() => (phone ? setFiltersSheet(true) : setHideFilters((v) => !v))}
              activeCount={filterCount}
            />
            <div className={LIST_BODY}>
              {isLoading ? (
                <ListLoading />
              ) : !campaigns || campaigns.length === 0 ? (
                filterCount > 0 ? (
                  <ListEmpty icon={Megaphone} title="No campaigns match this filter" body={productFilter != null ? "Try another product, or another status." : "Try another status."}>
                    <Button variant="outline" size="sm" className="mt-3" onClick={clearFilters}>Clear filter</Button>
                  </ListEmpty>
                ) : showArchived ? (
                  <ListEmpty icon={Archive} title="No archived campaigns" body="Archive one from its row or its page to put it away without deleting it." />
                ) : (
                  <ListEmpty icon={Bot} title="No campaigns yet" body="Create your first autonomous prospecting campaign.">
                    <Button onClick={() => setShowCreate(true)} size="sm" className="mt-3 gap-1.5">
                      <Plus className="size-4" /> Create Campaign
                    </Button>
                  </ListEmpty>
                )
              ) : phone ? (
                // One card per campaign on a phone, with the row's own actions (2027-01-01).
                <RecordCards
                  label="Campaigns"
                  rows={campaigns}
                  rowKey={(c) => c.id}
                  busy={isPlaceholderData}
                  primary={(c) => (
                    <div className="space-y-1">
                      {campaignName(c)}
                      <div className="flex flex-wrap items-center gap-1">{campaignBadges(c)}</div>
                      {campaignInLine(c)}
                    </div>
                  )}
                  fields={[
                    { key: "people", label: "People", render: (c) => `${c.prospectsDiscovered.toLocaleString()} found · ${c.prospectsEnriched.toLocaleString()} enriched · ${c.prospectsContacted.toLocaleString()} contacted` },
                    { key: "answers", label: "Answers", render: (c) => `${c.prospectsReplied.toLocaleString()} replied · ${c.meetingsBooked.toLocaleString()} meeting${c.meetingsBooked === 1 ? "" : "s"}` },
                  ]}
                  footer={campaignActions}
                  onOpen={(c) => navigate(`/are/campaigns/${c.id}`)}
                />
              ) : (
                <ListTable busy={isPlaceholderData}>
                  <ListHead>
                    <th className={`${LIST_TH} pl-3 min-w-[230px]`}>Campaign</th>
                    <th className={`${LIST_TH} text-right`}>Discovered</th>
                    <th className={`${LIST_TH} text-right`}>Enriched</th>
                    <th className={`${LIST_TH} text-right`}>Contacted</th>
                    <th className={`${LIST_TH} text-right`}>Replied</th>
                    <th className={`${LIST_TH} text-right`}>Meetings</th>
                    <th className={LIST_ACTIONS_TH}>Actions</th>
                  </ListHead>
                  <tbody>
                    {campaigns.map((c) => (
                      <tr key={c.id} className={LIST_ROW} {...pressable(() => navigate(`/are/campaigns/${c.id}`), { row: true })}>
                        <td className="px-3 py-1.5">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            {campaignName(c, "max-w-[260px]")}
                            {campaignBadges(c)}
                          </div>
                          {campaignInLine(c) && <div className="mt-0.5 pl-[18px]">{campaignInLine(c)}</div>}
                        </td>
                        <td className={`${LIST_TD} text-right tabular-nums`}>{c.prospectsDiscovered}</td>
                        <td className={`${LIST_TD} text-right tabular-nums`}>{c.prospectsEnriched}</td>
                        <td className={`${LIST_TD} text-right tabular-nums`}>{c.prospectsContacted}</td>
                        <td className={`${LIST_TD} text-right tabular-nums`}>{c.prospectsReplied}</td>
                        <td className={`${LIST_TD} text-right tabular-nums`}>{c.meetingsBooked}</td>
                        <td className={LIST_ACTIONS_TD} onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center justify-end gap-1">{campaignActions(c)}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </ListTable>
              )}
            </div>
            <ListPager page={listPage} totalPages={listPages} perPage={CAMPAIGN_PAGE} shown={campaigns?.length ?? 0} total={campaignCount?.total ?? 0} onPage={setListPage} />
          </section>
        </div>
      </ListPage>

      {/* Create Campaign — multi-step wizard */}
      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="max-w-[calc(100%-2rem)] sm:max-w-xl max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Bot className="size-4 text-primary" />
              New Autonomous Campaign
            </DialogTitle>
            {/* Step progress */}
            <div className="flex items-center gap-2 pt-2">
              {[
                { n: 1, label: "Basics" },
                { n: 2, label: "Targeting" },
                { n: 3, label: "Sourcing" },
                { n: 4, label: "Review" },
              ].map((s, i) => (
                <div key={s.n} className="flex items-center gap-2 flex-1">
                  <div
                    className={`size-6 rounded-full flex items-center justify-center text-[11px] font-semibold ${
                      step === s.n
                        ? "bg-primary text-primary-foreground"
                        : step > s.n
                          ? "bg-emerald-500 text-white"
                          : "bg-muted text-muted-foreground"
                    }`}
                  >
                    {step > s.n ? <CheckCircle2 className="size-3.5" /> : s.n}
                  </div>
                  <span
                    className={`text-[11px] ${step === s.n ? "font-medium text-foreground" : "text-muted-foreground"}`}
                  >
                    {s.label}
                  </span>
                  {i < 3 && <div className="flex-1 h-px bg-border" />}
                </div>
              ))}
            </div>
          </DialogHeader>

          {/* ── Step 1: Basics ───────────────────────────────────────── */}
          {step === 1 && (
            <div className="space-y-4 py-2">
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">Campaign Name *</Label>
                <Input aria-label="Campaign Name"
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  placeholder="e.g. Q2 SaaS RevOps VPs"
                  autoFocus
                />
              </div>
              {products.any && (
                <div>
                  <Label htmlFor="campaign-product" className="text-xs text-muted-foreground mb-1.5 block">What is it selling?</Label>
                  <ProductSelect id="campaign-product" value={form.productId} onChange={(productId) => setForm((f) => ({ ...f, productId }))} none="Nothing in particular" className="text-sm" />
                  <p className="mt-1 text-[11px] text-muted-foreground">It looks for that product's customers unless you fill in Targeting, and its emails are about that product alone.</p>
                </div>
              )}
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">What this campaign offers</Label>
                <RichTextEditor
                  value={form.description}
                  onChange={(html) => setForm((f) => ({ ...f, description: html }))}
                  placeholder="e.g. Accessibility audits of bank websites: we test against WCAG 2.1 AA and hand over a ranked list of fixes."
                  minHeight="60px"
                  maxHeight="160px"
                  compact
                />
              </div>
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">Primary Goal</Label>
                <Select
                  value={form.goalType}
                  onValueChange={(v) => setForm((f) => ({ ...f, goalType: v as typeof form.goalType }))}
                >
                  <SelectTrigger className="text-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="reply">Get a reply</SelectItem>
                    <SelectItem value="meeting_booked">Book a meeting</SelectItem>
                    <SelectItem value="opportunity_created">Create an opportunity</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}

          {/* ── Step 2: Targeting filters ────────────────────────────── */}
          {step === 2 && (
            <div className="space-y-4 py-2">
              {/* AI targeting — describe the audience, AI fills the filters (hands-off setup) */}
              <div className="rounded-lg border border-primary/30 bg-primary/5 p-3 space-y-2">
                <Label className="text-xs font-medium flex items-center gap-1.5">
                  <Sparkles className="size-3.5 text-primary" /> Describe your ideal audience — AI fills the targeting
                </Label>
                <div className="flex gap-2">
                  <Input aria-label="Describe your ideal audience — AI fills the targeting"
                    value={aiAudience}
                    onChange={(e) => setAiAudience(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter" && aiAudience.trim() && !genTargeting.isPending) { e.preventDefault(); genTargeting.mutate({ description: aiAudience.trim() }); } }}
                    placeholder="e.g. Nonprofit executive directors at grant-making foundations in the US"
                    className="text-sm"
                  />
                  <Button
                    type="button" size="sm" className="gap-1.5 shrink-0"
                    disabled={!aiAudience.trim() || genTargeting.isPending}
                    onClick={() => genTargeting.mutate({ description: aiAudience.trim() })}
                  >
                    {genTargeting.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
                    Generate
                  </Button>
                </div>
                <p className="text-[11px] text-muted-foreground">AI turns your description into titles, industries, geographies, and keywords below — then edit anything.</p>
              </div>
              <div className="rounded-md bg-muted/40 px-3 py-2 text-[11px] text-muted-foreground flex items-start gap-2">
                <Target className="size-3.5 mt-0.5 flex-shrink-0" />
                <span>
                  These filters drive the engine's discovery queries (which prospects to scrape) and feed
                  the per-prospect AI enrichment context. Add as many values per field as you like — comma or Enter to add.
                  {form.productId != null && ` Leave them all empty to look for the people ${products.nameOf(form.productId) ?? "the product"} is for.`}
                </span>
              </div>
              <PersonaApplyPicker
                onApply={(p) => setForm((f) => ({ ...f, ...personaToTargeting(p) }))}
              />
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">Job Titles</Label>
                <TagInput
                  values={form.targetTitles}
                  onChange={(v) => setForm((f) => ({ ...f, targetTitles: v }))}
                  placeholder="e.g. VP Revenue Operations"
                />
              </div>
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">Industries</Label>
                <TagInput
                  values={form.targetIndustries}
                  onChange={(v) => setForm((f) => ({ ...f, targetIndustries: v }))}
                  placeholder="e.g. SaaS, Fintech"
                />
              </div>
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">Geographies</Label>
                <TagInput
                  values={form.targetGeographies}
                  onChange={(v) => setForm((f) => ({ ...f, targetGeographies: v }))}
                  placeholder="e.g. United States, London"
                />
              </div>
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">Company Size (employees)</Label>
                <Select
                  value={form.employeeBand}
                  onValueChange={(v) => setForm((f) => ({ ...f, employeeBand: v as typeof form.employeeBand }))}
                >
                  <SelectTrigger className="text-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {EMPLOYEE_BANDS.map((b) => (
                      <SelectItem key={b.value} value={b.value}>{b.label}</SelectItem>
                    ))}
                    {form.employeeBand === "persona" && (
                      <SelectItem value="persona">The persona's size: {form.personaEmployeeMin ?? "any"}–{form.personaEmployeeMax ?? "any"}</SelectItem>
                    )}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">Keywords (intent / trigger signals)</Label>
                <TagInput
                  values={form.keywords}
                  onChange={(v) => setForm((f) => ({ ...f, keywords: v }))}
                  placeholder="e.g. forecast accuracy, pipeline visibility"
                />
              </div>
            </div>
          )}

          {/* ── Step 3: Sourcing + Autonomy ──────────────────────────── */}
          {step === 3 && (
            <div className="space-y-4 py-2">
              <div>
                <Label className="text-xs text-muted-foreground mb-2 block">Where to find prospects</Label>
                <div className="grid grid-cols-2 gap-2">
                  {offeredSources(sourceNames, singleSource).map((s) => (
                    <label key={s.id} className="flex items-center gap-2 cursor-pointer">
                      <Checkbox
                        checked={sourceTicked(form.prospectSources, s.id, singleSource)}
                        onCheckedChange={() => toggleSource(s.id)}
                      />
                      <span className="text-xs text-foreground">{s.label}</span>
                    </label>
                  ))}
                </div>
                {singleSource && <p className="mt-2 text-[11px] text-muted-foreground">{ONE_SOURCE_NOTE}</p>}
                {form.prospectSources.length === 0 && (
                  <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">{DISCOVERY_OFF_NOTE}</p>
                )}
              </div>
              <div>
                <Label className="text-xs text-muted-foreground mb-1.5 block">Autonomy</Label>
                <Select
                  value={form.autonomyMode}
                  onValueChange={(v) => setForm((f) => ({ ...f, autonomyMode: v as typeof form.autonomyMode }))}
                >
                  <SelectTrigger className="text-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="full">Full Auto — engine approves, sequences, and sends end-to-end</SelectItem>
                    <SelectItem value="batch_approval">Batch Approval — you approve batches of enriched prospects</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-[11px] text-muted-foreground mt-1">
                  Full Auto approves and sends with nobody reviewing, but only once an auto-approve threshold is set.
                  Either way, sending happens only inside the workspace's send window.
                </p>
                {defaultsMissing && (
                  <p className="text-[11px] text-amber-700 dark:text-amber-300 mt-1">
                    {defaultsFailed
                      ? "Your Revenue Engine settings didn't load, so this campaign starts on Batch approval with no auto-approve threshold. Check Revenue Engine settings, or choose here."
                      : "Your Revenue Engine settings haven't loaded yet, so this starts on Batch approval with no auto-approve threshold."}
                  </p>
                )}
              </div>
              {/* The threshold is Full Auto's only (A16), and unset means off. */}
              {form.autonomyMode === "full" && (
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <Label className="text-xs text-muted-foreground block">
                    Auto-approve threshold: <span className="font-semibold text-foreground">{form.autoApproveThreshold ?? "Off"}</span>
                  </Label>
                  <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-[10px]"
                    onClick={() => setForm((f) => ({ ...f, autoApproveThreshold: f.autoApproveThreshold === null ? APPROVE_THRESHOLD_START : null }))}>
                    {form.autoApproveThreshold === null ? "Enable" : "Turn off"}
                  </Button>
                </div>
                {form.autoApproveThreshold !== null && (
                  <input aria-label="Auto-approve threshold"
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={form.autoApproveThreshold}
                    onChange={(e) => setForm((f) => ({ ...f, autoApproveThreshold: parseInt(e.target.value) }))}
                    className="w-full"
                  />
                )}
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  {approveThresholdSummary(form.autoApproveThreshold)}.
                </p>
              </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-xs text-muted-foreground mb-1.5 block">Target prospects</Label>
                  <Input aria-label="Target prospects"
                    type="number"
                    value={form.targetProspectCount}
                    onChange={(e) => setForm((f) => ({ ...f, targetProspectCount: parseInt(e.target.value) || 100 }))}
                  />
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground mb-1.5 block" title="This campaign's own cap. The Daily Send Cap in Revenue Engine settings also limits every campaign together.">Daily send cap (this campaign)</Label>
                  <Input aria-label="Daily send cap"
                    type="number"
                    value={form.dailySendCap}
                    onChange={(e) => setForm((f) => ({ ...f, dailySendCap: parseInt(e.target.value) || 50 }))}
                  />
                </div>
              </div>
              <div>
                <Label className="text-xs text-muted-foreground mb-2 block">Channels</Label>
                <div className="flex gap-4">
                  {/* A "coming" tag used to sit on every non-email channel,
                      which mislabelled LinkedIn — wired and sending since
                      2026-08-15 — and promised SMS and voice were on the way
                      when no provider exists for either. Then they sat here
                      greyed "(unavailable)", ticks that could never be ticked
                      (and "Sms", from CSS capitalising the key): only the
                      channels the engine sends are offered now, and the line
                      below says why there are no others (rough-edges review,
                      2026-12-09). A stored sms:true still reads off. */}
                  {WIZARD_CHANNELS.filter((ch) => isSendableChannel(ch)).map((ch) => (
                    <label key={ch} className="flex items-center gap-1.5 cursor-pointer">
                      <Checkbox
                        checked={form.channelsEnabled[ch] && isSendableChannel(ch)}
                        disabled={!isSendableChannel(ch)}
                        onCheckedChange={(v) => setForm((f) => ({ ...f, channelsEnabled: { ...f.channelsEnabled, [ch]: !!v } }))}
                      />
                      <span className="text-xs text-foreground">{CHANNEL_LABEL[ch]}</span>
                    </label>
                  ))}
                </div>
                <p className="text-[11px] text-muted-foreground mt-1">
                  The engine sends email and LinkedIn. SMS and phone cannot be sent — no gateway is connected and outbound calling is not available.
                </p>
              </div>
            </div>
          )}

          {/* ── Step 4: Review + Launch ──────────────────────────────── */}
          {step === 4 && (
            <div className="space-y-3 py-2 text-sm">
              <div className="rounded-xl border bg-card p-3 space-y-2">
                <div className="flex items-center gap-2 font-semibold">
                  <Rocket className="size-4 text-primary" />
                  {form.name || <span className="text-muted-foreground italic">Untitled</span>}
                </div>
                <dl className="text-xs space-y-1 [&>div]:flex [&>div]:gap-2 [&_dt]:w-32 [&_dt]:text-muted-foreground [&_dd]:flex-1">
                  {form.productId != null && <div><dt>Sells</dt><dd>{products.nameOf(form.productId)}</dd></div>}
                  <div><dt>Goal</dt><dd className="capitalize">{form.goalType.replace(/_/g, " ")}</dd></div>
                  <div><dt>Autonomy</dt><dd>{areAutonomyLabel(form.autonomyMode)}</dd></div>
                  <div><dt>Titles</dt><dd>{form.targetTitles.join(", ") || <span className="text-muted-foreground italic">—</span>}</dd></div>
                  <div><dt>Industries</dt><dd>{form.targetIndustries.join(", ") || <span className="text-muted-foreground italic">—</span>}</dd></div>
                  <div><dt>Places</dt><dd>{form.targetGeographies.join(", ") || <span className="text-muted-foreground italic">—</span>}</dd></div>
                  {form.targetTitles.length + form.targetIndustries.length + form.targetGeographies.length + form.keywords.length === 0 && form.employeeBand === "any" && (
                    <div><dt>Looks for</dt><dd>{form.productId != null ? `The people ${products.nameOf(form.productId)} is for (the ICP page)` : "Whoever your workspace sells to (the ICP page)"}, as nothing is filled in under Targeting</dd></div>
                  )}
                  <div><dt>Company size</dt><dd>{form.employeeBand === "persona" ? `${form.personaEmployeeMin ?? "any"}–${form.personaEmployeeMax ?? "any"} (from the persona)` : EMPLOYEE_BANDS.find((b) => b.value === form.employeeBand)?.label}</dd></div>
                  <div><dt>Keywords</dt><dd>{form.keywords.join(", ") || <span className="text-muted-foreground italic">—</span>}</dd></div>
                  <div><dt>Sources</dt><dd>{offeredSources(sourceNames, singleSource).filter((s) => sourceTicked(form.prospectSources, s.id, singleSource)).map((s) => s.label).join(", ") || <span className="text-muted-foreground italic">none, so discovery is off</span>}</dd></div>
                  <div><dt>Target / Daily cap</dt><dd>{form.targetProspectCount} prospects · {form.dailySendCap}/day for this campaign, within the workspace's Revenue Engine cap</dd></div>
                  <div><dt>Auto-approve</dt><dd>{form.autonomyMode === "full" ? approveThresholdSummary(form.autoApproveThreshold) : "None: you approve every prospect"}</dd></div>
                </dl>
              </div>
              <div className="rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-900 flex items-start gap-2">
                <Zap className="size-3.5 mt-0.5 flex-shrink-0" />
                <span>
                  <strong>Launch</strong> activates the campaign now. The engine runs it within seconds
                  and then every 3 minutes until you pause or complete it — finding prospects, enriching
                  them, writing each person's sequence and enrolling them. Email is sent only inside your
                  workspace's send window, up to the daily cap, and nothing is sent while outbound is
                  paused for the workspace.
                  {form.autonomyMode !== "full" || form.autoApproveThreshold === null
                    ? " Nobody is approved for sending until you approve them."
                    : ` Prospects scoring ${form.autoApproveThreshold} or more are approved and sent with no review.`}
                </span>
              </div>
              {refused && (
                <div role="alert" data-start-refused className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 space-y-2 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                  <p><strong>It can't start yet.</strong> {refused.why}</p>
                  {refused.fixes.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {refused.fixes.map((f) => (
                        <Button key={f.label} size="sm" variant="outline" className="h-7 text-xs" disabled={create.isPending}
                          onClick={() => ("step" in f ? setStep(f.step) : submitCampaign(false, f.href))}>
                          {"step" in f ? f.label : `Save as draft and ${f.label}`}
                        </Button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <DialogFooter className="gap-2">
            {step > 1 && (
              <Button variant="ghost" onClick={() => setStep((s) => s - 1)} className="gap-1.5">
                <ArrowLeft className="size-3.5" /> Back
              </Button>
            )}
            <div className="flex-1" />
            <Button variant="ghost" onClick={() => setShowCreate(false)}>Cancel</Button>
            {step < TOTAL_STEPS ? (
              <Button
                onClick={() => setStep((s) => s + 1)}
                disabled={step === 1 && !form.name.trim()}
                className="gap-1.5"
              >
                Next <ArrowRight className="size-3.5" />
              </Button>
            ) : (
              <>
                <Button
                  variant="outline"
                  onClick={() => submitCampaign(false)}
                  disabled={create.isPending || !form.name.trim()}
                  title="Save as a draft you can review and launch later"
                >
                  Save as draft
                </Button>
                <Button
                  onClick={() => submitCampaign(true)}
                  disabled={create.isPending || !form.name.trim()}
                  className="gap-2"
                >
                  {create.isPending ? <Loader2 className="size-4 animate-spin" /> : <Rocket className="size-4" />}
                  Launch
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Shell>
  );
}
