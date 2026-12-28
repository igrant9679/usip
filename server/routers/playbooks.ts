/**
 * Playbooks (owner, 2026-12-27): ready-made starting points. The list and the
 * words are in shared/playbooks.ts, the audiences in services/playbooks.ts.
 *
 * Starting one makes a DRAFT and sends nothing:
 *   opened_no_reply  tasks, for whoever is chosen
 *   changed_jobs     a draft sequence, its people already in it
 *   new_audience     a draft campaign
 *   in_the_news      a draft campaign, its people already in it, that opens with the news
 *   after_event      a draft sequence, its people already in it
 *   after_meeting    the Follow-up Autopilot on Approve (admins)
 *
 * Sequences and campaigns are made through their own procedures, so their
 * permissions and checks are the ones a person making them by hand meets. A
 * playbook's sequence is always set to "review", whatever the workspace's
 * auto-send switch says: its wording is ours until someone has read it.
 */
import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { areCampaigns, contactImports, notifications, personas, playbookRuns, prospectQueue, recordLists, researchSectors, sequences, tasks, users, workspaceSettings } from "../../drizzle/schema";
import { localDateOf, safeTimezone } from "@shared/availability";
import {
  NEWS_COMPANIES_MAX, NEWS_KINDS, NEWS_LOOKUP_COMPANIES, NEWS_WITHIN_DAYS, inTheNewsGuidance, newsTopics,
  canLookAgain, canLookForPeople, type NewsKind,
} from "@shared/companyNews";
import { icpLabels } from "@shared/icpShape";
import { US_STATES } from "@shared/places";
import {
  MOVED_WITHIN_DAYS, NEW_AUDIENCE_PEOPLE, NEW_AUDIENCE_PER_DAY, SEQUENCE_PEOPLE_MAX, TASK_COUNTS, TASKS_PER_DAY,
  afterEventSteps, changedJobsSteps, midSentence, newAudienceGuidance, openedTaskTitle, playbookInfo, taskDueDays, type PlaybookKey,
} from "@shared/playbooks";
import { cleanSectorContent } from "@shared/researchShape";
import { overridesFromSector } from "@shared/researchTargeting";
import { recordAudit } from "../audit";
import { insertIdOf } from "../_core/insertId";
import { router } from "../_core/trpc";
import { repProcedure, roleRank, workspaceProcedure } from "../_core/workspace";
import { getDb } from "../db";
import { retireOldWorkAddress } from "../services/addressFollow";
import { pushPeopleIntoCampaign } from "../services/are/pushPeople";
import { queueBulk } from "../services/bulkByFilter";
import { deadlineFrom } from "../services/calendarDeadline";
import { onlyStates } from "../services/company/sharedNames";
import { countNewsCompanies, findPeopleAt, newsCompaniesFor, peopleSourceFor, returnNewsFrom, searchCompanyNews, setNewsState, takeNewsFor, type NewsAudience } from "../services/companyNews";
import { assertOwnerInWorkspace } from "../services/foreignIds";
import {
  OPENED_TASK_SOURCE, countMovers, countOpened, eventAudience, followUpsDue, moversAudience, openedAudience, recordedMove,
  type EventPerson, type EventSource, type Mover, type SequenceCandidate,
} from "../services/playbooks";
import { forViewer, seesVendorNames, sourceNamesFor } from "../services/prospectPool";
import { getWorkspaceTimezone } from "../services/workspaceTimezone";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Ctx = { workspace: { id: number }; user: { id: number } };

async function dbOrThrow(): Promise<Db> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The database isn't reachable right now." });
  return db;
}

type Caller = {
  sequences: {
    create(i: { name: string; description?: string; steps: unknown[] }): Promise<{ id: number }>;
    delete(i: { id: number }): Promise<unknown>;
    bulkEnroll(i: { sequenceId: number; prospectIds?: number[]; contactIds?: number[] }): Promise<{ enrolled: number }>;
  };
  are: { campaigns: { create(i: Record<string, unknown>): Promise<{ id?: number }> } };
  relationshipHealth: { setFollowUpSettings(i: { mode: "approval" }): Promise<unknown> };
};
async function callerFor(ctx: unknown): Promise<Caller> {
  // Dynamic import breaks the routers.ts ⇄ playbooks.ts cycle (as routers/elsieAssist.ts does).
  const { appRouter } = await import("../routers");
  return appRouter.createCaller(ctx as never) as unknown as Caller;
}

