/**
 * EntityDetail — shared detail-page chrome for CRM entities.
 *
 * Provides the tabs layout (Overview · Activities · Notes · Related · Files)
 * used by /accounts/:id, /contacts/:id, /leads/:id, /opportunities/:id.
 *
 * The caller supplies:
 *   - `header` (already wrapped in <PageHeader>)
 *   - `overview` (the entity-specific summary panel)
 *   - `related` (entity-specific related-records panel — e.g. opps under
 *     an account, contact roles on an opp)
 *   - `entityType` + `entityId` — passed to Activities/Notes/Files tabs
 *     so they fetch the right slice via the existing tRPC endpoints.
 *
 * The Activities tab reuses the existing `trpc.activities.list` endpoint
 * which already takes (relatedType, relatedId). The Notes tab uses the
 * new `trpc.crmNotes.*` endpoints. Files uses `trpc.attachments.*`.
 */
import { ReactNode, useState } from "react";
import { trpc } from "@/lib/trpc";
import { draftSent, logKey, useKeptDraft, useKeptFields } from "@/lib/keptDrafts";
import { insertMention, mentionCandidates, mentionQueryAt, mentionsAsText } from "@/lib/mentions";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";
import {
  Activity,
  FileText,
  Pin,
  PinOff,
  Trash2,
  Upload,
  Download,
  StickyNote,
  LinkIcon,
  Phone,
  Mail,
  Calendar,
} from "lucide-react";
import { EmptyState } from "@/components/usip/Shell";
import { confirmAction } from "@/components/usip/Common";

/** "prospect" is a person on People (layout step 5 part 3): the person page uses these tabs too. */
export type CrmEntityType = "account" | "contact" | "lead" | "opportunity" | "customer" | "prospect";

/**
 * A second record whose activity, notes and files belong on the same page:
 * a person's CRM contact (the contact pages are retired, R47), so what was
 * logged there before still shows. New entries go to the page's own record.
 */
export type AlsoRecord = { entityType: CrmEntityType; entityId: number } | null | undefined;

/** A person and their contact share an address, so both bring the campaign emails sent to it (services/timelineEmails). */
export function onceEach(rows: any[]): any[] { return [...new Map(rows.map((r) => [r.id, r])).values()]; }

const byNewest = (at: (r: any) => unknown) => (a: any, b: any) =>
  new Date(at(b) as any).getTime() - new Date(at(a) as any).getTime();

function ActivityIcon({ type }: { type: string }) {
  if (type === "call") return <Phone className="size-3.5" />;
  if (type === "meeting") return <Calendar className="size-3.5" />;
  if (type === "email") return <Mail className="size-3.5" />;
  if (type === "note") return <StickyNote className="size-3.5" />;
  return <Activity className="size-3.5" />;
}

function fmt(t: any): string {
  if (!t) return "";
  try { return new Date(t).toLocaleString(); } catch { return String(t); }
}

