/**
 * membershipNotices — the emails about an ended membership (Terms, section 17):
 *
 *   ended         it is over: read-only until which day
 *   delete-soon   seven days before the workspace is due for deletion; late
 *                 when it could not go out in time, and then the deletion
 *                 waits for it (deletableFrom)
 *   deleted       it has been deleted (services/workspaceDeletion)
 *
 * An hourly sweep. Each notice is claimed per workspace and person before it
 * is sent (membership_notices), so two servers never send one twice, and the
 * claim is given back when the mail did not go out, to be tried again in an
 * hour. Someone with several workspaces on one plan gets one email that names
 * them all. A membership that ended long before the sweep first ran is told
 * only what is still ahead of it.
 *
 * Sent from the platform's own sender, since the ended workspace has stopped,
 * and not while that workspace's email is paused.
 */
import { and, eq, inArray } from "drizzle-orm";
import { membershipNotices } from "../../drizzle/schema";
import { DEFAULT_MEMBERSHIP_SITE_URL, DELETE_WARNING_DAYS, READ_ONLY_DAYS, deletionWarningAt, membershipDay, membershipSiteUrl, type ReadOnlyWindow } from "@shared/membership";
import { escapeHtml } from "@shared/escapeHtml";
import { getDb } from "../db";
import { isDuplicateKeyError } from "./dbWriteError";
import { endedWorkspaces, type EndedWorkspace } from "./endedMembership";

export type NoticeKind = "ended" | "delete-soon";

export function noticeKey(kind: NoticeKind, w: Pick<EndedWorkspace, "window">): string {
  return `${kind}:${w.window.endedAt.getTime()}`;
}

/** What this workspace's people should have been told by now. The warning is still owed after the read-only days: nothing is deleted without it. */
export function noticeDue(w: Pick<EndedWorkspace, "window">, now: Date): NoticeKind {
  return now >= deletionWarningAt(w.window) ? "delete-soon" : "ended";
}

/** The first moment it may be deleted: its read-only days over, and the warning seven days old. */
export function deletableFrom(w: ReadOnlyWindow, warnedAt: Date): Date {
  return new Date(Math.max(w.until.getTime(), warnedAt.getTime() + DELETE_WARNING_DAYS * 86_400_000));
}

/** ".invalid" addresses (made-up accounts) can never receive mail. */
export const reachable = (email: string) => !/\.invalid$/i.test(email.trim());

type Mail = { subject: string; html: string; text: string };

export function noticeMail(kind: NoticeKind, input: { name: string | null; list: Array<Pick<EndedWorkspace, "name" | "window">>; appUrl: string; renewUrl: string; now: Date }): Mail {
  const { list, appUrl, renewUrl } = input;
  const one = list.length === 1;
  const over = list.some((w) => input.now >= w.window.until);
  // A warning that goes out late still gives its seven days.
  const last = (w: Pick<EndedWorkspace, "window">) => (kind === "ended" ? w.window.until : deletableFrom(w.window, input.now));
  // Several closed on different days: the first day is the one that matters.
  const day = membershipDay(new Date(Math.min(...list.map((w) => last(w).getTime()))));
  const subject = kind === "ended"
    ? `Your Velocity membership has ended: read-only until ${day}`
    : `Your Velocity workspace${one ? "" : "s"} will be due for deletion on ${day}`;
  const intro = kind === "ended"
    ? `Your membership has ended. ${one ? "This workspace is" : "These workspaces are"} now read-only for ${READ_ONLY_DAYS} days: you can open ${one ? "it" : "them"} and export your data, but nothing can be changed, and all automatic work has stopped.`
    : `Your membership ended, and the ${READ_ONLY_DAYS} read-only days are ${over ? "" : "nearly "}over. Export anything you want to keep before the date below.`;
  const after = `After that date we delete ${one ? "the workspace's" : "each workspace's"} data and every key stored in it. That cannot be undone.`;
  const renew = "If you renew before then, everything opens again as you left it.";
  const items = list.map((w) => ({ name: w.name, line: `${kind === "ended" ? "read-only" : "open to read and export"} until ${membershipDay(last(w))}` }));
  const hello = `Hi ${input.name?.trim() || "there"},`;
  const p = (t: string) => `<p style="margin:0 0 16px;color:#475569;font-size:14px">${t}</p>`;
  return {
    subject,
    text: [hello, intro, items.map((i) => `- ${i.name}: ${i.line}`).join("\n"), after, renew, `Open Velocity: ${appUrl}`, `Renew: ${renewUrl}`].join("\n\n"),
    html: `
<div style="font-family:system-ui,Segoe UI,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#0f172a">
  ${p(escapeHtml(hello))}
  ${p(intro)}
  <ul style="margin:0 0 16px;padding-left:20px;font-size:14px">${items.map((i) => `<li><strong>${escapeHtml(i.name)}</strong>: ${i.line}</li>`).join("")}</ul>
  ${p(after)}
  ${p(renew)}
  <p style="margin:24px 0"><a href="${escapeHtml(appUrl)}" style="display:inline-block;background:#0f766e;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px">Open Velocity</a></p>
  <p style="margin:0;font-size:14px"><a href="${escapeHtml(renewUrl)}" style="color:#0f766e">Renew your membership</a></p>
</div>`,
  };
}

