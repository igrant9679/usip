/**
 * New blocks of an email in the workspace's own colour (2026-12-31).
 *
 * Every new header and button of the Email builder was the default teal, and
 * the workspace's colour had to be typed into each of them. Brand voice even
 * asked for colours "used in email templates", which nothing read. A block
 * that still has the default teal now takes Settings, Branding's colour, with
 * a label that can be read on it. A colour somebody picked is left alone, and
 * a workspace that never set one sees what it always saw.
 */
import { labelOn } from "@/lib/accentFill";

export const DEFAULT_BLOCK_COLOR = "#14B89A";

type Props = Record<string, any>;
const isDefault = (c: unknown) => typeof c === "string" && c.toLowerCase() === DEFAULT_BLOCK_COLOR.toLowerCase();

export function propsInBrand(props: Props, brand: string | null | undefined): Props {
  if (!brand || !/^#[0-9a-f]{6}$/i.test(brand) || isDefault(brand) || !isDefault(props?.bgColor)) return props;
  return { ...props, bgColor: brand, textColor: labelOn(brand) };
}

export function blocksInBrand<B>(blocks: B[], brand: string | null | undefined): B[] {
  return blocks.map((b) => {
    const props = (b as { props?: Props }).props;
    return props ? { ...b, props: propsInBrand(props, brand) } : b;
  });
}
