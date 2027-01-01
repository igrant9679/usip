/**
 * What somebody wrote when they first came to us, on the page of whoever
 * answers (2027-01-01). A lead from a form said "webform", and the message was
 * only on the form's own list of submissions.
 */
import type { ReactNode } from "react";
import { DetailSection } from "@/components/usip/DetailShell";
import { fmtDateTime } from "@/components/usip/Common";
import { trpc, type RouterOutputs } from "@/lib/trpc";

type Enquiry = RouterOutputs["activities"]["enquiries"][number];

/** Their words, and what else they filled in. */
export function EnquiryWords({ enquiry: e }: { enquiry: Pick<Enquiry, "wrote" | "answers"> }) {
  return (
    <>
      {e.wrote && <blockquote className="border-l-2 border-primary/40 pl-3 text-[13px] whitespace-pre-wrap break-words">{e.wrote}</blockquote>}
      {e.answers.length > 0 && (
        <dl className="space-y-0.5 text-xs">
          {e.answers.map((a) => (
            <div key={a.key} className="flex gap-1.5">
              <dt className="shrink-0 text-muted-foreground">{a.label}:</dt>
              <dd className="min-w-0 whitespace-pre-wrap break-words">{a.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {!e.wrote && e.answers.length === 0 && <p className="text-xs text-muted-foreground">They left no message.</p>}
    </>
  );
}

/** Nothing for a lead that came from a list, an import or a hand. */
export function EnquirySection({ relatedType, relatedId, action }: { relatedType: "lead" | "opportunity"; relatedId: number; action?: ReactNode }) {
  const { data } = trpc.activities.enquiries.useQuery({ relatedType, relatedId });
  if (!data?.length) return null;
  return (
    <DetailSection title={data.length > 1 ? "Their enquiries" : "Their enquiry"} action={action}>
      <ul className="space-y-4">
        {data.slice(0, 5).map((e) => (
          <li key={e.key} className="space-y-2">
            <p className="text-xs text-muted-foreground">
              {e.how} · {fmtDateTime(e.at)}
              {e.meetingAt && <span className="text-foreground"> · for {fmtDateTime(e.meetingAt)}</span>}
            </p>
            <EnquiryWords enquiry={e} />
          </li>
        ))}
      </ul>
    </DetailSection>
  );
}
