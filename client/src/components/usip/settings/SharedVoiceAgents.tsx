/**
 * Voice agents shared between workspaces, on Settings → Sharing (owner,
 * 2027-01-02: "Allow me to share the Voice Agents from LSI Media workspace to
 * other workspaces"; services/lentVoiceAgents). Laid out like mailboxes and
 * keys there: a row for each agent, a column for each workspace.
 */
import { AudioLines } from "lucide-react";
import { toast } from "sonner";
import { formatPhone } from "@shared/phoneFormat";
import { trpc, type RouterOutputs } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { confirmAction, type ConfirmOptions } from "@/components/usip/Common";
import { ShareGrid } from "./ShareGrid";

type Overview = RouterOutputs["workspaceSharing"]["voiceAgents"];
type Lendable = Overview["own"][number];
type Target = Overview["workspaces"][number];

const count = (n: number) => `${n} voice agent${n === 1 ? "" : "s"}`;
const phones = (numbers: string[]) => numbers.length === 0 ? "no number yet, so it can't call" : `${formatPhone(numbers[0]!)}${numbers.length > 1 ? ` + ${numbers.length - 1} more` : ""}`;

/** What is said before voice agents are shared: who pays, whom it speaks for, and what to read through first. */
export function shareAgentsQuestion(here: string, pausedHere: boolean, target: Target, agents: Lendable[]): ConfirmOptions {
  const one = agents.length === 1 ? agents[0]! : null;
  const it = one ? "it" : "them";
  const through = agents.find((a) => a.transferNumber)?.transferNumber;
  const namesUs = agents.some((a) => a.namesUs);
  return {
    title: one ? `Share ${one.name} with ${target.name}?` : `Share ${count(agents.length)} with ${target.name}?`,
    description: (
      <span className="block space-y-2">
        <span className="block">
          {target.name} can call its own people with {it}, and {one ? "it speaks" : "they speak"} for {target.name}. Each call is approved there first. It goes out from {here}'s
          number, {here}'s phone and voice accounts pay for it, and it counts toward {here}'s calling limits.
        </span>
        <span className="block font-medium text-foreground">
          {one ? "It starts" : "They start"} with what {here} tells {it} to say{namesUs ? `, which names ${here}` : ""}. Read that through in {target.name}, under Settings → Voice agents, before approving a call.
        </span>
        <span className="block">
          Somebody who rings the number back reaches whichever workspace called them last.{through ? ` Callers who ask for a person are put through to ${formatPhone(through)}, until ${target.name} sets its own phone.` : ""}
        </span>
        {pausedHere && !target.paused && (
          <span className="block font-medium text-foreground">{here}'s AI calls are paused and {target.name}'s are not, so {target.name} can call while {here} waits.</span>
        )}
      </span>
    ),
    consequence: { kind: "reversible", undo: "untick to stop sharing" },
    confirmLabel: one ? "Share voice agent" : "Share voice agents",
    destructive: false,
  };
}

/** What is asked before a workspace loses voice agents it was lent. */
export function stopAgentsQuestion(target: { name: string }, agents: Lendable[]): ConfirmOptions {
  const one = agents.length === 1 ? agents[0]! : null;
  return {
    title: `Stop sharing ${one ? one.name : count(agents.length)} with ${target.name}?`,
    description: `${target.name} can't call with ${one ? "it" : "them"} any more, and what it changed about ${one ? "it" : "them"} is gone. Approved calls that have not gone out yet wait there for another agent. Its call log stays.`,
    consequence: { kind: "access", who: target.name },
    confirmLabel: "Stop sharing",
  };
}

/** What is asked before a voice agent goes from this workspace: a borrowed one is let go, a lent one goes for everybody. */
export function removeAgentQuestion(a: { name: string; sharedBy?: string | null; sharedWith?: string[] | null }): ConfirmOptions {
  if (a.sharedBy) {
    return {
      title: `Stop using ${a.name}?`,
      description: `Approved calls with it wait for another agent, and what was changed about it here is gone. It stays in ${a.sharedBy}, which can share it again. Its call history here is kept.`,
      confirmLabel: "Stop using",
    };
  }
  const others = a.sharedWith?.length ? ` ${a.sharedWith.join(", ")} ${a.sharedWith.length > 1 ? "lose" : "loses"} it too.` : "";
  return { title: `Delete ${a.name}?`, description: `Its call history is kept.${others}`, confirmLabel: "Delete" };
}

function useAgentRefresh() {
  const utils = trpc.useUtils();
  return () => Promise.all([utils.workspaceSharing.voiceAgents.invalidate(), utils.voiceAgents.invalidate()]);
}

