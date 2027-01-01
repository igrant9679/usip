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

/** The theme's text, card and page as the browser draws them (index.css --foreground, --card, --background). */
const PAGE = {
  light: { ink: "#182020", under: ["#fdfcf9", "#f8f6ee"] },
  dark: { ink: "#e6e5df", under: ["#131d1d", "#0b1313"] },
};
const mix = (a: string, b: string, share: number) => "#" + [1, 3, 5]
  .map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * share + parseInt(b.slice(i, i + 2), 16) * (1 - share)).toString(16).padStart(2, "0")).join("");

/** How much of a colour, in percent, its words keep on a light or a dark page: all of it where that reads at 4.5:1, plain or on its own tint. */
export function wordShare(hex: string, theme: "light" | "dark"): number {
  const { ink, under } = PAGE[theme];
  const backs = under.flatMap((u) => [u, mix(hex, u, 0x1f / 255)]);
  for (let pct = 100; pct > 0; pct -= 5) {
    const words = mix(hex, ink, pct / 100);
    if (backs.every((b) => contrastRatio(words, b) >= 4.5)) return pct;
  }
  return 0;
}

const wordColours = new Map<string, string>();
/**
 * Words and figures written in the accent (2027-01-01). The accents are chosen
 * as fills: as words on the light page blue read at 3.6 to 1, amber at 2.1, and
 * the deep light-theme shades at 2.6 on the dark one, where 4.5 is readable. A
 * word keeps as much of the colour as reads in the theme it is in; the rest is
 * the page's own text colour. Icons, rules, dots and fills keep the plain accent.
 */
export function accentText(accent: string): string {
  if (!/^#[0-9a-f]{6}$/i.test(accent)) return accent;
  let text = wordColours.get(accent);
  if (!text) {
    const part = (theme: "light" | "dark") => { const pct = wordShare(accent, theme); return pct === 100 ? accent : `color-mix(in srgb, ${accent} ${pct}%, var(--foreground))`; };
    const [light, dark] = [part("light"), part("dark")];
    wordColours.set(accent, text = light === dark ? light : `light-dark(${light}, ${dark})`);
  }
  return text;
}

/** The accent, a shade deeper: for the one button that stands beside others in the plain accent. */
export const deeper = (accent: string) => (/^#[0-9a-f]{6}$/i.test(accent) ? mix(accent, "#000000", 0.85) : accent);

/** Style for anything painted with the accent that has words or an icon on it. */
export function accentFill(accent: string, border = false): CSSProperties {
  return {
    backgroundColor: accent,
    ...(HEX.test(accent) ? { color: labelOn(accent) } : {}),
    ...(border ? { borderColor: accent } : {}),
  };
}
