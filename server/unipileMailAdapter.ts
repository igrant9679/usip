/**
 * UnipileMailAdapter — implements EmailAdapter against Unipile's email API.
 *
 * Phase 2 (this file) implements every method on top of the helpers in
 * server/lib/unipile.ts. Phase 1 stubs that threw "not yet implemented"
 * are now gone.
 *
 * Surface coverage:
 *   listFolders   → GET  /folders
 *   listThreads   → GET  /emails?folder=X&meta_only=true (groups by thread_id)
 *   searchThreads → GET  /emails with any_email/to/from filters
 *   getThread     → GET  /emails?thread_id=Y  (Unipile handles threading)
 *   sendEmail     → POST /emails (multipart)
 *   markRead      → PUT  /emails/{id}  { unread: !read }
 *   moveToTrash   → DELETE /emails/{id}
 *   moveToFolder  → PUT  /emails/{id}  { folders: [destFolder] }
 *   getAttachment → GET  /emails/{messageId}/attachments/{attachmentId}
 *
 * The bridged sending_accounts row's `unipileAccountId` column points at the
 * underlying Unipile account UUID. All API calls scope to that account.
 */
import { and, desc, eq, inArray, isNull, like, ne, notInArray, or } from "drizzle-orm";
import { getDb } from "./db";
import { unipileEmailsCache, type SendingAccount } from "../drizzle/schema";
import type {
  EmailAdapter,
  EmailFolder,
  EmailMessage,
  EmailThread,
  SendEmailInput,
} from "./emailAdapter";
import {
  deleteEmail,
  getEmail,
  getEmailAttachment,
  listEmails,
  listFolders,
  sendEmail,
  updateEmail,
  type UnipileAttendee,
  type UnipileEmail,
  type UnipileFolder,
} from "./lib/unipile";
import { replyText, textOrWords } from "./services/emailText";
import { contains } from "./services/peopleFilter";
import { SENT_FOLDER_ROW } from "./services/sentFromMailbox";

/** The start of what an email says, for its line in the list. */
function snippetOf(plain: string | null | undefined, html: string | null | undefined, maxLen = 140): string {
  return replyText({ bodyText: plain, bodyHtml: html }).replace(/\s+/g, " ").slice(0, maxLen);
}

function parseEmailList(addrs: UnipileAttendee[] | undefined): string {
  if (!addrs || addrs.length === 0) return "";
  return addrs.map((a) => a.identifier).join(", ");
}

function attendeesFromCsv(csv: string | undefined): UnipileAttendee[] {
  if (!csv) return [];
  return csv
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((email) => ({ identifier: email }));
}

/* ─── Local cache fallback helpers ────────────────────────────────────────
 *
 * Unipile's /emails endpoint sometimes returns items=0 for accounts whose
 * historical sync hasn't completed (Unipile-side state). The mail webhook
 * (POST /api/unipile/mail-webhook) populates unipile_emails_cache in real
 * time, so we serve from that table when the API gives us nothing.
 *
 * The cache only contains emails received after webhook registration —
 * it's NOT a historical backfill. But for the "I just connected and want
 * to see new mail arrive" path, it works without needing Unipile's
 * server-side sync.
 */

type CacheRow = typeof unipileEmailsCache.$inferSelect;

/** An email that can be shown: a row kept only for whom it went to has no subject or text. */
const canBeShown = or(isNull(unipileEmailsCache.lastEvent), ne(unipileEmailsCache.lastEvent, SENT_FOLDER_ROW));

/** Stringify a Unipile attendee JSON column into "email1, email2". */
function attendeesJsonToCsv(json: unknown): string {
  if (!Array.isArray(json)) return "";
  return (json as UnipileAttendee[])
    .map((a) => a.identifier)
    .filter((s) => typeof s === "string" && s.length > 0)
    .join(", ");
}

function cacheRowToThread(row: CacheRow): EmailThread {
  const folders = Array.isArray(row.foldersJson) ? (row.foldersJson as string[]) : [];
  return {
    threadId: row.threadId ?? row.emailId,
    subject: row.subject ?? "",
    snippet: snippetOf(row.bodyPlain, row.bodyHtml),
    fromEmail: row.fromEmail ?? "",
    fromName: row.fromName ?? "",
    date: row.emailDate ?? row.createdAt,
    unread: row.readDate === null,
    messageCount: 1,
    labels: folders,
  };
}

