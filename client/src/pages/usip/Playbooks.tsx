/**
 * Playbooks (owner, 2026-12-27): ready-made starting points for outreach. A
 * card says who one is for and how many there are now; its window asks the few
 * questions, shows who is in and who is left out, and makes a draft. The list
 * is shared/playbooks.ts, the panels components/usip/playbooks.
 *
 * `?start=<key>` opens one directly, so a link or Elsie can point at it.
 */
import { useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { fmtDate } from "@/components/usip/Common";
import { ListPageHeader } from "@/components/usip/ListKit";
import { PLAYBOOK_PANELS } from "@/components/usip/playbooks/PlaybookPanels";
import type { StartedPlaybook } from "@/components/usip/playbooks/PlaybookParts";
import { QueryError, Shell, useAccentColor } from "@/components/usip/Shell";
import { PLAYBOOKS, playbookInfo, type PlaybookKey, type PlaybookMakes } from "@shared/playbooks";
import { ArrowRight, Briefcase, CalendarCheck, CheckCircle2, ClipboardList, MailOpen, Newspaper, NotebookPen, Telescope, Ticket } from "lucide-react";

const ICONS: Record<PlaybookKey, typeof MailOpen> = {
  opened_no_reply: MailOpen, changed_jobs: Briefcase, in_the_news: Newspaper, new_audience: Telescope, after_event: Ticket, after_meeting: CalendarCheck,
};
const MAKES: Record<PlaybookMakes, string> = { tasks: "Makes tasks", sequence: "Makes a draft sequence", campaign: "Makes a draft campaign", drafts: "Makes email drafts" };

/** What the card's number counts, in words. */
const COUNTS: Record<PlaybookKey, (n: number) => string> = {
  opened_no_reply: (n) => (n ? `${n.toLocaleString()} ${n === 1 ? "person" : "people"} opened 3 or more` : "Nobody has opened 3 or more yet"),
  changed_jobs: (n) => (n ? `${n.toLocaleString()} moved in the last 90 days` : "No moves in the last 90 days"),
  in_the_news: (n) => (n ? `${n.toLocaleString()} ${n === 1 ? "company" : "companies"} found, not used yet` : "Search the news to begin"),
  new_audience: (n) => (n ? `${n.toLocaleString()} ${n === 1 ? "audience" : "audiences"} to choose from` : "No audience set up yet"),
  after_event: (n) => (n ? `${n.toLocaleString()} ${n === 1 ? "list" : "lists"} of people to choose from` : "Import a list to begin"),
  after_meeting: (n) => (n ? `${n.toLocaleString()} due a follow-up now` : "Nobody due a follow-up now"),
};

export default function Playbooks() {
  const accent = useAccentColor();
  const [, navigate] = useLocation();
  const search = useSearch();
  const wanted = new URLSearchParams(search).get("start") ?? "";
  const open = playbookInfo(wanted) ?? null;
  const [done, setDone] = useState<StartedPlaybook | null>(null);
  const utils = trpc.useUtils();
  const counts = trpc.playbooks.counts.useQuery();
  const recent = trpc.playbooks.recent.useQuery();

  const show = (key: PlaybookKey | null) => {
    setDone(null);
    navigate(key ? `/playbooks?start=${key}` : "/playbooks", { replace: true });
  };
  const Panel = open ? PLAYBOOK_PANELS[open.key] : null;

  return (
    <Shell title="Playbooks">
      <div className="flex flex-col h-full min-h-0">
        <ListPageHeader icon={NotebookPen} title="Playbooks" accent={accent} pageKey="playbooks"
          purpose="Pick one, see who it reaches, and get a draft to review." />

        <div className="flex-1 min-h-0 overflow-auto p-4 md:p-6 space-y-8">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" data-tour-id="playbook-cards">
            {PLAYBOOKS.map((p) => {
              const Icon = ICONS[p.key];
              const n = counts.data?.[p.key];
              return (
                <section key={p.key} aria-labelledby={`pb-${p.key}`} className="rounded-xl border bg-card p-5 shadow-sm flex flex-col gap-3">
                  <div className="flex items-start gap-3">
                    <span className="shrink-0 size-10 rounded-xl text-white dark:text-primary-foreground flex items-center justify-center" style={{ backgroundColor: accent }}><Icon className="size-5" /></span>
                    <div className="min-w-0">
                      <h2 id={`pb-${p.key}`} className="text-base font-semibold leading-tight">{p.name}</h2>
                      <p className="text-xs text-muted-foreground mt-0.5">{MAKES[p.makes]}</p>
                    </div>
                  </div>
                  <p className="text-sm text-muted-foreground flex-1">{p.who}</p>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-medium tabular-nums">{counts.isLoading ? "Counting…" : n == null ? "Couldn't count" : COUNTS[p.key](n)}</span>
                    <Button size="sm" onClick={() => show(p.key)} aria-label={`Use the playbook ${p.name}`}>Use it</Button>
                  </div>
                </section>
              );
            })}
          </div>

          <section aria-labelledby="pb-started" className="space-y-3">
            <h2 id="pb-started" className="text-sm font-semibold flex items-center gap-2"><ClipboardList className="size-4 text-muted-foreground" /> Started lately</h2>
            {recent.error ? <QueryError compact what="what was started" message={recent.error.message} onRetry={() => recent.refetch()} />
              : recent.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p>
              : (recent.data ?? []).length === 0 ? <p className="text-sm text-muted-foreground">Nothing yet. What you start from a playbook is listed here, with a link to it.</p>
              : (
                <ul className="rounded-xl border bg-card divide-y">
                  {(recent.data ?? []).map((r) => (
                    <li key={r.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm">
                      <div className="min-w-0">
                        <div className="font-medium break-words">{r.name}</div>
                        <div className="text-xs text-muted-foreground">{r.playbookName}{r.people > 0 ? `, ${r.people.toLocaleString()} ${r.people === 1 ? "person" : "people"}` : ""}, started by {r.startedBy || "a teammate"} on {fmtDate(r.createdAt)}</div>
                      </div>
                      {r.href ? <Link href={r.href} className="text-sm underline shrink-0">Open</Link> : <span className="text-xs text-muted-foreground shrink-0">Deleted since</span>}
                    </li>
                  ))}
                </ul>
              )}
          </section>
        </div>
      </div>

      <Dialog open={!!open} onOpenChange={(o) => { if (!o) show(null); }}>
        <DialogContent className="max-w-[calc(100%-2rem)] sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          {open && Panel && (
            <>
              <DialogHeader>
                <DialogTitle>{open.name}</DialogTitle>
                <DialogDescription>{open.when}</DialogDescription>
              </DialogHeader>
              {done ? (
                <div className="space-y-4">
                  <p className="flex items-start gap-2 text-sm" role="status"><CheckCircle2 className="size-5 shrink-0 text-emerald-600" /> {done.message}</p>
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button variant="outline" onClick={() => show(null)}>Close</Button>
                    {done.href && <Button onClick={() => navigate(done.href!)}>{done.linkLabel ?? "Open it"} <ArrowRight className="size-4 ml-1.5" /></Button>}
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="rounded-md bg-muted/40 p-3 text-sm space-y-2">
                    <ol className="grid gap-2 sm:grid-cols-3">
                      {open.steps.map((s, i) => (
                        <li key={s} className="flex gap-2"><span className="shrink-0 size-5 rounded-full text-[11px] font-semibold flex items-center justify-center text-white dark:text-primary-foreground" style={{ backgroundColor: accent }}>{i + 1}</span> <span>{s}</span></li>
                      ))}
                    </ol>
                    <p className="text-xs text-muted-foreground"><span className="font-medium text-foreground">You get:</span> {open.result}</p>
                    <p className="text-xs text-muted-foreground"><span className="font-medium text-foreground">It needs:</span> {open.needs}</p>
                  </div>
                  <Panel onClose={() => show(null)} onStarted={(r) => { setDone(r); void utils.playbooks.invalidate(); }} />
                </div>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>
    </Shell>
  );
}
