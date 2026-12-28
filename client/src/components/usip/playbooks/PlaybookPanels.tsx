/**
 * One panel per playbook: its questions, who it reaches, and its start button.
 * The server decides who is in and why anyone is out (services/playbooks.ts);
 * nothing here re-works it.
 */
import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";
import { invalidateCampaignReads, invalidatePeopleReads, invalidateSequenceReads, invalidateTaskReads } from "@/lib/entityCache";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { confirmAction, fmtDate } from "@/components/usip/Common";
import { confirmPaidLookup, useSourceBudgets } from "@/components/usip/SpendPreview";
import { useBulkJob } from "@/components/usip/people/SelectionToolbar";
import {
  NEWS_COMPANY_STATUS, NEWS_KINDS, NEWS_KIND_INFO, NEWS_LOOKUP_COMPANIES, NEWS_PEOPLE_PER_COMPANY, NEWS_TOPICS_MAX, NEWS_WITHIN_DAYS,
  canLookAgain, canLookForPeople, statesInWords, suggestedTopics, type NewsCompanyStatus, type NewsKind,
} from "@shared/companyNews";
import { US_STATES } from "@shared/places";
import { HELD_REASONS, MOVED_WITHIN_DAYS, NEW_AUDIENCE_PEOPLE, NEW_AUDIENCE_PER_DAY, OPEN_COUNTS, TASKS_PER_DAY, TASK_COUNTS, type PlaybookKey } from "@shared/playbooks";
import { ARE_GENERATE_MAX_AI_CALLS } from "@shared/spendPreview";
import { Loader2, Newspaper, Search, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Choice, HeldBackList, PeopleList, PlaybookFooter, PreviewBox, peopleN, type PlaybookPanelProps } from "./PlaybookParts";

const atCompany = (title?: string | null, company?: string | null) => [title, company].filter(Boolean).join(" at ");

/** Check a list's addresses in the background; the preview is read again when it is done. */
function useAddressCheck() {
  const utils = trpc.useUtils();
  const [jobId, setJobId] = useState<number | null>(null);
  const people = trpc.prospects.verifyEmailBulk.useMutation({ onSuccess: (r) => { setJobId(r.jobId); void invalidatePeopleReads(utils); }, onError: (e) => toast.error(e.message) });
  const contacts = trpc.emailVerification.verifyBulk.useMutation({ onError: (e) => toast.error(e.message) });
  const job = trpc.prospects.verifyJob.useQuery({ jobId: jobId ?? 0 }, {
    enabled: jobId != null,
    refetchInterval: (q) => { const s = (q.state.data as { status?: string } | undefined)?.status; return s === "queued" || s === "running" ? 3000 : false; },
  });
  useEffect(() => {
    const j = job.data;
    if (!j || jobId == null || j.id !== jobId || j.status === "queued" || j.status === "running") return;
    if (j.status === "done") toast.success(`Checked ${j.done.toLocaleString()} ${j.done === 1 ? "address" : "addresses"}.`);
    else toast.error("The address check stopped before it finished. Try it again.");
    setJobId(null);
    void invalidatePeopleReads(utils);
    void utils.playbooks.invalidate();
  }, [job.data, jobId]); // eslint-disable-line react-hooks/exhaustive-deps
  return { people, contacts, busy: people.isPending || contacts.isPending || jobId != null };
}

function CheckAddressesButton({ ids }: { ids: { prospectIds: number[]; contactIds: number[] } }) {
  const { isManager } = useWorkspaceRole();
  const budgets = useSourceBudgets();
  const check = useAddressCheck();
  const n = ids.prospectIds.length + ids.contactIds.length;
  if (n === 0) return null;
  if (!isManager) return <p className="text-xs text-muted-foreground">A manager can check the {n.toLocaleString()} unchecked {n === 1 ? "address" : "addresses"} here.</p>;
  return (
    <Button variant="outline" size="sm" disabled={check.busy} onClick={() => confirmPaidLookup({
      title: `Check ${n.toLocaleString()} ${n === 1 ? "address" : "addresses"}?`, vendor: "Reoon", count: n, unit: "daily credit",
      allowance: budgets.data?.reoon.allowance ?? null, note: "Anyone whose address comes back valid can then be added.", confirmLabel: "Check addresses",
    }, () => {
      if (ids.prospectIds.length) check.people.mutate({ ids: ids.prospectIds });
      if (ids.contactIds.length) check.contacts.mutate({ contactIds: ids.contactIds });
      toast.info("Checking the addresses in the background. Contacts can take a few minutes; open this playbook again to see them.");
    })}>
      {check.busy ? <Loader2 className="size-4 mr-1.5 animate-spin" /> : <ShieldCheck className="size-4 mr-1.5" />}
      {check.busy ? "Checking…" : `Check ${n.toLocaleString()} ${n === 1 ? "address" : "addresses"}`}
    </Button>
  );
}

/* ── 1. Opened but never replied ── */

const CHANNELS = [
  { value: "best" as const, label: "Call, or LinkedIn if there's no number" },
  { value: "call" as const, label: "Calls only" },
  { value: "linkedin" as const, label: "LinkedIn messages only" },
];

