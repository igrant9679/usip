/**
 * Settings → Sharing: what this workspace shares with another one, and what it
 * uses of another's (owner, 2026-12-31: "I'd like for CommunityForce workspace
 * to be able to share it's settings (including email senders) with the new
 * FundMyOrg workspace"). Mailboxes: services/lentMailboxes, through
 * trpc.workspaceSharing. Voice agents: SharedVoiceAgents. Settings:
 * SharedSettings. Keys: KeySharingCard, which also stands on Integrations and
 * Data sources.
 *
 * All of them are laid out alike: a row for what there is, a column for each
 * workspace, a tick where they meet (ShareGrid).
 */
import { Loader2, Mail } from "lucide-react";
import { toast } from "sonner";
import { trpc, type RouterOutputs } from "@/lib/trpc";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";
import { Button } from "@/components/ui/button";
import { confirmAction, type ConfirmOptions } from "@/components/usip/Common";
import { KeySharingCard } from "./KeySharingCard";
import { removeMailboxQuestion } from "./SharedMailbox";
import { FollowedSettingsCard, SettingsSharingCard } from "./SharedSettings";
import { BorrowedVoiceAgentsCard, VoiceAgentSharingCard } from "./SharedVoiceAgents";
import { ShareGrid } from "./ShareGrid";

type Overview = RouterOutputs["workspaceSharing"]["mailboxes"];
type Lendable = Overview["own"][number];
type Target = Overview["workspaces"][number];

const count = (n: number) => `${n} mailbox${n === 1 ? "" : "es"}`;

/** What is said before mailboxes are shared: who may send, where answers go, and what a pause here does not hold. */
export function shareMailboxesQuestion(here: string, pausedHere: boolean, target: Target, boxes: Lendable[]) {
  const one = boxes.length === 1 ? boxes[0]! : null;
  const it = one ? "it" : "them";
  const inbox = boxes.some((b) => b.answers.to === "address" && b.answers.orInbox) ? ` Once ${target.name} clears that Reply-to on its Sending accounts page, they come to its own Inbox in Velocity.` : "";
  const answers = one
    ? one.answers.to === "address" ? `Answers go to ${one.answers.address}, as now, until ${target.name} sets its own Reply-to.${inbox}`
      : one.answers.to === "inbox" ? `Answers come to ${target.name}'s own Inbox in Velocity.`
        : `Answers go to ${one.fromEmail}, until ${target.name} sets its own Reply-to.`
    : boxes.every((b) => b.answers.to === "inbox") ? `Answers come to ${target.name}'s own Inbox in Velocity.`
      : `Answers go where each mailbox sends them now, until ${target.name} sets its own Reply-to.${inbox}`;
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

/** What is asked before a workspace loses mailboxes it was lent. */
export function stopMailboxesQuestion(target: Target, boxes: Lendable[]): ConfirmOptions {
  const one = boxes.length === 1 ? boxes[0]! : null;
  return {
    title: `Stop sharing ${one ? one.fromEmail : count(boxes.length)} with ${target.name}?`,
    description: `Campaigns and sequences in ${target.name} stop sending from ${one ? "it" : "them"} at once.${boxes.some((b) => b.answers.to === "inbox") ? " Answers to what it already sent still come to its Inbox." : ""}`,
    consequence: { kind: "access", who: target.name },
    confirmLabel: "Stop sharing",
  };
}

export function SharingSection() {
  const { isAdmin } = useWorkspaceRole();
  const { current } = useWorkspace();
  const here = current?.name ?? "This workspace";
  const overview = trpc.workspaceSharing.mailboxes.useQuery(undefined, { enabled: isAdmin });
  const others = overview.data?.workspaces ?? [];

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
          {others.length > 0 ? (
            <>
              <MailboxSharingCard here={here} data={overview.data} />
              <VoiceAgentSharingCard here={here} />
              <SettingsSharingCard here={here} workspaces={others} />
            </>
          ) : (
            <p className="max-w-3xl text-[13px] text-muted-foreground">You are not an admin of any other workspace, so there is nobody to share with yet.</p>
          )}
          <BorrowedMailboxesCard here={here} data={overview.data} />
          <BorrowedVoiceAgentsCard here={here} />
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

function MailboxSharingCard({ here, data }: { here: string; data: Overview }) {
  const refresh = useSharingRefresh();
  const nameOf = (id: number) => data.workspaces.find((w) => w.id === id)?.name ?? "The other workspace";
  const share = trpc.workspaceSharing.shareMailboxes.useMutation({
    onSuccess: (r, asked) => {
      void refresh();
      if (r.shared.length > 0) toast.success(`${nameOf(asked.targetWorkspaceId)} can now send from ${r.shared.length === 1 ? r.shared[0] : count(r.shared.length)}`);
      for (const why of Array.from(new Set(r.refused))) toast.error(why);
    },
    onError: (e) => toast.error(e.message || "Could not share"),
  });
  const unshare = trpc.workspaceSharing.unshareMailboxes.useMutation({
    onSuccess: () => { void refresh(); toast.success("Sharing stopped"); },
    onError: (e) => toast.error(e.message || "Could not stop sharing"),
  });
  const tick = (w: { id: number }, ids: string[], on: boolean) => {
    const target = data.workspaces.find((x) => x.id === w.id)!;
    const boxes = data.own.filter((m) => ids.includes(String(m.id)));
    const change = { accountIds: boxes.map((b) => b.id), targetWorkspaceId: target.id };
    if (on) confirmAction(shareMailboxesQuestion(here, data.pausedHere, target, boxes), () => share.mutate(change));
    else confirmAction(stopMailboxesQuestion(target, boxes), () => unshare.mutate(change));
  };

  return (
    <section className="max-w-3xl rounded-xl border border-border/70 bg-card p-5 shadow-sm space-y-4" aria-labelledby="share-mailboxes">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 rounded-lg bg-primary/10 p-2"><Mail className="size-4 text-primary" /></div>
        <div className="min-w-0 flex-1">
          <h2 id="share-mailboxes" className="text-sm font-semibold">Mailboxes</h2>
          <p className="text-xs text-muted-foreground">
            Tick a workspace to let it send from a mailbox. The mailbox stays {here}'s: nobody else sees its key or password, and
            its limits and its on/off switch here apply everywhere. The limits count what all of them send together, and
            somebody who unsubscribes from one is left alone by the others.
          </p>
        </div>
      </div>
      {data.own.length === 0 ? (
        <p className="text-xs text-muted-foreground">{here} has no mailbox of its own to share yet. Add one under Settings → Mailboxes.</p>
      ) : (
        <ShareGrid
          id="mailbox" heading="Mailbox" all={`All ${count(data.own.length)}`} workspaces={data.workspaces} busy={share.isPending || unshare.isPending}
          rows={data.own.map((m) => ({
            id: String(m.id), title: m.fromEmail,
            note: m.cannot ?? `${m.enabled ? "On" : "Switched off here, so nobody can send from it"} · up to ${m.dailySendLimit} a day`,
            on: (w) => m.sharedWith.some((s) => s.workspaceId === w.id),
            whyNot: () => m.cannot,
          }))}
          onTick={tick}
        />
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
