/**
 * NodeEditPanel — slide-in right panel for editing a selected canvas node.
 * Supports all node types: email, wait, condition, action, goal, start,
 * linkedin_dm, linkedin_invite.
 * Email nodes have a three-tab generation mode selector:
 *   - dynamic: AI-generated at send time per recipient
 *   - template: pick from saved template library
 *   - typed: user writes subject + body directly
 */
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FieldLabelContext } from "@/components/ui/field-label";
import { Textarea } from "@/components/ui/textarea";
import { RichTextEditor } from "@/components/usip/RichTextEditor";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";
import { Badge } from "@/components/ui/badge";
import { trpc } from "@/lib/trpc";
import { accentText } from "@/lib/accentFill";
import {
  Bot,
  Clock,
  FileText,
  GitBranch,
  Link2,
  Mail,
  PenLine,
  Play,
  Settings2,
  Sparkles,
  UserPlus,
  X,
  Zap,
  CheckCircle2,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { Node } from "@xyflow/react";

/* ─── Types ─────────────────────────────────────────────────────────────── */
export type EmailMode = "dynamic" | "template" | "typed";

export interface NodeData extends Record<string, unknown> {
  label?: string;
  description?: string;
  // Email node
  emailMode?: EmailMode;
  staticSubject?: string;
  staticBody?: string;
  staticTemplateId?: number;
  aiTone?: string;
  aiLength?: string;
  aiFocus?: string;
  // Wait node
  delayDays?: number;
  delayHours?: number;
  // Condition node
  branchOn?: string;
  branchTrueLabel?: string;
  branchFalseLabel?: string;
  // Action node
  actionType?: string;
  actionValue?: string;
  // Goal node
  goalType?: string;
  goalValue?: string;
  // LinkedIn DM node
  linkedinMessage?: string;
  // LinkedIn Invite node
  linkedinNote?: string;
}

interface Props {
  node: Node<NodeData> | null;
  readOnly: boolean;
  onClose: () => void;
  onSave: (nodeId: string, data: NodeData) => void;
}

/* ─── Field section wrapper ─────────────────────────────────────────────── */
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-3">
      <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">{title}</div>
      {children}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <Label id={id} className="text-xs">{label}</Label>
      <FieldLabelContext.Provider value={id}>{children}</FieldLabelContext.Provider>
    </div>
  );
}

/* ─── Personalization token buttons ─────────────────────────────────────── */
const MERGE_TOKENS = [
  { token: "{{firstName}}", label: "First Name" },
  { token: "{{lastName}}", label: "Last Name" },
  { token: "{{company}}", label: "Company" },
  { token: "{{title}}", label: "Title" },
];

function TokenButtons({
  onInsert,
  disabled,
}: {
  onInsert: (token: string) => void;
  disabled: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-1">
      {MERGE_TOKENS.map((t) => (
        <button
          key={t.token}
          type="button"
          disabled={disabled}
          onClick={() => onInsert(t.token)}
          className="text-[10px] px-1.5 py-0.5 rounded bg-muted hover:bg-muted/80 text-muted-foreground hover:text-foreground transition disabled:opacity-50 disabled:cursor-not-allowed font-mono"
        >
          {t.token}
        </button>
      ))}
    </div>
  );
}

/**
 * Strip HTML tags and decode common entities into a plaintext body that
 * fits the Typed-view Textarea. Preserves paragraph breaks: <br>, </p>,
 * </div>, </li>, </h*> all collapse to newlines so the resulting body
 * reads naturally. Intentionally simple — runs entirely client-side and
 * never touches a DOM parser so it's safe in SSR / tests.
 */
