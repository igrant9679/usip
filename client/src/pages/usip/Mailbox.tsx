/**
 * Mailbox.tsx - Rep Mailbox UI (Feature 73, v2)
 *
 * Layout:
 *   Left panel (220px): Central Inbox + per-account list + folder list
 *   Center panel (320px): Thread list
 *   Right panel (flex): Thread reading pane
 *
 * Features:
 *   - Central Inbox: aggregated view of all accounts
 *   - Per-account inbox views with folder navigation
 *   - Reading pane: renders HTML body with correct field mapping
 *   - AI-assisted Reply and Forward
 *   - Delete (move to trash) and Move-to-folder
 *   - Compose new email
 *
 * Since 2026-11-07 (audit 2026-10-20, F25) /mailbox redirects to the one reply
 * workspace's Mailbox tab (/v2/inbox?tab=mailbox), which renders MailboxPanel:
 * this same mailbox, with its own read, reply and send paths. The page wrapper
 * stays for a one-line undo of the redirect.
 */
import { useReadOnlyWorkspace } from "@/hooks/useReadOnlyWorkspace";
import { useState, useEffect, useRef } from "react";
import { Shell, PageHeader } from "@/components/usip/Shell";
import { SendingStatusBar } from "@/components/usip/SendingStatusBar";
import { trpc } from "@/lib/trpc";
import { keepAtReload, keepEmail, keptEmail, useHasKeptEmail, useWarnBeforeReload, type KeptEmail } from "@/lib/keptDrafts";
import { invalidateSentEmailReads, invalidateTaskReads } from "@/lib/entityCache";
import { sanitizeEmailHtml } from "@/lib/sanitizeHtml";
import { useAuth } from "@/_core/hooks/useAuth";
import { loadPerUserPref, savePerUserPref } from "@/lib/perUserPref";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { RichTextEditor } from "@/components/usip/RichTextEditor";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import {
  Mail, MailOpen, RefreshCw, Trash2, Reply, ReplyAll, Send, Pencil,
  ChevronLeft, Inbox, AlertCircle, Loader2, Users,
  Forward, FolderInput, Archive, ChevronDown, Sparkles,
  Clock, Search, FileText, Download, Paperclip, X, Phone,
} from "lucide-react";
import { Link, useLocation } from "wouter";
import { confirmAction, fmtDateTime } from "@/components/usip/Common";
import { NoMailboxConnected } from "@/components/usip/NoMailboxConnected";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";
import { CutOff, readAiStream } from "@/lib/aiStream";
import { isHtmlBody, htmlBodyToText } from "@shared/emailBody";
import { asksForBooking, fillFields, openFields, type WritingMailbox } from "@shared/letterFields";
import {
  MAILBOX_ATTACHMENT_LIMIT_BYTES, attachmentLimitProblem, composeBodyHtml, forwardedAttachmentRefs, forwardedBlock,
  firstSeenUnread, newestHere, replyAddressing, replyAllAddressing,
  addressList, eachThreadOnce, olderPage, emailChanged, emailKey, ownWriting,
} from "@shared/mailCompose";

/** Compact "Agent call-backs" rail link — only renders when Grok voice agents
 *  have actually logged inbound calls, so mailboxes without voice stay clean. */
function VoiceCallbacksLink() {
  const calls = trpc.voiceAgents.listCalls.useQuery({ limit: 50 });
  const inbound = ((calls.data ?? []) as Record<string, any>[]).filter((c) => c.direction === "inbound");
  if (inbound.length === 0) return null;
  const recent = inbound.filter((c) => c.createdAt && Date.now() - new Date(c.createdAt).getTime() < 7 * 86400000).length;
  return (
    <Link
      href="/v2/calls"
      className="flex items-center gap-2 border-b px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
    >
      <Phone className="size-3.5 text-sky-600" /> Agent call-backs
      {recent > 0 && (
        <span className="ml-auto rounded-full bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 dark:bg-sky-900/40 dark:text-sky-300">
          {recent}
        </span>
      )}
    </Link>
  );
}

// ─── Types ────────────────────────────────────────────────────────────────────

interface Account {
  id: number;
  name: string | null;
  email: string;
  provider: string;
  inboxEnabled: boolean;
  /** False when the mailbox is switched off in Sending Accounts — it can't send. */
  enabled?: boolean;
}


interface EmailThread {
  threadId: string;
  subject: string;
  snippet: string;
  fromEmail: string;
  fromName: string;
  date: Date;
  unread: boolean;
  messageCount: number;
  labels: string[];
  accountId?: number;
  accountEmail?: string;
  aiTriageLabel?: string | null;
}

interface EmailMessage {
  messageId: string;
  threadId: string;
  subject: string;
  fromEmail: string;
  fromName: string;
  toEmail: string;
  ccEmail?: string;
  date: Date;
  bodyText: string;
  bodyHtml: string;
  attachments: Array<{ filename: string; contentType: string; size: number; attachmentId?: string }>;
  inReplyTo?: string;
  references?: string;
  unread: boolean;
  /** Not in the open folder: your own answer, say. */
  elsewhere?: boolean;
}

type ComposeMode = "new" | "reply" | "forward";

interface ComposeState {
  mode: ComposeMode;
  /** A new email to one person, written from their own page or the People list (WriteEmail.tsx). */
  person?: { email: string; name?: string };
  /** A reply to everyone: kept apart from a reply to the sender. */
  all?: boolean;
  accountId: number;
  to: string;
  subject: string;
  body: string;
  cc: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string;
  originalMessage?: EmailMessage;
  threadMessages?: EmailMessage[];
}

// ─── Snooze Popover ───────────────────────────────────────────────────────────

