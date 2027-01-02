/**
 * Add a product or service, or change one (owner, 2027-01-01). What is typed
 * here is what the AI says about it, so each box says what it is for. Mount it
 * per opening: it starts from the product it is given.
 */
import { useState } from "react";
import { Plus, X } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Field, FormDialog, SelectField, TextareaField } from "@/components/usip/Common";
import { MAX_PRODUCT_LINKS, productLinksOf, type ProductLink } from "@shared/productProfile";

export type ProductForm = {
  id: number; sku: string; name: string; kind: string; description: string | null; category: string | null;
  valueProposition: string | null; websiteUrl: string | null; links: unknown; priceOnRequest: boolean;
  listPrice: string; cost: string | null; billingCycle: "one_time" | "monthly" | "annual";
};

export const CYCLES = [{ value: "annual", label: "a year" }, { value: "monthly", label: "a month" }, { value: "one_time", label: "once" }];
const KINDS = [{ value: "product", label: "Product" }, { value: "service", label: "Service" }];

export function ProductDialog({ product, groups, onClose, onSaved }: {
  /** null adds one. */
  product: ProductForm | null;
  /** The groups already in use, offered as they are typed. */
  groups: string[];
  onClose: () => void;
  onSaved?: (id: number) => void;
}) {
  const utils = trpc.useUtils();
  const [onRequest, setOnRequest] = useState(product?.priceOnRequest ?? false);
  const [links, setLinks] = useState<ProductLink[]>(() => productLinksOf(product?.links));
  const done = (id: number, said: string) => {
    void utils.products.invalidate();
    void utils.knowledgeBase.coverage.invalidate();
    toast.success(said);
    onClose();
    onSaved?.(id);
  };
  const create = trpc.products.create.useMutation({ onSuccess: (r) => done(r.id, "Added"), onError: (e) => toast.error(e.message) });
  const update = trpc.products.update.useMutation({ onSuccess: (_r, v) => done(v.id, "Saved"), onError: (e) => toast.error(e.message) });

  const submit = (f: FormData) => {
    const text = (k: string) => String(f.get(k) ?? "").trim() || null;
    const shared = {
      name: String(f.get("name") ?? "").trim(),
      kind: (f.get("kind") === "service" ? "service" : "product") as "product" | "service",
      valueProposition: text("valueProposition"),
      websiteUrl: text("websiteUrl"),
      links,
      priceOnRequest: onRequest,
      // A price left in the box of something on request is kept, and never shown or told to anyone.
      listPrice: Number(f.get("listPrice") || 0),
      cost: Number(f.get("cost") || 0),
      billingCycle: f.get("billingCycle") as ProductForm["billingCycle"],
    };
    const sku = text("sku") ?? undefined;
    if (product) update.mutate({ id: product.id, patch: { ...shared, sku, description: text("description"), category: text("category") } });
    else create.mutate({ ...shared, sku, description: text("description") ?? undefined, category: text("category") ?? undefined });
  };

  return (
    <FormDialog open onOpenChange={(v) => { if (!v) onClose(); }} title={product ? `Edit ${product.name}` : "New product or service"}
      submitLabel={product ? "Save" : "Add"} isPending={create.isPending || update.isPending} onSubmit={submit}>
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_9rem]">
        <Field name="name" label="Name" required defaultValue={product?.name} />
        <SelectField name="kind" label="It is a" options={KINDS} defaultValue={product?.kind ?? "product"} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="category">Group (optional)</Label>
        <Input id="category" name="category" list="product-groups" maxLength={80} defaultValue={product?.category ?? ""} placeholder="e.g. Software, or Services" />
        <datalist id="product-groups">{groups.map((g) => <option key={g} value={g} />)}</datalist>
      </div>
      <TextareaField name="valueProposition" label="What it does for the buyer" rows={3} defaultValue={product?.valueProposition ?? ""}
        placeholder="The result they get, in a sentence or two. Campaign emails lead with this." />
      <TextareaField name="description" label="About it" rows={4} defaultValue={product?.description ?? ""}
        placeholder="What it is, what is included, how it starts. The AI states nothing about it that isn't written here." />
      <Field name="websiteUrl" label="Website" placeholder="example.org" defaultValue={product?.websiteUrl ?? ""} />
      <div className="grid gap-2 grid-cols-2">
        <Field name="listPrice" label="Price" type="money" required={!onRequest} defaultValue={product ? Number(product.listPrice) || undefined : undefined} />
        <SelectField name="billingCycle" label="Paid" options={CYCLES} defaultValue={product?.billingCycle ?? "annual"} />
      </div>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={onRequest} onCheckedChange={(v) => setOnRequest(v === true)} />
        Price on request: the AI never states or guesses one
      </label>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Links the AI may give</legend>
        {links.map((l, i) => (
          <div key={i} className="flex items-center gap-2">
            <Input aria-label={`Link ${i + 1}: what it is`} value={l.label} maxLength={80} placeholder="e.g. Two-minute tour" className="w-2/5"
              onChange={(e) => setLinks(links.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
            <Input aria-label={`Link ${i + 1}: its address`} value={l.url} maxLength={500} placeholder="example.org/tour" className="flex-1"
              onChange={(e) => setLinks(links.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)))} />
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove link ${i + 1}`} onClick={() => setLinks(links.filter((_, j) => j !== i))}><X className="size-4" /></Button>
          </div>
        ))}
        {links.length < MAX_PRODUCT_LINKS && (
          <Button type="button" variant="outline" size="sm" onClick={() => setLinks([...links, { label: "", url: "" }])}><Plus className="size-3.5" /> Add a link</Button>
        )}
      </fieldset>
      <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground">Catalog code and cost, for quotes</summary>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <Field name="sku" label="Code (SKU)" defaultValue={product?.sku ?? ""} placeholder="Made from the name" />
          <Field name="cost" label="Cost to you" type="money" defaultValue={product ? Number(product.cost ?? 0) : 0} />
        </div>
      </details>
    </FormDialog>
  );
}