/* ─── Activities tab ────────────────────────────────────────────────── */
function ActivitiesTab({ entityType, entityId, also }: { entityType: CrmEntityType; entityId: number; also?: AlsoRecord }) {
  const utils = trpc.useUtils();
  const { data: own, isLoading } = trpc.activities.list.useQuery({ relatedType: entityType, relatedId: entityId });
  const { data: linked } = trpc.activities.list.useQuery(
    { relatedType: also?.entityType ?? entityType, relatedId: also?.entityId ?? 0 },
    { enabled: !!also },
  );
  const data = also && linked?.length ? onceEach([...(own ?? []), ...linked]).sort(byNewest((a) => a.occurredAt ?? a.createdAt)) : own;
  const [callOpen, setCallOpen] = useState(false);
  const invalidate = () => utils.activities.list.invalidate({ relatedType: entityType, relatedId: entityId });
  // Shared with the record's drawer: the same call, wherever its notes were begun.
  const callForm = useKeptFields(logKey("call", entityType, entityId));
  const logCall = trpc.activities.logCall.useMutation({ onSuccess: () => { callForm.drop(); invalidate(); setCallOpen(false); toast.success("Call logged"); }, onError: (e) => toast.error(e.message) });

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Button size="sm" variant="outline" onClick={() => setCallOpen(true)}><Phone className="size-3.5 mr-1" /> {callForm.filled ? "Log call (draft)" : "Log call"}</Button>
      </div>
      {isLoading ? <div className="text-sm text-muted-foreground p-6">Loading…</div> :
        !data || data.length === 0 ? <EmptyState icon={Activity} title="No activity yet" description="Calls, meetings, emails, and notes will appear here." /> :
        <ul className="divide-y rounded-lg border bg-card">
          {data.map((a: any) => (
            <li key={a.id} className="p-3 flex gap-3">
              <div className="mt-0.5 size-6 rounded-full bg-secondary flex items-center justify-center text-muted-foreground">
                <ActivityIcon type={a.type} />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 text-sm">
                  <span className="font-medium">{a.subject ?? a.type}</span>
                  <Badge variant="outline" className="text-[10px]">{a.type}</Badge>
                  {a.callDurationSec ? <span className="text-[11px] text-muted-foreground">{Math.round(a.callDurationSec / 60)}m</span> : null}
                </div>
                {a.body && <div className="text-xs text-muted-foreground mt-0.5 whitespace-pre-wrap line-clamp-4">{a.body}</div>}
                <div className="text-[11px] text-muted-foreground mt-1">{fmt(a.occurredAt ?? a.createdAt)}</div>
              </div>
            </li>
          ))}
        </ul>
      }
      <Dialog open={callOpen} onOpenChange={setCallOpen}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader><DialogTitle>Log call</DialogTitle></DialogHeader>
          <CallLogForm field={callForm.field} onSubmit={(payload) => logCall.mutate({ relatedType: entityType, relatedId: entityId, ...payload })} isPending={logCall.isPending} onCancel={() => setCallOpen(false)} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CallLogForm({ field, onSubmit, isPending, onCancel }: {
  field: ReturnType<typeof useKeptFields>["field"];
  onSubmit: (p: { disposition: any; durationSec: number; outcome?: string; notes?: string }) => void;
  isPending: boolean; onCancel: () => void;
}) {
  return (
    <form data-kept className="space-y-3" onSubmit={(e) => {
      e.preventDefault();
      const typed = new FormData(e.currentTarget), text = (name: string) => String(typed.get(name) ?? "");
      onSubmit({ disposition: text("disposition"), durationSec: Math.round(Number(text("minutes")) * 60), outcome: text("outcome") || undefined, notes: text("notes") || undefined });
    }}>
      <div>
        <label className="text-xs text-muted-foreground">Disposition</label>
        <select aria-label="Disposition" className="w-full bg-secondary rounded-md px-2 py-1.5 text-sm mt-1" {...field("disposition", "connected")}>
          {["connected", "voicemail", "no_answer", "bad_number", "gatekeeper", "callback_requested", "not_interested"].map((d) => <option key={d} value={d}>{d.replace(/_/g, " ")}</option>)}
        </select>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="text-xs text-muted-foreground">Duration (minutes)</label>
          <input aria-label="Duration (minutes)" type="number" min={0} className="w-full bg-secondary rounded-md px-2 py-1.5 text-sm mt-1" {...field("minutes", "5")} />
        </div>
        <div>
          <label className="text-xs text-muted-foreground">Outcome (optional)</label>
          <input aria-label="Outcome (optional)" type="text" className="w-full bg-secondary rounded-md px-2 py-1.5 text-sm mt-1" {...field("outcome")} placeholder="next steps…" />
        </div>
      </div>
      <div>
        <label className="text-xs text-muted-foreground">Notes</label>
        <Textarea aria-label="Notes" rows={3} {...field("notes")} />
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
        <Button type="submit" size="sm" disabled={isPending}>Save call</Button>
      </div>
    </form>
  );
}

/* ─── Notes tab ─────────────────────────────────────────────────────── */
/** Also the record drawer's notes, as RecordNotes: one notes store (R45). */
function NotesTab({ entityType, entityId, also }: { entityType: CrmEntityType; entityId: number; also?: AlsoRecord }) {
  const utils = trpc.useUtils();
  const { data: own, isLoading } = trpc.crmNotes.list.useQuery({ entityType, entityId });
  const { data: linked } = trpc.crmNotes.list.useQuery(
    { entityType: also?.entityType ?? entityType, entityId: also?.entityId ?? 0 },
    { enabled: !!also },
  );
  // Pinned first, then newest, across both records — the server's own order.
  const data = also && linked?.length
    ? [...(own ?? []), ...linked].sort((a, b) => Number(b.pinned) - Number(a.pinned) || byNewest((n) => n.createdAt)(a, b))
    : own;
  const [draft, setDraft] = useKeptDraft(`note:${entityType}:${entityId}`);
  const invalidate = () => {
    void utils.crmNotes.list.invalidate({ entityType, entityId });
    if (also) void utils.crmNotes.list.invalidate({ entityType: also.entityType, entityId: also.entityId });
  };
  const create = trpc.crmNotes.create.useMutation({ onSuccess: (_r, sent) => { draftSent(`note:${sent.entityType}:${sent.entityId}`, sent.body); invalidate(); }, onError: (e) => toast.error(e.message) });
  const update = trpc.crmNotes.update.useMutation({ onSuccess: invalidate, onError: (e) => toast.error(e.message) });
  const del = trpc.crmNotes.delete.useMutation({ onSuccess: invalidate, onError: (e) => toast.error(e.message) });

  // @mention by picking a teammate (audit 2026-10-20, R105): the drawer said
  // to type the raw `@[Name](user:1)` token. "@" and a few letters now offer
  // the workspace's active members, and picking one writes the token.
  const { data: team } = trpc.team.list.useQuery();
  const members = (team ?? [])
    .filter((m: { deactivatedAt?: unknown }) => !m.deactivatedAt)
    .map((m: { userId: number; name: string | null }) => ({ userId: m.userId, name: m.name }));
  const [caret, setCaret] = useState(0);
  const mention = mentionQueryAt(draft, caret);
  const candidates = mention ? mentionCandidates(members, mention.query) : [];
  const pick = (m: { userId: number; name: string | null }) => {
    if (!mention) return;
    const next = insertMention(draft, mention.start, caret, { userId: m.userId, name: m.name ?? "" });
    setDraft(next.text);
    setCaret(next.caret);
  };
  const track = (e: { currentTarget: HTMLTextAreaElement }) => setCaret(e.currentTarget.selectionStart ?? e.currentTarget.value.length);

  return (
    <div className="space-y-3">
      <Card>
        <CardContent className="pt-4 space-y-2">
          <Textarea data-kept aria-label="New note" value={draft}
            onChange={(e) => { setDraft(e.target.value); track(e); }}
            onKeyUp={track} onClick={track}
            placeholder="Add a note… type @ to mention a teammate" rows={3} />
          {candidates.length > 0 && (
            <ul role="listbox" aria-label="Mention a teammate" className="rounded-md border bg-popover text-sm shadow-sm">
              {candidates.map((m) => (
                <li key={m.userId} role="option" aria-selected={false}>
                  <button type="button" className="w-full text-left px-3 py-1.5 hover:bg-muted" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(m)}>
                    @{m.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex justify-end">
            <Button size="sm" disabled={!draft.trim() || create.isPending}
              onClick={() => create.mutate({ entityType, entityId, body: draft.trim() })}>
              Save note
            </Button>
          </div>
        </CardContent>
      </Card>
      {isLoading ? <div className="text-sm text-muted-foreground">Loading…</div> :
        !data || data.length === 0 ? <EmptyState icon={StickyNote} title="No notes yet" /> :
        <ul className="space-y-2">
          {data.map((n) => (
            <li key={n.id} className={`rounded-lg border bg-card p-3 ${n.pinned ? "border-amber-300/60" : ""}`}>
              <div className="flex justify-between items-start gap-2">
                <div className="text-sm whitespace-pre-wrap flex-1">{mentionsAsText(n.body)}</div>
                <div className="flex gap-1 shrink-0">
                  <Button aria-label={n.pinned ? "Unpin note" : "Pin note"} variant="ghost" size="icon" className="size-7"
                    onClick={() => update.mutate({ id: n.id, pinned: !n.pinned })}>
                    {n.pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
                  </Button>
                  <Button aria-label="Delete note" variant="ghost" size="icon" className="size-7 text-destructive"
                    onClick={() => { confirmAction({ title: "Delete this note?", description: "This note will be permanently removed. This cannot be undone.", confirmLabel: "Delete" }, () => { del.mutate({ id: n.id }); }); }}>
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </div>
              <div className="text-[11px] text-muted-foreground mt-1">{fmt(n.createdAt)}</div>
            </li>
          ))}
        </ul>
      }
    </div>
  );
}

/* ─── Files tab ─────────────────────────────────────────────────────── */
/** Also the record drawer's Files, as RecordAttachments: one list (R46). */
function FilesTab({ entityType, entityId, also }: { entityType: CrmEntityType; entityId: number; also?: AlsoRecord }) {
  const utils = trpc.useUtils();
  const { data: own, isLoading } = trpc.attachments.list.useQuery({ relatedType: entityType, relatedId: entityId });
  const { data: linked } = trpc.attachments.list.useQuery(
    { relatedType: also?.entityType ?? entityType, relatedId: also?.entityId ?? 0 },
    { enabled: !!also },
  );
  const data = also && linked?.length ? [...(own ?? []), ...linked].sort(byNewest((f) => f.createdAt)) : own;
  const upload = trpc.attachments.upload.useMutation({
    onSuccess: () => { utils.attachments.list.invalidate({ relatedType: entityType, relatedId: entityId }); toast.success("Uploaded"); },
    onError: (e) => toast.error(e.message),
  });
  const del = trpc.attachments.delete.useMutation({
    onSuccess: () => {
      void utils.attachments.list.invalidate({ relatedType: entityType, relatedId: entityId });
      if (also) void utils.attachments.list.invalidate({ relatedType: also.entityType, relatedId: also.entityId });
    },
    onError: (e) => toast.error(e.message),
  });

  const onPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) { toast.error("Files must be under 8 MB"); return; }
    // Use FileReader → data URL to avoid the spread-arg ceiling on Uint8Array
    // for large files. Strip the leading "data:...;base64," prefix.
    const dataUrl: string = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result ?? ""));
      r.onerror = () => reject(r.error);
      r.readAsDataURL(file);
    });
    const base64 = dataUrl.split(",")[1] ?? "";
    upload.mutate({ relatedType: entityType, relatedId: entityId, fileName: file.name, mimeType: file.type || undefined, base64 });
    e.target.value = "";
  };

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <label className="cursor-pointer">
          <input type="file" className="hidden" onChange={onPick} />
          <Button asChild size="sm" variant="outline" disabled={upload.isPending}>
            <span><Upload className="size-3.5 mr-1" /> {upload.isPending ? "Uploading…" : "Upload file"}</span>
          </Button>
        </label>
      </div>
      {isLoading ? <div className="text-sm text-muted-foreground">Loading…</div> :
        !data || data.length === 0 ? <EmptyState icon={FileText} title="No files yet" /> :
        <ul className="rounded-lg border bg-card divide-y">
          {data.map((f: any) => (
            <li key={f.id} className="p-3 flex items-center gap-3">
              <FileText className="size-4 text-muted-foreground shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="text-sm truncate">{f.fileName}</div>
                <div className="text-[11px] text-muted-foreground">{fmt(f.createdAt)} · {f.sizeBytes ? `${Math.ceil(f.sizeBytes / 1024)} KB` : ""}</div>
              </div>
              {f.url && (
                <a href={f.url} target="_blank" rel="noreferrer" className="text-muted-foreground hover:text-foreground">
                  <Download className="size-4" />
                </a>
              )}
              <Button aria-label="Delete file" variant="ghost" size="icon" className="size-7 text-destructive"
                onClick={() => { confirmAction({ title: "Delete this file?", description: "This attachment will be permanently removed. This cannot be undone.", confirmLabel: "Delete" }, () => { del.mutate({ id: f.id }); }); }}>
                <Trash2 className="size-3.5" />
              </Button>
            </li>
          ))}
        </ul>
      }
    </div>
  );
}

