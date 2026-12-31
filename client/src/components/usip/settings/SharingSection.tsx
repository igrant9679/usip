/**
 * Settings → Sharing: what this workspace shares with another one, and what it
 * uses of another's (owner, 2026-12-31: "I'd like for CommunityForce workspace
 * to be able to share it's settings (including email senders) with the new
 * FundMyOrg workspace"). Mailboxes: services/lentMailboxes, through
 * trpc.workspaceSharing. Settings: SharedSettings. Keys: KeySharingCard, which
 * also stands on Integrations and Data sources.
 *
 * One workspace is chosen at the top and the card is about that one, so the
 * page reads the same on a phone and with ten workspaces.
 */
import { Loader2, Mail } from "lucide-react";
import { toast } from "sonner";
import { trpc, type RouterOutputs } from "@/lib/trpc";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { confirmAction } from "@/components/usip/Common";
import { urlParam, useUrlState } from "@/lib/urlState";
import { KeySharingCard } from "./KeySharingCard";
import { removeMailboxQuestion } from "./SharedMailbox";
import { FollowedSettingsCard, SettingsSharingCard } from "./SharedSettings";

type Overview = RouterOutputs["workspaceSharing"]["mailboxes"];
type Lendable = Overview["own"][number];
type Target = Overview["workspaces"][number];

const count = (n: number) => `${n} mailbox${n === 1 ? "" : "es"}`;

/** What is said before mailboxes are shared: who may send, where answers go, and what a pause here does not hold. */
export function shareMailboxesQuestion(here: string, pausedHere: boolean, target: Target, boxes: Lendable[]) {
  const one = boxes.length === 1 ? boxes[0]! : null;
  const it = one ? "it" : "them";
  const answers = one
    ? one.answers.to === "address" ? `Answers go to ${one.answers.address}, as now, until ${target.name} sets its own Reply-to.`
      : one.answers.to === "inbox" ? `Answers come to ${target.name}'s own Inbox in Velocity.`
        : `Answers go to ${one.fromEmail}, until ${target.name} sets its own Reply-to.`
    : `Answers go where each mailbox sends them now, until ${target.name} sets its own Reply-to.`;
  return {
    title: one ? `Share ${one.fromEmail} with ${target.name}?` : `Share ${count(boxes.length)} with ${target.name}?`,
    description: (
      <span className="block space-y-2">
        <span className="block">{target.name} can send its campaigns, sequences and other email from {it}. {answers}</span>
        {pausedHere && !target.paused && (
          <span className="block font-medium text-foreground">{here}'s email is paused and {target.name}'s is not, so {target.name} can send from {it} while {here} waits.</span>
        )}
      </span>
    ),
    consequence: { kind: "reversible" as const, undo: "untick to stop sharing" },
    confirmLabel: one ? "Share mailbox" : "Share mailboxes",
    destructive: false,
  };
}

