/**
 * Which of the workspace's products something is for (owner, 2027-01-01).
 * Shown only where there is a choice: a workspace that lists no products sees
 * nothing new.
 */
import { Package } from "lucide-react";
import { Label } from "@/components/ui/label";
import { trpc } from "@/lib/trpc";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";

const NONE = "none";

/** The products to choose from, grouped as the catalog groups them, and each one's name. */
export function useProductChoices() {
  const q = trpc.products.list.useQuery();
  const all = q.data ?? [];
  return {
    loaded: !!q.data,
    any: all.some((p) => p.active),
    all,
    nameOf: (id: number | null | undefined) => (id == null ? null : all.find((p) => p.id === id)?.name ?? null),
  };
}

export function ProductSelect({ value, onChange, none, id, label, className }: {
  value: number | null;
  onChange: (id: number | null) => void;
  /** What no product means here, e.g. "Nothing in particular". */
  none: string;
  id?: string;
  /** Its name for a screen reader, where no label points at `id`. */
  label?: string;
  className?: string;
}) {
  const { all } = useProductChoices();
  // An archived one stays listed while it is the choice, so saving changes nothing unasked.
  const offered = all.filter((p) => p.active || p.id === value);
  // By name, those in no group last.
  const groups = Array.from(new Set(offered.map((p) => p.category?.trim() || ""))).sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)));
  return (
    <Select value={value == null ? NONE : String(value)} onValueChange={(v) => onChange(v === NONE ? null : Number(v))}>
      <SelectTrigger id={id} aria-label={label} className={className}><SelectValue placeholder={none} /></SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>{none}</SelectItem>
        {groups.map((g) => (
          <SelectGroup key={g || "other"}>
            {groups.length > 1 && <SelectLabel>{g || "Others"}</SelectLabel>}
            {offered.filter((p) => (p.category?.trim() || "") === g).map((p) => (
              <SelectItem key={p.id} value={String(p.id)}>{p.name}{p.active ? "" : " (archived)"}</SelectItem>
            ))}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  );
}

/** "What it sells", in a form or among settings; `children` says what choosing one does. Nothing is drawn where there is nothing to choose. */
export function ProductField({ id, value, onChange, children, labelClassName = "text-[13px]", label = "What it sells", none = "Nothing in particular" }: { id: string; value: number | null; onChange: (id: number | null) => void; children?: React.ReactNode; labelClassName?: string; label?: string; none?: string }) {
  const products = useProductChoices();
  if (!products.any && value == null) return null;
  return (
    <div>
      <Label htmlFor={id} className={`${labelClassName} mb-1.5`}>{label}</Label>
      <ProductSelect id={id} value={value} onChange={onChange} none={none} className="w-full text-sm" />
      {children && <p className="text-[11px] text-muted-foreground mt-1">{children}</p>}
    </div>
  );
}

/** What something sells, under its name in a list. */
export function ProductMark({ id, verb = "Sells" }: { id: number | null | undefined; verb?: "Sells" | "For" | "About" }) {
  const name = useProductChoices().nameOf(id);
  if (!name) return null;
  return (
    <span data-product-mark className="flex min-w-0 items-center gap-0.5 mt-0.5 text-[10px] font-normal text-muted-foreground" title={`${verb} ${name}`}>
      <Package aria-hidden className="size-2.5 shrink-0" /> <span className="truncate">{name}</span>
    </span>
  );
}