function SnoozePopover({ accountId, thread, onSnoozed }: {
  accountId: number;
  thread: { threadId: string; subject: string };
  onSnoozed: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [customDate, setCustomDate] = useState("");
  const utils = trpc.useUtils();
  const createTask = trpc.tasks.create.useMutation({
    onSuccess: () => { toast.success("Snoozed — a follow-up task has been created"); invalidateTaskReads(utils); setOpen(false); onSnoozed(); },
    onError: (e) => toast.error("Snooze failed: " + e.message),
  });

  function snooze(dueAt: Date) {
    createTask.mutate({
      title: `Follow up: ${thread.subject}`,
      type: "follow_up",
      dueAt: dueAt.toISOString(),
      relatedType: "mailbox_thread",
      relatedId: accountId,
    });
  }

  const tomorrow = () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d; };
  const in3Days = () => { const d = new Date(); d.setDate(d.getDate() + 3); d.setHours(9, 0, 0, 0); return d; };
  const nextWeek = () => { const d = new Date(); d.setDate(d.getDate() + 7); d.setHours(9, 0, 0, 0); return d; };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="gap-1.5 text-xs" aria-label="Snooze">
          <Clock className="size-3.5" />
          <span className="hidden sm:inline">Snooze</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-52 p-2" align="end">
        <p className="text-xs font-medium text-muted-foreground mb-2 px-1">Remind me…</p>
        <div className="space-y-0.5">
          {[
            { label: "Tomorrow (9 AM)", fn: tomorrow },
            { label: "In 3 days", fn: in3Days },
            { label: "Next week", fn: nextWeek },
          ].map(({ label, fn }) => (
            <button key={label}
              className="w-full text-left text-xs px-2 py-1.5 rounded-md hover:bg-muted transition-colors"
              onClick={() => snooze(fn())}>
              {label}
            </button>
          ))}
          <div className="pt-1 border-t mt-1">
            <p className="text-[10px] text-muted-foreground px-1 mb-1">Custom date</p>
            <input aria-label="Custom date" type="datetime-local" value={customDate} onChange={(e) => setCustomDate(e.target.value)}
              className="w-full text-xs border rounded px-2 py-1 bg-background" />
            <Button size="sm" className="w-full mt-1.5" disabled={!customDate || createTask.isPending}
              onClick={() => customDate && snooze(new Date(customDate))}>
              {createTask.isPending ? <Loader2 className="size-3 animate-spin" /> : "Set reminder"}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ─── Compose / Reply / Forward Dialog ─────────────────────────────────────────

/** What the button says while an email it opened waits unfinished. */
const CONTINUE_LABEL: Record<ComposeMode, string> = { new: "Continue email", reply: "Continue reply", forward: "Continue forward" };
const continueLabel = (s: ComposeState) => (s.all ? "Continue reply to all" : CONTINUE_LABEL[s.mode]);
/** One notice for both: "discarded" takes the place of "kept". */
const KEPT_NOTICE = "kept-email";

/** Reply, Reply all or Forward on an open conversation. */
function AnswerButton({ state, label, icon: Icon, onCompose }: { state: ComposeState; label: string; icon: typeof Reply; onCompose: (s: ComposeState) => void }) {
  const waits = useHasKeptEmail(emailKey(state));
  const says = waits ? continueLabel(state) : label;
  return (
    <Button variant="ghost" size="sm" className="gap-1.5 text-xs" aria-label={says} onClick={() => onCompose(state)}>
      <Icon className="size-3.5" />
      <span className={waits ? "" : "hidden sm:inline"}>{says}</span>
    </Button>
  );
}

/** The first address in a To field ("Ana <ana@x.org>, bo@y.com" → "ana@x.org"), for the AI's research lookup. */
const firstEmail = (to: string) => to.match(/[^\s<>,;"]+@[^\s<>,;"]+/)?.[0];

/** Why an email can't go, said in the box: on top before it is written. */
function CantSend({ children }: { children: React.ReactNode }) {
  return (
    <div role="status" className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
      <AlertCircle className="size-3.5 shrink-0 mt-0.5" />
      <span>{children}</span>
    </div>
  );
}

/** The mailboxes an email to one person can leave from, what Velocity last sent them, and why a send would be refused (mailbox.beforeWriting). */
type BeforeWriting = { mailboxes: WritingMailbox[]; last: { at: Date | string; from: string | null } | null; /** Their email that waits for an answer, where this one isn't it. */ waiting?: { id: number; subject: string | null; at: Date | string } | null; refused: string | null };

export function ComposeDialog({ state, account, before, onClose, onSent }: { state: ComposeState; account?: Account; before?: BeforeWriting; onClose: () => void; /** It went out; the box closes as well. */ onSent?: () => void }) {
  // Switched off in Sending Accounts: the server refuses the send (O34), so
  // say so before the rep writes anything.
  const accountOff = account?.enabled === false;
  // Closed before without sending: it goes on where it was.
  const key = emailKey(state);
  const [kept] = useState(() => keptEmail(key));
  const [to, setTo] = useState(kept?.to ?? state.to);
  const [subject, setSubject] = useState(kept?.subject ?? state.subject);
  const [body, setBody] = useState(kept?.body ?? state.body);
  const [cc, setCc] = useState(kept?.cc ?? state.cc);
  const [fromId, setFromId] = useState(() => (before?.mailboxes.some((m) => m.id === kept?.from) ? kept!.from! : state.accountId));
  const aiText = useRef(kept?.ai ?? "");
  const [aiLoading, setAiLoading] = useState(false);
  // What a person had written when an AI draft or a template took its place.
  const [mine, setMine] = useState<{ body: string; subject?: string; by: "AI draft" | "template" } | null>(null);
  // What a template put in: choosing another one doesn't make the first the person's own words.
  const fromTemplate = useRef({ subject: "", body: "" });
  const [cutShort, setCutShort] = useState(false);
  // A forward carries the original's attachments (F26/O35); the server
  // fetches them from the mailbox. The rep can drop one before sending.
  const [allForwarded] = useState(
    () => (state.mode === "forward" ? state.originalMessage?.attachments ?? [] : []).map((a, i) => ({ ...a, attachmentId: a.attachmentId ?? String(i) })),
  );
  const [forwardedAtts, setForwardedAtts] = useState(kept?.forwarded ?? allForwarded);

  // Streaming AI draft — replaces the aiDraftReply / aiDraftForward
  // mutations. Tokens fill the body live so the user sees the draft
  // appearing as the model generates it.
  const aiAbortRef = useRef<AbortController | null>(null);

  const streamAIDraft = async (
    endpoint: "draft-reply" | "draft-forward",
    payload: Record<string, unknown>,
  ) => {
    aiAbortRef.current?.abort();
    const controller = new AbortController();
    aiAbortRef.current = controller;

    // What stands in the box goes when the draft's first words arrive, not before, and can come back.
    const written = body;
    const own = ownWriting(written, state.body, aiText.current);
    let began = false;
    setCutShort(false);
    setAiLoading(true);
    try {
      await readAiStream(`/api/mailbox/${endpoint}/stream`, {
        body: payload, signal: controller.signal,
        onText: (soFar) => { began = true; aiText.current = soFar; setBody(soFar); },
      });
    } catch (err) {
      if (!controller.signal.aborted) {
        if (err instanceof CutOff && began) setCutShort(true);
        else toast.error(`No AI draft: ${err instanceof Error ? err.message : "something went wrong"}`);
      }
    } finally {
      if (began && own) setMine({ body: written, by: "AI draft" });
      if (aiAbortRef.current === controller) { aiAbortRef.current = null; setAiLoading(false); }
    }
  };

  useEffect(() => {
    // An AI draft would write over the email that was kept. Its notice lies over Send.
    if (kept) { toast.dismiss(KEPT_NOTICE); return; }
    if (state.mode === "reply" && state.threadMessages?.length) {
      streamAIDraft("draft-reply", {
        accountId: state.accountId,
        messages: state.threadMessages.map((m) => ({
          fromEmail: m.fromEmail, fromName: m.fromName, toEmail: m.toEmail,
          subject: m.subject, bodyText: m.bodyText,
          date: m.date ? new Date(m.date).toISOString() : undefined,
        })),
      });
    } else if (state.mode === "forward" && state.originalMessage) {
      streamAIDraft("draft-forward", {
        accountId: state.accountId,
        originalMessage: {
          fromEmail: state.originalMessage.fromEmail,
          fromName: state.originalMessage.fromName,
          subject: state.originalMessage.subject,
          bodyText: state.originalMessage.bodyText,
          date: state.originalMessage.date ? new Date(state.originalMessage.date).toISOString() : undefined,
        },
        toEmail: firstEmail(state.to),
      });
    }
    return () => { aiAbortRef.current?.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const mailUtils = trpc.useUtils();
  // Sent or discarded: nothing to keep when the box goes.
  const done = useRef(false);
  const finish = (sent = false) => { done.current = true; keepEmail(key, null); if (sent) onSent?.(); onClose(); };
  const sendNew = trpc.mailbox.sendNew.useMutation({
    onSuccess: () => { toast.success("Email sent"); invalidateSentEmailReads(mailUtils); finish(true); },
    onError: (e) => toast.error(e.message),
  });
  const sendReply = trpc.mailbox.sendReply.useMutation({
    // The open conversation shows the answer too.
    onSuccess: () => { toast.success("Reply sent"); mailUtils.mailbox.getThread.invalidate(); invalidateSentEmailReads(mailUtils); finish(true); },
    onError: (e) => toast.error(e.message),
  });

  const isLoading = sendNew.isPending || sendReply.isPending;

  // Nobody fills a template's fields in an email written by hand (shared/letterFields).
  const open = openFields(subject, body);
  const openWords = open.slice(0, 3).join(", ") + (open.length > 3 ? ` and ${open.length - 3} more` : "");

  function handleSend() {
    if (!to.trim()) { toast.error("Recipient required"); return; }
    if (!subject.trim()) { toast.error("Subject required"); return; }
    if (open.length === 0) { send(); return; }
    confirmAction({
      title: `Send it with ${openWords} in it?`,
      description: "Nothing fills that in on the way: they would read it as it stands, braces and all.",
      confirmLabel: "Send as it is",
      destructive: false,
    }, send);
  }

  function send() {
    // The editor's HTML as it is; an AI draft or template is plain text and
    // is escaped, so a typed "<" or "&" is sent as text, not markup (O59).
    const bodyHtml = composeBodyHtml(body);
    const bodyText = isHtmlBody(body) ? htmlBodyToText(body) : body;
    const atts = attachments.length > 0 ? attachments.map(({ filename, contentType, content }) => ({ filename, contentType, content })) : undefined;
    // Forward carries the original under the rep's note (O35); it used to be
    // shown below as a preview and left out of the email.
    const o = state.mode === "forward" ? state.originalMessage : undefined;
    const quoted = o
      ? forwardedBlock({
          fromName: o.fromName, fromEmail: o.fromEmail, toEmail: o.toEmail, ccEmail: o.ccEmail,
          dateLabel: o.date ? new Date(o.date).toLocaleString() : "",
          subject: o.subject,
          bodyHtml: o.bodyHtml ? sanitizeEmailHtml(o.bodyHtml) : "",
          bodyText: o.bodyText,
        })
      : undefined;
    if (state.mode === "new") {
      sendNew.mutate({ accountId: fromId, to, subject, bodyHtml, bodyText, cc: cc || undefined, attachments: atts });
    } else if (o) {
      // A forward is a new message to new people, with the original quoted
      // and its attachments fetched and carried by the server (F26/O35).
      const carried = forwardedAttachmentRefs({ messageId: o.messageId, attachments: forwardedAtts });
      sendNew.mutate({
        accountId: state.accountId, to, subject, bodyHtml, bodyText, cc: cc || undefined,
        attachments: atts,
        quoted,
        forwardAttachmentsOf: carried,
      });
    } else {
      sendReply.mutate({
        // Another mailbox has no such conversation: the message it answers ties the two together.
        accountId: fromId, threadId: fromId === state.accountId ? state.threadId ?? "" : "",
        to, subject, bodyHtml, bodyText, cc: cc || undefined,
        inReplyTo: state.inReplyTo, references: state.references,
        attachments: atts,
        quoted,
      });
    }
  }

  function regenerateAI() {
    if (state.mode === "reply" && state.threadMessages?.length) {
      streamAIDraft("draft-reply", {
        accountId: state.accountId,
        messages: state.threadMessages.map((m) => ({
          fromEmail: m.fromEmail, fromName: m.fromName, toEmail: m.toEmail,
          subject: m.subject, bodyText: m.bodyText,
        })),
      });
    } else if (state.mode === "forward" && state.originalMessage) {
      streamAIDraft("draft-forward", {
        accountId: state.accountId,
        originalMessage: {
          fromEmail: state.originalMessage.fromEmail,
          fromName: state.originalMessage.fromName,
          subject: state.originalMessage.subject,
          bodyText: state.originalMessage.bodyText,
        },
        toEmail: firstEmail(to),
      });
    }
  }

  function stopAI() {
    aiAbortRef.current?.abort();
    setAiLoading(false);
  }

  const subjectRef = useRef<HTMLInputElement>(null);
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false);
  const { data: templatesData } = trpc.emailTemplates.list.useQuery({ status: "active" });
  const templates = (templatesData as any[]) ?? [];

  // File attachments
  const [attachments, setAttachments] = useState<KeptEmail["attachments"]>(kept?.attachments ?? []);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // The box covers the page, so looking something up means closing it (2026-12-31).
  const changed = emailChanged(
    { to, cc, subject, body, attachments: attachments.length, dropped: allForwarded.length - forwardedAtts.length },
    state, aiText.current,
  );
  const unfinished = useRef<KeptEmail | null>(null);
  unfinished.current = changed ? { to, cc, subject, body, attachments, forwarded: forwardedAtts, ai: aiText.current, from: fromId } : null;
  useWarnBeforeReload(changed);
  // However the box goes: Close, the X, Esc, or the page being left.
  useEffect(() => {
    const keep = () => { if (!done.current) keepEmail(key, unfinished.current); };
    const closed = keepAtReload(keep);
    return () => { closed(); keep(); };
  }, [key]);

  function close() {
    if (changed && !isLoading) {
      toast(state.person
        ? `Not sent, and kept. Write to ${state.person.name || state.person.email} again to go on with it, while this tab stays open.`
        : `Not sent, and kept. "${continueLabel(state)}" opens it again while this tab stays open.`, { id: KEPT_NOTICE, action: undefined });
    }
    onClose();
  }
  function discard() {
    const was = unfinished.current;
    finish();
    toast("Email discarded", { id: KEPT_NOTICE, action: { label: "Undo", onClick: () => keepEmail(key, was) } });
  }

  function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    // Refused here, before reading, at the limit the server enforces (O59):
    // past it the send failed as "request too large" after the whole upload.
    const total = attachments.reduce((n, a) => n + a.size, 0) + forwardedAtts.reduce((n, a) => n + (a.size || 0), 0) + files.reduce((n, f) => n + f.size, 0);
    const tooBig = attachmentLimitProblem(total);
    if (tooBig) {
      toast.error(`${tooBig} Remove a file or share a link instead.`);
      e.target.value = "";
      return;
    }
    files.forEach((file) => {
      const reader = new FileReader();
      reader.onload = (ev) => {
        const base64 = (ev.target?.result as string).split(",")[1];
        setAttachments((prev) => [...prev, { filename: file.name, contentType: file.type || "application/octet-stream", content: base64, size: file.size }]);
      };
      reader.readAsDataURL(file);
    });
    // Reset so same file can be re-selected
    e.target.value = "";
  }

  function removeAttachment(idx: number) {
    setAttachments((prev) => prev.filter((_, i) => i !== idx));
  }

  const [filling, setFilling] = useState(false);
  /** What the fields say for whoever is in To. Null when it couldn't be looked up, which the person is told. */
  async function fieldsFor(...texts: string[]): Promise<Record<string, string> | null> {
    setFilling(true);
    try {
      return await mailUtils.mailbox.letterFields.fetch({ email: firstEmail(to) ?? "", booking: asksForBooking(...texts) });
    } catch (e) {
      toast.error(`Couldn't look up their details: ${e instanceof Error ? e.message : "something went wrong"}`);
      return null;
    } finally {
      setFilling(false);
    }
  }

  async function applyTemplate(tpl: any) {
    setTemplatePickerOpen(false);
    const itsSubject: string = tpl.subject ?? "";
    const itsBody: string = tpl.plainOutput || (tpl.htmlOutput ?? "").replace(/<[^>]+>/g, "");
    const written = { subject: unfinished.current?.subject ?? subject, body: unfinished.current?.body ?? body };
    const fields = openFields(itsSubject, itsBody).length ? (await fieldsFor(itsSubject, itsBody)) ?? {} : {};
    const ownBody = itsBody !== "" && ownWriting(written.body, state.body, aiText.current) && ownWriting(written.body, fromTemplate.current.body, "");
    const ownSubject = itsSubject !== "" && ![state.subject, fromTemplate.current.subject].some((s) => s.trim() === written.subject.trim());
    if (ownBody || ownSubject) setMine({ ...written, by: "template" });
    if (itsSubject) setSubject(fromTemplate.current.subject = fillFields(itsSubject, fields));
    if (itsBody) setBody(fromTemplate.current.body = fillFields(itsBody, fields));
    toast.success(`Template "${tpl.name}" applied`);
  }

  async function fillOpen() {
    const fields = await fieldsFor(subject, body);
    if (!fields) return;
    const now = { subject: fillFields(subject, fields), body: fillFields(body, fields) };
    setSubject(now.subject);
    setBody(now.body);
    const left = openFields(now.subject, now.body);
    if (left.length) toast(`Nothing on file for ${left.slice(0, 3).join(", ")}${left.length > 3 ? ` and ${left.length - 3} more` : ""}. Write over ${left.length === 1 ? "it" : "them"}.`);
  }

  // Of the person it was opened for: taken out of To, it says nothing about who is left.
  const openedFor = (state.person?.email ?? state.to).trim().toLowerCase();
  const refused = before?.refused && addressList(to, cc).includes(openedFor) ? before.refused : null;
  const modeLabel = state.person ? `Write to ${state.person.name || state.person.email}` : state.mode === "reply" ? "Reply" : state.mode === "forward" ? "Forward" : "New Email";
  const ModeIcon = state.mode === "reply" ? Reply : state.mode === "forward" ? Forward : Pencil;

  return (
    <Dialog open onOpenChange={close}>
      {/* Who it is to is known on a person's page: writing starts at the subject. */}
      <DialogContent data-kept className="max-w-[calc(100%-2rem)] sm:max-w-2xl" onOpenAutoFocus={state.person ? (e) => { e.preventDefault(); subjectRef.current?.focus(); } : undefined}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 justify-between pr-10">
            <span className="flex min-w-0 items-center gap-2"><ModeIcon className="size-4 shrink-0" /> <span className="truncate">{modeLabel}</span></span>
            <Popover open={templatePickerOpen} onOpenChange={setTemplatePickerOpen}>
              <PopoverTrigger asChild>
                <Button variant="outline" size="sm" className="shrink-0 gap-1.5 text-xs h-7" disabled={filling}>
                  <FileText className="size-3.5" /> Use template
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-72 p-0" align="end">
                <Command>
                  <CommandInput placeholder="Search templates..." />
                  <CommandList>
                    <CommandEmpty>{templates.length === 0 ? "No active templates saved yet." : "No templates found."}</CommandEmpty>
                    <CommandGroup heading="Active templates">
                      {templates.map((tpl: any) => (
                        <CommandItem key={tpl.id} value={tpl.name} onSelect={() => applyTemplate(tpl)}>
                          <FileText className="size-3.5 mr-2 text-muted-foreground" />
                          <span className="text-sm">{tpl.name}</span>
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  </CommandList>
                </Command>
              </PopoverContent>
            </Popover>
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          {refused && <CantSend>{refused}</CantSend>}
          {before ? (
            <div className="space-y-1">
              <div className="grid grid-cols-[60px_1fr] items-center gap-2 text-sm">
                <span className="font-medium">From</span>
                {before.mailboxes.length > 1 ? (
                  <Select value={String(fromId)} onValueChange={(v) => setFromId(Number(v))}>
                    <SelectTrigger aria-label="From" className="w-full min-w-0"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {([["Yours", true], ["The workspace's", false]] as const).map(([label, own]) => {
                        const some = before.mailboxes.filter((m) => m.own === own);
                        return some.length > 0 && (
                          <SelectGroup key={label}>
                            <SelectLabel>{label}</SelectLabel>
                            {some.map((m) => <SelectItem key={m.id} value={String(m.id)}>{m.email}</SelectItem>)}
                          </SelectGroup>
                        );
                      })}
                    </SelectContent>
                  </Select>
                ) : <span className="truncate text-muted-foreground">{before.mailboxes[0]?.email}</span>}
              </div>
              {before.last && (
                <p className="pl-[68px] text-xs text-muted-foreground" data-last-sent="">
                  Velocity last wrote to them on {fmtDateTime(before.last.at)}{before.last.from ? <>, from <span className="break-all">{before.last.from}</span></> : null}.
                </p>
              )}
              {before.waiting && (
                <p className="pl-[68px] text-xs text-foreground" data-waiting="">
                  Their email of {fmtDateTime(before.waiting.at)}{before.waiting.subject?.trim() ? <>, “{before.waiting.subject.trim()}”,</> : null} still waits for an answer.{" "}
                  <Link href={`/v2/inbox?reply=${before.waiting.id}`} onClick={close} className="font-medium underline">Answer it there</Link>
                </p>
              )}
            </div>
          ) : account && (
            <div className="grid grid-cols-[60px_1fr] items-center gap-2 text-sm">
              <span className="font-medium">From</span>
              <span className="truncate text-muted-foreground">{account.email}</span>
            </div>
          )}
          <div className="grid grid-cols-[60px_1fr] items-center gap-2">
            <Label className="text-right">To</Label>
            <Input aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} placeholder="recipient@example.com" />
          </div>
          <div className="grid grid-cols-[60px_1fr] items-center gap-2">
            <Label className="text-right">CC</Label>
            <Input aria-label="CC" value={cc} onChange={(e) => setCc(e.target.value)} placeholder="Optional" />
          </div>
          <div className="grid grid-cols-[60px_1fr] items-center gap-2">
            <Label className="text-right">Subject</Label>
            <Input aria-label="Subject" ref={subjectRef} value={subject} onChange={(e) => setSubject(e.target.value)} />
          </div>
          <div className="relative">
            <RichTextEditor
              value={body}
              onChange={(html) => setBody(html)}
              placeholder="Write your message..."
              minHeight="220px"
              maxHeight="500px"
              compact
              aiContext={{ subject, recipientEmail: firstEmail(to) }}
            />
            {aiLoading && (
              <div className="absolute top-2 right-2 flex items-center gap-1.5 text-xs text-muted-foreground bg-background/90 px-2 py-1 rounded-md border z-10">
                <Sparkles className="size-3 animate-pulse text-primary" />
                Streaming…
              </div>
            )}
          </div>
          {(state.mode === "forward" || (state.mode === "reply" && !!state.threadMessages?.length)) && (
            aiLoading ? (
              <Button variant="ghost" size="sm" onClick={stopAI}>Stop</Button>
            ) : (
              <Button variant="outline" size="sm" className="gap-1.5" onClick={regenerateAI}>
                <Sparkles className="size-3.5" /> Regenerate AI draft
              </Button>
            )
          )}

          {/* In the box, where it stays: a notice is gone in seconds, and lies over Send. */}
          {cutShort && !ownWriting(body, state.body, aiText.current) && (
            <p role="status" className="text-xs text-foreground" data-draft-cut="">The AI draft stopped before it was finished. Read it through before you send it.</p>
          )}
          {mine !== null && !aiLoading && (
            <p className="text-xs text-muted-foreground" data-mine-back="">
              The {mine.by} took the place of what you wrote.{" "}
              <button type="button" className="text-primary underline underline-offset-2" onClick={() => { setBody(mine.body); if (mine.subject !== undefined) setSubject(mine.subject); setMine(null); }}>Put mine back</button>
            </p>
          )}
          {open.length > 0 && !aiLoading && (
            <p role="status" className="text-xs text-foreground" data-open-fields="">
              Still to fill in: {openWords}.{" "}
              <button type="button" className="text-primary underline underline-offset-2" disabled={filling} onClick={() => void fillOpen()}>{filling ? "Looking…" : "Fill in what Velocity knows"}</button>
            </p>
          )}

          {/* File attachments */}
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" className="gap-1.5 text-xs h-7" onClick={() => fileInputRef.current?.click()}>
                <Paperclip className="size-3.5" /> Attach file
              </Button>
              <input ref={fileInputRef} type="file" multiple className="hidden" onChange={handleFileSelect} />
              <span className="text-[11px] text-muted-foreground">Up to {MAILBOX_ATTACHMENT_LIMIT_BYTES / (1024 * 1024)} MB in all</span>
            </div>
            {attachments.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {attachments.map((att, idx) => (
                  <div key={idx} className="flex items-center gap-1 bg-muted rounded-md px-2 py-1 text-xs">
                    <Paperclip className="size-3 text-muted-foreground" />
                    <span className="max-w-[140px] truncate">{att.filename}</span>
                    <span className="text-muted-foreground">({Math.round(att.size / 1024)}KB)</span>
                    <button aria-label="Remove attachment" onClick={() => removeAttachment(idx)} className="ml-1 text-muted-foreground hover:text-destructive">
                      <X className="size-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
          {state.mode === "forward" && state.originalMessage && (
            <div className="border rounded-md p-3 bg-muted/30 text-xs text-muted-foreground space-y-1">
              <div className="font-medium text-foreground">Forwarded message</div>
              <div>From: {state.originalMessage.fromName || state.originalMessage.fromEmail}</div>
              <div>Subject: {state.originalMessage.subject}</div>
              <div>Date: {new Date(state.originalMessage.date).toLocaleString()}</div>
              <div>Quoted in full below your message.</div>
              {forwardedAtts.length > 0 && (
                <div className="pt-1">
                  <div className="text-foreground">Forwarded with its attachments:</div>
                  <div className="flex flex-wrap gap-1.5 mt-1">
                    {forwardedAtts.map((att) => (
                      <div key={att.attachmentId} className="flex items-center gap-1 bg-background border rounded-md px-2 py-1">
                        <Paperclip className="size-3" />
                        <span className="max-w-[140px] truncate">{att.filename}</span>
                        {att.size > 0 && <span>({Math.round(att.size / 1024)}KB)</span>}
                        <button type="button" aria-label={`Don't forward ${att.filename}`} onClick={() => setForwardedAtts((prev) => prev.filter((x) => x.attachmentId !== att.attachmentId))} className="ml-1 hover:text-destructive">
                          <X className="size-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
          {accountOff && <CantSend>This mailbox is switched off in Sending Accounts, so it can't send. Switch it back on there to use it.</CantSend>}
        </div>
        <DialogFooter>
          {changed && !isLoading && <Button variant="ghost" className="text-muted-foreground sm:mr-auto" onClick={discard}>Discard</Button>}
          <Button variant="outline" onClick={close}>Close</Button>
          <Button onClick={handleSend} disabled={isLoading || aiLoading || filling || accountOff || !!refused}>
            {isLoading ? <Loader2 className="size-4 animate-spin mr-2" /> : <Send className="size-4 mr-2" />}
            Send
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Attachment Badge (clickable download) ────────────────────────────────────

function AttachmentBadge({ accountId, messageId, attachment, index }: {
  accountId: number;
  messageId: string;
  attachment: { filename: string; contentType: string; size: number; attachmentId?: string };
  index: number;
}) {
  const [loading, setLoading] = useState(false);
  const utils = trpc.useUtils();

  async function handleDownload() {
    const attId = (attachment as any).attachmentId ?? String(index);
    setLoading(true);
    try {
      const result = await utils.client.mailbox.getAttachment.query({ accountId, messageId, attachmentId: attId });
      const bytes = Uint8Array.from(atob(result.dataBase64), (c) => c.charCodeAt(0));
      const blob = new Blob([bytes], { type: result.contentType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = result.filename; a.click();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      toast.error("Download failed: " + e.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <Badge
      asChild
      variant="secondary"
      className="gap-1 text-xs cursor-pointer hover:bg-secondary/80 transition-colors">
      <button type="button" onClick={handleDownload} title="Click to download">
        {loading ? <Loader2 className="size-3 animate-spin" /> : <Download className="size-3" />}
        {attachment.filename}
        {attachment.size > 0 && <span className="text-muted-foreground ml-1">({Math.round(attachment.size / 1024)}KB)</span>}
      </button>
    </Badge>
  );
}

// ─── Thread Reading Pane ───────────────────────────────────────────────────────

function ThreadView({
  accountId, ownEmail, threadId, folder, folders, onBack, onCompose, onDeleted, onMoved,
}: {
  accountId: number;
  /** This mailbox's own address, so Reply answers someone else (O35). */
  ownEmail?: string;
  threadId: string; folder: string;
  folders: Array<{ name: string; path: string }>;
  onBack: () => void; onCompose: (s: ComposeState) => void;
  onDeleted: () => void; onMoved: () => void;
}) {
  const { data, isLoading } = trpc.mailbox.getThread.useQuery(
    { accountId, threadId, folder },
    { enabled: !!accountId && !!threadId }
  );
  const readOnly = useReadOnlyWorkspace();
  // What a change here shows in: the conversation, the folder counts and the
  // lists. Delete and Move left the email standing in the list.
  const refreshLists = () => {
    utils.mailbox.getThread.invalidate({ accountId, threadId });
    utils.mailbox.listFolders.invalidate();
    utils.mailbox.listThreads.invalidate();
    utils.mailbox.searchThreads.invalidate();
  };
  const markRead = trpc.mailbox.markRead.useMutation({
    onSuccess: () => {
      // Also invalidate folder counts so sidebar unread badges refresh
      // — previously only the thread refreshed, leaving stale counts.
      refreshLists();
    },
    // Opening mail marks it read by itself; a read-only workspace refuses that, and the banner already says why.
    onError: (e) => { if (!readOnly) toast.error("Failed to update read state", { description: e.message }); },
  });
  const moveToTrash = trpc.mailbox.moveToTrash.useMutation({
    onSuccess: () => { toast.success("Moved to trash"); refreshLists(); onDeleted(); },
    onError: (e) => toast.error(e.message),
  });
  const moveToFolder = trpc.mailbox.moveToFolder.useMutation({
    onSuccess: () => { toast.success("Message moved"); refreshLists(); onMoved(); },
    onError: (e) => toast.error(e.message),
  });
  const utils = trpc.useUtils();

  // Opening a conversation marks it read, once: "Mark unread" reads it again
  // from the mailbox, and used to be undone right there.
  const markedOnOpen = useRef({ threadId, ids: new Set<string>() });
  useEffect(() => {
    if (markedOnOpen.current.threadId !== threadId) markedOnOpen.current = { threadId, ids: new Set() };
    for (const m of firstSeenUnread((data as EmailMessage[]) ?? [], markedOnOpen.current.ids)) markRead.mutate({ accountId, messageId: m.messageId, read: true });
  }, [data, threadId]);

  // A conversation opens at its newest email here, not at the oldest one.
  const newestRef = useRef<HTMLDivElement>(null);
  const loaded = !!data;
  useEffect(() => {
    const el = newestRef.current;
    const box = el?.closest<HTMLElement>("[data-slot=scroll-area-viewport]");
    if (el && box) box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - 16;
  }, [threadId, loaded]);

  if (isLoading) return (
    <div className="flex-1 flex items-center justify-center">
      <Loader2 className="size-6 animate-spin text-muted-foreground" />
    </div>
  );

  const messages: EmailMessage[] = (data as EmailMessage[]) ?? [];

  if (!messages.length) return (
    <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground gap-2">
      <MailOpen className="size-10 opacity-30" />
      <p className="text-sm">Thread not found or empty.</p>
      <Button variant="outline" size="sm" onClick={onBack}>Go back</Button>
    </div>
  );

  const lastMsg = newestHere(messages)!;
  const firstMsg = messages[0];
  const moveFolders = folders.filter((f) => f.path !== folder && f.name !== folder);
  // The last message someone else sent, and the full References chain (O35).
  const reply = replyAddressing(messages, ownEmail);
  // Reply all (F26): the same, with everyone else on that message in Cc.
  const replyAll = replyAllAddressing(messages, ownEmail);

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* The buttons take a line of their own when the pane is narrow: Delete ran off the edge. */}
      <div className="px-4 py-2.5 border-b flex flex-wrap items-center gap-2 shrink-0 bg-background">
        <Button aria-label="Back" variant="ghost" size="icon" onClick={onBack} className="@5xl:hidden shrink-0">
          <ChevronLeft className="size-4" />
        </Button>
        <div className="flex-1 min-w-40">
          <h2 className="text-sm font-semibold truncate">{firstMsg.subject}</h2>
          <p className="text-xs text-muted-foreground">{messages.length} message{messages.length !== 1 ? "s" : ""}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <AnswerButton label="Reply" icon={Reply} onCompose={onCompose} state={{
            mode: "reply", accountId, to: reply?.to ?? lastMsg.fromEmail,
            subject: "Re: " + lastMsg.subject.replace(/^Re:\s*/i, ""),
            body: "", cc: "", threadId,
            inReplyTo: reply?.inReplyTo, references: reply?.references,
            threadMessages: messages,
          }} />
          {replyAll?.cc ? (
            <AnswerButton label="Reply all" icon={ReplyAll} onCompose={onCompose} state={{
              mode: "reply", all: true, accountId, to: replyAll.to,
              subject: "Re: " + lastMsg.subject.replace(/^Re:\s*/i, ""),
              body: "", cc: replyAll.cc, threadId,
              inReplyTo: replyAll.inReplyTo, references: replyAll.references,
              threadMessages: messages,
            }} />
          ) : null}
          <AnswerButton label="Forward" icon={Forward} onCompose={onCompose} state={{
            mode: "forward", accountId, to: "",
            subject: "Fwd: " + lastMsg.subject.replace(/^Fwd:\s*/i, ""),
            body: "", cc: "", threadId, originalMessage: lastMsg,
          }} />
          {moveFolders.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" className="gap-1.5 text-xs" aria-label="Move">
                  <FolderInput className="size-3.5" />
                  <span className="hidden sm:inline">Move</span>
                  <ChevronDown className="size-3" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {moveFolders.map((f) => (
                  <DropdownMenuItem key={f.path}
                    onClick={() => moveToFolder.mutate({ accountId, messageId: lastMsg.messageId, destFolder: f.path, currentFolder: folder })}>
                    <Mail className="size-3.5 mr-2" /> {f.name}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuItem
                  onClick={() => moveToFolder.mutate({ accountId, messageId: lastMsg.messageId, destFolder: "Archive", currentFolder: folder })}>
                  <Archive className="size-3.5 mr-2" /> Archive
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <Button variant="ghost" size="sm" className="gap-1.5 text-xs"
            aria-label={lastMsg.unread ? "Mark read" : "Mark unread"} title={lastMsg.unread ? "Mark as read" : "Mark as unread"}
            onClick={() => markRead.mutate({ accountId, messageId: lastMsg.messageId, read: !!lastMsg.unread })}>
            {lastMsg.unread ? <MailOpen className="size-3.5" /> : <Mail className="size-3.5" />}
            <span className="hidden sm:inline">{lastMsg.unread ? "Mark read" : "Mark unread"}</span>
          </Button>
          <SnoozePopover accountId={accountId} thread={{ threadId, subject: firstMsg.subject }} onSnoozed={() => {}} />
          <Button variant="ghost" size="sm"
            className="gap-1.5 text-xs text-destructive hover:text-destructive" aria-label="Delete"
            onClick={() => moveToTrash.mutate({ accountId, messageId: lastMsg.messageId })}
            disabled={moveToTrash.isPending}>
            {moveToTrash.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
            <span className="hidden sm:inline">Delete</span>
          </Button>
        </div>
      </div>
      <ScrollArea className="flex-1">
        <div className="p-4 space-y-4">
          {messages.map((msg) => (
            <div key={msg.messageId} ref={msg === lastMsg ? newestRef : undefined} className="border rounded-lg overflow-hidden">
              <div className="px-4 py-2.5 bg-muted/40 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-medium text-sm">{msg.fromName || msg.fromEmail}</span>
                    {msg.fromName && <span className="text-xs text-muted-foreground">&lt;{msg.fromEmail}&gt;</span>}
                  </div>
                  {msg.toEmail && <div className="text-xs text-muted-foreground mt-0.5">To: {msg.toEmail}</div>}
                  {msg.ccEmail && <div className="text-xs text-muted-foreground">CC: {msg.ccEmail}</div>}
                </div>
                <span className="text-xs text-muted-foreground whitespace-nowrap shrink-0">
                  {new Date(msg.date).toLocaleString()}
                </span>
              </div>
              <div className="p-4">
                {msg.bodyHtml ? (
                  <div
                    // A long link wraps; a newsletter wider than the pane scrolls sideways by itself.
                    // On white in both themes: an email brings its own dark text.
                    className="paper prose -m-2 overflow-x-auto rounded-md p-2 text-sm"
                    dangerouslySetInnerHTML={{ __html: sanitizeEmailHtml(msg.bodyHtml) }}
                  />
                ) : msg.bodyText ? (
                  <pre className="text-sm whitespace-pre-wrap break-words font-sans leading-relaxed">{msg.bodyText}</pre>
                ) : (
                  <p className="text-sm text-muted-foreground italic">(No message body)</p>
                )}
                {msg.attachments?.length > 0 && (
                  <div className="mt-3 pt-3 border-t flex flex-wrap gap-2">
                    {msg.attachments.map((att, i) => (
                      <AttachmentBadge key={i} accountId={accountId} messageId={msg.messageId} attachment={att} index={i} />
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      </ScrollArea>
    </div>
  );
}

// ─── Thread Row ────────────────────────────────────────────────────────────────

function ThreadRow({ thread, selected, showAccountBadge, onSelect }: {
  thread: EmailThread; selected: boolean; showAccountBadge: boolean; onSelect: () => void;
}) {
  return (
    <button onClick={onSelect}
      className={cn(
        "w-full text-left px-3 py-3 hover:bg-muted/50 transition-colors border-b last:border-b-0",
        selected && "bg-muted", thread.unread && "font-semibold"
      )}>
      <div className="flex items-center justify-between gap-2 mb-0.5">
        <span className="text-sm truncate">{thread.fromName || thread.fromEmail}</span>
        <span className="text-[11px] text-muted-foreground whitespace-nowrap">
          {new Date(thread.date).toLocaleDateString()}
        </span>
      </div>
      <div className="text-sm truncate">{thread.subject}</div>
      {thread.snippet && <div className="text-xs text-muted-foreground truncate mt-0.5">{thread.snippet}</div>}
      <div className="flex items-center gap-1.5 mt-1 flex-wrap">
        {thread.unread && <Badge variant="default" className="text-[10px] h-4 px-1.5">New</Badge>}
        {thread.messageCount > 1 && <Badge variant="secondary" className="text-[10px] h-4 px-1.5">{thread.messageCount}</Badge>}
        {showAccountBadge && thread.accountEmail && (
          <Badge variant="outline" className="text-[10px] h-4 px-1.5 font-normal truncate max-w-[140px]">{thread.accountEmail}</Badge>
        )}
        {thread.aiTriageLabel && (
          <span className={`inline-flex items-center gap-0.5 text-[10px] h-4 px-1.5 rounded-full font-medium ${
            thread.aiTriageLabel === "Urgent" ? "bg-red-100 text-red-700" :
            thread.aiTriageLabel === "Follow-up needed" ? "bg-amber-100 text-amber-700" :
            thread.aiTriageLabel === "FYI only" ? "bg-blue-100 text-blue-700" :
            "bg-muted text-muted-foreground"
          }`}>
            <Sparkles className="size-2.5" /> {thread.aiTriageLabel}
          </span>
        )}
      </div>
    </button>
  );
}

/**
 * A folder's conversations, a page at a time. Load more adds the next page
 * below; until 2026-12-31 it took the first one's place, and the place in one
 * folder was used in the next one opened.
 */
function useFolderThreads(accountId: number | undefined, folder: string, maxResults: number, enabled: boolean) {
  const q = trpc.mailbox.listThreads.useInfiniteQuery(
    { accountId: accountId ?? 0, folder, maxResults },
    { enabled: !!accountId && enabled, getNextPageParam: (last, _all, at) => olderPage(last, at) },
  );
  const pages = q.data?.pages ?? [];
  return {
    threads: eachThreadOnce(pages.flatMap((p) => p.threads as EmailThread[])),
    error: pages[0]?.error ?? null,
    olderFailed: pages.length > 1 && !!pages[pages.length - 1].error,
    isLoading: q.isLoading, refetch: q.refetch,
    hasOlder: q.hasNextPage, loadingOlder: q.isFetchingNextPage, loadOlder: () => { q.fetchNextPage(); },
  };
}

/** The button under a list that has older emails. */
function LoadOlder({ failed, loading, onClick }: { failed: boolean; loading: boolean; onClick: () => void }) {
  return (
    <div className="p-2 space-y-1">
      {failed && !loading && <p role="alert" className="text-[11px] text-center text-muted-foreground">Older emails couldn't be loaded just now.</p>}
      <Button variant="outline" size="sm" className="w-full" disabled={loading} onClick={onClick}>
        {loading ? <Loader2 className="size-3.5 mr-1.5 animate-spin" /> : null}{loading ? "Loading…" : failed ? "Try again" : "Load more"}
      </Button>
    </div>
  );
}

/** Under search results that leave older ones out. */
function MoreMatches() {
  return <p className="p-3 text-[11px] text-center text-muted-foreground">These are the newest matches. Add a word to find older ones.</p>;
}

// ─── Single-account thread list ────────────────────────────────────────────────

function SingleAccountThreadList({ accountId, folder, selectedId, onSelect, initialSearch }: {
  accountId: number; folder: string; selectedId?: string; onSelect: (id: string) => void;
  initialSearch?: string;
}) {
  const [searchQuery, setSearchQuery] = useState(initialSearch ?? "");
  const [debouncedQuery, setDebouncedQuery] = useState(initialSearch ?? "");
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Apply a late-arriving initialSearch (the ?reply= lookup resolves after
  // first render). Only seeds once, and never clobbers what the user types.
  const seededRef = useRef(false);
  useEffect(() => {
    if (seededRef.current) return;
    if (initialSearch) {
      seededRef.current = true;
      setSearchQuery(initialSearch);
      setDebouncedQuery(initialSearch);
    }
  }, [initialSearch]);

  function handleSearch(q: string) {
    setSearchQuery(q);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => setDebouncedQuery(q), 400);
  }

  const list = useFolderThreads(accountId, folder, 50, !debouncedQuery);
  // The server keeps the list briefly (L8); Refresh asks it to read the mailbox again.
  const refresh = trpc.mailbox.refresh.useMutation({
    onSuccess: () => { list.refetch(); },
    onError: (e) => toast.error("Refresh failed: " + e.message),
  });
  const { data: searchData, isLoading: searchLoading, error: searchError } = trpc.mailbox.searchThreads.useQuery(
    { accountId, query: debouncedQuery, folder, maxResults: 100 },
    { enabled: !!accountId && !!debouncedQuery }
  );

  const threads: EmailThread[] = debouncedQuery
    ? ((searchData?.threads ?? []) as EmailThread[])
    : list.threads;
  const loading = debouncedQuery ? searchLoading : list.isLoading;

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="px-3 py-2 border-b space-y-2 shrink-0">
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">{threads.length} thread{threads.length !== 1 ? "s" : ""}</span>
          <Button aria-label="Refresh" variant="ghost" size="icon" disabled={refresh.isPending} onClick={() => refresh.mutate({ accountIds: [accountId] })} className="size-7"><RefreshCw className={cn("size-3.5", refresh.isPending && "animate-spin")} /></Button>
        </div>
        <div className="relative">
          <Search className="absolute left-2 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
          <Input aria-label="Search messages" value={searchQuery} onChange={(e) => handleSearch(e.target.value)}
            placeholder="Search messages..." className="pl-7 h-7 text-xs" />
        </div>
      </div>
      {loading ? (
        <div className="flex-1 flex items-center justify-center"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>
      ) : !threads.length ? (
        <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground gap-2 p-4">
          {!debouncedQuery && list.error ? (
            <>
              <AlertCircle className="size-8 opacity-40 text-amber-500" />
              <p className="text-xs text-center font-medium text-foreground">Couldn't load this folder</p>
              {/* The provider's own error text — an empty folder and a broken
                  fetch are different facts and must not share an empty-state. */}
              <p className="text-[11px] text-center break-words max-w-[240px]">{list.error}</p>
            </>
          ) : (
            <>
              <MailOpen className="size-8 opacity-30" />
              <p className="text-xs text-center">{debouncedQuery ? (searchError ? "This mailbox couldn't be searched just now. Try again in a minute." : `No results for "${debouncedQuery}"`) : "This folder is empty."}</p>
            </>
          )}
        </div>
      ) : (
        <ScrollArea className="flex-1">
          {threads.map((t) => (
            <ThreadRow key={t.threadId} thread={t} selected={selectedId === t.threadId}
              showAccountBadge={false} onSelect={() => onSelect(t.threadId)} />
          ))}
          {!!debouncedQuery && searchData?.more && <MoreMatches />}
          {!debouncedQuery && list.hasOlder && <LoadOlder failed={list.olderFailed} loading={list.loadingOlder} onClick={list.loadOlder} />}
        </ScrollArea>
      )}
    </div>
  );
}

// ─── Central Inbox (supports up to 5 accounts) ────────────────────────────────

function CentralInboxThreadList({ accounts, selectedId, onSelect }: {
  accounts: Account[]; selectedId?: string; onSelect: (threadId: string, accountId: number) => void;
}) {
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  function handleSearch(q: string) {
    setSearchQuery(q);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => setDebouncedQuery(q), 400);
  }

  const q0 = useFolderThreads(accounts[0]?.id, "INBOX", 30, !debouncedQuery);
  const q1 = useFolderThreads(accounts[1]?.id, "INBOX", 30, !debouncedQuery);
  const q2 = useFolderThreads(accounts[2]?.id, "INBOX", 30, !debouncedQuery);
  const q3 = useFolderThreads(accounts[3]?.id, "INBOX", 30, !debouncedQuery);
  const q4 = useFolderThreads(accounts[4]?.id, "INBOX", 30, !debouncedQuery);
  const s0 = trpc.mailbox.searchThreads.useQuery({ accountId: accounts[0]?.id ?? 0, query: debouncedQuery, folder: "INBOX", maxResults: 100 }, { enabled: !!accounts[0] && !!debouncedQuery });
  const s1 = trpc.mailbox.searchThreads.useQuery({ accountId: accounts[1]?.id ?? 0, query: debouncedQuery, folder: "INBOX", maxResults: 100 }, { enabled: !!accounts[1] && !!debouncedQuery });
  const s2 = trpc.mailbox.searchThreads.useQuery({ accountId: accounts[2]?.id ?? 0, query: debouncedQuery, folder: "INBOX", maxResults: 100 }, { enabled: !!accounts[2] && !!debouncedQuery });
  const s3 = trpc.mailbox.searchThreads.useQuery({ accountId: accounts[3]?.id ?? 0, query: debouncedQuery, folder: "INBOX", maxResults: 100 }, { enabled: !!accounts[3] && !!debouncedQuery });
  const s4 = trpc.mailbox.searchThreads.useQuery({ accountId: accounts[4]?.id ?? 0, query: debouncedQuery, folder: "INBOX", maxResults: 100 }, { enabled: !!accounts[4] && !!debouncedQuery });
  const qs = [q0, q1, q2, q3, q4].slice(0, accounts.length);
  // As the single list: the server keeps each inbox briefly (L8), and Refresh reads them again.
  const refreshAll = trpc.mailbox.refresh.useMutation({
    onSuccess: () => { qs.forEach((q) => q.refetch()); },
    onError: (e) => toast.error("Refresh failed: " + e.message),
  });
  const ss = [s0, s1, s2, s3, s4].slice(0, accounts.length);
  const older = qs.filter((q) => q.hasOlder);
  // A mailbox that couldn't be read is not an empty one.
  const notLoaded = debouncedQuery ? [] : accounts.slice(0, qs.length).filter((_, i) => qs[i].error).map((a) => a.email);
  const isLoading = debouncedQuery ? ss.some((q) => q.isLoading) : qs.some((q) => q.isLoading);
  const allThreads: EmailThread[] = debouncedQuery
    ? ss.flatMap((q, i) => ((q.data?.threads ?? []) as EmailThread[]).map((t) => ({ ...t, accountId: accounts[i].id, accountEmail: accounts[i].email })))
        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
    : qs.flatMap((q, i) => q.threads.map((t) => ({ ...t, accountId: accounts[i].id, accountEmail: accounts[i].email })))
        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="px-3 py-2 border-b space-y-2 shrink-0">
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">{allThreads.length} thread{allThreads.length !== 1 ? "s" : ""}</span>
          <Button aria-label="Refresh" variant="ghost" size="icon" disabled={refreshAll.isPending || accounts.length === 0} onClick={() => refreshAll.mutate({ accountIds: accounts.slice(0, 5).map((a) => a.id) })} className="size-7"><RefreshCw className={cn("size-3.5", refreshAll.isPending && "animate-spin")} /></Button>
        </div>
        <div className="relative">
          <Search className="absolute left-2 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
          <Input aria-label="Search all inboxes" value={searchQuery} onChange={(e) => handleSearch(e.target.value)}
            placeholder="Search all inboxes..." className="pl-7 h-7 text-xs" />
        </div>
      </div>
      {notLoaded.length > 0 && !isLoading && (
        <p role="alert" className="px-3 py-1.5 border-b text-[11px] text-muted-foreground flex items-start gap-1.5 shrink-0">
          <AlertCircle className="size-3.5 mt-px shrink-0 text-amber-500" /> <span className="min-w-0 break-words">Couldn't load {notLoaded.join(", ")}. Press Refresh to try again.</span>
        </p>
      )}
      {isLoading ? (
        <div className="flex-1 flex items-center justify-center"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>
      ) : !allThreads.length ? (
        <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground gap-2 p-4">
          <MailOpen className="size-8 opacity-30" />
          <p className="text-xs text-center">{!debouncedQuery ? (notLoaded.length ? "Nothing to show yet." : "No messages across any account.") : ss.some((q) => q.error) ? "Some mailboxes couldn't be searched just now. Try again in a minute." : `No results for "${debouncedQuery}"`}</p>
        </div>
      ) : (
        <ScrollArea className="flex-1">
          {allThreads.map((t) => (
            <ThreadRow key={t.accountId + "-" + t.threadId} thread={t} selected={selectedId === t.threadId}
              showAccountBadge={true} onSelect={() => onSelect(t.threadId, t.accountId!)} />
          ))}
          {!!debouncedQuery && ss.some((q) => q.data?.more) && <MoreMatches />}
          {!debouncedQuery && older.length > 0 && <LoadOlder failed={older.some((q) => q.olderFailed)} loading={older.some((q) => q.loadingOlder)} onClick={() => older.forEach((q) => q.loadOlder())} />}
        </ScrollArea>
      )}
    </div>
  );
}

// ─── Main Page ─────────────────────────────────────────────────────────────────

type SelectedView = { type: "central" } | { type: "account"; accountId: number };

/** Retired page wrapper (F25): the redirect sends /mailbox to the reply workspace. */
export default function MailboxPage() {
  return (
    <Shell title="My Mailbox">
      <PageHeader title="My Mailbox" description="Manage your connected email accounts, compose new messages, and track replies across all inboxes. All sent emails are automatically logged to the relevant contact and deal records." pageKey="mailbox"
        icon={<Mail className="size-5" />}
      />
      {/* What is holding sends right now, if anything (audit 2026-10-20, U1). */}
      <SendingStatusBar surface="mailbox" />
      <MailboxPanel className="h-[calc(100vh-8.5rem)]" />
    </Shell>
  );
}

/**
 * The mailbox itself: accounts and folders, the thread list, the reading pane
 * with Reply, Reply all and Forward, and Compose. `?reply=<id>` in the URL
 * opens that reply's thread, or the reply itself where it came to a mailbox
 * that isn't listed here. The caller sizes it.
 */
export function MailboxPanel({ className }: { className?: string }) {
  const { user } = useAuth();
  const [selectedView, setSelectedView] = useState<SelectedView>({ type: "central" });
  const [selectedFolder, setSelectedFolder] = useState("INBOX");
  const [selectedThreadId, setSelectedThreadId] = useState<string | undefined>();
  const [selectedThreadAccountId, setSelectedThreadAccountId] = useState<number | undefined>();
  const [composeState, setComposeState] = useState<ComposeState | null>(null);
  const [repUserId, setRepUserId] = useState<number | undefined>();
  // Where only one column fits: the mailboxes and folders instead of the list.
  const [showFolders, setShowFolders] = useState(false);

  // Deep-link from the Inbox "Open in Mailbox" link: /mailbox?reply=<id>.
  // Resolve the reply → its sending account + sender email, switch to that
  // account view, and seed the thread-list search so the exact
  // conversation surfaces instead of dumping the user on a generic inbox.
  const [replyId] = useState<number | null>(() => {
    if (typeof window === "undefined") return null;
    const v = new URLSearchParams(window.location.search).get("reply");
    return v && /^\d+$/.test(v) ? Number(v) : null;
  });
  const [initialThreadSearch, setInitialThreadSearch] = useState<string | undefined>();
  const locatedReply = trpc.mailbox.locateReply.useQuery(
    { replyId: replyId! },
    { enabled: !!replyId, retry: false },
  );

  const { data: accounts = [], isLoading: accountsLoading } = trpc.mailbox.listAccounts.useQuery({ repUserId }, { enabled: true });

  // ── Per-member persistence ──────────────────────────────────────────────
  // The mailbox you worked in STAYS selected across visits — previously every
  // mount reset to the central view and each team member had to re-click
  // their own account (idris.grant@… every single time). Keyed by user id so
  // the choice is the member's own, and validated against the live account
  // list so a disconnected mailbox falls back to central instead of a blank
  // screen. The ?reply= deep-link wins over the stored view — a link that
  // says "open THIS conversation" must not be overridden by a preference.
  const hydratedViewRef = useRef(false);
  useEffect(() => {
    if (hydratedViewRef.current || !user?.id || accountsLoading) return;
    hydratedViewRef.current = true;
    if (replyId) return;
    const saved = loadPerUserPref<{ view: SelectedView; folder: string }>(user.id, "mailbox_view");
    if (!saved) return;
    if (saved.view?.type === "account" && accounts.some((a: any) => a.id === (saved.view as any).accountId)) {
      setSelectedView(saved.view);
      if (saved.folder) setSelectedFolder(saved.folder);
    }
  }, [user?.id, accountsLoading, accounts, replyId]);
  useEffect(() => {
    // Only after hydration — otherwise the initial "central" default would
    // overwrite the stored choice before it was ever read.
    if (!hydratedViewRef.current || !user?.id) return;
    savePerUserPref(user.id, "mailbox_view", { view: selectedView, folder: selectedFolder });
  }, [selectedView, selectedFolder, user?.id]);

  // When the ?reply= deep-link resolves, jump to that account's inbox and
  // pre-seed the thread search with the sender's email. Runs once.
  const appliedReplyRef = useRef(false);
  const [, setLocation] = useLocation();
  useEffect(() => {
    if (appliedReplyRef.current) return;
    const r = locatedReply.data;
    if (!r || accountsLoading) return;
    appliedReplyRef.current = true;
    // It came to a mailbox this tab doesn't list, such as one of the workspace's:
    // opening that one showed its newest fifty emails, and seldom this one. The
    // reply is read, and answered, under Replies.
    if (r.inReplies && !(accounts as Account[]).some((a) => a.id === r.sendingAccountId)) {
      setLocation(`/v2/inbox?reply=${replyId}`, { replace: true });
      return;
    }
    if (r.sendingAccountId) {
      setSelectedView({ type: "account", accountId: r.sendingAccountId });
    }
    if (r.fromEmail) setInitialThreadSearch(r.fromEmail);
  }, [locatedReply.data, accountsLoading, accounts, replyId, setLocation]);

  const currentAccountId = selectedView.type === "account" ? selectedView.accountId : undefined;
  const { data: folders = [] } = trpc.mailbox.listFolders.useQuery({ accountId: currentAccountId!, repUserId }, { enabled: !!currentAccountId });
  const { data: teamData } = trpc.team.list.useQuery(undefined, { enabled: true });

  // The workspace role, as mailbox's resolveTargetUser checks it (R10).
  const isManager = useWorkspaceRole().isManager;

  const folderList: Array<{ name: string; path: string }> = (folders as any[]).length
    ? (folders as Array<{ name: string; path: string }>)
    : [
        { name: "Inbox", path: "INBOX" }, { name: "Sent", path: "SENT" },
        { name: "Drafts", path: "DRAFTS" }, { name: "Trash", path: "TRASH" }, { name: "Spam", path: "SPAM" },
      ];

  function selectThread(threadId: string, accountId?: number) {
    setSelectedThreadId(threadId);
    setSelectedThreadAccountId(accountId ?? currentAccountId);
  }
  function clearThread() { setSelectedThreadId(undefined); setSelectedThreadAccountId(undefined); }
  const composeFrom = currentAccountId ?? (accounts as Account[])[0]?.id;
  const newWaits = useHasKeptEmail(composeFrom ? emailKey({ mode: "new", accountId: composeFrom }) : "");
  function openCompose() {
    const accId = composeFrom;
    if (!accId) { toast.error("Connect a mailbox on Connected Accounts first."); return; }
    setComposeState({ mode: "new", accountId: accId, to: "", subject: "", body: "", cc: "" });
  }

  const folderIcon = (path: string) => {
    const p = path.toUpperCase();
    if (p === "INBOX") return Inbox; if (p === "SENT") return Send;
    if (p === "TRASH") return Trash2; if (p === "SPAM") return AlertCircle;
    if (p === "ARCHIVE") return Archive; return Mail;
  };

  const readingPaneAccountId = selectedThreadAccountId ?? currentAccountId;
  const viewName = selectedView.type === "central" ? "Central Inbox"
    : `${folderList.find((f) => f.path === selectedFolder)?.name ?? selectedFolder} · ${(accounts as Account[]).find((a) => a.id === currentAccountId)?.email ?? ""}`;

  return (
    <>
      {/* Three columns where they fit. With less room the folders step aside
          while an email is open; on a phone there is one column at a time.
          The panel's own width decides, as the app's menu takes some of the
          window: on a phone an email was left a strip off the screen. */}
      <div className={cn("@container flex flex-col", className)}>
      <div className="flex flex-1 min-h-0 overflow-hidden">

        {/* Left panel */}
        <div className={cn("shrink-0 border-r bg-muted/20 flex-col overflow-hidden w-full @2xl:w-52 @2xl:flex",
          showFolders ? "flex" : "hidden", selectedThreadId && "@2xl:hidden @5xl:flex")}>
          <div className="p-2.5 border-b space-y-2">
            <Button variant="ghost" size="sm" className="w-full justify-start @2xl:hidden" onClick={() => setShowFolders(false)}>
              <ChevronLeft className="size-4 mr-1" /> Back to the list
            </Button>
            <Button size="sm" className="w-full" onClick={() => openCompose()} disabled={!(accounts as Account[]).length}
              title={(accounts as Account[]).length ? "Write a new email" : "Connect a mailbox on Connected Accounts to compose"}>
              <Pencil className="size-3.5 mr-2" /> {newWaits ? CONTINUE_LABEL.new : "Compose"}
            </Button>
            {isManager && (teamData as any[])?.length > 0 && (
              <Select value={repUserId?.toString() ?? "me"}
                onValueChange={(v) => { setRepUserId(v === "me" ? undefined : Number(v)); setSelectedView({ type: "central" }); clearThread(); }}>
                <SelectTrigger className="h-8 text-xs">
                  <Users className="size-3 mr-1" />
                  <SelectValue placeholder="View rep..." />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="me">My Mailbox</SelectItem>
                  {(teamData as any[])?.map((m: any) => (
                    <SelectItem key={m.userId} value={m.userId.toString()}>{m.name ?? m.email}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          <VoiceCallbacksLink />
          {/* min-h-0 is required for flex children inside an
              overflow-hidden parent — without it the intrinsic height of
              the folder list prevents flex-1 from clipping, so the
              scrollbar never appears. */}
          <ScrollArea className="flex-1 min-h-0">
            <div className="p-2 space-y-0.5">
              <button
                onClick={() => { setSelectedView({ type: "central" }); setSelectedFolder("INBOX"); clearThread(); setShowFolders(false); }}
                className={cn(
                  "w-full text-left px-2 py-1.5 rounded-md text-xs flex items-center gap-2 transition-colors font-medium",
                  selectedView.type === "central" ? "bg-primary/10 text-primary" : "hover:bg-muted text-foreground"
                )}>
                <Inbox className="size-3.5 shrink-0" />
                <span>Central Inbox</span>
                {(accounts as Account[]).length > 0 && (
                  <Badge variant="secondary" className="ml-auto text-[10px] h-4 px-1">{(accounts as Account[]).length}</Badge>
                )}
              </button>

              {accountsLoading ? (
                <div className="flex justify-center py-2"><Loader2 className="size-4 animate-spin text-muted-foreground" /></div>
              ) : (accounts as Account[]).length ? (
                <>
                  <div className="text-[10px] uppercase tracking-wider text-muted-foreground px-2 pt-3 pb-1">Accounts</div>
                  {(accounts as Account[]).map((acc) => (
                    <button key={acc.id}
                      onClick={() => { setSelectedView({ type: "account", accountId: acc.id }); setSelectedFolder("INBOX"); clearThread(); setShowFolders(false); }}
                      className={cn(
                        "w-full text-left px-2 py-1.5 rounded-md text-xs flex items-center gap-2 transition-colors",
                        selectedView.type === "account" && (selectedView as any).accountId === acc.id
                          ? "bg-primary/10 text-primary" : "hover:bg-muted text-muted-foreground"
                      )}>
                      <Mail className="size-3 shrink-0" />
                      <span className="truncate flex-1">{acc.email}</span>
                    </button>
                  ))}
                </>
              ) : (
                <NoMailboxConnected viewingRep={!!repUserId} />
              )}

              {selectedView.type === "account" && (
                <>
                  <div className="text-[10px] uppercase tracking-wider text-muted-foreground px-2 pt-3 pb-1">Folders</div>
                  {folderList.map((f) => {
                    const Icon = folderIcon(f.path);
                    return (
                      <button key={f.path}
                        onClick={() => { setSelectedFolder(f.path); clearThread(); setShowFolders(false); }}
                        className={cn(
                          "w-full text-left px-2 py-1.5 rounded-md text-xs flex items-center gap-2 transition-colors",
                          selectedFolder === f.path ? "bg-primary/10 text-primary" : "hover:bg-muted text-muted-foreground"
                        )}>
                        <Icon className="size-3 shrink-0" />
                        <span className="truncate">{f.name}</span>
                      </button>
                    );
                  })}
                </>
              )}
            </div>
          </ScrollArea>
        </div>

        {/* Center panel: thread list */}
        <div className={cn("shrink-0 border-r flex-col overflow-hidden w-full @2xl:w-80 @2xl:flex", showFolders || selectedThreadId ? "hidden" : "flex")}>
          <div className="flex items-center gap-2 p-2 border-b shrink-0 @2xl:hidden">
            <Button variant="outline" size="sm" className="flex-1 min-w-0 justify-start" aria-label={`Mailboxes and folders, now ${viewName}`} onClick={() => setShowFolders(true)}>
              <Inbox className="size-3.5 mr-1 shrink-0" /> <span className="truncate">{viewName}</span> <ChevronDown className="size-3 ml-auto shrink-0" />
            </Button>
            <Button size="sm" onClick={() => openCompose()} disabled={!(accounts as Account[]).length}><Pencil className="size-3.5 mr-1" /> {newWaits ? CONTINUE_LABEL.new : "Compose"}</Button>
          </div>
          {selectedView.type === "central" ? (
            (accounts as Account[]).length ? (
              <CentralInboxThreadList accounts={accounts as Account[]} selectedId={selectedThreadId}
                onSelect={(threadId, accountId) => selectThread(threadId, accountId)} />
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground gap-2 p-4">
                <MailOpen className="size-8 opacity-30" />
                <p className="text-xs text-center">
                  {accountsLoading ? "Loading mailboxes…" : repUserId ? "This rep hasn't connected a mailbox yet." : "Connect your Microsoft 365 / Outlook mailbox on Connected Accounts to read and send mail here."}
                </p>
              </div>
            )
          ) : (
            <SingleAccountThreadList
              accountId={(selectedView as { type: "account"; accountId: number }).accountId}
              folder={selectedFolder} selectedId={selectedThreadId} onSelect={(id) => selectThread(id)}
              initialSearch={initialThreadSearch} />
          )}
        </div>

        {/* Right panel: reading pane */}
        <div className={cn("flex-1 min-w-0 flex-col overflow-hidden @2xl:flex", selectedThreadId && !showFolders ? "flex" : "hidden")}>
          {selectedThreadId && readingPaneAccountId ? (
            <ThreadView
              accountId={readingPaneAccountId} threadId={selectedThreadId}
              ownEmail={(accounts as Account[]).find((a) => a.id === readingPaneAccountId)?.email}
              folder={selectedView.type === "account" ? selectedFolder : "INBOX"}
              folders={folderList} onBack={clearThread}
              onCompose={(s) => setComposeState(s)} onDeleted={clearThread} onMoved={clearThread} />
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground gap-3">
              <MailOpen className="size-12 opacity-20" />
              <div className="text-center">
                <p className="text-sm font-medium">No message selected</p>
                <p className="text-xs mt-1">Select a thread from the list to read it here.</p>
              </div>
              {(accounts as Account[]).length > 0 && (
                <Button size="sm" variant="outline" onClick={() => openCompose()}>
                  <Pencil className="size-3.5 mr-2" /> {newWaits ? CONTINUE_LABEL.new : "Compose new email"}
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
      </div>

      {composeState && (
        <ComposeDialog
          state={composeState}
          account={(accounts as Account[]).find((a) => a.id === composeState.accountId)}
          onClose={() => setComposeState(null)}
        />
      )}
    </>
  );
}
