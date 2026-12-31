/**
 * Social — the real LinkedIn network surface, powered by Unipile.
 *
 * Scope: this page supports LEAD GENERATION — seeing who you've invited, who
 * you're connected to, and engaging a prospect's posts to warm them before an
 * invite (the same tactic Social Autopilot uses). Accounts are connected in
 * Settings › Social accounts.
 *
 * HISTORY: this page used to be "Social Publishing" — a scheduling queue,
 * calendar, accounts tab and analytics dashboard built on the `socialRouter`
 * stub (`social_accounts` / `social_posts`). That system was fake end-to-end:
 * `connectAccount` wrote a placeholder token and toasted "Connected (stub)",
 * `publishNowStub` invented impressions/engagements/clicks, and those numbers
 * were then aggregated into both the social analytics tab AND campaign
 * analytics as if they were real. All of it was removed (user-directed) —
 * only the genuine Unipile features below remain.
 */
import { Button } from "@/components/ui/button";
import { LINKEDIN_STRIP } from "@/lib/pageStrips";
import { EmptyState, PageHeader, Shell, SubNav } from "@/components/usip/Shell";
import { SendingStatusBar } from "@/components/usip/SendingStatusBar";
import { ConfirmButton, Section, StatusPill, confirmAction, fmtDate } from "@/components/usip/Common";
import { trpc } from "@/lib/trpc";
import { draftSent, useKeptDraft } from "@/lib/keptDrafts";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { ExternalLink, Send, Share2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

export default function Social() {
  const utils = trpc.useUtils();

  // Pending invitations + connections (real LinkedIn via Unipile).
  const invites = trpc.unipile.listSentInvitations.useQuery({ limit: 100 } as any, { retry: false });
  const relations = trpc.unipile.listRelations.useQuery({ limit: 100 } as any, { retry: false });
  const withdraw = trpc.unipile.withdrawInvitation.useMutation({
    onSuccess: () => { utils.unipile.listSentInvitations.invalidate(); toast.success("Invitation withdrawn"); },
    onError: (e) => toast.error(e.message),
  });

  // Post engagement — warm a prospect before inviting them.
  // Up to 3,000 characters, gone after a look at another page (2026-12-31).
  // Each workspace its own: a post begun in one was in the box, ready to publish, in the next.
  const postKey = `linkedin-post:${useWorkspace().current?.id ?? ""}`;
  const [postBody, setPostBody] = useKeptDraft(postKey);
  const [engageId, setEngageId] = useState("");
  const [engagePosts, setEngagePosts] = useState<any[]>([]);
  const [engaging, setEngaging] = useState(false);
  const [commentFor, setCommentFor] = useState<string | null>(null);
  // Each post has its own, so posting one never clears what is being typed under another.
  const [commentText, setCommentText] = useKeptDraft(`linkedin-comment:${commentFor ?? ""}`);
  const createLinkedInPost = trpc.unipile.createPost.useMutation({
    onSuccess: (_r, sent) => { draftSent(postKey, sent.text); toast.success("Posted to LinkedIn"); },
    onError: (e) => toast.error(e.message.includes("PRECONDITION") ? "Connect a LinkedIn account first." : e.message),
  });
  const reactPost = trpc.unipile.reactToPost.useMutation({ onSuccess: () => toast.success("Liked"), onError: (e) => toast.error(e.message) });
  const commentPost = trpc.unipile.commentOnPost.useMutation({
    onSuccess: (_r, sent) => { draftSent(`linkedin-comment:${sent.socialId}`, sent.text); setCommentFor((open) => (open === sent.socialId ? null : open)); toast.success("Comment posted"); },
    onError: (e) => toast.error(e.message),
  });
  // Publish, comment and withdraw act on LinkedIn at once, in your name, so
  // each asks first (audit 2026-10-20, O49); Enter in the comment box posted.
  const postComment = (socialId: string) => {
    const text = commentText.trim();
    if (!text) return;
    confirmAction({
      title: "Post this comment on LinkedIn?",
      description: `It appears under their post, in your name, straight away: “${text.length > 200 ? `${text.slice(0, 200)}…` : text}”`,
      confirmLabel: "Post comment",
      destructive: false,
    }, () => commentPost.mutate({ socialId, text }));
  };
  const lookupPosts = async () => {
    if (!engageId.trim()) return;
    setEngaging(true);
    try {
      const id = engageId.trim().replace(/\/+$/, "").split("/").pop() || engageId.trim();
      const res: any = await utils.unipile.listUserPosts.fetch({ identifier: id, limit: 5 } as any);
      setEngagePosts(res?.items ?? []);
      if (!res?.items?.length) toast.info("No posts found for that profile.");
    } catch (e: any) { toast.error(e?.message || "Lookup failed"); }
    finally { setEngaging(false); }
  };

  return (
    <Shell title="LinkedIn">
      <PageHeader
        title="LinkedIn"
        description="Your sent invitations, connections, and post engagement — powered by your connected LinkedIn account. Manage accounts in Settings › Social accounts."
        pageKey="social"
        icon={<Share2 className="size-5" />}
      />
      {/* What is holding sends right now, if anything (audit 2026-10-20, U1). */}
      <SubNav items={LINKEDIN_STRIP} />
      <SendingStatusBar surface="social" />

      <div className="p-4 md:p-5 space-y-4">
        <Section title={`Pending LinkedIn invitations (${invites.data?.items?.length ?? 0})`}>
          {invites.isLoading ? (
            <div className="p-3 text-sm text-muted-foreground">Loading…</div>
          ) : invites.error ? (
            <div className="p-3 text-sm text-muted-foreground">Connect a LinkedIn account in Settings › Social accounts to see invitations.</div>
          ) : (invites.data?.items ?? []).length === 0 ? (
            <EmptyState icon={Send} title="No pending invitations" />
          ) : (
            <ul className="divide-y">
              {invites.data!.items.map((inv: any) => {
                const name = inv.invited_user_name || inv.invited_user_public_identifier || "LinkedIn member";
                const url = inv.invited_user_profile_url || (inv.invited_user_public_identifier ? `https://www.linkedin.com/in/${inv.invited_user_public_identifier}` : null);
                return (
                  <li key={inv.id} className="p-3 flex items-center gap-2 text-sm">
                    <StatusPill tone="info">linkedin</StatusPill>
                    <div className="min-w-0">
                      <div className="font-medium truncate">{name}</div>
                      {inv.message && <div className="text-xs text-muted-foreground truncate">“{inv.message}”</div>}
                    </div>
                    <div className="ml-auto flex items-center gap-1">
                      {inv.date && <span className="text-xs text-muted-foreground">{fmtDate(inv.date)}</span>}
                      {url && <a href={url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${name} on LinkedIn`} title="Open on LinkedIn" className="tap text-muted-foreground hover:text-foreground"><ExternalLink className="size-3.5" /></a>}
                      <ConfirmButton size="sm" variant="ghost" disabled={withdraw.isPending}
                        title={`Withdraw your invitation to ${name}?`}
                        description="The connection request is cancelled on LinkedIn and marked withdrawn here."
                        confirmLabel="Withdraw"
                        onConfirm={() => withdraw.mutate({
                          invitationId: String(inv.id),
                          recipient: [inv.invited_user_public_identifier, inv.invited_user].filter((v: unknown): v is string => typeof v === "string" && !!v),
                        })}>
                        Withdraw
                      </ConfirmButton>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>

        <Section title={`Connections (${relations.data?.items?.length ?? 0})`}>
          {relations.isLoading ? (
            <div className="p-3 text-sm text-muted-foreground">Loading…</div>
          ) : (relations.data?.items ?? []).length === 0 ? (
            <EmptyState icon={Share2} title="No connections loaded" />
          ) : (
            <ul className="divide-y">
              {relations.data!.items.map((r: any, i: number) => {
                const name = r.name || [r.first_name, r.last_name].filter(Boolean).join(" ") || r.public_identifier || "LinkedIn member";
                const url = r.public_profile_url || (r.public_identifier ? `https://www.linkedin.com/in/${r.public_identifier}` : null);
                return (
                  <li key={r.member_id || r.provider_id || i} className="p-3 flex items-center gap-2 text-sm">
                    <div className="min-w-0">
                      <div className="font-medium truncate">{name}</div>
                      {r.headline && <div className="text-xs text-muted-foreground truncate">{r.headline}</div>}
                    </div>
                    {url && <a href={url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${name} on LinkedIn`} title="Open on LinkedIn" className="tap ml-auto text-muted-foreground hover:text-foreground"><ExternalLink className="size-3.5" /></a>}
                  </li>
                );
              })}
            </ul>
          )}
        </Section>

        <Section title="Publish a LinkedIn post">
          <div className="p-3 space-y-2">
            <textarea aria-label="Post"
              value={postBody}
              onChange={(e) => setPostBody(e.target.value)}
              rows={4}
              maxLength={3000}
              placeholder="Share an update, insight, or a bit of thought leadership… (posts from your connected LinkedIn account)"
              className="w-full rounded-md border bg-background p-2 text-sm resize-y"
            />
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-muted-foreground">{postBody.length}/3000 · posts to your own account</span>
              <ConfirmButton size="sm" variant="default" destructive={false}
                disabled={!postBody.trim() || createLinkedInPost.isPending}
                title="Publish this post to LinkedIn?"
                description="It goes on your own LinkedIn feed, visible to your network, straight away."
                confirmLabel="Publish"
                onConfirm={() => createLinkedInPost.mutate({ text: postBody.trim() })}>
                <Send className="size-3.5 mr-1.5" /> {createLinkedInPost.isPending ? "Posting…" : "Publish"}
              </ConfirmButton>
            </div>
          </div>
        </Section>

        <Section title="Engage a prospect's posts">
          <div className="p-3 space-y-3">
            <div className="flex gap-1.5">
              <input aria-label="LinkedIn profile URL or public id"
                value={engageId}
                onChange={(e) => setEngageId(e.target.value)}
                placeholder="LinkedIn profile URL or public id (e.g. john-doe)"
                className="flex-1 rounded-md border bg-background px-2 h-9 text-sm"
                onKeyDown={(e) => { if (e.key === "Enter") lookupPosts(); }}
              />
              <Button size="sm" variant="outline" disabled={engaging} onClick={lookupPosts}>{engaging ? "Loading…" : "Find posts"}</Button>
            </div>
            {engagePosts.length > 0 && (
              <ul className="divide-y rounded-md border">
                {engagePosts.map((p: any, i: number) => {
                  const sid = p.social_id || p.id;
                  return (
                    <li key={sid || i} className="p-2.5 text-sm space-y-1.5">
                      <div className="whitespace-pre-wrap line-clamp-3 text-[13px]">{p.text || "(no text)"}</div>
                      <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                        {p.date && <span>{fmtDate(p.date)}</span>}
                        {typeof p.reaction_counter === "number" && <span>· {p.reaction_counter} reactions</span>}
                        <div className="ml-auto flex items-center gap-1">
                          <Button size="sm" variant="ghost" className="h-7" disabled={!sid || reactPost.isPending} onClick={() => sid && reactPost.mutate({ socialId: String(sid) })}>👍 Like</Button>
                          <Button size="sm" variant="ghost" className="h-7" disabled={!sid} onClick={() => setCommentFor(String(sid))}>💬 Comment</Button>
                        </div>
                      </div>
                      {commentFor === String(sid) && (
                        <div className="flex gap-1.5 pt-1">
                          <input aria-label="Comment" value={commentText} onChange={(e) => setCommentText(e.target.value)} placeholder="Write a comment…" className="flex-1 rounded-md border bg-background px-2 h-8 text-sm" onKeyDown={(e) => { if (e.key === "Enter" && commentText.trim()) { e.preventDefault(); postComment(String(sid)); } }} />
                          <Button size="sm" className="h-8" disabled={!commentText.trim() || commentPost.isPending} onClick={() => postComment(String(sid))}>Post</Button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </Section>
      </div>
    </Shell>
  );
}
