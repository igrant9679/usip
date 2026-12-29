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
 * What still claims something after the last try is returned as `left`, and
 * the caller holds the sequence for a person.
 */
import { invokeLLM } from "../../_core/llm";
import { humanizeAiCopy, SENTENCE } from "../humanCopy";

type Step = { subject?: unknown; body?: unknown; channel?: unknown };
export type ClaimKind = "track_record" | "clients" | "others_results" | "figure" | "looked" | "material" | "law" | "promise" | "history" | "reader" | "terms";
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

const WE = String.raw`(?:we|i|our (?:team|firm|agency|company|consultants|experts|testers|engineers|specialists|people))`;
const HAVE = String.raw`(?:'ve| have|'d| had)?`;
const ADVERBS = String.raw`(?: (?:also|already|just|recently|often|regularly|routinely|consistently|successfully|typically|usually|previously|personally|directly|actually|now|both|all|once|even))*`;
const DID = String.raw`(?:helped|worked (?:with|alongside|for|on|through|in|across|at)|partnered|supported|served|guided|audited|remediated|migrated|modernized|saved|cut|reduced|delivered|completed|implemented|rolled out|deployed|built|automated|developed|transformed|increased|improved|doubled|tripled|trained|advised|fixed|tested|seen|saw|watched|done|shipped|launched|redesigned|streamlined|assisted|brought|taught|solved|handled|ran|led|used|spoken (?:to|with)|talked (?:to|with))`;
const ORG = String.raw`(?:orgs?|companies|company|firms?|banks?|lenders?|servicers?|insurers?|organi[sz]ations?|businesses|business|teams?|count(?:y|ies)|cit(?:y|ies)|agenc(?:y|ies)|nonprofits?|non-profits?|foundations?|charit(?:y|ies)|schools?|districts?|universit(?:y|ies)|colleges?|credit unions?|hospitals?|platforms?|vendors?|dealers?|dealerships?|institutions?|cios?|ctos?|cisos?|directors?|leaders?|peers|groups?)`;
const GOT = String.raw`(?:saw|seen|cut|reduced|saved|tackled|achieved|gained|freed|increased|doubled|tripled|improved|went from|reported|dropped|shaved|recovered|avoided|closed|eliminated|slashed|boosted|grew|discovered|uncovered|fixed|solved|resolved)`;
const THEIRS = String.raw`(?:web ?sites?|sites?|home ?pages?|pages?|portals?|apps?|pdfs?|documents?|forms?|scans?|barriers?|violations?|accessibility)`;
const MATERIAL = String.raw`(?:playbook|checklist|guide|template|white ?paper|e-?book|one-pager|toolkit|tool kit|benchmark|scorecard|cheat ?sheet|case stud(?:y|ies)|webinar|worksheet|roadmap template|handbook|primer|quick reference|(?:quick|useful|free|short|helpful|handy) resource)s?`;

