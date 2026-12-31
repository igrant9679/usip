/**
 * What this workspace has, a row each, and every workspace it can share it
 * with, a column each (owner, 2026-12-31: share mailboxes "with any workspace
 * … just like it works with sharing the Keys"). Mailboxes and settings on
 * Settings → Sharing; keys have their own table, laid out the same
 * (KeySharingCard).
 *
 * On a phone the first column stays put and the workspaces scroll past it. A
 * long list opens folded: thirty mailboxes had put the next card out of sight,
 * and the first row ticks all of them anyway.
 */
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";

export type ShareWorkspace = { id: number; name: string };
export type ShareRow = {
  id: string;
  title: string;
  note?: ReactNode;
  on: (w: ShareWorkspace) => boolean;
  /** Why it can't be ticked for this workspace; null when it can. */
  whyNot: (w: ShareWorkspace) => string | null;
};

const FIRST = "sticky left-0 bg-card py-2.5 pr-3 text-left align-top";

const FOLD_OVER = 10, FOLDED = 6;

export function ShareGrid({ id, heading, all, workspaces, rows, busy, onTick }: {
  /** Names the tick boxes: share-<id>-<row>-<workspace>. */
  id: string;
  heading: string;
  /** The first row, which ticks everything: "All 30 mailboxes". */
  all: string;
  workspaces: ShareWorkspace[];
  rows: ShareRow[];
  busy: boolean;
  onTick: (w: ShareWorkspace, rowIds: string[], on: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const shown = open || rows.length <= FOLD_OVER ? rows : rows.slice(0, FOLDED);
  return (
    <div className="space-y-2">
      <div className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead>
            <tr className="border-b text-[11px] uppercase tracking-wide text-muted-foreground">
              <th scope="col" className="sticky left-0 bg-card py-2 pr-3 text-left align-bottom font-medium">{heading}</th>
              {workspaces.map((w) => <th key={w.id} scope="col" className="px-2 py-2 text-center align-bottom font-medium">{w.name}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.length > 1 && (
              <tr className="border-b">
                <th scope="row" className={`${FIRST} font-semibold`}>{all}</th>
                {workspaces.map((w) => {
                  const can = rows.filter((r) => r.on(w) || !r.whyNot(w));
                  const ticked = can.filter((r) => r.on(w));
                  return (
                    <td key={w.id} className="px-2 py-2.5 text-center align-top">
                      <Checkbox
                        id={`share-${id}-all-${w.id}`}
                        aria-label={`Share ${all.charAt(0).toLowerCase()}${all.slice(1)} with ${w.name}`}
                        checked={can.length === 0 || ticked.length === 0 ? false : ticked.length === can.length ? true : "indeterminate"}
                        disabled={busy || can.length === 0}
                        onCheckedChange={(v) => (v === true
                          ? onTick(w, can.filter((r) => !r.on(w)).map((r) => r.id), true)
                          : onTick(w, ticked.map((r) => r.id), false))}
                      />
                    </td>
                  );
                })}
              </tr>
            )}
            {shown.map((r) => (
              <tr key={r.id} className="border-b last:border-0">
                <th scope="row" className={`${FIRST} font-medium`}>
                  <div className="min-w-36 [overflow-wrap:anywhere] sm:min-w-44">
                    {r.title}
                    {r.note && <div className="text-xs font-normal text-muted-foreground">{r.note}</div>}
                  </div>
                </th>
                {workspaces.map((w) => {
                  const on = r.on(w);
                  const why = on ? null : r.whyNot(w);
                  return (
                    <td key={w.id} className="px-2 py-2.5 text-center align-top" title={why ?? undefined}>
                      <Checkbox
                        id={`share-${id}-${r.id}-${w.id}`}
                        aria-label={`Share ${r.title} with ${w.name}`}
                        checked={on}
                        disabled={busy || !!why}
                        onCheckedChange={(v) => onTick(w, [r.id], v === true)}
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {shown.length < rows.length && <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>Show the other {rows.length - shown.length}</Button>}
    </div>
  );
}
