/**
 * OwnSourceKeysGate — the cards where a workspace pastes its OWN key for a
 * prospect source name the vendor, so they show only to a viewer who reads
 * the true names: the platform owner, and LSI Media's admins while in LSI
 * Media (owner 2026-12-18; server/services/prospectPool seesVendorNames).
 * Everyone else gets the sources through the shared pool as "Source N" and
 * never sees these cards. Nothing shows until the names have loaded.
 *
 * server/sourceNamesGuard.test.ts holds every own-key card inside this gate.
 */
import type { ReactNode } from "react";
import { useSourceNames } from "@/lib/sourceNames";

export function OwnSourceKeysGate({ children }: { children: ReactNode }) {
  return useSourceNames().seesNames ? <>{children}</> : null;
}