function cacheRowToMessage(row: CacheRow): EmailMessage {
  const attachments = Array.isArray(row.attachmentsJson)
    ? (row.attachmentsJson as Array<{ id?: string; name?: string; mime?: string; size?: number }>)
    : [];
  return {
    messageId: row.emailId,
    threadId: row.threadId ?? row.emailId,
    subject: row.subject ?? "",
    fromEmail: row.fromEmail ?? "",
    fromName: row.fromName ?? "",
    toEmail: attendeesJsonToCsv(row.toJson),
    ccEmail: attendeesJsonToCsv(row.ccJson) || undefined,
    date: row.emailDate ?? row.createdAt,
    bodyText: textOrWords(row.bodyPlain, row.bodyHtml),
    bodyHtml: row.bodyHtml ?? "",
    attachments: attachments.map((a) => ({
      filename: a.name ?? "attachment",
      contentType: a.mime ?? "application/octet-stream",
      size: a.size ?? 0,
      // The id GET /emails/{id}/attachments/{attachmentId} takes (F26):
      // without it a download or a forward asked for attachment "0".
      attachmentId: a.id ?? undefined,
    })),
    inReplyTo: undefined,
    references: undefined,
    unread: row.readDate === null,
  };
}

/**
 * Folder match heuristic for cache rows.
 *
 * Mailbox can call listThreads with three different folder shapes:
 *   1. "INBOX" — the canonical alias we use as the default
 *   2. "Inbox" / "Sent" / "Trash" — the human folder names that show up in
 *      the webhook payload's `folders` array
 *   3. Opaque Unipile folder IDs (e.g. "0SqztReUV5qRVAcZ2jR5WQ") — what
 *      /folders returns as folder.id, what the Mailbox UI passes after a
 *      user clicks a folder in the sidebar
 *
 * The webhook payload only gives us human names, never folder IDs. So
 * shape (3) can never exact-match — we treat it as "probably the inbox"
 * (the most common case) and fall back to role matching.
 *
 * To distinguish inbox-ish folder IDs from sent/trash IDs we'd need to
 * cache the /folders response and look up role per id. For now, looseness
 * here only matters until Unipile's historical sync recovers — once
 * /emails returns rows, this whole code path goes silent.
 */
function cacheRowMatchesFolder(row: CacheRow, folder: string | undefined): boolean {
  if (!folder) return true;
  const wanted = folder.toLowerCase();

  // Canonical inbox aliases (case-insensitive) match anything with role=inbox.
  if (wanted === "inbox" || wanted === "[gmail]/inbox") {
    return row.role === "inbox";
  }
  // Other well-known role aliases.
  if (wanted === "sent" || wanted === "[gmail]/sent mail") return row.role === "sent";
  if (wanted === "trash" || wanted === "[gmail]/trash") return row.role === "trash";
  if (wanted === "drafts" || wanted === "[gmail]/drafts") return row.role === "drafts";
  if (wanted === "spam" || wanted === "[gmail]/spam") return row.role === "spam";

  // Exact match against any folder name the webhook recorded.
  const folders = Array.isArray(row.foldersJson) ? (row.foldersJson as string[]) : [];
  if (folders.some((f) => typeof f === "string" && f.toLowerCase() === wanted)) {
    return true;
  }

  // Opaque Unipile folder ID (no '/', no space, looks like base64ish) —
  // we can't tell from the id alone which role it maps to. Treat as
  // inbox-equivalent so the cache fallback at least surfaces new mail
  // for the most common case. If you click "Sent" in the UI and see
  // received mail here, that's the loose-match cost.
  if (/^[A-Za-z0-9_\-]{16,}$/.test(folder)) {
    return row.role === "inbox";
  }

  return false;
}

