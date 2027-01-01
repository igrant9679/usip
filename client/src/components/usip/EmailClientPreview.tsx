/**
 * EmailClientPreview — "see it like the prospect will" dialog for sequences.
 *
 * Renders a sequence's email steps inside faithful, CSS-only Gmail and
 * Outlook chrome so users can sanity-check subject lines, merge fields and
 * formatting from the recipient's point of view before activating.
 *
 * - Merge fields ({{firstName}}, {{company}}, {{firstName|Friend}}, …) are
 *   resolved with the SAME semantics as server/mergeVars.ts: known-but-empty
 *   vars fall back, unknown tokens are left as-is so reviewers can spot them.
 * - The sample prospect is editable ("Preview as…") so any persona can be
 *   tried without touching real records. Sender = the logged-in user.
 * - Bodies pass through sanitizeEmailHtml (same XSS guard as Mailbox /
 *   EmailDrafts) — never raw dangerouslySetInnerHTML on template HTML.
 * - The email canvas is deliberately light in both clients even when the
 *   app is in dark mode: that's what the prospect actually sees.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { buildMergeLookup, parseMergeToken, resolveMergeName } from "@shared/mergeKeys";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { sanitizeEmailHtml } from "@/lib/sanitizeHtml";
import { escapeHtml } from "@shared/escapeHtml";
import { useAuth } from "@/_core/hooks/useAuth";
import { useIsMobile } from "@/hooks/useMobile";
import {
  Archive, ArrowLeft, BatteryFull, ChevronDown, Forward, Mail, Monitor,
  MoreVertical, Printer, Reply, ReplyAll, Smartphone, Star, Trash2,
  UserRound, Wifi,
} from "lucide-react";

/* ─── Sample persona (editable in the dialog) ─────────────────────────── */
export interface PreviewPersona {
  firstName: string;
  lastName: string;
  title: string;
  company: string;
  email: string;
}

const DEFAULT_PERSONA: PreviewPersona = {
  firstName: "Jordan",
  lastName: "Smith",
  title: "VP of Operations",
  company: "Acme Corp",
  email: "jordan.smith@acmecorp.com",
};

/* ─── Client-side mirror of server/mergeVars.ts resolveMergeVars ──────── */
function buildVarMap(p: PreviewPersona, sender: { name: string; email: string }): Map<string, string> {
  const m = new Map<string, string>();
  m.set("firstName", p.firstName);
  m.set("lastName", p.lastName);
  m.set("fullName", [p.firstName, p.lastName].filter(Boolean).join(" "));
  m.set("title", p.title);
  m.set("email", p.email);
  m.set("phone", "");
  m.set("city", "");
  m.set("seniority", "");
  m.set("linkedinUrl", "");
  m.set("company", p.company);
  m.set("domain", p.email.includes("@") ? p.email.split("@")[1] : "");
  m.set("industry", "");
  m.set("employeeBand", "");
  m.set("revenueBand", "");
  m.set("region", "");
  m.set("senderName", sender.name);
  m.set("senderEmail", sender.email);
  // Send-map tokens the preview previously did not know — it showed them as
  // raw braces, which the footer told the user meant a TYPO. Sample values,
  // clearly marked as such where the real value depends on the workspace.
  m.set("senderTitle", "");
  m.set("senderCompany", "");
  m.set("bookingLink", "https://example.com/b/your-booking-link");
  m.set("signature", "");
  return m;
}

/**
 * 🔴 THIS WAS THE FIFTH MATCHER. The four server-side substitution paths were
 * unified on @shared/mergeKeys (exact spelling first, then the normalized
 * form, so {{first_name}} finds firstName) — and this client mirror kept a
 * bare exact-match Map lookup. Live effect, owner-caught on the CommunityForce
 * sequences: templates written with {{first_name}}/{{sender_name}} rendered
 * PERFECTLY at send time and showed as raw braces in the preview, under a
 * footer claiming raw braces mean a typo. A preview that miscalls the send
 * result in either direction defeats the copy review it exists for.
 */
