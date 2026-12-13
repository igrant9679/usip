/**
 * The do-not-contact list (are_suppression_list), on the Suppressions page.
 *
 * Every sender asks this list beside the address one, and no page showed it:
 * someone who told a campaign to stop was blocked by an entry nobody could
 * see or take off (sweep 2026-12-12).
 */
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { Search, Trash2, UserX } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ConfirmButton } from "@/components/usip/Common";
import { isAdminRole } from "@shared/roleRank";
import { useWorkspace } from "@/contexts/WorkspaceContext";

const REASONS: Record<string, string> = {
  unsubscribe: "Asked to stop",
  bounce: "Bounced",
  competitor: "Competitor",
  existing_customer: "Existing customer",
  manual: "Manual",
  do_not_contact: "Do not contact",
};

const PAGE = 50;

export function DoNotContactList() {
  const { current } = useWorkspace();
  const canRemove = isAdminRole(current?.role);
  const utils = trpc.useUtils();
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => { setTerm(search.trim()); setOffset(0); }, 250);
    return () => clearTimeout(t);
  }, [search]);

  // One row more than the page, to know whether there is a next one.
  const { data, isLoading } = trpc.emailSuppressions.doNotContact.useQuery({ limit: PAGE + 1, offset, search: term || undefined });
  const rows = (data ?? []).slice(0, PAGE);
  const hasMore = (data?.length ?? 0) > PAGE;

  const remove = trpc.emailSuppressions.removeDoNotContact.useMutation({
    onSuccess: (r) => {
      if (r.stillStopped) toast.info(`Removed. Still not contacted: ${r.stillStopped}.`);
      else toast.success("Removed. Velocity can contact them again.");
      utils.emailSuppressions.doNotContact.invalidate();
      utils.emailSuppressions.summary.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <div className="space-y-3" data-do-not-contact>
      <p className="text-sm text-muted-foreground">
        People who told a campaign or a LinkedIn message to stop, people opted out with no email address, and whole companies.
        Nothing is sent to them by email or LinkedIn. You can still email someone yourself when only their company is listed.
      </p>
      <div className="relative max-w-md">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
        <Input aria-label="Search the do-not-contact list" placeholder="Search by email, LinkedIn profile or company website..." value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
      </div>
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Who</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Date</TableHead>
                <TableHead className="w-16"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow><TableCell colSpan={4} className="text-center py-8 text-muted-foreground">Loading...</TableCell></TableRow>
              ) : rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="text-center py-12">
                    <div className="flex flex-col items-center gap-2 text-muted-foreground">
                      <UserX className="w-8 h-8 opacity-40" />
                      <p className="text-sm">{term ? "Nobody on this list matches that" : "Nobody is on this list"}</p>
                    </div>
                  </TableCell>
                </TableRow>
              ) : rows.map((row) => {
                const what = [row.email, row.linkedinUrl, row.companyDomain ? `Everyone at ${row.companyDomain}` : null].filter(Boolean) as string[];
                const label = row.personName || what[0] || (row.prospectId ? `Person #${row.prospectId}` : "This entry");
                return (
                  <TableRow key={row.id}>
                    <TableCell className="text-sm">
                      {row.prospectId ? (
                        <Link href={`/prospects/${row.prospectId}`} className="block text-primary hover:underline">{row.personName || `Person #${row.prospectId}`}</Link>
                      ) : null}
                      {what.map((w) => <span key={w} className="block font-mono text-xs break-all">{w}</span>)}
                    </TableCell>
                    <TableCell><Badge variant="outline" className="text-xs">{REASONS[row.reason] ?? row.reason}</Badge></TableCell>
                    <TableCell className="text-muted-foreground text-sm">{new Date(row.addedAt).toLocaleDateString()}</TableCell>
                    <TableCell>
                      {canRemove && (
                        <ConfirmButton
                          size="sm" variant="ghost" className="text-destructive hover:text-destructive"
                          ariaLabel={`Take ${label} off the do-not-contact list`}
                          title={`Take ${label} off this list?`}
                          description="Campaigns, sequences and autopilots may contact them again. Only do this if they have asked to hear from you."
                          confirmLabel="Take off the list"
                          disabled={remove.isPending}
                          onConfirm={() => remove.mutate({ id: row.id })}
                        >
                          <Trash2 className="w-4 h-4" />
                        </ConfirmButton>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      {(offset > 0 || hasMore) && (
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</Button>
          <Button variant="outline" size="sm" disabled={!hasMore} onClick={() => setOffset(offset + PAGE)}>Next</Button>
        </div>
      )}
    </div>
  );
}
