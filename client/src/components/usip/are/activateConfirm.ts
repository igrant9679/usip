/**
 * Activate asks first (audit 2026-10-20, A52).
 *
 * One click on Activate started real sending, from the campaign page and from
 * the campaign list alike, with nothing saying so. Both now go through this:
 * a confirm that says it starts sending, in which mode, up to what cap, inside
 * which window, and that nothing goes while outbound is paused for the
 * workspace. Pausing needs no confirm: it only ever sends less.
 *
 * And it checks first (F15): the campaign's pre-flight (are.campaigns.
 * preflight) is read before the confirm. What would make the campaign fail —
 * nothing to send email from, a LinkedIn-only campaign with no account, no
 * one to send to — is listed and Activate is not offered; what only weakens
 * it is listed beside the confirm. The server refuses the same blockers, so
 * a stale page cannot get past them.
 *
 * useCampaignSwitch is the whole of it: every Start and Pause in the app goes
 * through that hook (2026-12-31), and the words are @shared/campaignStart's,
 * which Elsie's card reads too.
 */
import { createElement, type ReactNode } from "react";
import { confirmAction } from "@/components/usip/Common";
import { trpc } from "@/lib/trpc";
import { WORTH_KNOWING, activateDialog, type ActivatingCampaign, type PreflightLine, type SendWindowFacts } from "@shared/campaignStart";
import type { InLine } from "@shared/campaignInLine";
import { invalidateCampaignReads } from "@/lib/entityCache";
import { askLaunchOnUtc } from "./launchTimezone";
import { useRef } from "react";
import { toast } from "sonner";

function dialogBody(lead: string, lines: string[], heading?: string, who?: string | null): ReactNode {
  if (lines.length === 0 && !who) return lead;
  return createElement("span", { className: "block space-y-2" },
    who ? createElement("span", { className: "block font-medium text-foreground" }, who) : null,
    createElement("span", { className: "block" }, lead),
    heading && lines.length ? createElement("span", { className: "block font-medium text-foreground" }, heading) : null,
    lines.length ? createElement("span", { className: "block space-y-1" },
      ...lines.map((l, i) => createElement("span", { key: i, className: "block" }, `• ${l}`))) : null,
  );
}

/** The confirm every Activate button raises; `onYes` runs only after a yes. */
function useConfirmActivate(): (c: ActivatingCampaign, onYes: () => void) => void {
  const settings = trpc.settings.get.useQuery(undefined, { staleTime: 60_000 });
  const utils = trpc.useUtils();
  return (c, onYes) => {
    const ask = (checks: PreflightLine[] | null, inLine?: InLine | null) => {
      const d = activateDialog(c, settings.data as SendWindowFacts | undefined, checks, inLine);
      if (d.blocked) {
        confirmAction({ title: d.title, description: dialogBody(d.lead, d.lines), confirmLabel: d.confirmLabel, cancelLabel: "Close", destructive: false }, () => {});
        return;
      }
      confirmAction({
        title: d.title,
        description: dialogBody(d.lead, d.lines, WORTH_KNOWING, d.who),
        confirmLabel: d.confirmLabel,
        destructive: false,
      }, onYes);
    };
    if (c.id == null) { ask(null); return; }
    // Fresh each time: a mailbox added a minute ago counts.
    utils.are.campaigns.preflight.fetch({ id: c.id }, { staleTime: 0 }).then((r) => ask(r.checks, r.inLine), () => ask(null));
  };
}

/**
 * Start or pause a campaign: the one way every page does it. Start asks first;
 * a first launch on the UTC default asks about the zone (A31), and a yes sends
 * it again with confirmTimezone. Pausing only ever sends less, so it just does.
 */
export function useCampaignSwitch() {
  const utils = trpc.useUtils();
  const confirmActivate = useConfirmActivate();
  const retry = useRef<((v: { id: number; status: "active" | "paused"; confirmTimezone?: boolean }) => void) | null>(null);
  const setStatus = trpc.are.campaigns.setStatus.useMutation({
    onSuccess: (_r, vars) => {
      toast.success(vars.status === "active" ? "Campaign activated. The engine picks it up within 3 minutes." : "Campaign paused. Nothing more is sent from it.");
      invalidateCampaignReads(utils);
    },
    onError: (e, vars) => {
      if (askLaunchOnUtc(e.message, () => retry.current?.({ id: vars.id, status: "active", confirmTimezone: true }))) return;
      toast.error(e.message);
    },
  });
  retry.current = setStatus.mutate;
  return {
    isPending: setStatus.isPending,
    start: (c: ActivatingCampaign & { id: number }) => confirmActivate(c, () => setStatus.mutate({ id: c.id, status: "active" })),
    pause: (id: number) => setStatus.mutate({ id, status: "paused" }),
  };
}
