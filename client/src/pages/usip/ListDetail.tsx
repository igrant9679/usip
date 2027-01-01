/**
 * ListDetail — a single record list (/v2/lists/:id).
 *
 * Apollo's list detail: breadcrumb + title + object badge + record count, an
 * "Add people/companies to list" action, a toolbar, and the members table (or
 * the empty state with Find / Import cards). Adding opens a mini-lookup modal
 * to search and add records.
 *
 * Backed by recordLists.get / members / addMembers / removeMember. People lists
 * hold prospects; Companies lists hold accounts.
 */
import { accentFill } from "@/lib/accentFill";
import { useEffect, useMemo, useState } from "react";
import { useParams, useLocation, Link } from "wouter";
import { AddToMenu } from "@/components/usip/AddToMenu";
import { Shell, useAccentColor } from "@/components/usip/Shell";
import { LinkedInUpdateIndicator, useEnrichJob } from "@/components/usip/people/LinkedInEnrichment";
import { trpc } from "@/lib/trpc";
import { confirmAction } from "@/components/usip/Common";
import { ResearchAiMenu } from "@/components/usip/people/ResearchAiMenu";
import { cn } from "@/lib/utils";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { pressable } from "@/lib/pressable";
import { useClearOnChange } from "@/hooks/useClearOnChange";
import { useIsMobile } from "@/hooks/useMobile";
import { PINNED_ACTIONS } from "@/components/usip/ListKit";
import { RecordCards } from "@/components/usip/RecordCards";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";
import {
  Plus,
  ChevronDown,
  Filter,
  Search,
  Upload,
  Wand2,
  Save,
  Settings2,
  ArrowUpDown,
  Users,
  Building2,
  Sparkles,
  X,
  Trash2,
  ExternalLink,
  Mail,
  Loader2,
  Pencil,
  Check,
} from "lucide-react";
import { QueryError } from "@/components/usip/Shell";
import { NotFoundState, isNotFoundError } from "@/components/usip/QueryState";
import { EmailAddress } from "@/components/usip/WriteEmail";
import { formatAmount } from "@shared/money";
import { invalidateListReads } from "@/lib/entityCache";
import { ProductSelect, useProductChoices } from "@/components/usip/ProductSelect";

// The shared compact format (R98); a dash for no amount.
function fmtMoney(n: number) {
  return n ? formatAmount(n, { compact: true }) : "—";
}
type ListMember = { memberId: number; recordType: string; recordId: number; addedAt: string | Date; record: any };
/** A member row opens its record (audit 2026-10-20, U19): the list was a table of plain text that led nowhere. */
const memberHref = (m: ListMember) => (m.recordType === "account" ? `/v2/companies/${m.recordId}` : `/prospects/${m.recordId}`);
const placeOf = (m: ListMember) => [m.record?.city, m.record?.state, m.record?.country].filter(Boolean).join(", ");
function toNum(v: unknown) { const n = typeof v === "number" ? v : parseFloat(String(v ?? "0")); return Number.isFinite(n) ? n : 0; }

/** "Added 3 to the list · 1 was already on it". */
function addedSummary(r: { added: number; alreadyOn?: number; skipped?: number }): string {
  const parts = [`Added ${r.added.toLocaleString()} to the list`];
  if (r.alreadyOn) parts.push(`${r.alreadyOn.toLocaleString()} ${r.alreadyOn === 1 ? "was" : "were"} already on it`);
  if (r.skipped) parts.push(`${r.skipped.toLocaleString()} could not be added (deleted, archived or not this list's kind)`);
  return parts.join(" · ");
}

