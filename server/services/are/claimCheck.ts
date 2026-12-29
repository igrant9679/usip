/**
 * Claims nothing backs up, taken out of campaign copy before it is saved.
 *
 * The writer is told never to make up a client, a result or a guide
 * (NO_MADE_UP_CLAIMS in services/humanCopy). Models follow that most of the
 * time, and "most" is not good enough for a sentence a stranger reads as a
 * promise: of 41 people enrolled in one campaign, 38 were about to be told "we
 * helped" companies that do not exist.
 *
 * Two steps, so clean copy costs nothing:
 *   1. findClaims() reads each sentence with rules, no AI. It looks for the
 *      sender's past work, clients, results, figures, having looked at the
 *      reader's site, and material on offer.
 *   2. Only when it finds some, ONE AI call is shown the emails they are in
 *      and everything the writer was told about the sender. For each sentence
 *      it copies out the words that back it up, if any, and it writes the
 *      emails that have an unbacked one again. Whole emails, because the
 *      sentence after a made-up result ("They did it without new software")
 *      falls with it. Code checks both answers: words that are not in the
 *      facts do not count, and a new email is read by the same rules.
 * What still claims something after a second try is returned as `left`, and
 * the caller holds the sequence for a person.
 */
import { invokeLLM } from "../../_core/llm";
import { humanizeAiCopy } from "../humanCopy";

type Step = { subject?: unknown; body?: unknown; channel?: unknown };
export type ClaimKind = "track_record" | "clients" | "others_results" | "figure" | "looked" | "material" | "law";
export type Claim = {
  /** Index in the steps array, not stepIndex. */
  step: number;
  field: "subject" | "body";
  start: number;
  end: number;
  text: string;
  kind: ClaimKind;
};
export type ClaimFix = { step: number; claims: string[] };
export type ClaimCheck<S> = {
  steps: S[];
  /** Sentences the rules picked out of what the writer first wrote. */
  found: number;
  /** Sentences the facts back up, kept as written. */
  backed: number;
  /** Emails written again, with the sentences that had nothing behind them. */
  fixed: ClaimFix[];
  /** Sentences still claiming something, for a person to look at. */
  left: Claim[];
  error?: string;
};

/* ── Finding them ───────────────────────────────────────────────────────── */

const ABBR = String.raw`(?<!\b(?:inc|ltd|co|corp|dr|mr|ms|mrs|st|vs|etc|no|jr|sr|e\.g|i\.e|u\.s))`;
/** A sentence: up to its closing mark, or the end of its line. "lsi-media.com" and "2.1" do not end one. */
const SENTENCE = new RegExp(String.raw`\S[^\n]*?(?:${ABBR}[.!?]+["')\]]*(?=\s|$)|(?=\n|$))`, "gi");

const WE = String.raw`(?:we|i|our (?:team|firm|agency|company|consultants|experts|testers|engineers|specialists|people))`;
const HAVE = String.raw`(?:'ve| have|'d| had)?`;
const ADVERBS = String.raw`(?: (?:also|already|just|recently|often|regularly|routinely|consistently|successfully|typically|usually|previously|personally|directly|actually|now|both|all|once|even))*`;
const DID = String.raw`(?:helped|worked (?:with|alongside|for|on|through|in|across|at)|partnered|supported|served|guided|audited|remediated|migrated|modernized|saved|cut|reduced|delivered|completed|implemented|rolled out|deployed|built|automated|developed|transformed|increased|improved|doubled|tripled|trained|advised|fixed|tested|seen|saw|watched|done|shipped|launched|redesigned|streamlined|assisted|brought|taught|solved|handled|ran|led|used|spoken (?:to|with)|talked (?:to|with))`;
const ORG = String.raw`(?:companies|company|firms?|banks?|lenders?|servicers?|insurers?|organi[sz]ations?|businesses|business|teams?|count(?:y|ies)|cit(?:y|ies)|agenc(?:y|ies)|nonprofits?|non-profits?|foundations?|charit(?:y|ies)|schools?|districts?|universit(?:y|ies)|colleges?|credit unions?|hospitals?|platforms?|vendors?|dealers?|dealerships?|institutions?|cios?|ctos?|cisos?|directors?|leaders?|peers|groups?)`;
const GOT = String.raw`(?:saw|seen|cut|reduced|saved|tackled|achieved|gained|freed|increased|doubled|tripled|improved|went from|reported|dropped|shaved|recovered|avoided|closed|eliminated|slashed|boosted|grew|discovered|uncovered|fixed|solved|resolved)`;
const THEIRS = String.raw`(?:web ?sites?|sites?|home ?pages?|pages?|portals?|apps?|pdfs?|documents?|forms?|scans?|barriers?|violations?|accessibility)`;
const MATERIAL = String.raw`(?:playbook|checklist|guide|template|white ?paper|e-?book|one-pager|toolkit|tool kit|benchmark|scorecard|cheat ?sheet|case stud(?:y|ies)|webinar|worksheet|roadmap template|handbook|primer|quick reference|(?:quick|useful|free|short|helpful|handy) resource)s?`;