function unipileEmailToMessage(email: UnipileEmail): EmailMessage {
  return {
    messageId: email.id,
    threadId: email.thread_id ?? email.id,
    subject: email.subject ?? "",
    fromEmail: email.from_attendee?.identifier ?? "",
    fromName: email.from_attendee?.display_name ?? "",
    toEmail: parseEmailList(email.to_attendees),
    ccEmail: parseEmailList(email.cc_attendees) || undefined,
    date: new Date(email.date),
    bodyText: textOrWords(email.body_plain, email.body),
    bodyHtml: email.body ?? "",
    attachments: (email.attachments ?? []).map((a) => ({
      filename: a.name,
      contentType: a.mime ?? "application/octet-stream",
      size: a.size ?? 0,
      attachmentId: (a as { id?: string }).id ?? undefined,
    })),
    inReplyTo: undefined,
    references: undefined,
    unread: email.read_date === null,
  };
}

/**
 * What Unipile's GET /emails actually accepts — pinned by its API
 * reference and one live 422 from the owner's mailbox (2026-08-10):
 *
 *   folder=<the folder's PROVIDER_ID>   ("A filter to target items related
 *                                         to a certain folder provider_id")
 *   role=<inbox|sent|archive|drafts|trash|spam|all|important|starred>
 *
 * NOT accepted: the Unipile folder id that GET /folders returns as `id` —
 * that 422s as errors/invalid_folder. Which is exactly what both earlier
 * shapes sent: the literal alias "INBOX" (default view) and f.id (sidebar
 * clicks, via listFolders' path). So the mailbox read path had NEVER
 * worked against this account: the 422 was swallowed as "This folder is
 * empty" until the error surface (8c2516e) put it on screen.
 *
 * The mapping now: canonical aliases → the `role` param (no folder lookup
 * at all); anything else → resolve through /folders, matching id OR
 * provider_id OR name, and send the PROVIDER_ID. Cached per account.
 */
const FOLDER_ALIAS_ROLES: Record<string, string> = {
  inbox: "inbox",
  sent: "sent",
  trash: "trash",
  drafts: "drafts",
  spam: "spam",
  archive: "archive",
};
/** Emails as a list of conversations, newest first: each once, named after its newest email, with how many there are. */
function threadsOf(emails: UnipileEmail[]): EmailThread[] {
  const byThread = new Map<string, { newest: UnipileEmail; ids: Set<string> }>();
  for (const e of emails) {
    const tid = e.thread_id ?? e.id;
    const cur = byThread.get(tid);
    if (!cur) byThread.set(tid, { newest: e, ids: new Set([e.message_id || e.id]) });
    else {
      cur.ids.add(e.message_id || e.id);
      if (new Date(e.date) > new Date(cur.newest.date)) cur.newest = e;
    }
  }
  return Array.from(byThread.values())
    .map(({ newest, ids }) => ({
      threadId: newest.thread_id ?? newest.id,
      subject: newest.subject ?? "",
      snippet: snippetOf(newest.body_plain, newest.body),
      fromEmail: newest.from_attendee?.identifier ?? "",
      fromName: newest.from_attendee?.display_name ?? "",
      date: new Date(newest.date),
      unread: newest.read_date === null,
      messageCount: ids.size,
      labels: newest.folders ?? [],
    }))
    .sort((a, b) => b.date.getTime() - a.date.getTime());
}

/** Folders whose mail is no part of a conversation read from another one. */
const SET_ASIDE = new Set<string>(["drafts", "trash", "spam"]);

/** The messages of a conversation that the open folder doesn't hold, each once: a mailbox can keep the same message in two folders. */
function restOfConversation(here: UnipileEmail[], whole: UnipileEmail[]): UnipileEmail[] {
  const seen = new Set(here.flatMap((m) => [m.id, m.message_id]).filter(Boolean));
  return whole.filter((m) => {
    if (!["inbox", "sent", "archive"].includes(m.role) || seen.has(m.id) || (m.message_id && seen.has(m.message_id))) return false;
    seen.add(m.id);
    if (m.message_id) seen.add(m.message_id);
    return true;
  });
}
type FolderQuery = { role?: string; folder?: string };
const folderQueryCache = new Map<string, { q: FolderQuery; exp: number }>();

export class UnipileMailAdapter implements EmailAdapter {
  private account: SendingAccount;
  protected readonly unipileAccountId: string;

  constructor(account: SendingAccount) {
    this.account = account;
    if (!account.unipileAccountId) {
      throw new Error(
        "UnipileMailAdapter requires sending_accounts.unipileAccountId to be set",
      );
    }
    this.unipileAccountId = account.unipileAccountId;
  }

