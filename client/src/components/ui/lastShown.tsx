/**
 * A box keeps its words while it closes (2027-01-01).
 *
 * Most boxes are written as `open={!!row}` with their title, text and buttons
 * read from `row`. Closing sets the row to nothing, and the box fades out for a
 * fifth of a second after that, so what faded was an empty box: the title and
 * text went, and the button turned into a red "Confirm". The content now stays
 * as it was last open until the box is gone.
 *
 * A button that kept its words would also keep its action, so a second click on
 * the way out could send or delete twice. Clicks do nothing once it is closing.
 *
 * A box that opens by its own trigger (no `open` prop) is left as it is.
 */
import * as React from "react";

const BoxOpen = React.createContext<boolean | undefined>(undefined);

/** Around a box's root, with its `open` prop. */
export const BoxOpenProvider = BoxOpen.Provider;

const stop = (e: React.SyntheticEvent) => { e.preventDefault(); e.stopPropagation(); };
const CLOSING = { onClickCapture: stop };

type Shown = { shown: React.ReactNode; whileClosing: typeof CLOSING | undefined };

/** The words to show: the live ones, or while it closes the last that were live, with clicks off. `ref` keeps them. */
export function keepLast(ref: { current: React.ReactNode }, open: boolean | undefined, children: React.ReactNode): Shown {
  if (open !== false) ref.current = children;
  const closing = open === false && ref.current !== undefined;
  return { shown: closing ? ref.current : children, whileClosing: closing ? CLOSING : undefined };
}

/** What the box shows, and the props its content element takes while it closes. */
export function useLastShown(children: React.ReactNode): Shown {
  const open = React.useContext(BoxOpen);
  const last = React.useRef<React.ReactNode>(undefined);
  return keepLast(last, open, children);
}