const RULES: Array<{ kind: ClaimKind; re: RegExp }> = [
  // "We've helped", "our team recently audited". Not "we help": that says what the sender does.
  { kind: "track_record", re: new RegExp(String.raw`\b${WE}${HAVE}${ADVERBS} ${DID}\b(?! (?:your|you)\b)`, "i") },
  // "We've run dozens of audits". "We run audits" is what the sender does.
  { kind: "track_record", re: new RegExp(String.raw`\b${WE}(?:'ve| have)${ADVERBS} run\b(?! (?:your|you)\b)`, "i") },
  // "We work with banks", "most lenders we talk to", but not "we work with your team" or "can we talk to…".
  { kind: "track_record", re: new RegExp(String.raw`(?<!\b(?:can|could|should|shall|may|might|would|if|when|once|before|until|how) )\b(?:we|i|our team|our firm)${ADVERBS} (?:work with|partner with|talk (?:to|with)|speak (?:to|with)|hear from) (?!you\b|your\b|whatever\b|what\b)`, "i") },
  { kind: "track_record", re: /\b(?:we're|we are|i'm|i am|we keep|i keep) (?:already |currently |also |consistently |now )*(?:seeing|hearing|helping|working with|supporting|finding)\b/i },
  { kind: "track_record", re: /\b(?:track record|proven results?|success stor(?:y|ies)|testimonials?|case stud(?:y|ies)|data point|proof point|(?:in|from) our (?:experience|work with|recent work))\b/i },
  { kind: "clients", re: /\bour (?:[\w-]+ ){0,3}(?:clients?|customers?|partners)\b|\b(?:clients?|customers?) (?:of ours|we)\b|\b(?:one|another|a (?:recent|past|current|similar)) (?:[\w-]+ ){0,3}client\b/i },
  // "Three software firms cut…", "similar banks saw…", "one lender we know reduced…".
  { kind: "others_results", re: new RegExp(String.raw`\b(?:similar|comparable|other|peer|several|some|many|most|two|three|four|five|six|dozens of|a few|a|an|one|another|\d+) (?:[\w-]+ ){0,5}${ORG}(?: [\w',-]+){0,7}? ${GOT}\b`, "i") },
  // "I looked at your site", "we found three barriers on your homepage".
  { kind: "looked", re: new RegExp(String.raw`\b${WE}${HAVE}${ADVERBS} (?:looked|ran|scanned|tested|checked|reviewed|audited|analy[sz]ed|noticed|spotted|found|read|saw|seen|came across|visited|browsed|went through|tried)\b[^.!?\n]{0,80}\b${THEIRS}\b`, "i") },
  // "Your portal has barriers", said as a fact. Not "may have", "if your portal has", or a question.
  { kind: "looked", re: new RegExp(String.raw`^(?![^.!?\n]*\b(?:if|whether|may|might|could|can|likely|probably|perhaps|often|usually|sometimes|chances are)\b)[^.!?\n]*\byour (?:[\w'-]+ ){0,3}${THEIRS}(?: [\w'-]+){0,3}? (?:has|have|fails?|isn't|aren't|is not|are not|doesn't|don't|does not|do not|lacks?|contains?|violates?)\b[^?\n]*$`, "i") },
  // "Most IT directors tell us", "we see it often", "we hear this a lot".
  { kind: "track_record", re: /\b(?:tell|told|ask|asked) (?:us|me)\b(?! (?:if|whether|what|when|how|which|where|about your)\b)/i },
  { kind: "track_record", re: new RegExp(String.raw`(?<!\b(?:can|could|should|shall|may|might|would|if|when|once|before|until|how) )\bwe${ADVERBS} (?:see|hear|find) (?:it|this|that|these|the same|many|most|a lot|often|plenty|more and more)\b`, "i") },
  // "Most platforms we audit", "barriers we find at servicers like yours".
  { kind: "track_record", re: new RegExp(String.raw`\b${ORG} (?:that )?we(?:'ve)?${ADVERBS} (?:audit|test|review|help|serve|support|see|run|meet|assess|check|find|visit)(?:ed)?\b|\bwe${ADVERBS} (?:find|see|catch|uncover|fix) (?:most |often )?(?:at|in|with|across|on|for) (?!your\b|you\b)`, "i") },
  { kind: "material", re: /\bsample (?:[\w-]+ )?(?:reports?|audits?|findings|scopes?|results|roadmaps?)\b/i },
  // Something to send that the sender may not have.
  { kind: "material", re: new RegExp(String.raw`\b(?:send|sending|sent|share|sharing|shared|attach|attached|attaching|put together|pulled together|drop|dropping|pass(?:ing)? along|here's|here is|here are|grab|download|created|wrote|built|made|have|we've got|our|my)\b[^.!?\n]{0,60}?\b${MATERIAL}\b`, "i") },
];

