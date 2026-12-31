/**
 * accentFill — a page's accent colour as a fill, with a label that can be read
 * on it (2026-12-31).
 *
 * The accent is the section's own colour (blue on Home, violet on Sequences),
 * the member's palette, or a chat agent's or landing page's chosen colour. The
 * label came from the theme instead, which knows none of them: on the default
 * theme it is dark ink, so "Save changes" on Home was dark on dark blue at
 * 2.8:1, where 4.5:1 is readable, and "text-white" was as unreadable on amber.
 * The fill now brings its label with it: ink where only ink reads well, else
 * white. On the violet palette neither quite does (white 4.2, ink 4.4), and
 * white is what that theme's other buttons wear.
 */
import type { CSSProperties } from "react";

/** The default theme's own label ink (--primary-foreground), so a label that was readable keeps its colour. */
export const FILL_INK = "#00171a";
export const FILL_WHITE = "#ffffff";

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})([0-9a-f]{2})?$/i;
const channel = (v: number) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
function luminance(hex: string): number {
  let h = hex.replace("#", "").slice(0, 6);
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG contrast between two hex colours, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** The label colour for this fill. */
export function labelOn(fill: string): string {
  if (contrastRatio(fill, FILL_WHITE) >= 4.5) return FILL_WHITE;
  return contrastRatio(fill, FILL_INK) >= 4.5 ? FILL_INK : FILL_WHITE;
}

/**
 * The accent a list page hands down by CSS variable (ListPage sets the list
 * pair, People its own), for parts that don't know the page they are on.
 */
export const ACCENT_VAR = "var(--list-accent, var(--people-accent, var(--foreground)))";
export const accentVarFill: CSSProperties = {
  backgroundColor: ACCENT_VAR,
  color: "var(--list-accent-label, var(--people-accent-label, var(--background)))",
};
/** Hands the accent down, with its label colour beside it. */
export function accentVars(owner: "list" | "people", accent: string): CSSProperties {
  return { [`--${owner}-accent`]: accent, ...(HEX.test(accent) ? { [`--${owner}-accent-label`]: labelOn(accent) } : {}) } as CSSProperties;
}

/** Style for anything painted with the accent that has words or an icon on it. */
export function accentFill(accent: string, border = false): CSSProperties {
  return {
    backgroundColor: accent,
    ...(HEX.test(accent) ? { color: labelOn(accent) } : {}),
    ...(border ? { borderColor: accent } : {}),
  };
}
