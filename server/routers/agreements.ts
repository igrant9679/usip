/**
 * Agreements (MissionForge review section 4, step 6): NDA and contract
 * records on a company or deal, the signing link and its public page.
 * services/agreements.ts runs the reminders. Nothing here emails anyone:
 * Mark as sent makes the link, and the owner sends it how they choose.
 */
import { visiting } from "../_core/requestContext";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray } from "drizzle-orm";
import { publicProcedure, router } from "../_core/trpc";
import { repProcedure, workspaceProcedure } from "../_core/workspace";
import { getDb } from "../db";
import { agreements, notifications, workspaces } from "../../drizzle/schema";
import { recordAudit } from "../audit";
import { affectedRowsOf } from "../_core/claim";
import { insertIdOf } from "../_core/insertId";
import { clientIpOf } from "../_core/clientIp";
import { appUrl } from "../appUrl";
import { assertRowInWorkspace } from "../services/foreignIds";
import { activeOwnerOrNull, workspaceNotifyUserId } from "../_core/activeMembers";
import { AGREEMENT_KINDS, newSigningToken } from "../services/agreements";

async function dbOrThrow() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
  return db;
}
type Db = Awaited<ReturnType<typeof dbOrThrow>>;

async function own(db: Db, workspaceId: number, id: number) {
  const [a] = await db.select().from(agreements).where(and(eq(agreements.id, id), eq(agreements.workspaceId, workspaceId))).limit(1);
  if (!a) throw new TRPCError({ code: "NOT_FOUND", message: "Agreement not found" });
  return a;
}

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional();
const toDate = (d: string | null | undefined) => (d ? new Date(`${d}T12:00:00Z`) : d === null ? null : undefined);
const editable = {
  title: z.string().trim().min(1).max(200),
  kind: z.enum(AGREEMENT_KINDS),
  body: z.string().max(200_000).nullable().optional(),
  documentUrl: z.string().url().max(1000).refine((u) => /^https?:\/\//i.test(u), "Use an http(s) link").nullable().optional(),
  signerName: z.string().trim().max(200).nullable().optional(),
  signerEmail: z.string().email().max(320).nullable().optional().or(z.literal("")),
  startDate: day,
  endDate: day,
};

/** The link the other side signs on. */
export const signUrlFor = (token: string) => appUrl(`/sign/${token}`);

/** To sign on while it waits; once signed, the same page is the signer's copy. */
const linksOf = (a: Pick<typeof agreements.$inferSelect, "shareToken" | "status">) => ({
  signUrl: a.shareToken && a.status === "sent" ? signUrlFor(a.shareToken) : null,
  copyUrl: a.shareToken && ["signed", "expired"].includes(a.status) ? signUrlFor(a.shareToken) : null,
});

export const agreementsRouter = router({
  list: workspaceProcedure
    .input(z.object({ accountId: z.number().int().positive().optional(), opportunityId: z.number().int().positive().optional() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return [];
      if (!input.accountId && !input.opportunityId) return [];
      const where = [eq(agreements.workspaceId, ctx.workspace.id)];
      if (input.accountId) where.push(eq(agreements.accountId, input.accountId));
      if (input.opportunityId) where.push(eq(agreements.opportunityId, input.opportunityId));
      const rows = await db.select().from(agreements).where(and(...where)).orderBy(desc(agreements.createdAt)).limit(100);
      return rows.map(({ body, ...a }) => ({ ...a, hasBody: !!body, ...linksOf(a) }));
    }),

  /** One in full: what it says and the record of its signing. Only the signer could read the text before (2027-01-01). */
  get: workspaceProcedure.input(z.object({ id: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const { shareToken, ...a } = await own(await dbOrThrow(), ctx.workspace.id, input.id);
    return { ...a, ...linksOf({ shareToken, status: a.status }) };
  }),

  create: repProcedure
    .input(z.object({ ...editable, accountId: z.number().int().positive().nullable().optional(), opportunityId: z.number().int().positive().nullable().optional() }))
    .mutation(async ({ ctx, input }) => {
      if (!input.accountId && !input.opportunityId) throw new TRPCError({ code: "BAD_REQUEST", message: "An agreement belongs to a company or a deal." });
      const db = await dbOrThrow();
      await assertRowInWorkspace(db, "account", input.accountId, ctx.workspace.id);
      await assertRowInWorkspace(db, "deal", input.opportunityId, ctx.workspace.id);
      const r = await db.insert(agreements).values({
        workspaceId: ctx.workspace.id, accountId: input.accountId ?? null, opportunityId: input.opportunityId ?? null,
        kind: input.kind, title: input.title, body: input.body?.trim() || null, documentUrl: input.documentUrl || null,
        signerName: input.signerName || null, signerEmail: input.signerEmail || null,
        startDate: toDate(input.startDate) ?? null, endDate: toDate(input.endDate) ?? null,
        status: "draft", ownerUserId: ctx.user.id, createdBy: ctx.user.id,
      } as never);
      return { id: insertIdOf(r) };
    }),

  /** The dates can change any time; the text and signer only while it is a draft, and so what was sent on a link to be signed. */
  update: repProcedure
    .input(z.object({ id: z.number().int(), ...Object.fromEntries(Object.entries(editable).map(([k, v]) => [k, (v as z.ZodTypeAny).optional()])) as { [K in keyof typeof editable]: z.ZodOptional<(typeof editable)[K]> } }))
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrThrow();
      const a = await own(db, ctx.workspace.id, input.id);
      const locked = a.status !== "draft";
      if (locked && (input.body !== undefined || input.signerName !== undefined || input.signerEmail !== undefined || input.kind !== undefined)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Its text and signer are fixed once it has been sent. Cancel it and make a new one to change them." });
      }
      // The title and the document are what the signer saw beside their name.
      if (locked && a.shareToken && (input.title !== undefined || input.documentUrl !== undefined)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Its title and document are fixed once it has been sent to be signed. Make a new one to change them." });
      }
      const set: Record<string, unknown> = {};
      if (input.title !== undefined) set.title = input.title;
      if (input.kind !== undefined) set.kind = input.kind;
      if (input.body !== undefined) set.body = input.body?.trim() || null;
      if (input.documentUrl !== undefined) set.documentUrl = input.documentUrl || null;
      if (input.signerName !== undefined) set.signerName = input.signerName || null;
      if (input.signerEmail !== undefined) set.signerEmail = input.signerEmail || null;
      if (input.startDate !== undefined) set.startDate = toDate(input.startDate) ?? null;
      if (input.endDate !== undefined) {
        set.endDate = toDate(input.endDate) ?? null;
        set.remindedExpiryAt = null; // a new end date earns a new reminder
        if (a.status === "expired" && set.endDate && (set.endDate as Date) > new Date()) set.status = "signed";
      }
      if (!Object.keys(set).length) return { ok: true };
      await db.update(agreements).set(set as never).where(and(eq(agreements.id, a.id), eq(agreements.workspaceId, ctx.workspace.id), eq(agreements.status, a.status)));
      return { ok: true };
    }),

  /** Make the signing link and mark it sent. Sends nothing. */
  markSent: repProcedure.input(z.object({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
    const db = await dbOrThrow();
    const a = await own(db, ctx.workspace.id, input.id);
    if (!a.body && !a.documentUrl) throw new TRPCError({ code: "BAD_REQUEST", message: "Add the agreement's text or a link to it first." });
    const token = a.shareToken ?? newSigningToken();
    const r = await db.update(agreements).set({ status: "sent", sentAt: new Date(), shareToken: token, remindedUnsignedAt: null } as never)
      .where(and(eq(agreements.id, a.id), eq(agreements.workspaceId, ctx.workspace.id), eq(agreements.status, "draft")));
    if (affectedRowsOf(r) !== 1) throw new TRPCError({ code: "BAD_REQUEST", message: "Only a draft can be sent." });
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "agreement", entityId: a.id, after: { status: "sent" } });
    return { signUrl: signUrlFor(token) };
  }),

  /** Signed on paper or elsewhere: record it here. */
  markSigned: repProcedure
    .input(z.object({ id: z.number().int(), signedName: z.string().trim().min(1).max(200), signedOn: day }))
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrThrow();
      const a = await own(db, ctx.workspace.id, input.id);
      const r = await db.update(agreements).set({ status: "signed", signedAt: toDate(input.signedOn) ?? new Date(), signedName: input.signedName } as never)
        .where(and(eq(agreements.id, a.id), eq(agreements.workspaceId, ctx.workspace.id), inArray(agreements.status, ["draft", "sent"])));
      if (affectedRowsOf(r) !== 1) throw new TRPCError({ code: "BAD_REQUEST", message: "Only a draft or sent agreement can be marked signed." });
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "agreement", entityId: a.id, after: { status: "signed", signedName: input.signedName } });
      return { ok: true };
    }),

  /** Withdraw it: the link stops working. */
  cancel: repProcedure.input(z.object({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
    const db = await dbOrThrow();
    const a = await own(db, ctx.workspace.id, input.id);
    const r = await db.update(agreements).set({ status: "cancelled" } as never)
      .where(and(eq(agreements.id, a.id), eq(agreements.workspaceId, ctx.workspace.id), inArray(agreements.status, ["draft", "sent"])));
    if (affectedRowsOf(r) !== 1) throw new TRPCError({ code: "BAD_REQUEST", message: "A signed agreement can't be cancelled; set its end date instead." });
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "agreement", entityId: a.id, after: { status: "cancelled" } });
    return { ok: true };
  }),

  /** Delete a draft or a cancelled one. A sent or signed agreement is a record and stays. */
  remove: repProcedure.input(z.object({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
    const db = await dbOrThrow();
    const a = await own(db, ctx.workspace.id, input.id);
    const r = await db.delete(agreements).where(and(eq(agreements.id, a.id), eq(agreements.workspaceId, ctx.workspace.id), inArray(agreements.status, ["draft", "cancelled"])));
    if (affectedRowsOf(r) !== 1) throw new TRPCError({ code: "BAD_REQUEST", message: "Only a draft or cancelled agreement can be deleted." });
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "delete", entityType: "agreement", entityId: a.id, before: { title: a.title, status: a.status } });
    return { ok: true };
  }),
});