/** This workspace's voice agents, and who else may call with them. */
export function VoiceAgentSharingCard({ here }: { here: string }) {
  const refresh = useAgentRefresh();
  const overview = trpc.workspaceSharing.voiceAgents.useQuery();
  const data = overview.data;
  const nameOf = (id: number) => data?.workspaces.find((w) => w.id === id)?.name ?? "The other workspace";
  const share = trpc.workspaceSharing.shareVoiceAgents.useMutation({
    onSuccess: (r, asked) => {
      void refresh();
      if (r.shared.length > 0) toast.success(`${nameOf(asked.targetWorkspaceId)} can now call with ${r.shared.length === 1 ? r.shared[0] : count(r.shared.length)}`);
      for (const why of Array.from(new Set(r.refused))) toast.error(why);
    },
    onError: (e) => toast.error(e.message || "Could not share"),
  });
  const unshare = trpc.workspaceSharing.unshareVoiceAgents.useMutation({
    onSuccess: () => { void refresh(); toast.success("Sharing stopped"); },
    onError: (e) => toast.error(e.message || "Could not stop sharing"),
  });
  const lacking = data ? [data.lacks.phoneAccount && "a phone account", data.lacks.voiceKey && "an xAI key of its own"].filter(Boolean).join(" and ") : "";

  return (
    <section className="max-w-3xl rounded-xl border border-border/70 bg-card p-5 shadow-sm space-y-4" aria-labelledby="share-voice-agents">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 rounded-lg bg-primary/10 p-2"><AudioLines className="size-4 text-primary" /></div>
        <div className="min-w-0 flex-1">
          <h2 id="share-voice-agents" className="text-sm font-semibold">Voice agents</h2>
          <p className="text-xs text-muted-foreground">
            Tick a workspace to let it call its own people with a voice agent. The calls go out from {here}'s numbers and {here}'s
            accounts pay for them. Its numbers and its on/off switch here apply everywhere; what it says can be changed in each
            workspace. Somebody who asks one of them not to be called is left alone by the others.
          </p>
        </div>
      </div>
      {!data ? (
        overview.error
          ? <p role="alert" className="text-xs text-destructive">Could not load the voice agents: {overview.error.message}</p>
          : <p className="text-xs text-muted-foreground">Loading voice agents</p>
      ) : data.own.length === 0 ? (
        <p className="text-xs text-muted-foreground">{here} has no voice agent of its own to share yet. Create one under Settings → Voice agents.</p>
      ) : (
        <>
          {lacking && (
            <p role="status" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
              {here} doesn't have {lacking} yet. Calls with a shared agent wait until it does, under Settings → Voice agents.
            </p>
          )}
          <ShareGrid
            id="voice-agent" heading="Voice agent" all={`All ${count(data.own.length)}`} workspaces={data.workspaces} busy={share.isPending || unshare.isPending}
            rows={data.own.map((a) => {
              const changed = a.sharedWith.filter((s) => s.ownWords).map((s) => s.name);
              return {
                id: String(a.id), title: a.name,
                note: a.cannot ?? `${a.active ? "On" : "Paused here, so nobody can call with it"} · ${phones(a.numbers)}${changed.length ? ` · says its own words in ${changed.join(", ")}` : ""}`,
                on: (w) => a.sharedWith.some((s) => s.workspaceId === w.id),
                whyNot: () => a.cannot,
              };
            })}
            onTick={(w, ids, on) => {
              const target = data.workspaces.find((x) => x.id === w.id)!;
              const agents = data.own.filter((a) => ids.includes(String(a.id)));
              const change = { agentIds: agents.map((a) => a.id), targetWorkspaceId: target.id };
              if (on) confirmAction(shareAgentsQuestion(here, data.pausedHere, target, agents), () => share.mutate(change));
              else confirmAction(stopAgentsQuestion(target, agents), () => unshare.mutate(change));
            }}
          />
        </>
      )}
    </section>
  );
}

/** The voice agents other workspaces let this one call with. */
export function BorrowedVoiceAgentsCard({ here }: { here: string }) {
  const refresh = useAgentRefresh();
  const overview = trpc.workspaceSharing.voiceAgents.useQuery();
  const stop = trpc.voiceAgents.remove.useMutation({
    onSuccess: () => { void refresh(); toast.success("No longer using that voice agent"); },
    onError: (e) => toast.error(e.message || "Could not stop using it"),
  });
  const borrowed = overview.data?.borrowed ?? [];
  if (borrowed.length === 0) return null;
  return (
    <section className="max-w-3xl rounded-xl border border-border/70 bg-card p-5 shadow-sm space-y-3" aria-labelledby="borrowed-voice-agents">
      <h2 id="borrowed-voice-agents" className="text-sm font-semibold">Voice agents shared with {here}</h2>
      <ul className="divide-y divide-border/60">
        {borrowed.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5">
            <div className="min-w-0 flex-1 basis-52">
              <p className="truncate text-[13px] font-medium" title={a.name}>{a.name}</p>
              <p className="text-xs text-muted-foreground">From {a.from} · {a.active ? "on" : "paused"} · {phones(a.numbers)}</p>
            </div>
            <Button variant="outline" size="sm" disabled={stop.isPending} onClick={() => confirmAction(removeAgentQuestion({ name: a.name, sharedBy: a.from }), () => stop.mutate({ id: a.id }))}>
              Stop using
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