/** Claim one notice for one person. False when it was claimed before, here or on another server. */
async function claimNotice(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, row: { workspaceId: number; userId: number; noticeKey: string }): Promise<boolean> {
  const [had] = await db.select({ id: membershipNotices.id }).from(membershipNotices)
    .where(and(eq(membershipNotices.workspaceId, row.workspaceId), eq(membershipNotices.userId, row.userId), eq(membershipNotices.noticeKey, row.noticeKey)))
    .limit(1);
  if (had) return false;
  try {
    await db.insert(membershipNotices).values(row);
    return true;
  } catch (e) {
    if (isDuplicateKeyError(e)) return false;
    throw e;
  }
}

/** The workspace these emails go out from, or null while there is none or its email is paused (tried again in an hour). */
export async function platformSender(db: NonNullable<Awaited<ReturnType<typeof getDb>>>): Promise<number | null> {
  const { platformSenderWorkspace } = await import("./accountEmailVerification");
  const sender = await platformSenderWorkspace(db);
  if (sender == null) {
    console.error("[MembershipNotices] nobody was told: no platform workspace to send from");
    return null;
  }
  const { isOutboundPaused } = await import("./outboundPause");
  return (await isOutboundPaused(sender)) ? null : sender;
}

/** One pass. Returns how many emails went out and how many failed (tried again next time). */
export async function sweepMembershipNotices(now: Date = new Date()): Promise<{ sent: number; failed: number }> {
  const out = { sent: 0, failed: 0 };
  const db = await getDb();
  if (!db) return out;
  const wanted = new Map<string, { kind: NoticeKind; userId: number; email: string; name: string | null; list: EndedWorkspace[] }>();
  for (const w of await endedWorkspaces(now)) {
    const kind = noticeDue(w, now);
    for (const person of w.people) {
      if (!reachable(person.email)) continue;
      const k = `${kind}|${person.userId}`;
      const entry = wanted.get(k) ?? { kind, ...person, list: [] };
      entry.list.push(w);
      wanted.set(k, entry);
    }
  }
  if (wanted.size === 0) return out;

  const sender = await platformSender(db);
  if (sender == null) return out;
  const { sendSystemEmail } = await import("../emailDelivery");
  const { appUrl } = await import("../appUrl");

  for (const { kind, userId, email, name, list } of Array.from(wanted.values())) {
    const mine: EndedWorkspace[] = [];
    const giveBack = async () => {
      for (const w of mine) {
        await db.delete(membershipNotices).where(and(
          eq(membershipNotices.workspaceId, w.id), eq(membershipNotices.userId, userId), eq(membershipNotices.noticeKey, noticeKey(kind, w)),
        ));
      }
    };
    try {
      for (const w of list) if (await claimNotice(db, { workspaceId: w.id, userId, noticeKey: noticeKey(kind, w) })) mine.push(w);
      if (mine.length === 0) continue;
      const mail = noticeMail(kind, { name, list: mine, appUrl: appUrl("/"), renewUrl: membershipSiteUrl(process.env) ?? DEFAULT_MEMBERSHIP_SITE_URL, now });
      const res = await sendSystemEmail(sender, { to: email, ...mail, logLabel: "Ended membership" });
      if (!res.ok) throw new Error(res.reason);
      out.sent++;
    } catch (e) {
      out.failed++;
      console.error(`[MembershipNotices] ${kind} to user ${userId} did not go out:`, (e as Error).message);
      await giveBack().catch((err: unknown) => console.error("[MembershipNotices] could not give a claim back:", (err as Error).message));
    }
  }
  return out;
}

/** Which notices went out for these workspaces, and when: for the platform owner's list. */
export async function noticesSent(list: EndedWorkspace[]): Promise<Map<number, { ended: Date | null; deleteSoon: Date | null }>> {
  const out = new Map<number, { ended: Date | null; deleteSoon: Date | null }>();
  const db = await getDb();
  if (!db || list.length === 0) return out;
  const rows = await db.select().from(membershipNotices).where(inArray(membershipNotices.workspaceId, list.map((w) => w.id)));
  for (const w of list) {
    const first = (kind: NoticeKind) => rows
      .filter((r) => r.workspaceId === w.id && r.noticeKey === noticeKey(kind, w))
      .map((r) => r.createdAt)
      .sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
    out.set(w.id, { ended: first("ended"), deleteSoon: first("delete-soon") });
  }
  return out;
}
