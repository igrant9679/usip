/** Where the record a task is about opens. The one copy: Tasks, Calls, a record's own tasks and Home. */
export function taskRecordHref(t: { relatedType?: string | null; relatedId?: number | null }): string | null {
  if (!t.relatedType || !t.relatedId) return null;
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
