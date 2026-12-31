/**
 * How a mailbox shared between workspaces is marked and let go (owner,
 * 2026-12-31; services/lentMailboxes): the same words on Settings → Mailboxes
 * and Settings → Sending accounts.
 */
import { Share2 } from "lucide-react";
import type { ConfirmOptions } from "@/components/usip/Common";

type Mailbox = { name?: string | null; fromEmail: string; sharedBy?: string | null; sharedWith?: string[] | null };

/** "Shared by CommunityForce" on a borrowed mailbox, "Shared with FundMyOrg" on a lent one, nothing on any other. */
export function SharedMark({ by, with: lentTo }: { by?: string | null; with?: string[] | null }) {
  const text = by ? `Shared by ${by}` : lentTo?.length ? `Shared with ${lentTo.join(", ")}` : null;
  if (!text) return null;
  return (
    <span title={text} className="inline-flex max-w-56 items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
      <Share2 className="size-3 shrink-0" aria-hidden /> <span className="truncate">{text}</span>
    </span>
  );
}

/** What is asked before a mailbox goes from this workspace. */
export function removeMailboxQuestion(a: Mailbox, verb: "Unlink" | "Remove"): ConfirmOptions {
  if (a.sharedBy) {
    return {
      title: `Stop using ${a.fromEmail}?`,
      description: `Campaigns and sequences here stop sending from it. It stays in ${a.sharedBy}, which can share it again.`,
      confirmLabel: "Stop using",
    };
  }
  const others = a.sharedWith?.length ? ` ${a.sharedWith.join(", ")} ${a.sharedWith.length > 1 ? "lose" : "loses"} it too.` : "";
  return {
    title: `${verb} ${a.fromEmail}?`,
    description: `Campaigns and sequences using this mailbox stop sending from it.${others} This cannot be undone.`,
    confirmLabel: verb,
  };
}
