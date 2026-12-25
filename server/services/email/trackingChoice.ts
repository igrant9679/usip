/**
 * The workspace's two tracking switches (Settings → Email delivery), in the
 * shape a send takes: opens, clicks, or neither.
 *
 * App-wide review, 2026-12-24. The one-off contact and lead emails said yes to
 * both whatever was chosen, and the sequence sender passed a single yes/no, so
 * a workspace with open tracking off and click tracking on had both. A switch
 * that has never been set is on, as Settings shows it.
 */
export type TrackingChoice = { opens: boolean; links: boolean } | false;

export function trackingChoice(settings: { emailOpenTracking?: boolean | null; emailClickTracking?: boolean | null } | null | undefined): TrackingChoice {
  const opens = settings?.emailOpenTracking !== false;
  const links = settings?.emailClickTracking !== false;
  return opens || links ? { opens, links } : false;
}
