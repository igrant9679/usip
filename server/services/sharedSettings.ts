/**
 * sharedSettings.ts — a workspace lets another follow its settings (owner,
 * 2026-12-31), a group at a time (shared/settingGroups). `workspace_setting_shares`
 * holds one row per group and borrower.
 *
 * Settings are read in some eighty places, by workspace, so the borrower's own
 * columns hold the lender's values and are kept that way:
 *   - `keepSettingsInStep` copies what differs, after any change made in the
 *     lending workspace (workspaceProcedure) and on a timer
 *   - `assertOwnSettings` refuses a change to them in the borrowing workspace,
 *     called by everything that writes one (settingShares.test.ts finds them)
 *   - `before` keeps what the borrower had, and stopping puts it back
 *
 * A borrowed group cannot be lent on, and a workspace that lends a group
 * cannot borrow it: there is always one place where a setting is changed.
 */
import { and, eq, inArray } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { brandVoiceProfiles, workspaceSettings, workspaceSettingShares, type WorkspaceSettingShare } from "../../drizzle/schema";
import { recordAudit } from "../audit";
import { getDb } from "../db";
import { SETTING_GROUPS, settingGroup, showSetting, type SettingGroup, type SettingGroupId } from "@shared/settingGroups";
import { namesOf } from "./lentMailboxes";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Values = Record<string, unknown>;

/** A handful of rows, asked for by every change: kept for a moment. */
const FRESH_MS = 30_000;
let kept: { at: number; rows: WorkspaceSettingShare[] } | null = null;

/** After a change, and for tests. */
export function forgetSettingShares(): void { kept = null; }

/** Every share there is; none while they can't be read (the timer puts right what that let through). */
export async function settingShares(): Promise<WorkspaceSettingShare[]> {
  if (kept && Date.now() - kept.at < FRESH_MS) return kept.rows;
  try {
    const db = await getDb();
    if (!db) return kept?.rows ?? [];
    const rows = await db.select().from(workspaceSettingShares);
    kept = { at: Date.now(), rows: Array.isArray(rows) ? rows.filter((r) => settingGroup(r.settingGroup)) : [] };
  } catch (e) {
    if (!kept) kept = { at: Date.now(), rows: [] };
    console.error("[sharedSettings] shares not read:", (e as Error).message);
  }
  return kept?.rows ?? [];
}

/* ─── a group's values ───────────────────────────────────────────────────── */

const VOICE = "voice.";
const columnsOf = (g: SettingGroup) => g.settings.map((s) => s.key).filter((k) => !k.startsWith(VOICE));
const voiceFieldsOf = (g: SettingGroup) => g.settings.map((s) => s.key).filter((k) => k.startsWith(VOICE)).map((k) => k.slice(VOICE.length));
const VOICE_DEFAULTS: Values = { tone: "professional", vocabulary: [], avoidWords: [], applyToAI: true };

/** Same setting: null and undefined are one, and so are lists and objects that hold the same. */
export const sameSetting = (a: unknown, b: unknown): boolean => {
  const norm = (v: unknown): unknown => v === undefined ? null
    : Array.isArray(v) ? v.map(norm)
      : v && typeof v === "object" && !(v instanceof Date) ? Object.fromEntries(Object.entries(v as Values).sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, x]) => [k, norm(x)]))
        : v;
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
};

type Row = { settings: Values | null; voice: Values | null };

async function rowsOf(db: Db, ids: number[]): Promise<Map<number, Row>> {
  const settings = await db.select().from(workspaceSettings).where(inArray(workspaceSettings.workspaceId, ids));
  const voices = await db.select().from(brandVoiceProfiles).where(inArray(brandVoiceProfiles.workspaceId, ids));
  return new Map(ids.map((id) => [id, {
    settings: (settings.find((r) => r.workspaceId === id) as Values | undefined) ?? null,
    voice: (voices.find((r) => r.workspaceId === id) as Values | undefined) ?? null,
  }]));
}

/** The group's values in one workspace, by the keys of shared/settingGroups. */
function valuesOf(g: SettingGroup, row: Row): Values {
  const out: Values = {};
  for (const k of columnsOf(g)) out[k] = row.settings?.[k] ?? null;
  for (const f of voiceFieldsOf(g)) out[VOICE + f] = row.voice ? row.voice[f] ?? null : VOICE_DEFAULTS[f];
  return out;
}