  /** The addresses of people whose name or address has these words, those heard from last first. Your own is no answer: it is on every email. */
  private async addressesNamed(q: string): Promise<string[]> {
    if (q.length < 3) return [];
    const db = await getDb();
    if (!db) return [];
    const rows = await db
      .select({ email: unipileEmailsCache.fromEmail })
      .from(unipileEmailsCache)
      .where(and(this.keptCopies(), or(like(unipileEmailsCache.fromName, contains(q)), like(unipileEmailsCache.fromEmail, contains(q)))))
      .orderBy(desc(unipileEmailsCache.emailDate))
      .limit(300);
    const own = (this.account.fromEmail ?? "").toLowerCase();
    const found = new Set<string>();
    for (const r of rows) {
      const e = (r.email ?? "").trim().toLowerCase();
      if (e && e !== own && !e.includes(",")) found.add(e);
    }
    return [...found].slice(0, 10);
  }

  /** This mailbox's kept copies. The workspace comes first in the table's
   *  index; without it every mailbox's rows were read. */
  private keptCopies() {
    return and(eq(unipileEmailsCache.workspaceId, this.account.workspaceId), eq(unipileEmailsCache.unipileAccountId, this.unipileAccountId), canBeShown);
  }

  /** Turn whatever folder identifier the caller has (alias, Unipile id,
   *  provider_id, or display name) into the query /emails accepts. */
  private async resolveFolderQuery(folder: string): Promise<FolderQuery> {
    const role = FOLDER_ALIAS_ROLES[folder.toLowerCase()];
    if (role) return { role };
    const key = `${this.unipileAccountId}:${folder}`;
    const hit = folderQueryCache.get(key);
    if (hit && hit.exp > Date.now()) return hit.q;
    try {
      const res = await listFolders(this.unipileAccountId);
      const match = res.items.find(
        (f: UnipileFolder) =>
          f.id === folder ||
          f.provider_id === folder ||
          f.name?.toLowerCase() === folder.toLowerCase(),
      );
      if (match) {
        const q: FolderQuery = match.provider_id
          ? { folder: match.provider_id }
          : (match.role ?? "").toLowerCase() in FOLDER_ALIAS_ROLES
            ? { role: (match.role as string).toLowerCase() }
            : { folder: match.id };
        folderQueryCache.set(key, { q, exp: Date.now() + 10 * 60_000 });
        return q;
      }
    } catch {
      /* fall through — no worse than before */
    }
    return { folder };
  }

  /** GET /folders — list inbox / sent / archive / drafts / trash / spam / labels. */
  async listFolders(): Promise<EmailFolder[]> {
    const res = await listFolders(this.unipileAccountId);
    return res.items.map((f: UnipileFolder) => ({
      name: f.name,
      path: f.id,
      unreadCount: f.status?.unread ?? 0,
      totalCount: f.status?.total ?? 0,
    }));
  }

  /**
   * GET /emails — list emails in a folder, grouped into "threads" on our side.
   *
   * Unipile returns individual emails; we collapse them by `thread_id`
   * (falling back to the email id when the provider doesn't expose threads).
   * `pageToken` maps to Unipile's cursor.
   */
  async listThreads(
    folder = "INBOX",
    pageToken?: string,
    maxResults = 50,
  ): Promise<{ threads: EmailThread[]; nextPageToken?: string }> {
    const fq = await this.resolveFolderQuery(folder);
    console.log(
      `[UnipileMailAdapter] listThreads account=${this.unipileAccountId} folder=${folder} → ${JSON.stringify(fq)} pageToken=${pageToken ?? "(none)"} max=${maxResults}`,
    );
    const res = await listEmails({
      accountId: this.unipileAccountId,
      ...fq,
      cursor: pageToken,
      limit: maxResults,
      metaOnly: true,
    });
    console.log(
      `[UnipileMailAdapter] listThreads received ${res.items.length} emails, cursor=${res.cursor ?? "(none)"}`,
    );

    const threads = threadsOf(res.items);

    // ── Fallback: serve from the webhook-fed cache when Unipile gave us
    // nothing. Only triggers on a clean empty page with no cursor (i.e.
    // the user's *first* page of an unsynced mailbox). Once /emails
    // starts returning items, this path goes silent.
    if (threads.length === 0 && !res.cursor) {
      const cacheThreads = await this.cacheFallbackListThreads(folder, maxResults);
      if (cacheThreads.length > 0) {
        console.log(
          `[UnipileMailAdapter] listThreads serving ${cacheThreads.length} threads from webhook cache (Unipile /emails returned 0)`,
        );
        return { threads: cacheThreads, nextPageToken: undefined };
      }
    }

    return {
      threads,
      nextPageToken: res.cursor ?? undefined,
    };
  }

