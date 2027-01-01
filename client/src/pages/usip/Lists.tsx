/**
 * Lists — the CRM → "Lists" index (/v2/lists).
 *
 * Apollo's "My lists": search/sort toolbar + collapsible People and Companies
 * groups, each showing saved lists with member counts, plus a "Create a list"
 * dialog (object picker + name). Backed by the static `recordLists` router
 * (record_lists / record_list_members) — People lists hold prospects, Companies
 * lists hold accounts. Clicking a list opens its detail at /v2/lists/:id.
 */
import { accentText, accentFill } from "@/lib/accentFill";
import { useMemo, useRef, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { QueryError, Shell, useAccentColor } from "@/components/usip/Shell";
import { ListPageHeader } from "@/components/usip/ListKit";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { confirmAction } from "@/components/usip/Common";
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
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";
import {
  ListChecks,
  Plus,
  Search,
  ArrowUpDown,
  Settings2,
  SlidersHorizontal,
  ChevronDown,
  ChevronUp,
  Users,
  Building2,
  MoreHorizontal,
  Trash2,
  ExternalLink,
  Pencil,
  X,
  Loader2,
} from "lucide-react";
import { pressable } from "@/lib/pressable";
import { createSingleFlight } from "@/lib/singleFlight";
import { useAuth } from "@/_core/hooks/useAuth";
import { invalidateListReads } from "@/lib/entityCache";
import { ProductField, ProductMark } from "@/components/usip/ProductSelect";
import { ProductSwitchHere } from "@/components/usip/ProductSwitch";
import { useProductView } from "@/hooks/useProductView";

type RecordList = {
  id: number;
  name: string;
  description?: string | null;
  entityType: string; // people | companies
  memberCount?: number;
  createdByUserId?: number | null;
  productId?: number | null;
  updatedAt?: string | Date | null;
  createdAt?: string | Date | null;
};

function fmtWhen(d?: string | Date | null): string {
  if (!d) return "—";
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return "—";
  const diff = Date.now() - date.getTime();
  const day = 864e5;
  if (diff < day) return "Today";
  if (diff < 2 * day) return "Yesterday";
  if (diff < 7 * day) return `${Math.floor(diff / day)}d ago`;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/**
 * The confirm for deleting lists: one from its row's menu, several from the
 * selection bar (owner ask 2026-11-13). The lists go for good; the people and
 * companies on them do not.
 */
export function confirmDeleteLists(lists: Array<Pick<RecordList, "id" | "name">>, onAccept: (ids: number[]) => void) {
  if (lists.length === 0) return;
  const one = lists.length === 1;
  confirmAction({
    title: one ? `Delete list "${lists[0].name}"?` : `Delete ${lists.length.toLocaleString()} lists?`,
    description: one
      ? "Only the list goes: the people and companies on it stay in your workspace."
      : "Only the lists go: the people and companies on them stay in your workspace.",
    ...(one ? {} : { count: { n: lists.length, one: "list" } }),
    consequence: { kind: "permanent" },
    confirmLabel: "Delete",
  }, () => onAccept(lists.map((l) => l.id)));
}

/** Shown while lists are picked: how many, pick all shown, clear, delete them. */
export function SelectionBar({ selected, shown, deleting, onSelectAll, onClear, onDelete }: { selected: number; shown: number; deleting: boolean; onSelectAll: () => void; onClear: () => void; onDelete: () => void }) {
  if (selected === 0) return null;
  return (
    <div className="shrink-0 border-b border-border px-4 py-1.5 flex flex-wrap items-center gap-2 bg-muted/40 text-xs">
      <span className="font-medium tabular-nums">{selected.toLocaleString()} selected</span>
      {selected < shown && <Button size="sm" variant="ghost" className="h-7" onClick={onSelectAll}>Select all {shown.toLocaleString()}</Button>}
      <Button size="sm" variant="ghost" className="h-7" onClick={onClear}>Clear</Button>
      <div className="flex-1" />
      <Button size="sm" variant="outline" className="h-7 gap-1.5 text-destructive" disabled={deleting} onClick={onDelete}>
        {deleting ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />} Delete {selected.toLocaleString()} {selected === 1 ? "list" : "lists"}
      </Button>
    </div>
  );
}

function ListRow({ l, accent, selected, onSelect, onOpen, onRename, onDelete }: { l: RecordList; accent: string; selected: boolean; onSelect: () => void; onOpen: () => void; onRename: () => void; onDelete: () => void }) {
  const Icon = l.entityType === "companies" ? Building2 : ListChecks;
  return (
    <div className={cn("group/row flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-1 px-3 py-2.5 border-b border-border/60 last:border-0 hover:bg-muted/40 cursor-pointer", selected && "bg-muted/40")} {...pressable(onOpen)}>
      {/* Pick lists to delete together (owner ask 2026-11-13). */}
      <div className="shrink-0 flex" onClick={(e) => e.stopPropagation()}>
        <Checkbox aria-label={`Select ${l.name}`} checked={selected} onCheckedChange={onSelect} />
      </div>
      <span className="shrink-0 size-8 rounded-lg flex items-center justify-center" style={{ backgroundColor: `${accent}1f`, color: accent }}>
        <Icon className="size-4" />
      </span>
      <div className="min-w-44 flex-1">
        <div className="text-[13px] font-medium truncate">{l.name}</div>
        {l.description ? <div className="text-[11px] text-muted-foreground truncate">{l.description}</div> : null}
        <ProductMark id={l.productId} verb="For" />
      </div>
      {/* On a phone these go under the name; beside it they left the name 1 px. */}
      <div className="flex w-full shrink-0 items-center gap-3 pl-[4.5rem] sm:w-auto sm:pl-0">
      <div className="shrink-0 text-xs text-muted-foreground tabular-nums sm:w-20 sm:text-right">{(l.memberCount ?? 0).toLocaleString()} {(l.memberCount ?? 0) === 1 ? "record" : "records"}</div>
      <div className="shrink-0 text-xs text-muted-foreground sm:w-24 sm:text-right">{fmtWhen(l.updatedAt ?? l.createdAt)}</div>
      <div className="ml-auto sm:ml-0" onClick={(e) => e.stopPropagation()}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            {/* Always shown (owner ask 2026-11-13): hidden until hovered, the
                way to delete a list could not be found, and a phone has no hover. */}
            <Button aria-label={`Actions for ${l.name}`} title="Edit or delete" variant="ghost" size="icon-sm" className="text-muted-foreground hover:text-foreground"><MoreHorizontal className="size-4" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={onOpen}><ExternalLink className="size-4 mr-2" /> Open list</DropdownMenuItem>
            <DropdownMenuItem onClick={onRename}><Pencil className="size-4 mr-2" /> Edit</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={onDelete} className="text-destructive focus:text-destructive"><Trash2 className="size-4 mr-2" /> Delete list</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      </div>
    </div>
  );
}

function Section({ title, icon: Icon, count, accent, open, onToggle, children }: { title: string; icon: any; count: number; accent: string; open: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border bg-card shadow-sm overflow-hidden">
      <button type="button" onClick={onToggle} className="w-full flex items-center gap-2 px-3 py-2.5 hover:bg-muted/40 transition-colors">
        <Icon className="size-4" style={{ color: accent }} />
        <span className="text-sm font-semibold">{title}</span>
        <span className="text-[11px] font-medium tabular-nums px-1.5 py-0.5 rounded-full" style={{ backgroundColor: `${accent}1f`, color: accentText(accent) }}>{count}</span>
        <div className="flex-1" />
        {open ? <ChevronUp className="size-4 text-muted-foreground" /> : <ChevronDown className="size-4 text-muted-foreground" />}
      </button>
      {open && <div className="border-t border-border/60">{children}</div>}
    </div>
  );
}

function SectionEmpty({ object, hasQuery, onReset, onCreate }: { object: string; hasQuery: boolean; onReset: () => void; onCreate: () => void }) {
  const kind = object === "Companies" ? "company" : object.toLowerCase();
  return (
    <div className="text-center py-12 px-4">
      <div className="mx-auto size-11 rounded-full bg-secondary flex items-center justify-center mb-2">
        <Search className="size-5 text-muted-foreground" />
      </div>
      <div className="text-sm font-medium">{hasQuery ? "No lists match your criteria" : `No ${kind} lists yet`}</div>
      <p className="text-xs text-muted-foreground mt-1">{hasQuery ? "Try another search, or show every list." : `Create a ${kind} list to start saving records.`}</p>
      {hasQuery ? (
        <Button variant="outline" size="sm" className="mt-3" onClick={onReset}>Show every list</Button>
      ) : (
        <Button variant="outline" size="sm" className="mt-3" onClick={onCreate}><Plus className="size-3.5 mr-1.5" /> Create a list</Button>
      )}
    </div>
  );
}

export default function Lists() {
  const [, setLocation] = useLocation();
  const accent = useAccentColor();
  const utils = trpc.useUtils();

  // One product's lists, or all (owner, 2027-01-01).
  const view = useProductView();
  const { data, isLoading, error, refetch } = trpc.recordLists.list.useQuery();
  const lists = (data ?? []) as RecordList[];

  const createMut = trpc.recordLists.create.useMutation({
    onSuccess: (res: any) => { invalidateListReads(utils); setCreateOpen(false); setNewName(""); setNewDescription(""); if (res?.id) setLocation(`/v2/lists/${res.id}`); },
    onError: (e) => toast.error(e.message),
  });
  // Who made each list (audit 2026-10-20, U31): "Anyone", "Me" or a teammate.
  const { user } = useAuth();
  const { data: team } = trpc.team.list.useQuery();
  const teamMembers = ((team ?? []) as Array<{ userId: number; name: string | null }>);
  const [owner, setOwner] = useState<string>("");
  // A failed delete refreshes too: the usual cause is a list a teammate deleted first.
  const deleteMut = trpc.recordLists.delete.useMutation({
    onSuccess: () => { invalidateListReads(utils); toast.success("List deleted"); },
    onError: (e) => { invalidateListReads(utils); toast.error(e.message); },
  });
  // Delete several at once (owner ask 2026-11-13).
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const toggleSelected = (id: number) => setSelected((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const deleteManyMut = trpc.recordLists.deleteMany.useMutation({
    onSuccess: (res) => {
      invalidateListReads(utils);
      setSelected(new Set());
      toast.success(`Deleted ${res.deleted.toLocaleString()} ${res.deleted === 1 ? "list" : "lists"}`);
    },
    onError: (e) => { invalidateListReads(utils); toast.error(e.message); },
  });
  // Rename (owner ask 2026-10-06: there was no way to rename a list).
  const [renaming, setRenaming] = useState<RecordList | null>(null);
  const [renameTo, setRenameTo] = useState("");
  const renameMut = trpc.recordLists.update.useMutation({
    onSuccess: () => { invalidateListReads(utils); setRenaming(null); toast.success("List saved"); },
    onError: (e) => toast.error(e.message),
  });
  // Rename edits the description too (U31): it was shown and never enterable.
  const [renameDescription, setRenameDescription] = useState("");
  const [renameProduct, setRenameProduct] = useState<number | null>(null);
  const openRename = (l: RecordList) => { setRenaming(l); setRenameTo(l.name); setRenameDescription(l.description ?? ""); setRenameProduct(l.productId ?? null); };
  const rename = () => {
    if (!renaming || !renameTo.trim()) return;
    const description = renameDescription.trim() || null;
    if (renameTo.trim() === renaming.name && description === (renaming.description ?? null) && renameProduct === (renaming.productId ?? null)) { setRenaming(null); return; }
    renameMut.mutate({ id: renaming.id, name: renameTo.trim(), description, productId: renameProduct });
  };

  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("modified");
  // ?type=people|companies (the Saved People / Saved Companies fold, phase 4)
  // opens just that section so a redirected bookmark lands where it pointed.
  const typeParam = new URLSearchParams(useSearch()).get("type");
  const [openSections, setOpenSections] = useState<Set<string>>(
    new Set(typeParam === "people" ? ["People"] : typeParam === "companies" ? ["Companies"] : ["People", "Companies"]),
  );
  const [createOpen, setCreateOpen] = useState(false);
  const [newObject, setNewObject] = useState<"People" | "Companies">("People");
  const [newName, setNewName] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newProduct, setNewProduct] = useState<number | null>(null);

  const toggleSection = (k: string) => setOpenSections((p) => { const n = new Set(p); n.has(k) ? n.delete(k) : n.add(k); return n; });

  const ownerMatches = (l: RecordList) => !owner || l.createdByUserId === (owner === "me" ? user?.id : Number(owner));
  const sortAndFilter = (entityType: string) => {
    const q = search.trim().toLowerCase();
    const subset = lists.filter((l) => l.entityType === entityType && ownerMatches(l)
      && (view.productId == null || l.productId === view.productId)
      && (!q || l.name.toLowerCase().includes(q) || (l.description ?? "").toLowerCase().includes(q)));
    const cmp: Record<string, (a: RecordList, b: RecordList) => number> = {
      modified: (a, b) => new Date(b.updatedAt ?? 0).getTime() - new Date(a.updatedAt ?? 0).getTime(),
      name: (a, b) => a.name.localeCompare(b.name),
      records: (a, b) => (b.memberCount ?? 0) - (a.memberCount ?? 0),
    };
    return [...subset].sort(cmp[sort] ?? cmp.modified);
  };

  const peopleLists = useMemo(() => sortAndFilter("people"), [lists, search, sort, owner, user?.id, view.productId]);
  const companyLists = useMemo(() => sortAndFilter("companies"), [lists, search, sort, owner, user?.id, view.productId]);
  // "Made by" and the product hid lists too, and an empty section then said there were none yet.
  const narrowed = (type: "people" | "companies") => (!!search || !!owner || view.productId != null) && !!lists?.some((l) => l.entityType === type);
  const showAll = () => { setSearch(""); setOwner(""); if (view.productId != null) view.set(null); };

  const openCreate = (object: "People" | "Companies") => { setNewObject(object); setNewName(""); setNewDescription(""); setNewProduct(view.startOn); setCreateOpen(true); };
  // Enter twice made two lists: only the button was disabled while one was
  // being made, and isPending lags the keypress (audit 2026-10-20, P135).
  const createOnce = useRef(createSingleFlight()).current;
  const create = () => {
    if (!newName.trim()) return;
    createOnce((done) => createMut.mutate(
      { name: newName.trim(), entityType: newObject === "People" ? "people" : "companies", description: newDescription.trim() || undefined, productId: newProduct },
      { onSettled: done },
    ));
  };
  const del = (l: RecordList) => confirmDeleteLists([l], ([id]) => deleteMut.mutate({ id }));
  // Only lists on screen are deleted: a pick hidden by a later search stays put.
  const shownLists = [...(openSections.has("People") ? peopleLists : []), ...(openSections.has("Companies") ? companyLists : [])];
  const selectedLists = shownLists.filter((l) => selected.has(l.id));

  return (
    <Shell title="Lists">
      <div data-tour-id="lists-panel" className="flex flex-col h-full min-h-0">
        <ListPageHeader icon={ListChecks} title="Lists" accent={accent}>
          <Button size="sm" className="h-7 gap-1.5" style={accentFill(accent)} onClick={() => openCreate("People")}>
            <Plus className="size-3.5" /> Create a list
          </Button>
        </ListPageHeader>

        <div className="shrink-0 border-b border-border px-3 py-1.5 flex items-center gap-1.5 flex-wrap bg-card/40 [&_button]:h-7">
          {/* "Show filters" and "View settings" sat here with no onClick and
              no panel behind either — removed rather than left as decoration.
              Search and Sort below both work. */}
          <div className="flex items-center gap-2 px-2.5 h-7 rounded-md border bg-background text-sm min-w-44 flex-1 max-w-xs">
            <Search className="size-4 text-muted-foreground shrink-0" />
            <input aria-label="Search lists" value={search} onChange={(e) => setSearch(e.target.value)} className="bg-transparent outline-none flex-1 min-w-0 text-[13px]" placeholder="Search lists" />
            {search && <button type="button" aria-label="Clear search" onClick={() => setSearch("")}><X className="size-3.5 text-muted-foreground" /></button>}
          </div>
          <select aria-label="Made by" value={owner} onChange={(e) => setOwner(e.target.value)} className="h-7 rounded-md border bg-background px-2 text-xs">
            <option value="">Made by anyone</option>
            <option value="me">Made by me</option>
            {teamMembers.filter((m) => m.userId !== user?.id).map((m) => <option key={m.userId} value={String(m.userId)}>Made by {m.name ?? `User ${m.userId}`}</option>)}
          </select>
          <div className="flex-1" />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className="gap-1.5"><ArrowUpDown className="size-4" /> {sort === "name" ? "Name" : sort === "records" ? "Records" : "Last modified"}</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>Sort by</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={sort} onValueChange={setSort}>
                <DropdownMenuRadioItem value="modified">Last modified</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="name">Name (A → Z)</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="records">Records (most first)</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <SelectionBar
          selected={selectedLists.length}
          shown={shownLists.length}
          deleting={deleteManyMut.isPending}
          onSelectAll={() => setSelected(new Set(shownLists.map((l) => l.id)))}
          onClear={() => setSelected(new Set())}
          onDelete={() => confirmDeleteLists(selectedLists, (ids) => deleteManyMut.mutate({ ids }))}
        />

        <div className="flex-1 min-h-0 overflow-auto p-4 md:p-6 space-y-4">
          <ProductSwitchHere />
          <Section title="People" icon={Users} count={peopleLists.length} accent={accent} open={openSections.has("People")} onToggle={() => toggleSection("People")}>
            {isLoading ? (
              <div className="p-3 space-y-2">{Array.from({ length: 3 }).map((_, i) => <div key={i} className="h-12 rounded bg-muted/50 animate-pulse" />)}</div>
            ) : error && !data ? (
              <QueryError compact what="lists" message={error.message} onRetry={() => refetch()} />
            ) : peopleLists.length === 0 ? (
              <SectionEmpty object="People" hasQuery={narrowed("people")} onReset={showAll} onCreate={() => openCreate("People")} />
            ) : (
              peopleLists.map((l) => <ListRow key={l.id} l={l} accent={accent} selected={selected.has(l.id)} onSelect={() => toggleSelected(l.id)} onOpen={() => setLocation(`/v2/lists/${l.id}`)} onRename={() => openRename(l)} onDelete={() => del(l)} />)
            )}
          </Section>

          <Section title="Companies" icon={Building2} count={companyLists.length} accent={accent} open={openSections.has("Companies")} onToggle={() => toggleSection("Companies")}>
            {isLoading ? (
              <div className="p-3 space-y-2">{Array.from({ length: 2 }).map((_, i) => <div key={i} className="h-12 rounded bg-muted/50 animate-pulse" />)}</div>
            ) : error && !data ? (
              <QueryError compact what="lists" message={error.message} onRetry={() => refetch()} />
            ) : companyLists.length === 0 ? (
              <SectionEmpty object="Companies" hasQuery={narrowed("companies")} onReset={showAll} onCreate={() => openCreate("Companies")} />
            ) : (
              companyLists.map((l) => <ListRow key={l.id} l={l} accent={accent} selected={selected.has(l.id)} onSelect={() => toggleSelected(l.id)} onOpen={() => setLocation(`/v2/lists/${l.id}`)} onRename={() => openRename(l)} onDelete={() => del(l)} />)
            )}
          </Section>
        </div>
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>New list</DialogTitle></DialogHeader>
          <div className="space-y-4 py-1">
            <div>
              <div className="text-[13px] font-medium mb-1.5">Select an object</div>
              <div className="grid grid-cols-2 gap-2">
                {([
                  { v: "People", icon: Users, hint: "Save prospects & people" },
                  { v: "Companies", icon: Building2, hint: "Save accounts" },
                ] as const).map((o) => {
                  const Icon = o.icon;
                  const active = newObject === o.v;
                  return (
                    <button
                      key={o.v}
                      type="button"
                      onClick={() => setNewObject(o.v)}
                      className={cn("rounded-lg border p-3 text-center transition-colors hover:bg-muted", active && "ring-2")}
                      style={active ? { borderColor: accent, ["--tw-ring-color" as any]: `${accent}66`, backgroundColor: `${accent}0f` } : undefined}
                    >
                      <Icon className="size-5 mx-auto mb-1" style={{ color: active ? accent : undefined }} />
                      <div className="text-[13px] font-medium">{o.v}</div>
                      <div className="text-[10px] text-muted-foreground">{o.hint}</div>
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <div className="text-[13px] font-medium mb-1.5">List name</div>
              <Input aria-label="List name" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Name this list" autoFocus onKeyDown={(e) => { if (e.key === "Enter") create(); }} />
            </div>
            <div>
              <div className="text-[13px] font-medium mb-1.5">Description <span className="font-normal text-muted-foreground">(optional)</span></div>
              <Input aria-label="List description" value={newDescription} onChange={(e) => setNewDescription(e.target.value)} maxLength={1000} placeholder="What this list is for" />
            </div>
            <ProductField id="new-list-product" value={newProduct} onChange={setNewProduct} label="Which product it is for" none="Any of them">The switch at the top of this page shows one product's lists.</ProductField>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button onClick={create} disabled={!newName.trim() || createMut.isPending} style={accentFill(accent)}>
              {createMut.isPending ? "Creating…" : "Create"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!renaming} onOpenChange={(o) => { if (!o) setRenaming(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>Edit list</DialogTitle></DialogHeader>
          <div className="py-1 space-y-3">
            <div>
              <div className="text-[13px] font-medium mb-1.5">List name</div>
              <Input aria-label="List name" value={renameTo} onChange={(e) => setRenameTo(e.target.value)} maxLength={200} autoFocus onKeyDown={(e) => { if (e.key === "Enter") rename(); }} />
            </div>
            <div>
              <div className="text-[13px] font-medium mb-1.5">Description</div>
              <Input aria-label="List description" value={renameDescription} onChange={(e) => setRenameDescription(e.target.value)} maxLength={1000} placeholder="What this list is for" onKeyDown={(e) => { if (e.key === "Enter") rename(); }} />
            </div>
            <ProductField id="edit-list-product" value={renameProduct} onChange={setRenameProduct} label="Which product it is for" none="Any of them" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenaming(null)}>Cancel</Button>
            <Button onClick={rename} disabled={!renameTo.trim() || renameMut.isPending} style={accentFill(accent)}>
              {renameMut.isPending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Shell>
  );
}