async function recordRun(db: Db, ctx: Ctx, run: { playbook: PlaybookKey; name: string; madeType: string; madeId: number | null; people: number }) {
  await db.insert(playbookRuns).values({ workspaceId: ctx.workspace.id, startedByUserId: ctx.user.id, ...run, name: run.name.slice(0, 200) });
  await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "create", entityType: "playbook_run", entityId: run.madeId, after: run });
}

const nobody = (message: string) => new TRPCError({ code: "PRECONDITION_FAILED", message });

/** A draft sequence with these people in it, each email set to wait for review. */
async function draftSequence(db: Db, ctx: Ctx, input: { playbook: PlaybookKey; name: string; description: string; steps: unknown[]; people: SequenceCandidate[] }) {
  const caller = await callerFor(ctx);
  const { id } = await caller.sequences.create({ name: input.name, description: input.description, steps: input.steps });
  if (!id) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The sequence couldn't be created. Nothing was changed." });
  await db.update(sequences).set({ settings: { autoSend: "review" } }).where(and(eq(sequences.id, id), eq(sequences.workspaceId, ctx.workspace.id)));
  // Nobody in it: the sequence made a moment ago goes again, so a failed start leaves nothing behind.
  const undo = async () => { try { await caller.sequences.delete({ id }); } catch (e) { console.error(`[playbooks] ws ${ctx.workspace.id} removing the empty sequence ${id}:`, (e as Error)?.message ?? e); } };
  let enrolled = 0;
  try {
    ({ enrolled } = await caller.sequences.bulkEnroll({
      sequenceId: id,
      prospectIds: input.people.filter((p) => p.type === "prospect").map((p) => p.id),
      contactIds: input.people.filter((p) => p.type === "contact").map((p) => p.id),
    }));
  } catch (e) {
    await undo();
    throw e;
  }
  if (enrolled === 0) {
    await undo();
    throw nobody("Nobody could be added: each of them was put in a sequence or campaign, or on a stop list, a moment ago. Nothing was changed.");
  }
  await recordRun(db, ctx, { playbook: input.playbook, name: input.name, madeType: "sequence", madeId: id, people: enrolled });
  return { sequenceId: id, name: input.name, people: enrolled };
}

const moverRow = (m: Mover) => ({ id: m.id, name: m.name, title: m.title, from: m.from, to: m.to, email: m.email, movedAt: m.movedAt, status: m.status });
const eventRow = (p: EventPerson) => ({ key: `${p.type}:${p.id}`, name: p.name, title: p.title, company: p.company, email: p.email, status: p.status });

const openedInput = z.object({ minOpens: z.number().int().min(2).max(10).default(3), channel: z.enum(["best", "call", "linkedin"]).default("best") });
const daysInput = z.object({ days: z.number().int().refine((d) => (MOVED_WITHIN_DAYS as readonly number[]).includes(d), "Choose one of the periods offered.").default(90) });
const sourceInput = z.object({ kind: z.enum(["list", "import"]), id: z.number().int().positive() });
const nameInput = z.string().trim().min(2, "Give it a name").max(200);
const shortText = z.string().trim().max(200).optional();

