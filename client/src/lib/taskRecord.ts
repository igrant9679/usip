type About = { relatedType?: string | null; relatedId?: number | null; recordName?: string | null; recordGone?: boolean };

/** What each kind is called on the screen. */
export const RECORD_KINDS: Record<string, string> = { account: "company", contact: "contact", lead: "lead", opportunity: "deal", prospect: "person", proposal: "proposal" };
const kindOf = (t: About) => (t.relatedType && Object.prototype.hasOwnProperty.call(RECORD_KINDS, t.relatedType) ? RECORD_KINDS[t.relatedType]! : null);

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

/**
 * The reply a task is about: a question to answer, with its draft
 * (server/services/questionTask.ts), or one that gives a new address.
 */
export function taskReply(t: { autoSource?: string | null }): { href: string; label: string } | null {
  const m = /^(reply|address):(\d+)$/.exec(t.autoSource ?? "");
  return m ? { href: `/v2/inbox?reply=${m[2]}`, label: m[1] === "reply" ? "Open their question" : "Open their reply" } : null;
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

/** The tasks whose record is gone, in one sentence: nobody can finish them, and nothing ever closed them. */
export function goneTasksLine(gone: About[]): string {
  const kinds = [...new Set(gone.map(kindOf))].filter((k): k is string => !!k).sort();
  const last = kinds.length > 1 ? ` or ${kinds.pop()}` : "";
  const about = `a ${kinds.join(", ")}${last} that was deleted`;
  return gone.length === 1 ? `1 task is about ${about}.` : `${gone.length.toLocaleString()} tasks are about ${about}.`;
}
