/**
 * Words written in a colour, or on a chip tinted with that colour (2026-12-31).
 *
 * The status, score and agent colours (#34D399, #F59E0B, #60A5FA …) are light
 * tints chosen on a dark background. As text on the light theme's cream they
 * read at 1.7 to 2.7 to 1. Two parts of the page's own text colour to one of
 * the hue keeps which colour it is and reads at 4.5:1 or better in either theme.
 * Dots, icons, rings and the tint itself keep the plain colour.
 */
import type { CSSProperties } from "react";

/** How much of the hue is kept; the rest is the theme's text colour. */
export const CHIP_TEXT_HUE = 40;

/** Readable text in this colour, on the page or on its own tint. */
export const chipText = (c: string) => `color-mix(in srgb, ${c} ${CHIP_TEXT_HUE}%, var(--foreground))`;

/** A chip tinted with its own colour, and its text. */
export const chipStyle = (c: string): CSSProperties => ({ backgroundColor: `${c}22`, color: chipText(c) });
