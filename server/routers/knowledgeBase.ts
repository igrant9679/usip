/**
 * knowledgeBase.ts — Settings → Knowledge base (owner ask 2026-10-05:
 * "attach pdfs to provide full product/service/pricing/etc. knowledge to the
 * agent and to inform the AI generated outputs (emails, etc.) in general").
 *
 * Admins add documents (PDF, .txt/.md, or a web page) and edit the overview;
 * anyone in the workspace can see them and try a search. Extraction runs in
 * the background: a document is `processing`, then `ready` or `failed` with
 * a reason.
 *
 * A document is the whole company's, or about one product (owner,
 * 2027-01-01); so is an overview. `productId` left out means the company's.
 *
 * What people write themselves, topic by topic, and the questions they have
 * answered are kept here too (owner, 2027-01-02; services/knowledgeFacts.ts),
 * with how much is known about each product and what is missing. What the
 * documents already answer can be read out of them (knowledgeDraft.ts): it
 * waits as a suggestion, used by nothing, until an admin takes it.
 */
import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import { knowledgeChunks, knowledgeDocuments, knowledgeFacts, products, users, workspaceSettings } from "../../drizzle/schema";
import { ANSWER_MAX_CHARS, KNOWLEDGE_TOPIC_KEYS, knowledgeCoverage, MAX_QUESTIONS, QUESTION_MAX_CHARS, QUESTION_TOPIC, TOPIC_MAX_CHARS, topicsFor } from "@shared/knowledgeTopics";
import { productLinksOf, productPriceText } from "@shared/productProfile";
import { getDb } from "../db";
import { router } from "../_core/trpc";
import { claimRow } from "../_core/claim";
import { adminWsProcedure, workspaceProcedure } from "../_core/workspace";
import { recordAudit } from "../audit";
import {
  documentCount,
  draftFirstOverview,
  generateKnowledgeSummary,
  ingestDocument,
  MAX_DOCUMENTS,
  MAX_UPLOAD_BYTES,
  overviewOf,
  rereadPage,
  saveOverview,
  SUMMARY_MAX_CHARS,
  type IngestInput,
} from "../services/knowledgeBase";
import { productsWithIcp } from "../services/are/icpFor";
import { assertInWorkspace } from "../services/foreignIds";
import { draftFacts } from "../services/knowledgeDraft";
import { questionCount, saveTopic, SUGGESTED } from "../services/knowledgeFacts";
import { pageKey, sitePages } from "../services/knowledgeSite";
import { docxText } from "../services/documentText";
import { invalidateKnowledge, searchKnowledge } from "../services/knowledgeSearch";
import { formatKnowledge } from "../services/knowledgeText";

/** A document still `processing` after this was cut off (a restart mid-extraction). */
const STALE_PROCESSING_MS = 10 * 60 * 1000;
/** Counted from when it was last begun: one tried again a month after it was added isn't stuck. */
const cutOff = (d: { status: string; createdAt: Date; updatedAt: Date | null }) => d.status === "processing" && Date.now() - new Date(d.updatedAt ?? d.createdAt).getTime() > STALE_PROCESSING_MS;

async function requireDb() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  return db;
}

/** What was read out of a document goes with it, unless somebody has taken it. */
const dropSuggestionsFrom = (db: Awaited<ReturnType<typeof requireDb>>, workspaceId: number, documentId: number) =>
  db.delete(knowledgeFacts).where(and(eq(knowledgeFacts.workspaceId, workspaceId), eq(knowledgeFacts.sourceDocumentId, documentId), eq(knowledgeFacts.state, SUGGESTED)));

/** The product something is about; none = the whole company's. */
const ProductId = z.number().int().positive().nullable().optional();