/** Write a group's values into a workspace; only what differs. Returns how many did. */
async function writeValues(db: Db, workspaceId: number, g: SettingGroup, values: Values, row: Row): Promise<number> {
  const now = valuesOf(g, row);
  // A setting this group gained after the share began is in no old copy: it stays as it is.
  const differs = Object.keys(now).filter((k) => k in values && !sameSetting(now[k], values[k]));
  const columns = Object.fromEntries(differs.filter((k) => !k.startsWith(VOICE)).map((k) => [k, values[k]]));
  const voice = Object.fromEntries(differs.filter((k) => k.startsWith(VOICE)).map((k) => [k.slice(VOICE.length), values[k]]));
  if (Object.keys(columns).length > 0) {
    if (row.settings) await db.update(workspaceSettings).set(columns as never).where(eq(workspaceSettings.workspaceId, workspaceId));
    else await db.insert(workspaceSettings).values({ workspaceId, ...columns } as never);
  }
  if (Object.keys(voice).length > 0) {
    if (row.voice) await db.update(brandVoiceProfiles).set(voice as never).where(eq(brandVoiceProfiles.workspaceId, workspaceId));
    else await db.insert(brandVoiceProfiles).values({ workspaceId, ...VOICE_DEFAULTS, ...voice } as never);
  }
  if (differs.length > 0) await forgetCached(workspaceId);
  return differs.length;
}

/** What reads these settings through a memory of its own. */
async function forgetCached(workspaceId: number): Promise<void> {
  const [window, revenue, tiers, research] = await Promise.all([import("./sendWindow"), import("./workspaceRevenue"), import("./aiTiers"), import("./research/context")]);
  window.invalidateSendWindowCache(workspaceId);
  revenue.invalidateRevenueSettings(workspaceId);
  tiers.forgetTierConfig(workspaceId);
  research.forgetResearchContext(workspaceId);
}

/* ─── lending ────────────────────────────────────────────────────────────── */

const isOff = (v: unknown) => v === null || v === undefined || v === "off" || v === false;

/** What would change in a workspace that starts to follow these groups, in words, and which autopilots that starts. */
export async function compareSettings(ownerWorkspaceId: number, targetWorkspaceId: number, groupIds: SettingGroupId[]) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const rows = await rowsOf(db, [ownerWorkspaceId, targetWorkspaceId]);
  return SETTING_GROUPS.filter((g) => groupIds.includes(g.id)).map((g) => {
    const theirs = valuesOf(g, rows.get(targetWorkspaceId)!), mine = valuesOf(g, rows.get(ownerWorkspaceId)!);
    const differs = g.settings.filter((s) => !sameSetting(theirs[s.key], mine[s.key]));
    return {
      group: g.id,
      label: g.label,
      changes: differs.map((s) => ({ label: s.label, from: s.quiet ? "" : showSetting(s, theirs[s.key]), to: s.quiet ? "" : showSetting(s, mine[s.key]) })),
      turnsOn: g.id === "autopilots" ? differs.filter((s) => /(Mode|Enabled)$/.test(s.key) && isOff(theirs[s.key]) && !isOff(mine[s.key])).map((s) => s.label) : [],
    };
  });
}

export async function lendSettings(input: { ownerWorkspaceId: number; targetWorkspaceId: number; targetName: string; groupId: SettingGroupId; userId: number }): Promise<{ already: boolean; changed: number }> {
  const { ownerWorkspaceId, targetWorkspaceId, groupId, targetName } = input;
  const g = settingGroup(groupId);
  const db = await getDb();
  if (!db || !g) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  forgetSettingShares();
  const same = (await settingShares()).filter((s) => s.settingGroup === groupId);
  if (same.some((s) => s.targetWorkspaceId === ownerWorkspaceId)) throw new TRPCError({ code: "BAD_REQUEST", message: `"${g.label}" follows another workspace here, so it can't be passed on.` });
  const theirs = same.find((s) => s.targetWorkspaceId === targetWorkspaceId);
  if (theirs?.ownerWorkspaceId === ownerWorkspaceId) return { already: true, changed: 0 };
  if (theirs) throw new TRPCError({ code: "CONFLICT", message: `"${g.label}" already follows another workspace in ${targetName}. Stop that first, under Settings → Sharing there.` });
  if (same.some((s) => s.ownerWorkspaceId === targetWorkspaceId)) throw new TRPCError({ code: "CONFLICT", message: `${targetName} shares its own "${g.label}" with another workspace. Stop that first, under Settings → Sharing there.` });
  const rows = await rowsOf(db, [ownerWorkspaceId, targetWorkspaceId]);
  const target = rows.get(targetWorkspaceId)!;
  // Together: what it had is on file before anything is overwritten.
  const changed = await db.transaction(async (tx) => {
    await tx.insert(workspaceSettingShares).values({ ownerWorkspaceId, targetWorkspaceId, settingGroup: groupId, before: valuesOf(g, target), createdByUserId: input.userId });
    return writeValues(tx as unknown as Db, targetWorkspaceId, g, valuesOf(g, rows.get(ownerWorkspaceId)!), target);
  });
  forgetSettingShares();
  return { already: false, changed };
}

