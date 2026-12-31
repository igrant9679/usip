/**
 * Settings → Fit rules: who is a good fit (2026-12-31).
 *
 * The rules behind the Fit score had no page at all. Everyone may read them
 * and try others; an admin saves. Whatever is on screen is tried on the
 * workspace's own people as it is typed, so that a word nobody's title has
 * shows a 0 before it is saved rather than after.
 */
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { toast } from "sonner";
import { History, Loader2, Plus, Save, Target, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PageHeader, QueryError, Shell, SubNav } from "@/components/usip/Shell";
import { ScoreBadge } from "@/components/usip/scoring/ScoreBadge";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";
import { LEAD_ASSIGNMENT_NAV } from "@/lib/leadAssignmentNav";
import { askBeforeLeaving, useUnsavedChangesGuard } from "@/lib/leaveGuard";
import { trpc } from "@/lib/trpc";
import {
  canEdit, emptyRule, FIT_FIELDS, FIT_LIMITS, FIT_OPS, FIT_RATINGS, FIT_STARTER, fitField, fitRulesProblem, isBlank, keptAfterSave, ruleWords, splitWords, valueText, worthId, worthOptions,
  type FitObject, type FitRule, type FitRules as Rules, type FitSection,
} from "@shared/fitRules";

/** What is being edited, and the set it started from (null: there was none). */
interface Draft { name: string; rules: Rules; version: string | null }
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const NOUN = { person: "people", company: "companies" } as const;
const many = (n: number, object: FitObject) => (n === 1 ? (object === "person" ? "1 person" : "1 company") : `${n.toLocaleString()} ${NOUN[object]}`);

export default function FitRulesPage() {
  const object: FitObject = new URLSearchParams(useSearch()).get("for") === "companies" ? "company" : "person";
  const [path, navigate] = useLocation();
  // Replaced, not added: Back inside one page doesn't ask, and would drop the edits.
  const show = (o: FitObject) => { if (o !== object) askBeforeLeaving(() => navigate(o === "company" ? `${path}?for=companies` : path, { replace: true })); };
  return (
    <Shell title="Fit rules">
      <PageHeader title="Fit rules" pageKey="fit-rules" icon={<Target className="size-5" />}
        description="Who is a good fit for you. Every person and company gets a Fit score by these rules, and the best come first." />
      <SubNav items={LEAD_ASSIGNMENT_NAV} />
      <div className="shrink-0 px-4 md:px-5 pt-4 flex gap-2" role="group" aria-label="Rules for">
        {(["person", "company"] as const).map((o) => (
          <Button key={o} size="sm" variant={o === object ? "default" : "outline"} aria-pressed={o === object} onClick={() => show(o)}>{o === "person" ? "People" : "Companies"}</Button>
        ))}
      </div>
      <Editor key={object} object={object} />
    </Shell>
  );
}

