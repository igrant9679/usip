import { useEffect, useRef, useState } from "react";
import { useParams } from "wouter";
import { proposalSectionLabel } from "@shared/proposalSections";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import {
  ClipboardList,
  Building2,
  Calendar,
  DollarSign,
  FileText,
  MessageSquare,
  CheckCircle2,
  Clock,
  Eye,
  XCircle,
  RotateCcw,
  ThumbsUp,
  ThumbsDown,
  Timer,
  AlertTriangle,
  CalendarClock,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { Streamdown } from "@/components/usip/LazyStreamdown";
import { sanitizeEmailHtml } from "@/lib/sanitizeHtml";
import { expiryNotice } from "@/lib/proposalExpiry";
import { usePageTitle } from "@/lib/usePageTitle";
import { PublicLoadFailed } from "@/components/usip/PublicLoadFailed";
import { isPassingFault } from "@/lib/queryRetry";
import { formatMoney } from "@shared/quoteTotals";

/**
 * A proposal section as the client should see it (audit 2026-10-20, R22).
 * Sections are written in the rich editor (HTML) or by AI Generate
 * (Markdown), and the portal printed either as plain text — the client read
 * "<p><strong>…" or "## Scope". HTML is sanitised before it renders (this page
 * is public); Markdown is rendered as Markdown.
 */
function SectionBody({ content }: { content: string }) {
  if (/<\/?[a-z][a-z0-9]*[\s>]/i.test(content)) {
    return <div className="paper prose text-sm text-gray-700" dangerouslySetInnerHTML={{ __html: sanitizeEmailHtml(content) }} />;
  }
  return <div className="paper prose text-sm text-gray-700"><Streamdown>{content}</Streamdown></div>;
}

/**
 * The pricing table (audit 2026-10-20, F34): the proposal's current quote
 * version — lines, totals, notes and terms — as its PDF prints it. Amounts are
 * dollars: the portal has no workspace session to read a currency from, and
 * the quote PDF prints dollars too.
 */
export function PortalPricingTable({ pricing }: { pricing: { lineItems: Array<{ name: string; description: string | null; quantity: number; unitPrice: string; discountPct: string; lineTotal: string }>; subtotal: string; discountTotal: string; total: string; notes: string | null; terms: string | null } }) {
  const money = (v: string) => formatMoney(v);
  return (
    <div className="mt-4 overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-xs text-gray-500 border-b"><tr>
          <th className="text-left py-1.5 pr-2">Item</th><th className="text-right py-1.5 px-2">Qty</th>
          <th className="text-right py-1.5 px-2">Unit price</th><th className="text-right py-1.5 px-2">Discount</th><th className="text-right py-1.5 pl-2">Total</th>
        </tr></thead>
        <tbody className="divide-y divide-gray-100">
          {pricing.lineItems.map((l, i) => (
            <tr key={i}>
              <td className="py-1.5 pr-2 text-gray-800">{l.name}{l.description && <div className="text-xs text-gray-500">{l.description}</div>}</td>
              <td className="py-1.5 px-2 text-right tabular-nums">{l.quantity}</td>
              <td className="py-1.5 px-2 text-right tabular-nums">{money(l.unitPrice)}</td>
              <td className="py-1.5 px-2 text-right tabular-nums">{Number(l.discountPct) > 0 ? `${Number(l.discountPct)}%` : "—"}</td>
              <td className="py-1.5 pl-2 text-right tabular-nums">{money(l.lineTotal)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-2 flex justify-end gap-4 text-sm tabular-nums">
        <span className="text-gray-500">Subtotal {money(pricing.subtotal)}</span>
        {Number(pricing.discountTotal) > 0 && <span className="text-gray-500">Discount −{money(pricing.discountTotal)}</span>}
        <span className="font-semibold text-gray-900">Total {money(pricing.total)}</span>
      </div>
      {pricing.notes && <p className="mt-3 text-xs text-gray-600"><span className="font-medium">Notes:</span> {pricing.notes}</p>}
      {pricing.terms && <p className="mt-1 text-xs text-gray-600"><span className="font-medium">Terms:</span> {pricing.terms}</p>}
    </div>
  );
}

/**
 * The badge the CLIENT sees. It used the team's own labels, so a client opening
 * a link shared before sending saw "Draft", and every client saw "Sent to
 * Client" (G70). A draft shows no badge; the rest speak to the reader.
 */
const STATUS_CONFIG = {
  sent: { label: "Awaiting your review", color: "bg-blue-50 text-blue-700 border-blue-200" },
  under_review: { label: "Awaiting your review", color: "bg-amber-50 text-amber-700 border-amber-200" },
  accepted: { label: "Accepted", color: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  not_accepted: { label: "Not accepted", color: "bg-red-50 text-red-700 border-red-200" },
  revision_requested: { label: "Changes requested", color: "bg-orange-50 text-orange-700 border-orange-200" },
  expired: { label: "Expired", color: "bg-red-50 text-red-700 border-red-200" },
} as const;

/** Statuses a client can still answer from — the server's ACCEPTABLE_STATUSES (proposals.ts). */
function isOpenForAnswer(status: string | null | undefined): boolean {
  return status === "sent" || status === "under_review" || status === "revision_requested";
}


export default function ProposalPortal() {
  const params = useParams<{ token: string }>();
  const token = params.token ?? "";

  // An answer reads the page again: the badge went on saying "Awaiting your review" after a yes.
  const view = trpc.proposals.getByShareToken.useQuery({ token }, { enabled: !!token });
  const { data, isLoading, error, refetch } = view;

  usePageTitle(data?.proposal.title ?? "Proposal");
  // One visit recorded per page load (audit 2026-10-20, F48): the team sees
  // when the proposal was first and last opened, and how often. Only when.
  const recordView = trpc.proposals.recordView.useMutation({ meta: { silentError: true }, onError: () => {} });
  const viewSent = useRef(false);
  useEffect(() => {
    if (!data || viewSent.current || !token) return;
    viewSent.current = true;
    recordView.mutate({ token });
  }, [data, token]); // eslint-disable-line react-hooks/exhaustive-deps
  const [feedbackForm, setFeedbackForm] = useState({ name: "", email: "", message: "" });
  const [submitted, setSubmitted] = useState(false);

  // "Request changes" (F48): the feedback path, named for what it asks.
  const submitFeedback = trpc.proposals.submitFeedback.useMutation({
    onSuccess: () => {
      setSubmitted(true);
      void refetch();
      toast.success("Change request sent. The team will get back to you.");
    },
    onError: (e) => toast.error(e.message),
  });
  const [acceptDialogOpen, setAcceptDialogOpen] = useState(false);
  const [accepted, setAccepted] = useState(false);
  // Who is accepting, for the acceptance record (audit G18).
  const [signerName, setSignerName] = useState("");
  const [signerEmail, setSignerEmail] = useState("");
  const [extensionDialogOpen, setExtensionDialogOpen] = useState(false);
  const [extensionReason, setExtensionReason] = useState("");
  const [extensionSubmitted, setExtensionSubmitted] = useState(false);
  const { data: extensionHistory, refetch: refetchHistory } = trpc.proposals.getExtensionHistory.useQuery(
    { token: token ?? "" },
    { enabled: !!token },
  );
  const { data: extensionStatus } = trpc.proposals.getExtensionStatus.useQuery(
    { token: token ?? "" },
    { enabled: !!token },
  );
  const requestExtensionMutation = trpc.proposals.requestExtension.useMutation({
    onSuccess: () => {
      setExtensionSubmitted(true);
      void refetchHistory();
      setExtensionDialogOpen(false);
      toast.success("Extension request sent \u2014 the team has been notified.");
    },
    onError: (e) => toast.error(e.message),
  });
  // The portal's other answer (G70): a client could accept or say nothing.
  const [declineDialogOpen, setDeclineDialogOpen] = useState(false);
  const [declined, setDeclined] = useState(false);
  const [declineReason, setDeclineReason] = useState("");
  const declineMutation = trpc.proposals.declineByToken.useMutation({
    onSuccess: () => {
      setDeclined(true);
      void refetch();
      setDeclineDialogOpen(false);
      toast.success("Thanks for letting us know. The team has been told.");
    },
    onError: (e) => toast.error(e.message),
  });
  const acceptMutation = trpc.proposals.acceptByToken.useMutation({
    onSuccess: (data) => {
      setAccepted(true);
      void refetch();
      setAcceptDialogOpen(false);
      if (data.alreadyAccepted) {
        toast.info("This proposal was already accepted.");
      } else {
        toast.success("Proposal accepted! The team has been notified.");
      }
    },
    onError: (e) => toast.error(e.message),
  });

  if (isLoading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="w-full max-w-3xl p-8 space-y-4">
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-64 w-full" />
        </div>
      </div>
    );
  }

  if (!data && isPassingFault(error)) {
    return <div className="min-h-screen bg-gray-50 flex items-center justify-center p-6"><PublicLoadFailed what="this proposal" query={view} /></div>;
  }

  if (!data) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-center max-w-sm p-8">
          <ClipboardList className="size-14 text-gray-300 mx-auto mb-4" />
          <h1 className="text-xl font-semibold text-gray-800 mb-2">Proposal Not Found</h1>
          <p className="text-gray-500 text-sm">
            {error?.data?.code === "NOT_FOUND" && error.message
              ? error.message
              : "This proposal link is invalid or has expired. Please contact the sender for a new link."}
          </p>
        </div>
      </div>
    );
  }

  const { proposal, sections, milestones } = data;
  // The proposal's pricing section: its current quote version (F34).
  const pricing = data.pricing ?? null;
  // They asked for something and it is the team's turn, whatever the team's own status says.
  const waitingOnTeam = !!proposal.changesRequestedAt && (proposal.status === "sent" || proposal.status === "under_review");
  // Past its last day the server refuses a yes, so the button isn't offered.
  const expired = !!proposal.expiresAt && new Date(proposal.expiresAt).getTime() <= Date.now();
  const state = expired && isOpenForAnswer(proposal.status) ? "expired" : waitingOnTeam ? "revision_requested" : proposal.status;
  const statusCfg: { label: string; color: string } | undefined = STATUS_CONFIG[state as keyof typeof STATUS_CONFIG];
  const sectionMap: Record<string, string> = {};
  for (const s of sections) sectionMap[s.sectionKey] = s.content;
  // In the proposal's own order, under its own names (templates); a section
  // with text that is not in the outline still shows, after the rest.
  const outline: Array<{ key: string; label: string }> = (proposal as { outline?: Array<{ key: string; label: string }> }).outline ?? [];
  const labelOf = (key: string) => outline.find((s) => s.key === key)?.label ?? proposalSectionLabel(key);
  const ordered = [...outline.map((s) => s.key), ...Object.keys(sectionMap).filter((k) => !outline.some((s) => s.key === k))];
  const populatedSections = ordered.filter((k) => sectionMap[k]?.trim()).map((k) => [k, sectionMap[k]] as [string, string]);
  const hasContent = populatedSections.length > 0 || !!pricing;

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Header */}
      <header className="bg-white border-b border-gray-200 sticky top-0 z-10">
        <div className="max-w-4xl mx-auto px-6 py-4 flex items-center justify-between">
          <div className="flex min-w-0 items-center gap-2">
            <ClipboardList className="size-5 shrink-0 text-teal-600" />
            <span className="min-w-0 truncate font-semibold text-gray-800">{proposal.from || "Proposal"}</span>
          </div>
          {statusCfg && (
            <span className={cn("ml-3 shrink-0 text-xs px-2.5 py-1 rounded-full border font-medium", statusCfg.color)}>
              {statusCfg.label}
            </span>
          )}
        </div>
      </header>

      {/* ── Expiry countdown banner ── */}
      {proposal.expiresAt && proposal.status !== "accepted" && !accepted && (() => {
        const notice = expiryNotice(proposal.expiresAt, proposal.timezone);
        if (!notice) return null; // more than a week away
        const isExpired = notice.expired;
        return (
          <div className={`sticky top-[57px] z-10 border-b px-6 py-3 flex items-center gap-3 text-sm font-medium ${isExpired ? "bg-red-50 border-red-200 text-red-800" : "bg-orange-50 border-orange-200 text-orange-800"}`}>
            {isExpired ? <AlertTriangle className="size-4 shrink-0 text-red-600" /> : <Timer className="size-4 shrink-0 text-orange-600" />}
            <span>{notice.text}</span>
          </div>
        );
      })()}
      <main className="max-w-4xl mx-auto px-6 py-8 space-y-8">
        {/* Hero */}
        <div className="bg-white rounded-xl border border-gray-200 p-6 shadow-sm">
          <h1 className="text-2xl font-bold text-gray-900 mb-1">{proposal.title}</h1>
          <div className="flex flex-wrap items-center gap-4 text-sm text-gray-500 mt-2">
            <span className="flex items-center gap-1.5">
              <Building2 className="size-4 text-teal-500" />
              For {proposal.clientName}
              {proposal.orgAbbr && ` (${proposal.orgAbbr})`}
            </span>
            {proposal.projectType && (
              <span className="flex items-center gap-1.5">
                <FileText className="size-4 text-teal-500" />
                {proposal.projectType}
              </span>
            )}
            {proposal.budget && (
              <span className="flex items-center gap-1.5">
                <DollarSign className="size-4 text-teal-500" />
                ${Number(proposal.budget).toLocaleString()}
              </span>
            )}
            {proposal.rfpDeadline && (
              <span className="flex items-center gap-1.5">
                <Calendar className="size-4 text-teal-500" />
                Due {new Date(proposal.rfpDeadline).toLocaleDateString(undefined, { timeZone: proposal.timezone })}
              </span>
            )}
          </div>
          {proposal.description && (
            <p className="text-gray-600 text-sm leading-relaxed mt-4 border-t border-gray-100 pt-4">
              {proposal.description}
            </p>
          )}
          {/* Accept / Decline CTA — only while the proposal is out with the
              client: the server refuses both on any other status (R24, G70). */}
          {isOpenForAnswer(proposal.status) && !accepted && !declined && (
            <div className="mt-4 pt-4 border-t border-gray-100 flex flex-wrap items-center gap-3">
              {!expired && (
                <Button
                  onClick={() => setAcceptDialogOpen(true)}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white gap-2"
                >
                  <ThumbsUp className="size-4" />
                  Accept This Proposal
                </Button>
              )}
              <Button
                variant="outline"
                onClick={() => setDeclineDialogOpen(true)}
                className="gap-2 text-gray-700"
              >
                <ThumbsDown className="size-4" />
                Decline
              </Button>
              {(proposal as any).expiresAt && (() => {
                const extStatus = extensionStatus?.status ?? "none";
                if (extStatus === "approved") {
                  return (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-full px-3 py-1">
                      <CheckCircle2 className="size-3.5 text-emerald-500" />
                      Extension Approved
                      {extensionStatus?.newExpiresAt && (
                        <> — new deadline: {new Date(extensionStatus.newExpiresAt).toLocaleDateString(undefined, { timeZone: proposal.timezone })}</>
                      )}
                    </span>
                  );
                }
                if (extStatus === "denied") {
                  return (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-full px-3 py-1">
                      <CalendarClock className="size-3.5 text-red-500" />
                      Extension Declined
                    </span>
                  );
                }
                if (extStatus === "pending" || extensionSubmitted) {
                  return (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-orange-700 bg-orange-50 border border-orange-200 rounded-full px-3 py-1">
                      <CalendarClock className="size-3.5 text-orange-500" />
                      Extension Requested — awaiting response
                    </span>
                  );
                }
                // status === "none" — show the button
                return (
                  <Button
                    variant="outline"
                    onClick={() => setExtensionDialogOpen(true)}
                    className="gap-2 border-orange-300 text-orange-700 hover:bg-orange-50"
                  >
                    <CalendarClock className="size-4" />
                    Request Extension
                  </Button>
                );
              })()}
              <p className="text-xs text-gray-500">
                {!expired
                  ? "The team that sent it is told as soon as you answer."
                  : extensionSubmitted || (extensionStatus && extensionStatus.status !== "none")
                    ? "Its last day has passed. Use Request changes below to write to the team."
                    : "To accept it after its last day, request an extension first."}
              </p>
            </div>
          )}
          {(proposal.status === "accepted" || accepted) && (
            <div className="mt-4 pt-4 border-t border-gray-100 flex items-center gap-2 text-emerald-700">
              <CheckCircle2 className="size-5 text-emerald-500" />
              <span className="text-sm font-medium">This proposal has been accepted.</span>
            </div>
          )}
          {(proposal.status === "not_accepted" || declined) && !accepted && (
            <div className="mt-4 pt-4 border-t border-gray-100 flex items-center gap-2 text-gray-700">
              <ThumbsDown className="size-5 text-gray-400" />
              <span className="text-sm font-medium">This proposal has been declined. Contact the team if you'd like to revisit it.</span>
            </div>
          )}
        </div>

        <Tabs defaultValue={hasContent ? "content" : milestones.length > 0 ? "timeline" : "feedback"} className="space-y-4">
          <TabsList className="bg-white border border-gray-200 rounded-lg p-1 gap-1 h-auto flex-wrap">
            {hasContent && (
              <TabsTrigger value="content" className="rounded-md data-[state=active]:bg-teal-600 data-[state=active]:text-white text-sm">
                Proposal Content
              </TabsTrigger>
            )}
            {milestones.length > 0 && (
              <TabsTrigger value="timeline" className="rounded-md data-[state=active]:bg-teal-600 data-[state=active]:text-white text-sm">
                Timeline
              </TabsTrigger>
            )}
            <TabsTrigger value="feedback" className="rounded-md data-[state=active]:bg-teal-600 data-[state=active]:text-white text-sm">
              Request changes
            </TabsTrigger>
            {extensionHistory && extensionHistory.length > 0 && (
              <TabsTrigger value="extension_history" className="rounded-md data-[state=active]:bg-teal-600 data-[state=active]:text-white text-sm">
                Extension History
              </TabsTrigger>
            )}
          </TabsList>

          {/* Content sections */}
          {hasContent && (
            <TabsContent value="content" className="mt-0 space-y-4">
              {populatedSections.map(([key, content]) => (
                <div key={key} className="bg-white rounded-xl border border-gray-200 p-6 shadow-sm">
                  <h2 className="text-base font-semibold text-gray-800 mb-3 pb-2 border-b border-gray-100">
                    {labelOf(key)}
                  </h2>
                  <SectionBody content={content} />
                  {key === "pricing" && pricing && <PortalPricingTable pricing={pricing} />}
                </div>
              ))}
              {pricing && !sectionMap.pricing?.trim() && (
                <div className="bg-white rounded-xl border border-gray-200 p-6 shadow-sm">
                  <h2 className="text-base font-semibold text-gray-800 mb-3 pb-2 border-b border-gray-100">Pricing</h2>
                  <PortalPricingTable pricing={pricing} />
                </div>
              )}
            </TabsContent>
          )}

          {/* Timeline */}
          {milestones.length > 0 && (
            <TabsContent value="timeline" className="mt-0">
              <div className="bg-white rounded-xl border border-gray-200 p-6 shadow-sm">
                <h2 className="text-base font-semibold text-gray-800 mb-4">Project Timeline</h2>
                <div className="space-y-3">
                  {milestones.map((m: any, idx: number) => (
                    <div key={m.id} className="flex items-start gap-3">
                      <div className="flex flex-col items-center gap-1 shrink-0 mt-0.5">
                        <div className="size-6 rounded-full bg-teal-100 text-teal-700 flex items-center justify-center text-xs font-bold">
                          {idx + 1}
                        </div>
                        {idx < milestones.length - 1 && <div className="w-px h-4 bg-gray-200" />}
                      </div>
                      <div className="flex-1 pb-2">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-sm text-gray-800">{m.name}</span>
                          {m.milestoneDate && (
                            <span className="text-xs text-gray-500 flex items-center gap-1">
                              <Calendar className="size-3" />
                              {new Date(m.milestoneDate).toLocaleDateString()}
                            </span>
                          )}
                        </div>
                        {m.description && <p className="text-xs text-gray-500 mt-0.5">{m.description}</p>}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </TabsContent>
          )}

          {/* Request changes (F48): the feedback path, named for what it does. */}
          <TabsContent value="feedback" className="mt-0">
            <div className="bg-white rounded-xl border border-gray-200 p-6 shadow-sm">
              <h2 className="text-base font-semibold text-gray-800 mb-1">Request changes</h2>
              <p className="text-sm text-gray-500 mb-4">
                Want something changed, or have a question first? Tell the team what you need and they will come back to you with a revised proposal or an answer.
              </p>

              {!submitted && proposal.changesRequestedAt && (
                <p className="mb-4 rounded-lg border border-teal-200 bg-teal-50 p-3 text-sm text-teal-800">
                  Your request of {new Date(proposal.changesRequestedAt).toLocaleDateString()} has reached the team. Anything to add? Send it below.
                </p>
              )}
              {submitted ? (
                <div className="flex flex-col items-center py-8 text-center">
                  <CheckCircle2 className="size-12 text-teal-500 mb-3" />
                  <p className="font-semibold text-gray-800">Change request sent</p>
                  <p className="text-sm text-gray-500 mt-1">The team will follow up with you shortly.</p>
                </div>
              ) : (
                <div className="space-y-4 max-w-md">
                  <div>
                    <Label className="text-gray-700">Your Name *</Label>
                    <Input aria-label="Your Name"
                      value={feedbackForm.name}
                      onChange={(e) => setFeedbackForm(f => ({ ...f, name: e.target.value }))}
                      placeholder="Jane Smith"
                      className="mt-1"
                      maxLength={200}
                    />
                  </div>
                  <div>
                    <Label className="text-gray-700">Email (optional)</Label>
                    <Input aria-label="Email (optional)"
                      type="email"
                      value={feedbackForm.email}
                      onChange={(e) => setFeedbackForm(f => ({ ...f, email: e.target.value }))}
                      placeholder="jane@company.com"
                      className="mt-1"
                    />
                  </div>
                  <div>
                    <Label className="text-gray-700">Message *</Label>
                    <Textarea aria-label="Message"
                      value={feedbackForm.message}
                      onChange={(e) => setFeedbackForm(f => ({ ...f, message: e.target.value }))}
                      placeholder="What would you like changed, or what would you like to ask?"
                      className="mt-1 min-h-[120px]"
                      maxLength={5000}
                    />
                  </div>
                  <Button
                    onClick={() => submitFeedback.mutate({
                      token,
                      authorName: feedbackForm.name,
                      authorEmail: feedbackForm.email || undefined,
                      message: feedbackForm.message,
                    })}
                    disabled={!feedbackForm.name.trim() || !feedbackForm.message.trim() || submitFeedback.isPending}
                    className="bg-teal-600 hover:bg-teal-700 text-white gap-1.5"
                  >
                    <MessageSquare className="size-4" />
                    {submitFeedback.isPending ? "Sending..." : "Send change request"}
                  </Button>
                </div>
              )}
            </div>
          </TabsContent>
          {/* Extension History tab */}
          {extensionHistory && extensionHistory.length > 0 && (
            <TabsContent value="extension_history" className="mt-0">
              <div className="bg-white rounded-xl border border-gray-200 p-6 shadow-sm">
                <h2 className="text-base font-semibold text-gray-800 mb-4 pb-2 border-b border-gray-100 flex items-center gap-2">
                  <CalendarClock className="size-4 text-orange-500" />
                  Extension Request History
                </h2>
                <div className="relative">
                  <div className="absolute left-3 top-0 bottom-0 w-px bg-gray-200" />
                  <ol className="space-y-4 pl-8">
                    {extensionHistory.map((ev) => {
                      const subj = ev.subject ?? "";
                      const isApproved = subj.toLowerCase().includes("extension approved");
                      const isDenied = subj.toLowerCase().includes("extension declined");
                      const dotColor = isApproved
                        ? "bg-emerald-500"
                        : isDenied
                        ? "bg-red-500"
                        : "bg-orange-400";
                      const icon = isApproved ? "\u2713" : isDenied ? "\u2715" : "\u2197";
                      return (
                        <li key={ev.id} className="relative">
                          <span
                            className={`absolute -left-5 top-1 size-4 rounded-full flex items-center justify-center text-white text-[10px] font-bold ${dotColor}`}
                          >
                            {icon}
                          </span>
                          <div className="text-sm font-medium text-gray-800">{subj}</div>
                          {ev.body && (
                            <p className="text-xs text-gray-500 mt-0.5 leading-relaxed">{ev.body}</p>
                          )}
                          <time className="text-[10px] text-gray-500 mt-0.5 block">
                            {new Date(ev.occurredAt).toLocaleString()}
                          </time>
                        </li>
                      );
                    })}
                  </ol>
                </div>
              </div>
            </TabsContent>
          )}
        </Tabs>
      </main>

      {/* Request Extension dialog */}
      <Dialog open={extensionDialogOpen} onOpenChange={setExtensionDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CalendarClock className="size-5 text-orange-500" />
              Request an Extension
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <p className="text-sm text-gray-600">
              Let the team know why you need more time to review this proposal. They will be notified and will follow up with you.
            </p>
            <div>
              <Label htmlFor="ext-reason">Reason for extension</Label>
              <Textarea
                id="ext-reason"
                placeholder="e.g. We need additional time to review the budget internally…"
                value={extensionReason}
                onChange={(e) => setExtensionReason(e.target.value)}
                className="mt-1 min-h-[100px]"
                maxLength={2000}
              />
              <p className="text-xs text-gray-500 mt-1">{extensionReason.length}/2000</p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setExtensionDialogOpen(false)}>Cancel</Button>
            <Button
              onClick={() => requestExtensionMutation.mutate({ token, reason: extensionReason })}
              disabled={!extensionReason.trim() || requestExtensionMutation.isPending}
              className="bg-orange-600 hover:bg-orange-700 text-white gap-2"
            >
              {requestExtensionMutation.isPending ? "Sending…" : "Send Request"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* Accept Proposal dialog */}
      <Dialog open={acceptDialogOpen} onOpenChange={setAcceptDialogOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Accept This Proposal?</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm text-gray-600">
            <p>
              By accepting, you confirm that <strong>{proposal.clientName}</strong> agrees to move forward with{" "}
              <strong>{proposal.title}</strong>.
            </p>
            <div>
              <Label htmlFor="signer-name" className="text-gray-700">Your full name *</Label>
              <Input id="signer-name" value={signerName} onChange={(e) => setSignerName(e.target.value)} placeholder="Jane Smith" className="mt-1" maxLength={200} autoComplete="name" />
            </div>
            <div>
              <Label htmlFor="signer-email" className="text-gray-700">Your email (optional)</Label>
              <Input id="signer-email" type="email" value={signerEmail} onChange={(e) => setSignerEmail(e.target.value)} placeholder="jane@company.com" className="mt-1" maxLength={320} autoComplete="email" />
            </div>
            <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3 text-emerald-800 text-xs">
              <p className="font-medium mb-1">What happens next:</p>
              <ul className="space-y-0.5">
                <li>• The team that sent it is told right away</li>
                <li>• They come back to you about the next steps</li>
                <li>• You can still ask for changes from the Request changes tab</li>
              </ul>
            </div>
            {/* What the e-signature record keeps (F48), said before it is made. */}
            <p className="text-xs text-gray-500">
              Accepting with your name is an electronic signature. Your name, the email you give, the time and the network address you accept from are kept with this proposal.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAcceptDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => acceptMutation.mutate({
                token,
                signerName: signerName.trim(),
                signerEmail: signerEmail.trim() || undefined,
                timeZone: (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return undefined; } })(),
              })}
              disabled={acceptMutation.isPending || !signerName.trim()}
              className="bg-emerald-600 hover:bg-emerald-700 text-white gap-1.5"
            >
              <ThumbsUp className="size-4" />
              {acceptMutation.isPending ? "Accepting..." : "Yes, Accept"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* Decline Proposal dialog (G70) */}
      <Dialog open={declineDialogOpen} onOpenChange={setDeclineDialogOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Decline this proposal?</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm text-gray-600">
            <p>The team that sent <strong>{proposal.title}</strong> will be told. Nothing else changes, and you can still contact them.</p>
            <div>
              <Label htmlFor="decline-name" className="text-gray-700">Your name (optional)</Label>
              <Input id="decline-name" value={signerName} onChange={(e) => setSignerName(e.target.value)} className="mt-1" maxLength={200} autoComplete="name" />
            </div>
            <div>
              <Label htmlFor="decline-reason" className="text-gray-700">Reason (optional)</Label>
              <Textarea id="decline-reason" rows={3} value={declineReason} onChange={(e) => setDeclineReason(e.target.value)} className="mt-1" maxLength={2000} placeholder="Budget, timing, chose another option…" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeclineDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => declineMutation.mutate({ token, signerName: signerName.trim() || undefined, reason: declineReason.trim() || undefined })}
              disabled={declineMutation.isPending}
              className="gap-1.5"
            >
              <ThumbsDown className="size-4" />
              {declineMutation.isPending ? "Declining..." : "Yes, decline"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <footer className="text-center py-6 text-xs text-gray-500 border-t border-gray-200 mt-8">
        Powered by Velocity
      </footer>
    </div>
  );
}
