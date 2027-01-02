/**
 * What a deal is about, in the boxes that start, make or edit one (owner,
 * 2027-01-01). It starts on what is known: what the person is being sold, or
 * the product being looked at.
 */
import { useState } from "react";
import { ProductField, useProductChoices } from "@/components/usip/ProductSelect";

/** `suggested` undefined: not known yet, and left alone the server works it out. */
export function DealProductField({ suggested, children }: { suggested: number | null | undefined; children?: React.ReactNode }) {
  const products = useProductChoices();
  const [picked, setPicked] = useState<number | null>();
  const value = picked === undefined ? suggested ?? null : picked;
  if (!products.any && value == null) return null;
  return (
    <div>
      <input type="hidden" name="productId" value={picked === undefined && suggested === undefined ? "" : value ?? "none"} />
      <ProductField id="deal-product" label="What it is about" labelClassName="text-sm" value={value} onChange={setPicked}>{children}</ProductField>
    </div>
  );
}