function resolveMergeVarsClient(text: string, p: PreviewPersona, sender: { name: string; email: string }): string {
  const lookup = buildMergeLookup(buildVarMap(p, sender));
  return text.replace(/\{\{([^}]+)\}\}/g, (match, inner: string) => {
    const { name, fallback } = parseMergeToken(inner);
    if (!name) return match;
    const resolved = resolveMergeName(lookup, name);
    if (resolved !== undefined) return resolved || fallback || resolved;
    return match; // genuinely unknown token — leave visible, same as the server
  });
}

/* ─── Email-step extraction (with day offsets from wait steps) ────────── */
interface PreviewEmail {
  stepIndex: number;
  emailNumber: number;
  day: number;
  subject: string;
  body: string;
}

/**
 * The emails a sequence sends, in order, with the day each goes out.
 *
 * Each step previews ITS OWN copy (audit 2026-10-20, O26; U14). This used to
 * show a template-linked step's template as it is now, but the step holds a
 * copy and the copy is what sends, so after a template edit the preview showed
 * an email nobody would receive. A skipped (retired) step sends nothing and is
 * left out; a wait still counts toward the days. An AI-written step has no copy
 * until it runs, so it says that instead of previewing an empty email.
 */
export function extractEmails(steps: any[]): PreviewEmail[] {
  const out: PreviewEmail[] = [];
  let day = 1;
  let n = 0;
  for (let i = 0; i < (steps?.length ?? 0); i++) {
    const s = steps[i];
    if (s?.type === "wait") day += Number(s.days) || 0;
    if (s?.type === "email" && s.enabled !== false) {
      n++;
      const ai = s.emailMode === "dynamic";
      out.push({
        stepIndex: i,
        emailNumber: n,
        day: Math.floor(day),
        subject: ai ? "(written by AI when this step runs)" : String(s.subject ?? ""),
        body: ai
          ? "<p><em>This step is written by AI for each person when it runs" + (s.aiFocus ? ": " + escapeHtml(String(s.aiFocus)) : "") + ". There is no copy to preview yet.</em></p>"
          : String(s.body ?? ""),
      });
    }
  }
  return out;
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
}

/* ─── Gmail chrome ─────────────────────────────────────────────────────── */
function GmailFrame({ subject, bodyHtml, sender, persona }: {
  subject: string; bodyHtml: string; sender: { name: string; email: string }; persona: PreviewPersona;
}) {
  return (
    <div className="rounded-lg border border-[#dadce0] bg-white text-[#202124] overflow-hidden" style={{ fontFamily: "Roboto, Arial, sans-serif" }}>
      {/* Action bar */}
      <div className="flex items-center gap-3 px-4 py-2 border-b border-[#f1f3f4] text-[#5f6368]">
        <Archive className="size-4" />
        <Trash2 className="size-4" />
        <Printer className="size-4" />
        <div className="ml-auto"><MoreVertical className="size-4" /></div>
      </div>
      {/* Subject */}
      <div className="px-5 pt-4 pb-1 flex items-start gap-2">
        <h2 className="text-xl leading-7 font-normal flex-1 min-w-0 break-words">{subject || "(no subject)"}</h2>
        <span className="text-[11px] px-2 py-0.5 rounded bg-[#f1f3f4] text-[#5f6368] shrink-0 mt-1">Inbox</span>
      </div>
      {/* Sender row */}
      <div className="px-5 py-3 flex items-start gap-3">
        <div className="size-10 rounded-full bg-[#7b1fa2] text-white flex items-center justify-center text-sm font-medium shrink-0">
          {initials(sender.name)}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-baseline gap-2 flex-wrap">
            <span className="text-sm font-bold">{sender.name}</span>
            <span className="text-xs text-[#5f6368] truncate">&lt;{sender.email}&gt;</span>
            <span className="ml-auto text-xs text-[#5f6368] shrink-0 flex items-center gap-2">
              9:14 AM
              <Star className="size-4" />
              <Reply className="size-4" />
              <MoreVertical className="size-4" />
            </span>
          </div>
          <div className="text-xs text-[#5f6368] flex items-center gap-0.5">
            to {persona.firstName ? persona.firstName : "me"} <ChevronDown className="size-3" />
          </div>
        </div>
      </div>
      {/* Body — fixed-width table templates (the email-HTML norm) are
          constrained to the frame so nothing clips; long words still wrap. */}
      <div
        className="paper prose px-5 pb-4 text-sm leading-6 [&_a]:text-[#1a73e8] [&_a]:underline [&_p]:my-2 break-words [&_table]:max-w-full [&_td]:break-words [&_img]:max-w-full [&_img]:h-auto"
        dangerouslySetInnerHTML={{ __html: bodyHtml }}
      />
      {/* Reply / Forward pills */}
      <div className="px-5 pb-5 flex gap-2">
        <button type="button" className="flex items-center gap-1.5 text-sm text-[#3c4043] border border-[#dadce0] rounded-full px-4 py-1.5 hover:bg-[#f1f3f4]">
          <Reply className="size-4" /> Reply
        </button>
        <button type="button" className="flex items-center gap-1.5 text-sm text-[#3c4043] border border-[#dadce0] rounded-full px-4 py-1.5 hover:bg-[#f1f3f4]">
          <Forward className="size-4" /> Forward
        </button>
      </div>
    </div>
  );
}

