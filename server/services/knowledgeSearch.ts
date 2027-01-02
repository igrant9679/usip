/**
 * knowledgeSearch.ts — find what the workspace's documents say about
 * something (knowledge base, owner ask 2026-10-05).
 *
 * The workspace's ready, enabled chunks are loaded once and ranked in memory
 * (BM25, knowledgeText.ts); the index is cached for five minutes and dropped
 * the moment a document changes in this process. Read by the brand block
 * (every AI writer) and by the phone agent's search tool.
 *
 * A document can be about one product (owner, 2027-01-01). Whoever asks says
 * which product they write about and gets that one's documents with the
 * company's; whoever doesn't say gets the company's alone, so the facts and
 * prices of one product never reach a message about another.
 *
 * What people wrote themselves (knowledgeFacts.ts) is found here too, so the
 * phone agent's search and "Try it" know the answered questions. A failed look
 * at those leaves the documents.
 *
 * Kept apart from knowledgeBase.ts (ingest + summary) because that file
 * calls the LLM, and the LLM layer reads this one through brandContext.
 */
import { and, eq, inArray } from "drizzle-orm";
import { knowledgeChunks, knowledgeDocuments, knowledgeFacts, type KnowledgeFact } from "../../drizzle/schema";
import { QUESTION_TOPIC, topicLabel } from "@shared/knowledgeTopics";
import { getDb } from "../db";
import { buildIndex, searchIndex, type IndexedChunk, type KnowledgeIndex } from "./knowledgeText";

const TTL_MS = 5 * 60 * 1000;
const cache = new Map<number, { at: number; index: KnowledgeIndex }>();

export function invalidateKnowledge(workspaceId?: number): void {
  if (workspaceId == null) cache.clear();
  else cache.delete(workspaceId);
}

export async function knowledgeIndex(workspaceId: number, nowMs = Date.now()): Promise<KnowledgeIndex> {
  const hit = cache.get(workspaceId);
  if (hit && nowMs - hit.at < TTL_MS) return hit.index;
  const db = await getDb();
  let index = buildIndex([]);
  if (db) {
    let chunks: IndexedChunk[] = [];
    const docs = await db
      .select({ id: knowledgeDocuments.id, title: knowledgeDocuments.title, productId: knowledgeDocuments.productId })
      .from(knowledgeDocuments)
      .where(and(eq(knowledgeDocuments.workspaceId, workspaceId), eq(knowledgeDocuments.enabled, true), eq(knowledgeDocuments.status, "ready")));
    if (docs.length) {
      const byId = new Map(docs.map((d) => [d.id, d]));
      const rows = await db
        .select({ id: knowledgeChunks.id, documentId: knowledgeChunks.documentId, page: knowledgeChunks.page, content: knowledgeChunks.content })
        .from(knowledgeChunks)
        .where(and(eq(knowledgeChunks.workspaceId, workspaceId), inArray(knowledgeChunks.documentId, docs.map((d) => d.id))));
      chunks = rows.map((r) => ({ id: r.id, title: byId.get(r.documentId)?.title ?? "Document", page: r.page, content: r.content, productId: byId.get(r.documentId)?.productId ?? null }));
    }
    let facts: KnowledgeFact[] = [];
    try {
      facts = await db.select().from(knowledgeFacts).where(and(eq(knowledgeFacts.workspaceId, workspaceId), eq(knowledgeFacts.state, "in_use")));
    } catch (e) {
      console.error("[Knowledge] reading the facts failed:", e);
    }
    for (const f of facts) {
      // What may not be said is a rule, and no answer to anything.
      if (f.topic === "never") continue;
      const question = f.topic === QUESTION_TOPIC;
      chunks.push({ id: f.id, factId: f.id, question, title: question ? f.question ?? "" : topicLabel(f.topic, f.productId != null), page: null, content: f.body, productId: f.productId });
    }
    index = buildIndex(chunks);
  }
  cache.set(workspaceId, { at: nowMs, index });
  return index;
}

/**
 * The best passages for `query` from what is known about the company and
 * `productId`, or [] (never throws: an AI writer must not fail over this).
 * `keep` narrows it further.
 */
export async function searchKnowledge(workspaceId: number, query: string, k = 4, productId: number | null = null, keep: (c: IndexedChunk) => boolean = () => true): Promise<{ title: string; page: number | null; content: string }[]> {
  try {
    const index = await knowledgeIndex(workspaceId);
    return searchIndex(index, query, k, (c) => (c.productId == null || c.productId === productId) && keep(c)).map(({ title, page, content }) => ({ title, page, content }));
  } catch (e) {
    console.error("[Knowledge] search failed:", e);
    return [];
  }
}

/** Whether there is anything to find for somebody who doesn't say which product they are about (the phone agent). */
export async function hasKnowledge(workspaceId: number): Promise<boolean> {
  try {
    return (await knowledgeIndex(workspaceId)).chunks.some((c) => c.productId == null);
  } catch {
    return false;
  }
}