/** What kind of upload this is, from its bytes first and its name second. */
export function uploadKind(fileName: string, mimeType: string, bytes: Uint8Array): "pdf" | "word" | "text" | null {
  if (bytes.length >= 5 && String.fromCharCode(...Array.from(bytes.subarray(0, 5))) === "%PDF-") return "pdf";
  const name = fileName.toLowerCase();
  // A .docx is a zip; the old .doc is not, and can't be read.
  if (name.endsWith(".docx")) return bytes[0] === 0x50 && bytes[1] === 0x4b ? "word" : null;
  if (/\.(txt|md|markdown|csv)$/.test(name) || /^text\//.test(mimeType)) return "text";
  return null;
}

/** Start extraction without holding the request open; failures land on the row. */
function startIngest(workspaceId: number, id: number, input: IngestInput): void {
  void ingestDocument(workspaceId, id, input).catch((e) => console.error("[Knowledge] ingest crashed:", e));
}

/** Several pages, one after the other, and the overview when all of them are in. */
async function ingestPages(workspaceId: number, productId: number | null, pages: Array<{ id: number; url: string }>): Promise<void> {
  try {
    for (const p of pages) await ingestDocument(workspaceId, p.id, { kind: "url", url: p.url }, { overview: false });
    await draftFirstOverview(workspaceId, productId);
  } catch (e) {
    console.error("[Knowledge] reading a site crashed:", e);
  }
}
/** The web pages that are in already, about the same thing. */
async function pagesHere(db: Awaited<ReturnType<typeof requireDb>>, workspaceId: number, productId: number | null): Promise<Set<string>> {
  const have = await db.select({ url: knowledgeDocuments.sourceUrl }).from(knowledgeDocuments).where(and(
    eq(knowledgeDocuments.workspaceId, workspaceId), eq(knowledgeDocuments.sourceType, "url"),
    productId == null ? isNull(knowledgeDocuments.productId) : eq(knowledgeDocuments.productId, productId),
  ));
  return new Set(have.map((d) => pageKey(d.url ?? "")));
}
/** As many pages as one press adds. */
const MAX_PAGES_AT_ONCE = 25;
const WebAddress = z.string().trim().url().max(2000).refine((u) => /^https?:\/\//i.test(u), "Use an http or https address.");

export const knowledgeBaseRouter = router({
  /** Every document, and the overview of the company or of the product asked for. */
  list: workspaceProcedure.input(z.object({ productId: ProductId }).optional()).query(async ({ ctx, input }) => {
    const db = await requireDb();
    const productId = input?.productId ?? null;
    const docs = await db.select().from(knowledgeDocuments)
      .where(eq(knowledgeDocuments.workspaceId, ctx.workspace.id))
      .orderBy(desc(knowledgeDocuments.createdAt));
    const [s] = productId == null
      ? await db.select({ summary: workspaceSettings.knowledgeSummary, at: workspaceSettings.knowledgeSummaryUpdatedAt })
        .from(workspaceSettings).where(eq(workspaceSettings.workspaceId, ctx.workspace.id)).limit(1)
      : await db.select({ summary: products.knowledgeSummary, at: products.knowledgeSummaryAt })
        .from(products).where(and(eq(products.id, productId), eq(products.workspaceId, ctx.workspace.id))).limit(1);
    const uploaderIds = Array.from(new Set(docs.map((d) => d.uploadedByUserId).filter((v): v is number => v != null)));
    const names = new Map<number, string | null>();
    for (const id of uploaderIds) {
      const [u] = await db.select({ name: users.name }).from(users).where(eq(users.id, id)).limit(1);
      names.set(id, u?.name ?? null);
    }
    return {
      documents: docs.map((d) => {
        const stale = cutOff(d);
        return {
          ...d,
          status: stale ? ("failed" as const) : d.status,
          error: stale ? "Processing was interrupted. Refresh or upload it again." : d.error,
          uploadedByName: d.uploadedByUserId != null ? (names.get(d.uploadedByUserId) ?? null) : null,
        };
      }),
      summary: s?.summary ?? "",
      summaryUpdatedAt: s?.at ?? null,
      limits: { maxDocuments: MAX_DOCUMENTS, maxUploadBytes: MAX_UPLOAD_BYTES, summaryMaxChars: SUMMARY_MAX_CHARS },
    };
  }),

  /** Upload a PDF, a Word or a text/Markdown file (base64), up to 20 MB. */
  upload: adminWsProcedure
    .input(z.object({ fileName: z.string().min(1).max(255), mimeType: z.string().max(100).default(""), base64: z.string().min(1).max(28_500_000), productId: ProductId }))
    .mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      await assertInWorkspace(db, products, input.productId, ctx.workspace.id, "Product");
      const bytes = new Uint8Array(Buffer.from(input.base64, "base64"));
      if (bytes.byteLength > MAX_UPLOAD_BYTES) throw new TRPCError({ code: "BAD_REQUEST", message: "Files can be up to 20 MB." });
      const kind = uploadKind(input.fileName, input.mimeType, bytes);
      if (!kind) throw new TRPCError({ code: "BAD_REQUEST", message: "Upload a PDF, a Word file (.docx), or a .txt or .md file." });
      let text = "";
      if (kind !== "pdf") {
        try {
          text = kind === "word" ? docxText(Buffer.from(bytes)) : Buffer.from(bytes).toString("utf8");
        } catch {
          throw new TRPCError({ code: "BAD_REQUEST", message: "That Word file could not be read. Save it again as .docx or PDF." });
        }
      }
      if ((await documentCount(ctx.workspace.id)) >= MAX_DOCUMENTS) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `The knowledge base holds up to ${MAX_DOCUMENTS} documents; delete one first.` });
      }
      const title = input.fileName.replace(/\.[a-z0-9]{1,8}$/i, "").replace(/[_]+/g, " ").trim().slice(0, 200) || "Document";
      const ins = await db.insert(knowledgeDocuments).values({
        workspaceId: ctx.workspace.id,
        title,
        sourceType: kind === "pdf" ? "pdf" : "text",
        mimeType: input.mimeType.slice(0, 100) || (kind === "pdf" ? "application/pdf" : "text/plain"),
        sizeBytes: bytes.byteLength,
        status: "processing",
        productId: input.productId ?? null,
        uploadedByUserId: ctx.user.id,
      });
      const id = Number((ins as any)[0]?.insertId ?? (ins as any)?.insertId ?? 0);
      startIngest(ctx.workspace.id, id, kind === "pdf" ? { kind: "pdf", data: bytes } : { kind: "text", text });
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "create", entityType: "knowledge_document", entityId: id, after: { title, kind, sizeBytes: bytes.byteLength, productId: input.productId ?? null } });
      return { id };
    }),

  /** Add a public web page (fetched through the SSRF guard). */
  addUrl: adminWsProcedure
    .input(z.object({ url: z.string().url().max(2000), productId: ProductId }))
    .mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      await assertInWorkspace(db, products, input.productId, ctx.workspace.id, "Product");
      const u = new URL(input.url);
      if (!/^https?:$/.test(u.protocol)) throw new TRPCError({ code: "BAD_REQUEST", message: "Use an http or https address." });
      if ((await documentCount(ctx.workspace.id)) >= MAX_DOCUMENTS) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `The knowledge base holds up to ${MAX_DOCUMENTS} documents; delete one first.` });
      }
      const ins = await db.insert(knowledgeDocuments).values({
        workspaceId: ctx.workspace.id,
        title: `${u.hostname}${u.pathname === "/" ? "" : u.pathname}`.slice(0, 200),
        sourceType: "url",
        sourceUrl: u.toString(),
        status: "processing",
        productId: input.productId ?? null,
        uploadedByUserId: ctx.user.id,
      });
      const id = Number((ins as any)[0]?.insertId ?? (ins as any)?.insertId ?? 0);
      startIngest(ctx.workspace.id, id, { kind: "url", url: u.toString() });
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "create", entityType: "knowledge_document", entityId: id, after: { url: u.toString(), productId: input.productId ?? null } });
      return { id };
    }),

  /** The pages of a website, to choose from. Reads, and adds nothing. */
  sitePages: adminWsProcedure.input(z.object({ url: WebAddress, productId: ProductId })).mutation(async ({ ctx, input }) => {
    const db = await requireDb();
    const pages = await sitePages(input.url);
    if (!pages) throw new TRPCError({ code: "BAD_REQUEST", message: "That website didn't answer. Check the address, or add one page at a time." });
    const here = await pagesHere(db, ctx.workspace.id, input.productId ?? null);
    return { pages: pages.map((p) => ({ ...p, have: here.has(pageKey(p.url)) })) };
  }),

  /** Add several pages at once. One that is there already, about the same thing, is left out. */
  addPages: adminWsProcedure
    .input(z.object({ urls: z.array(WebAddress).min(1).max(MAX_PAGES_AT_ONCE), productId: ProductId }))
    .mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      const productId = input.productId ?? null;
      await assertInWorkspace(db, products, productId, ctx.workspace.id, "Product");
      const here = await pagesHere(db, ctx.workspace.id, productId);
      const urls = input.urls.filter((u) => { const k = pageKey(u); return here.has(k) ? false : !!here.add(k); });
      if (!urls.length) throw new TRPCError({ code: "BAD_REQUEST", message: "Those pages are here already." });
      const room = MAX_DOCUMENTS - (await documentCount(ctx.workspace.id));
      if (urls.length > room) throw new TRPCError({ code: "BAD_REQUEST", message: room > 0 ? `There is room for ${room} more ${room === 1 ? "document" : "documents"}. Choose fewer pages, or delete some documents first.` : `The knowledge base holds up to ${MAX_DOCUMENTS} documents; delete one first.` });
      const pages: Array<{ id: number; url: string }> = [];
      for (const url of urls) {
        const u = new URL(url);
        const ins = await db.insert(knowledgeDocuments).values({
          workspaceId: ctx.workspace.id, title: `${u.hostname}${u.pathname === "/" ? "" : u.pathname}`.slice(0, 200),
          sourceType: "url", sourceUrl: u.toString(), status: "processing", enabled: true, productId, uploadedByUserId: ctx.user.id,
        });
        pages.push({ id: Number((ins as any)[0]?.insertId ?? (ins as any)?.insertId ?? 0), url: u.toString() });
      }
      void ingestPages(ctx.workspace.id, productId, pages);
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "create", entityType: "knowledge_document", entityId: null, after: { pages: pages.map((p) => p.url), productId } });
      return { added: pages.length };
    }),

  /** Read a web page again (it may have changed). One that was read before goes on being used if that fails. */
  refresh: adminWsProcedure.input(z.object({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
    const db = await requireDb();
    const [d] = await db.select().from(knowledgeDocuments)
      .where(and(eq(knowledgeDocuments.id, input.id), eq(knowledgeDocuments.workspaceId, ctx.workspace.id))).limit(1);
    if (!d) throw new TRPCError({ code: "NOT_FOUND" });
    if (d.sourceType !== "url" || !d.sourceUrl) throw new TRPCError({ code: "BAD_REQUEST", message: "Only a web page can be refreshed; upload a new copy of a file instead." });
    if (d.status === "ready") {
      const result = await rereadPage(d);
      if (result === "failed") throw new TRPCError({ code: "BAD_REQUEST", message: "The page couldn't be read just now. What it said before is still used." });
      return { result };
    }
    // Pressed twice it is read once: only who moves it on from what was seen here starts the reading.
    if (d.status === "failed" || cutOff(d)) {
      const won = await claimRow(db.update(knowledgeDocuments).set({ status: "processing", error: null, updatedAt: new Date() })
        .where(and(eq(knowledgeDocuments.id, d.id), eq(knowledgeDocuments.workspaceId, ctx.workspace.id), eq(knowledgeDocuments.status, d.status), eq(knowledgeDocuments.updatedAt, d.updatedAt))));
      if (won) startIngest(ctx.workspace.id, d.id, { kind: "url", url: d.sourceUrl });
    }
    return { result: "started" as const };
  }),

  update: adminWsProcedure
    .input(z.object({ id: z.number().int(), title: z.string().min(1).max(200).optional(), enabled: z.boolean().optional(), productId: ProductId }))
    .mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      await assertInWorkspace(db, products, input.productId, ctx.workspace.id, "Product");
      const patch: Partial<typeof knowledgeDocuments.$inferInsert> = {};
      if (input.title !== undefined) patch.title = input.title.trim();
      if (input.enabled !== undefined) patch.enabled = input.enabled;
      if (input.productId !== undefined) patch.productId = input.productId;
      if (Object.keys(patch).length) {
        await db.update(knowledgeDocuments).set(patch)
          .where(and(eq(knowledgeDocuments.id, input.id), eq(knowledgeDocuments.workspaceId, ctx.workspace.id)));
        // About another product now, or not to be used: so is what it suggested.
        if (input.productId !== undefined || input.enabled === false) await dropSuggestionsFrom(db, ctx.workspace.id, input.id);
        invalidateKnowledge(ctx.workspace.id);
        await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "knowledge_document", entityId: input.id, after: patch });
      }
      return { ok: true };
    }),

  remove: adminWsProcedure.input(z.object({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
    const db = await requireDb();
    const [d] = await db.select({ id: knowledgeDocuments.id, title: knowledgeDocuments.title }).from(knowledgeDocuments)
      .where(and(eq(knowledgeDocuments.id, input.id), eq(knowledgeDocuments.workspaceId, ctx.workspace.id))).limit(1);
    if (!d) throw new TRPCError({ code: "NOT_FOUND" });
    await db.delete(knowledgeChunks).where(and(eq(knowledgeChunks.workspaceId, ctx.workspace.id), eq(knowledgeChunks.documentId, d.id)));
    await db.delete(knowledgeDocuments).where(and(eq(knowledgeDocuments.id, d.id), eq(knowledgeDocuments.workspaceId, ctx.workspace.id)));
    await dropSuggestionsFrom(db, ctx.workspace.id, d.id);
    invalidateKnowledge(ctx.workspace.id);
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "delete", entityType: "knowledge_document", entityId: d.id, before: { title: d.title } });
    return { ok: true };
  }),

  saveSummary: adminWsProcedure
    .input(z.object({ summary: z.string().max(SUMMARY_MAX_CHARS), productId: ProductId }))
    .mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      await assertInWorkspace(db, products, input.productId, ctx.workspace.id, "Product");
      await saveOverview(db, ctx.workspace.id, input.productId ?? null, input.summary.trim() || null);
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "knowledge_summary", entityId: input.productId ?? null, after: { chars: input.summary.trim().length } });
      return { ok: true };
    }),

  /** Redraft the overview from the documents (replaces the current one). */
  generateSummary: adminWsProcedure.input(z.object({ productId: ProductId }).optional()).mutation(async ({ ctx, input }) => {
    const productId = input?.productId ?? null;
    await assertInWorkspace(await requireDb(), products, productId, ctx.workspace.id, "Product");
    const text = await generateKnowledgeSummary(ctx.workspace.id, productId);
    if (!text) throw new TRPCError({ code: "BAD_REQUEST", message: "Nothing to summarise yet: add a document and wait for it to be ready." });
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "knowledge_summary", entityId: productId, after: { generated: true, chars: text.length } });
    return { summary: text };
  }),

  /** What was written about the company or one product: a text per topic, and the answered questions. */
  facts: workspaceProcedure.input(z.object({ productId: ProductId })).query(async ({ ctx, input }) => {
    const db = await requireDb();
    const productId = input.productId ?? null;
    const rows = await db.select({
      id: knowledgeFacts.id, topic: knowledgeFacts.topic, question: knowledgeFacts.question, body: knowledgeFacts.body, state: knowledgeFacts.state,
      updatedAt: knowledgeFacts.updatedAt, byName: users.name, sourceNote: knowledgeFacts.sourceNote, documentTitle: knowledgeDocuments.title, documentChangedAt: knowledgeDocuments.changedAt,
    }).from(knowledgeFacts).leftJoin(users, eq(users.id, knowledgeFacts.updatedByUserId))
      .leftJoin(knowledgeDocuments, and(eq(knowledgeDocuments.id, knowledgeFacts.sourceDocumentId), eq(knowledgeDocuments.workspaceId, ctx.workspace.id)))
      .where(and(eq(knowledgeFacts.workspaceId, ctx.workspace.id), productId == null ? isNull(knowledgeFacts.productId) : eq(knowledgeFacts.productId, productId)))
      .orderBy(asc(knowledgeFacts.id));
    const kept = rows.filter((r) => r.state !== SUGGESTED);
    const written = new Set(kept.map((r) => r.topic));
    /** The page a text was taken from, where it has come to say something else since. */
    const outdated = (r: (typeof rows)[number]) => (r.documentChangedAt && new Date(r.documentChangedAt) > new Date(r.updatedAt) ? { title: r.documentTitle, at: r.documentChangedAt } : null);
    return {
      /** Read out of the documents, and waiting for somebody to take them. */
      suggestions: rows.filter((r) => r.state === SUGGESTED && (r.topic === QUESTION_TOPIC || !written.has(r.topic)))
        .map((r) => ({ id: r.id, topic: r.topic, question: r.question, body: r.body, quote: r.sourceNote, documentTitle: r.documentTitle })),
      topics: kept.filter((r) => r.topic !== QUESTION_TOPIC).map((r) => ({ id: r.id, topic: r.topic, body: r.body, updatedAt: r.updatedAt, byName: r.byName, outdated: outdated(r) })),
      questions: kept.filter((r) => r.topic === QUESTION_TOPIC).map((r) => ({ id: r.id, question: r.question ?? "", answer: r.body, on: r.state === "in_use", updatedAt: r.updatedAt, byName: r.byName, outdated: outdated(r) })),
    };
  }),

  /** How much is known about the company and about each product, and what is missing. */
  coverage: workspaceProcedure.query(async ({ ctx }) => {
    const db = await requireDb();
    const ws = ctx.workspace.id;
    const [sold, facts, documents, described, [s]] = await Promise.all([
      db.select().from(products).where(eq(products.workspaceId, ws)).orderBy(asc(products.name)),
      db.select({ productId: knowledgeFacts.productId, topic: knowledgeFacts.topic, state: knowledgeFacts.state }).from(knowledgeFacts)
        .where(and(eq(knowledgeFacts.workspaceId, ws), inArray(knowledgeFacts.state, ["in_use", SUGGESTED]))),
      db.select({ productId: knowledgeDocuments.productId }).from(knowledgeDocuments)
        .where(and(eq(knowledgeDocuments.workspaceId, ws), eq(knowledgeDocuments.status, "ready"), eq(knowledgeDocuments.enabled, true))),
      productsWithIcp(db, ws),
      db.select({ description: workspaceSettings.companyDescription, valueProposition: workspaceSettings.valueProposition }).from(workspaceSettings).where(eq(workspaceSettings.workspaceId, ws)).limit(1),
    ]);
    const about = (productId: number | null) => ({
      topics: facts.filter((f) => f.productId === productId && f.state !== SUGGESTED).map((f) => f.topic),
      documents: documents.filter((d) => d.productId === productId).length,
    });
    /** Suggestions nobody has looked at yet. */
    const waiting = (productId: number | null) => facts.filter((f) => f.productId === productId && f.state === SUGGESTED).length;
    return {
      company: { waiting: waiting(null), ...knowledgeCoverage({ product: false, ...about(null), profile: { description: s?.description, valueProposition: s?.valueProposition } }) },
      products: sold.map((p) => ({
        id: p.id, name: p.name, active: p.active, waiting: waiting(p.id),
        ...knowledgeCoverage({
          product: true, ...about(p.id),
          // "On request" is an answer too.
          profile: { valueProposition: p.valueProposition, description: p.description, price: productPriceText(p), link: !!p.websiteUrl || productLinksOf(p.links).length > 0, audience: described.has(p.id) },
        }),
      })),
    };
  }),

  /** Read the documents for what is still asked. What is found waits as suggestions, in place of the last ones. */
  fillIn: adminWsProcedure.input(z.object({ productId: ProductId })).mutation(async ({ ctx, input }) => {
    const db = await requireDb();
    const productId = input.productId ?? null;
    await assertInWorkspace(db, products, productId, ctx.workspace.id, "Product");
    const found = await draftFacts(ctx.workspace.id, productId, ctx.user.id);
    if (!found) throw new TRPCError({ code: "BAD_REQUEST", message: "There is nothing to read yet: add a document or a web page, and wait until it is ready." });
    return found;
  }),

  /** Take a suggestion as it stands. Changed first, it is saved like anything else that is typed. */
  useSuggestion: adminWsProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const db = await requireDb();
    const [s] = await db.select().from(knowledgeFacts)
      .where(and(eq(knowledgeFacts.id, input.id), eq(knowledgeFacts.workspaceId, ctx.workspace.id), eq(knowledgeFacts.state, SUGGESTED))).limit(1);
    if (!s) throw new TRPCError({ code: "NOT_FOUND", message: "That suggestion isn't here any more." });
    if (s.topic === QUESTION_TOPIC) {
      if ((await questionCount(db, ctx.workspace.id)) >= MAX_QUESTIONS) throw new TRPCError({ code: "BAD_REQUEST", message: `The knowledge base holds up to ${MAX_QUESTIONS} questions; delete one first.` });
      await db.update(knowledgeFacts).set({ state: "in_use", updatedByUserId: ctx.user.id, updatedAt: new Date() })
        .where(and(eq(knowledgeFacts.id, s.id), eq(knowledgeFacts.workspaceId, ctx.workspace.id), eq(knowledgeFacts.state, SUGGESTED)));
    } else {
      const [has] = await db.select({ id: knowledgeFacts.id }).from(knowledgeFacts)
        .where(and(eq(knowledgeFacts.workspaceId, ctx.workspace.id), eq(knowledgeFacts.topic, s.topic), ne(knowledgeFacts.state, SUGGESTED),
          s.productId == null ? isNull(knowledgeFacts.productId) : eq(knowledgeFacts.productId, s.productId))).limit(1);
      if (has) throw new TRPCError({ code: "CONFLICT", message: "Somebody has written this in the meantime. Refresh the page to read it." });
      await saveTopic(db, ctx.workspace.id, { productId: s.productId, topic: s.topic }, s.body, ctx.user.id, s);
    }
    invalidateKnowledge(ctx.workspace.id);
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "create", entityType: s.topic === QUESTION_TOPIC ? "knowledge_question" : "knowledge_topic", entityId: s.topic === QUESTION_TOPIC ? s.id : s.productId, after: { topic: s.topic, question: s.question, body: s.body, productId: s.productId, fromDocument: s.sourceDocumentId } });
    return { ok: true };
  }),

  /** Somebody read it against the page that changed: it still holds. */
  stillRight: adminWsProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const db = await requireDb();
    await db.update(knowledgeFacts).set({ updatedAt: new Date(), updatedByUserId: ctx.user.id })
      .where(and(eq(knowledgeFacts.id, input.id), eq(knowledgeFacts.workspaceId, ctx.workspace.id), ne(knowledgeFacts.state, SUGGESTED)));
    return { ok: true };
  }),

  /** Nothing used it, so nothing changes but the list. */
  dismissSuggestion: adminWsProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const db = await requireDb();
    await db.delete(knowledgeFacts).where(and(eq(knowledgeFacts.id, input.id), eq(knowledgeFacts.workspaceId, ctx.workspace.id), eq(knowledgeFacts.state, SUGGESTED)));
    return { ok: true };
  }),

  /** One topic's text; an empty one takes it out. */
  saveTopic: adminWsProcedure
    .input(z.object({ productId: ProductId, topic: z.enum(KNOWLEDGE_TOPIC_KEYS), body: z.string().max(TOPIC_MAX_CHARS) }))
    .mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      const productId = input.productId ?? null;
      await assertInWorkspace(db, products, productId, ctx.workspace.id, "Product");
      if (!topicsFor(productId != null).some((t) => t.key === input.topic)) throw new TRPCError({ code: "BAD_REQUEST", message: "That isn't asked here." });
      const before = await saveTopic(db, ctx.workspace.id, { productId, topic: input.topic }, input.body, ctx.user.id);
      invalidateKnowledge(ctx.workspace.id);
      // With the words, so what somebody wrote over can be found again.
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "knowledge_topic", entityId: productId, before: { topic: input.topic, body: before }, after: { topic: input.topic, body: input.body.trim() || null } });
      return { ok: true };
    }),

  /** Write a question with its answer, or change one (`id`), which may move it to another product. */
  saveQuestion: adminWsProcedure
    .input(z.object({
      id: z.number().int().positive().optional(),
      productId: ProductId,
      question: z.string().trim().min(1, "Write the question.").max(QUESTION_MAX_CHARS),
      answer: z.string().trim().min(1, "Write the answer.").max(ANSWER_MAX_CHARS),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      const productId = input.productId ?? null;
      await assertInWorkspace(db, products, productId, ctx.workspace.id, "Product");
      const set = { productId, question: input.question, body: input.answer, updatedByUserId: ctx.user.id, updatedAt: new Date() };
      let id = input.id;
      let before: Record<string, unknown> | undefined;
      if (id != null) {
        const [was] = await db.select({ question: knowledgeFacts.question, body: knowledgeFacts.body, productId: knowledgeFacts.productId, state: knowledgeFacts.state }).from(knowledgeFacts)
          .where(and(eq(knowledgeFacts.id, id), eq(knowledgeFacts.workspaceId, ctx.workspace.id), eq(knowledgeFacts.topic, QUESTION_TOPIC))).limit(1);
        if (!was) throw new TRPCError({ code: "NOT_FOUND", message: "That question isn't here any more." });
        before = was;
        // A suggestion somebody put right is theirs now.
        await db.update(knowledgeFacts).set({ ...set, ...(was.state === SUGGESTED ? { state: "in_use", sourceDocumentId: null, sourceNote: null } : {}) }).where(and(eq(knowledgeFacts.id, id), eq(knowledgeFacts.workspaceId, ctx.workspace.id), eq(knowledgeFacts.topic, QUESTION_TOPIC)));
      } else {
        if ((await questionCount(db, ctx.workspace.id)) >= MAX_QUESTIONS) throw new TRPCError({ code: "BAD_REQUEST", message: `The knowledge base holds up to ${MAX_QUESTIONS} questions; delete one first.` });
        const ins = await db.insert(knowledgeFacts).values({ workspaceId: ctx.workspace.id, topic: QUESTION_TOPIC, state: "in_use", createdByUserId: ctx.user.id, ...set });
        id = Number((ins as any)[0]?.insertId ?? (ins as any)?.insertId ?? 0);
      }
      invalidateKnowledge(ctx.workspace.id);
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: before ? "update" : "create", entityType: "knowledge_question", entityId: id, before, after: { question: input.question, body: input.answer, productId } });
      return { id };
    }),

  /** Off: kept, and no AI uses it. */
  setQuestion: adminWsProcedure.input(z.object({ id: z.number().int().positive(), on: z.boolean() })).mutation(async ({ ctx, input }) => {
    const db = await requireDb();
    await db.update(knowledgeFacts).set({ state: input.on ? "in_use" : "off", updatedByUserId: ctx.user.id })
      .where(and(eq(knowledgeFacts.id, input.id), eq(knowledgeFacts.workspaceId, ctx.workspace.id), eq(knowledgeFacts.topic, QUESTION_TOPIC), ne(knowledgeFacts.state, SUGGESTED)));
    invalidateKnowledge(ctx.workspace.id);
    return { ok: true };
  }),

  removeQuestion: adminWsProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const db = await requireDb();
    const mine = and(eq(knowledgeFacts.id, input.id), eq(knowledgeFacts.workspaceId, ctx.workspace.id), eq(knowledgeFacts.topic, QUESTION_TOPIC));
    const [was] = await db.select({ question: knowledgeFacts.question, body: knowledgeFacts.body, productId: knowledgeFacts.productId }).from(knowledgeFacts).where(mine).limit(1);
    if (!was) throw new TRPCError({ code: "NOT_FOUND", message: "That question isn't here any more." });
    await db.delete(knowledgeFacts).where(and(eq(knowledgeFacts.id, input.id), eq(knowledgeFacts.workspaceId, ctx.workspace.id), eq(knowledgeFacts.topic, QUESTION_TOPIC)));
    invalidateKnowledge(ctx.workspace.id);
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "delete", entityType: "knowledge_question", entityId: input.id, before: was });
    return { ok: true };
  }),

  /** Try a question: the passages an AI writer or the phone agent would get. */
  search: workspaceProcedure
    .input(z.object({ query: z.string().min(1).max(500), productId: ProductId }))
    .query(async ({ ctx, input }) => {
      const found = await searchKnowledge(ctx.workspace.id, input.query, 6, input.productId ?? null);
      return { passages: found, block: formatKnowledge(null, found.slice(0, 3)) };
    }),
});
