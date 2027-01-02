/**
 * What somebody selling a thing has to know about it (owner, 2027-01-02:
 * "make the knowledge base … much more robust so that Velocity "knows" much
 * more about the products and services being sold").
 *
 * Until then a product had a description, a price and whatever its documents
 * happened to say. Nothing asked for the rest, so nobody could tell what the
 * AI didn't know. Each topic here is one question a person answers once, for
 * one product or for the company; the writers are given the answers, and the
 * page shows which are still missing.
 *
 * Shared: the page asks them, the writers read them, the count is the same.
 */
type Words = { label: string; ask: string };
export type KnowledgeTopic = {
  key: string;
  /** How it is asked about the company, and about one product. Null: not asked there. */
  company: Words | null;
  product: Words | null;
  /** Good to have, and not counted as missing. */
  optional?: true;
};

const both = (label: string, product: string, company: string) => ({ product: { label, ask: product }, company: { label, ask: company } });

export const KNOWLEDGE_TOPICS = [
  { key: "about", product: null, company: { label: "Who you are", ask: "How long you have been going, who runs it, where you work, and what you are known for." } },
  { key: "problems", company: null, product: { label: "The problem it solves", ask: "What goes wrong for a buyer without it, and what makes them start looking for something?" } },
  { key: "included", product: { label: "What they get", ask: "Everything that is in it, part by part, in the words a buyer would use." }, company: { label: "What you offer", ask: "Each thing you sell in one line, and who it is for." } },
  { key: "plans", ...both("Plans, prices and terms", "What each plan costs and includes, set-up fees, length of contract, trials, and any discount that may be offered.", "Terms that hold for everything you sell: payment, length of contract, notice, refunds.") },
  { key: "start", ...both("Getting started", "What happens after they say yes: the steps, how long it takes, what they have to do, training and support.", "What happens after somebody says yes: who they deal with, how long it takes, support afterwards.") },
  { key: "different", ...both("Why this and not another", "What buyers compare it with, and what is honestly different.", "What people compare you with, and what is honestly different.") },
  { key: "proof", ...both("Proof you may use", "Customers you may name, results, quotes, awards, certificates. The AI claims no customer and no result that isn't written down.", "Customers you may name, results, quotes, awards, certificates. The AI claims no customer and no result that isn't written down.") },
  { key: "security", ...both("Security and technical questions", "Where data is kept, signing in, what it connects to, and the standards it meets or doesn't.", "Where data is kept, who can see it, and the standards you meet or don't.") },
  { key: "objections", ...both("Objections, and your answers", "What people say when they hesitate, and what you tell them.", "What people say when they hesitate about working with you, and what you tell them.") },
  { key: "buying", ...both("How they buy", "Who decides and who signs, purchasing rules, contract vehicles, when budgets are set, and the next step to offer.", "Who decides and who signs, purchasing rules, contract vehicles, and the next step to offer.") },
  { key: "fit", company: null, product: { label: "When it isn't right", ask: "Who shouldn't buy it, and what it doesn't do." } },
  { key: "never", optional: true, ...both("Never say", "Words, claims and promises the AI must not make about it, whatever somebody asks.", "Words, claims and promises the AI must not make, whatever somebody asks.") },
] as const satisfies readonly KnowledgeTopic[];

export type KnowledgeTopicKey = (typeof KNOWLEDGE_TOPICS)[number]["key"];
export const KNOWLEDGE_TOPIC_KEYS = KNOWLEDGE_TOPICS.map((t) => t.key) as [KnowledgeTopicKey, ...KnowledgeTopicKey[]];

/** Questions with their answers are kept beside the topics, under this one. */
export const QUESTION_TOPIC = "question";

export const TOPIC_MAX_CHARS = 2000;
export const QUESTION_MAX_CHARS = 300;
export const ANSWER_MAX_CHARS = 1500;
/** In a whole workspace. */
export const MAX_QUESTIONS = 500;

/** What is asked about the company (`product` false) or about one product. */
export function topicsFor(product: boolean): Array<Words & { key: KnowledgeTopicKey; optional: boolean }> {
  return (KNOWLEDGE_TOPICS as readonly KnowledgeTopic[]).flatMap((t) => {
    const words = product ? t.product : t.company;
    return words ? [{ key: t.key as KnowledgeTopicKey, optional: !!t.optional, ...words }] : [];
  });
}

/** What a topic is called where it is about the company, or about a product. */
export function topicLabel(key: string, product: boolean): string {
  return topicsFor(product).find((t) => t.key === key)?.label ?? topicsFor(!product).find((t) => t.key === key)?.label ?? key;
}

/** Where a missing thing is written: on this page, among the documents, or on the product's or the company's own page. */
export type MissingIn = "facts" | "documents" | "profile" | "audience";
export type KnowledgeCoverage = { known: number; of: number; missing: Array<{ key: string; label: string; in: MissingIn }> };

/** How much is known of what there is to know, and what isn't. */
export function knowledgeCoverage(what: {
  product: boolean;
  topics: Iterable<string>;
  /** Documents that are read and in use. */
  documents: number;
  /** What the product's page or the company's settings say already. */
  profile: { valueProposition?: string | null; description?: string | null; price?: string; link?: boolean; audience?: boolean };
}): KnowledgeCoverage {
  const has = new Set(what.topics);
  const { profile } = what;
  const things: Array<{ key: string; label: string; in: MissingIn; known: boolean }> = [
    { key: "value", label: "What it does for the buyer", in: "profile", known: !!profile.valueProposition?.trim() },
    { key: "description", label: what.product ? "A description" : "What the company does", in: "profile", known: !!profile.description?.trim() },
    ...(what.product ? [
      { key: "price", label: "A price", in: "profile" as const, known: !!profile.price },
      { key: "link", label: "A website or a link to send", in: "profile" as const, known: !!profile.link },
      { key: "audience", label: "Who it is for", in: "audience" as const, known: !!profile.audience },
    ] : []),
    ...topicsFor(what.product).filter((t) => !t.optional).map((t) => ({ key: t.key as string, label: t.label, in: "facts" as const, known: has.has(t.key) })),
    { key: "documents", label: "A document or web page", in: "documents", known: what.documents > 0 },
  ];
  if (!what.product) things[0].label = "What you do for your customers";
  return { known: things.filter((t) => t.known).length, of: things.length, missing: things.filter((t) => !t.known).map(({ key, label, in: where }) => ({ key, label, in: where })) };
}
