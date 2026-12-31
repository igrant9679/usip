/**
 * On a page that edits settings: says when they follow another workspace
 * (owner, 2026-12-31; services/sharedSettings), so nobody types a change the
 * server then refuses. Nothing where nothing is followed.
 */
import { Link } from "wouter";
import { Share2 } from "lucide-react";
import type { SettingGroupId } from "@shared/settingGroups";
import { trpc } from "@/lib/trpc";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";
import { cn } from "@/lib/utils";

export function FollowsNote({ groups, className }: { groups: SettingGroupId[]; className?: string }) {
  const { isAdmin } = useWorkspaceRole();
  const q = trpc.workspaceSharing.followed.useQuery(undefined, { staleTime: 60_000 });
  const mine = (Array.isArray(q.data) ? q.data : []).filter((f) => groups.includes(f.group));
  if (mine.length === 0) return null;
  return (
    <div role="note" className={cn("flex items-start gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-[13px]", className)}>
      <Share2 className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
      <div className="min-w-0 space-y-0.5">
        {Array.from(new Set(mine.map((f) => f.from))).map((from) => {
          const labels = mine.filter((f) => f.from === from).map((f) => `“${f.label}”`);
          return (
            <p key={from}>
              {labels.length > 1 ? `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)} follow` : `${labels[0]} follows`} {from}, so {labels.length > 1 ? "they are" : "it is"} changed there.
              {isAdmin && <> To change {labels.length > 1 ? "them" : "it"} here, stop following under <Link href="/v2/settings/sharing" className="font-medium underline underline-offset-2">Sharing</Link>.</>}
            </p>
          );
        })}
      </div>
    </div>
  );
}