  /** Cache-only path: read recent emails from unipile_emails_cache. */
  private async cacheFallbackListThreads(
    folder: string,
    maxResults: number,
  ): Promise<EmailThread[]> {
    const db = await getDb();
    if (!db) throw new Error("Database unavailable");
    // Pull a generous window then filter by folder client-side — folders
    // is a JSON column so we can't WHERE on it portably. maxResults*4 is
    // enough headroom for typical folder distributions.
    const rows = await db
      .select()
      .from(unipileEmailsCache)
      .where(this.keptCopies())
      .orderBy(desc(unipileEmailsCache.emailDate))
      .limit(maxResults * 4);

    // Group by thread id and pick the newest per thread.
    const byThread = new Map<string, { newest: CacheRow; count: number }>();
    for (const row of rows) {
      if (!cacheRowMatchesFolder(row, folder)) continue;
      const tid = row.threadId ?? row.emailId;
      const cur = byThread.get(tid);
      if (!cur) {
        byThread.set(tid, { newest: row, count: 1 });
      } else {
        cur.count += 1;
        const curDate = (cur.newest.emailDate ?? cur.newest.createdAt).getTime();
        const newDate = (row.emailDate ?? row.createdAt).getTime();
        if (newDate > curDate) cur.newest = row;
      }
    }

    return Array.from(byThread.values())
      .map(({ newest, count }) => ({
        ...cacheRowToThread(newest),
        messageCount: count,
      }))
      .sort((a, b) => b.date.getTime() - a.date.getTime())
      .slice(0, maxResults);
  }

  /**
   * Search the whole mailbox: an address by who wrote or got the email, words
   * by the mail service's own search of subjects and texts. The open folder is
   * asked by itself too, for deleted mail and junk, which show only from
   * there, and because a mailbox on plain IMAP can only be searched one folder
   * at a time.
   *
   * The service looks at no names, so someone's emails are asked for by the
   * addresses the kept copies have for that name; the newest hundred are
   * matched on the name as well, for a mailbox connected a short while ago.
   * `more`: there are matches older than these.
   *
   * Until 2026-12-31 words were looked for in the newest 30 emails only, and
   * further back just when none of those had them: older ones went missing.
   */
  async searchThreads(
    query: string,
    folder?: string,
    maxResults = 100,
  ): Promise<{ threads: EmailThread[]; more?: boolean }> {
    const q = query.trim();
    const lower = q.toLowerCase();
    const isAddress = /^[^\s@]+@[^\s@]+$/.test(q);
    const here = folder ? await this.resolveFolderQuery(folder) : {};
    const ask = async (more: Partial<Parameters<typeof listEmails>[0]>) =>
      (await listEmails({ accountId: this.unipileAccountId, limit: maxResults, metaOnly: true, ...more })).items;
    const what = isAddress ? { any_email: q } : { search: q };
    const [inFolder, everywhere, newest, people] = await Promise.allSettled([
      ask({ ...here, ...what }),
      folder ? ask(what) : [],
      isAddress ? [] : ask({ ...here, limit: 100 }),
      isAddress ? [] : this.addressesNamed(q).then((a) => (a.length ? ask({ any_email: a.join(",") }) : [])),
    ]);
    const got = (r: PromiseSettledResult<UnipileEmail[]>) => (r.status === "fulfilled" ? r.value : []);
    const found = [
      ...got(inFolder),
      ...[...got(everywhere), ...got(people)].filter((e) => !SET_ASIDE.has(e.role)),
      ...got(newest).filter((e) => [e.subject, e.from_attendee?.display_name, e.from_attendee?.identifier].some((v) => (v ?? "").toLowerCase().includes(lower))),
    ];
    if (found.length > 0) {
      const threads = threadsOf(found);
      return { threads: threads.slice(0, maxResults), more: threads.length > maxResults || [inFolder, everywhere, people].some((r) => got(r).length >= maxResults) };
    }

    // Nothing there: the copies kept here, which go back to when the mailbox
    // was connected and are matched on the sender too.
    const db = await getDb();
    if (!db) throw new Error("Database unavailable");
    const like1 = contains(q);
    // Which ones first, then those alone: reading every email's text to look
    // at its subject took seconds.
    const hits = await db
      .select({ id: unipileEmailsCache.id })
      .from(unipileEmailsCache)
      .where(
        and(
          this.keptCopies(),
          or(isNull(unipileEmailsCache.role), notInArray(unipileEmailsCache.role, [...SET_ASIDE])),
          or(
            like(unipileEmailsCache.subject, like1),
            like(unipileEmailsCache.fromEmail, like1),
            like(unipileEmailsCache.fromName, like1),
          ),
        ),
      )
      .orderBy(desc(unipileEmailsCache.emailDate))
      .limit(maxResults);
    const cacheRows = hits.length
      ? await db.select().from(unipileEmailsCache).where(inArray(unipileEmailsCache.id, hits.map((h) => h.id))).orderBy(desc(unipileEmailsCache.emailDate))
      : [];
    // The mailbox could not be searched, and "no results" would be untrue.
    if (cacheRows.length === 0 && inFolder.status === "rejected") throw inFolder.reason;
    return { threads: cacheRows.map(cacheRowToThread) };
  }

