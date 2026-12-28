/**
 * One panel per playbook: its questions, who it reaches, and its start button.
 * The server decides who is in and why anyone is out (services/playbooks.ts);
 * nothing here re-works it.
 */
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";
import { invalidateCampaignReads, invalidatePeopleReads, invalidateSequenceReads, invalidateTaskReads } from "@/lib/entityCache";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { confirmAction, fmtDate } from "@/components/usip/Common";
import { confirmPaidLookup, useSourceBudgets } from "@/components/usip/SpendPreview";
import { useBulkJob } from "@/components/usip/people/SelectionToolbar";
import { MOVED_WITHIN_DAYS, NEW_AUDIENCE_PEOPLE, NEW_AUDIENCE_PER_DAY, OPEN_COUNTS, TASKS_PER_DAY, TASK_COUNTS, type PlaybookKey } from "@shared/playbooks";
import { Loader2, Search, ShieldCheck } from "lucide-react";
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

/* ── 3. Launch to a new audience ── */

function AudiencePanel({ onStarted, onClose }: PlaybookPanelProps) {
  const utils = trpc.useUtils();
  const audiences = trpc.playbooks.audiences.useQuery();
  const [picked, setPicked] = useState("");
  const [name, setName] = useState("");
  const [offer, setOffer] = useState("");
  const options = [
    ...(audiences.data?.sectors ?? []).map((s) => ({ value: `s${s.id}`, name: s.name, label: s.status === "draft" ? `${s.name} (draft research)` : `${s.name} (research)` })),
    ...(audiences.data?.personas ?? []).map((p) => ({ value: `p${p.id}`, name: p.name, label: `${p.name} (persona)` })),
  ];
  const id = Number(picked.slice(1));
  const audience = picked.startsWith("s") ? { sectorId: id } : { personaId: id };
  const preview = trpc.playbooks.previewAudience.useQuery(audience, { enabled: !!picked });
  const start = trpc.playbooks.startAudience.useMutation({
    onError: (e) => toast.error(e.message),
    onSuccess: (r) => { void invalidateCampaignReads(utils); onStarted({ message: `Draft campaign "${r.name}" made.`, href: r.campaignId ? `/are/campaigns/${r.campaignId}` : "/are/campaigns", linkLabel: "Review the campaign" }); },
  });
  const d = preview.data;
  const row = (label: string, xs: string[]) => xs.length > 0 && <div><span className="font-medium">{label}:</span> {xs.slice(0, 12).join(", ")}{xs.length > 12 ? ` and ${xs.length - 12} more` : ""}</div>;
  return (
    <>
      <PreviewBox loading={audiences.isLoading} error={audiences.error?.message} onRetry={() => audiences.refetch()}>
        {options.length === 0
          ? <p className="text-sm">There's no audience to choose yet. <Link href="/research" className="underline">Research a sector</Link> or <Link href="/personas" className="underline">add a persona</Link> first.</p>
          : <Choice label="Audience" value={picked} onChange={(v) => { setPicked(v); setName(`${options.find((o) => o.value === v)?.name ?? ""}: first test`.slice(0, 200)); }} options={options} />}
      </PreviewBox>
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

/* ── 4. After an event ── */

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

/* ── 5. After a meeting or proposal ── */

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
  new_audience: AudiencePanel,
  after_event: EventPanel,
  after_meeting: FollowUpsPanel,
};
