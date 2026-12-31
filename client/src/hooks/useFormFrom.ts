/**
 * A form filled from the server, saved, and filled again (2026-12-31).
 *
 * Every form here is filled by the answer that follows its own save. That
 * answer replaced the whole form, so whatever was typed between pressing Save
 * and hearing back disappeared, on a page that said "Saved". A lost connection
 * coming back did the same.
 *
 * This one remembers what the server is known to hold. A new answer fills the
 * boxes that still say that, and leaves every other box alone: it holds
 * something no save has carried yet, so the form is still unsaved.
 *
 * What was typed belongs to one record of one workspace. The page stays put
 * when the workspace is switched, so the first answer for another one replaces
 * the form whole, and until it is here nothing counts as unsaved: Save has
 * nothing to write into the wrong place. Where nothing is stored yet, fill the
 * form with its blank values, so the last workspace's don't stay in it.
 */
import { useCallback, useState } from "react";
import { getActiveWorkspaceId } from "@/lib/activeWorkspace";

const same = (a: unknown, b: unknown) => Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b);

/** The boxes of the form that say something else than the server does. */
export function typedIn<T extends object>(now: T, known: T): Array<keyof T> {
  return (Object.keys({ ...known, ...now }) as Array<keyof T>).filter((k) => !same(now[k], known[k]));
}

/** What to show when `fresh` arrives: its values, and what was typed since `known`. */
export function refill<T extends object>(now: T, known: T, fresh: T): T {
  const out = { ...fresh };
  for (const k of typedIn(now, known)) out[k] = now[k];
  return out;
}

/** What the form shows, and what the server is known to hold for `of` (null: no answer yet). */
export type FormState<T> = { form: T; known: T; of: string | null };

export function filled<T extends object>(s: FormState<T>, fresh: T, of: string): FormState<T> {
  return { form: s.of === of ? refill(s.form, s.known, fresh) : fresh, known: fresh, of };
}

/** A save of `sent` landed. One that began for another record says nothing about this one. */
export function savedAs<T extends object>(s: FormState<T>, sent: T, of: string): FormState<T> {
  return s.of === of || s.of === null ? { ...s, known: sent, of } : s;
}

export const unsaved = <T extends object>(s: FormState<T>, of: string) => (s.of === of || s.of === null) && typedIn(s.form, s.known).length > 0;

/** `record` is which one the form is about, where the same page can show another. */
export function useFormFrom<T extends object>(blank: T, record: string | number = "") {
  const of = `${getActiveWorkspaceId() ?? ""}:${record}`;
  const [state, setState] = useState<FormState<T>>({ form: blank, known: blank, of: null });

  const setForm = useCallback((next: T | ((f: T) => T)) => setState((s) => ({ ...s, form: typeof next === "function" ? next(s.form) : next })), []);
  const set = useCallback(<K extends keyof T>(key: K, value: T[K]) => setForm((f) => ({ ...f, [key]: value })), [setForm]);
  /** The server's answer. */
  const fill = useCallback((fresh: T) => setState((s) => filled(s, fresh, of)), [of]);
  /** Pass what was sent, not what the form says by now. */
  const saved = useCallback((sent: T) => setState((s) => savedAs(s, sent, of)), [of]);
  /** Put back what the server holds. */
  const discard = useCallback(() => setState((s) => ({ ...s, form: s.known })), []);

  return { form: state.form, known: state.known, set, setForm, dirty: unsaved(state, of), fill, saved, discard };
}
