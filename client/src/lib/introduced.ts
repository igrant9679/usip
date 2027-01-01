/** What confirming an introduction did, in words. */
export function joinedSaid(r: { contactId: number | null; isNew: boolean }): string {
  return !r.contactId ? "Confirmed. Add their email to make them a contact."
    : r.isNew ? "Confirmed, and added to your people" : "Confirmed. They are among your contacts already.";
}
