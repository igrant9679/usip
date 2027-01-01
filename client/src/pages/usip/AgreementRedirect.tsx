/**
 * /agreements/:id, where a notice about an agreement leads (2027-01-01): it
 * opens on the deal it belongs to, or on the company where there is no deal.
 */
import { useEffect } from "react";
import { useLocation, useParams } from "wouter";
import { Loader2 } from "lucide-react";
import { Shell, QueryError } from "@/components/usip/Shell";
import { NotFoundState, isNotFoundError } from "@/components/usip/QueryState";
import { trpc } from "@/lib/trpc";

export default function AgreementRedirect() {
  const id = Number(useParams<{ id: string }>().id);
  const valid = Number.isInteger(id) && id > 0;
  const [, navigate] = useLocation();
  const q = trpc.agreements.get.useQuery({ id }, { enabled: valid });
  useEffect(() => {
    if (q.data) navigate(`${q.data.opportunityId ? `/opportunities/${q.data.opportunityId}` : `/v2/companies/${q.data.accountId}`}?agreement=${id}`, { replace: true });
  }, [q.data]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!valid || (q.error && isNotFoundError(q.error))) {
    return <Shell title="Agreement"><NotFoundState what="agreement" backHref="/v2/companies" backLabel="All companies" /></Shell>;
  }
  if (q.error) return <Shell title="Agreement"><QueryError what="this agreement" message={q.error.message} onRetry={() => q.refetch()} /></Shell>;
  return (
    <Shell title="Agreement">
      <div className="flex items-center justify-center gap-2 py-24 text-muted-foreground"><Loader2 className="size-5 animate-spin" /> Opening the agreement…</div>
    </Shell>
  );
}
