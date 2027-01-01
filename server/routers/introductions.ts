/**
 * Introductions (MissionForge review I1-I3, step 3): who introduced whom.
 *
 * Rows arrive "suggested" from the inbox (inboundReplyPoller) or from a
 * pasted email, and nothing happens until a person confirms one. Confirming
 * adds the introduced person to People and the contacts, at their company. Draft reply writes the reply with three open times; it is sent
 * from the Inbox like any reply, never from here.
 */
import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray, or } from "drizzle-orm";
import { z } from "zod";
import { contacts, introductions, opportunities } from "../../drizzle/schema";
import { getDb } from "../db";
import { router } from "../_core/trpc";
import { insertIdOf } from "../_core/insertId";
import { repProcedure, workspaceProcedure } from "../_core/workspace";
import { accountForEmail, draftIntroductionReply, ownMailboxEmails, readPastedIntroduction } from "../services/introductions";
import { introducerReport } from "../services/introducerCredit";
import { joinIntroduced } from "../services/introducedPerson";

const STATUSES = ["suggested", "open", "replied", "dismissed"] as const;

async function dbOrThrow() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
  return db;
}

async function introOrThrow(db: Awaited<ReturnType<typeof dbOrThrow>>, id: number, workspaceId: number) {
  const [row] = await db.select().from(introductions).where(and(eq(introductions.id, id), eq(introductions.workspaceId, workspaceId))).limit(1);
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Introduction not found" });
  return row;
}

const person = z.object({
  name: z.string().max(200).optional(),
  email: z.string().email().max(320).optional(),
  title: z.string().max(200).optional(),
  company: z.string().max(200).optional(),
});