  /**
   * GET /emails?thread_id=... — full messages in a thread: what is in the
   * open folder, and with it the rest of the conversation. The folder alone
   * left out your own answers, which are in Sent (2026-12-31). Drafts, deleted
   * mail and junk show only when their own folder is open.
   * Falls back to a single-email fetch if Unipile didn't return matches
   * (some providers don't expose thread_id for older messages).
   */
  async getThread(threadId: string, folder?: string): Promise<EmailMessage[]> {
    console.log(
      `[UnipileMailAdapter] getThread threadId=${threadId} folder=${folder ?? "(none)"}`,
    );

    // Step 1: try Unipile's thread endpoint. Wrap in try/catch — Unipile
    // rejects unknown thread_ids with 4xx (it doesn't return empty), so
    // an unknown id would throw and skip the cache fallback below.
    let unipileItems: UnipileEmail[] = [];
    let elsewhere: UnipileEmail[] = [];
    try {
      const inThread = { accountId: this.unipileAccountId, threadId, limit: 100, metaOnly: false };
      const [res, whole] = await Promise.all([
        listEmails({ ...inThread, ...(folder ? await this.resolveFolderQuery(folder) : {}) }),
        // Without it the folder's own messages still open.
        folder ? listEmails(inThread).catch(() => null) : null,
      ]);
      unipileItems = res.items;
      if (!unipileItems.length && whole?.items.length) {
        // A search result from another folder: what is there, wherever that is.
        const kept = whole.items.filter((m) => !SET_ASIDE.has(m.role));
        const theirs = kept.filter((m) => m.role !== "sent");
        unipileItems = theirs.length ? theirs : kept;
      }
      if (!unipileItems.some((m) => SET_ASIDE.has(m.role))) elsewhere = restOfConversation(unipileItems, whole?.items ?? []);
    } catch (err) {
      console.log(
        `[UnipileMailAdapter] getThread Unipile /emails?thread_id rejected (likely unknown thread): ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`,
      );
    }
    if (unipileItems.length > 0) {
      console.log(
        `[UnipileMailAdapter] getThread serving ${unipileItems.length} messages from Unipile`,
      );
      return [
        ...unipileItems.map(unipileEmailToMessage),
        // Your own sent copy is never new to you.
        ...elsewhere.map((m) => ({ ...unipileEmailToMessage(m), elsewhere: true, ...(m.role === "sent" ? { unread: false } : {}) })),
      ].sort((a, b) => a.date.getTime() - b.date.getTime());
    }

    // Step 2: maybe the caller passed an email id rather than a thread id.
    // Wrapped in .catch — 404 here is expected for cache-only emails.
    const single = await getEmail(threadId, this.unipileAccountId).catch(() => null);
    if (single) {
      // Its conversation, now that it says which one that is.
      const rest = single.thread_id && single.thread_id !== threadId ? await this.getThread(single.thread_id, folder) : [];
      if (rest.length > 0) return rest;
      console.log(`[UnipileMailAdapter] getThread serving 1 message via Unipile getEmail`);
      return [unipileEmailToMessage(single)];
    }

    // Step 3: local webhook cache. Match on either threadId column (Unipile
    // thread id, if known) or emailId column (the Mailbox UI passes the
    // emailId we returned from listThreads when there's no real threadId).
    const db = await getDb();
    if (!db) throw new Error("Database unavailable");
    const cacheRows = await db
      .select()
      .from(unipileEmailsCache)
      .where(
        and(
          this.keptCopies(),
          or(
            eq(unipileEmailsCache.threadId, threadId),
            eq(unipileEmailsCache.emailId, threadId),
          ),
        ),
      )
      .orderBy(unipileEmailsCache.emailDate);
    console.log(
      `[UnipileMailAdapter] getThread cache query returned ${cacheRows.length} rows for threadId=${threadId}`,
    );
    if (cacheRows.length > 0) {
      return cacheRows.map(cacheRowToMessage);
    }
    return [];
  }

