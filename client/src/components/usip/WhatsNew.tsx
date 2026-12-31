/**
 * What's new (owner, 2026-12-09): a banner under the top bar listing what
 * changed in Velocity since this person last looked (for someone who never
 * has, the last seven days, but nothing from before they joined), and a dialog with Since your last visit and This
 * week. Got it, or closing the dialog, marks it seen until the next change.
 * A long list opens with its main entries, the smaller ones folded below.
 * The entries live in shared/whatsNew.ts.
 */
import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { ChevronDown, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { trpc } from "@/lib/trpc";
import { tablistProps, tabProps } from "@/lib/tabs";
import { clearYear } from "@shared/clearYear";
import { WHATS_NEW, WHATS_NEW_WEEK_MS, whatsNewParts, whatsNewSince, whatsNewThisWeek, type WhatsNewEntry } from "@shared/whatsNew";

/** Opens the dialog from anywhere (the Help drawer's What's new link). */
export const WHATS_NEW_EVENT = "velocity:whats-new";
export function openWhatsNew() { window.dispatchEvent(new Event(WHATS_NEW_EVENT)); }

const live = (now: number) => WHATS_NEW.filter((e) => new Date(e.at).getTime() <= now);

/**
 * What the banner lists: newer than the last look. For someone who never
 * looked, the last week, and only from the day they joined: on a first day all
 * of Velocity is new, and "115 changes this week" was the first thing it said.
 */
export function unseenEntries(seenAt: Date | string | null | undefined, now = Date.now(), joinedAt?: Date | string | null): WhatsNewEntry[] {
  const from = seenAt ?? new Date(Math.max(now - WHATS_NEW_WEEK_MS, joinedAt ? new Date(joinedAt).getTime() : 0));
  return whatsNewSince(from, live(now));
}

/** The two that matter most, by name, and how many more. */
export function bannerSummary(all: WhatsNewEntry[]): string {
  const { first, smaller } = whatsNewParts(all);
  const entries = [...first, ...smaller];
  if (entries.length === 1) return entries[0].title;
  if (entries.length === 2) return `${entries[0].title} and ${entries[1].title}`;
  return `${entries[0].title}, ${entries[1].title} and ${entries.length - 2} more`;
}

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", ...clearYear(new Date(iso)) });

/** One tab's entries: the main ones, and the smaller ones once asked for. */
export function EntryList({ entries, onOpen }: { entries: WhatsNewEntry[]; onOpen: () => void }) {
  const [all, setAll] = useState(false);
  const { first, smaller } = whatsNewParts(entries);
  if (!entries.length) return <p className="py-6 text-center text-sm text-muted-foreground">Nothing new here yet.</p>;
  return (
    <div>
      <Entries entries={first} onOpen={onOpen} />
      {smaller.length > 0 && (
        <button type="button" onClick={() => setAll((v) => !v)} aria-expanded={all}
          className="flex w-full items-center gap-1.5 border-t py-3 text-left text-sm font-medium text-muted-foreground hover:text-foreground">
          <ChevronDown className={`size-4 shrink-0 transition-transform ${all ? "rotate-180" : ""}`} aria-hidden="true" />
          {smaller.length} smaller improvement{smaller.length === 1 ? "" : "s"}
        </button>
      )}
      {all && <Entries entries={smaller} onOpen={onOpen} />}
    </div>
  );
}

function Entries({ entries, onOpen }: { entries: WhatsNewEntry[]; onOpen: () => void }) {
  return (
    <ul className="divide-y">
      {entries.map((e) => (
        <li key={e.id} className="py-3 space-y-1" data-whats-new-entry={e.id}>
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-sm font-medium text-foreground">{e.title}</p>
            <span className="shrink-0 text-xs text-muted-foreground">{day(e.at)}</span>
          </div>
          <p className="text-xs text-muted-foreground">{e.body}</p>
          {e.href && <Link href={e.href} onClick={onOpen} className="text-xs text-primary hover:underline">Open</Link>}
        </li>
      ))}
    </ul>
  );
}

export function WhatsNewDialog({ open, onOpenChange, sinceLast }: { open: boolean; onOpenChange: (v: boolean) => void; sinceLast: WhatsNewEntry[] }) {
  const week = useMemo(() => whatsNewThisWeek(new Date(), live(Date.now())), [open]);
  const [tab, setTab] = useState<"since" | "week">(sinceLast.length ? "since" : "week");
  const shown = tab === "since" ? sinceLast : week;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[85dvh] overflow-y-auto" data-whats-new-dialog="">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Sparkles className="size-4 text-primary" /> What's new in Velocity</DialogTitle>
          <DialogDescription>Changes to the app, newest first.</DialogDescription>
        </DialogHeader>
        <div {...tablistProps("What's new")} className="flex gap-1 border-b">
          {([["since", `Since your last visit (${sinceLast.length})`], ["week", `This week (${week.length})`]] as const).map(([k, label]) => (
            <button {...tabProps(tab === k)} key={k} type="button" onClick={() => setTab(k)}
              className={`-mb-px border-b-2 px-3 py-1.5 text-sm ${tab === k ? "border-primary text-foreground font-medium" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
              {label}
            </button>
          ))}
        </div>
        <EntryList key={tab} entries={shown} onOpen={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

export function WhatsNewBanner() {
  const utils = trpc.useUtils();
  const status = trpc.whatsNew.status.useQuery(undefined, { staleTime: 5 * 60_000 });
  // Silent on failure: the banner is already hidden for this visit, and it simply shows again next time.
  const markSeen = trpc.whatsNew.markSeen.useMutation({ meta: { silentError: true }, onSuccess: (d) => utils.whatsNew.status.setData(undefined, (was) => ({ joinedAt: was?.joinedAt ?? null, seenAt: d.seenAt })) });
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(false);
  const unseen = useMemo(() => (status.data ? unseenEntries(status.data.seenAt, Date.now(), status.data.joinedAt) : []), [status.data]);
  const seen = () => { setHidden(true); markSeen.mutate(); };
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(WHATS_NEW_EVENT, show);
    return () => window.removeEventListener(WHATS_NEW_EVENT, show);
  }, []);
  if (!status.data || (!unseen.length && !open)) return null;
  return (
    <>
      {!hidden && unseen.length > 0 && (
        <div role="status" data-whats-new-banner="" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-primary/30 bg-primary/10 px-4 py-2 text-[13px] text-foreground">
          {/* On a phone the list goes below its heading; beside it, the heading broke into four lines. */}
          <span className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-x-1.5 sm:flex-nowrap">
            <Sparkles className="size-4 shrink-0 text-primary" aria-hidden="true" />
            <span className="shrink-0 font-medium">What's new{status.data.seenAt ? " since your last visit" : " this week"}:</span>
            <span className="min-w-0 basis-full truncate sm:basis-auto">{bannerSummary(unseen)}</span>
          </span>
          <span className="ml-auto flex gap-2">
            <Button type="button" size="sm" variant="outline" className="h-7" onClick={() => setOpen(true)}>See what's new</Button>
            <Button type="button" size="sm" variant="ghost" className="h-7" onClick={seen}>Got it</Button>
          </span>
        </div>
      )}
      {open && <WhatsNewDialog open sinceLast={unseen} onOpenChange={(v) => { if (!v) { setOpen(false); seen(); } }} />}
    </>
  );
}