/* ─── Outlook chrome ───────────────────────────────────────────────────── */
function OutlookFrame({ subject, bodyHtml, sender, persona }: {
  subject: string; bodyHtml: string; sender: { name: string; email: string }; persona: PreviewPersona;
}) {
  return (
    <div className="rounded-lg border border-[#e1dfdd] bg-white text-[#242424] overflow-hidden" style={{ fontFamily: '"Segoe UI", system-ui, sans-serif' }}>
      {/* Subject */}
      <div className="px-5 pt-4 pb-2 border-b border-[#f3f2f1]">
        <h2 className="text-lg leading-6 font-semibold break-words">{subject || "(no subject)"}</h2>
      </div>
      {/* Sender block + toolbar */}
      <div className="px-5 py-3 flex items-start gap-3">
        <div className="size-10 rounded-full bg-[#0f6cbd] text-white flex items-center justify-center text-sm font-semibold shrink-0">
          {initials(sender.name)}
        </div>
        <div className="flex-1 min-w-0">
          <div className="text-sm font-semibold truncate">{sender.name} <span className="font-normal text-[#616161]">&lt;{sender.email}&gt;</span></div>
          <div className="text-xs text-[#616161] truncate">
            To: {persona.firstName || persona.lastName ? `${persona.firstName} ${persona.lastName}`.trim() : "You"}
          </div>
        </div>
        <div className="shrink-0 flex items-center gap-3 text-[#0f6cbd] text-xs font-medium mt-1">
          <span className="flex items-center gap-1"><Reply className="size-3.5" /> Reply</span>
          <span className="hidden sm:flex items-center gap-1"><ReplyAll className="size-3.5" /> Reply all</span>
          <span className="flex items-center gap-1"><Forward className="size-3.5" /> Forward</span>
        </div>
      </div>
      <div className="px-5 pb-1 text-xs text-[#616161]">Tue 6/9/2026 9:14 AM</div>
      {/* Body — same table/img constraints as the Gmail frame */}
      <div
        className="paper prose px-5 py-4 text-[15px] leading-[1.5] [&_a]:text-[#0f6cbd] [&_a]:underline [&_p]:my-2 break-words [&_table]:max-w-full [&_td]:break-words [&_img]:max-w-full [&_img]:h-auto"
        dangerouslySetInnerHTML={{ __html: bodyHtml }}
      />
    </div>
  );
}

/* ─── iPhone shell shared by the mobile app frames ────────────────────── */
function PhoneShell({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-[375px]">
      <div className="rounded-[2rem] border-[6px] border-[#1c1c1e] bg-white overflow-hidden shadow-lg">
        {/* iOS status bar */}
        <div className="flex items-center justify-between px-5 pt-2 pb-1 bg-white text-[#1c1c1e]">
          <span className="text-xs font-semibold tracking-tight">9:41</span>
          <span className="flex items-center gap-1">
            <Wifi className="size-3.5" />
            <BatteryFull className="size-4" />
          </span>
        </div>
        {children}
      </div>
    </div>
  );
}