function htmlToPlainText(html: string): string {
  if (!html) return "";
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/* ─── Email mode panel ──────────────────────────────────────────────────── */
function EmailModePanel({
  data,
  readOnly,
  onChange,
}: {
  data: NodeData;
  readOnly: boolean;
  onChange: (patch: Partial<NodeData>) => void;
}) {
  const mode = data.emailMode ?? "typed";
  // Show ALL workspace templates (active + draft) when the user is in
  // template-pick mode. The previous status:"active" filter silently
  // hid every newly-saved Email Builder template because new templates
  // are created with status:"draft" and no Publish step existed. We
  // still drop archived templates and surface a badge so users can
  // tell what state each option is in.
  //
  // Loaded eagerly (no `enabled:` gate) so we have template metadata
  // available to render the "Applied from: <name>" breadcrumb in the
  // Typed view even when mode === "typed".
  const templatesQ = trpc.emailTemplates?.list?.useQuery({ status: "all" });
  const selectableTemplates = (templatesQ?.data ?? []).filter((t: any) => t.status !== "archived");
  const appliedTemplate = data.staticTemplateId
    ? (templatesQ?.data ?? []).find((t: any) => t.id === data.staticTemplateId)
    : null;

  /**
   * Apply a template's content into the editable Typed view. We copy
   * the template's subject + a plain-text rendering of its body into
   * staticSubject / staticBody and switch the node to "typed" mode so
   * the user immediately sees and can customise the content. The
   * staticTemplateId is retained as provenance — the "Applied from"
   * breadcrumb keeps it discoverable and lets the user re-pick.
   */
  const applyTemplate = (templateId: number) => {
    const t = (templatesQ?.data ?? []).find((row: any) => row.id === templateId);
    if (!t) return;
    onChange({
      staticTemplateId: templateId,
      staticSubject: t.subject ?? "",
      staticBody: htmlToPlainText(t.htmlOutput ?? t.plainOutput ?? ""),
      emailMode: "typed",
    });
  };

  return (
    <Section title="Email content">
      <Tabs value={mode} onValueChange={(v) => !readOnly && onChange({ emailMode: v as EmailMode })}>
        <TabsList className="w-full grid grid-cols-3 h-8">
          <TabsTrigger value="typed" className="text-xs gap-1">
            <PenLine className="size-3" /> Typed
          </TabsTrigger>
          <TabsTrigger value="template" className="text-xs gap-1">
            <FileText className="size-3" /> Template
          </TabsTrigger>
          <TabsTrigger value="dynamic" className="text-xs gap-1">
            <Sparkles className="size-3" /> AI
          </TabsTrigger>
        </TabsList>

        {/* ── Typed mode ── */}
        <TabsContent value="typed" className="space-y-3 mt-3">
          {appliedTemplate && (
            <div className="flex items-center gap-2 rounded-md bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 px-2.5 py-1.5 text-[11px] text-blue-700 dark:text-blue-300">
              <FileText className="size-3 shrink-0" />
              <span className="flex-1 truncate">
                Applied from template: <span className="font-medium">{appliedTemplate.name}</span>
              </span>
              {!readOnly && (
                <button
                  type="button"
                  className="text-[11px] underline-offset-2 hover:underline shrink-0"
                  onClick={() => onChange({ staticTemplateId: undefined })}
                  title="Detach this block from the source template (keeps the content)"
                >
                  Detach
                </button>
              )}
            </div>
          )}
          <Field label="Subject line">
            <Input
              value={data.staticSubject ?? ""}
              disabled={readOnly}
              placeholder="e.g. Quick question about {{company}}"
              onChange={(e) => onChange({ staticSubject: e.target.value })}
            />
          </Field>
          <Field label="Email body">
            <RichTextEditor
              value={data.staticBody ?? ""}
              disabled={readOnly}
              placeholder="Hi {{firstName}}, …"
              minHeight="160px"
              compact
              aiContext={{ subject: data.staticSubject ?? undefined }}
              onChange={(html) => onChange({ staticBody: html })}
            />
          </Field>
          <p className="text-[11px] text-muted-foreground">
            Use <code className="bg-muted px-1 rounded">{"{{firstName}}"}</code>,{" "}
            <code className="bg-muted px-1 rounded">{"{{company}}"}</code>,{" "}
            <code className="bg-muted px-1 rounded">{"{{title}}"}</code> as merge tags.
          </p>
        </TabsContent>

        {/* ── Template mode ── */}
        <TabsContent value="template" className="space-y-3 mt-3">
          <Field label="Select template">
            <Select
              value={data.staticTemplateId?.toString() ?? ""}
              disabled={readOnly}
              onValueChange={(v) => applyTemplate(Number(v))}
            >
              <SelectTrigger className="text-xs">
                <SelectValue placeholder="Choose a template…" />
              </SelectTrigger>
              <SelectContent>
                {selectableTemplates.map((t: any) => (
                  <SelectItem key={t.id} value={t.id.toString()} className="text-xs">
                    <span className="flex items-center gap-2">
                      <span>{t.name}</span>
                      {t.status === "draft" && (
                        <span className="text-[10px] px-1 py-0 rounded bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                          draft
                        </span>
                      )}
                    </span>
                  </SelectItem>
                ))}
                {selectableTemplates.length === 0 && (
                  <div className="px-3 py-2 text-xs text-muted-foreground">No templates found</div>
                )}
              </SelectContent>
            </Select>
          </Field>
          <p className="text-[11px] text-muted-foreground">
            Picking a template copies its subject and body into the Typed view so you can customise it per step. The step keeps that copy: later changes to the template don't reach it, so pick the template again to refresh it.
          </p>
        </TabsContent>

        {/* ── Dynamic / AI mode ── */}
        <TabsContent value="dynamic" className="space-y-3 mt-3">
          <div className="rounded-md bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 p-3 flex gap-2">
            <Bot className="size-4 text-blue-600 shrink-0 mt-0.5" />
            <p className="text-xs text-blue-700 dark:text-blue-300">
              Subject and body are generated by AI at the moment of send, personalised per recipient using their contact and account data.
            </p>
          </div>
          <Field label="Tone">
            <Select
              value={data.aiTone ?? "professional"}
              disabled={readOnly}
              onValueChange={(v) => onChange({ aiTone: v })}
            >
              <SelectTrigger className="text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {["professional", "friendly", "direct", "consultative", "casual"].map((t) => (
                  <SelectItem key={t} value={t} className="text-xs capitalize">{t}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Length">
            <Select
              value={data.aiLength ?? "medium"}
              disabled={readOnly}
              onValueChange={(v) => onChange({ aiLength: v })}
            >
              <SelectTrigger className="text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[
                  { value: "short", label: "Short (1–2 sentences)" },
                  { value: "medium", label: "Medium (3–5 sentences)" },
                  { value: "long", label: "Long (full paragraph)" },
                ].map((o) => (
                  <SelectItem key={o.value} value={o.value} className="text-xs">{o.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Focus / angle (optional)">
            <Input
              value={data.aiFocus ?? ""}
              disabled={readOnly}
              placeholder="e.g. ROI, pain point, social proof…"
              onChange={(e) => onChange({ aiFocus: e.target.value })}
            />
          </Field>
        </TabsContent>
      </Tabs>
    </Section>
  );
}

/* ─── Wait node fields ──────────────────────────────────────────────────── */
/**
 * The longest wait a step keeps (audit 2026-10-20, O60): the server's step
 * schema caps a wait at 60 days, and this field offered 365, so a longer wait
 * was cut to 60 without a word. Kept in step with `stepSchema`.
 */
export const MAX_WAIT_DAYS = 60;
const clampInt = (v: string, max: number) => Math.max(0, Math.min(max, Math.floor(Number(v) || 0)));

function WaitFields({ data, readOnly, onChange }: { data: NodeData; readOnly: boolean; onChange: (p: Partial<NodeData>) => void }) {
  return (
    <Section title="Delay">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Days">
          <Input
            type="number"
            min={0}
            max={MAX_WAIT_DAYS}
            // A wait written by the list editors stores "days", which the server reads too.
            value={Number(data.delayDays ?? data.days ?? 1)}
            disabled={readOnly}
            onChange={(e) => onChange({ delayDays: clampInt(e.target.value, MAX_WAIT_DAYS) })}
          />
        </Field>
        <Field label="Hours">
          <Input
            type="number"
            min={0}
            max={23}
            value={data.delayHours ?? 0}
            disabled={readOnly}
            onChange={(e) => onChange({ delayHours: clampInt(e.target.value, 23) })}
          />
        </Field>
      </div>
      <p className="text-[11px] text-muted-foreground">
        Wait this long after the previous step before proceeding, up to {MAX_WAIT_DAYS} days. A wait of 0 moves straight on once the step before it is done.
      </p>
    </Section>
  );
}

/** What a node the engine does not run yet says about itself (O21). */
function NotAvailableNote({ children }: { children: React.ReactNode }) {
  return (
    <div role="note" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200">
      {children}
    </div>
  );
}

/* ─── Condition node fields ─────────────────────────────────────────────── */
const BRANCH_CONDITIONS = [
  { value: "email_opened", label: "Email opened" },
  { value: "email_clicked", label: "Link clicked" },
  { value: "email_replied", label: "Email replied" },
  { value: "email_bounced", label: "Email bounced" },
  { value: "email_unsubscribed", label: "Unsubscribed" },
  { value: "task_completed", label: "Task completed" },
  { value: "score_above", label: "Lead score above threshold" },
  { value: "tag_applied", label: "Tag applied" },
];

function ConditionFields({ data, readOnly, onChange }: { data: NodeData; readOnly: boolean; onChange: (p: Partial<NodeData>) => void }) {
  return (
    <Section title="Branch condition">
      <NotAvailableNote>
        Not available yet. The engine doesn't branch: everyone follows the TRUE path, and the steps on the FALSE path never run. Remove this node, or keep the steps you want on the TRUE path.
      </NotAvailableNote>
      <Field label="Condition">
        <Select
          value={data.branchOn ?? "email_opened"}
          disabled={readOnly}
          onValueChange={(v) => onChange({ branchOn: v })}
        >
          <SelectTrigger className="text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {BRANCH_CONDITIONS.map((c) => (
              <SelectItem key={c.value} value={c.value} className="text-xs">{c.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="TRUE branch label">
          <Input
            value={data.branchTrueLabel ?? "Yes"}
            disabled={readOnly}
            placeholder="Yes"
            onChange={(e) => onChange({ branchTrueLabel: e.target.value })}
          />
        </Field>
        <Field label="FALSE branch label">
          <Input
            value={data.branchFalseLabel ?? "No"}
            disabled={readOnly}
            placeholder="No"
            onChange={(e) => onChange({ branchFalseLabel: e.target.value })}
          />
        </Field>
      </div>
    </Section>
  );
}

/* ─── Action node fields ────────────────────────────────────────────────── */
const ACTION_TYPES = [
  { value: "update_status", label: "Update lead/contact status" },
  { value: "apply_tag", label: "Apply tag" },
  { value: "remove_tag", label: "Remove tag" },
  { value: "create_task", label: "Create task" },
  { value: "assign_owner", label: "Assign owner" },
  { value: "notify_rep", label: "Notify rep" },
  { value: "enroll_sequence", label: "Enroll in another sequence" },
  { value: "update_field", label: "Update custom field" },
];

/**
 * An action node creates a task for the rep, and nothing else (O21): the
 * engine turns every one into a task, whatever action it named. So this edits
 * the task's text (`body`, which is what the engine reads), and an action
 * saved before, naming a status, tag, owner or enrolment change, says it
 * isn't available.
 */
function ActionFields({ data, readOnly, onChange }: { data: NodeData; readOnly: boolean; onChange: (p: Partial<NodeData>) => void }) {
  const named = ACTION_TYPES.find((a) => a.value === data.actionType && a.value !== "create_task");
  return (
    <Section title="Task">
      {named && (
        <NotAvailableNote>
          This step was set to "{named.label}", which isn't available yet. It creates a task for the rep instead.
        </NotAvailableNote>
      )}
      <Field label="Task for the rep">
        <Textarea
          value={typeof data.body === "string" ? data.body : ""}
          disabled={readOnly}
          rows={3}
          placeholder="What should the rep do? (e.g. Call and reference their recent funding)"
          onChange={(e) => onChange({ body: e.target.value })}
        />
      </Field>
      <p className="text-[11px] text-muted-foreground">
        Changing a status, tag, owner or enrolment from a sequence isn't available yet.
      </p>
    </Section>
  );
}

/* ─── Goal node fields ──────────────────────────────────────────────────── */
const GOAL_TYPES = [
  { value: "reply", label: "Prospect replies" },
  { value: "meeting_booked", label: "Meeting booked" },
  { value: "opportunity_created", label: "Opportunity created" },
  { value: "deal_won", label: "Deal won" },
  { value: "unsubscribed", label: "Unsubscribed" },
  { value: "custom", label: "Custom event" },
];

function GoalFields({ data, readOnly, onChange }: { data: NodeData; readOnly: boolean; onChange: (p: Partial<NodeData>) => void }) {
  return (
    <Section title="Goal / exit event">
      <NotAvailableNote>
        Not available yet. Nothing watches for this goal, so nobody leaves the sequence when it is met. A reply still pauses them while reply detection is on.
      </NotAvailableNote>
      <Field label="Goal type">
        <Select
          value={data.goalType ?? "reply"}
          disabled={readOnly}
          onValueChange={(v) => onChange({ goalType: v })}
        >
          <SelectTrigger className="text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {GOAL_TYPES.map((g) => (
              <SelectItem key={g.value} value={g.value} className="text-xs">{g.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      {data.goalType === "custom" && (
        <Field label="Custom event name">
          <Input
            value={data.goalValue ?? ""}
            disabled={readOnly}
            placeholder="e.g. form_submitted"
            onChange={(e) => onChange({ goalValue: e.target.value })}
          />
        </Field>
      )}
    </Section>
  );
}

/* ─── LinkedIn DM node fields ───────────────────────────────────────────── */
const LI_DM_MAX = 300;

function LinkedInDmFields({
  data,
  readOnly,
  onChange,
}: {
  data: NodeData;
  readOnly: boolean;
  onChange: (p: Partial<NodeData>) => void;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const message = data.linkedinMessage ?? "";
  const remaining = LI_DM_MAX - message.length;

  const insertToken = (token: string) => {
    if (readOnly) return;
    const el = textareaRef.current;
    if (!el) {
      onChange({ linkedinMessage: message + token });
      return;
    }
    const start = el.selectionStart ?? message.length;
    const end = el.selectionEnd ?? message.length;
    const next = message.slice(0, start) + token + message.slice(end);
    onChange({ linkedinMessage: next.slice(0, LI_DM_MAX) });
    // restore caret after React re-render
    requestAnimationFrame(() => {
      el.selectionStart = el.selectionEnd = start + token.length;
      el.focus();
    });
  };

  return (
    <Section title="LinkedIn direct message">
      <div className="rounded-md bg-[#0A66C2]/10 border border-[#0A66C2]/30 p-3 flex gap-2">
        <Link2 className="size-4 shrink-0 mt-0.5" style={{ color: "#0A66C2" }} />
        <p className="text-xs" style={{ color: accentText("#0A66C2") }}>
          Sends a direct message via LinkedIn through your connected Unipile account. The recipient must be a 1st-degree connection.
        </p>
      </div>
      <Field label="Message text">
        <Textarea
          ref={textareaRef}
          value={message}
          disabled={readOnly}
          placeholder={`Hi {{firstName}}, I noticed you're at {{company}}…`}
          rows={5}
          maxLength={LI_DM_MAX}
          className="font-mono text-xs resize-y"
          onChange={(e) => onChange({ linkedinMessage: e.target.value })}
        />
        <div className={`text-[10px] text-right mt-0.5 ${remaining < 30 ? "text-destructive" : "text-muted-foreground"}`}>
          {remaining} characters remaining
        </div>
      </Field>
      <Field label="Insert merge tag">
        <TokenButtons onInsert={insertToken} disabled={readOnly} />
      </Field>
    </Section>
  );
}

/* ─── LinkedIn Invite node fields ───────────────────────────────────────── */
const LI_NOTE_MAX = 300;

function LinkedInInviteFields({
  data,
  readOnly,
  onChange,
}: {
  data: NodeData;
  readOnly: boolean;
  onChange: (p: Partial<NodeData>) => void;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const note = data.linkedinNote ?? "";
  const remaining = LI_NOTE_MAX - note.length;

  const insertToken = (token: string) => {
    if (readOnly) return;
    const el = textareaRef.current;
    if (!el) {
      onChange({ linkedinNote: note + token });
      return;
    }
    const start = el.selectionStart ?? note.length;
    const end = el.selectionEnd ?? note.length;
    const next = note.slice(0, start) + token + note.slice(end);
    onChange({ linkedinNote: next.slice(0, LI_NOTE_MAX) });
    requestAnimationFrame(() => {
      el.selectionStart = el.selectionEnd = start + token.length;
      el.focus();
    });
  };

  return (
    <Section title="LinkedIn connection invite">
      <div className="rounded-md bg-[#0A66C2]/10 border border-[#0A66C2]/30 p-3 flex gap-2">
        <UserPlus className="size-4 shrink-0 mt-0.5" style={{ color: "#0A66C2" }} />
        <p className="text-xs" style={{ color: accentText("#0A66C2") }}>
          Sends a LinkedIn connection request with an optional personalised note. Leave the note blank to send without a message.
        </p>
      </div>
      <Field label="Connection note (optional)">
        <Textarea
          ref={textareaRef}
          value={note}
          disabled={readOnly}
          placeholder={`Hi {{firstName}}, I'd love to connect and share insights about {{company}}…`}
          rows={4}
          maxLength={LI_NOTE_MAX}
          className="font-mono text-xs resize-y"
          onChange={(e) => onChange({ linkedinNote: e.target.value })}
        />
        <div className={`text-[10px] text-right mt-0.5 ${remaining < 30 ? "text-destructive" : "text-muted-foreground"}`}>
          {remaining} / {LI_NOTE_MAX} characters
        </div>
      </Field>
      <Field label="Insert merge tag">
        <TokenButtons onInsert={insertToken} disabled={readOnly} />
      </Field>
      <p className="text-[11px] text-muted-foreground">
        LinkedIn limits connection notes to 300 characters. Sending without a note may have a higher acceptance rate.
      </p>
    </Section>
  );
}

/* ─── NODE_TYPE_META ────────────────────────────────────────────────────── */
const NODE_META: Record<string, { icon: React.FC<any>; color: string; label: string }> = {
  start: { icon: Play, color: "#14B89A", label: "Start" },
  email: { icon: Mail, color: "#3B82F6", label: "Email" },
  wait: { icon: Clock, color: "#F59E0B", label: "Wait" },
  condition: { icon: GitBranch, color: "#8B5CF6", label: "Condition" },
  action: { icon: Zap, color: "#EC4899", label: "Action" },
  goal: { icon: CheckCircle2, color: "#10B981", label: "Goal" },
  linkedin_dm: { icon: Link2, color: "#0A66C2", label: "LinkedIn DM" },
  linkedin_invite: { icon: UserPlus, color: "#0A66C2", label: "LinkedIn Invite" },
};

/* ─── Main panel ────────────────────────────────────────────────────────── */
export function NodeEditPanel({ node, readOnly, onClose, onSave }: Props) {
  // Seeded from the node, so the first paint shows its settings rather than blanks.
  const [draft, setDraft] = useState<NodeData>(() => ({ ...(node?.data ?? {}) }));

  useEffect(() => {
    if (node) setDraft({ ...node.data });
  }, [node?.id]);

  if (!node) return null;

  const meta = NODE_META[node.type ?? "email"] ?? NODE_META.email;
  const Icon = meta.icon;

  const patch = (p: Partial<NodeData>) => {
    if (readOnly) return;
    setDraft((d) => ({ ...d, ...p }));
  };

  const handleSave = () => {
    onSave(node.id, draft);
    onClose();
  };

  return (
    <div className="absolute right-0 top-0 h-full w-full sm:w-80 bg-card border-l shadow-xl z-10 flex flex-col">
      {/* Header */}
      <div className="flex items-center gap-2 px-4 py-3 border-b shrink-0" style={{ borderLeftColor: meta.color, borderLeftWidth: 3 }}>
        <Icon className="size-4 shrink-0" style={{ color: meta.color }} />
        <span className="font-semibold text-sm">{meta.label} step</span>
        {readOnly && <Badge variant="secondary" className="text-[10px] ml-1">read-only</Badge>}
        <button aria-label="Close" onClick={onClose} className="ml-auto text-muted-foreground hover:text-foreground transition">
          <X className="size-4" />
        </button>
      </div>

      {/* Scrollable body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {/* Common: label */}
        <Section title="Step label">
          <Field label="Display name">
            <Input
              value={draft.label ?? ""}
              disabled={readOnly}
              placeholder={`${meta.label} step…`}
              onChange={(e) => patch({ label: e.target.value })}
            />
          </Field>
          {node.type !== "start" && (
            <Field label="Description (optional)">
              <Input
                value={draft.description ?? ""}
                disabled={readOnly}
                placeholder="Short note visible on the canvas"
                onChange={(e) => patch({ description: e.target.value })}
              />
            </Field>
          )}
        </Section>

        <Separator />

        {/* Type-specific fields */}
        {node.type === "email" && (
          <EmailModePanel data={draft} readOnly={readOnly} onChange={patch} />
        )}
        {node.type === "wait" && (
          <WaitFields data={draft} readOnly={readOnly} onChange={patch} />
        )}
        {/* Read-only whatever the sequence's state: a setting that changes
            nothing is shown, not offered (O21). */}
        {node.type === "condition" && (
          <ConditionFields data={draft} readOnly onChange={patch} />
        )}
        {node.type === "action" && (
          <ActionFields data={draft} readOnly={readOnly} onChange={patch} />
        )}
        {node.type === "goal" && (
          <GoalFields data={draft} readOnly onChange={patch} />
        )}
        {node.type === "linkedin_dm" && (
          <LinkedInDmFields data={draft} readOnly={readOnly} onChange={patch} />
        )}
        {node.type === "linkedin_invite" && (
          <LinkedInInviteFields data={draft} readOnly={readOnly} onChange={patch} />
        )}
        {node.type === "start" && (
          <Section title="Start node">
            <p className="text-xs text-muted-foreground">
              This is the entry point of the sequence. All enrolled contacts begin here.
            </p>
          </Section>
        )}
      </div>

      {/* Footer */}
      {!readOnly && (
        <div className="border-t px-4 py-3 flex gap-2 shrink-0">
          <Button size="sm" className="flex-1" onClick={handleSave}>
            Apply changes
          </Button>
          <Button size="sm" variant="outline" onClick={onClose}>
            Cancel
          </Button>
        </div>
      )}
      {readOnly && (
        <div className="border-t px-4 py-3 shrink-0">
          <Button size="sm" variant="outline" className="w-full" onClick={onClose}>
            Close
          </Button>
        </div>
      )}
    </div>
  );
}