function OpenedPanel({ onStarted, onClose }: PlaybookPanelProps) {
  const utils = trpc.useUtils();
  const { user } = useAuth();
  const [minOpens, setMinOpens] = useState<number>(3);
  const [channel, setChannel] = useState<(typeof CHANNELS)[number]["value"]>("best");
  const [people, setPeople] = useState<number>(25);
  const [perDay, setPerDay] = useState<number>(5);
  const [owner, setOwner] = useState<number | null>(null);
  const team = trpc.team.list.useQuery();
  const preview = trpc.playbooks.previewOpened.useQuery({ minOpens, channel });
  const start = trpc.playbooks.startOpened.useMutation({
    onError: (e) => toast.error(e.message),
    onSuccess: (r) => {
      void invalidateTaskReads(utils);
      onStarted({ message: `${r.created.toLocaleString()} ${r.created === 1 ? "task" : "tasks"} added, due ${fmtDate(`${r.firstDay}T12:00:00`)}${r.lastDay === r.firstDay ? "" : ` to ${fmtDate(`${r.lastDay}T12:00:00`)}`}.`, href: "/v2/tasks", linkLabel: "Open Tasks" });
    },
  });
  const d = preview.data;
  const n = Math.min(people, d?.reachable ?? 0);
  const me = user?.id ?? 0;
  const members = (team.data ?? []).filter((m) => !m.deactivatedAt && !Number(m.invitePending));
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Choice label="Emails opened" value={minOpens} onChange={setMinOpens} options={OPEN_COUNTS.map((c) => ({ value: c as number, label: `${c} or more` }))} />
        <Choice label="Reach them by" value={channel} onChange={setChannel} options={CHANNELS} />
        <Choice label="How many people" value={people} onChange={setPeople} options={TASK_COUNTS.map((c) => ({ value: c as number, label: `Up to ${c}` }))} hint="Most emails opened first" />
        <Choice label="Tasks a day" value={perDay} onChange={setPerDay} options={TASKS_PER_DAY.map((c) => ({ value: c as number, label: `${c} a working day` }))} />
        {members.length > 1 && (
          <Choice label="Give the tasks to" value={owner ?? me} onChange={setOwner} options={members.map((m) => ({ value: m.userId, label: m.userId === me ? `${m.name || m.email} (you)` : m.name || m.email || "Teammate" }))} />
        )}
      </div>
      <PreviewBox loading={preview.isLoading} error={preview.error?.message} onRetry={() => preview.refetch()}>
        {d && <>
          <p className="text-sm"><strong>{peopleN(d.total)}</strong> opened {minOpens} or more and never replied. <strong>{d.reachable.toLocaleString()}</strong> can be given a task.</p>
          <PeopleList people={d.people.map((p) => ({ key: String(p.id), name: p.name, detail: atCompany(p.title, p.company), note: `Opened ${p.opens} · ${p.channel === "call" ? "Call" : "LinkedIn"}` }))} total={d.reachable} empty="Nobody to give a task to with these choices." />
          <HeldBackList heldBack={d.heldBack} />
        </>}
      </PreviewBox>
      <PlaybookFooter onClose={onClose} busy={start.isPending} disabled={!d || n === 0} label={n ? `Add ${n.toLocaleString()} ${n === 1 ? "task" : "tasks"}` : "Add tasks"}
        note="Nothing is sent. The tasks start on your next working day."
        onStart={() => start.mutate({ minOpens, channel, people, perDay, ...(owner && owner !== me ? { ownerUserId: owner } : {}) })} />
    </>
  );
}

/* ── 2. Changed jobs ── */

