/**
 * setupState.ts — what a workspace has set up (layout step 6, 2026-12-07).
 *
 * Two answers, each read as "is there at least one row":
 *
 *   checklist — the four steps Home lists for a new account until all are
 *     done: connect a mailbox, add a data source, say who you sell to,
 *     launch a campaign (one of its own: the sample one says nothing).
 *   inUse — whether a page the rail can tuck away has anything to show.
 *     A page counts as in use once it is set up OR holds work, so nothing
 *     with data on it is ever tucked away:
 *       calls     — a voice agent, or a call task
 *       linkedin  — a LinkedIn account connected through Unipile
 *       customers — a customer (a won deal makes one)
 *       inbound   — a form, landing page or chat agent, or a lead
 *
 * A data source counts when the workspace can use one: its own key, a key
 * another workspace lends it, or the shared pool (credentialView resolves
 * all three through services/keyShares).
 */
import { and, eq, inArray, notLike } from "drizzle-orm";
import {
  areCampaigns, calendarAccounts, chatAgents, customers, forms, icpProfiles, landingPages, leads,
  sendingAccounts, tasks, unipileAccounts, users, voiceAgents, workspaceMembers, workspaceSettings,
} from "../../drizzle/schema";
import { getDb } from "../db";
import { SAMPLE_CAMPAIGN_LIKE } from "@shared/sampleCampaign";
import { listSources } from "./prospectSources/registry";
import { credentialView } from "./prospectSources/credentials";

export type SetupChecklist = { mailbox: boolean; dataSource: boolean; icp: boolean; campaign: boolean };
export type PagesInUse = { calls: boolean; linkedin: boolean; customers: boolean; inbound: boolean };
export type SetupState = { checklist: SetupChecklist; inUse: PagesInUse };

/** Campaign statuses that mean it was launched: paused and finished ones were. */
export const LAUNCHED_CAMPAIGN_STATUSES = ["active", "paused", "completed"] as const;

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** True when the query finds a row. */
async function any(q: Promise<unknown[]>): Promise<boolean> {
  const rows = await q;
  return rows.length > 0;
}

async function hasDataSource(workspaceId: number): Promise<boolean> {
  for (const s of listSources()) {
    try {
      if ((await credentialView(workspaceId, s)).configured) return true;
    } catch {
      // One source's read failing says nothing about the others.
    }
  }
  return false;
}

/** How long somebody counts as new in a workspace. Counted from the invitation: the day it was accepted isn't kept. */
export const NEW_FOR_DAYS = 30;
export type MySetup = { isNew: boolean; steps: { profile: boolean; calendar: boolean; signature: boolean } };

/** What a member has set up for themself here, for the short list Home shows somebody new (2027-01-01). */
export async function getMySetup(workspaceId: number, userId: number): Promise<MySetup> {
  const db = await getDb();
  // Unknown is not "not set up", as below.
  if (!db) return { isNew: false, steps: { profile: true, calendar: true, signature: true } };
  const [[member], [person], [shared], calendar] = await Promise.all([
    db.select({ title: workspaceMembers.title, since: workspaceMembers.createdAt }).from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId))).limit(1),
    db.select({ name: users.name, signature: users.emailSignature }).from(users).where(eq(users.id, userId)).limit(1),
    db.select({ signature: workspaceSettings.emailSignature }).from(workspaceSettings).where(eq(workspaceSettings.workspaceId, workspaceId)).limit(1),
    any(db.select({ id: calendarAccounts.id }).from(calendarAccounts)
      .where(and(eq(calendarAccounts.workspaceId, workspaceId), eq(calendarAccounts.userId, userId))).limit(1)),
  ]);
  const written = (s: string | null | undefined) => !!s?.trim();
  return {
    isNew: !!member && Date.now() - +new Date(member.since) < NEW_FOR_DAYS * 86_400_000,
    steps: {
      profile: written(person?.name) && written(member?.title),
      calendar,
      // The workspace's own is used where a person has none, and is one.
      signature: written(person?.signature) || written(shared?.signature),
    },
  };
}

export async function getSetupState(workspaceId: number): Promise<SetupState> {
  const db = await getDb();
  if (!db) {
    // Unknown is not "not set up": with no answer, nothing is tucked away
    // and no checklist is shown.
    return {
      checklist: { mailbox: true, dataSource: true, icp: true, campaign: true },
      inUse: { calls: true, linkedin: true, customers: true, inbound: true },
    };
  }
  const ws = workspaceId;
  const one = <T extends { workspaceId: any; id: any }>(d: Db, t: T, ...more: any[]) =>
    any((d as any).select({ id: t.id }).from(t).where(and(eq(t.workspaceId, ws), ...more)).limit(1));

  const [
    mailbox, dataSource, icp, campaign,
    voiceAgent, callTask, linkedin, customer, form, landingPage, chatAgent, lead,
  ] = await Promise.all([
    one(db, sendingAccounts),
    hasDataSource(ws),
    one(db, icpProfiles, eq(icpProfiles.isActive, true)),
    one(db, areCampaigns, inArray(areCampaigns.status, [...LAUNCHED_CAMPAIGN_STATUSES]), notLike(areCampaigns.name, SAMPLE_CAMPAIGN_LIKE)),
    one(db, voiceAgents),
    one(db, tasks, eq(tasks.type, "call")),
    one(db, unipileAccounts, eq(unipileAccounts.provider, "LINKEDIN")),
    one(db, customers),
    one(db, forms),
    one(db, landingPages),
    one(db, chatAgents),
    one(db, leads),
  ]);

  return {
    checklist: { mailbox, dataSource, icp, campaign },
    inUse: {
      calls: voiceAgent || callTask,
      linkedin,
      customers: customer,
      inbound: form || landingPage || chatAgent || lead,
    },
  };
}