export { NotesTab as RecordNotes, FilesTab as RecordAttachments };

/* ─── Public component ──────────────────────────────────────────────── */
type ExtraTab = { value: string; label: string; icon?: ReactNode; content: ReactNode };

/**
 * The CRM tabs. With an `overview` it opens on Overview, as the lead and deal
 * pages always have. Without one it opens on Activities: the record layout
 * (layout step 5 part 3) keeps the facts in its left column and puts the
 * activity in the centre, so there is no Overview to show. `moreTabs` follow
 * Files there: the record's own lists, such as a company's people and deals.
 * `value` and `onValueChange` let the page keep the open tab in its address.
 */
export function EntityDetailTabs({
  entityType, entityId, overview, related, extraTabs, moreTabs, also, value, onValueChange,
}: {
  entityType: CrmEntityType;
  entityId: number;
  overview?: ReactNode;
  related?: ReactNode;
  /** Optional extra tabs slotted between Overview and Activities (e.g. Stage history on opps). */
  extraTabs?: ExtraTab[];
  /** Tabs after Files, for the record layout's own lists. */
  moreTabs?: ExtraTab[];
  /** A linked record whose activity, notes and files show here as well. */
  also?: AlsoRecord;
  value?: string;
  onValueChange?: (v: string) => void;
}) {
  const first = overview ? "overview" : "activities";
  const shown = [
    ...(overview ? ["overview"] : []),
    ...(extraTabs ?? []).map((t) => t.value),
    "activities", "notes",
    ...(related ? ["related"] : []),
    "files",
    ...(moreTabs ?? []).map((t) => t.value),
  ];
  // A tab named in the address that this record does not have opens the first.
  const controlled = value !== undefined ? (shown.includes(value) ? value : first) : undefined;
  return (
    <Tabs defaultValue={first} value={controlled} onValueChange={onValueChange} className="w-full">
      <TabsList className="h-auto flex-wrap justify-start">
        {overview ? <TabsTrigger value="overview">Overview</TabsTrigger> : null}
        {(extraTabs ?? []).map((t) => <TabsTrigger key={t.value} value={t.value}>{t.label}</TabsTrigger>)}
        <TabsTrigger value="activities"><Activity className="size-3.5 mr-1" /> Activities</TabsTrigger>
        <TabsTrigger value="notes"><StickyNote className="size-3.5 mr-1" /> Notes</TabsTrigger>
        {related ? <TabsTrigger value="related"><LinkIcon className="size-3.5 mr-1" /> Related</TabsTrigger> : null}
        <TabsTrigger value="files"><FileText className="size-3.5 mr-1" /> Files</TabsTrigger>
        {(moreTabs ?? []).map((t) => <TabsTrigger key={t.value} value={t.value}>{t.icon ? <span className="mr-1 inline-flex [&_svg]:size-3.5">{t.icon}</span> : null}{t.label}</TabsTrigger>)}
      </TabsList>
      {overview ? <TabsContent value="overview" className="pt-4">{overview}</TabsContent> : null}
      {(extraTabs ?? []).map((t) => (
        <TabsContent key={t.value} value={t.value} className="pt-4">{t.content}</TabsContent>
      ))}
      <TabsContent value="activities" className="pt-4">
        <ActivitiesTab entityType={entityType} entityId={entityId} also={also} />
      </TabsContent>
      <TabsContent value="notes" className="pt-4">
        <NotesTab entityType={entityType} entityId={entityId} also={also} />
      </TabsContent>
      {related ? <TabsContent value="related" className="pt-4">{related}</TabsContent> : null}
      <TabsContent value="files" className="pt-4">
        <FilesTab entityType={entityType} entityId={entityId} also={also} />
      </TabsContent>
      {(moreTabs ?? []).map((t) => (
        <TabsContent key={t.value} value={t.value} className="pt-4 space-y-5">{t.content}</TabsContent>
      ))}
    </Tabs>
  );
}
