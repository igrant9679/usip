/**
 * What a colleague reads after answering a client's request for more time
 * (2027-01-01): what they decided, and whether the client has been told. It
 * said "client notified" where the proposal had no address, and where the
 * email had failed.
 */
export type ClientTold = { told: "sent" | "no_address" | "unsure" | "failed"; why: string | null };

export function extensionAnswered(given: boolean, r: ClientTold): { ok: boolean; text: string } {
  const did = given ? "More time given" : "Request declined";
  const why = r.why ? `: ${r.why.replace(/[.\s]+$/, "")}` : "";
  if (r.told === "sent") return { ok: true, text: `${did}. The client has been told by email.` };
  if (r.told === "no_address") return { ok: false, text: `${did}. The proposal has no client email, so tell them yourself.` };
  if (r.told === "unsure") return { ok: false, text: `${did}. The email to the client may not have arrived${why}.` };
  return { ok: false, text: `${did}, but the email to the client did not go${why}. Tell them yourself.` };
}

export function extensionsAnswered(r: { approved: number; untold: number; failed: unknown[] }): { ok: boolean; text: string } {
  const text = `${r.approved} extension${r.approved === 1 ? "" : "s"} approved${r.failed.length ? `, ${r.failed.length} failed` : ""}`;
  return r.untold ? { ok: false, text: `${text}. ${r.untold === 1 ? "1 client" : `${r.untold} clients`} could not be told by email.` } : { ok: !r.failed.length, text };
}
