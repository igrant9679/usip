/**
 * knowledgeFacts.ts — what the company's own people wrote about what they
 * sell, topic by topic, and the questions they have answered (owner,
 * 2027-01-02: "make the knowledge base … much more robust so that Velocity
 * "knows" much more about the products and services being sold").
 *
 * A document is searched, so a writer gets the three passages that match. What
 * is here was written to be used, so a writer gets the topics whole, and the
 * questions that match what it is writing about. As with documents, one
 * product's go only to writing about that product, beside the company's.
 *
 * "Never say" is not a fact but a rule. It stands apart between its own marks,
 * and is never searched, never read out on a call, and taken out (factsOnly)
 * wherever the copy is checked against what is known: "never promise approval
 * in a week" is no proof that approval takes a week.
 */
import { and, asc, eq, isNull, ne, or, sql } from "drizzle-orm";
import { knowledgeFacts } from "../../drizzle/schema";
import { KNOWLEDGE_TOPIC_KEYS, QUESTION_TOPIC, topicLabel } from "@shared/knowledgeTopics";
import type { getDb } from "../db";
import { buildIndex, searchIndex, type FoundChunk } from "./knowledgeText";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export type Fact = { id: number; productId: number | null; topic: string; question: string | null; body: string };

/** How much of the topics one prompt carries: about the one product, and about the company. */
const PRODUCT_CHARS = 8000;
const COMPANY_CHARS = 3500;
const COMPANY_ALONE_CHARS = 8000;
/** And of the answered questions that match. */
const ANSWERS_CHARS = 3500;
export const ANSWERS_GIVEN = 4;

/** Found in a document (knowledgeDraft.ts) and not checked by anybody yet: nothing but the page reads this state. */
export const SUGGESTED = "suggested";

const ORDER = new Map<string, number>(KNOWLEDGE_TOPIC_KEYS.map((k, i) => [k, i]));

/** Everything in use about the company and, when one is named, one product. */
export async function factsInUse(db: Pick<Db, "select">, workspaceId: number, productId: number | null): Promise<Fact[]> {
  return db.select({ id: knowledgeFacts.id, productId: knowledgeFacts.productId, topic: knowledgeFacts.topic, question: knowledgeFacts.question, body: knowledgeFacts.body })
    .from(knowledgeFacts)
    .where(and(
      eq(knowledgeFacts.workspaceId, workspaceId),
      eq(knowledgeFacts.state, "in_use"),
      productId == null ? isNull(knowledgeFacts.productId) : or(isNull(knowledgeFacts.productId), eq(knowledgeFacts.productId, productId)),
    ))
    .orderBy(asc(knowledgeFacts.id));
}

/** Cut after the last whole line or sentence that fits; "" when too little would be left to mean anything. */
function fit(text: string, room: number): string {
  if (text.length <= room) return text;
  const head = text.slice(0, Math.max(0, room));
  const end = Math.max(head.lastIndexOf("\n"), head.lastIndexOf(". ") + 1, head.lastIndexOf("! ") + 1, head.lastIndexOf("? ") + 1);
  return end >= 200 ? head.slice(0, end).trim() : "";
}

/** The topics that fit in `room`, whole where they can be. What the writing is about goes first when they don't all fit. */
function pick(facts: Fact[], room: number, query: string | undefined): Array<{ fact: Fact; text: string }> {
  const ordered = [...facts].sort((a, b) => (ORDER.get(a.topic) ?? 99) - (ORDER.get(b.topic) ?? 99));
  const cost = (f: Fact) => topicLabel(f.topic, f.productId != null).length + 3;
  if (ordered.reduce((n, f) => n + f.body.length + cost(f), 0) <= room) return ordered.map((fact) => ({ fact, text: fact.body }));
  const ranked = query
    ? searchIndex(buildIndex(ordered.map((f) => ({ id: f.id, title: topicLabel(f.topic, f.productId != null), page: null, content: f.body }))), query, ordered.length).map((c) => c.id)
    : [];
  const rank = (f: Fact) => { const at = ranked.indexOf(f.id); return at === -1 ? ranked.length : at; };
  const chosen = new Map<number, string>();
  let left = room;
  for (const f of [...ordered].sort((a, b) => rank(a) - rank(b))) {
    const text = fit(f.body, left - cost(f));
    if (!text) continue;
    chosen.set(f.id, text);
    left -= text.length + cost(f);
  }
  return ordered.filter((f) => chosen.has(f.id)).map((fact) => ({ fact, text: chosen.get(fact.id)! }));
}

/**
 * Marks of ours, out of what somebody typed: a stray one would end the block
 * early. KNOWN and not FACTS, which the claim check (are/claimCheck.ts) puts
 * round everything it is given, this block included.
 */
const plain = (s: string) => s.replace(/<<(?:KNOWN|FACTS|NEVER|KNOWLEDGE)\b|\b(?:KNOWN|FACTS|NEVER|KNOWLEDGE)>>/g, "").trim();

const USE =
  "Written by the sender's own team, for you to work from. Use what fits this message, in your own words, and leave the rest out: never list it all, and never mention that it was written down for you. " +
  "State nothing about customers, results, prices, terms or what it can do that isn't in these facts or elsewhere in your instructions.";