const UNAVAILABLE = "This signing link isn't available. Ask the person who sent it for a new one.";

/** The public signing page. Only a sent agreement can be signed; a signed one shows its record. */
export const agreementSignRouter = router({
  view: publicProcedure.input(z.object({ token: z.string().min(16).max(64) })).query(async ({ input }) => {
    const db = await dbOrThrow();
    const [a] = await db.select().from(agreements).where(eq(agreements.shareToken, input.token)).limit(1);
    // A signer keeps their copy after the end date.
    if (!a || !["sent", "signed", "expired"].includes(a.status)) throw new TRPCError({ code: "NOT_FOUND", message: UNAVAILABLE });
    visiting(a.workspaceId);
    const [ws] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, a.workspaceId)).limit(1);
    return {
      title: a.title, kind: a.kind, body: a.body, documentUrl: a.documentUrl, from: ws?.name ?? "", status: a.status,
      signerName: a.signerName, signerEmail: a.signerEmail,
      signed: a.status === "sent" ? null : { name: a.signedName, at: a.signedAt },
      ended: a.status === "expired" ? a.endDate : null,
    };
  }),

  sign: publicProcedure
    .input(z.object({ token: z.string().min(16).max(64), signedName: z.string().trim().min(2).max(200), signedEmail: z.string().email().max(320).optional().or(z.literal("")), agree: z.literal(true) }))
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrThrow();
      const [a] = await db.select().from(agreements).where(eq(agreements.shareToken, input.token)).limit(1);
      if (!a) throw new TRPCError({ code: "NOT_FOUND", message: UNAVAILABLE });
      visiting(a.workspaceId);
      if (a.status === "signed" || a.status === "expired") return { ok: true, alreadySigned: true };
      const ip = (ctx.req ? clientIpOf(ctx.req as never) : null)?.slice(0, 64) || null;
      // The update names the status it signs from, so of two clicks one lands.
      const r = await db.update(agreements)
        .set({ status: "signed", signedAt: new Date(), signedName: input.signedName, signedEmail: input.signedEmail || null, signedIp: ip } as never)
        .where(and(eq(agreements.id, a.id), eq(agreements.status, "sent")));
      if (affectedRowsOf(r) !== 1) {
        const [now] = await db.select({ status: agreements.status }).from(agreements).where(eq(agreements.id, a.id)).limit(1);
        if (now?.status === "signed") return { ok: true, alreadySigned: true };
        throw new TRPCError({ code: "NOT_FOUND", message: UNAVAILABLE });
      }
      await recordAudit({ workspaceId: a.workspaceId, actorUserId: null, action: "update", entityType: "agreement", entityId: a.id, after: { status: "signed", signedName: input.signedName, on: "the signing link" }, ip });
      const userId = (await activeOwnerOrNull(a.workspaceId, a.ownerUserId)) ?? (await workspaceNotifyUserId(a.workspaceId));
      if (userId) {
        await db.insert(notifications).values({
          workspaceId: a.workspaceId, userId, kind: "system", title: `Signed: ${a.title}`.slice(0, 240),
          body: `${input.signedName} signed it on the link.`, relatedType: "agreement", relatedId: a.id,
        } as never);
      }
      return { ok: true, alreadySigned: false };
    }),
});
