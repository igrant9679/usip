/**
 * Tabs that belong under a page's title row.
 *
 * Owner, 2026-12-08: one page-header pattern everywhere: the title and the
 * main action on one row, a one-line description, then the tabs. A module hub
 * (Analytics, Companies, Inbound, Lists, Meetings) drew its tabs ABOVE the
 * embedded page's title, so Analytics read tabs, then "Analytics". The hub
 * now offers its tab row here, and the page's header (PageHeader or
 * ListPageHeader) draws it as its last row. A page with no header of its own
 * never claims the row, and the hub keeps drawing it at the top, as before.
 *
 * Claiming happens in a layout effect, before the browser paints, so the row
 * is never drawn twice.
 */
import { createContext, useContext, useLayoutEffect, type ReactNode } from "react";

export type HeaderTabsOffer = {
  /** The tab row to draw under the title row. */
  tabs: ReactNode;
  /** Say a header is drawing the row; returns the release. Stable identity. */
  claim: () => () => void;
};

export const HeaderTabsContext = createContext<HeaderTabsOffer | null>(null);

/**
 * For a page header: the hub's tab row, if one is on offer, claimed for as
 * long as this header is mounted. Null outside a hub.
 */
export function useHeaderTabs(): ReactNode {
  const offer = useContext(HeaderTabsContext);
  const claim = offer?.claim;
  // Keyed on the claim function alone: the tab row is a new element on every
  // hub render, and re-claiming on that would loop.
  useLayoutEffect(() => (claim ? claim() : undefined), [claim]);
  return offer?.tabs ?? null;
}
