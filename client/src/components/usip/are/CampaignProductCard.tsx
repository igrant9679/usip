/**
 * What a campaign sells (owner, 2027-01-01). Its blanks under Targeting come
 * from that product's ICP, and its emails are about that product and no other.
 */
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { Package } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { ProductSelect, useProductChoices } from "@/components/usip/ProductSelect";
import { invalidateCampaignReads } from "@/lib/entityCache";
import { useRegisterDraft } from "./settingsDrafts";

/** Saves it, and refreshes every screen that shows it. */
export function useSaveCampaignProduct() {
  const utils = trpc.useUtils();
  return trpc.are.campaigns.update.useMutation({
    onError: (e) => toast.error(e.message),
    onSuccess: async () => {
      await Promise.all([invalidateCampaignReads(utils), utils.products.invalidate()]);
    },
  });
}

/** What choosing one does, wherever it is chosen. */
export function CampaignProductNote({ product }: { product: number | null }) {
  const products = useProductChoices();
  return (
    <p className="text-[11px] text-muted-foreground leading-relaxed">
      With one chosen, whatever Targeting leaves blank comes from that product's own customer profile, and the AI writes about it alone.
      Emails already written keep their words until you regenerate them.
      {product != null && <> <Link href={`/products/${product}`} className="underline">Open {products.nameOf(product) ?? "the product"}</Link></>}
    </p>
  );
}

export function CampaignProductCard({ campaign }: { campaign: { id: number; productId: number | null } }) {
  const products = useProductChoices();
  const [product, setProduct] = useState<number | null>(campaign.productId);
  useEffect(() => setProduct(campaign.productId), [campaign.productId]);
  const update = useSaveCampaignProduct();
  // The Settings tab's one Save writes this draft too (U11).
  useRegisterDraft("product", {
    label: "Product",
    count: product !== campaign.productId ? 1 : 0,
    save: () => update.mutateAsync({ id: campaign.id, productId: product }),
    discard: () => setProduct(campaign.productId),
  });
  if (!products.any && campaign.productId == null) return null;

  return (
    <Card className="bg-card border">
      <CardHeader className="pb-2 pt-4 px-4">
        <CardTitle className="text-sm flex items-center gap-2">
          <Package className="size-4 text-emerald-500" />
          What it sells
        </CardTitle>
      </CardHeader>
      <CardContent className="px-4 pb-4 space-y-1.5">
        <Label htmlFor="campaign-product" className="text-xs">Product or service</Label>
        <ProductSelect id="campaign-product" value={product} onChange={setProduct} none="Nothing in particular" className="h-8 text-xs" />
        <CampaignProductNote product={product} />
      </CardContent>
    </Card>
  );
}