export const introductionsRouter = router({
  list: workspaceProcedure
    .input(z.object({ status: z.enum([...STATUSES, "active"]).default("active") }).optional())
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return [];
      const status = input?.status ?? "active";
      const wanted = status === "active" ? ["suggested", "open"] : [status];
      return db.select().from(introductions)
        .where(and(eq(introductions.workspaceId, ctx.workspace.id), inArray(introductions.status, wanted)))
        .orderBy(desc(introductions.introducedAt)).limit(200);
    }),

  /** Read a pasted introduction email; nothing is saved until create. */
  readPasted: repProcedure
    .input(z.object({ text: z.string().min(20).max(40_000) }))
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrThrow();
      return readPastedIntroduction(ctx.workspace.id, input.text, await ownMailboxEmails(db, ctx.workspace.id));
    }),

  /** Record introductions a person entered or checked (from a pasted email, or by hand). They start "open". */
  create: repProcedure
    .input(z.object({
      introducer: z.object({ name: z.string().max(200).optional(), email: z.string().email().max(320).optional() }),
      introduced: z.array(person).min(1).max(5),
      subject: z.string().max(500).optional(),
      summary: z.string().max(2000).optional(),
      source: z.enum(["pasted", "manual"]).default("manual"),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrThrow();
      const ws = ctx.workspace.id;
      const introducerEmail = input.introducer.email?.toLowerCase() ?? null;
      const [introducer] = introducerEmail
        ? await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.workspaceId, ws), eq(contacts.email, introducerEmail))).limit(1)
        : [];
      const ids: number[] = [];
      for (const p of input.introduced) {
        if (!p.name?.trim() && !p.email) continue;
        const email = p.email?.toLowerCase() ?? null;
        const at = email ? await accountForEmail(db, ws, email) : null;
        // Typed or checked by a person, so they join at once: the page calls it confirmed.
        const joined = await joinIntroduced(db, ws, ctx.user.id, { name: p.name ?? null, email, title: p.title ?? null, company: p.company ?? null, accountId: at });
        const r = await db.insert(introductions).values({
          workspaceId: ws,
          introducerName: input.introducer.name?.trim() || null,
          introducerEmail,
          introducerContactId: introducer?.id ?? null,
          introducedName: p.name?.trim() || null,
          introducedEmail: email,
          introducedTitle: p.title?.trim() || null,
          introducedCompany: p.company?.trim() || null,
          introducedContactId: joined.contactId,
          accountId: at ?? joined.accountId,
          subject: input.subject?.trim() || null,
          summary: input.summary?.trim() || null,
          source: input.source,
          status: "open",
          createdBy: ctx.user.id,
        } as never);
        ids.push(insertIdOf(r));
      }
      if (!ids.length) throw new TRPCError({ code: "BAD_REQUEST", message: "Name at least one person introduced." });
      return { ids };
    }),

  /**
   * Confirm an introduction, with what was corrected on the way: they join
   * People and the contacts, at their company (services/introducedPerson.ts).
   * One that is open already is filled in the same way, so an address found
   * later still makes them a contact.
   */
  confirm: repProcedure
    .input(z.object({
      id: z.number().int(), introducedName: z.string().max(200).optional(), introducedTitle: z.string().max(200).optional(),
      introducedEmail: z.union([z.literal(""), z.string().email().max(320)]).optional(), introducedCompany: z.string().max(200).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrThrow();
      const ws = ctx.workspace.id;
      const row = await introOrThrow(db, input.id, ws);
      const now = (typed: string | undefined, was: string | null) => (typed ?? was ?? "").trim() || null;
      const email = now(input.introducedEmail, row.introducedEmail)?.toLowerCase() ?? null;
      const moved = email !== (row.introducedEmail?.toLowerCase() ?? null);
      const who = {
        name: now(input.introducedName, row.introducedName), email, title: now(input.introducedTitle, row.introducedTitle), company: now(input.introducedCompany, row.introducedCompany),
        // Another address may be at another company.
        accountId: moved ? (email ? await accountForEmail(db, ws, email) : null) : row.accountId,
      };
      const known = moved ? null : row.introducedContactId;
      const joined = known ? { contactId: known, accountId: who.accountId, isNew: false } : await joinIntroduced(db, ws, ctx.user.id, who);
      await db.update(introductions).set({
        introducedName: who.name, introducedTitle: who.title, introducedEmail: who.email, introducedCompany: who.company,
        introducedContactId: joined.contactId, accountId: who.accountId ?? joined.accountId,
      }).where(and(eq(introductions.id, input.id), eq(introductions.workspaceId, ws)));
      // Only a suggestion becomes open: one dismissed or replied meanwhile keeps its status.
      await db.update(introductions).set({ status: "open" } as never)
        .where(and(eq(introductions.id, input.id), eq(introductions.workspaceId, ws), eq(introductions.status, "suggested")));
      return { contactId: joined.contactId, isNew: joined.isNew };
    }),

  /** Dismissed by mistake: back among those to act on. */
  restore: repProcedure
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrThrow();
      const row = await introOrThrow(db, input.id, ctx.workspace.id);
      await db.update(introductions).set({ status: row.introducedContactId || row.source !== "inbox" ? "open" : "suggested" })
        .where(and(eq(introductions.id, input.id), eq(introductions.workspaceId, ctx.workspace.id), eq(introductions.status, "dismissed")));
      return { ok: true };
    }),

  dismiss: repProcedure
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrThrow();
      await introOrThrow(db, input.id, ctx.workspace.id);
      await db.update(introductions).set({ status: "dismissed" } as never)
        .where(and(eq(introductions.id, input.id), eq(introductions.workspaceId, ctx.workspace.id)));
      return { ok: true };
    }),

  /** The deal this introduction led to (I4's credit reads it). */
  linkDeal: repProcedure
    .input(z.object({ id: z.number().int(), opportunityId: z.number().int().nullable() }))
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrThrow();
      await introOrThrow(db, input.id, ctx.workspace.id);
      if (input.opportunityId) {
        const [deal] = await db.select({ id: opportunities.id }).from(opportunities)
          .where(and(eq(opportunities.id, input.opportunityId), eq(opportunities.workspaceId, ctx.workspace.id))).limit(1);
        if (!deal) throw new TRPCError({ code: "NOT_FOUND", message: "Deal not found" });
      }
      await db.update(introductions).set({ opportunityId: input.opportunityId } as never)
        .where(and(eq(introductions.id, input.id), eq(introductions.workspaceId, ctx.workspace.id)));
      return { ok: true };
    }),

  /**
   * "Introduced by" (MissionForge review I4): the confirmed introductions
   * behind a company, a deal or a person (by email). Suggested and
   * dismissed ones give no credit.
   */
  creditFor: workspaceProcedure
    .input(z.object({ accountId: z.number().int().positive().optional(), opportunityId: z.number().int().positive().optional(), email: z.string().max(320).optional() })) // only looked up: a person's stored address needn't be a whole one
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return [];
      const which = [
        input.accountId ? eq(introductions.accountId, input.accountId) : null,
        input.opportunityId ? eq(introductions.opportunityId, input.opportunityId) : null,
        input.email ? eq(introductions.introducedEmail, input.email.trim().toLowerCase()) : null,
      ].filter((x): x is NonNullable<typeof x> => !!x);
      if (!which.length) return [];
      return db.select({ id: introductions.id, introducerName: introductions.introducerName, introducerEmail: introductions.introducerEmail, introducedName: introductions.introducedName, introducedAt: introductions.introducedAt })
        .from(introductions)
        .where(and(eq(introductions.workspaceId, ctx.workspace.id), inArray(introductions.status, ["open", "replied"]), or(...which)))
        .orderBy(desc(introductions.introducedAt)).limit(10);
    }),

  /** What each introducer brought and won over the last year (I4). */
  introducers: workspaceProcedure
    .input(z.object({ days: z.number().int().min(30).max(1095).default(365) }).optional())
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return [];
      return introducerReport(db, ctx.workspace.id, input?.days ?? 365);
    }),

  /** A reply with three open times, for the person to edit and send from the Inbox. */
  draftReply: repProcedure
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrThrow();
      await introOrThrow(db, input.id, ctx.workspace.id);
      return draftIntroductionReply(db, { workspaceId: ctx.workspace.id, userId: ctx.user.id, userName: ctx.user.name ?? null, introductionId: input.id })
        .catch((e: Error) => { throw new TRPCError({ code: "BAD_REQUEST", message: e.message }); });
    }),

  /** The reply went (sent from the Inbox). */
  markReplied: repProcedure
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrThrow();
      await introOrThrow(db, input.id, ctx.workspace.id);
      await db.update(introductions).set({ status: "replied", repliedAt: new Date() } as never)
        .where(and(eq(introductions.id, input.id), eq(introductions.workspaceId, ctx.workspace.id)));
      return { ok: true };
    }),
});