/* ─── Gmail iPhone app chrome ─────────────────────────────────────────── */
function GmailMobileFrame({ subject, bodyHtml, sender, persona }: {
  subject: string; bodyHtml: string; sender: { name: string; email: string }; persona: PreviewPersona;
}) {
  return (
    <PhoneShell>
      <div className="bg-white text-[#1f1f1f]" style={{ fontFamily: "Roboto, Arial, sans-serif" }}>
        {/* App bar */}
        <div className="flex items-center gap-4 px-4 py-2.5 text-[#444746]">
          <ArrowLeft className="size-5" />
          <span className="ml-auto flex items-center gap-4">
            <Archive className="size-5" />
            <Trash2 className="size-5" />
            <Mail className="size-5" />
            <MoreVertical className="size-5" />
          </span>
        </div>
        {/* Subject + star */}
        <div className="px-4 pt-1 pb-2 flex items-start gap-2">
          <h2 className="text-lg leading-6 font-normal flex-1 min-w-0 break-words">{subject || "(no subject)"}</h2>
          <Star className="size-5 text-[#444746] shrink-0 mt-0.5" />
        </div>
        {/* Sender row */}
        <div className="px-4 pb-2 flex items-start gap-3">
          <div className="size-9 rounded-full bg-[#7b1fa2] text-white flex items-center justify-center text-xs font-medium shrink-0">
            {initials(sender.name)}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-baseline gap-2">
              <span className="text-[13px] font-bold truncate">{sender.name}</span>
              <span className="ml-auto text-[11px] text-[#5f6368] shrink-0">9:14 AM</span>
            </div>
            <div className="text-[11px] text-[#5f6368] flex items-center gap-0.5">
              to {persona.firstName || "me"} <ChevronDown className="size-3" />
            </div>
          </div>
        </div>
        {/* Body — table-fixed + w-full: fixed-width (600px) template tables
            can't shrink below min-content with max-width alone, so they'd
            clip at the phone edge. Forcing fixed layout reflows the cells to
            the phone width — matching how mobile mail apps fit desktop
            emails. */}
        <div
          className="paper prose px-4 pb-3 text-sm leading-[1.45] [&_a]:text-[#1a73e8] [&_a]:underline [&_p]:my-2 break-words [&_table]:max-w-full [&_table]:w-full [&_table]:table-fixed [&_td]:break-words [&_img]:max-w-full [&_img]:h-auto"
          dangerouslySetInnerHTML={{ __html: bodyHtml }}
        />
        {/* Bottom action pills — Gmail app style */}
        <div className="px-4 pb-4 pt-1 grid grid-cols-3 gap-2">
          {[
            { icon: Reply, label: "Reply" },
            { icon: ReplyAll, label: "Reply all" },
            { icon: Forward, label: "Forward" },
          ].map(({ icon: Icon, label }) => (
            <button key={label} type="button" className="flex items-center justify-center gap-1.5 text-xs text-[#444746] border border-[#dadce0] rounded-full py-1.5 hover:bg-[#f1f3f4]">
              <Icon className="size-3.5" /> {label}
            </button>
          ))}
        </div>
      </div>
    </PhoneShell>
  );
}