/**
 * A law or a regulator, by name. The model ties whichever one it knows from
 * the reader's industry to whatever is on offer ("CFPB scrutiny on digital
 * accessibility"), so one is only said when the sender's own text names it.
 */
const LAWS = /\b(?:CFPB|ADA|DOJ|FTC|SEC|HUD|FDIC|NCUA|OCC|IRS|HIPAA|GLBA|SOX|GDPR|CCPA|FERPA|PCI|Americans with Disabilities Act|Department of Justice|Fair (?:Housing|Lending)|Title (?:I{1,3}|IV|VI|IX)|Section \d{3,4})\b/g;

/** Figures a reader would take as a result: 40%, 3x, $20,000, 1 in 4, "saved 12 hours". Not "15 minutes" or "WCAG 2.1". */
const FIGURE = /\d[\d,.]*\s?(?:%|percent\b)|\b\d+(?:\.\d+)?x\b|\$\s?\d[\d,.]*|\b\d+ (?:out of|in) (?:every )?\d+\b/gi;
const TIME_SAVED = /\b(?:cut|cuts|cutting|reduc\w+|sav(?:e|es|ed|ing)|freed?|freeing|shav\w+|from)\b[^.!?\n]{0,50}?\b(\d[\d,.]*|two|three|four|five|six|eight|ten|twelve) (?:full-time |extra )?(?:hours?|days?|weeks?|months?|engineers?|people|staff|ftes?)\b/i;

const digits = (s: string) => s.replace(/[^\d.]/g, "").replace(/^\.+|\.+$/g, "");
const flat = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^a-z0-9%$.']+/g, " ").replace(/\s+/g, " ").trim();

/** Every number written in the text, as digits. */
function numbersIn(text: string): Set<string> {
  return new Set((text.match(/\d[\d,.]*/g) ?? []).map(digits).filter(Boolean));
}

function kindOf(sentence: string, known: Set<string>, senderFacts: string): ClaimKind | null {
  const s = sentence.replace(/[‘’]/g, "'");
  for (const r of RULES) if (r.re.test(s)) return r.kind;
  // A figure the writer was given (the market research has some) is not made up.
  const figures = s.match(FIGURE) ?? [];
  if (figures.some((f) => [...numbersIn(f)].some((n) => !known.has(n)))) return "figure";
  if (TIME_SAVED.test(s)) return "figure";
  if ((s.match(LAWS) ?? []).some((l) => !senderFacts.includes(l))) return "law";
  return null;
}

/**
 * The sentences that claim something, in order. A number may come from the
 * prospect's notes; a law has to be in the sender's own text, because the
 * notes are where the wrong ones come from.
 */
export function findClaims(steps: Step[], senderFacts = "", prospectNotes = ""): Claim[] {
  const known = numbersIn(`${senderFacts}\n${prospectNotes}`);
  const out: Claim[] = [];
  steps.forEach((st, step) => {
    const subject = String(st.subject ?? "");
    const k = subject ? kindOf(subject, known, senderFacts) : null;
    if (k) out.push({ step, field: "subject", start: 0, end: subject.length, text: subject, kind: k });
    const body = String(st.body ?? "");
    for (const m of body.matchAll(SENTENCE)) {
      const kind = kindOf(m[0], known, senderFacts);
      if (kind) out.push({ step, field: "body", start: m.index!, end: m.index! + m[0].length, text: m[0], kind });
    }
  });
  return out;
}