function MoversPanel({ onStarted, onClose }: PlaybookPanelProps) {
  const utils = trpc.useUtils();
  const budgets = useSourceBudgets();
  const [days, setDays] = useState<number>(90);
  const [name, setName] = useState("Congratulations on the new role");
  const [help, setHelp] = useState("");
  const preview = trpc.playbooks.previewMovers.useQuery({ days });
  const job = useBulkJob();
  // The search ran in the background: show who has an address now.
  useEffect(() => { if (!job.running) void utils.playbooks.previewMovers.invalidate(); }, [job.running]); // eslint-disable-line react-hooks/exhaustive-deps
  const find = trpc.playbooks.findNewAddresses.useMutation({ onError: (e) => toast.error(e.message), onSuccess: (r) => { void invalidatePeopleReads(utils); job.follow(r.jobId, r.total, "Looking for new addresses for"); } });
  const start = trpc.playbooks.startMovers.useMutation({
    onError: (e) => toast.error(e.message),
    onSuccess: (r) => { void invalidateSequenceReads(utils); onStarted({ message: `Draft sequence "${r.name}" made with ${peopleN(r.people)} in it.`, href: `/v2/sequences/${r.sequenceId}`, linkLabel: "Review the sequence" }); },
  });
  const d = preview.data;
  return (
    <>
      <Choice label="Moved in the last" value={days} onChange={setDays} options={MOVED_WITHIN_DAYS.map((c) => ({ value: c as number, label: `${c} days` }))} />
      <PreviewBox loading={preview.isLoading} error={preview.error?.message} onRetry={() => preview.refetch()}>
        {d && <>
          <p className="text-sm"><strong>{peopleN(d.total)}</strong> moved to a new company. <strong>{d.ready.toLocaleString()}</strong> can be added now.</p>
          <PeopleList people={d.people.map((p) => ({ key: String(p.id), name: p.name, detail: `${p.from} → ${p.to}, ${fmtDate(p.movedAt)}`, status: p.status }))} total={d.total} empty="No job changes found in this period. Velocity checks LinkedIn profiles on weekdays." />
          {(d.needsAddress > 0 || d.toCheck.length > 0) && (
            <div className="flex flex-wrap gap-2">
              {d.needsAddress > 0 && (
                <Button variant="outline" size="sm" disabled={find.isPending || job.running} onClick={() => confirmAction({
                  title: `Look for ${d.needsAddress === 1 ? "a new address" : `${d.needsAddress.toLocaleString()} new addresses`}?`,
                  description: "It runs in the background. An address that is plainly their old company's is set aside first, so nothing goes to it.",
                  count: { n: d.needsAddress, one: "person", many: "people" },
                  cost: { kind: "enrichFully", people: d.needsAddress, budgets: budgets.data }, confirmLabel: "Look for addresses", destructive: false,
                }, () => find.mutate({ days }))}>
                  {find.isPending || job.running ? <Loader2 className="size-4 mr-1.5 animate-spin" /> : <Search className="size-4 mr-1.5" />}
                  {job.running ? "Looking…" : `Find ${d.needsAddress.toLocaleString()} new ${d.needsAddress === 1 ? "address" : "addresses"}`}
                </Button>
              )}
              <CheckAddressesButton ids={{ prospectIds: d.toCheck, contactIds: [] }} />
            </div>
          )}
        </>}
      </PreviewBox>
      <div className="space-y-1.5">
        <Label htmlFor="pb-movers-name">Name of the sequence</Label>
        <Input id="pb-movers-name" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="pb-movers-help">What could you help them with? (optional)</Label>
        <Input id="pb-movers-help" value={help} maxLength={200} placeholder="an accessibility check of your website" onChange={(e) => setHelp(e.target.value)} />
        <p className="text-xs text-muted-foreground">It finishes the sentence "I'd be glad to help with…"</p>
      </div>
      <PlaybookFooter onClose={onClose} busy={start.isPending} disabled={!d || d.ready === 0 || name.trim().length < 2} label="Create draft sequence"
        note="Nothing is sent. You review the wording and activate the sequence, and each email then waits for your approval."
        onStart={() => start.mutate({ days, name: name.trim(), ...(help.trim() ? { help: help.trim() } : {}) })} />
    </>
  );
}

/** The sectors and personas to choose an audience from, for the two playbooks that need one. */
function useAudienceChoice() {
  const audiences = trpc.playbooks.audiences.useQuery();
  const [picked, setPicked] = useState("");
  const options = [
    ...(audiences.data?.sectors ?? []).map((s) => ({ value: `s${s.id}`, name: s.name, label: s.status === "draft" ? `${s.name} (draft research)` : `${s.name} (research)` })),
    ...(audiences.data?.personas ?? []).map((p) => ({ value: `p${p.id}`, name: p.name, label: `${p.name} (persona)` })),
  ];
  const id = Number(picked.slice(1));
  const audience: { sectorId?: number; personaId?: number } = picked.startsWith("s") ? { sectorId: id } : { personaId: id };
  return { audiences, options, picked, setPicked, audience };
}

function AudienceChoice({ choice, onPick }: { choice: ReturnType<typeof useAudienceChoice>; onPick: (name: string) => void }) {
  const { audiences, options, picked, setPicked } = choice;
  return (
    <PreviewBox loading={audiences.isLoading} error={audiences.error?.message} onRetry={() => audiences.refetch()}>
      {options.length === 0
        ? <p className="text-sm">There's no audience to choose yet. <Link href="/research" className="underline">Research a sector</Link> or <Link href="/personas" className="underline">add a persona</Link> first.</p>
        : <Choice label="Audience" value={picked} onChange={(v) => { setPicked(v); onPick(options.find((o) => o.value === v)?.name ?? ""); }} options={options} />}
    </PreviewBox>
  );
}

/* ── 3. In the news ── */

const NEWS_TONE: Partial<Record<NewsCompanyStatus, string>> = { ready: "text-emerald-700 dark:text-emerald-400", needs_people: "text-foreground", searching: "text-foreground", found_unsaved: "text-foreground", needs_state: "text-amber-700 dark:text-amber-300" };
const ADDRESS_NOTE = { valid: "valid address", unchecked: "address not checked yet", none: "no address yet" } as const;

