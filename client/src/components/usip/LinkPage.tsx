/**
 * The pieces of the dark pages an emailed link opens (confirm an address, a
 * new sign-in email, a new password). Every way such a page can end offers a
 * next step: a link that can't work has a way on, not the same button again
 * (2026-12-31).
 */
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";

export const linkPagePrimary = "w-full bg-primary hover:bg-primary/90 text-primary-foreground font-semibold";

export function Good({ children }: { children: ReactNode }) {
  return <p role="status" className="text-sm text-white/80 bg-primary/10 border border-primary/30 rounded-md px-3 py-2 break-words">{children}</p>;
}
export function Bad({ children }: { children: ReactNode }) {
  return <p role="alert" className="text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-md px-3 py-2">{children}</p>;
}
/** The home page by default: the app for someone signed in, the sign-in form for everyone else. */
export function GoTo({ label, to = "/" }: { label: string; to?: string }) {
  return <Button className={linkPagePrimary} onClick={() => { window.location.href = to; }}>{label}</Button>;
}