export function SharingSection() {
  const { isAdmin } = useWorkspaceRole();
  const { current } = useWorkspace();
  const here = current?.name ?? "This workspace";
  const overview = trpc.workspaceSharing.mailboxes.useQuery(undefined, { enabled: isAdmin });
  const [withId, setWithId] = useUrlState("with", urlParam.id());

  const others = overview.data?.workspaces ?? [];
  // The one asked for, else one that already gets something, else the first.
  const target = others.find((w) => w.id === withId)
    ?? others.find((w) => overview.data?.own.some((m) => m.sharedWith.some((s) => s.workspaceId === w.id)))
    ?? others[0];

  if (!isAdmin) {
    return <p className="p-4 text-sm text-muted-foreground md:p-6">Only an admin can share what this workspace has with another one.</p>;
  }
  return (
    <div className="space-y-4 p-4 md:p-6" data-tour-id="settings-sharing">
      <div className="max-w-3xl">
        <h1 className="text-lg font-semibold tracking-tight">Sharing with other workspaces</h1>
        <p className="mt-0.5 text-[13px] text-muted-foreground">
          Let another workspace use what {here} has already set up. You can share only with a workspace you are an admin of, and stop at any time.
        </p>
      </div>
      {overview.isLoading ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" /> Loading what is shared</p>
      ) : overview.error || !overview.data ? (
        <p role="alert" className="text-xs text-destructive">Could not load what is shared: {overview.error?.message ?? "no answer"}</p>
      ) : (
        <>
          {target ? (
            <div className="flex max-w-3xl flex-wrap items-center gap-2">
              <Label htmlFor="share-with" className="text-[13px]">Share with</Label>
              <Select value={String(target.id)} onValueChange={(v) => setWithId(Number(v))}>
                <SelectTrigger id="share-with" className="w-64 max-w-full"><SelectValue /></SelectTrigger>
                <SelectContent>{others.map((w) => <SelectItem key={w.id} value={String(w.id)}>{w.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          ) : (
            <p className="max-w-3xl text-[13px] text-muted-foreground">You are not an admin of any other workspace, so there is nobody to share with yet.</p>
          )}
          {target && <MailboxSharingCard here={here} data={overview.data} target={target} />}
          {target && <SettingsSharingCard key={target.id} here={here} target={target} />}
          <BorrowedMailboxesCard here={here} data={overview.data} />
          <FollowedSettingsCard here={here} />
          <div className="max-w-3xl"><KeySharingCard /></div>
        </>
      )}
    </div>
  );
}

function useSharingRefresh() {
  const utils = trpc.useUtils();
  return () => Promise.all([utils.workspaceSharing.invalidate(), utils.sendingAccounts.invalidate(), utils.senderPools.invalidate()]);
}

function MailboxSharingCard({ here, data, target }: { here: string; data: Overview; target: Target }) {
  const refresh = useSharingRefresh();
  const share = trpc.workspaceSharing.shareMailboxes.useMutation({
    onSuccess: (r) => {
      void refresh();
      if (r.shared.length > 0) toast.success(`${target.name} can now send from ${r.shared.length === 1 ? r.shared[0] : count(r.shared.length)}`);
      for (const why of r.refused) toast.error(why);
    },
    onError: (e) => toast.error(e.message || "Could not share"),
  });
  const unshare = trpc.workspaceSharing.unshareMailbox.useMutation({
    onSuccess: () => { void refresh(); toast.success("Sharing stopped"); },
    onError: (e) => toast.error(e.message || "Could not stop sharing"),
  });
  const busy = share.isPending || unshare.isPending;
  const isShared = (m: Lendable) => m.sharedWith.some((s) => s.workspaceId === target.id);
  const left = data.own.filter((m) => !m.cannot && !isShared(m));
  const ask = (boxes: Lendable[]) =>
    confirmAction(shareMailboxesQuestion(here, data.pausedHere, target, boxes), () => share.mutate({ accountIds: boxes.map((b) => b.id), targetWorkspaceId: target.id }));

  return (
    <section className="max-w-3xl rounded-xl border border-border/70 bg-card p-5 shadow-sm space-y-4" aria-labelledby="share-mailboxes">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 rounded-lg bg-primary/10 p-2 text-primary"><Mail className="size-4" /></div>
        <div className="min-w-0 flex-1">
          <h2 id="share-mailboxes" className="text-sm font-semibold">Mailboxes</h2>
          <p className="text-xs text-muted-foreground">
            Tick a mailbox to let {target.name} send from it. It stays {here}'s: nobody in {target.name} sees its key or password, and
            its limits and its on/off switch here apply there too. The limits count what both send together, and somebody
            who unsubscribes from one is left alone by the other.
          </p>
        </div>
      </div>
      {data.own.length === 0 ? (
        <p className="text-xs text-muted-foreground">{here} has no mailbox of its own to share yet. Add one under Settings → Mailboxes.</p>
      ) : (
        <ul className="divide-y divide-border/60">
          {data.own.map((m) => {
            const on = isShared(m);
            const elsewhere = m.sharedWith.filter((s) => s.workspaceId !== target.id).map((s) => s.name);
            const id = `share-mailbox-${m.id}`;
            return (
              <li key={m.id} className="flex items-start gap-3 py-2.5">
                <Checkbox
                  id={id}
                  className="mt-0.5"
                  checked={on}
                  disabled={busy || (!!m.cannot && !on)}
                  onCheckedChange={(v) => v === true
                    ? ask([m])
                    : confirmAction(
                      { title: `Stop sharing ${m.fromEmail} with ${target.name}?`, description: `Campaigns and sequences in ${target.name} stop sending from it at once.`, consequence: { kind: "access", who: target.name }, confirmLabel: "Stop sharing" },
                      () => unshare.mutate({ accountId: m.id, targetWorkspaceId: target.id }),
                    )}
                />
                <div className="min-w-0 flex-1">
                  <Label htmlFor={id} className="block truncate text-[13px] font-medium" title={m.fromEmail}>{m.fromEmail}</Label>
                  <p className="text-xs text-muted-foreground">
                    {m.cannot ?? (
                      <>
                        {m.enabled ? "On" : "Switched off here, so nobody can send from it"} · up to {m.dailySendLimit} a day
                        {elsewhere.length > 0 && ` · also shared with ${elsewhere.join(", ")}`}
                      </>
                    )}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {left.length > 1 && (
        <Button variant="outline" size="sm" disabled={busy} onClick={() => ask(left)}>
          {share.isPending && <Loader2 className="size-3.5 animate-spin" />} Share {left.length === data.own.length ? `all ${left.length}` : `the other ${left.length}`} with {target.name}
        </Button>
      )}
    </section>
  );
}

function BorrowedMailboxesCard({ here, data }: { here: string; data: Overview }) {
  const refresh = useSharingRefresh();
  const stop = trpc.sendingAccounts.delete.useMutation({
    onSuccess: () => { void refresh(); toast.success("No longer using that mailbox"); },
    onError: (e) => toast.error(e.message || "Could not stop using it"),
  });
  if (data.borrowed.length === 0) return null;
  return (
    <section className="max-w-3xl rounded-xl border border-border/70 bg-card p-5 shadow-sm space-y-3" aria-labelledby="borrowed-mailboxes">
      <h2 id="borrowed-mailboxes" className="text-sm font-semibold">Mailboxes shared with {here}</h2>
      <ul className="divide-y divide-border/60">
        {data.borrowed.map((m) => (
          <li key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5">
            <div className="min-w-0 flex-1 basis-52">
              <p className="truncate text-[13px] font-medium" title={m.fromEmail}>{m.fromEmail}</p>
              <p className="text-xs text-muted-foreground">From {m.from} · {m.enabled ? "on" : "off"} · up to {m.dailySendLimit} a day</p>
            </div>
            <Button variant="outline" size="sm" disabled={stop.isPending} onClick={() => confirmAction(removeMailboxQuestion({ fromEmail: m.fromEmail, sharedBy: m.from }, "Remove"), () => stop.mutate({ id: m.id }))}>
              Stop using
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