/* ─── Outlook iPhone app chrome ───────────────────────────────────────── */
function OutlookMobileFrame({ subject, bodyHtml, sender, persona }: {
  subject: string; bodyHtml: string; sender: { name: string; email: string }; persona: PreviewPersona;
}) {
  return (
    <PhoneShell>
      <div className="bg-white text-[#242424]" style={{ fontFamily: '"Segoe UI", system-ui, sans-serif' }}>
        {/* App bar */}
        <div className="flex items-center gap-4 px-4 py-2.5 text-[#0f6cbd]">
          <ArrowLeft className="size-5" />
          <span className="ml-auto flex items-center gap-4">
            <Trash2 className="size-5" />
            <Archive className="size-5" />
            <MoreVertical className="size-5" />
          </span>
        </div>
        {/* Subject */}
        <div className="px-4 pt-1 pb-2">
          <h2 className="text-lg leading-6 font-semibold break-words">{subject || "(no subject)"}</h2>
        </div>
        {/* Sender card */}
        <div className="px-4 pb-2 flex items-start gap-3">
          <div className="size-9 rounded-full bg-[#0f6cbd] text-white flex items-center justify-center text-xs font-semibold shrink-0">
            {initials(sender.name)}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-baseline gap-2">
              <span className="text-[13px] font-semibold truncate">{sender.name}</span>
              <span className="ml-auto text-[11px] text-[#616161] shrink-0">9:14 AM</span>
            </div>
            <div className="text-[11px] text-[#616161] truncate">
              To: {persona.firstName || persona.lastName ? `${persona.firstName} ${persona.lastName}`.trim() : "You"}
            </div>
          </div>
        </div>
        {/* Body — same table-fixed reflow as the Gmail mobile frame */}
        <div
          className="paper prose px-4 pb-3 text-sm leading-[1.5] [&_a]:text-[#0f6cbd] [&_a]:underline [&_p]:my-2 break-words [&_table]:max-w-full [&_table]:w-full [&_table]:table-fixed [&_td]:break-words [&_img]:max-w-full [&_img]:h-auto"
          dangerouslySetInnerHTML={{ __html: bodyHtml }}
        />
        {/* Bottom bar — Outlook app style */}
        <div className="px-4 pb-4 pt-1 flex gap-2">
          <button type="button" className="flex-1 flex items-center justify-center gap-1.5 text-xs font-medium text-white bg-[#0f6cbd] rounded-full py-2">
            <ReplyAll className="size-3.5" /> Reply all
          </button>
          <button aria-label="Forward" type="button" className="flex items-center justify-center text-[#0f6cbd] border border-[#e1dfdd] rounded-full px-3">
            <Forward className="size-3.5" />
          </button>
        </div>
      </div>
    </PhoneShell>
  );
}