/* ── Putting them right ─────────────────────────────────────────────────── */

/** Words that say something happened, rather than what is on offer. */
const HAPPENED = new RegExp(String.raw`\b(?:${DID}|experience|clients?|customers?|projects?|contracts?|won|awarded|years|since)\b`, "i");

/**
 * Do these words, copied from the facts, back the sentence up? They have to be
 * really there, with every number the sentence uses, and say that it happened:
 * "helping organisations find barriers" is what is on offer, not proof that
 * anybody was helped. For something to send, they have to name such a thing.
 */
export function isBacked(claim: Pick<Claim, "text" | "kind">, support: string, facts: string): boolean {
  // Only picked out because the facts do not name it.
  if (claim.kind === "law") return false;
  const s = flat(support);
  if (s.length < 12 || !flat(facts).includes(s)) return false;
  const have = numbersIn(facts);
  // The length of the call on offer is the ask, not part of the claim.
  const said = claim.text.replace(/\[[^\]]*\]\([^)]*\)/g, " ").replace(/\b\d+[- ]minutes?\b/gi, " ");
  if (![...numbersIn(said)].every((n) => have.has(n))) return false;
  if (claim.kind === "material") return new RegExp(String.raw`\b(?:${MATERIAL}|sample|reports?)\b`, "i").test(support);
  return HAPPENED.test(support);
}

const LINK = /\]\(\s*\{\{\s*bookingLink\s*\}\}\s*\)/;
const tags = (s: string) => new Set((s.match(/\{\{[^}]+\}\}/g) ?? []).map((t) => t.replace(/\s/g, "")));
const words = (s: string) => s.split(/\s+/).filter((w) => /\w/.test(w)).length;

/** Is a rewritten email still one to send? The ask is kept, no new merge tag, and a body is there. */
function usable(before: Step, after: { subject: string; body: string }): boolean {
  const was = `${String(before.subject ?? "")}\n${String(before.body ?? "")}`;
  if (String(before.subject ?? "").trim() && !after.subject.trim()) return false;
  if (words(after.body) < Math.min(15, words(String(before.body ?? "")))) return false;
  if (LINK.test(was) && !LINK.test(after.body)) return false;
  const known = tags(was).add("{{firstName}}").add("{{company}}");
  return [...tags(`${after.subject}\n${after.body}`)].every((t) => known.has(t));
}

const SYSTEM =
  "You edit sales emails so that they claim nothing untrue. You get facts about the sender, some of the sender's emails, and numbered sentences from them that seem to claim past work, clients, results, a figure, a law that applies to the reader, having looked at the reader's site, or a document to send.\n" +
  'First, "support": for each numbered sentence, the exact words from the facts that say this happened or exists, copied letter for letter. What the sender offers, or is qualified in, does not show it has done it for anyone, so it is not support. Empty when the facts do not say so, which is usual.\n' +
  'Then, "emails": write again each email that has a sentence with empty support, whole, subject included. Take out every such claim and anything that leans on it. In its place say what the sender does or checks, explain why the subject matters, or ask the reader one good question.\n' +
  "In a rewritten email there is no promised result, no client, example, similar company, result, number, law, regulator, guide or document that the facts do not name, nothing about having looked at or noticed something of theirs, and no \"we've helped\" or \"we're seeing\". Add no facts of your own.\n" +
  "Keep what was fine: the subject of the campaign, the tone, about the same length, every Markdown link and every {{tag}} exactly as written. Plain sentences, no em dashes.";