/** End one share. The borrower gets back what it had, or keeps the lender's values as its own. */
export async function endSettingShare(share: WorkspaceSettingShare, opts: { keep: boolean }): Promise<void> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const g = settingGroup(share.settingGroup);
  await db.transaction(async (tx) => {
    await tx.delete(workspaceSettingShares).where(and(eq(workspaceSettingShares.id, share.id), eq(workspaceSettingShares.targetWorkspaceId, share.targetWorkspaceId)));
    if (opts.keep || !g || !share.before || typeof share.before !== "object") return;
    const target = (await rowsOf(tx as unknown as Db, [share.targetWorkspaceId])).get(share.targetWorkspaceId)!;
    await writeValues(tx as unknown as Db, share.targetWorkspaceId, g, share.before as Values, target);
  });
  forgetSettingShares();
}

/** The lender is being deleted: the borrowers keep the settings they have, now their own. */
export async function endSettingSharesOf(ownerWorkspaceId: number): Promise<number> {
  forgetSettingShares();
  const mine = (await settingShares()).filter((s) => s.ownerWorkspaceId === ownerWorkspaceId);
  for (const s of mine) await endSettingShare(s, { keep: true });
  return mine.length;
}

/** Copy what changed in the lending workspace to those that follow it. Costs nothing where nothing is lent. */
export async function keepSettingsInStep(ownerWorkspaceId: number): Promise<void> {
  const shares = (await settingShares()).filter((s) => s.ownerWorkspaceId === ownerWorkspaceId);
  if (shares.length === 0) return;
  const db = await getDb();
  if (!db) return;
  const rows = await rowsOf(db, Array.from(new Set([ownerWorkspaceId, ...shares.map((s) => s.targetWorkspaceId)])));
  const owner = rows.get(ownerWorkspaceId)!;
  if (!owner.settings) return;
  for (const s of shares) {
    const g = settingGroup(s.settingGroup)!;
    // The rows read above serve every group: no setting is in two of them.
    const changed = await writeValues(db, s.targetWorkspaceId, g, valuesOf(g, owner), rows.get(s.targetWorkspaceId)!);
    // In the borrower's own log, where its admins look for who changed something.
    if (changed > 0) await recordAudit({ workspaceId: s.targetWorkspaceId, actorUserId: null, action: "update", entityType: "settings_share", entityId: ownerWorkspaceId, after: { followsWorkspaceId: ownerWorkspaceId, settings: g.label, changed } });
  }
}

/** Every lender's, on a timer: for a change made outside a request. */
export async function keepAllSettingsInStep(): Promise<void> {
  forgetSettingShares();
  for (const id of Array.from(new Set((await settingShares()).map((s) => s.ownerWorkspaceId)))) await keepSettingsInStep(id);
}

/* ─── the borrower's side ────────────────────────────────────────────────── */

/** The groups this workspace follows, and whose they are. */
export async function borrowedGroups(workspaceId: number): Promise<Array<{ group: SettingGroupId; label: string; from: string; ownerWorkspaceId: number }>> {
  const mine = (await settingShares()).filter((s) => s.targetWorkspaceId === workspaceId);
  if (mine.length === 0) return [];
  const names = await namesOf(Array.from(new Set(mine.map((s) => s.ownerWorkspaceId))));
  return SETTING_GROUPS.flatMap((g) => {
    const s = mine.find((m) => m.settingGroup === g.id);
    return s ? [{ group: g.id, label: g.label, from: names.get(s.ownerWorkspaceId) ?? "Another workspace", ownerWorkspaceId: s.ownerWorkspaceId }] : [];
  });
}

/**
 * Refuse a change to a setting this workspace follows from another. `patch` is
 * what is about to be written, by column ("voice.tone" for a brand voice
 * field); one that is as it was already passes, so a form that sends all its
 * fields can still save the others.
 */
export async function assertOwnSettings(workspaceId: number, patch: Values): Promise<void> {
  const mine = (await settingShares()).filter((s) => s.targetWorkspaceId === workspaceId);
  if (mine.length === 0) return;
  const db = await getDb();
  if (!db) return;
  let row: Row | null = null;
  for (const s of mine) {
    const g = settingGroup(s.settingGroup)!;
    const touched = g.settings.filter((x) => patch[x.key] !== undefined);
    if (touched.length === 0) continue;
    row ??= (await rowsOf(db, [workspaceId])).get(workspaceId)!;
    const now = valuesOf(g, row);
    const changed = touched.find((x) => !sameSetting(now[x.key], patch[x.key]));
    if (!changed) continue;
    const from = (await namesOf([s.ownerWorkspaceId])).get(s.ownerWorkspaceId) ?? "Another workspace";
    throw new TRPCError({ code: "FORBIDDEN", message: `Not saved: "${changed.label}" follows ${from}. Change it there, or stop following it under Settings → Sharing.` });
  }
}