const RULES: Array<{ kind: ClaimKind; re: RegExp }> = [
  // "We've helped", "our team recently audited". Not "we help": that says what the sender does.
  { kind: "track_record", re: new RegExp(String.raw`\b${WE}${HAVE}${ADVERBS} ${DID}\b(?! (?:your|you)\b)`, "i") },
  // "We've run dozens of audits". "We run audits" is what the sender does.
  { kind: "track_record", re: new RegExp(String.raw`\b${WE}(?:'ve| have)${ADVERBS} run\b(?! (?:your|you)\b)`, "i") },
  // "A team that has helped organizations", "somebody who's done this work", "deep experience auditing banks", "25 years in government".
  { kind: "track_record", re: new RegExp(String.raw`\b(?:team|people|testers?|experts?|specialists?|consultants?|someone|somebody|firm|agency|company|partner) (?:that|who)(?:'s|'ve| has| have)${ADVERBS} (?:${DID}|moved|taken|spent|been)\b`, "i") },
  { kind: "track_record", re: /\bexperience (?:helping|auditing|supporting|serving|guiding|advising|moving|taking|testing|working (?:with|for|across|in))\b|\b(?:done|seen|grounded|experience)\b[^.!?\n]{0,40}\bacross (?:multiple|many|several|various|different|other|government|federal)\b|\b\d+\+? years (?:in|with|working|helping)\b/i },
  // "...and has spent years working with banks".
  { kind: "track_record", re: /\b(?:has|have|we've|i've) (?:\w+ )?(?:spent|been)\b[^.!?\n]{0,30}\b(?:years|decades?)\b/i },
  // "We work with banks", "most lenders we talk to", but not "we work with your team" or "can we talk to…".
  { kind: "track_record", re: new RegExp(String.raw`(?<!\b(?:can|could|should|shall|may|might|would|if|when|once|before|until|how) )\b(?:we|i|our team|our firm)${ADVERBS} (?:work with|partner with|talk (?:to|with)|speak (?:to|with)|hear from) (?!you\b|your\b|whatever\b|what\b)`, "i") },
  { kind: "track_record", re: /\b(?:we're|we are|i'm|i am|we keep|i keep) (?:already |currently |also |consistently |now )*(?:seeing|hearing|helping|working with|supporting|finding)\b/i },
  { kind: "track_record", re: /\b(?:track record|proven results?|success stor(?:y|ies)|testimonials?|case stud(?:y|ies)|data point|proof point|(?:in|from) our (?:experience|work with|recent work))\b/i },
  { kind: "clients", re: /\bour (?:[\w-]+ ){0,3}(?:clients?|customers?|partners)\b|\b(?:clients?|customers?) (?:of ours|we)\b|\b(?:one|another|a (?:recent|past|current|similar)) (?:[\w-]+ ){0,3}client\b/i },
  // "The question audit clients ask most", "what clients worry about". Not "your clients".
  { kind: "clients", re: /(?<!\b(?:your|their) )\b(?:audit|past|former|existing|previous|other|some|many|most|several|recent) (?:[\w-]+ )?clients?\b|(?<!\b(?:your|their|the) )\bclients? (?:\w+ )?(?:ask|asks|asked|worry|worries|raise|raises|say|says|tell|tells|told|want|wants|find|finds|see|choose)\b/i },
  // "Most IT directors ask the same thing", "how other credit unions use those findings".
  { kind: "track_record", re: new RegExp(String.raw`\b(?:most|many|some|other) (?:[\w-]+ ){0,3}${ORG} (?:first |always |usually |often |still |typically |only |never |don't |do not |just )*(?:ask|worry|wonder|realize|realise|tell|told|skip|miss|overlook|ignore|neglect|find|discover|catch|struggle|hesitate|get|face|check|haven't|have not|have never)\b|\bhow other (?:[\w-]+ ){0,2}${ORG}\b|\b${ORG}(?: [\w-]+){0,3} (?:rarely|seldom|hardly ever)\b|\ba typical (?:[\w-]+ ){0,3}${ORG} (?:finds?|sees?|gets?)\b|\bon most (?:[\w-]+ ){0,3}(?:web ?)?(?:sites?|platforms?|portals?|apps?)\b`, "i") },
  // "Most IT teams don't have visibility there", "for most financial services firms", "most audits find at least one". Asked as a question it claims nothing.
  { kind: "track_record", re: new RegExp(String.raw`^(?![^\n]*\?["')\]]*$)[^\n]*\bmost (?!(?:on|in|to|for|at|from|about|when|by|with|and|or) )(?:[\w-]+ ){0,3}(?:${ORG}|audits?)\b`, "i") },
  // "One concern we hear", "here's what worries most IT directors".
  { kind: "track_record", re: /\b(?:things?|concerns?|worr(?:y|ies)|questions?|objections?|myths?) (?:that )?(?:we|i)(?:'ve)? (?:often |always |usually |commonly )?(?:hear|heard|get|see)\b|\bworries (?:most|many|some|a lot of)\b/i },
  // "We specialize in modernization for banks": who the sender is known for serving.
  { kind: "track_record", re: new RegExp(String.raw`\b${WE}${ADVERBS} speciali[sz]es? in\b[^.!?\n]*\b(?:for|with)\b`, "i") },
  // "The same rigor government clients depend on", "the standards regulators expect".
  { kind: "track_record", re: /\b(?:standards?|rigou?r|process|quality|scrutiny|assessment)\b[^.!?\n]{0,60}\b(?:clients?|regulators?|institutions?|banks?|insurers?|lenders?) (?:expects?|demands?|rel(?:y|ies) on|depends? on|requires?|trusts?|uses?)\b/i },
  // "What we typically find", and "a barrier Marlow Studio finds all the time", read as "we finds".
  { kind: "track_record", re: /\bwe (?:typically|usually|often|commonly|always|regularly|frequently) (?:find|see|uncover|catch|hear)s?\b|\bwe (?:find|see|hear)s? (?:it |this |these |them )?(?:often|everywhere|constantly|regularly|all the time|every time|again and again|the most|most)\b|\bwe (?:encounter|run into|come across)s?\b/i },
  // "We're based in Marlow and work regularly with lenders".
  { kind: "track_record", re: /\b(?:we're|we are) [^.!?\n]{0,60}\band (?:\w+ly )?work (?:\w+ly )?with (?!you\b|your\b)|\bwe work \w+ly with (?!you\b|your\b)/i },
  // "Those standards apply to anything you publish": which rules bind the reader is not the model's to say.
  { kind: "law", re: /^(?![^\n]*\?["')\]]*$)[^\n]*\b(?:standards?|laws?|rules?|regulations?|requirements?)\b[^.!?\n]{0,30}\b(?:appl(?:y|ies) to|cover|covers|bind|binds) (?:you|your|anything|everything|any|every|all|\{\{company\}\})/i },
  // "The audit we discussed", "back to our earlier conversation".
  { kind: "history", re: /\b(?:we|you and i)(?:'ve| have)? (?:already |recently |previously |briefly )?(?:discussed|spoke|spoken|talked|chatted|met)\b|\b(?:our|my) (?:earlier|last|previous|recent|prior|first) (?:conversation|call|chat|discussion|meeting)s?\b|\b(?:following up on|follow up on|back to|checking in on|picking up) (?:the|our) (?:[\w-]+ ){0,4}(?:conversation|call|chat|discussion|meeting)\b/i },
  { kind: "history", re: /\b(?:since|after|when) we (?:last )?(?:connected|spoke|talked|met|chatted)\b|\bwe last (?:connected|spoke|talked|met|chatted)\b/i },
  // "Thanks for the time and openness", to somebody who never answered.
  { kind: "history", re: /\b(?:thanks?(?: you| again)?|thank [\w{}]+|appreciate)(?: so much)?(?: for)? (?:the|your|their) (?:time and |time, )?(?:openness|interest|reply|response|conversation|chat|call|meeting|feedback)\b|\bappreciate you taking\b/i },
  // "Cuts implementation costs and risk significantly", said as a fact. A question promises nothing.
  { kind: "promise", re: /^(?![^\n]*\?["')\]]*$)[^\n]*\b(?:(?:cuts?|reduces?|lowers?|shrinks?|slashes|saves?|prevents?|minimi[sz]es?|eliminates?)\b[^.!?\n]{0,45}\b(?:costs?|risks?|exposure|tickets?|complaints?|lawsuits?|friction|spend|spending|money)|(?:increases?|raises?|boosts?|grows?|improves?|drives?|lifts?)\b[^.!?\n]{0,45}\b(?:revenue|conversions?|retention|sales|roi|donations?|satisfaction|seo|completion)|(?:surfaces?|finds?|unlocks?|delivers?|brings?)\b[^.!?\n]{0,30}\bsavings)\b/i },
  // "Which means fewer support tickets", "costs less than fixing it later", "cuts decision time in half".
  { kind: "promise", re: /^(?![^\n]*\?["')\]]*$)[^\n]*\b(?:fewer (?:\w+ )?(?:tickets?|complaints?|calls?|lawsuits?|errors?)|costs? (?:far |much |way )?less|(?:prevents?|avoids?) (?:\w+ )?(?:expensive|costly|costlier)|(?:a )?fraction of (?:the |a |what )?|cheaper (?:now|today|than)|(?:cuts?|reduces?|slashes|shaves?|saves?)\b[^.!?\n]{0,40}\b(?:in half|(?:hours|days|weeks|months)))\b/i },
  // The same thing the other way round: "users stay longer, compliance risk drops, reputation strengthens".
  { kind: "promise", re: /^(?![^\n]*\?["')\]]*$)[^\n]*\b(?:(?:risks?|costs?|exposure|complaints?|churn|abandonment|tickets?) (?:\w+ )?(?:drops?|falls?|shrinks?|decreases?|disappears?|goes (?:down|away)|go (?:down|away))|(?:users?|visitors?|members?|customers?|borrowers?|donors?|people|they) (?:will )?(?:stay|convert|return|come back|give|donate|engage|buy)\b[^.!?\n]{0,25}\b(?:longer|more|better|faster)|(?:trust|reputation|brand|story|loyalty|engagement|retention|conversions?)\b[^.!?,;\n]{0,25} (?:strengthens?|grows?|rises?|climbs?|goes up|go up))\b/i },
  // "Built to withstand scrutiny", "holds up under review".
  { kind: "promise", re: /\b(?:withstands?|(?:stands?|holds?) up (?:to|under))\b/i },
  // "Three software firms cut…", "similar banks saw…", "one lender we know reduced…".
  { kind: "others_results", re: new RegExp(String.raw`\b(?:similar|comparable|other|peer|several|some|many|most|two|three|four|five|six|dozens of|a few|a|an|one|another|\d+) (?:[\w-]+ ){0,5}${ORG}(?: [\w',-]+){0,7}? ${GOT}\b`, "i") },
  // "I looked at your site", "we found three barriers on your homepage".
  { kind: "looked", re: new RegExp(String.raw`\b${WE}${HAVE}${ADVERBS} (?:looked|ran|scanned|tested|checked|reviewed|audited|analy[sz]ed|noticed|spotted|found|read|saw|seen|came across|visited|browsed|went through|tried)\b[^.!?\n]{0,80}\b${THEIRS}\b`, "i") },
  // "Your portal has barriers", said as a fact. Not "may have", "if your portal has", or a question.
  { kind: "looked", re: new RegExp(String.raw`^(?![^.!?\n]*\b(?:if|whether|may|might|could|can|likely|probably|perhaps|often|usually|sometimes|chances are)\b)[^.!?\n]*\byour (?:[\w'-]+ ){0,3}${THEIRS}(?: [\w'-]+){0,3}? (?:has|have|fails?|isn't|aren't|is not|are not|doesn't|don't|does not|do not|lacks?|contains?|violates?)\b[^?\n]*$`, "i") },
  // "It signals to borrowers that you don't care about inclusion".
  { kind: "looked", re: /^(?![^\n]*\?["')\]]*$)[^\n]*\b(?:you|your (?:organi[sz]ation|company|firm|team|bank)|\{\{company\}\}|an organi[sz]ation) (?:don't|doesn't|do not|does not) (?:care|prioriti[sz]e|invest|value)\b/i },
  // "Most IT directors tell us", "we see it often", "we hear this a lot".
  { kind: "track_record", re: /\b(?:tell|told|ask|asked) (?:us|me)\b(?! (?:if|whether|what|when|how|which|where|about your)\b)/i },
  { kind: "track_record", re: new RegExp(String.raw`(?<!\b(?:can|could|should|shall|may|might|would|if|when|once|before|until|how) )\bwe${ADVERBS} (?:see|hear|find) (?:it|this|that|these|the same|many|most|a lot|often|plenty|more and more)\b`, "i") },
  // "Most platforms we audit", "barriers we find at servicers like yours".
  { kind: "track_record", re: new RegExp(String.raw`\b${ORG} (?:that )?we(?:'ve)?${ADVERBS} (?:audit|test|review|help|serve|support|see|run|meet|assess|check|find|visit)(?:ed)?\b|\bwe${ADVERBS} (?:find|see|catch|uncover|fix)s? (?:most |often )?(?:(?:at|in|across|on|for) (?!your\b|you\b|the\b|an?\b|our\b)|with (?=(?:[\w-]+ ){0,3}${ORG}\b))`, "i") },
  { kind: "material", re: /\bsample (?:[\w-]+ )?(?:reports?|audits?|findings|scopes?|results|roadmaps?)\b/i },
  // Something to send that the sender may not have.
  { kind: "material", re: new RegExp(String.raw`\b(?:send|sending|sent|share|sharing|shared|attach|attached|attaching|put together|pulled together|drop|dropping|pass(?:ing)? along|here's|here is|here are|grab|download|created|wrote|built|made|have|we've got|our|my)\b[^.!?\n]{0,60}?\b${MATERIAL}\b`, "i") },
];

/**
 * A law or a regulator, by name. The model ties whichever one it knows from
 * the reader's industry to whatever is on offer ("CFPB scrutiny on digital
 * accessibility"), so one is only said when the sender's own text names it.
 */
const LAWS = /\b(?:CFPB|ADA|DOJ|FTC|SEC|HUD|FDIC|NCUA|OCC|IRS|HIPAA|GLBA|SOX|GDPR|CCPA|FERPA|PCI|Americans with Disabilities Act|Department of Justice|[Ff]air (?:[Hh]ousing|[Ll]ending)|Title (?:I{1,3}|IV|VI|IX)|Section \d{3,4})\b/g;

/** "This may be my last note", said before the last one. Not "my last note", which is the one before. */
const LAST = /\bthis (?:is|may be|might be|could be|will be) (?:my |the |our )?(?:last|final)\b|\b(?:one|a) (?:last|final) (?:note|check|check-in|offer|outreach|message|time|email|try)\b|\bfinal (?:check|note|message|email|outreach)\b|\blast time (?:i|we|i'll|we'll)\b|^last (?:message|note|email|one)\b/i;

/** Contact details are the sender's to give: a model asked to close politely will make an address up. */
const CONTACT = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+|\+?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/g;

/** A price or a guarantee the sender would have to keep. Only said when the sender's own text says it. */
const TERMS = /\b(?:fixed[- ](?:scope|price|fee|cost)|flat fee|free (?:audit|assessment|scan|trial|review|consult\w*)|no (?:hidden|surprise|extra) (?:costs?|fees?|charges?)|guarantee[ds]?|money[- ]back|no (?:obligation|commitment))\b/gi;

/** Figures a reader would take as a result, or as something we know about them: 40%, 3x, $20,000, 1 in 4, "50+ exchanges", "saved 12 hours". Not "15 minutes" or "WCAG 2.1". */
const FIGURE = /\d[\d,.]*\s?(?:%|percent\b)|\b\d+(?:\.\d+)?x\b|\$\s?\d[\d,.]*|\b\d+ (?:out of|in) (?:every )?\d+\b|\b\d[\d,.]*\+(?= [a-z])/gi;
const CROWD = /\b(?:dozens|hundreds|thousands|millions) of (?!(?:other |different |individual )?(?:WCAG|checkpoints?|criteria|standards?|checks|rules|tests|items|things|ways)\b)[\w-]+/i;
const TIME_SAVED = /\b(?:cut|cuts|cutting|reduc\w+|sav(?:e|es|ed|ing)|freed?|freeing|shav\w+|from)\b[^.!?\n]{0,50}?\b(\d[\d,.]*|two|three|four|five|six|eight|ten|twelve) (?:full-time |extra )?(?:hours?|days?|weeks?|months?|engineers?|people|staff|ftes?)\b/i;

const digits = (s: string) => s.replace(/[^\d.]/g, "").replace(/^\.+|\.+$/g, "");
const flat = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^a-z0-9%$.']+/g, " ").replace(/\s+/g, " ").trim();

/** Every number written in the text, as digits. */
function numbersIn(text: string): Set<string> {
  return new Set((text.match(/\d[\d,.]*/g) ?? []).map(digits).filter(Boolean));
}

/**
 * Names in our own guesses about the reader, as pairs of capitalised words.
 * The enrichment model wrote that an insurer owns three brands it does not
 * own, and the writer said so to its IT director. A pair the sender's facts or
 * the reader's own details also have is not a guess.
 */
function guessedNames(guesses: string, facts: string): string[] {
  const has = ` ${flat(facts)} `;
  // "As IT Director" opens a sentence, and "IT Directors" is the job title we were given.
  const known = (pair: string) => has.includes(` ${flat(pair).replace(/s$/, "")}`);
  // "DeFi", "DoD": a word spelled like a name is one, on its own.
  const out = new Set((guesses.match(/\b[A-Z][a-z]+[A-Z]\w*/g) ?? []).filter((w) => !has.includes(` ${flat(w)} `)));
  for (const run of guesses.match(/\b[A-Z][\w&'-]*(?: (?:of |and |& )?[A-Z][\w&'-]*)+/g) ?? []) {
    const w = run.split(" ");
    // "Pinebrook Bank's portal" names the company we know, not something else of theirs.
    for (let i = 0; i < w.length; i++) w[i] = w[i].replace(/'s?$/, "");
    for (let i = 0; i + 1 < w.length; i++) {
      if (!/^[A-Z]/.test(w[i]) || !/^[A-Z]/.test(w[i + 1]) || /^(?:A|An|As|At|By|For|From|If|In|Its|Likely|On|Our|The|Their|This|To|When|While|With)$/.test(w[i])) continue;
      const pair = `${w[i]} ${w[i + 1]}`;
      if (!known(pair)) out.add(pair);
    }
  }
  return [...out];
}

/**
 * The sender under its own name is still the sender: "Marlow Studio has worked
 * with lenders for years" is the claim "we have worked with lenders" is. The
 * name is the one services/brandContext gives the writer.
 */
function asWe(s: string, sender: string): string {
  if (!sender) return s;
  const name = sender.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return s
    .replace(new RegExp(String.raw`\b${name}'s(?!\w)`, "g"), "our")
    .replace(new RegExp(String.raw`\b${name} has\b`, "g"), "we have")
    .replace(new RegExp(String.raw`\b${name} is\b`, "g"), "we are")
    .replace(new RegExp(String.raw`\b${name}(?!\w)`, "g"), "we");
}

type Known = { numbers: Set<string>; senderFacts: string; allFacts: string; sender: string; guessed: string[] };

function kindOf(sentence: string, { numbers: known, senderFacts, allFacts, sender, guessed }: Known): ClaimKind | null {
  const s = asWe(sentence.replace(/[‘’]/g, "'"), sender);
  for (const r of RULES) if (r.re.test(s)) return r.kind;
  // A figure the writer was given (the market research has some) is not made up.
  const figures = s.match(FIGURE) ?? [];
  if (figures.some((f) => [...numbersIn(f)].some((n) => !known.has(n)))) return "figure";
  if (TIME_SAVED.test(s)) return "figure";
  // "For a platform serving hundreds of dealers": a size nobody gave the writer.
  const crowd = s.match(CROWD)?.[0].toLowerCase();
  if (crowd && !allFacts.toLowerCase().includes(crowd)) return "figure";
  if ((s.match(LAWS) ?? []).some((l) => !senderFacts.includes(l))) return "law";
  if ([...(s.match(TERMS) ?? []), ...(s.match(CONTACT) ?? [])].some((t) => !flat(senderFacts).includes(flat(t)))) return "terms";
  if (guessed.some((g) => s.includes(g))) return "reader";
  return null;
}

/**
 * The sentences that claim something, in order. A number may come from what is
 * known about the prospect; a law has to be in the sender's own text, because
 * the notes are where the wrong ones come from. `guesses` are the notes nobody
 * checked: a name or a number that is only there is not known.
 */
export function findClaims(steps: Step[], senderFacts = "", prospectFacts = "", guesses = ""): Claim[] {
  const allFacts = `${senderFacts}\n${prospectFacts}`;
  const known: Known = {
    numbers: numbersIn(allFacts), senderFacts, allFacts, guessed: guessedNames(guesses, allFacts),
    sender: /^- Company: (.+)$/m.exec(senderFacts)?.[1].trim() ?? "",
  };
  const out: Claim[] = [];
  steps.forEach((st, step) => {
    const more = steps.slice(step + 1).some((x) => !x.channel || x.channel === "email");
    const kindAt = (s: string): ClaimKind | null => kindOf(s, known) ?? (more && LAST.test(s) ? "history" : null);
    const subject = String(st.subject ?? "");
    const k = subject ? kindAt(subject) : null;
    if (k) out.push({ step, field: "subject", start: 0, end: subject.length, text: subject, kind: k });
    const body = String(st.body ?? "");
    for (const m of body.matchAll(SENTENCE)) {
      const kind = kindAt(m[0]);
      if (kind) out.push({ step, field: "body", start: m.index!, end: m.index! + m[0].length, text: m[0], kind });
    }
  });
  return out;
}

/* ── Putting them right ─────────────────────────────────────────────────── */

/** Work in one of these is not work in another. */
const SECTORS = [
  /\b(?:financ|bank|lend|mortgage|credit union|fintech|insur|trading)/i, /\b(?:health|hospital|medical)/i,
  /\b(?:government|federal|public sector|count(?:y|ies)\b|cit(?:y|ies)\b)/i, /\b(?:non-?profit|charit)/i,
  /\b(?:school|universit|college|education)/i, /\b(?:retail|dealer|automotive)/i,
];
/** The words that say what a sentence is about: not the ones any claim to experience has. */
const COMMON = /^(?:experi|organi|compan|client|custom|years|team|servic|busine|workin|worked|helped|helpin|across|their|there|which|where|about|these|those|other|every|combin|signif|founde|since|multip)/;
const topics = (s: string) => new Set((flat(s).match(/[a-z]{5,}/g) ?? []).map((w) => w.slice(0, 6)).filter((w) => !COMMON.test(w)));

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
  if (claim.kind === "law" || claim.kind === "terms" || claim.kind === "reader") return false;
  const s = flat(support);
  if (s.length < 12 || !flat(facts).includes(s)) return false;
  const have = numbersIn(facts);
  // The length of the call on offer is the ask, not part of the claim.
  const said = claim.text.replace(/\[[^\]]*\]\([^)]*\)/g, " ").replace(/\b\d+[- ]minutes?\b/gi, " ");
  if (![...numbersIn(said)].every((n) => have.has(n))) return false;
  if (claim.kind === "material") return new RegExp(String.raw`\b(?:${MATERIAL}|sample|reports?)\b`, "i").test(support);
  // What the sender says its work brings, in its own words, is the sender's to say.
  if (claim.kind === "promise") return /\b(?:costs?|risks?|exposure|sav(?:e|es|ing|ings)|revenue|retention|sales|roi|conversions?|donations?|tickets?|complaints?|friction)\b/i.test(support);
  if (claim.kind === "history") return /\b(?:met|spoke|spoken|talked|discussed|chatted|call|conversation|meeting)\b/i.test(support);
  // "25 years of combined experience" does not show that anybody "like yours"
  // was helped, or that the work was in the reader's sector.
  if (/\blike (?:yours|you|\{\{company\}\})/i.test(claim.text)) return false;
  if (SECTORS.some((r) => r.test(claim.text) && !r.test(support))) return false;
  const about = topics(support);
  return HAPPENED.test(support) && [...topics(claim.text)].some((w) => about.has(w));
}

/**
 * One instruction of the plan every prospect of a campaign shares, without
 * the claims nothing backs up. "Name the value: users stay longer, compliance
 * risk drops" was one line of a plan, and then a line in the sixth email to
 * all fifteen people; "a team that has helped organizations" was in the next.
 * A claim stays when one the sender's own text makes backs it up. An order to
 * thank people who have not answered goes, and so does one to call an email
 * the last when more follow: only that phrase, the rest of the line is fine.
 */
export function planText(plan: string, senderFacts: string, final = true): string {
  let text = plan.replace(/\b(?:thank|appreciate) (?:them|him|her|the reader|\{\w+\}) for [^,.;:]*(?:[,;:] (?:and )?|\.(?= |$) ?|$)/gi, "");
  if (!final) text = text.replace(/(?:,? and|,)? ?\b(?:note|say|mention|state|add|tell them|signal)(?: that)? (?:this|it) (?:is|may|might|could|will)\b[^,.;:]*\b(?:last|final)\b[^,.;:]*/gi, "");
  // "One barrier Marlow Studio typically finds, such as…" is a good step without who finds it.
  const sender = /^- Company: (.+)$/m.exec(senderFacts)?.[1].trim();
  const who = ["we", "the sender", ...(sender ? [sender.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")] : [])].join("|");
  text = text.replace(new RegExp(String.raw` (?:that )?(?:${who}) (?:typically|usually|often|commonly|always|regularly|frequently) (?:find|see|uncover|catch)s?\b`, "gi"), "");
  text = text.trim().replace(/^[a-z]/, (c) => c.toUpperCase());
  const own = findClaims([{ body: senderFacts }], senderFacts).map((c) => c.text);
  const has = (c: Claim) =>
    own.some((o) => isBacked(c, o, senderFacts)) ||
    // Something to send only has to be named, however the facts put it.
    (c.kind === "material" && (c.text.match(new RegExp(String.raw`\b${MATERIAL}\b`, "gi")) ?? []).some((m) => flat(senderFacts).includes(flat(m))));
  return findClaims([{ body: text }], senderFacts).filter((c) => !has(c))
    .reduceRight((t, c) => t.slice(0, c.start) + t.slice(c.end), text).replace(/[ \t]{2,}/g, " ").trim();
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
  "You edit sales emails so that they claim nothing untrue. You get facts about the sender, some of the sender's emails, and numbered sentences from them that seem to claim past work, clients, results, a figure, a law that applies to the reader, having looked at the reader's site, a document to send, a promised result, a price or guarantee, an earlier conversation, being the last email when more follow, or a guessed fact about the reader's company.\n" +
  'First, "support": for each numbered sentence, the exact words from the facts that say this happened or exists, copied letter for letter. What the sender offers, or is qualified in, does not show it has done it for anyone, so it is not support. Empty when the facts do not say so, which is usual.\n' +
  'Then, "emails": write again each email that has a sentence with empty support, whole, subject included. Take out every such claim and anything that leans on it. In its place say what the sender does or checks, explain why the subject matters, or ask the reader one good question.\n' +
  "In a rewritten email there is no promised result, price or guarantee, no client, example, similar company, result, number, law, regulator, guide or document that the facts do not name, nothing about having looked at or noticed something of theirs, no conversation with them, no saying that it is the last email, nothing about what clients or other organizations ask or worry about, and no \"we've helped\" or \"we're seeing\". Add no facts of your own.\n" +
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

const TRIES = 3;

export async function fixUnbackedClaims<S extends Step>(args: {
  workspaceId: number;
  steps: S[];
  /** What the writer was told about the sender and the campaign. Only this backs a claim up. */
  senderFacts: string;
  /** What is known about the prospect: numbers in it are not made up, but it proves nothing about the sender. */
  prospectFacts?: string;
  /** Our own unchecked notes about the prospect. A name that is only there is a guess. */
  guesses?: string;
  /** What the campaign offers, so a rewritten email stays on it. */
  brief?: string;
}): Promise<ClaimCheck<S>> {
  const steps = args.steps.slice();
  /** Sentences the facts were found to back up, by their exact words. */
  const backed = new Set<string>();
  /** Sentences the model called backed up, or left alone, and the facts do not. Said on the next try, or it does the same again. */
  const refused = new Set<string>();
  const fixed = new Map<number, string[]>();
  const open = () => findClaims(steps, args.senderFacts, args.prospectFacts, args.guesses).filter((c) => !backed.has(c.text));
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
        // Taken even when it is not clean yet: the next try starts from the better text.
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