async function askOnce<S extends Step>(workspaceId: number, steps: S[], claims: Claim[], refused: Set<string>, senderFacts: string, brief: string) {
  const emails = [...new Set(claims.map((c) => c.step))];
  const res = await invokeLLM({
    task: "outreach",
    workspaceId,
    maxTokens: Math.min(8000, 800 + claims.length * 80 + emails.length * 500),
    messages: [
      { role: "system", content: SYSTEM },
      {
        role: "user",
        content:
          `Facts about the sender:\n<<FACTS\n${senderFacts.slice(0, 14_000) || "(none given)"}\nFACTS>>\n\n` +
          (brief ? `${brief}\n\n` : "") +
          `The emails:\n${emails.map((i) => `### Email ${i + 1}\nSubject: ${String(steps[i].subject ?? "")}\n\n${String(steps[i].body ?? "")}`).join("\n\n")}\n\n` +
          `Sentences to check:\n${claims.map((c, i) => `${i + 1}. (email ${c.step + 1}, ${c.field}${refused.has(c.text) ? "; already checked, the facts do not say it: leave its support empty and write its email again" : ""}) ${c.text}`).join("\n")}`,
      },
    ],
    outputSchema: {
      name: "claim_check",
      schema: {
        type: "object",
        properties: {
          support: {
            type: "array",
            items: { type: "object", properties: { n: { type: "integer" }, words: { type: "string" } }, required: ["n", "words"] },
          },
          emails: {
            type: "array",
            items: { type: "object", properties: { email: { type: "integer" }, subject: { type: "string" }, body: { type: "string" } }, required: ["email", "subject", "body"] },
          },
        },
        required: ["support", "emails"],
      },
    },
  });
  const raw = res.choices[0]?.message?.content;
  const parsed = JSON.parse(typeof raw === "string" ? raw : "{}") as { support?: unknown; emails?: unknown };
  const list = (x: unknown) => (Array.isArray(x) ? x : []).filter((a): a is Record<string, unknown> => !!a && typeof a === "object");
  return {
    support: new Map(list(parsed.support).map((a) => [Number(a.n), String(a.words ?? "")])),
    emails: new Map(list(parsed.emails).map((a) => [Number(a.email) - 1, { subject: humanizeAiCopy(String(a.subject ?? "")), body: humanizeAiCopy(String(a.body ?? "")) }])),
  };
}

const TRIES = 2;

export async function fixUnbackedClaims<S extends Step>(args: {
  workspaceId: number;
  steps: S[];
  /** What the writer was told about the sender and the campaign. Only this backs a claim up. */
  senderFacts: string;
  /** The prospect's notes: numbers in them are not made up, but they prove nothing about the sender. */
  prospectNotes?: string;
  /** What the campaign offers, so a rewritten email stays on it. */
  brief?: string;
}): Promise<ClaimCheck<S>> {
  const steps = args.steps.slice();
  /** Sentences the facts were found to back up, by their exact words. */
  const backed = new Set<string>();
  /** Sentences the model called backed up, or left alone, and the facts do not. Said on the next try, or it does the same again. */
  const refused = new Set<string>();
  const fixed = new Map<number, string[]>();
  const open = () => findClaims(steps, args.senderFacts, args.prospectNotes).filter((c) => !backed.has(c.text));
  let left = open();
  const found = left.length;
  let error: string | undefined;

  for (let t = 0; t < TRIES && left.length; t++) {
    try {
      const claims = left;
      const a = await askOnce(args.workspaceId, steps, claims, refused, args.senderFacts, args.brief ?? "");
      claims.forEach((c, i) => { if (isBacked(c, a.support.get(i + 1) ?? "", args.senderFacts)) backed.add(c.text); else refused.add(c.text); });
      for (const step of new Set(claims.filter((c) => !backed.has(c.text)).map((c) => c.step))) {
        const next = a.emails.get(step);
        if (!next || !usable(steps[step], next)) continue;
        // Taken even when it is not clean yet: the second try starts from the better text.
        fixed.set(step, [...(fixed.get(step) ?? []), ...claims.filter((c) => c.step === step && !backed.has(c.text)).map((c) => c.text)]);
        steps[step] = { ...steps[step], subject: next.subject, body: next.body };
      }
      error = undefined;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    left = open();
  }
  return {
    steps, found, backed: backed.size, left, error,
    fixed: [...fixed].sort((x, y) => x[0] - y[0]).map(([step, claims]) => ({ step, claims: [...new Set(claims)] })),
  };
}

/** One line for the hold: the sentence a person has to look at. */
export function claimHoldReason(left: Claim[]): string {
  if (!left.length) return "";
  const more = left.length > 1 ? ` (and ${left.length - 1} more)` : "";
  return `Nothing in your company profile, knowledge base or campaign backs up "${left[0].text.slice(0, 260)}"${more}`.slice(0, 500);
}