/** One audience by sector or persona, as a campaign's targeting. */
async function newAudienceTargeting(db: Db, workspaceId: number, input: { sectorId?: number; personaId?: number }) {
  if (input.sectorId) {
    const [row] = await db.select().from(researchSectors).where(and(eq(researchSectors.id, input.sectorId), eq(researchSectors.workspaceId, workspaceId))).limit(1);
    if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "That audience is not in this workspace." });
    const { content } = cleanSectorContent({ name: row.name, targeting: row.targeting });
    const overrides = overridesFromSector(content.targeting);
    return { name: row.name, status: row.status as string | null, overrides, seed: { researchSectorId: row.id, icpOverrides: overrides } as Record<string, unknown> };
  }
  const [p] = await db.select().from(personas).where(and(eq(personas.id, input.personaId ?? 0), eq(personas.workspaceId, workspaceId))).limit(1);
  if (!p) throw new TRPCError({ code: "NOT_FOUND", message: "That audience is not in this workspace." });
  // campaigns.create fills the campaign's targeting from the persona itself; these are what the preview shows.
  return {
    name: p.name, status: null as string | null, seed: { personaId: p.id } as Record<string, unknown>,
    overrides: {
      targetTitles: icpLabels(p.targetTitles, "title"), targetIndustries: icpLabels(p.targetIndustries, "industry"), targetGeographies: icpLabels(p.targetGeographies, "geography"),
      ...(p.employeeMin != null ? { employeeMin: p.employeeMin } : {}), ...(p.employeeMax != null ? { employeeMax: p.employeeMax } : {}),
    } as Record<string, unknown>,
  };
}
const audienceInput = z.object({ sectorId: z.number().int().positive().optional(), personaId: z.number().int().positive().optional() });
const oneAudience = (v: { sectorId?: number; personaId?: number }) => !!v.sectorId !== !!v.personaId;

const newsInput = audienceInput.extend({
  kinds: z.array(z.enum(NEWS_KINDS)).min(1, "Choose at least one kind of news.").max(NEWS_KINDS.length).default([...NEWS_KINDS]),
  days: z.number().int().refine((d) => (NEWS_WITHIN_DAYS as readonly number[]).includes(d), "Choose one of the periods offered.").default(30),
});
/** The same audience Launch to a new audience uses, as the news search reads it. */
async function newsAudience(db: Db, workspaceId: number, input: { sectorId?: number; personaId?: number }): Promise<NewsAudience & { seed: Record<string, unknown> }> {
  const { name, overrides: o, seed } = await newAudienceTargeting(db, workspaceId, input);
  const list = (v: unknown) => (Array.isArray(v) ? v : []).map(String);
  return {
    key: input.sectorId ? `s${input.sectorId}` : `p${input.personaId}`, name, seed,
    titles: list(o.targetTitles), industries: list(o.targetIndustries), places: list(o.targetGeographies), exclude: list(o.exclude),
  };
}
/** The places of the audience a find was kept for ("s12", "p4"); null once that audience is deleted. */
async function newsPlaces(db: Db, workspaceId: number, key: string): Promise<string[] | null> {
  const id = Number(key.slice(1));
  try {
    return (await newsAudience(db, workspaceId, key.startsWith("s") ? { sectorId: id } : { personaId: id })).places;
  } catch (e) {
    if (e instanceof TRPCError && e.code === "NOT_FOUND") return null;
    throw e;
  }
}
const noTitles = (name: string) => nobody(`${name} has no job titles yet. Add them first, so the campaign knows who to look for.`);

