type About = { relatedType?: string | null; relatedId?: number | null; recordName?: string | null; recordGone?: boolean };

/** What each kind is called on the screen. */
const KIND: Record<string, string> = { account: "company", contact: "contact", lead: "lead", opportunity: "deal", prospect: "person", proposal: "proposal" };
const kindOf = (t: About) => (t.relatedType && Object.prototype.hasOwnProperty.call(KIND, t.relatedType) ? KIND[t.relatedType]! : null);

/** Where the record a task is about opens. The one copy: Tasks, Calls, a record's own tasks and Home. */
export function taskRecordHref(t: About): string | null {
  if (!t.relatedType || !t.relatedId || t.recordGone) return null;
  switch (t.relatedType) {
    case "account": return `/accounts/${t.relatedId}`;
    case "contact": return `/contacts/${t.relatedId}`;
    case "lead": return `/leads/${t.relatedId}`;
    case "opportunity": return `/opportunities/${t.relatedId}`;
    case "prospect": return `/prospects/${t.relatedId}`;
    case "proposal": return `/proposals/${t.relatedId}`;
    default: return null;
  }
}

/** Whose task it is: the record's name, or its kind where the name isn't known. */
export function taskRecordName(t: About): string {
  return t.recordName?.trim() || kindOf(t) || "";
}

/** Said in place of a link: the record is gone, or there never was one. */
export function taskWithoutRecord(t: About): string {
  const kind = kindOf(t);
  return t.recordGone && kind ? `The ${kind} was deleted` : "No linked record";
}