function NewsPanel({ onStarted, onClose }: PlaybookPanelProps) {
  const utils = trpc.useUtils();
  const budgets = useSourceBudgets();
  const choice = useAudienceChoice();
  const [topics, setTopics] = useState<string | null>(null);
  const [kinds, setKinds] = useState<NewsKind[]>([...NEWS_KINDS]);
  const [days, setDays] = useState<number>(30);
  const [left, setLeft] = useState<Set<number>>(new Set()); // companies unticked
  const [again, setAgain] = useState<Set<number>>(new Set()); // searched with nobody found, and ticked to be searched again
  const [name, setName] = useState("");
  const [offer, setOffer] = useState("");
  const [showOutside, setShowOutside] = useState(false);
  const [looking, setLooking] = useState<{ done: number; of: number } | null>(null);
  const stop = useRef(false);
  useEffect(() => () => { stop.current = true; }, []);

  const { audience, picked } = choice;
  const about = trpc.playbooks.previewAudience.useQuery(audience, { enabled: !!picked });
  const shownTopics = topics ?? (about.data ? suggestedTopics({ name: about.data.name, industries: about.data.industries }, picked.startsWith("s")) : "");
  const finds = trpc.playbooks.newsCompanies.useQuery({ ...audience, kinds, days }, { enabled: !!picked && kinds.length > 0 });
  // The card behind counts the same finds.
  const refresh = () => Promise.all([utils.playbooks.newsCompanies.invalidate(), utils.playbooks.counts.invalidate()]);
  const search = trpc.playbooks.searchNews.useMutation({
    onError: (e) => toast.error(e.message),
    onSuccess: (r) => {
      void refresh();
      const read = `Read ${r.headlines.toLocaleString()} ${r.headlines === 1 ? "headline" : "headlines"}`;
      if (r.unread.length) toast.warning(`${read}. Some of the news couldn't be read just now: ${r.unread.map((k) => NEWS_KIND_INFO[k].label.toLowerCase()).join(", ")}. Search again in a few minutes for the rest.`);
      if (r.added) toast.success(`${read} and found ${r.added.toLocaleString()} new ${r.added === 1 ? "company" : "companies"}.${r.outside ? ` ${r.outside.toLocaleString()} more ${r.outside === 1 ? "is" : "are"} outside this audience's states, so left out.` : ""}`);
      else if (r.outside) toast.info(`${read}. ${r.outside === 1 ? "The one new company found is" : `All ${r.outside.toLocaleString()} new companies found are`} outside this audience's states, so left out.`);
      else toast.info(r.found ? `${read}. Every company found is on the list already, or was written to about its news.` : `${read}, and none was about a company in this audience. Try other words, or a longer period.`);
    },
  });
  const find = trpc.playbooks.findNewsPeople.useMutation({ onError: (e) => toast.error(e.message) });
  const place = trpc.playbooks.setNewsState.useMutation({
    onError: (e) => toast.error(e.message),
    // It leaves the list as it is chosen, so say where it went.
    onSuccess: (_r, { newsId, state }) => { if (states && !states.includes(state)) toast.info(`${found.find((c) => c.id === newsId)?.company ?? "It"} is in ${state}, outside this audience's states, so it's left out now.`); },
    onSettled: () => refresh(),
  });
  const start = trpc.playbooks.startNews.useMutation({
    onError: (e) => { toast.error(e.message); void refresh(); },
    onSuccess: (r) => { void invalidateCampaignReads(utils); onStarted({ message: `Draft campaign "${r.name}" made with ${peopleN(r.people)} in it. Their emails are being written now, one person at a time.`, href: `/are/campaigns/${r.campaignId}`, linkLabel: "Review the campaign" }); },
  });

  const d = finds.data;
  const states = d?.states ?? null;
  const found = d?.companies ?? [];
  const companies = found.filter((c) => c.status !== "outside");
  const outside = found.filter((c) => c.status === "outside");
  const chosen = companies.filter((c) => !left.has(c.id));
  const ready = chosen.filter((c) => c.status === "ready");
  const people = new Set(ready.flatMap((c) => c.people.map((p) => p.id))).size;
  const unplaced = companies.filter((c) => c.status === "needs_state").length;
  const noTitles = !!about.data && about.data.titles.length === 0;
  const canTick = (c: (typeof companies)[number]) => c.status === "ready" || canLookForPeople(c.status) || canLookAgain(c.status);
  // Everything is in until it's unticked, but a finished search is repeated only when it's ticked.
  const ticked = (c: (typeof companies)[number]) => canTick(c) && (canLookAgain(c.status) ? again.has(c.id) : !left.has(c.id));
  const missing = companies.filter((c) => c.status !== "ready" && ticked(c)).slice(0, NEWS_LOOKUP_COMPANIES);
  const tick = (c: (typeof companies)[number], on: boolean) => (canLookAgain(c.status) ? setAgain : setLeft)((prev) => { const next = new Set(prev); if (on === canLookAgain(c.status)) next.add(c.id); else next.delete(c.id); return next; });

  /** One company after another, so the count moves and closing the window stops it. */
  const lookForPeople = async () => {
    stop.current = false;
    let saved = 0, spent = 0, failed = 0;
    const notes: string[] = [];
    setLooking({ done: 0, of: missing.length });
    for (let i = 0; i < missing.length && !stop.current; i++) {
      try {
        const c = missing[i]!;
        const r = await find.mutateAsync({ ...audience, newsId: c.id, again: canLookAgain(c.status) ? c.searchedAt : null });
        saved += r.saved; spent += r.unitsSpent;
        if (r.note) notes.push(r.note);
        failed = 0;
      } catch {
        // Said by the mutation. Twice in a row is the source refusing, not this company.
        if (++failed >= 2) break;
      }
      setLooking({ done: i + 1, of: missing.length });
    }
    setLooking(null);
    setAgain(new Set());
    void refresh();
    void invalidatePeopleReads(utils);
    const used = spent ? ` It used ${spent.toLocaleString()} ${spent === 1 ? "credit" : "credits"}.` : "";
    if (saved) toast.success(`Found ${peopleN(saved)}.${used}`); else toast.info(`Nobody new was found.${used}`);
    if (notes.length) toast.warning(notes.slice(0, 3).join(" · "));
  };

  const line = (c: (typeof found)[number]) => (
    <li key={c.id} className="px-3 py-2.5 flex items-start gap-3 text-sm">
      <Checkbox className={c.sharesName ? "mt-2" : "mt-0.5"} aria-label={`Include ${c.company}`} disabled={!canTick(c)} checked={ticked(c)} onCheckedChange={(on) => tick(c, !!on)} />
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
            <span className="font-medium break-words min-w-0">{c.company}</span>
            {c.sharesName && (
              <Select value={place.isPending && place.variables?.newsId === c.id ? place.variables.state : c.state ?? ""} disabled={!!looking || place.isPending} onValueChange={(state) => { if (state && state !== c.state) place.mutate({ newsId: c.id, state }); }}>
                <SelectTrigger size="sm" className="w-auto max-w-full text-xs" aria-label={`State ${c.company} is in`}><SelectValue placeholder="Which state?" /></SelectTrigger>
                <SelectContent>{US_STATES.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
              </Select>
            )}
          </div>
          <span className={`text-xs ${NEWS_TONE[c.status] ?? "text-muted-foreground"}`}>{NEWS_COMPANY_STATUS[c.status]}</span>
        </div>
        <a href={c.url} target="_blank" rel="noopener noreferrer" className="block underline underline-offset-2 break-words">{c.headline}<span className="sr-only"> (opens in a new tab)</span></a>
        <div className="text-xs text-muted-foreground">{[NEWS_KIND_INFO[c.kind].label, c.publisher, fmtDate(c.publishedAt)].filter(Boolean).join(", ")}</div>
        {c.people.map((p) => <div key={p.id} className="text-xs">{[p.name, p.title, p.place].filter(Boolean).join(", ")} <span className="text-muted-foreground">({ADDRESS_NOTE[p.address]})</span></div>)}
        {c.heldBack.map((h) => <div key={h.reason} className="text-xs text-muted-foreground">{h.count.toLocaleString()} left out: {HELD_REASONS[h.reason].charAt(0).toLowerCase() + HELD_REASONS[h.reason].slice(1)}</div>)}
      </div>
    </li>
  );

  const most = d?.lookup ? d.lookup.mostPerCompany * missing.length : 0;
  return (
    <>
      <AudienceChoice choice={choice} onPick={(label) => { setTopics(null); setLeft(new Set()); setAgain(new Set()); setShowOutside(false); setName(`${label}: in the news`.slice(0, 200)); }} />
      {picked && noTitles && <p className="text-sm text-destructive">No job titles yet. Add them to this audience first, so the campaign knows who to look for.</p>}
      {picked && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="pb-news-topics">Look for news about</Label>
              <Input id="pb-news-topics" value={shownTopics} maxLength={300} placeholder="credit unions, community banks" onChange={(e) => setTopics(e.target.value)} />
              <p className="text-xs text-muted-foreground">Use the words a headline would. Separate up to {NEWS_TOPICS_MAX} with commas.</p>
            </div>
            <Choice label="From the last" value={days} onChange={setDays} options={NEWS_WITHIN_DAYS.map((c) => ({ value: c as number, label: `${c} days` }))} />
          </div>
          <fieldset className="space-y-1.5">
            <legend className="text-sm font-medium">The company</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {NEWS_KINDS.map((k) => (
                <label key={k} className="flex items-center gap-2 text-sm">
                  <Checkbox checked={kinds.includes(k)} onCheckedChange={(on) => setKinds((prev) => NEWS_KINDS.filter((x) => (x === k ? !!on : prev.includes(x))))} />
                  {NEWS_KIND_INFO[k].label}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="outline" size="sm" disabled={search.isPending || kinds.length === 0 || shownTopics.trim().length < 3 || noTitles} onClick={() => search.mutate({ ...audience, kinds, days, topics: shownTopics.trim() })}>
              {search.isPending ? <Loader2 className="size-4 mr-1.5 animate-spin" /> : <Newspaper className="size-4 mr-1.5" />}
              {search.isPending ? "Reading the news…" : "Search the news"}
            </Button>
            <span className="text-xs text-muted-foreground">Makes {kinds.length} AI {kinds.length === 1 ? "call" : "calls"} and uses no credits.</span>
          </div>
          <PreviewBox loading={finds.isLoading && kinds.length > 0} error={finds.error?.message} onRetry={() => finds.refetch()}>
            {d && companies.length === 0 && <p className="text-sm text-muted-foreground">No companies found yet for this audience and period. Search the news to look for some{outside.length > 0 ? ", or try a longer period" : ""}.</p>}
            {d && companies.length > 0 && <>
              <p className="text-sm"><strong>{companies.length.toLocaleString()}</strong> {companies.length === 1 ? "company" : "companies"} in the news. {people > 0 ? <><strong>{peopleN(people)}</strong> to write to at {ready.length.toLocaleString()} of them.</> : "Nobody to write to there yet."}</p>
              <ul className="rounded-md border divide-y max-h-80 overflow-y-auto" tabIndex={0} aria-label="Companies in the news">
                {companies.map(line)}
              </ul>
              {companies.some((c) => c.sharesName)
                ? <p className="text-xs text-muted-foreground">Many places share a name, so check the state: it's read from the headline and who published it, and people are matched and looked for there.{unplaced > 0 ? ` ${unplaced.toLocaleString()} ${unplaced === 1 ? "has" : "have"} no clear state. Choose ${unplaced === 1 ? "it" : "each one"} to include ${unplaced === 1 ? "it" : "them"}.` : ""}</p>
                : companies.some((c) => canTick(c) && !canLookAgain(c.status)) && <p className="text-xs text-muted-foreground">Untick any that isn't the organization you mean: some share a name.</p>}
              {d.lookup && companies.some((c) => canLookAgain(c.status)) && <p className="text-xs text-muted-foreground">Nobody was found somewhere? Tick it to look there again.</p>}
              {(missing.length > 0 || looking) && (d.lookup || looking ? (
                <div className="flex flex-wrap items-center gap-3">
                  <Button variant="outline" size="sm" disabled={!!looking || place.isPending || !d.lookup} onClick={() => confirmAction({
                    title: `Find people at ${missing.length === 1 ? [missing[0]!.company, missing[0]!.state].filter(Boolean).join(", ") : `${missing.length.toLocaleString()} companies`}?`,
                    description: `Velocity looks for up to ${NEWS_PEOPLE_PER_COMPANY} people in this audience's roles at each, and saves them in People.${missing.some((c) => canLookAgain(c.status)) ? " One you ticked to look at again is searched again." : " Each company is searched once."}`,
                    count: { n: missing.length, one: "company", many: "companies" },
                    cost: most > 0 ? { kind: "paidLookup", vendor: d.lookup!.source, count: missing.length, unit: "credit", perItem: d.lookup!.mostPerCompany, note: d.lookup!.left != null ? `${d.lookup!.left.toLocaleString()} are left now.` : undefined } : { kind: "free" },
                    confirmLabel: "Find people", destructive: false,
                  }, () => void lookForPeople())}>
                    {looking ? <Loader2 className="size-4 mr-1.5 animate-spin" /> : <Search className="size-4 mr-1.5" />}
                    {looking ? `Looking, ${looking.done.toLocaleString()} of ${looking.of.toLocaleString()} done` : `Find people at ${missing.length.toLocaleString()} ${missing.length === 1 ? "company" : "companies"}`}
                  </Button>
                  {!looking && <span className="text-xs text-muted-foreground">{most > 0 ? `Uses at most ${most.toLocaleString()} credits. You confirm first.` : "Uses no credits."}</span>}
                </div>
              ) : <p className="text-xs text-muted-foreground">None of your prospect sources can look for people by company right now. Add someone in <Link href="/v2/people" className="underline">People</Link> with the company's name, and they show here.</p>)}
            </>}
            {states && outside.length > 0 && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <p className="text-xs text-muted-foreground">{outside.length.toLocaleString()} left out: {outside.length === 1 ? "it is" : "they are"} outside {statesInWords(states)}.</p>
                  <Button variant="ghost" size="sm" aria-expanded={showOutside} onClick={() => setShowOutside((v) => !v)}>{showOutside ? "Hide" : "Show"} {outside.length === 1 ? "it" : "them"}</Button>
                </div>
                {showOutside && <>
                  <ul className="rounded-md border divide-y max-h-60 overflow-y-auto" tabIndex={0} aria-label="Left out for their state">{outside.map(line)}</ul>
                  <p className="text-xs text-muted-foreground">Is a state wrong? Change it here. One in a state this audience covers goes back on the list.</p>
                </>}
              </div>
            )}
          </PreviewBox>
        </>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="pb-news-name">Name of the campaign</Label>
        <Input id="pb-news-name" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="pb-news-offer">What are you offering them? (optional)</Label>
        <Textarea id="pb-news-offer" rows={3} value={offer} maxLength={1000} onChange={(e) => setOffer(e.target.value)} />
        <p className="text-xs text-muted-foreground">A sentence or two in your own words. The emails open with the news, then lead to this.</p>
      </div>
      <PlaybookFooter onClose={onClose} busy={start.isPending} disabled={!!looking || place.isPending || people === 0 || name.trim().length < 2} label="Create draft campaign"
        note={`Nothing is sent. You review each email and start the campaign yourself; it sends at most ${NEW_AUDIENCE_PER_DAY} a day, only to valid addresses.`}
        onStart={() => confirmAction({
          title: `Write to ${peopleN(people)} about their news?`,
          description: `Velocity looks up each person now and writes three emails for them to review (up to ${ARE_GENERATE_MAX_AI_CALLS} more AI calls each). Nothing is sent.`,
          count: { n: people, one: "person", many: "people" }, cost: { kind: "areEnrich", people, budgets: budgets.data }, confirmLabel: "Create draft campaign", destructive: false,
        }, () => start.mutate({ ...audience, kinds, days, newsIds: ready.map((c) => c.id), name: name.trim(), ...(offer.trim() ? { offer: offer.trim() } : {}) }))} />
    </>
  );
}

/* ── 4. Launch to a new audience ── */

function AudiencePanel({ onStarted, onClose }: PlaybookPanelProps) {
  const utils = trpc.useUtils();
  const choice = useAudienceChoice();
  const { audience, picked } = choice;
  const [name, setName] = useState("");
  const [offer, setOffer] = useState("");
  const preview = trpc.playbooks.previewAudience.useQuery(audience, { enabled: !!picked });
  const start = trpc.playbooks.startAudience.useMutation({
    onError: (e) => toast.error(e.message),
    onSuccess: (r) => { void invalidateCampaignReads(utils); onStarted({ message: `Draft campaign "${r.name}" made.`, href: r.campaignId ? `/are/campaigns/${r.campaignId}` : "/are/campaigns", linkLabel: "Review the campaign" }); },
  });
  const d = preview.data;
  const row = (label: string, xs: string[]) => xs.length > 0 && <div><span className="font-medium">{label}:</span> {xs.slice(0, 12).join(", ")}{xs.length > 12 ? ` and ${xs.length - 12} more` : ""}</div>;
  return (
    <>
      <AudienceChoice choice={choice} onPick={(label) => setName(`${label}: first test`.slice(0, 200))} />
      {picked && (
        <PreviewBox loading={preview.isLoading} error={preview.error?.message} onRetry={() => preview.refetch()}>
          {d && (
            <div className="rounded-md border p-3 space-y-1.5 text-sm">
              {d.titles.length ? row("Job titles", d.titles) : <div className="text-destructive">No job titles yet. Add them to this audience first, so the campaign knows who to look for.</div>}
              {row("Industries", d.industries)}
              {row("Places", d.places)}
              {(d.employeeMin != null || d.employeeMax != null) && <div><span className="font-medium">Size:</span> {d.employeeMin ?? 1} to {d.employeeMax ?? "any number of"} employees</div>}
              {row("Never", d.exclude)}
              {d.status === "draft" && <div className="text-amber-700 dark:text-amber-300">This research is still a draft. The campaign uses its targeting now, and its wording once you mark it Researched.</div>}
            </div>
          )}
        </PreviewBox>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="pb-aud-name">Name of the campaign</Label>
        <Input id="pb-aud-name" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="pb-aud-offer">What are you offering them? (optional)</Label>
        <Textarea id="pb-aud-offer" rows={3} value={offer} maxLength={1000} onChange={(e) => setOffer(e.target.value)} />
        <p className="text-xs text-muted-foreground">A sentence or two in your own words. The emails are written from it.</p>
      </div>
      <PlaybookFooter onClose={onClose} busy={start.isPending} disabled={!d || d.titles.length === 0 || name.trim().length < 2} label="Create draft campaign"
        note={`Nothing starts yet. Once you start it, the campaign looks for up to ${NEW_AUDIENCE_PEOPLE} people, which can use lookups, and sends at most ${NEW_AUDIENCE_PER_DAY} emails a day after you approve them.`}
        onStart={() => start.mutate({ ...audience, name: name.trim(), ...(offer.trim() ? { offer: offer.trim() } : {}) })} />
    </>
  );
}

/* ── 5. After an event ── */

function EventPanel({ onStarted, onClose }: PlaybookPanelProps) {
  const utils = trpc.useUtils();
  const sources = trpc.playbooks.eventSources.useQuery();
  const [picked, setPicked] = useState("");
  const [event, setEvent] = useState("");
  const [met, setMet] = useState<"yes" | "no">("yes");
  const [offer, setOffer] = useState("");
  const options = [
    ...(sources.data?.lists ?? []).map((l) => ({ value: `l${l.id}`, label: `List: ${l.name}` })),
    ...(sources.data?.imports ?? []).map((i) => ({ value: `i${i.id}`, label: `Import: ${i.name}, ${fmtDate(i.at)}` })),
  ];
  const source = { kind: picked.startsWith("l") ? "list" as const : "import" as const, id: Number(picked.slice(1)) };
  const preview = trpc.playbooks.previewEvent.useQuery(source, { enabled: !!picked });
  const start = trpc.playbooks.startEvent.useMutation({
    onError: (e) => toast.error(e.message),
    onSuccess: (r) => { void invalidateSequenceReads(utils); onStarted({ message: `Draft sequence "${r.name}" made with ${peopleN(r.people)} in it.`, href: `/v2/sequences/${r.sequenceId}`, linkLabel: "Review the sequence" }); },
  });
  const d = preview.data;
  return (
    <>
      <PreviewBox loading={sources.isLoading} error={sources.error?.message} onRetry={() => sources.refetch()}>
        {options.length > 0 && <Choice label="The people" value={picked} onChange={setPicked} options={options} />}
        <p className="text-sm text-muted-foreground">{options.length ? "Not here yet?" : "There's no list yet."} <Link href="/v2/data-enrichment?tab=import-contacts" className="underline">Import the file</Link>, then come back and choose it.</p>
      </PreviewBox>
      {picked && (
        <PreviewBox loading={preview.isLoading} error={preview.error?.message} onRetry={() => preview.refetch()}>
          {d && <>
            <p className="text-sm"><strong>{peopleN(d.total)}</strong> in {d.name}. <strong>{d.ready.toLocaleString()}</strong> can be added now.</p>
            {d.alreadyKnown > 0 && <p className="text-xs text-muted-foreground">{d.alreadyKnown.toLocaleString()} more {d.alreadyKnown === 1 ? "row was" : "rows were"} already in Velocity when the file was imported, so {d.alreadyKnown === 1 ? "it isn't" : "they aren't"} counted here. To include them, put them on a list with the others and choose the list.</p>}
            <PeopleList people={d.people.map((p) => ({ key: p.key, name: p.name, detail: atCompany(p.title, p.company) || p.email || "", status: p.status }))} total={d.total} empty="Nobody is on this list." />
            <HeldBackList heldBack={d.heldBack} />
            <CheckAddressesButton ids={d.toCheck} />
          </>}
        </PreviewBox>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="pb-event-name">Name of the event</Label>
          <Input id="pb-event-name" value={event} maxLength={120} placeholder="the Spring Grants Conference" onChange={(e) => setEvent(e.target.value)} />
        </div>
        <Choice label="Did you meet them there?" value={met} onChange={setMet} options={[{ value: "yes", label: "Yes, we met" }, { value: "no", label: "No, we both attended" }]} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="pb-event-offer">What do you want to follow up about? (optional)</Label>
        <Input id="pb-event-offer" value={offer} maxLength={200} placeholder="making your grant forms easier to fill in" onChange={(e) => setOffer(e.target.value)} />
        <p className="text-xs text-muted-foreground">It finishes the sentence "I wanted to follow up about…"</p>
      </div>
      <PlaybookFooter onClose={onClose} busy={start.isPending} disabled={!d || d.ready === 0 || event.trim().length < 2} label="Create draft sequence"
        note="Nothing is sent. You review the wording and activate the sequence, and each email then waits for your approval."
        onStart={() => start.mutate({ source, name: `After ${event.trim()}`.slice(0, 200), event: event.trim(), met: met === "yes", ...(offer.trim() ? { offer: offer.trim() } : {}) })} />
    </>
  );
}

/* ── 6. After a meeting or proposal ── */

const DUE_KIND: Record<string, string> = { meeting: "Meeting in the last two days", proposal: "Proposal with no answer", quiet: "Open deal gone quiet" };

function FollowUpsPanel({ onStarted, onClose }: PlaybookPanelProps) {
  const utils = trpc.useUtils();
  const preview = trpc.playbooks.previewFollowUps.useQuery();
  const start = trpc.playbooks.startFollowUps.useMutation({
    onError: (e) => toast.error(e.message),
    onSuccess: (r) => {
      void utils.relationshipHealth.getFollowUpSettings.invalidate();
      onStarted({ message: r.due ? `Follow-up drafts are on. ${r.due.toLocaleString()} ${r.due === 1 ? "is" : "are"} due now. Velocity writes them hourly, a few at a time.` : "Follow-up drafts are on. The first is written when one comes due.", href: "/v2/workflows", linkLabel: "See the setting" });
    },
  });
  const d = preview.data;
  const on = d?.mode === "approval" || d?.mode === "auto";
  return (
    <>
      <ul className="text-sm space-y-1 list-disc pl-5">
        <li>A thank-you within two days of a completed meeting</li>
        <li>A nudge when a proposal has had no answer for 5 days, up to 30</li>
        <li>A check-in when an open deal has been quiet for 21 days</li>
      </ul>
      <PreviewBox loading={preview.isLoading} error={preview.error?.message} onRetry={() => preview.refetch()}>
        {d && <>
          <p className="text-sm">{d.mode === "auto" ? "Follow-ups are on, and set to send by themselves." : on ? "Follow-up drafts are already on, waiting for your approval each time." : d.due.length ? <><strong>{peopleN(d.due.length)}</strong> {d.due.length === 1 ? "is" : "are"} due a follow-up now.</> : "Nobody is due a follow-up now. Turned on, it watches for the next one."}</p>
          {d.due.length > 0 && <PeopleList people={d.due.map((c) => ({ key: c.key, name: c.name || c.email, detail: c.label, note: DUE_KIND[c.kind] }))} total={d.due.length} empty="" />}
          {!on && !d.canTurnOn && <p className="text-sm text-muted-foreground">An admin turns this on for the whole workspace. Ask one to open this playbook.</p>}
          {on && <p className="text-sm">Change it under Follow-up Autopilot in <Link href="/v2/workflows" className="underline">the Autonomy Center</Link>.</p>}
        </>}
      </PreviewBox>
      <PlaybookFooter onClose={onClose} busy={start.isPending} disabled={!d || on || !d.canTurnOn} label="Turn on follow-up drafts"
        note="This is for the whole workspace. Every draft goes to the meeting's or deal's owner to approve; nothing is sent without that."
        onStart={() => start.mutate()} />
    </>
  );
}

export const PLAYBOOK_PANELS: Record<PlaybookKey, (p: PlaybookPanelProps) => React.JSX.Element> = {
  opened_no_reply: OpenedPanel,
  changed_jobs: MoversPanel,
  in_the_news: NewsPanel,
  new_audience: AudiencePanel,
  after_event: EventPanel,
  after_meeting: FollowUpsPanel,
};