export const playbooksRouter = router({
  /**
   * How many people or things each playbook has to work with now, for its
   * card. Null = it couldn't be counted, which the card says: one slow or
   * failing count must not take the page with it.
   */
  counts: workspaceProcedure.query(async ({ ctx }) => {
    const db = await dbOrThrow();
    const ws = ctx.workspace.id;
    const safe = async (what: string, fn: () => Promise<number>): Promise<number | null> => {
      try { return await fn(); } catch (e) { console.error(`[playbooks] ws ${ws} counting ${what}:`, (e as Error)?.message ?? e); return null; }
    };
    const [opened, movers, news, sectors, personaCount, lists, due] = await Promise.all([
      safe("openers", () => countOpened(db, ws, 3)),
      safe("job changes", () => countMovers(db, ws, 90)),
      safe("news", () => countNewsCompanies(db, ws, 30, (key) => newsPlaces(db, ws, key))),
      safe("sectors", async () => (await db.select({ id: researchSectors.id }).from(researchSectors).where(eq(researchSectors.workspaceId, ws))).length),
      safe("personas", async () => (await db.select({ id: personas.id }).from(personas).where(eq(personas.workspaceId, ws))).length),
      safe("lists", async () => (await db.select({ id: recordLists.id }).from(recordLists).where(and(eq(recordLists.workspaceId, ws), eq(recordLists.entityType, "people")))).length),
      safe("follow-ups", async () => (await followUpsDue(db, ws)).length),
    ]);
    return {
      opened_no_reply: opened, changed_jobs: movers, in_the_news: news,
      new_audience: sectors == null || personaCount == null ? null : sectors + personaCount,
      after_event: lists, after_meeting: due,
    };
  }),

  /** What was started lately, by whom, and where it is. */
  recent: workspaceProcedure.query(async ({ ctx }) => {
    const db = await dbOrThrow();
    const rows = await db.select({
      id: playbookRuns.id, playbook: playbookRuns.playbook, name: playbookRuns.name, madeType: playbookRuns.madeType, madeId: playbookRuns.madeId,
      people: playbookRuns.people, createdAt: playbookRuns.createdAt, startedBy: users.name,
    }).from(playbookRuns).leftJoin(users, eq(users.id, playbookRuns.startedByUserId))
      .where(eq(playbookRuns.workspaceId, ctx.workspace.id)).orderBy(desc(playbookRuns.createdAt), desc(playbookRuns.id)).limit(20);
    // A sequence deleted since is listed without a link to a page that isn't there.
    const seqIds = rows.filter((r) => r.madeType === "sequence" && r.madeId).map((r) => r.madeId!);
    const here = new Set(seqIds.length ? (await db.select({ id: sequences.id }).from(sequences).where(and(eq(sequences.workspaceId, ctx.workspace.id), inArray(sequences.id, seqIds)))).map((s) => s.id) : []);
    return rows.map((r) => ({
      ...r, playbookName: playbookInfo(r.playbook)?.name ?? r.playbook,
      href: r.madeType === "tasks" ? "/v2/tasks" : r.madeType === "drafts" ? "/v2/emails?status=awaiting&source=ai_draft"
        : r.madeType === "campaign" ? (r.madeId ? `/are/campaigns/${r.madeId}` : null)
        : r.madeId && here.has(r.madeId) ? `/v2/sequences/${r.madeId}` : null,
    }));
  }),

  /* ── Opened but never replied ── */
  previewOpened: workspaceProcedure.input(openedInput).query(async ({ ctx, input }) => {
    const a = await openedAudience(await dbOrThrow(), ctx.workspace.id, input);
    return { total: a.total, reachable: a.ready.length, heldBack: a.heldBack, people: a.ready.slice(0, 100) };
  }),

  startOpened: repProcedure
    .input(openedInput.extend({
      people: z.number().int().min(1).max(Math.max(...TASK_COUNTS)).default(25),
      perDay: z.number().int().min(1).max(Math.max(...TASKS_PER_DAY)).default(5),
      ownerUserId: z.number().int().positive().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrThrow();
      const ws = ctx.workspace.id;
      const owner = input.ownerUserId ?? ctx.user.id;
      await assertOwnerInWorkspace(ws, owner);
      const { ready } = await openedAudience(db, ws, input);
      const chosen = ready.slice(0, input.people);
      if (chosen.length === 0) throw nobody("Nobody can be given a task right now. The preview says why each person was left out.");
      const tz = await getWorkspaceTimezone(ws);
      const days = taskDueDays(chosen.length, input.perDay, localDateOf(safeTimezone(tz), Date.now()), tz);
      await db.insert(tasks).values(chosen.map((p, i) => ({
        workspaceId: ws,
        title: openedTaskTitle(p.channel, p.name, p.company, p.opens),
        description: [
          `${p.name} opened ${p.opens} of your campaign emails, the last on ${new Intl.DateTimeFormat("en-US", { timeZone: safeTimezone(tz), dateStyle: "medium" }).format(p.lastOpenedAt)}, and never answered. Some mail programs open emails by themselves, so don't mention the opens.`,
          p.subjects.length ? `Emails they opened:\n${p.subjects.map((s) => `- ${s}`).join("\n")}` : null,
          p.channel === "call" ? `Phone: ${p.phone}` : `LinkedIn: ${p.linkedinUrl}`,
        ].filter(Boolean).join("\n\n"),
        type: p.channel, priority: "normal" as const, status: "open" as const, source: "manual" as const, autoSource: OPENED_TASK_SOURCE,
        dueAt: deadlineFrom(days[i]!, tz), ownerUserId: owner, relatedType: "prospect", relatedId: p.id,
      })));
      if (owner !== ctx.user.id) {
        await db.insert(notifications).values({ workspaceId: ws, userId: owner, kind: "task_assigned", title: `${chosen.length} ${chosen.length === 1 ? "task" : "tasks"} assigned: people who opened your emails`, relatedType: "task" });
      }
      await recordRun(db, ctx, { playbook: "opened_no_reply", name: `${chosen.length} ${chosen.length === 1 ? "task" : "tasks"}`, madeType: "tasks", madeId: null, people: chosen.length });
      return { created: chosen.length, firstDay: days[0]!, lastDay: days[days.length - 1]! };
    }),

  /* ── Changed jobs ── */
  previewMovers: workspaceProcedure.input(daysInput).query(async ({ ctx, input }) => {
    const a = await moversAudience(await dbOrThrow(), ctx.workspace.id, input);
    return {
      total: a.total, heldBack: a.heldBack, people: a.people.slice(0, 200).map(moverRow),
      ready: a.people.filter((p) => p.status === "ready").length,
      needsAddress: a.people.filter((p) => p.status === "needs_address").length,
      toCheck: a.people.filter((p) => p.status === "not_checked").map((p) => p.id).slice(0, 200),
    };
  }),

  /**
   * Look for the new work addresses that are missing: the same background job
   * as Enrich fully in People, for these people only. It spends lookups, so the
   * page states the most it can use first. An address that is plainly the old
   * company's is set aside before the search, which otherwise stops at "they
   * have a verified address".
   */
  findNewAddresses: repProcedure.input(daysInput).mutation(async ({ ctx, input }) => {
    const db = await dbOrThrow();
    const { people } = await moversAudience(db, ctx.workspace.id, input);
    const missing = people.filter((p) => p.status === "needs_address").slice(0, 200);
    if (missing.length === 0) throw nobody("Nobody here is waiting for a new address.");
    for (const p of missing) {
      const move = await recordedMove(db, ctx.workspace.id, p.id, input.days);
      if (p.email && move.length) await retireOldWorkAddress(db, ctx.workspace.id, p.id, move);
    }
    return queueBulk({ workspaceId: ctx.workspace.id, userId: ctx.user.id, entity: "people", action: "enrichFull", ids: missing.map((p) => p.id).sort((a, b) => a - b), scope: "playbook" });
  }),

  startMovers: repProcedure.input(daysInput.extend({ name: nameInput, help: shortText })).mutation(async ({ ctx, input }) => {
    const db = await dbOrThrow();
    const { people } = await moversAudience(db, ctx.workspace.id, input);
    const ready = people.filter((p) => p.status === "ready").slice(0, SEQUENCE_PEOPLE_MAX);
    if (ready.length === 0) throw nobody("Nobody can be added yet: each person needs a valid address at their new company.");
    return draftSequence(db, ctx, {
      playbook: "changed_jobs", name: input.name, people: ready, steps: changedJobsSteps({ help: input.help }),
      description: "Made by the Changed jobs playbook: people whose LinkedIn profile shows a new company.",
    });
  }),

  /* ── In the news ── */

  /** What was found for this audience and not used yet, and what looking for people can cost. Spends nothing. */
  newsCompanies: workspaceProcedure.input(newsInput.refine(oneAudience, "Choose one audience.")).query(async ({ ctx, input }) => {
    const db = await dbOrThrow();
    const ws = ctx.workspace.id;
    const audience = await newsAudience(db, ws, input);
    const companies = await newsCompaniesFor(db, ws, { audience, kinds: input.kinds, days: input.days });
    // Asked only when there is someone to look for: it reads each source's allowance.
    const source = companies.some((c) => canLookForPeople(c.status) || canLookAgain(c.status)) ? await peopleSourceFor(ws).catch((e) => { console.error(`[playbooks] ws ${ws} people source:`, (e as Error)?.message ?? e); return null; }) : null;
    const label = source ? (await sourceNamesFor({ seesNames: seesVendorNames(ctx) })).find((s) => s.slug === source.slug)?.label ?? "Prospect source" : null;
    return { audience: audience.name, titles: audience.titles, states: onlyStates(audience.places), companies, lookup: source ? { source: label!, mostPerCompany: source.mostPerCompany, left: source.left } : null };
  }),

  /** One AI call reads the headlines. The finds are kept, so opening the playbook again costs nothing. */
  searchNews: repProcedure
    .input(newsInput.extend({ topics: z.string().trim().min(3, "Say what to look for in the news.").max(300) }).refine(oneAudience, "Choose one audience."))
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrThrow();
      const topics = newsTopics(input.topics);
      if (topics.length === 0) throw new TRPCError({ code: "BAD_REQUEST", message: "Say what to look for in the news, such as credit unions." });
      const audience = await newsAudience(db, ctx.workspace.id, input);
      const r = await searchCompanyNews(db, ctx.workspace.id, ctx.user.id, { audience, topics, kinds: input.kinds as NewsKind[], days: input.days });
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "create", entityType: "news_search", entityId: null, after: { audience: audience.key, topics, kinds: input.kinds, days: input.days, headlines: r.headlines, found: r.found, added: r.added, outside: r.outside } });
      return r;
    }),

  /** Which state's county, city or town of that name a story is about, when it wasn't clear or was read wrong. */
  setNewsState: repProcedure.input(z.object({ newsId: z.number().int().positive(), state: z.string().refine((s) => US_STATES.includes(s), "Choose a state from the list.") })).mutation(async ({ ctx, input }) => {
    const changed = await setNewsState(await dbOrThrow(), ctx.workspace.id, input.newsId, input.state);
    if (changed) await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "news_company", entityId: input.newsId, after: { state: input.state } });
    return { changed };
  }),

  /**
   * Look for the right person at ONE company. The page asks company by
   * company, after stating the most the whole press can use, so it can show
   * how far it is and stop. `again` is the search a person chose to repeat,
   * by its time.
   */
  findNewsPeople: repProcedure.input(audienceInput.extend({ newsId: z.number().int().positive(), again: z.date().nullish() }).refine(oneAudience, "Choose one audience.")).mutation(async ({ ctx, input }) => {
    const db = await dbOrThrow();
    const audience = await newsAudience(db, ctx.workspace.id, input);
    if (audience.titles.length === 0) throw noTitles(audience.name);
    const r = await findPeopleAt(db, ctx.workspace.id, ctx.user.id, input.newsId, audience, { again: input.again });
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "news_company", entityId: input.newsId, after: { saved: r.saved, unitsSpent: r.unitsSpent } });
    // A source's own reason can name the vendor; members read "Source N".
    return { ...r, note: await forViewer(r.note, { seesNames: seesVendorNames(ctx) }) };
  }),

  startNews: repProcedure
    .input(newsInput.extend({ newsIds: z.array(z.number().int().positive()).min(1, "Choose at least one company.").max(NEWS_COMPANIES_MAX), name: nameInput, offer: z.string().trim().max(1000).optional() }).refine(oneAudience, "Choose one audience."))
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrThrow();
      const ws = ctx.workspace.id;
      const { seed, ...audience } = await newsAudience(db, ws, input);
      if (audience.titles.length === 0) throw noTitles(audience.name);
      const ready = (await newsCompaniesFor(db, ws, { audience, kinds: input.kinds as NewsKind[], days: input.days, ids: input.newsIds })).filter((c) => c.status === "ready");
      const people = Array.from(new Set(ready.flatMap((c) => c.people.map((p) => p.id))));
      if (people.length === 0) throw nobody("There's nobody to write to at these companies yet. Find people there first.");
      const made = await (await callerFor(ctx)).are.campaigns.create({
        name: input.name, description: `Made by the In the news playbook for ${audience.name}.`, ...seed,
        // These people and no others: the campaign must not go looking for more, who would have no news to open with.
        prospectSources: [], targetProspectCount: people.length, dailySendCap: NEW_AUDIENCE_PER_DAY,
        sequenceTemplate: "aggressive_3step", stepGapDays: 7, promptBody: inTheNewsGuidance(input.offer), launch: false,
      });
      const id = made.id ?? 0;
      if (!id) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The campaign couldn't be created. Nothing was changed." });
      // Made a moment ago and nothing else: a failed start leaves nothing behind.
      const undo = async () => {
        await returnNewsFrom(db, ws, id);
        await db.delete(prospectQueue).where(and(eq(prospectQueue.campaignId, id), eq(prospectQueue.workspaceId, ws)));
        await db.delete(areCampaigns).where(and(eq(areCampaigns.id, id), eq(areCampaigns.workspaceId, ws)));
      };
      let added: number[];
      try {
        // The stories first: writing starts as soon as the people are in, and opens on them.
        const taken = new Set(await takeNewsFor(db, ws, id, ready));
        const chosen = Array.from(new Set(ready.filter((c) => taken.has(c.id)).flatMap((c) => c.people.map((p) => p.id))));
        added = (await pushPeopleIntoCampaign(ws, id, chosen)).added.map((a) => a.prospectId);
      } catch (e) {
        await undo();
        throw e;
      }
      if (added.length === 0) {
        await undo();
        throw nobody("Nobody could be added: each of them was put in a sequence or campaign, or on a stop list, a moment ago. Nothing was changed.");
      }
      // A story nobody was added for stays free for another campaign.
      await returnNewsFrom(db, ws, id, ready.filter((c) => !c.people.some((p) => added.includes(p.id))).map((c) => c.id));
      await recordRun(db, ctx, { playbook: "in_the_news", name: input.name, madeType: "campaign", madeId: id, people: added.length });
      return { campaignId: id, name: input.name, people: added.length };
    }),

  /* ── Launch to a new audience ── */
  audiences: workspaceProcedure.query(async ({ ctx }) => {
    const db = await dbOrThrow();
    const [sectorRows, personaRows] = await Promise.all([
      db.select({ id: researchSectors.id, name: researchSectors.name, status: researchSectors.status }).from(researchSectors).where(eq(researchSectors.workspaceId, ctx.workspace.id)).orderBy(researchSectors.name),
      db.select({ id: personas.id, name: personas.name }).from(personas).where(eq(personas.workspaceId, ctx.workspace.id)).orderBy(personas.name),
    ]);
    return { sectors: sectorRows, personas: personaRows };
  }),

  previewAudience: workspaceProcedure.input(audienceInput.refine(oneAudience, "Choose one audience.")).query(async ({ ctx, input }) => {
    const { name, status, overrides: o } = await newAudienceTargeting(await dbOrThrow(), ctx.workspace.id, input);
    const list = (v: unknown) => (Array.isArray(v) ? v : []).map(String);
    return {
      name, status, titles: list(o.targetTitles), industries: list(o.targetIndustries), places: list(o.targetGeographies), exclude: list(o.exclude),
      employeeMin: (o.employeeMin as number | undefined) ?? null, employeeMax: (o.employeeMax as number | undefined) ?? null,
    };
  }),

  startAudience: repProcedure
    .input(audienceInput.extend({ name: nameInput, offer: z.string().trim().max(1000).optional() }).refine(oneAudience, "Choose one audience."))
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrThrow();
      const { overrides, name, seed } = await newAudienceTargeting(db, ctx.workspace.id, input);
      if (!(overrides.targetTitles as string[]).length) throw nobody(`${name} has no job titles yet. Add them first, so the campaign knows who to look for.`);
      const caller = await callerFor(ctx);
      const made = await caller.are.campaigns.create({
        name: input.name, description: `Made by the Launch to a new audience playbook for ${name}.`,
        ...seed, targetProspectCount: NEW_AUDIENCE_PEOPLE, dailySendCap: NEW_AUDIENCE_PER_DAY,
        sequenceTemplate: "aggressive_3step", stepGapDays: 7, promptBody: newAudienceGuidance(input.offer), launch: false,
      });
      const id = made.id ?? null;
      await recordRun(db, ctx, { playbook: "new_audience", name: input.name, madeType: "campaign", madeId: id, people: 0 });
      return { campaignId: id, name: input.name };
    }),

  /* ── After an event ── */
  eventSources: workspaceProcedure.query(async ({ ctx }) => {
    const db = await dbOrThrow();
    const [lists, imports] = await Promise.all([
      db.select({ id: recordLists.id, name: recordLists.name, at: recordLists.updatedAt }).from(recordLists)
        .where(and(eq(recordLists.workspaceId, ctx.workspace.id), eq(recordLists.entityType, "people"))).orderBy(desc(recordLists.updatedAt)).limit(200),
      db.select({ id: contactImports.id, name: contactImports.filename, people: contactImports.importedRows, at: contactImports.createdAt }).from(contactImports)
        .where(and(eq(contactImports.workspaceId, ctx.workspace.id), eq(contactImports.status, "completed"), isNull(contactImports.undoneAt))).orderBy(desc(contactImports.createdAt)).limit(20),
    ]);
    return { lists, imports: imports.filter((i) => Number(i.people) > 0) };
  }),

  previewEvent: workspaceProcedure.input(sourceInput).query(async ({ ctx, input }) => {
    const a = await eventAudience(await dbOrThrow(), ctx.workspace.id, input as EventSource);
    if (!a) throw new TRPCError({ code: "NOT_FOUND", message: "That list is not in this workspace." });
    const unchecked = a.people.filter((p) => p.status === "not_checked");
    return {
      name: a.name, total: a.total, alreadyKnown: a.alreadyKnown, heldBack: a.heldBack, people: a.people.slice(0, 200).map(eventRow),
      ready: a.people.filter((p) => p.status === "ready").length,
      // What Verify takes, by kind of record, for the button that checks them.
      toCheck: { prospectIds: unchecked.filter((p) => p.type === "prospect").map((p) => p.id).slice(0, 200), contactIds: unchecked.filter((p) => p.type === "contact").map((p) => p.id).slice(0, 200) },
    };
  }),

  startEvent: repProcedure
    .input(z.object({ source: sourceInput, name: nameInput, event: z.string().trim().min(2, "Name the event").max(120), met: z.boolean(), offer: shortText }))
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrThrow();
      if (midSentence(input.event).length < 2) throw new TRPCError({ code: "BAD_REQUEST", message: "Name the event" });
      const a = await eventAudience(db, ctx.workspace.id, input.source as EventSource);
      if (!a) throw new TRPCError({ code: "NOT_FOUND", message: "That list is not in this workspace." });
      const ready = a.people.filter((p) => p.status === "ready").slice(0, SEQUENCE_PEOPLE_MAX);
      if (ready.length === 0) throw nobody("Nobody on this list can be added yet. The preview says why each person was left out.");
      return draftSequence(db, ctx, {
        playbook: "after_event", name: input.name, people: ready, steps: afterEventSteps(input),
        description: `Made by the After an event playbook from "${a.name}".`,
      });
    }),

  /* ── After a meeting or proposal ── */
  previewFollowUps: workspaceProcedure.query(async ({ ctx }) => {
    const db = await dbOrThrow();
    const [due, [row]] = await Promise.all([
      followUpsDue(db, ctx.workspace.id),
      db.select({ mode: workspaceSettings.followUpAutopilotMode }).from(workspaceSettings).where(eq(workspaceSettings.workspaceId, ctx.workspace.id)),
    ]);
    return {
      mode: row?.mode ?? "off", canTurnOn: roleRank(ctx.member.role) >= roleRank("admin"),
      due: due.map((c) => ({ key: c.key, kind: c.kind, name: c.toName, email: c.toEmail, label: c.label })),
    };
  }),

  startFollowUps: repProcedure.mutation(async ({ ctx }) => {
    const db = await dbOrThrow();
    const [row] = await db.select({ mode: workspaceSettings.followUpAutopilotMode }).from(workspaceSettings).where(eq(workspaceSettings.workspaceId, ctx.workspace.id));
    // Never turned down from Auto, nor up to it, from here.
    if (row?.mode === "approval" || row?.mode === "auto") throw nobody("Follow-up drafts are already on.");
    await (await callerFor(ctx)).relationshipHealth.setFollowUpSettings({ mode: "approval" });
    const due = (await followUpsDue(db, ctx.workspace.id)).length;
    await recordRun(db, ctx, { playbook: "after_meeting", name: "Follow-up drafts turned on", madeType: "drafts", madeId: null, people: due });
    return { due };
  }),
});
