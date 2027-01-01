/**
 * Inbox → Introductions (step 3, I1-I3): who introduced whom. Introductions
 * spotted in the inbox wait as suggestions until you confirm (the person joins
 * People and your contacts) or dismiss them. Paste an introduction email to add
 * one. Draft reply thanks the introducer and offers your open times; you
 * read it, change it and press Send.
 */
import { useState } from "react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { ConfirmIntroduced, type IntroducedRow } from "@/components/usip/ConfirmIntroduced";
import { invalidateCompanyReads, invalidatePeopleReads } from "@/lib/entityCache";
import { ReplyComposer, type ReplyDraft } from "@/components/usip/ReplyComposer";
import { IntroducersReport } from "@/components/usip/IntroducedBy";
import { Check, ClipboardPaste, Handshake, Sparkles, X } from "lucide-react";
import { toast } from "sonner";

type Status = "active" | "replied" | "dismissed";
type Draftable = { name: string; email: string; title: string; company: string };

const STATUS_LABEL: Record<string, string> = { suggested: "Spotted in your inbox", open: "Confirmed", replied: "Replied", dismissed: "Dismissed" };

function PasteIntroduction({ onDone }: { onDone: () => void }) {
  const utils = trpc.useUtils();
  const [text, setText] = useState("");
  const [introducer, setIntroducer] = useState({ name: "", email: "" });
  const [people, setPeople] = useState<Draftable[] | null>(null);
  const [meta, setMeta] = useState<{ subject: string; summary: string }>({ subject: "", summary: "" });
  const read = trpc.introductions.readPasted.useMutation({
    onSuccess: (r) => {
      setIntroducer({ name: r.introducer.name ?? "", email: r.introducer.email ?? "" });
      setPeople(r.introduced.map((p) => ({ name: p.name ?? "", email: p.email ?? "", title: p.title ?? "", company: p.company ?? "" })));
      setMeta({ subject: r.subject ?? "", summary: r.summary ?? "" });
      if (!r.introduced.length) toast.error("No one introduced was found in that email. Add them below.");
    },
    onError: (e) => toast.error(e.message),
  });
  const create = trpc.introductions.create.useMutation({
    // Those with an address join People and the contacts with it.
    onSuccess: () => { void invalidatePeopleReads(utils); void invalidateCompanyReads(utils); toast.success("Introduction added"); onDone(); },
    onError: (e) => toast.error(e.message),
  });
  const clean = (s: string) => s.trim() || undefined;
  if (!people) {
    return (
      <div className="space-y-2">
        <Textarea aria-label="Paste the introduction email" rows={6} value={text} onChange={(e) => setText(e.target.value)}
          placeholder="Paste the whole email, with its From, To and Cc lines" className="text-sm" />
        <div className="flex gap-2">
          <Button size="sm" disabled={text.trim().length < 20 || read.isPending} onClick={() => read.mutate({ text })}>
            {read.isPending ? "Reading…" : "Read it"}
          </Button>
          <Button size="sm" variant="outline" onClick={() => setPeople([{ name: "", email: "", title: "", company: "" }])}>Enter by hand</Button>
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-2 text-xs">
      <p className="font-medium text-foreground">Check what was read, then add it.</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <Input aria-label="Introducer's name" placeholder="Introduced by (name)" value={introducer.name} onChange={(e) => setIntroducer((v) => ({ ...v, name: e.target.value }))} className="h-8 text-xs" />
        <Input aria-label="Introducer's email" placeholder="Their email" value={introducer.email} onChange={(e) => setIntroducer((v) => ({ ...v, email: e.target.value }))} className="h-8 text-xs" />
      </div>
      {people.map((p, i) => (
        <div key={i} className="grid gap-2 sm:grid-cols-4">
          {(["name", "email", "title", "company"] as const).map((k) => (
            <Input key={k} aria-label={`Introduced person ${i + 1} ${k}`} placeholder={k[0].toUpperCase() + k.slice(1)} value={p[k]}
              onChange={(e) => setPeople((list) => list!.map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x)))} className="h-8 text-xs" />
          ))}
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="ghost" onClick={() => setPeople((l) => [...(l ?? []), { name: "", email: "", title: "", company: "" }])}>Add a person</Button>
        <Button size="sm" disabled={create.isPending || !people.some((p) => p.name.trim() || p.email.trim())}
          onClick={() => create.mutate({
            introducer: { name: clean(introducer.name), email: clean(introducer.email) },
            introduced: people.filter((p) => p.name.trim() || p.email.trim()).map((p) => ({ name: clean(p.name), email: clean(p.email), title: clean(p.title), company: clean(p.company) })),
            subject: clean(meta.subject), summary: clean(meta.summary), source: text.trim() ? "pasted" : "manual",
          })}>
          Add introduction
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
    </div>
  );
}

/** The deal an introduction led to (I1's "resulting deal"), from the company's deals. */
function LinkDeal({ id, accountId, opportunityId, onDone }: { id: number; accountId: number; opportunityId: number | null; onDone: () => void }) {
  const deals = trpc.opportunities.list.useQuery({ accountId, limit: 100 });
  const link = trpc.introductions.linkDeal.useMutation({ onSuccess: () => { toast.success("Linked"); onDone(); }, onError: (e) => toast.error(e.message) });
  const rows = ((deals.data as any)?.items ?? deals.data ?? []) as Array<{ id: number; name: string }>;
  if (!rows.length) return null;
  return (
    <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      Led to deal
      <select aria-label="Deal this introduction led to" className="h-7 rounded-md border bg-background px-1.5 text-xs text-foreground"
        value={opportunityId ?? ""} disabled={link.isPending}
        onChange={(e) => link.mutate({ id, opportunityId: e.target.value ? Number(e.target.value) : null })}>
        <option value="">None</option>
        {rows.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
      </select>
    </label>
  );
}

export function IntroductionsPanel() {
  const [status, setStatus] = useState<Status>("active");
  const [pasting, setPasting] = useState(false);
  const [credit, setCredit] = useState(false);
  const utils = trpc.useUtils();
  const list = trpc.introductions.list.useQuery({ status });
  const refresh = () => void utils.introductions.list.invalidate();
  const [drafts, setDrafts] = useState<Record<number, ReplyDraft>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const [checking, setChecking] = useState<IntroducedRow | null>(null);
  const restore = trpc.introductions.restore.useMutation({ onSuccess: refresh, onError: (e) => toast.error(e.message) });
  const dismiss = trpc.introductions.dismiss.useMutation({ onSuccess: refresh, onError: (e) => toast.error(e.message) });
  const replied = trpc.introductions.markReplied.useMutation({ onSuccess: refresh, onError: (e) => toast.error(`Sent, but not marked replied: ${e.message}`) });
  const draft = trpc.introductions.draftReply.useMutation({
    onSuccess: (d, v) => setDrafts((m) => ({ ...m, [v.id]: d as ReplyDraft })),
    onError: (e) => toast.error(e.message),
    onSettled: () => setBusy(null),
  });
  const rows = list.data ?? [];
  const drop = (id: number) => setDrafts((m) => { const n = { ...m }; delete n[id]; return n; });
  return (
    <div className="flex-1 min-h-0 overflow-auto px-4 md:px-6 py-3 space-y-3" data-introductions="">
      <div className="flex flex-wrap items-center gap-2">
        <div role="radiogroup" aria-label="Which introductions" className="inline-flex rounded-md border bg-card p-0.5">
          {(["active", "replied", "dismissed"] as const).map((v) => (
            <button key={v} type="button" role="radio" aria-checked={status === v} onClick={() => setStatus(v)}
              className={cn("h-6 px-2.5 rounded text-xs font-medium", status === v ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
              {v === "active" ? "To act on" : v === "replied" ? "Replied" : "Dismissed"}
            </button>
          ))}
        </div>
        <Button size="sm" variant="outline" onClick={() => setPasting((v) => !v)}><ClipboardPaste className="size-3.5" /> Add from an email</Button>
        <Button size="sm" variant={credit ? "secondary" : "ghost"} aria-pressed={credit} onClick={() => setCredit((v) => !v)}><Handshake className="size-3.5" /> Who brings us work</Button>
      </div>
      {credit && <IntroducersReport />}
      {pasting && <div className="rounded-xl border bg-card p-3"><PasteIntroduction onDone={() => { setPasting(false); refresh(); }} /></div>}
      {list.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : rows.length === 0 ? (
        <div className="rounded-xl border bg-card p-6 text-center">
          <p className="text-sm font-medium text-foreground">{status === "active" ? "No introductions to act on" : "None here"}</p>
          <p className="text-xs text-muted-foreground mt-1">When someone emails you to introduce a person, it shows here to confirm. You can also paste one.</p>
        </div>
      ) : (
        <ul className="space-y-2">
          {rows.map((r) => (
            <li key={r.id} className="rounded-xl border bg-card p-3 space-y-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 text-sm">
                  <p className="text-foreground">
                    <span className="font-medium">{r.introducerName || r.introducerEmail || "Someone"}</span>
                    <span className="text-muted-foreground"> introduced </span>
                    {r.introducedContactId
                      ? <Link href={`/contacts/${r.introducedContactId}`} className="font-medium hover:underline">{r.introducedName || r.introducedEmail}</Link>
                      : <span className="font-medium">{r.introducedName || r.introducedEmail}</span>}
                    {(r.introducedTitle || r.introducedCompany) && <span className="text-muted-foreground"> · {[r.introducedTitle, r.introducedCompany].filter(Boolean).join(", ")}</span>}
                  </p>
                  {r.subject && <p className="text-xs text-muted-foreground truncate">{r.subject}</p>}
                  {r.summary && <p className="text-xs text-muted-foreground">{r.summary}</p>}
                </div>
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] text-foreground">{STATUS_LABEL[r.status] ?? r.status}</span>
              </div>
              {r.accountId && r.status !== "suggested" && r.status !== "dismissed" && (
                <LinkDeal id={r.id} accountId={r.accountId} opportunityId={r.opportunityId ?? null} onDone={refresh} />
              )}
              {drafts[r.id] ? (
                <ReplyComposer draft={drafts[r.id]} onCancel={() => drop(r.id)} onSent={() => { drop(r.id); replied.mutate({ id: r.id }); }} />
              ) : (r.status === "suggested" || r.status === "open") && (
                <div className="flex flex-wrap gap-2">
                  {r.status === "suggested" ? (
                    <Button size="sm" variant="outline" onClick={() => setChecking(r)}><Check className="size-3.5" /> Confirm</Button>
                  ) : !r.introducedEmail ? (
                    <Button size="sm" variant="outline" onClick={() => setChecking(r)}><Check className="size-3.5" /> Add their email</Button>
                  ) : (
                    <Button size="sm" variant="outline" disabled={busy === r.id}
                      onClick={() => { setBusy(r.id); draft.mutate({ id: r.id }); }}>
                      <Sparkles className="size-3.5" /> {busy === r.id ? "Drafting…" : "Draft reply with my times"}
                    </Button>
                  )}
                  {/* Confirmed before they joined People with it (until 2027-01-01). */}
                  {r.status === "open" && r.introducedEmail && !r.introducedContactId && (
                    <Button size="sm" variant="outline" onClick={() => setChecking(r)}><Check className="size-3.5" /> Add to your people</Button>
                  )}
                  <Button size="sm" variant="ghost" disabled={dismiss.isPending} onClick={() => dismiss.mutate({ id: r.id })}><X className="size-3.5" /> Dismiss</Button>
                </div>
              )}
              {r.status === "dismissed" && (
                <Button size="sm" variant="outline" disabled={restore.isPending} onClick={() => restore.mutate({ id: r.id })}>Put it back</Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <ConfirmIntroduced row={checking} onClose={() => setChecking(null)} />
    </div>
  );
}
