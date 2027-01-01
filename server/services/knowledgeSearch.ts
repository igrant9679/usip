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
 * Kept apart from knowledgeBase.ts (ingest + summary) because that file
 * calls the LLM, and the LLM layer reads this one through brandContext.
 */
import { and, eq, inArray } from "drizzle-orm";
import { knowledgeChunks, knowledgeDocuments } from "../../drizzle/schema";
import { getDb } from "../db";
import { buildIndex, searchIndex, type KnowledgeIndex } from "./knowledgeText";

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
      index = buildIndex(rows.map((r) => ({ id: r.id, title: byId.get(r.documentId)?.title ?? "Document", page: r.page, content: r.content, productId: byId.get(r.documentId)?.productId ?? null })));
    }
  }
  cache.set(workspaceId, { at: nowMs, index });
  return index;
}

/** The best passages for `query` from the company's documents and `productId`'s, or [] (never throws: an AI writer must not fail over this). */
export async function searchKnowledge(workspaceId: number, query: string, k = 4, productId: number | null = null): Promise<{ title: string; page: number | null; content: string }[]> {
  try {
    const index = await knowledgeIndex(workspaceId);
    return searchIndex(index, query, k, (c) => c.productId == null || c.productId === productId).map(({ title, page, content }) => ({ title, page, content }));
  } catch (e) {
    console.error("[Knowledge] search failed:", e);
    return [];
  }
}

/** Whether there is any document for somebody who doesn't say which product they are about (the phone agent). */
export async function hasKnowledge(workspaceId: number): Promise<boolean> {
  try {
    return (await knowledgeIndex(workspaceId)).chunks.some((c) => c.productId == null);
  } catch {
    return false;
  }
}