export default function ListDetail() {
  const { id: idStr } = useParams<{ id: string }>();
  const id = Number(idStr);
  const [, setLocation] = useLocation();
  const accent = useAccentColor();
  const utils = trpc.useUtils();

  const listQ = trpc.recordLists.get.useQuery({ id }, { enabled: Number.isFinite(id) });
  const list = listQ.data as { id: number; name: string; entityType: string; description?: string | null; productId?: number | null } | null | undefined;
  const isCompanies = list?.entityType === "companies";
  const { enrichList, running: enriching } = useEnrichJob();

  const refreshMembers = () => { invalidateListReads(utils); };
  // Remove said nothing and could not be undone (audit 2026-10-20, P139).
  const putBackMut = trpc.recordLists.addMembers.useMutation({
    onSuccess: (res) => { refreshMembers(); toast.success(res.added ? "Put back on the list" : addedSummary(res)); },
    onError: (e) => toast.error(e.message),
  });
  const removeMut = trpc.recordLists.removeMember.useMutation({
    onSuccess: (res) => {
      refreshMembers();
      const removed = res.removed;
      toast.success("Removed from the list", removed ? {
        action: { label: "Undo", onClick: () => putBackMut.mutate({ listId: removed.listId, recordType: removed.recordType as "prospect" | "account", recordIds: [removed.recordId] }) },
      } : undefined);
    },
    onError: (e) => toast.error(e.message),
  });
  // Adding closed the picker and said nothing (P134).
  const addMut = trpc.recordLists.addMembers.useMutation({
    onSuccess: (res) => {
      refreshMembers(); setAddOpen(false); setPicked(new Set());
      toast.success(addedSummary(res));
    },
    onError: (e) => toast.error(e.message),
  });

  // Rename in place (owner ask 2026-10-06: there was no way to rename a list).
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const renameMut = trpc.recordLists.update.useMutation({
    onSuccess: () => { invalidateListReads(utils); setEditingName(false); toast.success("List renamed"); },
    onError: (e) => toast.error(e.message),
  });
  const saveName = () => {
    const name = nameDraft.trim();
    if (!list || !name) return;
    if (name === list.name) { setEditingName(false); return; }
    renameMut.mutate({ id: list.id, name });
  };

  // Delete from the list's own page (owner ask 2026-11-13: "i need to be able
  // to delete lists"; the only way was a menu on the index shown on hover).
  const deleteListMut = trpc.recordLists.delete.useMutation({
    onSuccess: () => { invalidateListReads(utils); toast.success("List deleted"); setLocation("/v2/lists"); },
    onError: (e) => toast.error(e.message),
  });
  const deleteList = () => {
    if (!list) return;
    confirmAction({
      title: `Delete list "${list.name}"?`,
      description: "Only the list goes: the people and companies on it stay in your workspace.",
      consequence: { kind: "permanent" },
      confirmLabel: "Delete",
    }, () => { deleteListMut.mutate({ id: list.id }); });
  };

  // The description is entered and edited here too (audit 2026-10-20, U31).
  const [editingDesc, setEditingDesc] = useState(false);
  const [descDraft, setDescDraft] = useState("");
  const descMut = trpc.recordLists.update.useMutation({
    onSuccess: () => { invalidateListReads(utils); setEditingDesc(false); toast.success("Description saved"); },
    onError: (e) => toast.error(e.message),
  });

  // The product it is for (owner, 2027-01-01), saved as it is chosen.
  const products = useProductChoices();
  const productMut = trpc.recordLists.update.useMutation({
    onSuccess: () => { invalidateListReads(utils); },
    onError: (e) => toast.error(e.message),
  });

  const [search, setSearch] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [sort, setSort] = useState("added");
  // Owner filter (U31): the record's owner, or for a person their company's.
  const [owner, setOwner] = useState<string>("");
  const { data: team } = trpc.team.list.useQuery();
  const members = ((team ?? []) as Array<{ userId: number; name: string | null; deactivatedAt?: unknown }>).filter((m) => !m.deactivatedAt);

  // One page of members, searched and sorted by the server once typing
  // pauses (P49): the list used to arrive whole, every column of every row.
  const [page, setPage] = useState(1);
  const query = useDebouncedValue(search.trim());
  useClearOnChange({ query, sort, owner }, () => setPage(1));
  const membersQ = trpc.recordLists.members.useQuery(
    { id, page, perPage: PAGE_SIZE, search: query || undefined, sort: sort === "name" ? "name" : "added", ownerUserId: owner ? Number(owner) : undefined },
    { enabled: Number.isFinite(id), placeholderData: (prev) => prev },
  );
  // Bulk select and remove (audit 2026-10-20, U19): a member could only be
  // removed one row at a time. The selection belongs to the page it was made on.
  const [selected, setSelected] = useState<Set<number>>(new Set());
  useClearOnChange({ query, sort, owner, page }, () => setSelected(new Set()));
  const removeManyMut = trpc.recordLists.removeMembers.useMutation({
    onSuccess: (res) => {
      refreshMembers();
      setSelected(new Set());
      toast.success(`Removed ${res.removed.toLocaleString()} from the list`, res.removed > 0 && res.recordType ? {
        action: { label: "Undo", onClick: () => putBackMut.mutate({ listId: res.listId, recordType: res.recordType as "prospect" | "account", recordIds: res.recordIds }) },
      } : undefined);
    },
    onError: (e) => toast.error(e.message),
  });
  const rows = (membersQ.data?.rows ?? []) as ListMember[];
  const phone = useIsMobile();
  const total = membersQ.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  // Every person on the list, for "Add all to…" — ids only.
  const memberProspectIds = membersQ.data?.prospectIds ?? [];
  // Old CRM-contact members not matched to People: on the list, not shown (audit A55).
  const unmatchedContacts = Number(membersQ.data?.unmatchedContacts ?? 0);
  const resolveContactsMut = trpc.recordLists.resolveContactMembers.useMutation({
    onSuccess: (r) => {
      refreshMembers();
      const moved = r.converted + r.duplicates;
      const left = r.unresolved.length;
      const reasons = Array.from(new Set(r.unresolved.map((u) => u.reason))).join("; ");
      toast[left ? "warning" : "success"](
        `${moved} matched to People${r.duplicates ? ` (${r.duplicates} already on the list as that person)` : ""}`
        + (left ? `. ${left} couldn't be matched and stay on the list: ${reasons}.` : "."),
      );
    },
    onError: (e) => toast.error(e.message),
  });

  // Compact LinkedIn change indicators for the people on this page (batched —
  // returns only members with unacknowledged updates). Same component as the People tab.
  const pageProspectIds = useMemo(
    () => rows.filter((m) => m.recordType === "prospect").map((m) => m.recordId),
    [rows],
  );
  const { data: liSummaries } = trpc.linkedinEnrichment.getChangeSummaries.useQuery(
    { prospectIds: pageProspectIds },
    { enabled: pageProspectIds.length > 0 },
  );
  const liSummaryMap = useMemo(
    () => new Map((liSummaries ?? []).map((s: any) => [s.prospect_id, s])),
    [liSummaries],
  );


  // A missing or another workspace's list (or a non-numeric id) said
  // "Loading…" forever and still offered Add (audit 2026-10-20, P51).
  if (!Number.isFinite(id) || listQ.error || (listQ.isFetched && !list)) {
    return (
      <Shell title="List">
        {listQ.error && !isNotFoundError(listQ.error)
          ? <QueryError what="this list" message={listQ.error.message} onRetry={() => listQ.refetch()} />
          : <NotFoundState what="list" backHref="/v2/lists" backLabel="All lists" />}
      </Shell>
    );
  }

  const allTicked = rows.length > 0 && rows.every((m) => selected.has(m.memberId));
  const tickAll = () => setSelected(allTicked ? new Set() : new Set(rows.map((m) => m.memberId)));
  const tick = (memberId: number) => setSelected((prev) => { const n = new Set(prev); n.has(memberId) ? n.delete(memberId) : n.add(memberId); return n; });
  const personName = (m: ListMember) => (
    <div className="flex items-center gap-1.5">
      <span className={cn(!phone && "truncate")}>{m.record?.firstName} {m.record?.lastName}</span>
      {liSummaryMap.get(m.recordId) ? <LinkedInUpdateIndicator summary={liSummaryMap.get(m.recordId)} /> : null}
    </div>
  );
  const removeButton = (m: ListMember) => (
    <Button variant="ghost" size="icon-sm" title="Remove from list" aria-label="Remove from list" className="text-muted-foreground hover:text-destructive" onClick={() => removeMut.mutate({ memberId: m.memberId })}><Trash2 className="size-3.5" /></Button>
  );

  return (
    <Shell title={list?.name ?? "List"}>
      <div className="flex flex-col h-full min-h-0">
        {/* header */}
        <div className="relative shrink-0 px-4 pt-2.5 pb-2 border-b border-border bg-card/40">
          <span aria-hidden className="absolute inset-x-0 top-0 h-0.5" style={{ backgroundColor: accent }} />
          <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground mb-0.5">
            <Link href="/v2/lists" className="hover:text-foreground hover:underline">Lists</Link>
            <span>›</span>
            <span className="min-w-0 text-foreground truncate max-w-[240px]">{list?.name ?? "…"}</span>
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            {editingName ? (
              <div className="flex items-center gap-1">
                <Input
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  maxLength={200}
                  autoFocus
                  aria-label="List name"
                  className="h-7 w-56 sm:w-64 text-sm font-semibold"
                  onKeyDown={(e) => { if (e.key === "Enter") saveName(); if (e.key === "Escape") setEditingName(false); }}
                />
                <Button size="icon-sm" variant="ghost" aria-label="Save name" disabled={!nameDraft.trim() || renameMut.isPending} onClick={saveName}>
                  {renameMut.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
                </Button>
                <Button size="icon-sm" variant="ghost" aria-label="Cancel rename" onClick={() => setEditingName(false)}><X className="size-3.5" /></Button>
              </div>
            ) : (
              <>
                <h1 className="min-w-0 text-base font-semibold tracking-tight truncate max-w-[60vw] sm:max-w-[280px]">{list?.name ?? "Loading…"}</h1>
                {list && (
                  <Button size="icon-sm" variant="ghost" aria-label="Rename list" title="Rename list" onClick={() => { setNameDraft(list.name); setEditingName(true); }}>
                    <Pencil className="size-3.5 text-muted-foreground" />
                  </Button>
                )}
              </>
            )}
            {list && (
              <Badge variant="secondary" className="gap-1 text-[10px]">
                {isCompanies ? <Building2 className="size-3" /> : <Users className="size-3" />} {isCompanies ? "Companies" : "People"}
              </Badge>
            )}
            <span className="text-xs text-muted-foreground">{total.toLocaleString()} {total === 1 ? "record" : "records"}</span>
            {list && (products.any || list.productId != null) && (
              <ProductSelect value={productMut.isPending ? productMut.variables.productId ?? null : list.productId ?? null} onChange={(v) => productMut.mutate({ id: list.id, productId: v })}
                none="For any product" label="Which product it is for" className="h-7 w-44 text-xs" />
            )}
            <div className="flex-1" />
            {list && !editingDesc && (
              <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => { setDescDraft(list.description ?? ""); setEditingDesc(true); }}>
                {list.description ? "Edit description" : "Add a description"}
              </Button>
            )}
            {/* A list is a targeting set — it should be one click from
                outreach (seams audit, phase 2). Whole list, People lists only. */}
            {memberProspectIds.length > 0 && (
              <AddToMenu prospectIds={memberProspectIds} label={`Add all ${memberProspectIds.length} to…`} align="end"
                trigger={<Button variant="outline" size="sm" className="h-7 gap-1.5"><Plus className="size-3.5" /> Add all {memberProspectIds.length} to… <ChevronDown className="size-3 opacity-70" /></Button>} />
            )}
            {/* An import does not add to this list, and "Create person" only opened
                People, so neither said what it did (audit 2026-10-20, P55). Import
                says where records go; adding is the one thing this button does. */}
            <Button variant="outline" size="sm" className="h-7 gap-1.5" title={importHint(!!isCompanies)} onClick={() => setLocation("/v2/data-enrichment?tab=import-contacts")}><Upload className="size-3.5" /> Import a CSV</Button>
            <Button size="sm" className="h-7 gap-1.5" style={accentFill(accent)} onClick={() => { setPicked(new Set()); setAddOpen(true); }}>
              <Plus className="size-3.5" /> Add {isCompanies ? "companies" : "people"} to list
            </Button>
            {list && (
              <Button variant="outline" size="sm" className="h-7 gap-1.5 text-destructive" disabled={deleteListMut.isPending} onClick={deleteList}>
                {deleteListMut.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />} Delete list
              </Button>
            )}
          </div>
          {editingDesc ? (
            <div className="mt-1.5 flex items-start gap-1.5">
              <Input aria-label="List description" value={descDraft} onChange={(e) => setDescDraft(e.target.value)} maxLength={1000} autoFocus
                placeholder="What this list is for" className="h-7 max-w-xl text-xs"
                onKeyDown={(e) => { if (e.key === "Enter" && list) descMut.mutate({ id: list.id, description: descDraft.trim() || null }); if (e.key === "Escape") setEditingDesc(false); }} />
              <Button size="icon-sm" variant="ghost" aria-label="Save description" disabled={descMut.isPending || !list} onClick={() => list && descMut.mutate({ id: list.id, description: descDraft.trim() || null })}>
                {descMut.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
              </Button>
              <Button size="icon-sm" variant="ghost" aria-label="Cancel description" onClick={() => setEditingDesc(false)}><X className="size-3.5" /></Button>
            </div>
          ) : list?.description ? (
            <p className="mt-0.5 text-xs text-muted-foreground max-w-3xl">{list.description}</p>
          ) : null}
        </div>

        {/* toolbar */}
        <div className="shrink-0 border-b border-border px-3 py-1.5 flex items-center gap-1.5 flex-wrap bg-card/40 [&_button]:h-7">
          {/* "Default view", "Show filters", "Save as new view" and "View
              options" used to sit here with no onClick and no backing state —
              four buttons that did nothing when clicked. Removed rather than
              left as decoration; the controls that remain all work. */}
          <div className="flex items-center gap-2 px-2.5 h-7 rounded-md border bg-background text-sm min-w-44 flex-1 max-w-xs">
            <Search className="size-4 text-muted-foreground shrink-0" />
            <input aria-label="Search this list" value={search} onChange={(e) => setSearch(e.target.value)} className="bg-transparent outline-none flex-1 min-w-0 text-[13px]" placeholder="Search this list" />
            {search && <button aria-label="Clear search" onClick={() => setSearch("")}><X className="size-3.5 text-muted-foreground" /></button>}
          </div>
          <select aria-label={isCompanies ? "Company owner" : "Owner of the person's company"} value={owner} onChange={(e) => setOwner(e.target.value)}
            title={isCompanies ? "The company's owner" : "The owner of the company each person is filed under"}
            className="h-7 rounded-md border bg-background px-2 text-xs">
            <option value="">Any owner</option>
            {members.map((m) => <option key={m.userId} value={String(m.userId)}>{m.name ?? `User ${m.userId}`}</option>)}
          </select>
          <div className="flex-1" />
          {!isCompanies && (
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              disabled={enriching || total === 0}
              onClick={() => enrichList(id, { enrichAll: true })}
              title="Enrich all eligible people in this list via LinkedIn (Unipile)"
            >
              {enriching ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />} Enrich all
            </Button>
          )}
          <ResearchAiMenu />
          {/* "Create workflow ▾" opened the Workflows page with no menu, and no
              workflow can add to a list (P55). */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" title="Sort"><ArrowUpDown className="size-4" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>Sort by</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={sort} onValueChange={setSort}>
                <DropdownMenuRadioItem value="added">Recently added</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="name">Name (A → Z)</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {!isCompanies && unmatchedContacts > 0 && (
          <div role="status" className="shrink-0 border-b border-amber-300/60 bg-amber-50 dark:bg-amber-950/30 px-3 py-1.5 flex items-center gap-2 text-xs">
            <span className="flex-1 min-w-0">
              {unmatchedContacts} older {unmatchedContacts === 1 ? "entry on this list is a CRM contact" : "entries on this list are CRM contacts"} not matched to People, so {unmatchedContacts === 1 ? "it isn't" : "they aren't"} shown or counted. They stay on the list until matched.
            </span>
            <Button variant="outline" size="sm" className="h-7 shrink-0" disabled={resolveContactsMut.isPending} onClick={() => resolveContactsMut.mutate({ listId: id })}>
              {resolveContactsMut.isPending ? <Loader2 className="size-3.5 animate-spin" /> : null} Match to People
            </Button>
          </div>
        )}

        {/* body */}
        <div className="flex-1 min-h-0 overflow-auto">
          {membersQ.isLoading ? (
            <div className="p-3 space-y-2">{Array.from({ length: 6 }).map((_, i) => <div key={i} className="h-11 rounded bg-muted/50 animate-pulse" />)}</div>
          ) : total === 0 && !query && !owner ? (
            <EmptyState isCompanies={!!isCompanies} onFind={() => { setPicked(new Set()); setAddOpen(true); }} onImport={() => setLocation("/v2/data-enrichment?tab=import-contacts")} />
          ) : rows.length === 0 ? (
            <div className="text-center py-16 px-4">
              <p className="text-sm text-muted-foreground">{query ? `No records match “${query}”${owner ? " for this owner" : ""}.` : "No records on this list for this owner."}</p>
              <Button variant="outline" size="sm" className="mt-3" onClick={() => { setSearch(""); setOwner(""); }}>Clear filters</Button>
            </div>
          ) : (
            <>
            {selected.size > 0 && (
              <div className="sticky top-0 z-20 flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border bg-card px-3 py-1.5 text-xs" data-ticked-bar>
                <span className="font-medium">{selected.size} selected</span>
                <Button size="sm" variant="ghost" className="h-7" onClick={() => setSelected(new Set())}>Clear</Button>
                {!isCompanies && (
                  <AddToMenu
                    prospectIds={rows.filter((m) => selected.has(m.memberId) && m.recordType === "prospect").map((m) => m.recordId)}
                    label={`Add ${selected.size} to…`}
                    trigger={<Button size="sm" variant="outline" className="h-7 gap-1.5"><Plus className="size-3.5" /> Add {selected.size} to… <ChevronDown className="size-3 opacity-70" /></Button>}
                  />
                )}
                <Button size="sm" variant="outline" className="h-7 gap-1.5 text-destructive" disabled={removeManyMut.isPending}
                  onClick={() => confirmAction({ title: `Remove ${selected.size} from this list?`, description: "Only the list changes; nobody is deleted.", count: { n: selected.size, one: "member" }, consequence: { kind: "reversible", undo: "add them to the list again" }, confirmLabel: "Remove" }, () => removeManyMut.mutate({ listId: id, memberIds: Array.from(selected) }))}>
                  {removeManyMut.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />} Remove {selected.size} from list
                </Button>
              </div>
            )}
            {phone ? (
              <RecordCards label={isCompanies ? "Companies on this list" : "People on this list"} rows={rows} rowKey={(m) => m.memberId}
                onOpen={(m) => setLocation(memberHref(m))} selected={(m) => selected.has(m.memberId)}
                checked={(m) => selected.has(m.memberId)} onCheck={(m) => tick(m.memberId)}
                allChecked={allTicked} onCheckAll={tickAll}
                primary={(m) => (
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">{isCompanies ? m.record?.name : personName(m)}</div>
                    <span className="-my-1 shrink-0" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>{removeButton(m)}</span>
                  </div>
                )}
                fields={isCompanies ? [
                  { key: "domain", label: "Website", render: (m) => m.record?.domain },
                  { key: "industry", label: "Industry", render: (m) => m.record?.industry },
                  { key: "location", label: "Location", render: (m) => m.record?.region },
                  { key: "arr", label: "ARR", render: (m) => (toNum(m.record?.arr) ? fmtMoney(toNum(m.record?.arr)) : null) },
                ] : [
                  { key: "title", label: "Title", render: (m) => m.record?.title },
                  { key: "company", label: "Company", render: (m) => m.record?.company },
                  { key: "email", label: "Email", render: (m) => m.record?.email },
                  { key: "location", label: "Location", render: (m) => placeOf(m) },
                ]} />
            ) : (
            <table className="w-full text-sm">
              <thead className="sticky top-0 z-10 bg-card border-b border-border">
                <tr className="text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                  <th className="w-8 px-3 py-1.5">
                    <Checkbox aria-label="Select every member on this page" className="size-3.5"
                      checked={allTicked}
                      onCheckedChange={tickAll} />
                  </th>
                  {isCompanies ? (
                    <>
                      <th className="px-3 py-1.5 font-medium">Company</th>
                      <th className="px-2 py-1.5 font-medium">Industry</th>
                      <th className="px-2 py-1.5 font-medium">Location</th>
                      <th className="px-2 py-1.5 font-medium text-right">ARR</th>
                    </>
                  ) : (
                    <>
                      <th className="px-3 py-1.5 font-medium">Name</th>
                      <th className="px-2 py-1.5 font-medium">Title</th>
                      <th className="px-2 py-1.5 font-medium">Company</th>
                      <th className="px-2 py-1.5 font-medium">Email</th>
                      <th className="px-2 py-1.5 font-medium">Location</th>
                    </>
                  )}
                  <th className={cn(PINNED_ACTIONS, "w-10 bg-card px-2 py-1.5")}><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((m) => {
                  const r = m.record ?? {};
                  return (
                    <tr key={m.memberId} className={cn("border-b border-border/60 group/row hover:bg-muted/40 cursor-pointer", selected.has(m.memberId) && "bg-muted/40")}
                      {...pressable(() => setLocation(memberHref(m)), { row: true })}>
                      <td className="w-8 px-3 py-1.5" onClick={(e) => e.stopPropagation()}>
                        <Checkbox aria-label={`Select ${isCompanies ? r.name ?? "company" : `${r.firstName ?? ""} ${r.lastName ?? ""}`.trim() || "person"}`} className="size-3.5"
                          checked={selected.has(m.memberId)}
                          onCheckedChange={() => tick(m.memberId)} />
                      </td>
                      {isCompanies ? (
                        <>
                          <td className="px-3 py-1.5">
                            <div className="font-medium truncate max-w-[200px]">{r.name}</div>
                            {r.domain && <div className="text-[11px] text-muted-foreground truncate max-w-[200px]">{r.domain}</div>}
                          </td>
                          <td className="px-2 py-1.5 text-xs">{r.industry ?? "—"}</td>
                          <td className="px-2 py-1.5 text-xs text-muted-foreground">{r.region ?? "—"}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{toNum(r.arr) ? fmtMoney(toNum(r.arr)) : <span className="text-muted-foreground">—</span>}</td>
                        </>
                      ) : (
                        <>
                          <td className="px-3 py-1.5 font-medium">
                            {personName(m)}
                          </td>
                          <td className="px-2 py-1.5"><div className="max-w-[160px] truncate" title={r.title ?? undefined}>{r.title ?? "—"}</div></td>
                          <td className="px-2 py-1.5"><div className="max-w-[150px] truncate" title={r.company ?? undefined}>{r.company ?? "—"}</div></td>
                          <td className="px-2 py-1.5">{r.email ? <span className="text-xs inline-flex items-center gap-1"><Mail className="size-3 text-muted-foreground" /> <EmailAddress email={r.email} name={`${r.firstName ?? ""} ${r.lastName ?? ""}`.trim()} className="truncate max-w-[180px] hover:underline" /></span> : <span className="text-xs text-muted-foreground">—</span>}</td>
                          <td className="px-2 py-1.5 text-xs text-muted-foreground"><div className="max-w-[140px] truncate">{placeOf(m) || "—"}</div></td>
                        </>
                      )}
                      <td className={cn(PINNED_ACTIONS, "bg-background group-hover/row:bg-muted px-2 py-1.5")} onClick={(e) => e.stopPropagation()}>
                        {removeButton(m)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            )}
            </>
          )}
        </div>
        {pages > 1 && (
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-2 text-xs text-muted-foreground">
            <span>{(page - 1) * PAGE_SIZE + 1}–{(page - 1) * PAGE_SIZE + rows.length} of {total.toLocaleString()}</span>
            <div className="flex items-center gap-1">
              <Button size="sm" variant="outline" className="h-7" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
              <span className="px-2">Page {page} of {pages}</span>
              <Button size="sm" variant="outline" className="h-7" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>Next</Button>
            </div>
          </div>
        )}
      </div>

      {addOpen && (
        <AddRecordsDialog
          open={addOpen}
          onClose={() => setAddOpen(false)}
          isCompanies={!!isCompanies}
          accent={accent}
          picked={picked}
          setPicked={setPicked}
          adding={addMut.isPending}
          onAdd={(recordIds) => addMut.mutate({ listId: id, recordType: isCompanies ? "account" : "prospect", recordIds })}
          listId={id}
        />
      )}
    </Shell>
  );
}

const PAGE_SIZE = 100;

/** Where an import's records go, which is not this list (P55). */
function importHint(isCompanies: boolean) {
  return `Imported records go to ${isCompanies ? "Companies" : "People"}, not to this list. Add them here afterwards with Add ${isCompanies ? "companies" : "people"} to list.`;
}

function EmptyState({ isCompanies, onFind, onImport }: { isCompanies: boolean; onFind: () => void; onImport: () => void }) {
  // "Import by CSV" promised records "into this list" and "Create workflow" to
  // add them automatically; neither flow knows about lists (P55).
  const cards = [
    { icon: isCompanies ? Building2 : Users, title: `Find ${isCompanies ? "companies" : "people"}`, body: `Search for ${isCompanies ? "accounts" : "prospects"} to add to this list`, onClick: onFind },
    { icon: Upload, title: "Import a CSV", body: importHint(isCompanies), onClick: onImport },
  ];
  return (
    <div className="max-w-2xl mx-auto text-center py-16 px-4">
      <h3 className="text-sm font-semibold">No records</h3>
      <p className="text-sm text-muted-foreground mt-1">No saved {isCompanies ? "companies" : "people"} yet! Add records to this list to get started.</p>
      <div className="mt-5 grid sm:grid-cols-2 gap-3 text-left">
        {cards.map((c) => {
          const Icon = c.icon;
          return (
            <button key={c.title} onClick={c.onClick} className="rounded-xl border bg-card p-4 hover:bg-muted/40 hover:shadow-sm transition-all text-left">
              <div className="size-8 rounded-lg bg-secondary flex items-center justify-center mb-2"><Icon className="size-4 text-muted-foreground" /></div>
              <div className="text-[13px] font-medium">{c.title}</div>
              <div className="text-[11px] text-muted-foreground mt-0.5">{c.body}</div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ── Add-records mini-lookup modal (exported for server/recordListsTruth.test.ts) ── */
export function AddRecordsDialog({
  open, onClose, isCompanies, accent, picked, setPicked, adding, onAdd, listId,
}: {
  open: boolean;
  onClose: () => void;
  isCompanies: boolean;
  accent: string;
  picked: Set<number>;
  setPicked: (s: Set<number>) => void;
  adding: boolean;
  onAdd: (ids: number[]) => void;
  /** The list being added to, so records already on it are marked (U31). */
  listId?: number;
}) {
  const [q, setQ] = useState("");
  // People are searched ON THE SERVER, a page at a time (audit 2026-10-20,
  // P18). This fetched the first 100 and filtered them in the browser, so
  // anyone past the hundredth was unfindable however exactly you typed them.
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  useEffect(() => { const t = setTimeout(() => { setSearch(q.trim()); setPage(1); }, 250); return () => clearTimeout(t); }, [q]);
  const PER_PAGE = 100;
  const prospectsQ = trpc.prospects.list.useQuery(
    { page, perPage: PER_PAGE, search: search || undefined },
    { enabled: open && !isCompanies },
  );
  const peopleTotal = Number((prospectsQ.data as any)?.total ?? 0);
  const peoplePages = Math.max(1, Math.ceil(peopleTotal / PER_PAGE));
  // Companies are searched on the server too, 100 at a time (X4.1): this
  // loaded every account in the workspace to filter in the browser.
  const accountsQ = trpc.accounts.list.useQuery({ search: search || undefined, limit: 100 }, { enabled: open && isCompanies });

  const [, setLocation] = useLocation();
  const all: { id: number; primary: string; secondary?: string }[] = useMemo(() => {
    if (isCompanies) {
      // An archived company was offered here and then shown on the list (audit 2026-10-20, P50).
      return ((accountsQ.data ?? []) as any[]).filter((a) => a.archivedAt == null)
        .map((a) => ({ id: a.id, primary: a.name, secondary: [a.industry, a.region].filter(Boolean).join(" · ") || a.domain || "" }));
    }
    return (((prospectsQ.data as any)?.data ?? []) as any[]).map((p) => ({ id: p.id, primary: `${p.firstName} ${p.lastName}`.trim(), secondary: [p.title, p.company].filter(Boolean).join(" · ") }));
  }, [isCompanies, accountsQ.data, prospectsQ.data]);

  const loading = isCompanies ? accountsQ.isLoading : prospectsQ.isLoading;
  // Both kinds come back matching the search from the server.
  const filtered = all;
  // Records already on this list are marked, not offered again (audit
  // 2026-10-20, U31): they were checkable and then "already on it" on Add.
  const visibleIds = useMemo(() => filtered.map((r) => r.id).slice(0, 200), [filtered]);
  const membershipQ = trpc.recordLists.membership.useQuery(
    { id: listId ?? 0, recordIds: visibleIds },
    { enabled: open && listId != null && visibleIds.length > 0 },
  );
  const onList = useMemo(() => new Set((membershipQ.data ?? []) as number[]), [membershipQ.data]);

  const toggle = (id: number) => { if (onList.has(id)) return; const n = new Set(picked); n.has(id) ? n.delete(id) : n.add(id); setPicked(n); };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {isCompanies ? <Building2 className="size-4" style={{ color: accent }} /> : <Users className="size-4" style={{ color: accent }} />}
            Find {isCompanies ? "companies" : "people"} to add
          </DialogTitle>
        </DialogHeader>
        <div className="flex items-center gap-2 px-2.5 h-9 rounded-md border bg-background">
          <Search className="size-4 text-muted-foreground shrink-0" />
          <input aria-label={`Search ${isCompanies ? "companies" : "people"}`} value={q} onChange={(e) => setQ(e.target.value)} autoFocus placeholder={`Search ${isCompanies ? "companies" : "people"}…`} className="bg-transparent outline-none flex-1 text-sm" />
        </div>
        <div className="h-80 overflow-y-auto -mx-1 px-1 rounded-md border">
          {loading ? (
            <div className="flex items-center justify-center h-full text-muted-foreground gap-2"><Loader2 className="size-4 animate-spin" /> Loading…</div>
          ) : filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-center px-4">
              <Sparkles className="size-6 text-muted-foreground opacity-50 mb-2" />
              <p className="text-sm text-muted-foreground">{search ? `No ${isCompanies ? "company" : "one"} matches "${search}".` : all.length === 0 ? `No ${isCompanies ? "companies" : "people"} in this workspace yet.` : "Start your search by typing above."}</p>
              {/* In-app navigation: this set window.location and reloaded the whole app (P139). */}
              {all.length === 0 && !search && <Button variant="outline" size="sm" className="mt-3" onClick={() => setLocation(isCompanies ? "/v2/companies" : "/v2/people")}>Go find some</Button>}
            </div>
          ) : (
            filtered.map((r) => {
              const already = onList.has(r.id);
              return (
                <label key={r.id} className={cn("flex items-center gap-2.5 px-2 py-2 border-b border-border/60 last:border-0", already ? "opacity-70" : "cursor-pointer hover:bg-muted/40")}>
                  <Checkbox checked={already || picked.has(r.id)} disabled={already} onCheckedChange={() => toggle(r.id)} className="size-4" aria-label={already ? `${r.primary} is already on this list` : `Pick ${r.primary}`} />
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium truncate">{r.primary}</div>
                    {r.secondary && <div className="text-[11px] text-muted-foreground truncate">{r.secondary}</div>}
                  </div>
                  {already && <Badge variant="secondary" className="shrink-0 text-[10px]">On this list</Badge>}
                </label>
              );
            })
          )}
        </div>
        <DialogFooter className="items-center">
          <span className="text-xs text-muted-foreground mr-auto">{picked.size} selected</span>
          {isCompanies && ((accountsQ.data ?? []) as unknown[]).length >= 100 && <span className="text-xs text-muted-foreground">The first 100 shown; search to find others</span>}
          {!isCompanies && peoplePages > 1 && (
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Button variant="outline" size="sm" className="h-7 px-2" disabled={page <= 1 || prospectsQ.isFetching} onClick={() => setPage((p) => Math.max(1, p - 1))}>Prev</Button>
              Page {page} of {peoplePages} · {peopleTotal.toLocaleString()} people
              <Button variant="outline" size="sm" className="h-7 px-2" disabled={page >= peoplePages || prospectsQ.isFetching} onClick={() => setPage((p) => Math.min(peoplePages, p + 1))}>Next</Button>
            </span>
          )}
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={picked.size === 0 || adding} style={accentFill(accent)} onClick={() => onAdd([...picked])}>
            {adding ? <Loader2 className="size-4 animate-spin mr-1.5" /> : null} Add to list
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
