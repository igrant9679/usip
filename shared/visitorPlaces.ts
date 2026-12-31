/**
 * The public pages a visitor can meet a failure on, by the first part of the
 * call's name (2026-12-31). Engine status and the notice say the place in
 * words; "bookingLinks.book" means nothing to the person reading it.
 */
export const VISITOR_PLACES = {
  bookingLinks: "your booking page",
  forms: "a form",
  landingPages: "a landing page",
  chatAgents: "your website chat",
  meetingPicks: "a meeting invitation",
  agreementSign: "an agreement",
  proposals: "a proposal",
  other: "a public page",
} as const;
export type VisitorPlace = keyof typeof VISITOR_PLACES;

export function visitorPlaceOf(call: string): VisitorPlace {
  const first = call.split(".")[0];
  return first !== "other" && Object.prototype.hasOwnProperty.call(VISITOR_PLACES, first) ? (first as VisitorPlace) : "other";
}
