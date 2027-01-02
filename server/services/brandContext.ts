/**
 * buildBrandContext — the seller's OWN company + brand voice, formatted as a
 * prompt section for injection into AI outreach generators.
 *
 * Until now branding was dead-wired: brand_voice_profiles (tone, vocabulary,
 * avoidWords) was never read by any AI path, and there was no store at all for
 * the seller's company facts — every ARE/sequence/email prompt described the
 * PROSPECT's company and never ours, so generated copy couldn't say what we do
 * or in what voice. This helper is the single source that fixes that: every
 * AI outreach writer calls it and prepends the returned block.
 *
 * Sources (all per-workspace):
 *   - workspaces.name                       → company/sender name
 *   - workspace_settings.company*            → description, value prop, industry,
 *                                              website, keywords, topics (migr 0125)
 *   - brand_voice_profiles                   → tone, vocabulary, avoidWords, applyToAI
 *
 *   - the knowledge base (2026-10-05)       → workspace_settings.knowledgeSummary,
 *                                              plus passages matching opts.query
 *   - the one product the writing is about   → products (2027-01-01), its own
 *                                              overview and its own documents
 *   - what the team wrote about both         → knowledge_facts (2027-01-02),
 *                                              topic by topic, and the answered
 *                                              questions that match opts.query
 *
 * The brand_voice_profiles.applyToAI flag (default true) is the master gate
 * for branding: when a workspace turns it OFF, no company or voice block is
 * injected. Product knowledge is facts, not voice, so it still comes along
 * (each document has its own on/off in Settings → Knowledge base).
 * Returns "" (never throws) whenever there's nothing useful to add, so callers
 * can inject unconditionally: `system += brand ? \`\n\n${brand}\` : ""`.
 */
import { and, eq } from "drizzle-orm";
import { getDb } from "../db";
import { areCampaigns, workspaces, workspaceSettings, brandVoiceProfiles } from "../../drizzle/schema";
import { formatKnowledge } from "./knowledgeText";
import { searchKnowledge } from "./knowledgeSearch";
import { ANSWERS_GIVEN, answersBlock, factSheet, factsInUse } from "./knowledgeFacts";
import { productFactLines, productFacts, type ProductFacts } from "./productProfile";

/**
 * Which product the writing is about: named, or the one sold by the campaign
 * the person is in. Neither known means the company as a whole, and then no
 * product's own facts are given: a price from the wrong one is worse than none.
 */
export type WritesAbout = {
  productId?: number | null; campaignId?: number | null;
  /** An answer to somebody: one of the product's links may be the best part of it. */
  answering?: boolean;
};

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** As many as the pages take (client lib/brandWords): the AI got the first 20, and a word to avoid past that was never mentioned. */
const asList = (v: unknown, max = 50): string[] =>
  Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean).slice(0, max) : [];

/**
 * Put the sender's brand into a message list: appended to the first string
 * system message, or as a leading system message when there is none. The
 * mechanism behind InvokeParams.sendersBrand — see _core/llm.ts.
 */
export async function withSendersBrand<M extends { role: string; content: unknown }>(
  workspaceId: number,
  messages: M[],
  about: WritesAbout = {},
): Promise<M[]> {
  // The prompt itself is the question put to the knowledge base (2026-10-05):
  // whatever the writer is about, the passages that match it come along.
  const query = messages
    .filter((m) => m.role !== "system" && typeof m.content === "string")
    .map((m) => m.content as string)
    .join("\n")
    .slice(0, 8000);
  const given = messages.map((m) => (typeof m.content === "string" ? m.content : "")).join("\n");
  return appendSendersBrand(messages, await buildBrandContext(workspaceId, { ...(query ? { query } : {}), ...about, given }).catch(() => ""));
}

/** The pure half of withSendersBrand, so the placement rule is tested directly. */
export function appendSendersBrand<M extends { role: string; content: unknown }>(messages: M[], brand: string): M[] {
  if (!brand) return messages;
  const i = messages.findIndex((m) => m.role === "system" && typeof m.content === "string");
  if (i === -1) return [{ role: "system", content: brand } as unknown as M, ...messages];
  const out = messages.slice();
  out[i] = { ...out[i], content: `${out[i].content as string}\n\n${brand}` };
  return out;
}

/**
 * The knowledge base's part of the block (owner ask 2026-10-05): the
 * workspace's overview and the product's own, plus, when the caller says what
 * it is writing about, the passages from their documents that match. Then what
 * the team wrote about them, the questions it has answered that match, and
 * last what may not be said. "" when there is none of it.
 */
async function knowledgeBlock(db: Db, workspaceId: number, summary: string | null | undefined, query: string | undefined, product: ProductFacts | null): Promise<string> {
  const facts = await factsInUse(db, workspaceId, product?.id ?? null).catch((e) => { console.error("[BrandContext] reading the facts failed:", e); return []; });
  const sheet = factSheet(facts, { product, query });
  const find = (k: number, keep: Parameters<typeof searchKnowledge>[4]) => (query ? searchKnowledge(workspaceId, query, k, product?.id ?? null, keep) : []);
  const [passages, answers] = await Promise.all([
    // A topic that is in the sheet already isn't handed over twice; one that didn't fit may be found.
    find(3, (c) => !c.question && !(c.factId != null && sheet.given.has(c.factId))),
    find(ANSWERS_GIVEN, (c) => !!c.question),
  ]);
  return [
    formatKnowledge(summary, passages, 6000, product && { name: product.name, summary: product.knowledgeSummary }),
    sheet.text, answersBlock(answers), sheet.never,
  ].filter(Boolean).join("\n\n");
}