  /** Binary attachment download. */
  async getAttachment(
    messageId: string,
    attachmentId: string,
  ): Promise<{ data: Buffer; contentType: string; filename: string }> {
    return getEmailAttachment(messageId, attachmentId);
  }

  /** POST /emails — send a new email (handles new + reply via reply_to). */
  async sendEmail(input: SendEmailInput): Promise<{ messageId: string; threadId?: string; rfcMessageId?: string }> {
    const res = await sendEmail({
      accountId: this.unipileAccountId,
      to: attendeesFromCsv(input.to),
      subject: input.subject,
      body: input.bodyHtml || input.bodyText || "",
      cc: input.cc ? attendeesFromCsv(input.cc) : undefined,
      bcc: input.bcc ? attendeesFromCsv(input.bcc) : undefined,
      from: input.fromEmail
        ? { identifier: input.fromEmail, display_name: input.fromName }
        : undefined,
      // replyToThreadId is the Unipile thread id; replyTo accepts either
      // a Unipile email id or provider id of the email being replied to.
      // Velocity's adapter interface uses inReplyTo for the Message-ID
      // header, not the email id — most callers pass replyToThreadId.
      replyTo: input.replyToThreadId,
      // Tracking is opt-in via SendEmailInput.track. Sales touches
      // (sendAdHocEmail, sequence sends) pass the workspace's two switches, so
      // Unipile inserts the pixel, the link redirects, or both; the resulting opens/clicks
      // flow back via /api/unipile/email-tracking-webhook and increment
      // emailDrafts.openCount / clickCount. Mailbox manual sends leave
      // it false so personal email doesn't get tracked.
      trackingOptions: input.track || { opens: false, links: false },
      attachments: input.attachments,
    });
    // No rfcMessageId: Unipile's send answer carries none. The mail_sent
    // webhook does, and stamps it on the draft by this tracking id (F5).
    return { messageId: res.tracking_id, threadId: undefined };
  }

  /** PUT /emails/{id} { unread } — mark a message read or unread. */
  async markRead(messageId: string, read: boolean): Promise<void> {
    await updateEmail(messageId, { unread: !read }, this.unipileAccountId);
  }

  /** DELETE /emails/{id} — move to Trash. */
  async moveToTrash(messageId: string): Promise<void> {
    await deleteEmail(messageId, this.unipileAccountId);
  }

  /**
   * PUT /emails/{id} { folders: [destFolder] } — Outlook/IMAP accept exactly
   * one destination folder. Gmail-style multi-label moves would need
   * provider-specific handling; for the M365 path this is sufficient.
   */
  async moveToFolder(messageId: string, destFolder: string): Promise<void> {
    await updateEmail(messageId, { folders: [destFolder] }, this.unipileAccountId);
  }

  protected getAccount(): SendingAccount {
    return this.account;
  }
}
