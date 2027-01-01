/**
 * A refused form as a sentence (2026-12-31).
 *
 * When a call's input fails its check, the error's message is the checker's
 * own list, as JSON. Two pages translated it; every other one showed the
 * member `[{"origin":"string","code":"too_small",…}]`. The server now sends
 * these sentences (server/_core/trpc.ts), and the list beside them for a page
 * that knows its fields by better names (readableErrorMessage).
 *
 * Wording somebody wrote for a check ("Give the list a name") is kept as
 * written. Only the checker's own phrases are replaced.
 */
export type InputIssue = {
  code?: string;
  message?: string;
  path?: ReadonlyArray<PropertyKey>;
  origin?: string;
  expected?: string;
  format?: string;
  minimum?: number | bigint;
  maximum?: number | bigint;
  inclusive?: boolean;
  exact?: boolean;
  divisor?: number;
};

const STALE_PAGE = "This page may be out of date. Reload it and try again.";
const CHECKER_WORDS = /^(?:Invalid (?:input|option|string|number|key|element)\b|Too (?:big|small): |Unrecognized key)/;
const WORDS: Record<string, string> = {
  ai: "AI", api: "API", crm: "CRM", csv: "CSV", html: "HTML", icp: "ICP", id: "ID", ids: "IDs", linkedin: "LinkedIn", pct: "percent",
  sms: "SMS", smtp: "SMTP", imap: "IMAP", url: "web address", urls: "web addresses", utm: "UTM", num: "number", qty: "quantity",
  min: "minimum", max: "maximum", notif: "notification", cfg: "settings",
};
/** Keys that are no name on their own. */
const SHORT = new Set(["to", "from", "cc", "bcc", "by", "on", "at"]);

/** "jobTitle" is "job title", "dueAt" is "due date", "campaignId" is "campaign". */
function nameOf(key: string): string {
  if (SHORT.has(key)) return `"${key}" field`;
  if (key === "q") return "search";
  // A visitor's own, on a public page: "authorEmail" is their email, not an author's.
  key = key.replace(/^(?:author|signer|signed)(?=Email$|Name$)/, "");
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-.]+/g, " ").toLowerCase().trim().split(/\s+/);
  const last = words[words.length - 1];
  if (words.length > 1 && last === "id") words.pop();
  else if (words.length > 1 && last === "ids") { words.pop(); words[words.length - 1] = words[words.length - 1].replace(/s?$/, "s"); }
  else if (words.length > 1 && last === "at") words[words.length - 1] = "date";
  // The Revenue Engine's own settings: areMinIcpScore.
  return words.map((w, n) => (n === 0 && w === "are" && words.length > 1 ? "Revenue Engine" : WORDS[w] ?? w)).join(" ");
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const count = (n: number | bigint | undefined) => Number(n ?? 0).toLocaleString("en-US");
const characters = (n: number | bigint | undefined) => `${count(n)} character${Number(n) === 1 ? "" : "s"}`;

/** Said by us and not by whoever wrote the check. */
function isCheckerWording(i: InputIssue): boolean {
  const m = i.message ?? "";
  return !m.trim() || CHECKER_WORDS.test(m) || (i.code === "invalid_format" && m.startsWith("Invalid "));
}

function sentence(i: InputIssue, labels: Record<string, string>): string {
  if (!isCheckerWording(i)) return i.message!.trim();
  const path = i.path ?? [];
  const at = path.findLastIndex((p) => typeof p === "string");
  if (at < 0 || i.code === "unrecognized_keys") return STALE_PAGE;
  const key = String(path[at]);
  // ["steps", 1, "subject"] and ["emails", 1] are both about the second one.
  const row = [path[at + 1], path[at - 1]].find((p) => typeof p === "number") as number | undefined;
  const which = row === undefined ? "" : ` (number ${row + 1})`;
  const the = `${labels[key] ?? `the ${nameOf(key)}`}${which}`;
  const The = capital(the);
  const missing = /received (?:undefined|null)$/.test(i.message ?? "");
  const choice = /Ids?$/.test(key);

  if (i.code === "invalid_value") return `Choose one of the options for ${the}.`;
  if (i.code === "not_multiple_of") return `${The} must be a multiple of ${i.divisor}.`;
  if (i.code === "too_small" || i.code === "too_big") {
    const small = i.code === "too_small";
    const n = small ? i.minimum : i.maximum;
    if (i.origin === "string") {
      if (i.exact) return `${The} must be exactly ${characters(n)}.`;
      if (!small) return `${The} is too long: ${characters(n)} at most.`;
      return Number(n) <= 1 ? `Fill in ${the}.` : `${The} needs at least ${characters(n)}.`;
    }
    if (i.origin === "array" || i.origin === "set") {
      if (!small) return `${The}: ${count(n)} at most.`;
      return Number(n) <= 1 ? `Nothing is chosen for ${the}.` : `${The}: at least ${count(n)} needed.`;
    }
    if (i.origin === "date") return `${The} is too ${small ? "early" : "late"}.`;
    if (choice) return `Choose ${the}.`;
    if (i.inclusive === false) return `${The} must be ${small ? "more" : "less"} than ${count(n)}.`;
    return `${The} must be ${count(n)} or ${small ? "more" : "less"}.`;
  }
  if (i.code === "invalid_format") {
    if (i.format === "email") return /email/i.test(key) ? `Check ${the}: it doesn't look like a full email address.` : `${The} must be an email address.`;
    if (i.format === "url") return `${The} must be a full web address, starting with https://.`;
    if (/^(?:date|datetime|time)$/.test(i.format ?? "")) return `Check ${the}: we can't read it as a date.`;
    return `Check ${the}: something isn't right there.`;
  }
  if (i.code === "invalid_type") {
    if (missing) return choice ? `Choose ${the}.` : `Fill in ${the}.`;
    if (i.expected === "number") return `${The} must be a number.`;
    if (i.expected === "int") return `${The} must be a whole number.`;
    if (i.expected === "date") return `Check ${the}: we can't read it as a date.`;
  }
  return `Check ${the}: something isn't right there.`;
}

/**
 * One sentence a field: "must be a full web address, starting with https://."
 * needs no "Use an https:// meeting link." after it. Only what somebody worded,
 * like a password's rules, is said together.
 */
function oncePerField(issues: ReadonlyArray<InputIssue>): InputIssue[] {
  const worded = new Map<string, boolean>();
  return issues.filter((i) => {
    const field = JSON.stringify(i.path ?? []);
    const ours = !isCheckerWording(i);
    if (!worded.has(field)) { worded.set(field, ours); return true; }
    return ours && worded.get(field)!;
  });
}

/** Up to three of them, and how many more. */
export function inputMessage(issues: ReadonlyArray<InputIssue>, labels: Record<string, string> = {}): string {
  const all = [...new Set(oncePerField(issues).map((i) => sentence(i, labels)))];
  if (all.length <= 1) return all[0] ?? STALE_PAGE;
  const shown = all.slice(0, 3).map((s) => (/[.!?]$/.test(s) ? s : `${s}.`)).join(" ");
  return all.length > 3 ? `${shown} And ${all.length - 3} more.` : shown;
}
