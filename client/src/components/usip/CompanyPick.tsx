/**
 * Choose a company in a form: searched on the server, archived ones left out,
 * and one that nobody has here yet is added on the spot (2027-01-01). Its
 * field is `accountId`.
 */
import { useEffect, useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { invalidateCompanyReads } from "@/lib/entityCache";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";

export function CompanyPick({ onPick }: { onPick?: (accountId: number | null) => void }) {
  const utils = trpc.useUtils();
  const [search, setSearch] = useState("");
  const q = useDebouncedValue(search.trim());
  const accounts = trpc.accounts.list.useQuery({ search: q || undefined, limit: 50 });
  const options = useMemo(() => (accounts.data ?? []).filter((a: any) => !a.archivedAt), [accounts.data]);
  const [account, setAccount] = useState("");
  // A search that leaves the chosen company out leaves none chosen.
  const accountId = options.some((a: any) => String(a.id) === account) ? account : "";
  useEffect(() => { onPick?.(Number(accountId) || null); }, [accountId]); // eslint-disable-line react-hooks/exhaustive-deps
  const noAccounts = !q && accounts.isSuccess && options.length === 0;
  const missing = !!q && q === search.trim() && accounts.isSuccess && !accounts.isFetching && options.length === 0 ? q : "";
  const addCompany = trpc.accounts.create.useMutation({
    onSuccess: async (r) => { await invalidateCompanyReads(utils); setSearch(r.name); setAccount(String(r.id)); if (!r.existed) toast.success(`${r.name} added to Companies`); },
    onError: (e) => toast.error(e.message),
  });
  return (
    <div className="space-y-1">
      <Label htmlFor="accountId">Company</Label>
      <Input aria-label="Search companies" placeholder={noAccounts ? "No companies yet: type the first one's name" : "Search companies…"} value={search} onChange={(e) => setSearch(e.target.value)} />
      {missing ? (
        <Button type="button" variant="outline" size="sm" className="h-auto max-w-full gap-1.5 whitespace-normal py-1.5 text-left" disabled={addCompany.isPending} onClick={() => addCompany.mutate({ name: missing })}>
          <Plus className="size-3.5 shrink-0" /> Add “{missing}” to Companies
        </Button>
      ) : !noAccounts && (
        <select id="accountId" name="accountId" required className="w-full text-sm rounded-md border bg-background px-3 py-2 h-10" value={accountId} onChange={(e) => setAccount(e.target.value)}>
          <option value="" disabled>{accounts.isLoading ? "Loading…" : options.length === 0 ? "No match" : "Choose a company…"}</option>
          {options.map((a: any) => <option key={a.id} value={String(a.id)}>{a.name}{a.domain ? ` (${a.domain})` : ""}</option>)}
        </select>
      )}
    </div>
  );
}