function Editor({ object }: { object: FitObject }) {
  const isAdmin = useWorkspaceRole().isAdmin;
  const utils = trpc.useUtils();
  const q = trpc.scoring.fitRules.useQuery({ object });
  const [draft, setDraft] = useState<Draft | null>(null);
  const active = q.data?.active ?? null;
  const saved = useMemo<Draft | null>(() => (active ? { name: active.name, rules: active.rules, version: active.version } : null), [active]);
  const shown = draft ?? saved;
  const dirty = !!draft && !(saved && draft.name === saved.name && same(draft.rules, saved.rules));
  useUnsavedChangesGuard(isAdmin && dirty);

  const change = (fn: (r: Rules) => Rules) => setDraft((d) => { const from = d ?? saved!; return { ...from, rules: fn(from.rules) }; });
  const section = (i: number, fn: (s: FitSection) => FitSection) => change((r) => ({ ...r, sections: r.sections.map((s, j) => (j === i ? fn(s) : s)) }));
  const undoable = (what: string, fn: () => void) => {
    const before = draft;
    fn();
    toast(what, { action: { label: "Undo", onClick: () => setDraft(before) } });
  };

  const save = trpc.scoring.saveFitRules.useMutation({
    onSuccess: async (_r, sent) => {
      toast.success("Fit rules saved", { description: `Everyone gets a new score by them now. You can leave this page.` });
      await utils.scoring.fitRules.invalidate();
      const version = utils.scoring.fitRules.getData({ object })?.active?.version ?? null;
      setDraft((d) => keptAfterSave(d, sent, version));
      utils.scoring.fitProgress.invalidate();
      utils.scoring.listModels.invalidate();
    },
    onError: (e) => toast.error("The rules weren't saved", { description: e.message }),
  });

  // Tried on their own people as they type; the last answer stays up meanwhile.
  const settled = useDebouncedValue(shown?.rules ?? null, 700);
  // Runs by itself while somebody types: a trial that fails is said in its card, with a Retry, not in a toast per word.
  const trial = trpc.scoring.tryFitRules.useMutation({ meta: { silentError: true } });
  const { mutate: tryRules } = trial;
  const key = JSON.stringify(settled);
  useEffect(() => { if (settled?.sections.some((s) => s.rules.length)) tryRules({ object, rules: settled }); }, [key, object, tryRules]); // eslint-disable-line react-hooks/exhaustive-deps
  const tried = trial.data;
  const triedThese = !!tried && !trial.isPending && same(trial.variables?.rules, shown?.rules);

  if (q.isLoading) return <div className="p-4 md:p-5 flex items-center gap-2 text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Loading…</div>;
  if (!q.data) return <div className="p-4 md:p-5"><QueryError what="the fit rules" message={q.error?.message} onRetry={() => q.refetch()} /></div>;

  // A set that holds no rules, as the sample data's, is no rules yet either.
  if (!shown || (!draft && !shown.rules.sections.some((s) => s.rules.length))) {
    const version = saved?.version ?? null;
    const begin = (rules: Rules) => setDraft({ name: object === "person" ? "Who we sell to" : "Companies we sell to", rules, version });
    return (
      <div className="p-4 md:p-5">
        <div className="rounded-xl border bg-card p-6 max-w-2xl space-y-3">
          <div className="font-semibold">No fit rules yet</div>
          <p className="text-sm text-muted-foreground">{saved ? "Any score you see now isn't by a rule of yours." : `Until there are some, every one of your ${NOUN[object]} says “Not scored” and nobody can be sorted by fit.`} Say what a good one looks like, and Velocity scores everyone by it.</p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => begin(FIT_STARTER[object])}>Start with a suggestion</Button>
            <Button variant="outline" onClick={() => begin({ ...FIT_STARTER[object], sections: [{ name: "What they do", best: true, rules: [emptyRule(FIT_FIELDS[object][0])] }] })}>Start empty</Button>
          </div>
          {!isAdmin && <p className="text-xs text-muted-foreground">You can try rules here. An admin saves them.</p>}
        </div>
        <Earlier sets={q.data.earlier} onUse={(name, rules) => setDraft({ name, rules, version })} />
      </div>
    );
  }

  const rules = shown.rules;
  const problem = shown.name.trim() ? fitRulesProblem(object, rules) : "Give these rules a name.";
  const ruleCount = rules.sections.reduce((n, s) => n + s.rules.length, 0);
  return (
    <div className="@container p-4 md:p-5 space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Input aria-label="Name of these rules" value={shown.name} maxLength={160} onChange={(e) => { const name = e.target.value; setDraft((d) => ({ ...(d ?? saved!), name })); }} className="w-full sm:w-72 bg-card" />
        <Waiting object={object} />
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {dirty && <span role="status" className="text-xs rounded px-2 py-1 bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">Not saved yet</span>}
          {dirty && <Button variant="ghost" onClick={() => setDraft(null)}>Discard changes</Button>}
          {isAdmin && (
            <Button disabled={!dirty || !!problem || save.isPending} onClick={() => save.mutate({ object, name: shown.name.trim(), rules, version: shown.version })}>
              {save.isPending ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />} Save
            </Button>
          )}
        </div>
      </div>
      {!isAdmin && <p className="text-[13px] text-muted-foreground">An admin changes these rules. You can try others here and see what they would do; they aren't saved.</p>}
      {dirty && problem && <p role="alert" className="text-[13px] text-rose-600 dark:text-rose-400">{problem}</p>}

      {/* By the room there is, not the screen's width: inside Settings its own list takes some. */}
      <div className="grid gap-4 @4xl:grid-cols-[minmax(0,1fr)_19rem] items-start">
        <div className="space-y-4 min-w-0">
          <p className="text-[13px] text-muted-foreground">Each rule that matches adds its points. The total becomes a score from 0 to 100, where 100 is somebody who matches everything that counts in their favor.</p>
          {rules.sections.map((s, i) => (
            <div key={i} className="rounded-xl border bg-card" data-fit-section="">
              <div className="flex flex-wrap items-center gap-2 border-b p-3">
                <Input aria-label="Section name" value={s.name} maxLength={FIT_LIMITS.name} placeholder="What they do" onChange={(e) => { const name = e.target.value; section(i, (x) => ({ ...x, name })); }} className="h-8 min-w-44 flex-1 font-medium" />
                {s.rules.filter((r) => r.kind === "adds").length > 1 && (
                  <Select value={s.best ? "best" : "all"} onValueChange={(v) => section(i, (x) => ({ ...x, best: v === "best" }))}>
                    <SelectTrigger size="sm" aria-label={`When several rules in ${s.name || "this section"} match`} className="order-last w-full sm:order-none sm:w-56"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="best">Only the best match counts</SelectItem><SelectItem value="all">Every match adds up</SelectItem></SelectContent>
                  </Select>
                )}
                <Button variant="ghost" size="sm" aria-label={`Remove the section ${s.name}`} title="Remove this section" onClick={() => undoable(`“${s.name || "Section"}” removed`, () => change((r) => ({ ...r, sections: r.sections.filter((_, j) => j !== i) })))}><Trash2 className="size-4" /></Button>
              </div>
              <ul className="divide-y">
                {s.rules.map((r, j) => (
                  <RuleRow key={j} object={object} rule={r} matches={triedThese ? tried.matches[i]?.[j] : undefined} looked={tried?.looked ?? 0}
                    onChange={(next) => section(i, (x) => ({ ...x, rules: x.rules.map((y, k) => (k === j ? next : y)) }))}
                    onRemove={() => undoable("Rule removed", () => section(i, (x) => ({ ...x, rules: x.rules.filter((_, k) => k !== j) })))} />
                ))}
              </ul>
              <div className="p-3 pt-2">
                <Button variant="ghost" size="sm" disabled={ruleCount >= FIT_LIMITS.rules} onClick={() => section(i, (x) => ({ ...x, rules: [...x.rules, emptyRule(fitField(object, x.rules.at(-1)?.field ?? "") ?? FIT_FIELDS[object][0])] }))}><Plus className="size-4" /> Add a rule</Button>
              </div>
            </div>
          ))}
          <Button variant="outline" className="bg-card" disabled={rules.sections.length >= FIT_LIMITS.sections} onClick={() => change((r) => ({ ...r, sections: [...r.sections, { name: "", best: true, rules: [emptyRule(FIT_FIELDS[object][0])] }] }))}><Plus className="size-4" /> Add a section</Button>
          <Earlier sets={q.data.earlier} onUse={(name, r) => { setDraft((d) => ({ name, rules: r, version: (d ?? saved!).version })); toast("The earlier rules are in the form", { description: isAdmin ? "Press Save to use them again." : undefined }); }} />
        </div>

        <aside className="order-first min-w-0 rounded-xl border bg-card p-4 space-y-4 @4xl:order-none @4xl:sticky @4xl:top-4" aria-label="What these rules would do">
          <div>
            <div className="text-sm font-semibold flex items-center gap-2">What these rules would do {trial.isPending && <Loader2 className="size-3.5 animate-spin text-muted-foreground" />}</div>
            <div className="text-xs text-muted-foreground">
              {tried ? (tried.looked === 0 ? `There are no ${NOUN[object]} here to try them on yet.` : tried.looked < tried.total ? `Tried on ${tried.looked.toLocaleString()} of your ${many(tried.total, object)}, old and new.` : `Tried on ${tried.looked === 1 ? "the one" : `all ${tried.looked.toLocaleString()}`} you have.`)
                : trial.error ? "" : "Trying them on your own records…"}
            </div>
          </div>
          {trial.error && !trial.isPending && <QueryError compact what="the trial run" message={trial.error.message} onRetry={() => settled && tryRules({ object, rules: settled })} />}
          {tried && tried.looked > 0 && (
            <>
              <ul className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-[13px] @2xl:grid-cols-4 @4xl:grid-cols-1">
                {FIT_RATINGS.map((x) => (
                  <li key={x.id} className="flex flex-wrap items-baseline gap-x-2">
                    <span className="flex-1">{x.label}</span>
                    <span className="font-semibold tabular-nums">{tried.then[x.id].toLocaleString()}</span>
                    {tried.now && dirty && <span className="min-w-14 text-right text-xs text-muted-foreground tabular-nums">now {tried.now[x.id].toLocaleString()}</span>}
                  </li>
                ))}
              </ul>
              {tried.ruledOut > 0 && <p className="text-xs text-muted-foreground">{many(tried.ruledOut, object)} of those not a fit {tried.ruledOut === 1 ? "is" : "are"} ruled out by a rule.</p>}
              {tried.examples.length > 0 && (
                <div>
                  <div className="text-xs font-medium text-muted-foreground mb-1">Who would come first</div>
                  <ul className="grid gap-x-6 gap-y-1.5 @2xl:grid-cols-2 @4xl:grid-cols-1">
                    {tried.examples.map((x) => (
                      <li key={x.id} className="flex min-w-0 items-start gap-2 text-[13px]">
                        <Link href={object === "company" ? `/v2/companies/${x.id}` : `/prospects/${x.id}`} className="min-w-0 flex-1 hover:underline">
                          <span className="block truncate font-medium">{x.name || "No name"}</span>
                          {x.about && <span className="block truncate text-xs text-muted-foreground">{x.about}</span>}
                        </Link>
                        <ScoreBadge score={x.score} rating={x.rating} />
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
          <Lines rules={rules} suggested={triedThese && tried.looked >= 20 ? tried.suggested : null} onChange={(next) => change((r) => ({ ...r, ...next }))} />
        </aside>
      </div>
    </div>
  );
}

/** One rule: what it looks at, how it compares, with what, and what a match is worth. */
function RuleRow({ object, rule, matches, looked, onChange, onRemove }: { object: FitObject; rule: FitRule; matches?: number; looked: number; onChange: (r: FitRule) => void; onRemove: () => void }) {
  const field = fitField(object, rule.field);
  const editable = canEdit(object, rule) && field;
  // The note is what the score's explanation says; other words need another one.
  const set = (patch: Partial<FitRule>) => onChange({ ...rule, ...patch, note: "value" in patch || "op" in patch || "field" in patch ? null : rule.note });
  const setOp = (op: string) => {
    if (field?.type !== "words") { set({ op }); return; }
    const words = Array.isArray(rule.value) ? rule.value.map(String) : splitWords(valueText(rule.value));
    set({ op, value: op === "contains" ? words[0] ?? "" : words });
  };
  const says = ruleWords(object, rule);
  return (
    <li className="flex flex-wrap items-start gap-2 p-3">
      {editable ? (
        <>
          <Select value={rule.field} onValueChange={(id) => { const f = fitField(object, id)!; onChange(f.type === field.type ? { ...rule, field: id, note: null } : { ...emptyRule(f), points: rule.points, kind: rule.kind }); }}>
            <SelectTrigger size="sm" aria-label="What the rule looks at" className="w-full sm:w-48"><SelectValue /></SelectTrigger>
            <SelectContent>{FIT_FIELDS[object].map((f) => <SelectItem key={f.id} value={f.id}>{f.label}</SelectItem>)}</SelectContent>
          </Select>
          {FIT_OPS[field.type].length > 1 && (
            <Select value={rule.op} onValueChange={setOp}>
              <SelectTrigger size="sm" aria-label={`How ${field.label} is compared`} className="w-full sm:w-44"><SelectValue /></SelectTrigger>
              <SelectContent>{FIT_OPS[field.type].map((o) => <SelectItem key={o.id} value={o.id}>{o.label}</SelectItem>)}</SelectContent>
            </Select>
          )}
          {field.type === "yesno" ? (
            <Select value={rule.value ? "yes" : "no"} onValueChange={(v) => set({ value: v === "yes" })}>
              <SelectTrigger size="sm" aria-label={field.label} className="w-full sm:w-24"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="yes">Yes</SelectItem><SelectItem value="no">No</SelectItem></SelectContent>
            </Select>
          ) : field.type === "fit" ? (
            <div className="flex flex-wrap gap-1" role="group" aria-label={field.label}>
              {FIT_RATINGS.map((x) => {
                const picked = Array.isArray(rule.value) ? rule.value.map(String) : [];
                const on = picked.includes(x.id);
                return <Button key={x.id} size="sm" variant={on ? "secondary" : "outline"} aria-pressed={on} onClick={() => set({ value: on ? picked.filter((p) => p !== x.id) : [...picked, x.id] })}>{x.label}</Button>;
              })}
            </div>
          ) : field.type === "number" ? (
            <Input type="number" min={0} aria-label={field.label} placeholder={field.example} value={typeof rule.value === "number" ? rule.value : ""} onChange={(e) => set({ value: e.target.value === "" ? "" : Number(e.target.value) })} className="h-8 w-28" />
          ) : rule.op === "contains" ? (
            <Input aria-label={`Text to look for in ${field.label}`} value={valueText(rule.value)} maxLength={FIT_LIMITS.wordLength} onChange={(e) => set({ value: e.target.value })} className="h-8 min-w-48 flex-1" />
          ) : (
            <WordsInput label={`Words to look for in ${field.label}, separated by commas`} example={field.example} value={rule.value as string[]} onChange={(value) => set({ value })} />
          )}
        </>
      ) : (
        <span className="min-w-48 flex-1 py-1.5 text-sm break-words">{says}<span className="block text-xs text-muted-foreground">Kept as it is. Remove it here if you don't want it.</span></span>
      )}
      <Select value={worthId(rule)} onValueChange={(id) => { const w = worthOptions(rule).find((x) => x.id === id)!; onChange({ ...rule, kind: w.kind, points: w.points }); }}>
        <SelectTrigger size="sm" aria-label={`What “${says}” is worth`} className="min-w-44 flex-1 sm:w-52 sm:flex-none"><SelectValue /></SelectTrigger>
        <SelectContent>{worthOptions(rule).map((w) => <SelectItem key={w.id} value={w.id}>{w.label}</SelectItem>)}</SelectContent>
      </Select>
      <Button variant="ghost" size="sm" aria-label={`Remove the rule “${says}”`} title="Remove this rule" onClick={onRemove}><Trash2 className="size-4" /></Button>
      {matches !== undefined && looked > 0 && !isBlank(rule) && (
        <span className="self-center text-xs text-muted-foreground">{matches === 0 ? `Matches none of the ${looked.toLocaleString()} it was tried on.` : `Matches ${matches.toLocaleString()} of ${looked.toLocaleString()}.`}</span>
      )}
    </li>
  );
}

/** Words with commas between them. Keeps the text as typed, so that a comma or a space isn't taken away mid-word. */
function WordsInput({ label, example, value, onChange }: { label: string; example?: string; value: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState(valueText(value));
  useEffect(() => { setText((t) => (same(splitWords(t), value) ? t : valueText(value))); }, [value]);
  return <Input aria-label={label} title="Separate words with commas. End one with * to find longer words too: school* finds schools." placeholder={example} value={text} onChange={(e) => { setText(e.target.value); onChange(splitWords(e.target.value)); }} className="h-8 min-w-48 flex-1" />;
}

/** From which score somebody is excellent, good or fair. */
function Lines({ rules, suggested, onChange }: { rules: Rules; suggested: Pick<Rules, "excellent" | "good" | "fair"> | null; onChange: (v: Partial<Rules>) => void }) {
  const usable = suggested && suggested.excellent <= 100 && suggested.excellent > suggested.good && suggested.good > suggested.fair && suggested.fair >= 1
    && !(suggested.excellent === rules.excellent && suggested.good === rules.good && suggested.fair === rules.fair) ? suggested : null;
  return (
    <div className="space-y-2 border-t pt-3">
      <div className="text-xs font-medium text-muted-foreground">Score needed to be</div>
      <div className="flex max-w-sm gap-2">
        {(["excellent", "good", "fair"] as const).map((k) => (
          <label key={k} className="min-w-0 flex-1 text-xs">
            <span className="capitalize">{k}</span>
            <Input type="number" min={1} max={100} value={Number.isFinite(rules[k]) ? rules[k] : ""} onChange={(e) => onChange({ [k]: Math.round(Number(e.target.value)) })} className="mt-0.5 h-8" />
          </label>
        ))}
      </div>
      {usable && (
        <Button size="sm" variant="outline" className="h-auto whitespace-normal py-1.5 text-left" onClick={() => onChange(usable)}>
          Use {usable.excellent}, {usable.good} and {usable.fair}: about one in five excellent, the next one in five good
        </Button>
      )}
    </div>
  );
}

/** How many still wait for a score by the saved rules; once nobody does, the way to who came out well. */
function Waiting({ object }: { object: FitObject }) {
  const { data } = trpc.scoring.fitProgress.useQuery({ object }, { refetchInterval: (q) => ((q.state.data?.waiting ?? 0) > 0 ? 5000 : false) });
  if (!data || data.total === 0) return null;
  if (data.waiting === 0) {
    return <Link href={object === "company" ? "/v2/companies?rating=good" : "/v2/people?fit=excellent,good&sort=fit"} className="text-xs underline underline-offset-2">See the good fits</Link>;
  }
  return (
    <span role="status" className="text-xs text-muted-foreground flex items-center gap-1.5">
      <Loader2 className="size-3.5 animate-spin" /> Scored {(data.total - data.waiting).toLocaleString()} of {many(data.total, object)} by the saved rules
    </span>
  );
}

function Earlier({ sets, onUse }: { sets: Array<{ id: number; name: string; until: Date | string | null; rules: Rules }>; onUse: (name: string, rules: Rules) => void }) {
  if (!sets.length) return null;
  return (
    <details className="mt-4 rounded-xl border bg-card p-3 text-sm">
      <summary className="cursor-pointer font-medium">Earlier rules ({sets.length})</summary>
      <ul className="mt-2 divide-y">
        {sets.map((e) => {
          const n = e.rules.sections.reduce((sum, s) => sum + s.rules.length, 0);
          return (
            <li key={e.id} className="flex flex-wrap items-center gap-2 py-2">
              <span className="min-w-44 flex-1">{e.name}<span className="block text-xs text-muted-foreground">{n} {n === 1 ? "rule" : "rules"}{e.until ? `, in use until ${new Date(e.until).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}` : ""}</span></span>
              <Button size="sm" variant="outline" onClick={() => onUse(e.name, e.rules)}><History className="size-4" /> Put these in the form</Button>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