/** The product `about` comes down to, with its facts; null when there is none in particular. */
async function productAbout(db: Db, workspaceId: number, about: WritesAbout): Promise<ProductFacts | null> {
  let productId = about.productId ?? null;
  if (productId == null && about.campaignId != null) {
    const [c] = await db.select({ productId: areCampaigns.productId }).from(areCampaigns)
      .where(and(eq(areCampaigns.id, about.campaignId), eq(areCampaigns.workspaceId, workspaceId))).limit(1);
    productId = c?.productId ?? null;
  }
  return productFacts(db, workspaceId, productId);
}

/** What they were offered, as facts. A reply, or a note to a customer, can be about anything, so it doesn't say what to sell. */
function productBlock(p: ProductFacts, answering = false): string {
  return (
    `## What they were offered\n` +
    `The sender approached them about this ${p.kind === "service" ? "service" : "product"}. Where the message is about what is for sale, it is about this one: state nothing about it that ` +
    `isn't here or in the product knowledge, give no other price or link for it, and don't bring up anything else the company sells unless they asked about it.\n` +
    productFactLines(p) +
    // A video or a page says it better than a paragraph, and nothing asked a reply to use one (owner, 2027-01-01).
    (answering && p.links.length
      ? "\nWhere one of the links above answers what they asked, or shows what they said they would like to see, give that link in the reply: say what it is, with its address written out in full. Never more than one, and none where it answers nothing."
      : "")
  );
}

export async function buildBrandContext(
  workspaceId: number,
  opts: { query?: string } & WritesAbout & {
    /** What the prompt says already: a product described there isn't described again. */
    given?: string;
  } = {},
): Promise<string> {
  const db = await getDb();
  if (!db) return "";

  const [[ws], [s], [voice], product] = await Promise.all([
    db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, workspaceId)),
    db.select().from(workspaceSettings).where(eq(workspaceSettings.workspaceId, workspaceId)),
    db.select().from(brandVoiceProfiles).where(eq(brandVoiceProfiles.workspaceId, workspaceId)),
    // A failed look leaves the company's own facts, never a failed writer.
    productAbout(db, workspaceId, opts).catch(() => null),
  ]);

  // Product knowledge is facts, not voice: it is not behind applyToAI, and
  // each document has its own on/off in Settings → Knowledge base.
  const known = await knowledgeBlock(db, workspaceId, (s as { knowledgeSummary?: string | null } | undefined)?.knowledgeSummary, opts.query, product).catch(() => "");
  const knowledge = [product && !opts.given?.includes(productFactLines(product)) ? productBlock(product, opts.answering) : "", known].filter(Boolean).join("\n\n");

  // Master gate: an explicit applyToAI=false opts the workspace out of the
  // brand voice and company block.
  if (voice && voice.applyToAI === false) return knowledge;

  const name = (ws?.name ?? "").trim();
  const description = (s?.companyDescription ?? "").trim();
  const valueProp = (s?.valueProposition ?? "").trim();
  const industry = (s?.companyIndustry ?? "").trim();
  const website = (s?.companyWebsite ?? "").trim();
  const keywords = asList(s?.companyKeywords);
  const topics = asList(s?.companyTopics);

  const companyLines: string[] = [];
  if (name) companyLines.push(`- Company: ${name}`);
  if (industry) companyLines.push(`- Industry: ${industry}`);
  if (description) companyLines.push(`- What we do: ${description}`);
  if (valueProp) companyLines.push(`- Value proposition: ${valueProp}`);
  if (website) companyLines.push(`- Website: ${website}`);
  if (topics.length) companyLines.push(`- Themes to emphasise: ${topics.join(", ")}`);
  if (keywords.length) companyLines.push(`- Descriptive keywords: ${keywords.join(", ")}`);

  const vocab = asList(voice?.vocabulary);
  const avoid = asList(voice?.avoidWords);
  const tone = (voice?.tone ?? "").trim();
  const voiceLines: string[] = [];
  if (tone) voiceLines.push(`- Tone: ${tone}`);
  if (vocab.length) voiceLines.push(`- Prefer these words/phrases where natural: ${vocab.join(", ")}`);
  if (avoid.length) voiceLines.push(`- Never use these words/phrases: ${avoid.join(", ")}`);

  if (companyLines.length === 0 && voiceLines.length === 0) return knowledge;

  const parts: string[] = [];
  if (companyLines.length) {
    parts.push(
      `## About the sender (the company you are writing on behalf of)\n` +
        `Ground the value proposition in these facts — never invent claims about the sender.\n` +
        companyLines.join("\n"),
    );
  }
  if (voiceLines.length) {
    parts.push(`## Brand voice (apply to all copy)\n${voiceLines.join("\n")}`);
  }
  if (knowledge) parts.push(knowledge);
  return parts.join("\n\n");
}