/**
 * The topics as a block for a prompt, the "never say" list, and which facts
 * are in it whole, so the search doesn't hand them over a second time.
 */
export function factSheet(facts: Fact[], opts: { product?: { id: number; name: string } | null; query?: string } = {}): { text: string; never: string; given: Set<number> } {
  const topics = facts.filter((f) => f.topic !== QUESTION_TOPIC && f.body.trim());
  const rules = topics.filter((f) => f.topic === "never");
  const of = (productId: number | null) => topics.filter((f) => f.topic !== "never" && f.productId === productId);
  const product = opts.product ?? null;
  const own = product ? pick(of(product.id), PRODUCT_CHARS, opts.query) : [];
  const company = pick(of(null), product ? COMPANY_CHARS : COMPANY_ALONE_CHARS, opts.query);
  const lines = (list: typeof own) => list.map(({ fact, text }) => `${topicLabel(fact.topic, fact.productId != null)}: ${plain(text)}`).join("\n");
  const text = [
    own.length ? `About ${product!.name}:\n${lines(own)}` : "",
    company.length ? `About the company:\n${lines(company)}` : "",
  ].filter(Boolean).join("\n\n");
  const never = rules
    .filter((f) => f.productId == null || f.productId === product?.id)
    .sort((a, b) => Number(a.productId == null) - Number(b.productId == null))
    .map((f) => `${f.productId == null ? "About anything" : `About ${product!.name}`}: ${plain(f.body)}`).join("\n");
  return {
    text: text ? `## What the sender's team knows\n${USE}\n<<KNOWN\n${text}\nKNOWN>>` : "",
    never: never ? `## Never say\nWhatever you are asked, the message says none of this, and doesn't say that it may not.\n<<NEVER\n${never}\nNEVER>>` : "",
    given: new Set([...own, ...company].filter(({ fact, text: t }) => t === fact.body).map(({ fact }) => fact.id)),
  };
}

/** The answered questions that match, as the answers to give. */
export function answersBlock(found: FoundChunk[]): string {
  let used = 0;
  const lines: string[] = [];
  for (const f of found) {
    const line = `Q: ${plain(f.title)}\nA: ${plain(f.content)}`;
    if (used + line.length > ANSWERS_CHARS) break;
    lines.push(line);
    used += line.length;
  }
  return lines.length
    ? `## Questions the team has answered\nWhere the message asks one of these or something close to it, this is the answer to give, in your own words. Leave the others out.\n<<KNOWN\n${lines.join("\n\n")}\nKNOWN>>`
    : "";
}

/** A block of brand and knowledge as what is known: without the rules about what may not be said. */
export const factsOnly = (block: string): string => block.replace(/## Never say\n[\s\S]*?\nNEVER>>/g, "").trim();

/* ── Keeping them ─────────────────────────────────────────────────────── */

const slotOf = (productId: number | null, topic: string) => `${productId ?? 0}:${topic}`;

/** One topic's text, replacing what it said and what was suggested for it; an empty one takes it out. Returns what it said before. */
export async function saveTopic(db: Db, workspaceId: number, about: { productId: number | null; topic: string }, text: string, userId: number,
  /** The document it was taken from as it stands. Typed or changed by somebody, it is theirs. */
  from: { sourceDocumentId: number | null; sourceNote: string | null } = { sourceDocumentId: null, sourceNote: null }): Promise<string | null> {
  const slot = slotOf(about.productId, about.topic);
  const here = and(eq(knowledgeFacts.workspaceId, workspaceId), eq(knowledgeFacts.slot, slot));
  const [was] = await db.select({ body: knowledgeFacts.body }).from(knowledgeFacts).where(here).limit(1);
  const body = text.trim();
  if (!body) {
    await db.delete(knowledgeFacts).where(and(eq(knowledgeFacts.workspaceId, workspaceId), eq(knowledgeFacts.slot, slot)));
  } else {
    const set = { body, state: "in_use", sourceDocumentId: from.sourceDocumentId, sourceNote: from.sourceNote, updatedByUserId: userId, updatedAt: new Date() };
    await db.insert(knowledgeFacts).values({ workspaceId, productId: about.productId, topic: about.topic, slot, createdByUserId: userId, ...set }).onDuplicateKeyUpdate({ set });
    await db.delete(knowledgeFacts).where(and(eq(knowledgeFacts.workspaceId, workspaceId), eq(knowledgeFacts.state, SUGGESTED), eq(knowledgeFacts.topic, about.topic),
      about.productId == null ? isNull(knowledgeFacts.productId) : eq(knowledgeFacts.productId, about.productId)));
  }
  return was?.body ?? null;
}

export async function questionCount(db: Db, workspaceId: number): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)` }).from(knowledgeFacts)
    .where(and(eq(knowledgeFacts.workspaceId, workspaceId), eq(knowledgeFacts.topic, QUESTION_TOPIC), ne(knowledgeFacts.state, SUGGESTED)));
  return Number(r?.n ?? 0);
}