/* ─── Main dialog ──────────────────────────────────────────────────────── */
export function EmailClientPreview({ open, onClose, steps, sequenceName }: {
  open: boolean;
  onClose: () => void;
  steps: any[];
  sequenceName?: string;
}) {
  const { user } = useAuth();
  const sender = {
    name: (user as any)?.name || "Your Name",
    email: (user as any)?.email || "you@yourcompany.com",
  };

  const [client, setClient] = useState<"gmail" | "outlook">("gmail");
  const [emailIdx, setEmailIdx] = useState(0);
  const [persona, setPersona] = useState<PreviewPersona>(DEFAULT_PERSONA);
  const [personaOpen, setPersonaOpen] = useState(false);

  // Device chrome: phone viewers get the Gmail/Outlook iPhone-app look
  // automatically; the toggle lets desktop users check the mobile rendering
  // (and vice versa).
  const isMobile = useIsMobile();
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  useEffect(() => { setDevice(isMobile ? "mobile" : "desktop"); }, [isMobile]);

  const emails = useMemo(() => extractEmails(steps), [steps]);
  const current = emails[Math.min(emailIdx, Math.max(0, emails.length - 1))];

  const rendered = useMemo(() => {
    if (!current) return { subject: "", bodyHtml: "" };
    const subject = resolveMergeVarsClient(current.subject, persona, sender);
    const bodyHtml = sanitizeEmailHtml(resolveMergeVarsClient(current.body, persona, sender));
    return { subject, bodyHtml };
    // sender derives from user; safe to key on its fields
  }, [current, persona, sender.name, sender.email]);

  const setP = (patch: Partial<PreviewPersona>) => setPersona((prev) => ({ ...prev, ...patch }));

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      {/* sm:max-w-4xl (not bare max-w-*): DialogContent's default ends with
          sm:max-w-lg, which would win at ≥640px and shrink the dialog enough
          to clip 600px-wide table-based email templates. 4xl gives the
          desktop chrome a comfortable desktop aspect. */}
      <DialogContent className="max-w-[calc(100%-2rem)] sm:max-w-4xl max-h-[92dvh] flex flex-col">
        <DialogHeader className="pr-10">
          <DialogTitle className="text-base">
            Prospect preview{sequenceName ? ` — ${sequenceName}` : ""}
          </DialogTitle>
        </DialogHeader>

        {emails.length === 0 ? (
          <div className="text-sm text-muted-foreground py-10 text-center">
            This sequence has no email steps to preview.
          </div>
        ) : (
          <>
            {/* Controls row: client toggle + step picker */}
            <div className="flex items-center gap-2 flex-wrap shrink-0">
              <div className="inline-flex rounded-md border overflow-hidden">
                {(["gmail", "outlook"] as const).map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setClient(c)}
                    className={`px-3 py-1.5 text-xs font-medium capitalize ${client === c ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:bg-muted"}`}
                  >
                    {c === "gmail" ? "Gmail" : "Outlook"}
                  </button>
                ))}
              </div>
              <div className="inline-flex rounded-md border overflow-hidden">
                {([
                  ["desktop", Monitor],
                  ["mobile", Smartphone],
                ] as const).map(([d, Icon]) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDevice(d)}
                    title={d === "desktop" ? "Desktop view" : "Mobile app view (iPhone)"}
                    className={`px-2.5 py-1.5 ${device === d ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:bg-muted"}`}
                  >
                    <Icon className="size-3.5" />
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1 flex-wrap">
                {emails.map((e, i) => (
                  <button
                    key={e.stepIndex}
                    type="button"
                    onClick={() => setEmailIdx(i)}
                    className={`px-2.5 py-1 rounded-md text-xs border ${i === emailIdx ? "border-primary text-primary font-medium bg-primary/5" : "border-border text-muted-foreground hover:bg-muted"}`}
                    title={`Step ${e.stepIndex + 1}`}
                  >
                    Email {e.emailNumber} · Day {e.day}
                  </button>
                ))}
              </div>
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto text-xs gap-1.5"
                onClick={() => setPersonaOpen((v) => !v)}
              >
                <UserRound className="size-3.5" />
                Preview as: {persona.firstName} {persona.lastName} @ {persona.company}
                <ChevronDown className={`size-3.5 transition-transform ${personaOpen ? "rotate-180" : ""}`} />
              </Button>
            </div>

            {/* Editable sample persona */}
            {personaOpen && (
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 border rounded-md p-3 bg-muted/40 shrink-0">
                {([
                  ["First name", "firstName"],
                  ["Last name", "lastName"],
                  ["Title", "title"],
                  ["Company", "company"],
                  ["Email", "email"],
                ] as const).map(([label, key]) => (
                  <div key={key} className="space-y-1">
                    <Label className="text-[10px] text-muted-foreground">{label}</Label>
                    <Input aria-label={label}
                      value={persona[key]}
                      onChange={(e) => setP({ [key]: e.target.value })}
                      className="h-7 text-xs"
                    />
                  </div>
                ))}
              </div>
            )}

            {/* The rendered email — always light, like a real inbox */}
            <div className="overflow-y-auto min-h-40 flex-1 rounded-lg bg-[#f6f8fc] dark:bg-[#1f1f1f] p-3 sm:p-5">
              {device === "mobile" ? (
                client === "gmail" ? (
                  <GmailMobileFrame subject={rendered.subject} bodyHtml={rendered.bodyHtml} sender={sender} persona={persona} />
                ) : (
                  <OutlookMobileFrame subject={rendered.subject} bodyHtml={rendered.bodyHtml} sender={sender} persona={persona} />
                )
              ) : client === "gmail" ? (
                <GmailFrame subject={rendered.subject} bodyHtml={rendered.bodyHtml} sender={sender} persona={persona} />
              ) : (
                <OutlookFrame subject={rendered.subject} bodyHtml={rendered.bodyHtml} sender={sender} persona={persona} />
              )}
            </div>

            <p className="text-[11px] text-muted-foreground shrink-0">
              Merge fields are filled from the sample prospect above; unresolved {"{{tokens}}"} stay visible so you can spot typos. Sent emails use each recipient's real data.
            </p>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
