/**
 * What a campaign sells, chosen from a list of campaigns (owner, 2027-01-02):
 * the choice on its Settings tab, without opening each one.
 */
import { useState } from "react";
import { Link } from "wouter";
import { Package } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ProductSelect, useProductChoices } from "@/components/usip/ProductSelect";
import { CampaignProductNote, useSaveCampaignProduct } from "./CampaignProductCard";

type Campaign = { id: number; name: string; productId: number | null };

/** Draw it only while a campaign is being changed: it starts on that one's product. */
export function CampaignProductDialog({ campaign, onClose }: { campaign: Campaign; onClose: () => void }) {
  const products = useProductChoices();
  const [product, setProduct] = useState<number | null>(campaign.productId);
  const save = useSaveCampaignProduct();
  const nothingToChoose = products.loaded && !products.any && campaign.productId == null;
  const submit = () => save.mutate({ id: campaign.id, productId: product }, {
    onSuccess: () => {
      const name = products.nameOf(product);
      toast.success(name ? `"${campaign.name}" sells ${name} now` : `"${campaign.name}" sells nothing in particular now`);
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>What it sells</DialogTitle>
          <DialogDescription className="break-words">{campaign.name}</DialogDescription>
        </DialogHeader>
        {nothingToChoose ? (
          <p className="text-sm text-muted-foreground">
            This workspace lists no products or services yet. Add what you sell to the <Link href="/products" className="underline">Product catalog</Link>, then choose it here.
          </p>
        ) : (
          <div className="space-y-2">
            <ProductSelect label="Product or service" value={product} onChange={setProduct} none="Nothing in particular" className="w-full text-sm" />
            <CampaignProductNote product={product} />
            <p className="text-[11px] text-muted-foreground">Not in the list? Add it to the <Link href="/products" className="underline">Product catalog</Link> first.</p>
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{nothingToChoose ? "Close" : "Cancel"}</Button>
          {!nothingToChoose && <Button onClick={submit} disabled={save.isPending || product === campaign.productId}>{save.isPending ? "Saving…" : "Save"}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** What it sells, as a button that changes it. */
export function CampaignProductButton({ campaign, className = "" }: { campaign: Campaign; className?: string }) {
  const [open, setOpen] = useState(false);
  const said = useProductChoices().nameOf(campaign.productId) ?? "What it sells";
  return (
    <>
      <Button type="button" variant="ghost" size="sm" aria-label={`${said}: ${campaign.name}`} title="Change what this campaign sells" onClick={() => setOpen(true)}
        className={`h-7 max-w-40 shrink-0 gap-1 px-2 text-xs text-muted-foreground ${className}`}>
        <Package aria-hidden className="size-3 shrink-0" /> <span className="truncate">{said}</span>
      </Button>
      {open && <CampaignProductDialog campaign={campaign} onClose={() => setOpen(false)} />}
    </>
  );
}
