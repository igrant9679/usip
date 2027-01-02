import {
  bigint,
  boolean,
  char,
  date,
  decimal,
  index,
  int,
  json,
  longtext,
  mediumtext,
  mysqlEnum,
  mysqlTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";

/* ──────────────────────────────────────────────────────────────────────────
   Auth & Multi-tenancy
   ────────────────────────────────────────────────────────────────────────── */

export const users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  avatarUrl: text("avatarUrl"),
  loginMethod: varchar("loginMethod", { length: 64 }),
  // Global super-admin flag (template default; we keep but use workspaceMembers.role for app roles)
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
  /** When this person last dismissed the What's new banner (migration 0462). */
  whatsNewSeenAt: timestamp("whatsNewSeenAt"),
  passwordHash: text("passwordHash"),
  /** Per-user override for outbound email signature. Overrides workspaceSettings.emailSignature when set. */
  emailSignature: text("emailSignature"),
  /** Selected colour theme (PALETTES id, e.g. "rose"). Null = default teal.
   *  Synced so the choice follows the user across devices (migration 0114). */
  themePalette: varchar("theme_palette", { length: 16 }),
  /** Elsie (the in-app guide) on/off, synced so the choice follows the user
   *  across devices — same reasoning as themePalette (migration 0133).
   *  NULL = never set, which means ON: a new user is who the guide is for. */
  elsieEnabled: boolean("elsie_enabled"),
  /** Which view of the one home page Velocity opens on (migration 0430, audit
   *  U33): "today" or "pipeline". NULL = never chose = the dashboard view. */
  homeView: varchar("home_view", { length: 16 }),
  /** TOTP MFA (migration 0116): base32 secret + activation time. A secret
   *  with NULL enabled-at = enrollment started but not yet confirmed. */
  // Encrypted at rest (services/totpSecret.ts, migration 0350): iv:tag:ciphertext hex.
  mfaTotpSecret: varchar("mfa_totp_secret", { length: 255 }),
  mfaTotpEnabledAt: timestamp("mfa_totp_enabled_at"),
  /**
   * Forgot-password (migration 0142). The SHA-256 HASH of the reset token, not
   * the token — a reset token is a full account takeover, so a database dump
   * must not hand one over. Deliberately unlike `workspaceMembers.inviteToken`,
   * which is stored raw: an invite only grants what the inviter chose to give.
   */
  passwordResetTokenHash: varchar("password_reset_token_hash", { length: 64 }),
  passwordResetExpiresAt: timestamp("password_reset_expires_at"),
  /**
   * Session revocation (migration 0209, audit 2026-10-20). Every session token
   * carries the version it was minted at; bumping this ends all of them at
   * once. Bumped by a password reset or change, a 2FA change, and an admin's
   * reset of either.
   */
  sessionVersion: int("session_version").default(0).notNull(),
  /**
   * The last TOTP time-step accepted for this account (migration 0209). A code
   * is good for ~90 seconds (±1 step of drift); without this the same code
   * could be replayed for that whole window.
   */
  mfaLastStep: int("mfa_last_step"),
  /**
   * Email verification for self-registered accounts (migration 0312, audit
   * 2026-10-20, F1). `emailVerifyTokenHash` marks an account as waiting: set
   * when a stranger registers and cleared when a link is opened, an
   * invitation is accepted or a password reset is completed (each proves the
   * mailbox). Until 2026-12-30 it was the hash of the link's own token, and
   * `emailVerifyExpiresAt` that link's end; links are signed now
   * (services/emailVerifyToken.ts) and the end is only kept for the old ones.
   * An account is waiting on verification only while it has a
   * token hash and no `emailVerifiedAt`: every account from before this, and
   * every invitee, SCIM or OAuth row, counts as verified.
   */
  emailVerifiedAt: timestamp("email_verified_at"),
  emailVerifyTokenHash: varchar("email_verify_token_hash", { length: 64 }),
  emailVerifyExpiresAt: timestamp("email_verify_expires_at"),
});
export type User = typeof users.$inferSelect;

/**
 * Single sessions ended before their expiry — what logout writes (migration
 * 0209). Keyed by the token's `jti`; a row outlives its token by nothing,
 * since expired rows are swept whenever a new one is written.
 */
export const revokedSessions = mysqlTable(
  "revoked_sessions",
  {
    jti: varchar("jti", { length: 32 }).primaryKey(),
    userId: int("userId").notNull(),
    expiresAt: timestamp("expiresAt").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byExpiry: index("ix_rs_expires").on(t.expiresAt) }),
);
export type InsertUser = typeof users.$inferInsert;

/**
 * One-time 2FA recovery codes (migration 0310, audit 2026-10-20, G15). A
 * lost phone used to mean an admin reset or a database ticket. Ten per
 * account, made at TOTP setup and on demand (making a new set deletes the
 * old one), stored as salted SHA-256 hashes, shown once. `usedAt` is what
 * spends a code: the sign-in sets it with a conditional UPDATE, so one code
 * cannot sign in twice, even from two requests at once.
 */
export const mfaBackupCodes = mysqlTable(
  "mfa_backup_codes",
  {
    id: int("id").autoincrement().primaryKey(),
    userId: int("userId").notNull(),
    codeHash: varchar("codeHash", { length: 64 }).notNull(),
    usedAt: timestamp("usedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byUser: index("ix_mbc_user").on(t.userId) }),
);

export const workspaces = mysqlTable("workspaces", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 120 }).notNull(),
  slug: varchar("slug", { length: 64 }).notNull().unique(),
  ownerUserId: int("ownerUserId").notNull(),
  logoUrl: text("logoUrl"),
  plan: mysqlEnum("plan", ["trial", "starter", "growth", "scale"]).default("trial").notNull(),
  archivedAt: timestamp("archivedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type Workspace = typeof workspaces.$inferSelect;

/**
 * A key one workspace lends another (owner ask 2026-11-13, migration 0440).
 * A LIVE LINK, not a copy: the row says "workspace `targetWorkspaceId` may use
 * workspace `ownerWorkspaceId`'s `keyKind` key"; the key itself stays in the
 * owner's settings and is read from there each time (services/keyShares), so
 * rotating or removing it there changes it everywhere, and deleting the row
 * stops the use at once. One lender per key per borrowing workspace.
 */
export const workspaceKeyShares = mysqlTable(
  "workspace_key_shares",
  {
    id: int("id").autoincrement().primaryKey(),
    ownerWorkspaceId: int("ownerWorkspaceId").notNull(),
    targetWorkspaceId: int("targetWorkspaceId").notNull(),
    keyKind: varchar("keyKind", { length: 32 }).notNull(),
    createdByUserId: int("createdByUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byTarget: uniqueIndex("uq_wks_target_kind").on(t.targetWorkspaceId, t.keyKind),
    byOwner: index("ix_wks_owner").on(t.ownerWorkspaceId),
  }),
);
export type WorkspaceKeyShare = typeof workspaceKeyShares.$inferSelect;

/**
 * A mailbox one workspace lends another (owner, 2026-12-31, migration 0484).
 * The borrower has a `sending_accounts` row of its own (`targetAccountId`), so
 * everything that lists, picks or pools mailboxes works as it does for any
 * other; this row ties it to the lender's (`ownerAccountId`), whose key,
 * address, limits and on/off it goes by (services/lentMailboxes).
 */
export const workspaceMailboxShares = mysqlTable(
  "workspace_mailbox_shares",
  {
    id: int("id").autoincrement().primaryKey(),
    ownerWorkspaceId: int("ownerWorkspaceId").notNull(),
    ownerAccountId: int("ownerAccountId").notNull(),
    targetWorkspaceId: int("targetWorkspaceId").notNull(),
    targetAccountId: int("targetAccountId").notNull(),
    /** The borrower switched it off for itself; the lender's own switch is on its own row. */
    offInTarget: boolean("offInTarget").default(false).notNull(),
    /** This share gave the borrower the lender's domain for answers to Velocity, so ending it takes that back. */
    gaveReplyDomain: boolean("gaveReplyDomain").default(false).notNull(),
    createdByUserId: int("createdByUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byTarget: uniqueIndex("uq_wms_target_account").on(t.targetWorkspaceId, t.ownerAccountId),
    byOwner: index("ix_wms_owner").on(t.ownerWorkspaceId),
  }),
);
export type WorkspaceMailboxShare = typeof workspaceMailboxShares.$inferSelect;

/**
 * A mailbox share that ended (migration 0485). The borrower's row for the
 * mailbox is gone, but what it sent is still answered, into the lender's
 * inbox; this says whose those answers are (services/sharedInbox).
 */
export const workspaceMailboxPastShares = mysqlTable(
  "workspace_mailbox_past_shares",
  {
    id: int("id").autoincrement().primaryKey(),
    ownerWorkspaceId: int("ownerWorkspaceId").notNull(),
    ownerAccountId: int("ownerAccountId").notNull(),
    targetWorkspaceId: int("targetWorkspaceId").notNull(),
    targetAccountId: int("targetAccountId").notNull(),
    endedAt: timestamp("endedAt").defaultNow().notNull(),
  },
  (t) => ({
    byOwner: index("ix_wmps_owner").on(t.ownerWorkspaceId, t.ownerAccountId),
    byTarget: index("ix_wmps_target").on(t.targetWorkspaceId),
  }),
);

/**
 * A voice agent one workspace lends another (owner, 2027-01-02; migration
 * 0501; services/lentVoiceAgents): which agent of the lender's stands behind
 * which row of the borrower's. A link: the phone account and the voice key
 * stay with the lender and are read there.
 */
export const workspaceVoiceAgentShares = mysqlTable(
  "workspace_voice_agent_shares",
  {
    id: int("id").autoincrement().primaryKey(),
    ownerWorkspaceId: int("ownerWorkspaceId").notNull(),
    ownerAgentId: int("ownerAgentId").notNull(),
    targetWorkspaceId: int("targetWorkspaceId").notNull(),
    targetAgentId: int("targetAgentId").notNull(),
    /** The borrower paused it for itself; the lender's own switch is on its own row. */
    offInTarget: boolean("offInTarget").default(false).notNull(),
    /** The borrower changed what it says, so the lender's words no longer come over. */
    ownWords: boolean("ownWords").default(false).notNull(),
    createdByUserId: int("createdByUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byTarget: uniqueIndex("uq_wvas_target_agent").on(t.targetWorkspaceId, t.ownerAgentId),
    byOwner: index("ix_wvas_owner").on(t.ownerWorkspaceId),
  }),
);
export type WorkspaceVoiceAgentShare = typeof workspaceVoiceAgentShares.$inferSelect;

/**
 * A group of settings one workspace shares with another (owner, 2026-12-31,
 * migration 0484): the borrower's own settings are kept equal to the lender's
 * for that group (services/sharedSettings). `before` is what the borrower had,
 * so ending the share can put it back. One lender per group per borrower.
 */
export const workspaceSettingShares = mysqlTable(
  "workspace_setting_shares",
  {
    id: int("id").autoincrement().primaryKey(),
    ownerWorkspaceId: int("ownerWorkspaceId").notNull(),
    targetWorkspaceId: int("targetWorkspaceId").notNull(),
    settingGroup: varchar("settingGroup", { length: 32 }).notNull(),
    before: json("before"),
    createdByUserId: int("createdByUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byTarget: uniqueIndex("uq_wss_target_group").on(t.targetWorkspaceId, t.settingGroup),
    byOwner: index("ix_wss_owner").on(t.ownerWorkspaceId),
  }),
);
export type WorkspaceSettingShare = typeof workspaceSettingShares.$inferSelect;

/** Email-less, role-scoped activation links (migration 0091). A recipient who
 *  opens /join?token=… registers their OWN email + password and is added to
 *  this workspace at `role`. Single-use: `usedAt` is set on the first
 *  successful registration and the link stops working. Expiry mirrors the
 *  workspace invite-expiry setting (null = never). */
export const workspaceInviteLinks = mysqlTable("workspace_invite_links", {
  id: int("id").autoincrement().primaryKey(),
  workspaceId: int("workspaceId").notNull(),
  token: varchar("token", { length: 64 }).notNull().unique(),
  role: mysqlEnum("role", ["super_admin", "admin", "manager", "rep"]).default("rep").notNull(),
  title: varchar("title", { length: 120 }),
  quota: decimal("quota", { precision: 14, scale: 2 }),
  createdByUserId: int("createdByUserId").notNull(),
  expiresAt: timestamp("expiresAt"),
  usedAt: timestamp("usedAt"),
  usedByUserId: int("usedByUserId"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export const workspaceMembers = mysqlTable(
  "workspace_members",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(),
    role: mysqlEnum("role", ["super_admin", "admin", "manager", "rep"]).default("rep").notNull(),
    title: varchar("title", { length: 120 }),
    territoryId: int("territoryId"),
    quota: decimal("quota", { precision: 14, scale: 2 }),
    deactivatedAt: timestamp("deactivatedAt"),
    lastActiveAt: timestamp("lastActiveAt"),
    /** Personal notification email (may differ from login email) */
    notifEmail: varchar("notifEmail", { length: 320 }),
    /** JSON: { sequence_reply: bool, social_response: bool, workflow_alert: bool, system: bool } */
    notifPrefs: json("notifPrefs"),
    /** Secure random token for invite-link acceptance */
    inviteToken: varchar("inviteToken", { length: 64 }),
    /** When the invite token expires (null = no expiry) */
    inviteExpiresAt: timestamp("inviteExpiresAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    uq: uniqueIndex("uq_ws_user").on(t.workspaceId, t.userId),
    byWs: index("ix_wsm_ws").on(t.workspaceId),
  }),
);
export type WorkspaceMember = typeof workspaceMembers.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Territories (Module 10)
   ────────────────────────────────────────────────────────────────────────── */

export const territories = mysqlTable(
  "territories",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    rules: json("rules"), // {geo:[], industries:[], sizes:[]}
    ownerUserId: int("ownerUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byWs: index("ix_terr_ws").on(t.workspaceId) }),
);

/* ──────────────────────────────────────────────────────────────────────────
   CRM Spine
   ────────────────────────────────────────────────────────────────────────── */

export const accounts = mysqlTable(
  "accounts",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 200 }).notNull(),
    domain: varchar("domain", { length: 200 }),
    industry: varchar("industry", { length: 80 }),
    employeeBand: varchar("employeeBand", { length: 40 }),
    revenueBand: varchar("revenueBand", { length: 40 }),
    region: varchar("region", { length: 80 }),
    parentAccountId: int("parentAccountId"), // hierarchy
    territoryId: int("territoryId"),
    ownerUserId: int("ownerUserId"),
    arr: decimal("arr", { precision: 14, scale: 2 }).default("0"),
    color: varchar("color", { length: 16 }),
    notes: text("notes"),
    customFields: json("customFields"), // admin-defined custom field values
    // ── Company/account system (migration 0098) — `accounts` is the
    //    workspace-account layer; global_organizations is the shared layer. ──
    globalOrganizationId: int("global_organization_id"),
    normalizedName: varchar("normalized_name", { length: 200 }),
    normalizedDomain: varchar("normalized_domain", { length: 200 }),
    websiteUrl: text("website_url"),
    linkedinCompanyUrl: text("linkedin_company_url"),
    subIndustry: varchar("sub_industry", { length: 80 }),
    employeeCount: int("employee_count"),
    revenue: decimal("revenue", { precision: 16, scale: 2 }),
    description: text("description"),
    hqCity: varchar("hq_city", { length: 80 }),
    hqState: varchar("hq_state", { length: 80 }),
    hqCountry: varchar("hq_country", { length: 80 }),
    companyPhone: varchar("company_phone", { length: 40 }),
    foundedYear: int("founded_year"),
    logoUrl: text("logo_url"),
    logoSourceType: varchar("logo_source_type", { length: 32 }),
    logoSourceUrl: text("logo_source_url"),
    logoStatus: varchar("logo_status", { length: 24 }).default("unknown").notNull(),
    logoLastVerifiedAt: timestamp("logo_last_verified_at"),
    accountStage: varchar("account_stage", { length: 64 }),
    accountScore: decimal("account_score", { precision: 6, scale: 2 }),
    accountRating: varchar("account_rating", { length: 16 }),
    crmSyncStatus: varchar("crm_sync_status", { length: 24 }).default("not_synced").notNull(),
    crmExternalId: varchar("crm_external_id", { length: 128 }),
    sourceType: varchar("source_type", { length: 32 }),
    /** The research sector the company belongs to (migration 0208), whatever created it. See @shared/researchSource. */
    researchSectorId: int("research_sector_id"),
    dataStatus: varchar("data_status", { length: 16 }).default("partial").notNull(),
    // ── Brand identity reconciliation (migration 0152) — canonical facts the
    //    reconciler derives from brand_observations; `name` stays the display
    //    name, `legal_name` keeps the suffixed legal form when known. ──
    legalName: varchar("legal_name", { length: 240 }),
    brandConfidence: int("brand_confidence"), // 0–100, same vocabulary as fieldMerge CONFIDENCE
    brandVerifiedAt: timestamp("brand_verified_at"),
    brandOverride: json("brand_override"), // { name?, domain?, byUserId, at, reason? } — reconciler never touches overridden fields
    /** field → {source, confidence, at, corroboratedBy?} — migration 0154.
     *  The company-side provenance ledger (same shape as prospects'). */
    fieldProvenance: json("field_provenance"),
    lastEnrichedAt: timestamp("last_enriched_at"),
    archivedAt: timestamp("archived_at"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_acc_ws").on(t.workspaceId),
    byParent: index("ix_acc_parent").on(t.parentAccountId),
    byNormDomain: index("ix_acc_norm_domain").on(t.workspaceId, t.normalizedDomain),
    byNormName: index("ix_acc_norm_name").on(t.workspaceId, t.normalizedName),
    byResearchSector: index("ix_accounts_research_sector").on(t.workspaceId, t.researchSectorId),
    byGlobalOrg: index("ix_acc_global_org").on(t.globalOrganizationId),
  }),
);
export type Account = typeof accounts.$inferSelect;

export const contacts = mysqlTable(
  "contacts",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    accountId: int("accountId"),
    firstName: varchar("firstName", { length: 80 }).notNull(),
    lastName: varchar("lastName", { length: 80 }).notNull(),
    title: varchar("title", { length: 120 }),
    email: varchar("email", { length: 320 }),
    phone: varchar("phone", { length: 40 }),
    linkedinUrl: text("linkedinUrl"),
    city: varchar("city", { length: 80 }),
    seniority: varchar("seniority", { length: 32 }),
    isPrimary: boolean("isPrimary").default(false).notNull(),
    ownerUserId: int("ownerUserId"),
    customFields: json("customFields"),
    // Email verification (Module 13 — VER-001..VER-005)
    emailVerificationStatus: varchar("emailVerificationStatus", { length: 20 }), // safe|invalid|risky|catch_all|unknown
    emailVerifiedAt: timestamp("emailVerifiedAt"),
    emailVerificationData: json("emailVerificationData"), // full Reoon response
    // Relationship strength (Migration 0050)
    relStrengthScore: int("relStrengthScore"),
    relStrengthLabel: varchar("relStrengthLabel", { length: 16 }),
    relStrengthAt: timestamp("relStrengthAt"),
    // Company system (migration 0098): global-org link (accountId already above).
    globalOrganizationId: int("global_organization_id"),
    companyName: varchar("company_name", { length: 200 }),
    companyDomain: varchar("company_domain", { length: 200 }),
    /** People-as-master (migration 0160): the canonical People record this
     *  contact is linked to — the contacts-side mirror of
     *  prospect_queue.person_prospect_id. Written by personLink's contact
     *  seams + backfill; the People tab is where the person renders. */
    personProspectId: int("person_prospect_id"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_con_ws").on(t.workspaceId),
    byAcc: index("ix_con_acc").on(t.accountId),
    byPerson: index("ix_contacts_person").on(t.personProspectId),
  }),
);
export type Contact = typeof contacts.$inferSelect;

export const leads = mysqlTable(
  "leads",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    firstName: varchar("firstName", { length: 80 }).notNull(),
    lastName: varchar("lastName", { length: 80 }).notNull(),
    email: varchar("email", { length: 320 }),
    phone: varchar("phone", { length: 40 }),
    company: varchar("company", { length: 200 }),
    title: varchar("title", { length: 120 }),
    source: varchar("source", { length: 60 }),
    status: mysqlEnum("status", [
      "new",
      "working",
      "qualified",
      "unqualified",
      "converted",
    ]).default("new").notNull(),
    score: int("score").default(0).notNull(), // 0-100
    grade: varchar("grade", { length: 4 }), // A/B/C/D
    scoreReasons: json("scoreReasons"),
    // When the score was last worked out; null = never (migration 0280, audit P12).
    scoredAt: timestamp("scoredAt"),
    tags: json("tags"),
    convertedContactId: int("convertedContactId"),
    convertedAccountId: int("convertedAccountId"),
    convertedOpportunityId: int("convertedOpportunityId"),
    ownerUserId: int("ownerUserId"),
    customFields: json("customFields"),
    // AI next-action suggestion (Migration 0050)
    aiNextAction: varchar("aiNextAction", { length: 40 }),
    aiNextActionNote: text("aiNextActionNote"),
    aiNextActionAt: timestamp("aiNextActionAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_lead_ws").on(t.workspaceId),
    byScore: index("ix_lead_score").on(t.workspaceId, t.score),
    byScoredAt: index("ix_lead_scored").on(t.workspaceId, t.scoredAt),
    byEmail: index("ix_lead_email").on(t.workspaceId, t.email),
  }),
);
export type Lead = typeof leads.$inferSelect;

export const opportunities = mysqlTable(
  "opportunities",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    accountId: int("accountId").notNull(),
    name: varchar("name", { length: 200 }).notNull(),
    // Widened from ENUM to VARCHAR in migration 0082 so per-workspace
    // pipelines can define custom stage keys. Legacy values still apply
    // for the default pipeline.
    stage: varchar("stage", { length: 60 }).default("discovery").notNull(),
    value: decimal("value", { precision: 14, scale: 2 }).default("0").notNull(),
    winProb: int("winProb").default(20).notNull(),
    closeDate: timestamp("closeDate"),
    daysInStage: int("daysInStage").default(0).notNull(),
    /**
     * Migration 0211 (audit 2026-10-20, R14/R16/R17): when the deal entered its
     * current stage, and when it was won or lost. daysInStage was reset to 0 on
     * every move and never counted up, so stuck-deal alerts never fired; and
     * nothing recorded WHEN a deal closed, so quota and every "won this month"
     * read updatedAt — any later edit moved a win into the current period.
     * Written only by services/stageChange.ts.
     */
    stageEnteredAt: timestamp("stageEnteredAt"),
    wonAt: timestamp("wonAt"),
    lostAt: timestamp("lostAt"),
    aiNote: text("aiNote"),
    nextStep: text("nextStep"),
    lostReason: varchar("lostReason", { length: 120 }),
    winReason: varchar("winReason", { length: 120 }),
    // A rep's forecast call — @shared/forecastCategory (migration 0301, R41).
    // NULL: counted by win %, as before.
    forecastCategory: varchar("forecastCategory", { length: 16 }),
    lastActivityAt: timestamp("lastActivityAt"),
    pipelineId: int("pipelineId"),
    /** The product (products.id) it is about, migration 0491. Its lines say what is priced. */
    productId: int("productId"),
    campaignId: int("campaignId"),
    ownerUserId: int("ownerUserId"),
    customFields: json("customFields"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_opp_ws").on(t.workspaceId),
    byStage: index("ix_opp_stage").on(t.workspaceId, t.stage),
    byPipeline: index("ix_opp_pipeline").on(t.workspaceId, t.pipelineId),
    byLastActivity: index("ix_opp_last_activity").on(t.workspaceId, t.lastActivityAt),
    /** 0211: quota and "won this period" read wins by date. */
    byWonAt: index("ix_opp_won_at").on(t.workspaceId, t.wonAt),
  }),
);
export type Opportunity = typeof opportunities.$inferSelect;

/**
 * Every change of a deal's forecast category (migration 0403, audit
 * 2026-10-20, F29): who set it, when, from what, and whether it was someone
 * other than the deal's owner — a manager's override of the rep's call.
 */
export const opportunityForecastChanges = mysqlTable(
  "opportunity_forecast_changes",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    opportunityId: int("opportunityId").notNull(),
    fromCategory: varchar("fromCategory", { length: 16 }),
    toCategory: varchar("toCategory", { length: 16 }),
    changedByUserId: int("changedByUserId"),
    ownerUserId: int("ownerUserId"),
    isOverride: boolean("isOverride").default(false).notNull(),
    note: varchar("note", { length: 500 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byOpp: index("ix_ofc_opp").on(t.workspaceId, t.opportunityId) }),
);
export type OpportunityForecastChange = typeof opportunityForecastChanges.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   CRM polish (migration 0081): notes + multi-pipeline support
   ────────────────────────────────────────────────────────────────────────── */

export const crmNotes = mysqlTable(
  "crm_notes",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    entityType: varchar("entityType", { length: 30 }).notNull(), // account|contact|lead|opportunity|customer|prospect
    entityId: int("entityId").notNull(),
    body: text("body").notNull(),
    pinned: boolean("pinned").default(false).notNull(),
    createdByUserId: int("createdByUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byEntity: index("ix_crm_notes_entity").on(t.workspaceId, t.entityType, t.entityId),
  }),
);
export type CrmNote = typeof crmNotes.$inferSelect;

export const crmPipelines = mysqlTable(
  "crm_pipelines",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    isDefault: boolean("isDefault").default(false).notNull(),
    sortOrder: int("sortOrder").default(0).notNull(),
    /** The product (products.id) its deals are about, migration 0491. Never the default's: that one takes every deal. */
    productId: int("productId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_crm_pipelines_ws").on(t.workspaceId),
  }),
);
export type CrmPipeline = typeof crmPipelines.$inferSelect;

export const crmPipelineStages = mysqlTable(
  "crm_pipeline_stages",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    pipelineId: int("pipelineId").notNull(),
    key: varchar("key", { length: 60 }).notNull(),
    label: varchar("label", { length: 120 }).notNull(),
    sortOrder: int("sortOrder").default(0).notNull(),
    defaultWinProb: int("defaultWinProb").default(20).notNull(),
    isWon: boolean("isWon").default(false).notNull(),
    isLost: boolean("isLost").default(false).notNull(),
    /** What a deal is here for, and the steps that move it on (0494, @shared/stageGuide). */
    goal: varchar("goal", { length: 300 }),
    steps: json("steps").$type<string[]>(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byPipeline: index("ix_crm_stages_pipeline").on(t.workspaceId, t.pipelineId, t.sortOrder),
  }),
);
export type CrmPipelineStage = typeof crmPipelineStages.$inferSelect;

/**
 * A company's check-in that somebody snoozed (`until`) or deleted (`until`
 * null: until somebody is in touch after `heldAt`). Migration 0499;
 * services/checkInHolds.ts.
 */
export const checkInHolds = mysqlTable(
  "check_in_holds",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    accountId: int("accountId").notNull(),
    until: timestamp("until"),
    heldAt: timestamp("heldAt").defaultNow().notNull(),
    byUserId: int("byUserId"),
  },
  (t) => ({
    byAccount: uniqueIndex("ux_cih_account").on(t.workspaceId, t.accountId),
  }),
);

/** A step of a stage that is done on a deal (0495, services/stageGuide.ts). */
export const dealStageSteps = mysqlTable(
  "deal_stage_steps",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    opportunityId: int("opportunityId").notNull(),
    stage: varchar("stage", { length: 60 }).notNull(),
    step: varchar("step", { length: 200 }).notNull(),
    doneByUserId: int("doneByUserId"),
    doneAt: timestamp("doneAt").defaultNow().notNull(),
  },
  (t) => ({
    uqStep: uniqueIndex("uq_dss_step").on(t.opportunityId, t.stage, t.step),
    byWs: index("ix_dss_ws").on(t.workspaceId),
  }),
);

export const crmTerritoryRules = mysqlTable(
  "crm_territory_rules",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    priority: int("priority").default(100).notNull(),
    industry: varchar("industry", { length: 80 }),
    country: varchar("country", { length: 80 }),
    state: varchar("state", { length: 80 }),
    companyContains: varchar("companyContains", { length: 120 }),
    territoryId: int("territoryId"),
    ownerUserId: int("ownerUserId"),
    active: boolean("active").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_crm_terr_rules_ws").on(t.workspaceId, t.priority, t.active),
  }),
);
export type CrmTerritoryRule = typeof crmTerritoryRules.$inferSelect;

export const opportunityContactRoles = mysqlTable(
  "opportunity_contact_roles",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    opportunityId: int("opportunityId").notNull(),
    contactId: int("contactId").notNull(),
    role: mysqlEnum("role", [
      "champion",
      "decision_maker",
      "influencer",
      "evaluator",
      "blocker",
      "user",
      "other",
    ]).default("influencer").notNull(),
    isPrimary: boolean("isPrimary").default(false).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byOpp: index("ix_ocr_opp").on(t.opportunityId),
    uq: uniqueIndex("uq_ocr").on(t.opportunityId, t.contactId, t.role),
  }),
);

/* ──────────────────────────────────────────────────────────────────────────
   Tasks & Activities
   ────────────────────────────────────────────────────────────────────────── */

export const tasks = mysqlTable(
  "tasks",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    title: varchar("title", { length: 240 }).notNull(),
    description: text("description"),
    type: mysqlEnum("type", [
      "call",
      "email",
      "meeting",
      "linkedin",
      "todo",
      "follow_up",
      // ── Migration 0099: expanded task taxonomy (tasks-calls-deals spec §1) ──
      "social_touch",
      "manual_email",
      "meeting_prep",
      "crm_update",
      "generic_action",
    ]).default("todo").notNull(),
    priority: mysqlEnum("priority", ["low", "normal", "high", "urgent"]).default("normal").notNull(),
    status: mysqlEnum("status", [
      "open",
      "done",
      "cancelled",
      // ── Migration 0099: richer lifecycle + AI-draft state ──
      "in_progress",
      "snoozed",
      "draft", // AI-proposed task awaiting approval (autopilot "approval" mode)
    ]).default("open").notNull(),
    dueAt: timestamp("dueAt"),
    completedAt: timestamp("completedAt"),
    ownerUserId: int("ownerUserId"),
    relatedType: varchar("relatedType", { length: 30 }),
    relatedId: int("relatedId"),
    // ── Migration 0099: sequence link, outcome, snooze + AI provenance ──
    sequenceId: int("sequenceId"),
    disposition: varchar("disposition", { length: 48 }), // outcome on completion (completed|no_answer|left_voicemail|rescheduled…)
    snoozedUntil: timestamp("snoozedUntil"),
    // How this task came to exist. Drives the Tasks page filters + autopilot dedupe.
    source: mysqlEnum("source", ["manual", "sequence", "ai", "import", "workflow"]).default("manual").notNull(),
    aiReasoning: text("aiReasoning"), // why the AI proposed this action (autopilot)
    aiConfidence: int("aiConfidence"), // 0-100 model confidence for AI-sourced tasks
    /** Which automatic source filed it, for its daily cap (audit L15, migration 0321; services/autoTaskCap.ts). */
    autoSource: varchar("autoSource", { length: 32 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byOwner: index("ix_task_owner").on(t.workspaceId, t.ownerUserId, t.status),
    byRel: index("ix_task_rel").on(t.relatedType, t.relatedId),
    bySource: index("ix_task_source").on(t.workspaceId, t.status, t.source),
  }),
);

/**
 * meetings — first-class CRM meeting object (Migration 0100), distinct from raw
 * calendarEvents. Powers /v2/meetings + the autonomous AI meeting scheduler.
 * A meeting starts life as `proposed` (AI-drafted times + invite), then on
 * approve/auto-send becomes `scheduled` and (when the owner has a connected
 * calendar) links a real calendarEvents row via `calendarEventId`.
 */
export const meetings = mysqlTable(
  "meetings",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    ownerUserId: int("ownerUserId"),
    // polymorphic link to the person/company (matches tasks/activities convention)
    relatedType: varchar("relatedType", { length: 30 }),
    relatedId: int("relatedId"),
    // denormalized attendee info so the list renders without joins
    contactName: varchar("contactName", { length: 200 }),
    // Migration 0454 (MissionForge review, step 5): the transcript someone
    // pasted or uploaded, and the minutes they ticked and saved
    // ({ summary, minutes[], decisions[], actions[], savedAt, savedBy }).
    transcript: mediumtext("transcript"),
    minutes: json("minutes"),
    contactEmail: varchar("contactEmail", { length: 320 }),
    company: varchar("company", { length: 200 }),
    title: varchar("title", { length: 240 }).notNull(),
    status: mysqlEnum("status", [
      "proposed",   // AI/manual draft with candidate times, not sent
      "invited",    // invite sent, awaiting confirmation
      "scheduled",  // confirmed / on the calendar
      "completed",
      "no_show",
      "cancelled",
      "rescheduled",
    ]).default("proposed").notNull(),
    proposedTimes: json("proposedTimes"), // string[] of ISO datetimes the AI/rep suggested
    scheduledAt: timestamp("scheduledAt"),
    durationMin: int("durationMin").default(30).notNull(),
    meetingUrl: text("meetingUrl"),
    location: varchar("location", { length: 240 }),
    inviteMessage: text("inviteMessage"), // AI-drafted invite/email body
    source: mysqlEnum("source", ["manual", "ai", "are", "inbound"]).default("manual").notNull(),
    aiReasoning: text("aiReasoning"),
    aiConfidence: int("aiConfidence"),
    inviteSent: boolean("inviteSent").default(false).notNull(),
    calendarEventId: int("calendarEventId"), // FK → calendarEvents when pushed to a provider
    calendarAccountId: int("calendarAccountId"),
    disposition: varchar("disposition", { length: 48 }),
    // When the pre-meeting reminder email was sent to the attendee (Migration 0111).
    reminderSentAt: timestamp("reminderSentAt"),
    // The attendee's answer to the calendar invite, read back from the owner's
    // calendar (Migration 0190): none | accepted | tentative | declined.
    attendeeResponse: varchar("attendeeResponse", { length: 16 }),
    attendeeRespondedAt: timestamp("attendeeRespondedAt"),
    // No event until accepted (Migration 0200, owner ask 2026-10-06): an
    // un-agreed proposal is emailed with its times as links to /m/:token;
    // the calendar event is created only when the prospect confirms one.
    proposalToken: varchar("proposalToken", { length: 64 }),
    proposalSentAt: timestamp("proposalSentAt"),
    // A booking's own page, /m/b/:token, where the person who booked can
    // reschedule or cancel (Migration 0380, audit F47). Set on bookings made
    // through a booking link or the chat agent; null on everything else.
    manageToken: varchar("manageToken", { length: 64 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byStatus: index("ix_meeting_status").on(t.workspaceId, t.status),
    byOwner: index("ix_meeting_owner").on(t.workspaceId, t.ownerUserId),
    byRel: index("ix_meeting_rel").on(t.relatedType, t.relatedId),
    byProposalToken: uniqueIndex("ux_meetings_proposal_token").on(t.proposalToken),
    byManageToken: uniqueIndex("ux_meetings_manage_token").on(t.manageToken),
  }),
);
export type Meeting = typeof meetings.$inferSelect;

/**
 * forms + form_submissions (Migration 0103) — lead-capture forms with
 * autonomous handling: a submission can auto-create a lead, auto-route it to a
 * rep, and auto-enroll it in a sequence, feeding the top of the pipeline.
 */
export const forms = mysqlTable(
  "forms",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    publicId: varchar("publicId", { length: 32 }).notNull().unique(), // nanoid — public form URL
    title: varchar("title", { length: 200 }).notNull(),
    description: text("description"),
    // fields: array of { key, label, required } chosen from a standard palette
    fields: json("fields"),
    status: mysqlEnum("status", ["active", "inactive"]).default("active").notNull(),
    // ── Autonomous handling of submissions ──
    autoCreateLead: boolean("autoCreateLead").default(true).notNull(),
    autoRoute: boolean("autoRoute").default(true).notNull(),         // assign owner via leadRouting rules
    autoEnrollSequenceId: int("autoEnrollSequenceId"),               // enroll the new lead into this sequence
    /** The product or service it sells (0491); null for nothing in particular. */
    productId: int("productId"),
    redirectUrl: text("redirectUrl"),
    submitCount: int("submitCount").default(0).notNull(),
    // Visitors who opened the form, once per visitor per day, so the list can
    // show a conversion rate (Migration 0381, audit F47; same rule as
    // landing_pages.viewCount).
    viewCount: int("viewCount").default(0).notNull(),
    createdByUserId: int("createdByUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_form_ws").on(t.workspaceId),
    byPublic: index("ix_form_public").on(t.publicId),
  }),
);
export type Form = typeof forms.$inferSelect;

export const formSubmissions = mysqlTable(
  "form_submissions",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    formId: int("formId").notNull(),
    data: json("data"),
    name: varchar("name", { length: 200 }),
    email: varchar("email", { length: 320 }),
    company: varchar("company", { length: 200 }),
    leadId: int("leadId"),                 // lead auto-created from this submission
    routedToUserId: int("routedToUserId"), // rep it was auto-routed to
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byForm: index("ix_fsub_form").on(t.workspaceId, t.formId),
    byLead: index("ix_fsub_lead").on(t.leadId),
  }),
);
export type FormSubmission = typeof formSubmissions.$inferSelect;

/**
 * A landing page's submissions — the sibling of `form_submissions`.
 *
 * 🔴 WHAT THIS FIXES. `landingPages.submit` created a lead, routed it, enrolled
 * it and incremented a counter — and stored the submitted DATA nowhere. Three
 * ordinary paths therefore lost it outright: `autoCreateLead` switched off, a
 * submission carrying neither an email nor a first name, and a lead insert that
 * throws (the handler catches and continues, by design). In all three the
 * counter still ticks, so the page reports a submission whose contents no
 * longer exist anywhere.
 *
 * Deliberately the same shape as `form_submissions`, including keeping the full
 * payload in `data`: the two capture surfaces are the same product idea and had
 * already diverged once by drifting apart quietly.
 */
export const landingPageSubmissions = mysqlTable(
  "landing_page_submissions",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    pageId: int("pageId").notNull(),
    data: json("data"),
    name: varchar("name", { length: 200 }),
    email: varchar("email", { length: 320 }),
    company: varchar("company", { length: 200 }),
    leadId: int("leadId"),                 // lead auto-created from this submission, if any
    routedToUserId: int("routedToUserId"), // rep it was auto-routed to
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byPage: index("ix_lpsub_page").on(t.workspaceId, t.pageId),
    byLead: index("ix_lpsub_lead").on(t.leadId),
  }),
);
export type LandingPageSubmission = typeof landingPageSubmissions.$inferSelect;

export const activities = mysqlTable(
  "activities",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    type: mysqlEnum("type", [
      "call",
      "meeting",
      "email",
      "note",
      "linkedin",
      "stage_change",
      "system",
    ]).notNull(),
    relatedType: varchar("relatedType", { length: 30 }).notNull(), // account|contact|lead|opportunity|customer
    relatedId: int("relatedId").notNull(),
    subject: varchar("subject", { length: 240 }),
    body: text("body"), // markdown notes
    // Call fields
    callDisposition: mysqlEnum("callDisposition", [
      "connected",
      "voicemail",
      "no_answer",
      "bad_number",
      "gatekeeper",
      "callback_requested",
      "not_interested",
    ]),
    callDurationSec: int("callDurationSec"),
    callOutcome: text("callOutcome"),
    // Meeting fields
    meetingStartedAt: timestamp("meetingStartedAt"),
    meetingEndedAt: timestamp("meetingEndedAt"),
    meetingAttendees: json("meetingAttendees"),
    mentions: json("mentions"), // [userId,...]
    occurredAt: timestamp("occurredAt").defaultNow().notNull(),
    actorUserId: int("actorUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byRel: index("ix_act_rel").on(t.relatedType, t.relatedId),
    byWs: index("ix_act_ws").on(t.workspaceId, t.occurredAt),
  }),
);

export const attachments = mysqlTable(
  "attachments",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    relatedType: varchar("relatedType", { length: 30 }).notNull(),
    relatedId: int("relatedId").notNull(),
    fileKey: varchar("fileKey", { length: 512 }).notNull(),
    url: text("url").notNull(),
    fileName: varchar("fileName", { length: 255 }).notNull(),
    mimeType: varchar("mimeType", { length: 120 }),
    sizeBytes: int("sizeBytes"),
    uploadedByUserId: int("uploadedByUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byRel: index("ix_att_rel").on(t.relatedType, t.relatedId) }),
);

/* ──────────────────────────────────────────────────────────────────────────
   Sequences & Enrollments & Email Drafts
   ────────────────────────────────────────────────────────────────────────── */

export const sequences = mysqlTable(
  "sequences",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 200 }).notNull(),
    description: text("description"),
    status: mysqlEnum("status", ["draft", "active", "paused", "archived"]).default("draft").notNull(),
    steps: json("steps").notNull(), // [{type:'email'|'wait'|'task', ...}]
    enrollmentTrigger: json("enrollmentTrigger"), // [{type: 'status_change'|'tag_applied'|'score_threshold', value: string}]
    dailyCap: int("dailyCap"), // max emails per day for this sequence (null = unlimited)
    ownerUserId: int("ownerUserId"),
    enrolledCount: int("enrolledCount").default(0).notNull(),
    exitConditions: json("exitConditions"), // [{type:'reply'|'bounce'|'unsubscribe'|'goal_met'|'manual', enabled:boolean}]
    settings: json("settings"), // {timezone, sendWindowStart, sendWindowEnd, maxSteps, replyDetection, skipWeekends}
    // ── Multi-user template library + sharing (Migration 0104) ──
    isTemplate: boolean("isTemplate").default(false).notNull(),   // admin-published master template reps fork from
    visibility: mysqlEnum("visibility", ["private", "team"]).default("team").notNull(),
    sourceTemplateId: int("sourceTemplateId"),                    // provenance: forked from this template
    assignedToUserId: int("assignedToUserId"),                    // the rep this sequence/template is assigned to
    /** The product or service it sells (owner, 2027-01-01); null = the company as a whole. */
    productId: int("productId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ byWs: index("ix_seq_ws").on(t.workspaceId) }),
);

export const enrollments = mysqlTable(
  "enrollments",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    sequenceId: int("sequenceId").notNull(),
    contactId: int("contactId"),
    leadId: int("leadId"),
    // Migration 0085: prospects are first-class enrollment targets so
    // the send engine doesn't have to convert them into contacts first.
    prospectId: int("prospectId"),
    status: mysqlEnum("status", ["active", "paused", "finished", "exited"]).default("active").notNull(),
    currentStep: int("currentStep").default(0).notNull(),
    startedAt: timestamp("startedAt").defaultNow().notNull(),
    nextActionAt: timestamp("nextActionAt"),
    // Migration 0181: out-of-office snooze. An auto-responder pauses the
    // enrollment like any other reply, and processEnrollments only ever
    // selects status='active' — so before this, an away-message ended the
    // outreach permanently. NULL = no auto-resume (a rep's own pause).
    resumeAt: timestamp("resumeAt"),
    // Migration 0463: why the engine ended it, when it did so for a reason
    // the rep should see. "booked_meeting" = they booked a meeting
    // (@shared/sequenceBookingStop). NULL for every other exit.
    exitReason: varchar("exitReason", { length: 40 }),
    // Migration 0497: the nextActionAt the sequence's hours last put a due email
    // step off to. While the two are equal the step was due already and only the
    // hour holds it, unlike a wait, so sending outside hours can bring it forward.
    heldForHoursUntil: timestamp("heldForHoursUntil"),
  },
  (t) => ({
    bySeq: index("ix_enr_seq").on(t.sequenceId),
    byProspect: index("ix_enr_prospect").on(t.prospectId),
    byResume: index("ix_enr_resume").on(t.status, t.resumeAt),
    // Migration 0492: which sequence a contact or lead is in, asked for every message written to them.
    byContact: index("ix_enr_contact").on(t.contactId),
    byLead: index("ix_enr_lead").on(t.leadId),
  }),
);

export const emailDrafts = mysqlTable(
  "email_drafts",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    subject: varchar("subject", { length: 240 }).notNull(),
    body: text("body").notNull(),
    toContactId: int("toContactId"),
    toLeadId: int("toLeadId"),
    // Migration 0085: prospect-target drafts (no contact promotion).
    toProspectId: int("toProspectId"),
    toEmail: varchar("toEmail", { length: 320 }),
    sequenceId: int("sequenceId"),
    enrollmentId: int("enrollmentId"),
    pipelineJobId: int("pipelineJobId"),
    /**
     * 'sending' and 'failed' since migration 0210 (audit 2026-10-20, O14/O16/O17):
     * a sender CLAIMS the draft (→ sending) before the transport is called, and a
     * send whose outcome is unknown ends in 'failed' with `sendError`, never back
     * in a queue that would send it again. See services/draftSend.ts.
     */
    status: mysqlEnum("status", ["pending_review", "approved", "rejected", "sent", "ai_pending_review", "sending", "failed"]).default("pending_review").notNull(),
    /** Why the last send attempt stopped (0210). Cleared by a new claim. */
    sendError: varchar("sendError", { length: 500 }),
    /** When the current 'sending' claim was taken (0210); the stale-claim sweep reads it. */
    sendClaimedAt: timestamp("sendClaimedAt"),
    aiGenerated: boolean("aiGenerated").default(true).notNull(),
    aiPrompt: text("aiPrompt"),
    tone: varchar("tone", { length: 64 }), // 'formal' | 'casual' | 'value_prop' | etc.
    createdByUserId: int("createdByUserId"),
    reviewedByUserId: int("reviewedByUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    sentAt: timestamp("sentAt"),
    /** Which sending_accounts row the message was dispatched from. */
    sendingAccountId: int("sendingAccountId"),
    /** Zero-based step index this draft was generated for. NULL for ad-hoc / non-sequence drafts. */
    stepIndex: int("stepIndex"),
    /**
     * Migration 0141 — which sequence_ab_variants row supplied this draft's copy.
     *
     * Without it, A/B was unmeasurable: `sequenceAbVariants.openCount` and
     * `replyCount` had no way to be attributed, stayed permanently 0, and
     * autoPromoteAbWinners consequently promoted the first variant by array
     * order (fixed to decline instead, in 899ca52). NULL for every draft that
     * did not come from a variant, which is most of them.
     */
    abVariantId: int("abVariantId"),
    /**
     * Migration 0141 — set the FIRST time a reply is attributed to this draft.
     *
     * Exists so variant replyCount counts one reply per draft. inboundReplyPoller
     * inserts a row per inbound message, so a thread with four messages would
     * otherwise count four replies against one send and produce a reply rate
     * above 100%.
     */
    firstReplyAt: timestamp("firstReplyAt"),
    trackingToken: varchar("trackingToken", { length: 64 }), // unique token for open/click tracking
    /**
     * The sent email's RFC 5322 Message-ID, in full (migration 0340, audit
     * 2026-10-20 F5). A reply names it in In-Reply-To and References, which is
     * how inboundReplyPoller ties the reply to THIS draft. trackingToken holds
     * the provider's tracking id cut to 64 characters, so a full Message-ID
     * never matched there and replies fell back to "the latest draft to that
     * address". Set at send time where the provider returns it (SMTP, SendGrid)
     * and from the Unipile mail_sent webhook for bridged mailboxes.
     */
    messageId: varchar("messageId", { length: 500 }),
    /**
     * HUMAN opens only, since migration 0165. Machine fetches — Apple Mail
     * Privacy Protection, mail scanners, link previewers — are counted
     * separately below rather than inflating this number, which is the one
     * every open rate on the product is computed from.
     */
    openCount: int("openCount").default(0).notNull(),
    /** Fetches classified as machines (0165). Kept so nothing is lost. */
    machineOpenCount: int("machineOpenCount").default(0).notNull(),
    clickCount: int("clickCount").default(0).notNull(),
    lastOpenedAt: timestamp("lastOpenedAt"),
    lastClickedAt: timestamp("lastClickedAt"),
    bouncedAt: timestamp("bouncedAt"),
    bounceType: mysqlEnum("bounceType", ["hard", "soft", "spam"]),
    bounceMessage: varchar("bounceMessage", { length: 512 }),
  },
  (t) => ({
    byWs: index("ix_ed_ws").on(t.workspaceId, t.status),
    byToken: index("ix_ed_token").on(t.trackingToken),
    byMessageId: index("ix_ed_msgid").on(t.workspaceId, t.messageId),
    /**
     * Declaration only — migration 0061 has created this in the real database
     * since long before this line existed. Recorded here so the drift stops
     * being invisible: reading schema.ts alone said the per-account draft
     * counters were unindexed, which is how a "this makes the hot path
     * cheaper" claim got written about a query that was already indexed.
     */
    byAcct: index("ix_ed_sending_account").on(t.sendingAccountId),
    /** 0210: the sequence engine asks "does this enrolment have a draft still to go out?" every tick. */
    byEnrollment: index("ix_ed_enrollment").on(t.enrollmentId, t.status),
  }),
);

/* ──────────────────────────────────────────────────────────────────────────
   Email Log — the ONE record of every email this workspace sends
   (migration 0163, owner ask 2026-08-14: "all emails sitewide … should appear
   in the Emails sidebar")

   Before this table, an email's record depended entirely on which code path
   sent it, and three of the paths kept no record at all:

     • CRM ad-hoc sends wrote an `email_drafts` row (status 'sent')
     • ARE campaign sends wrote only an `are_execution_queue` row
     • Inbox composes and replies (mailbox.sendNew / sendReply), proposal
       emails, and every transactional message wrote NOTHING — the mail left
       the building and Velocity retained no evidence it ever existed

   …and the Emails page read `email_drafts` alone, so it showed one of the
   five. This table is written at the transmission chokepoints (see
   services/email/logSend.ts), which is the same place `usage_counters`
   is incremented and for the same reason: a per-call-site record misses the
   twelfth call site.

   It is a LOG, not a source of truth for engagement. Opens, clicks and bounces
   continue to live on the row that owns them (`email_drafts`,
   `are_execution_queue`) and are joined back on read — copying them here would
   create a second set of counters to keep in step, which is how
   `are_ab_variants` ended up with columns nothing ever wrote.
   ────────────────────────────────────────────────────────────────────────── */
/**
 * Campaign routing suggestions (migration 0176, phase 3). In approval mode the
 * router records its pick here instead of enrolling; a human accepts or
 * dismisses from the Revenue Engine hub / attention list. One pending row per
 * person at a time.
 */
export const campaignRoutingSuggestions = mysqlTable(
  "campaign_routing_suggestions",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    prospectId: int("prospectId").notNull(),
    campaignId: int("campaignId").notNull(),
    /** 0-100 fit for the chosen campaign. */
    fit: int("fit").notNull(),
    reasoning: text("reasoning"),
    /** The other campaigns considered, [{campaignId, fit}], for the review card. */
    alternatives: json("alternatives"),
    status: mysqlEnum("status", ["pending", "accepted", "dismissed"]).default("pending").notNull(),
    source: mysqlEnum("source", ["manual", "sweep"]).default("sweep").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    decidedAt: timestamp("decidedAt"),
    decidedBy: int("decidedBy"),
  },
  (t) => ({
    byWs: index("ix_crs_ws").on(t.workspaceId, t.status),
    byProspect: index("ix_crs_prospect").on(t.prospectId),
  }),
);

/**
 * Proposed NEW campaigns (owner ask 2026-09-04, migration 0178): a cluster of
 * People that no active campaign fits, with the targeting and copy mode a
 * campaign for them would carry. Lives under the Campaign Routing dial:
 * approval = a pending row here for a human, auto = created at once (active,
 * batch approval, so nothing sends unreviewed). `prospectIds` is the exact
 * set the proposal would absorb; `createdCampaignId` links an accepted row
 * to the campaign it became.
 */
export const campaignProposals = mysqlTable(
  "campaign_proposals",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    status: mysqlEnum("status", ["pending", "accepted", "dismissed"]).default("pending").notNull(),
    source: mysqlEnum("source", ["sweep", "manual"]).default("sweep").notNull(),
    name: varchar("name", { length: 200 }).notNull(),
    description: text("description"),
    valueProposition: text("valueProposition"),
    /** IcpOverrides shape: targetTitles, targetIndustries, targetGeographies, keywords. */
    targeting: json("targeting"),
    copyMode: mysqlEnum("copyMode", ["per_person", "fixed"]).default("per_person").notNull(),
    reasoning: text("reasoning"),
    /** The cluster this came from (industry|title family|country), for de-duplication. */
    clusterKey: varchar("clusterKey", { length: 200 }),
    prospectIds: json("prospectIds"),
    size: int("size").default(0).notNull(),
    createdCampaignId: int("createdCampaignId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    decidedAt: timestamp("decidedAt"),
    decidedBy: int("decidedBy"),
  },
  (t) => ({ byWs: index("ix_cp_ws").on(t.workspaceId, t.status) }),
);

/* ──────────────────────────────────────────────────────────────────────────
   Prospect-source subsystem (migration 0179) — vendor credentials, the
   per-workspace per-vendor budget ledger, and staged search runs.
   server/services/prospectSources/* is the only reader/writer.
   ────────────────────────────────────────────────────────────────────────── */
export const prospectSourceCredentials = mysqlTable(
  "prospect_source_credentials",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    /** @shared/prospectSources ProspectSourceSlug — varchar, not enum, so a new vendor needs no DDL. */
    sourceSlug: varchar("sourceSlug", { length: 40 }).notNull(),
    /** AES-256-GCM (server/_core/crypto) over a JSON object of secrets. */
    credentialsEnc: text("credentialsEnc"),
    /** Non-secret config: billing anniversary, allowances, captured schemas. */
    config: json("config"),
    status: mysqlEnum("status", ["unvalidated", "valid", "invalid", "revoked"]).default("unvalidated").notNull(),
    lastValidatedAt: timestamp("lastValidatedAt"),
    validationError: text("validationError"),
    /** Circuit breaker state — persisted so a restart does not forget a vendor is down. */
    consecutiveFailures: int("consecutiveFailures").default(0).notNull(),
    circuitOpenUntil: timestamp("circuitOpenUntil"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ uq: uniqueIndex("uq_psc_ws_source").on(t.workspaceId, t.sourceSlug) }),
);
export type ProspectSourceCredential = typeof prospectSourceCredentials.$inferSelect;

export const prospectSourceBudgetLedger = mysqlTable(
  "prospect_source_budget_ledger",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    sourceSlug: varchar("sourceSlug", { length: 40 }).notNull(),
    /** leads | verification | lookups */
    bucket: varchar("bucket", { length: 24 }).notNull(),
    granularity: mysqlEnum("granularity", ["daily", "monthly", "credits"]).notNull(),
    /** 2026-09-14 / 2026-09 / all */
    periodKey: varchar("periodKey", { length: 16 }).notNull(),
    unitsConsumed: int("unitsConsumed").default(0).notNull(),
    /** Held by an in-flight run; committed or released when it finishes. */
    unitsReserved: int("unitsReserved").default(0).notNull(),
    /** null = uncapped / unknown. */
    unitsLimit: int("unitsLimit"),
    resetsAt: timestamp("resetsAt"),
    /** When the current unbroken hold began; null with nothing reserved (migration 0247, audit A72). */
    heldAt: timestamp("heldAt"),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ uq: uniqueIndex("uq_psbl_period").on(t.workspaceId, t.sourceSlug, t.bucket, t.granularity, t.periodKey) }),
);
export type ProspectSourceBudgetRow = typeof prospectSourceBudgetLedger.$inferSelect;

export const prospectSearchRuns = mysqlTable(
  "prospect_search_runs",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId"),
    /** @shared/prospectSources SearchCriteria */
    criteria: json("criteria"),
    batchTarget: int("batchTarget").default(25).notNull(),
    status: mysqlEnum("status", ["queued", "running", "complete", "failed", "interrupted"]).default("queued").notNull(),
    startedAt: timestamp("startedAt"),
    completedAt: timestamp("completedAt"),
    recordsReturned: int("recordsReturned").default(0).notNull(),
    recordsNetNew: int("recordsNetNew").default(0).notNull(),
    /** Per-source breakdown: { [slug]: { verdict, searched, netNew, unitsSpent, skipped?, error? } } */
    perSource: json("perSource"),
    error: text("error"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byWs: index("ix_psr_ws").on(t.workspaceId, t.status) }),
);
export type ProspectSearchRun = typeof prospectSearchRuns.$inferSelect;

export const prospectSearchResults = mysqlTable(
  "prospect_search_results",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    runId: int("runId").notNull(),
    sourceSlug: varchar("sourceSlug", { length: 40 }).notNull(),
    externalId: varchar("externalId", { length: 191 }).notNull(),
    /** The vendor's row as returned (PII lives here, never in logs). */
    rawPayload: json("rawPayload"),
    /** ProspectRecord */
    normalized: json("normalized"),
    /** The identity key that matched, or the key this row claimed. */
    dedupeKey: varchar("dedupeKey", { length: 400 }),
    isNetNew: boolean("isNetNew").default(true).notNull(),
    /** Acquisition happened (units spent) — full details are in `normalized`. */
    wasCharged: boolean("wasCharged").default(false).notNull(),
    emailIsMasked: boolean("emailIsMasked").default(false).notNull(),
    promotedProspectId: int("promotedProspectId"),
    /** The promotion holding this row, and since when (migration 0246, audit A59). */
    promoteClaim: varchar("promoteClaim", { length: 64 }),
    promoteClaimedAt: timestamp("promoteClaimedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byRun: index("ix_psres_run").on(t.runId, t.isNetNew) }),
);
export type ProspectSearchResult = typeof prospectSearchResults.$inferSelect;

export const emailLog = mysqlTable(
  "email_log",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    /**
     * Which part of the product sent it. Free-form varchar rather than an
     * enum: a new send path must be able to appear in the log the day it
     * ships, and an unrecognised value renders as itself rather than failing
     * the insert (an enum insert failing at runtime is its own bug class here).
     */
    source: varchar("source", { length: 32 }).notNull(),
    /** Human label for the source — campaign name, sequence name, "Proposal #12". */
    sourceLabel: varchar("sourceLabel", { length: 200 }),
    /* Back-references — each nullable, each pointing at the row that owns the
       richer record. The reader joins through these for live engagement. */
    draftId: int("draftId"),
    executionQueueId: int("executionQueueId"),
    campaignId: int("campaignId"),
    prospectQueueId: int("prospectQueueId"),
    contactId: int("contactId"),
    leadId: int("leadId"),
    sequenceId: int("sequenceId"),
    sendingAccountId: int("sendingAccountId"),
    /** Who triggered it. NULL means autonomous — the engine, not a person. */
    userId: int("userId"),
    fromEmail: varchar("fromEmail", { length: 320 }),
    fromName: varchar("fromName", { length: 200 }),
    toEmail: varchar("toEmail", { length: 320 }),
    cc: varchar("cc", { length: 500 }),
    bcc: varchar("bcc", { length: 500 }),
    subject: varchar("subject", { length: 500 }),
    /** Plain-text preview. Deliberately not the whole body: this is a log. */
    bodyPreview: text("bodyPreview"),
    status: varchar("status", { length: 16 }).default("sent").notNull(), // sent | failed
    failureReason: text("failureReason"),
    /** Provider message id, where the adapter returns one. */
    messageId: varchar("messageId", { length: 500 }),
    /**
     * The RFC 5322 Message-ID header the email went out with, where it is
     * known at send time (migration 0340, F5). Differs from messageId for
     * SendGrid (an API id) and Unipile (a tracking id). Replies are matched on
     * it, and through draftId / executionQueueId it names the exact send.
     */
    rfcMessageId: varchar("rfcMessageId", { length: 500 }),
    /**
     * The delivery failure this email came back with (migration 0464). Kept on
     * the send itself: campaign mail has no draft row, so its bounces showed
     * on no page and every bounce rate read zero.
     */
    bouncedAt: timestamp("bouncedAt"),
    bounceType: varchar("bounceType", { length: 16 }), // hard|soft|spam
    sentAt: timestamp("sentAt").defaultNow().notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    // The feed's own ordering: workspace, newest first.
    byWsSent: index("ix_elog_ws_sent").on(t.workspaceId, t.sentAt),
    bySource: index("ix_elog_source").on(t.workspaceId, t.source),
    byDraft: index("ix_elog_draft").on(t.draftId),
    byExec: index("ix_elog_exec").on(t.executionQueueId),
    byTo: index("ix_elog_to").on(t.toEmail),
    /**
     * The per-account daily/hourly send budget (migration 0182). Every
     * campaign send asks this table how much of a mailbox's day is left, so
     * the predicate (sendingAccountId, sentAt) must be a range scan; status
     * and workspaceId ride along to keep the COUNT(*) covering.
     */
    byAcctSent: index("ix_elog_acct_sent").on(t.sendingAccountId, t.sentAt, t.status, t.workspaceId),
    byRfcMessageId: index("ix_elog_rfc").on(t.workspaceId, t.rfcMessageId),
    // The email a reply answers, by the id it quotes; so in the two tables below that have one (migration 0483).
    byMessageId: index("ix_elog_msgid").on(t.workspaceId, t.messageId),
  }),
);
export type EmailLog = typeof emailLog.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   LinkedIn Activity Limits — how hard we may work a connected account
   (migration 0167)

   LinkedIn restricts accounts on BEHAVIOUR, and the protections used to be
   four unrelated constants in four files that could not see each other, all of
   them daily — while the invite ceiling that actually gets accounts restricted
   is weekly. @shared/linkedinLimits explains the whole reasoning.

   One row per (workspace, account). `unipileAccountId` NULL is the workspace
   DEFAULT that unconfigured accounts inherit, so a new mailbox is governed the
   moment it connects rather than running unlimited until someone notices.
   ────────────────────────────────────────────────────────────────────────── */
export const linkedinActivityLimits = mysqlTable(
  "linkedin_activity_limits",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    /** NULL = the workspace default applied to every account without a row. */
    unipileAccountId: varchar("unipileAccountId", { length: 200 }),
    enabled: boolean("enabled").default(true).notNull(),
    /** The binding one. Daily caps smooth activity beneath it. */
    weeklyInviteCap: int("weeklyInviteCap").default(80).notNull(),
    dailyInviteCap: int("dailyInviteCap").default(15).notNull(),
    dailyMessageCap: int("dailyMessageCap").default(40).notNull(),
    dailyLookupCap: int("dailyLookupCap").default(100).notNull(),
    /** People searches (migration 0187): the action LinkedIn pauses search over. */
    dailySearchCap: int("dailySearchCap").default(30).notNull(),
    /** Every kind together — the budget the four separate caps never had. */
    dailyActionCap: int("dailyActionCap").default(120).notNull(),
    minSpacingSeconds: int("minSpacingSeconds").default(90).notNull(),
    jitterSeconds: int("jitterSeconds").default(60).notNull(),
    workingHourStart: int("workingHourStart").default(8).notNull(),
    workingHourEnd: int("workingHourEnd").default(18).notNull(),
    /** ISO weekdays, comma separated. "1,2,3,4,5" = Mon–Fri. */
    workingDays: varchar("workingDays", { length: 32 }).default("1,2,3,4,5").notNull(),
    timezone: varchar("timezone", { length: 64 }).default("UTC").notNull(),
    warmupDays: int("warmupDays").default(14).notNull(),
    updatedByUserId: int("updatedByUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_lal_ws").on(t.workspaceId),
    byAccount: uniqueIndex("ix_lal_ws_acct").on(t.workspaceId, t.unipileAccountId),
  }),
);
export type LinkedinActivityLimit = typeof linkedinActivityLimits.$inferSelect;

/**
 * One row per action taken on a LinkedIn account, of any kind.
 *
 * `linkedin_daily_usage` already counted lookups per day, but a counter cannot
 * answer the two questions that decide whether an account looks automated:
 * how many actions in the trailing SEVEN days, and how long since the last
 * one. A ledger answers daily, weekly and spacing from one place, and lets the
 * panel show what an account has actually been doing.
 */
export const linkedinActivityLog = mysqlTable(
  "linkedin_activity_log",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    unipileAccountId: varchar("unipileAccountId", { length: 200 }).notNull(),
    /** invite | message | lookup | reaction | search — @shared/linkedinLimits. */
    kind: varchar("kind", { length: 16 }).notNull(),
    /** What triggered it: social_autopilot | enrichment | manual | are_engine. */
    source: varchar("source", { length: 32 }),
    /** The person acted on, when there is one — for the panel's recent list. */
    targetIdentifier: varchar("targetIdentifier", { length: 200 }),
    occurredAt: timestamp("occurredAt").defaultNow().notNull(),
  },
  (t) => ({
    // The gate's own query: one account, trailing window, newest first.
    byAccountTime: index("ix_lact_acct_time").on(t.unipileAccountId, t.occurredAt),
    byWs: index("ix_lact_ws_time").on(t.workspaceId, t.occurredAt),
  }),
);
export type LinkedinActivityLogRow = typeof linkedinActivityLog.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Customer Success
   ────────────────────────────────────────────────────────────────────────── */

export const customers = mysqlTable(
  "customers",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    accountId: int("accountId").notNull(),
    arr: decimal("arr", { precision: 14, scale: 2 }).default("0").notNull(),
    contractStart: timestamp("contractStart"),
    contractEnd: timestamp("contractEnd"),
    tier: mysqlEnum("tier", ["enterprise", "midmarket", "smb"]).default("midmarket").notNull(),
    cmUserId: int("cmUserId"), // customer success manager
    // Health
    healthScore: int("healthScore").default(50).notNull(), // 0-100
    healthTier: mysqlEnum("healthTier", ["healthy", "watch", "at_risk", "critical"]).default("watch").notNull(),
    usageScore: int("usageScore").default(50).notNull(),
    engagementScore: int("engagementScore").default(50).notNull(),
    supportScore: int("supportScore").default(50).notNull(),
    npsScore: int("npsScore").default(0).notNull(), // -100..100
    npsHistory: json("npsHistory"),
    expansionPotential: decimal("expansionPotential", { precision: 14, scale: 2 }).default("0"),
    aiPlay: text("aiPlay"),
    // AI churn-risk (Migration 0050)
    churnRiskScore: int("churnRiskScore"),
    churnRiskLabel: varchar("churnRiskLabel", { length: 16 }),
    churnRiskRationale: text("churnRiskRationale"),
    churnRiskScoredAt: timestamp("churnRiskScoredAt"),
    renewalStage: mysqlEnum("renewalStage", [
      "early",
      "ninety",
      "sixty",
      "thirty",
      "at_risk",
      "renewed",
      "churned",
    ]).default("early").notNull(),
    /**
     * Migration 0402 (audit 2026-10-20, F36): when a churn was recorded with
     * "Record churn", and why. NULL for every customer not recorded churned
     * that way; a renewal clears both.
     */
    churnedAt: timestamp("churnedAt"),
    churnReason: varchar("churnReason", { length: 200 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ byWs: index("ix_cust_ws").on(t.workspaceId) }),
);

export const qbrs = mysqlTable(
  "qbrs",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    customerId: int("customerId").notNull(),
    scheduledAt: timestamp("scheduledAt"),
    completedAt: timestamp("completedAt"),
    status: mysqlEnum("status", ["scheduled", "completed", "cancelled"]).default("scheduled").notNull(),
    /** Set when scheduled at a time; null for a day-only QBR (migration 0370, audit U27). */
    durationMinutes: int("durationMinutes"),
    aiPrep: json("aiPrep"), // {wins, risks, asks, agenda}
    notes: text("notes"),
    nextActions: json("nextActions"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byCust: index("ix_qbr_cust").on(t.customerId) }),
);

export const contractAmendments = mysqlTable(
  "contract_amendments",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    customerId: int("customerId").notNull(),
    type: mysqlEnum("type", ["upgrade", "downgrade", "addon", "renewal", "termination", "price_change"]).notNull(),
    arrDelta: decimal("arrDelta", { precision: 14, scale: 2 }).default("0").notNull(),
    effectiveAt: timestamp("effectiveAt").notNull(),
    notes: text("notes"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    createdByUserId: int("createdByUserId"),
  },
  (t) => ({ byCust: index("ix_amend_cust").on(t.customerId) }),
);

export const supportTickets = mysqlTable(
  "support_tickets",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    customerId: int("customerId").notNull(),
    subject: varchar("subject", { length: 240 }).notNull(),
    severity: mysqlEnum("severity", ["low", "medium", "high", "urgent"]).default("medium").notNull(),
    status: mysqlEnum("status", ["open", "pending", "resolved", "closed"]).default("open").notNull(),
    openedAt: timestamp("openedAt").defaultNow().notNull(),
    resolvedAt: timestamp("resolvedAt"),
  },
  (t) => ({ byCust: index("ix_tic_cust").on(t.customerId) }),
);

/* ──────────────────────────────────────────────────────────────────────────
   Workflow Automation
   ────────────────────────────────────────────────────────────────────────── */

export const workflowRules = mysqlTable(
  "workflow_rules",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 200 }).notNull(),
    description: text("description"),
    enabled: boolean("enabled").default(true).notNull(),
    triggerType: mysqlEnum("triggerType", [
      "record_created",
      "record_updated",
      "stage_changed",
      "task_overdue",
      "nps_submitted",
      "signal_received",
      "field_equals",
      "schedule",
      "deal_stuck",
    ]).notNull(),
    triggerConfig: json("triggerConfig").notNull(),
    conditions: json("conditions").notNull(), // [{field, op, value}]
    actions: json("actions").notNull(), // [{type, params}]
    fireCount: int("fireCount").default(0).notNull(),
    lastFiredAt: timestamp("lastFiredAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ byWs: index("ix_wf_ws").on(t.workspaceId) }),
);

export const workflowRuns = mysqlTable(
  "workflow_runs",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    ruleId: int("ruleId").notNull(),
    triggeredBy: varchar("triggeredBy", { length: 60 }),
    relatedType: varchar("relatedType", { length: 30 }),
    relatedId: int("relatedId"),
    status: mysqlEnum("status", ["success", "failed", "skipped"]).notNull(),
    actionsRun: json("actionsRun"),
    errorMessage: text("errorMessage"),
    runAt: timestamp("runAt").defaultNow().notNull(),
  },
  (t) => ({ byRule: index("ix_wfr_rule").on(t.ruleId, t.runAt) }),
);

/* ──────────────────────────────────────────────────────────────────────────
   Campaigns
   ────────────────────────────────────────────────────────────────────────── */

export const campaigns = mysqlTable(
  "campaigns",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 200 }).notNull(),
    objective: varchar("objective", { length: 80 }),
    status: mysqlEnum("status", ["planning", "scheduled", "live", "completed", "paused"]).default("planning").notNull(),
    startsAt: timestamp("startsAt"),
    endsAt: timestamp("endsAt"),
    budget: decimal("budget", { precision: 14, scale: 2 }).default("0"),
    targetSegment: text("targetSegment"),
    description: text("description"),
    checklist: json("checklist"),
    ownerUserId: int("ownerUserId"),
    // Outreach campaign fields
    audienceType: mysqlEnum("audienceType", ["contacts", "segment"]).default("contacts"),
    audienceIds: json("audienceIds"), // int[] when audienceType=contacts
    audienceSegmentId: int("audienceSegmentId"), // fk to audienceSegments when audienceType=segment
    sequenceId: int("sequenceId"), // fk to sequences
    senderType: mysqlEnum("senderType", ["account", "pool"]).default("account"),
    sendingAccountId: int("sendingAccountId"), // fk to sending_accounts
    senderPoolId: int("senderPoolId"), // fk to sender_pools
    rotationStrategy: mysqlEnum("rotationStrategy", ["round_robin", "weighted", "random"]).default("round_robin"),
    throttlePerHour: int("throttlePerHour").default(50),
    throttlePerDay: int("throttlePerDay").default(500),
    abVariants: json("abVariants"), // [{label, subjectLine, weight}]
    totalSent: int("totalSent").default(0).notNull(),
    totalDelivered: int("totalDelivered").default(0).notNull(),
    totalOpened: int("totalOpened").default(0).notNull(),
    totalClicked: int("totalClicked").default(0).notNull(),
    totalReplied: int("totalReplied").default(0).notNull(),
    totalBounced: int("totalBounced").default(0).notNull(),
    totalUnsubscribed: int("totalUnsubscribed").default(0).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ byWs: index("ix_camp_ws").on(t.workspaceId) }),
);

export const campaignStepStats = mysqlTable(
  "campaign_step_stats",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    campaignId: int("campaignId").notNull(),
    stepIndex: int("stepIndex").notNull(), // 0-based index into sequence.steps
    stepLabel: varchar("stepLabel", { length: 200 }),
    sent: int("sent").default(0).notNull(),
    delivered: int("delivered").default(0).notNull(),
    opened: int("opened").default(0).notNull(),
    clicked: int("clicked").default(0).notNull(),
    replied: int("replied").default(0).notNull(),
    bounced: int("bounced").default(0).notNull(),
    unsubscribed: int("unsubscribed").default(0).notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byCamp: index("ix_css_camp").on(t.campaignId),
    uniq: index("ix_css_uniq").on(t.workspaceId, t.campaignId, t.stepIndex),
  }),
);
export type CampaignStepStats = typeof campaignStepStats.$inferSelect;

export const campaignComponents = mysqlTable(
  "campaign_components",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    campaignId: int("campaignId").notNull(),
    componentType: mysqlEnum("componentType", ["sequence", "social_post", "ad", "content", "event"]).notNull(),
    componentId: int("componentId"), // id in target table when applicable
    label: varchar("label", { length: 200 }).notNull(),
    notes: text("notes"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byCamp: index("ix_cc_camp").on(t.campaignId) }),
);

/* ──────────────────────────────────────────────────────────────────────────
   Custom Dashboards
   ────────────────────────────────────────────────────────────────────────── */

export const dashboards = mysqlTable(
  "dashboards",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 160 }).notNull(),
    description: text("description"),
    layout: json("layout"), // react-grid-layout positions [{i,x,y,w,h}]
    isShared: boolean("isShared").default(true).notNull(),
    ownerUserId: int("ownerUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ byWs: index("ix_dash_ws").on(t.workspaceId) }),
);

export const dashboardWidgets = mysqlTable(
  "dashboard_widgets",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    dashboardId: int("dashboardId").notNull(),
    type: mysqlEnum("type", [
      "kpi", "bar", "stacked_bar", "line", "area", "pie", "donut",
      "funnel", "scatter", "heatmap", "gauge", "single_value",
      "table", "leaderboard", "activity_feed", "goal_progress",
      "comparison", "pipeline_stage", "rep_performance", "email_health",
    ]).notNull(),
    title: varchar("title", { length: 160 }).notNull(),
    config: json("config").notNull(), // {metric, dimension, chartType, ...}
    filters: json("filters"), // {dateFrom, dateTo, ownerUserId, stage, source}
    position: json("position"), // {x,y,w,h,i}
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byDash: index("ix_dw_dash").on(t.dashboardId) }),
);

export const reportSchedules = mysqlTable(
  "report_schedules",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    dashboardId: int("dashboardId").notNull(),
    frequency: mysqlEnum("frequency", ["daily", "weekly", "monthly"]).notNull(),
    recipients: json("recipients"), // [emails]
    enabled: boolean("enabled").default(true).notNull(),
    lastSentAt: timestamp("lastSentAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byWs: index("ix_rs_ws").on(t.workspaceId) }),
);

/* ──────────────────────────────────────────────────────────────────────────
   Product Catalog & Quotes (CPQ)
   ────────────────────────────────────────────────────────────────────────── */

export const products = mysqlTable(
  "products",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    sku: varchar("sku", { length: 60 }).notNull(),
    name: varchar("name", { length: 200 }).notNull(),
    description: text("description"),
    category: varchar("category", { length: 80 }),
    listPrice: decimal("listPrice", { precision: 14, scale: 2 }).notNull(),
    cost: decimal("cost", { precision: 14, scale: 2 }).default("0"),
    billingCycle: mysqlEnum("billingCycle", ["one_time", "monthly", "annual"]).default("annual").notNull(),
    active: boolean("active").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    // ── Migration 0490: what it is and who it is for (owner, 2027-01-01) ──
    /** product | service */
    kind: varchar("kind", { length: 16 }).default("product").notNull(),
    websiteUrl: varchar("websiteUrl", { length: 500 }),
    /** What it does for the buyer; the AI writers lead with it. */
    valueProposition: text("valueProposition"),
    /** [{label, url}]: the only links the AI may offer for it. */
    links: json("links"),
    /** No set price: shown as "On request", and no writer is given the 0. */
    priceOnRequest: boolean("priceOnRequest").default(false).notNull(),
    /** The overview of its own documents; workspace_settings.knowledgeSummary is the company's. */
    knowledgeSummary: text("knowledgeSummary"),
    knowledgeSummaryAt: timestamp("knowledgeSummaryAt"),
  },
  (t) => ({
    byWs: index("ix_prod_ws").on(t.workspaceId),
    uqSku: uniqueIndex("uq_prod_sku").on(t.workspaceId, t.sku),
  }),
);

export const dealLineItems = mysqlTable(
  "deal_line_items",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    opportunityId: int("opportunityId").notNull(),
    productId: int("productId").notNull(),
    quantity: int("quantity").default(1).notNull(),
    unitPrice: decimal("unitPrice", { precision: 14, scale: 2 }).notNull(),
    discountPct: decimal("discountPct", { precision: 5, scale: 2 }).default("0").notNull(),
    lineTotal: decimal("lineTotal", { precision: 14, scale: 2 }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byOpp: index("ix_dli_opp").on(t.opportunityId) }),
);

export const quotes = mysqlTable(
  "quotes",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    opportunityId: int("opportunityId").notNull(),
    quoteNumber: varchar("quoteNumber", { length: 40 }).notNull(),
    status: mysqlEnum("status", ["draft", "sent", "accepted", "rejected", "expired"]).default("draft").notNull(),
    expiresAt: timestamp("expiresAt"),
    subtotal: decimal("subtotal", { precision: 14, scale: 2 }).default("0").notNull(),
    discountTotal: decimal("discountTotal", { precision: 14, scale: 2 }).default("0").notNull(),
    taxTotal: decimal("taxTotal", { precision: 14, scale: 2 }).default("0").notNull(),
    total: decimal("total", { precision: 14, scale: 2 }).default("0").notNull(),
    notes: text("notes"),
    terms: text("terms"),
    pdfFileKey: varchar("pdfFileKey", { length: 512 }),
    pdfUrl: text("pdfUrl"),
    sentAt: timestamp("sentAt"),
    createdByUserId: int("createdByUserId"),
    // AI pricing recommendation (Migration 0050)
    aiPriceMin: decimal("aiPriceMin", { precision: 14, scale: 2 }),
    aiPriceMax: decimal("aiPriceMax", { precision: 14, scale: 2 }),
    aiDiscountCeil: decimal("aiDiscountCeil", { precision: 5, scale: 2 }),
    aiPriceRationale: text("aiPriceRationale"),
    aiPriceScoredAt: timestamp("aiPriceScoredAt"),
    /**
     * Migration 0404 (audit 2026-10-20, F34, F36): a quote is a proposal's
     * pricing section. `version` counts its pricing changes; a version a newer
     * one replaced keeps its row, stamped `supersededAt`, so every earlier
     * price stays viewable. NULL proposalId: not folded yet (services/quoteFold
     * attaches it at boot).
     */
    proposalId: int("proposalId"),
    version: int("version").default(1).notNull(),
    supersededAt: timestamp("supersededAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byOpp: index("ix_quote_opp").on(t.opportunityId),
    uqNum: uniqueIndex("uq_quote_num").on(t.workspaceId, t.quoteNumber),
    byProposal: index("ix_quote_proposal").on(t.workspaceId, t.proposalId),
  }),
);
export const quoteLineItems = mysqlTable(
  "quote_line_items",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    quoteId: int("quoteId").notNull(),
    productId: int("productId"),
    name: varchar("name", { length: 200 }).notNull(),
    description: text("description"),
    quantity: int("quantity").default(1).notNull(),
    unitPrice: decimal("unitPrice", { precision: 14, scale: 2 }).notNull(),
    discountPct: decimal("discountPct", { precision: 5, scale: 2 }).default("0").notNull(),
    lineTotal: decimal("lineTotal", { precision: 14, scale: 2 }).notNull(),
  },
  (t) => ({ byQuote: index("ix_qli_quote").on(t.quoteId) }),
);

/* ──────────────────────────────────────────────────────────────────────────
   Audit Log, Notifications, SCIM hooks
   ────────────────────────────────────────────────────────────────────────── */

export const auditLog = mysqlTable(
  "audit_log",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    actorUserId: int("actorUserId"),
    action: mysqlEnum("action", ["create", "update", "delete", "login", "logout", "scim"]).notNull(),
    entityType: varchar("entityType", { length: 40 }).notNull(),
    entityId: int("entityId"),
    before: json("before"),
    after: json("after"),
    ip: varchar("ip", { length: 64 }),
    userAgent: text("userAgent"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_audit_ws").on(t.workspaceId, t.createdAt),
    byEnt: index("ix_audit_ent").on(t.entityType, t.entityId),
  }),
);

export const notifications = mysqlTable(
  "notifications",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(),
    kind: mysqlEnum("kind", [
      "mention",
      "task_assigned",
      "task_due",
      "deal_won",
      "deal_lost",
      "renewal_due",
      "churn_risk",
      "approval_request",
      "workflow_fired",
      "system",
      "email_reply",
      "are_event",
    ]).notNull(),
    title: varchar("title", { length: 240 }).notNull(),
    body: text("body"),
    relatedType: varchar("relatedType", { length: 30 }),
    relatedId: int("relatedId"),
    readAt: timestamp("readAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byUser: index("ix_notif_user").on(t.workspaceId, t.userId, t.readAt) }),
);

export const scimProviders = mysqlTable(
  "scim_providers",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    bearerToken: varchar("bearerToken", { length: 128 }).notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    lastEventAt: timestamp("lastEventAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byWs: index("ix_scim_ws").on(t.workspaceId) }),
);

export const scimEvents = mysqlTable(
  "scim_events",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    providerId: int("providerId").notNull(),
    resource: mysqlEnum("resource", ["Users", "Groups"]).notNull(),
    method: varchar("method", { length: 10 }).notNull(),
    payload: json("payload"),
    responseStatus: int("responseStatus"),
    receivedAt: timestamp("receivedAt").defaultNow().notNull(),
  },
  (t) => ({ byProv: index("ix_scim_prov").on(t.providerId, t.receivedAt) }),
);


/* ──────────────────────────────────────────────────────────────────────────
   Tier-1: Lead Scoring Engine + Lead Routing (Module 9 + CRM-010)
   ────────────────────────────────────────────────────────────────────────── */

export const leadScoreConfig = mysqlTable(
  "lead_score_config",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull().unique(),
    // Firmographic weights (sum target = 40)
    firmoOrgTypeWeight: int("firmoOrgTypeWeight").default(15).notNull(),
    firmoTitleWeight: int("firmoTitleWeight").default(15).notNull(),
    firmoCompletenessWeight: int("firmoCompletenessWeight").default(10).notNull(),
    // Behavioral (sum target = 30)
    behavOpenPoints: int("behavOpenPoints").default(5).notNull(),
    behavOpenMax: int("behavOpenMax").default(15).notNull(),
    behavClickPoints: int("behavClickPoints").default(10).notNull(),
    behavClickMax: int("behavClickMax").default(20).notNull(),
    behavReplyPoints: int("behavReplyPoints").default(25).notNull(),
    behavStepPoints: int("behavStepPoints").default(3).notNull(),
    behavBouncePenalty: int("behavBouncePenalty").default(-10).notNull(),
    behavUnsubPenalty: int("behavUnsubPenalty").default(-15).notNull(),
    behavDecayPctPer30d: int("behavDecayPctPer30d").default(10).notNull(),
    // AI-fit (max 30)
    aiFitMax: int("aiFitMax").default(30).notNull(),
    // Tiers
    tierWarmMin: int("tierWarmMin").default(31).notNull(),
    tierHotMin: int("tierHotMin").default(61).notNull(),
    tierSalesReadyMin: int("tierSalesReadyMin").default(81).notNull(),
    notifyOnSalesReady: boolean("notifyOnSalesReady").default(true).notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
);
export type LeadScoreConfig = typeof leadScoreConfig.$inferSelect;

export const leadScoreHistory = mysqlTable(
  "lead_score_history",
  {
    id: bigint("id", { mode: "number" }).autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    leadId: int("leadId").notNull(),
    firmographic: int("firmographic").notNull(),
    behavioral: int("behavioral").notNull(),
    aiFit: int("aiFit").notNull(),
    total: int("total").notNull(),
    tier: varchar("tier", { length: 16 }).notNull(),
    aiFitPayload: json("aiFitPayload"),
    computedAt: timestamp("computedAt").defaultNow().notNull(),
  },
  (t) => ({
    byLead: index("ix_lsh_lead").on(t.leadId, t.computedAt),
    byWs: index("ix_lsh_ws").on(t.workspaceId, t.computedAt),
  }),
);
export type LeadScoreHistoryRow = typeof leadScoreHistory.$inferSelect;

export const leadRoutingRules = mysqlTable(
  "lead_routing_rules",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 160 }).notNull(),
    priority: int("priority").default(100).notNull(), // lower = higher priority
    enabled: boolean("enabled").default(true).notNull(),
    // Match conditions [{field, op, value}] evaluated by evalConditions
    conditions: json("conditions").notNull(),
    // Strategy: round_robin | geography | industry | direct
    strategy: mysqlEnum("strategy", ["round_robin", "geography", "industry", "direct"]).notNull(),
    // For round_robin: list of userIds; for direct: [userId]; for geography/industry: not used
    targetUserIds: json("targetUserIds"),
    // Round-robin pointer
    rrCursor: int("rrCursor").default(0).notNull(),
    /** Migration 0362 (audit F43): most open leads a target may own before the rule passes them by; null = no limit. */
    capacityPerRep: int("capacityPerRep"),
    matchCount: int("matchCount").default(0).notNull(),
    lastMatchedAt: timestamp("lastMatchedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_lrr_ws").on(t.workspaceId, t.priority),
  }),
);
export type LeadRoutingRule = typeof leadRoutingRules.$inferSelect;


/* ──────────────────────────────────────────────────────────────────────────
   Workspace Settings (branding, security, notification policy)
   ────────────────────────────────────────────────────────────────────────── */

export const workspaceSettings = mysqlTable("workspace_settings", {
  workspaceId: int("workspaceId").primaryKey(),
  timezone: varchar("timezone", { length: 64 }).default("UTC").notNull(),
  /**
   * Migration 0403 (audit 2026-10-20, F29, R41): the month the fiscal year
   * starts (1 = January: calendar quarters, what every workspace had) and the
   * currency amounts are shown in. Read through services/workspaceRevenue.
   */
  fiscalYearStartMonth: int("fiscalYearStartMonth").default(1).notNull(),
  currency: varchar("currency", { length: 3 }).default("USD").notNull(),
  // The send window (Migration 0191): everything Velocity sends to prospects on
  // its own waits for [start, end) on these weekdays, in `timezone`. See
  // @shared/sendWindow. Days are JS weekday numbers, 0 = Sunday.
  sendWindowStartHour: int("sendWindowStartHour").default(6).notNull(),
  sendWindowEndHour: int("sendWindowEndHour").default(17).notNull(),
  sendWindowDays: varchar("sendWindowDays", { length: 20 }).default("1,2,3,4,5").notNull(),
  // Pause all outbound (Migration 0192): while set, the send window stays
  // closed, so nothing Velocity sends on its own goes out. NULL = not paused.
  outboundPausedAt: timestamp("outboundPausedAt"),
  // Sending outside business hours (Migration 0497): until this moment the send
  // window counts as open. Ends by itself. See @shared/outsideHours.
  outsideHoursUntil: timestamp("outsideHoursUntil"),
  brandPrimary: varchar("brandPrimary", { length: 16 }).default("#14B89A").notNull(),
  brandAccent: varchar("brandAccent", { length: 16 }).default("#0F766E").notNull(),
  /** Per-workspace company profile (Migration 0125) — the seller's OWN company
   *  facts, injected into AI outreach generation (via buildBrandContext) so
   *  emails/sequences describe this workspace's company, and surfaced in the
   *  Branding settings section. The workspace's display name lives on
   *  workspaces.name; the logo on workspaces.logoUrl. */
  companyDescription: text("companyDescription"),   // what the company does
  valueProposition: text("valueProposition"),       // core value prop / offer
  companyIndustry: varchar("companyIndustry", { length: 120 }),
  companyWebsite: varchar("companyWebsite", { length: 255 }),
  companyKeywords: json("companyKeywords"),          // string[] — describe the company
  companyTopics: json("companyTopics"),              // string[] — themes to emphasise in outreach
  emailFromName: varchar("emailFromName", { length: 120 }),
  emailSignature: text("emailSignature"),
  /** Absolute session age, honoured at the two mint sites in passwordAuth.
   *  Default moved 480 → 10080 (the zod max, 7 days) by migration 0186: it
   *  was an inert number until 2026-09-20, so the old 480 was never anybody's
   *  deliberate choice and enforcing it would have signed everyone out. */
  sessionTimeoutMin: int("sessionTimeoutMin").default(10080).notNull(),
  ipAllowlist: json("ipAllowlist"),
  enforce2fa: boolean("enforce2fa").default(false).notNull(),
  notifyPolicy: json("notifyPolicy"),
  blockInvalidEmailsFromSequences: boolean("blockInvalidEmailsFromSequences").default(false).notNull(),
  /** Email sending preferences (migration 0117) — gate injectTracking and the
   *  RFC 8058 List-Unsubscribe headers in the SMTP send path. */
  emailOpenTracking: boolean("emailOpenTracking").default(true).notNull(),
  emailClickTracking: boolean("emailClickTracking").default(true).notNull(),
  /**
   * More of the workspace's own sites, beside companyWebsite (migration 0343,
   * audit 2026-10-20 F40): outreach adds a signed visitor id to links to
   * these hosts and their subdomains. Comma-separated hosts.
   */
  trackedSiteDomains: varchar("trackedSiteDomains", { length: 1000 }),
  emailUnsubscribeHeader: boolean("emailUnsubscribeHeader").default(false).notNull(),
  /** Sequence opt-out footer (migration 0119) — when enabled, the message is
   *  appended after the body in sequence sends; its `<%link text%>` becomes a
   *  one-click unsubscribe link (SMTP path) or a mailto unsubscribe (ARE path). */
  emailSequenceOptOutEnabled: boolean("emailSequenceOptOutEnabled").default(false).notNull(),
  emailSequenceOptOutMessage: text("emailSequenceOptOutMessage"),
  reverifyIntervalDays: int("reverifyIntervalDays"), // null = disabled; 30 | 60 | 90
  reverifyStatuses: json("reverifyStatuses"), // string[] e.g. ["risky","accept_all"]
  nightlyPipelineEnabled: boolean("nightlyPipelineEnabled").default(false).notNull(),
  nightlyScoreThreshold: int("nightlyScoreThreshold").default(60).notNull(),
  /** Slack incoming webhook URL for workflow notify_slack actions */
  slackWebhookUrl: text("slackWebhookUrl"),
  /** Microsoft Teams incoming webhook URL for workflow notify_teams actions */
  teamsWebhookUrl: text("teamsWebhookUrl"),
  /** Sending account ID to use as the system sender for invitation/notification emails */
  systemSenderAccountId: int("systemSenderAccountId"),
  /** How many days before a pending invitation expires (null = never) */
  inviteExpiryDays: int("inviteExpiryDays").default(7),
  /** Auto-extend proposal expiresAt when client opens the email (within 7 days of expiry) */
  autoExtendOnOpen: boolean("autoExtendOnOpen").default(false).notNull(),
  /** Number of days to extend expiresAt when autoExtendOnOpen fires */
  autoExtendDays: int("autoExtendDays").default(7).notNull(),
  /** ARE global defaults */
  areDefaultAutonomyMode: mysqlEnum("areDefaultAutonomyMode", ["full", "batch_approval", "review_release"]).default("batch_approval").notNull(),
  /* Campaign routing (migration 0176, phase 3): the engine evaluates a
     person against every active campaign and either suggests the best fit
     (approval) or enrolls them (auto). Same Off/Approve/Auto vocabulary as
     every other autopilot so the Autonomy Center renders it unchanged. */
  campaignRoutingMode: mysqlEnum("campaignRoutingMode", ["off", "approval", "auto"]).default("off").notNull(),
  campaignRoutingDailyCap: int("campaignRoutingDailyCap").default(25).notNull(),
  campaignRoutingLastRunAt: timestamp("campaignRoutingLastRunAt"),
  areDefaultDailySendCap: int("areDefaultDailySendCap").default(50).notNull(),
  areDefaultAutoApproveThreshold: int("areDefaultAutoApproveThreshold"),
  areDefaultSignalToOpportunity: boolean("areDefaultSignalToOpportunity").default(false).notNull(),
  areDefaultChannels: json("areDefaultChannels"),
  areDefaultSequenceTemplate: varchar("areDefaultSequenceTemplate", { length: 64 }).default("standard_7step").notNull(),
  areMaxConcurrentCampaigns: int("areMaxConcurrentCampaigns").default(5).notNull(),
  areNotifyOnMeetingBooked: boolean("areNotifyOnMeetingBooked").default(true).notNull(),
  areNotifyOnAutoApprove: boolean("areNotifyOnAutoApprove").default(false).notNull(),
  areNotifyOnIcpUpdate: boolean("areNotifyOnIcpUpdate").default(true).notNull(),
  // ARE Settings UI fields that previously had no persistence (Migration 0087)
  // areBrandVoice was here until 2026-09-20 (dropped by migration 0184). No AI
  // writer ever read it — outreach voice comes from brand_voice_profiles via
  // buildBrandContext() — so it was a tone picker that stored a preference and
  // changed nothing.
  areScraperSources: json("areScraperSources"),
  areIcpRegenSchedule: varchar("areIcpRegenSchedule", { length: 20 }),
  areSequenceQualityThreshold: int("areSequenceQualityThreshold"),
  /** Monthly LLM token budget for this workspace (Migration 0143).
   *  NULL = unlimited, and that is the default: what a month's budget should
   *  be is a billing decision, and shipping a guessed number would cut
   *  workspaces off mid-campaign on deploy. Enforced in _core/llm.ts against
   *  usage_counters.llmTokens for the current UTC month. */
  llmMonthlyTokenCap: int("llmMonthlyTokenCap"),
  /** Research engine (migration 0202): the model runs use (null = Claude Opus 5.5) and runs per person per day (null = 10). Admins set both. */
  researchModel: varchar("researchModel", { length: 64 }),
  researchDailyRuns: int("researchDailyRuns"),
  /** What discovery uses when a campaign has no targeting of its own (migration 0204): "inferred" (the learned ICP, default), "research" (researched sectors) or "merged". */
  icpFallback: varchar("icpFallback", { length: 16 }),
  // AI auto-send toggle (Migration 0050)
  aiAutoSendEnabled: boolean("aiAutoSendEnabled").default(false).notNull(),
  aiAutoSendScoreMin: int("aiAutoSendScoreMin").default(70).notNull(),
  aiAutoSendConfidenceMin: int("aiAutoSendConfidenceMin").default(75).notNull(),
  // When true, auto-send dispatches sequence drafts to recipients with a
  // NULL relationship-strength / lead score (cold mass-outreach). Default
  // false preserves the warm-only protection for workspaces that don't
  // explicitly opt in. See autoSendForAllWorkspaces in routers/sequences.
  aiAutoSendAllowUnscored: boolean("aiAutoSendAllowUnscored").default(false).notNull(),
  // BYOK AI provider credentials (Migration 0056). API keys are stored as
  // AES-256-GCM ciphertext in `iv:ciphertext:authTag` hex form — see server/_core/crypto.ts.
  anthropicApiKeyEnc: text("anthropicApiKeyEnc"),
  openaiApiKeyEnc: text("openaiApiKeyEnc"),
  geminiApiKeyEnc: text("geminiApiKeyEnc"),
  anthropicModel: varchar("anthropicModel", { length: 128 }),
  openaiModel: varchar("openaiModel", { length: 128 }),
  geminiModel: varchar("geminiModel", { length: 128 }),
  aiDefaultProvider: varchar("aiDefaultProvider", { length: 32 }), // 'anthropic' | 'openai' | 'gemini' | 'deepseek' | 'openrouter'
  // DeepSeek, a fourth provider (Migration 0443). Same BYOK pattern, but READ
  // BY ITSELF (server/services/deepseekSettings.ts): the credential read every
  // model call makes must not name a column a migration has yet to add.
  deepseekApiKeyEnc: text("deepseekApiKeyEnc"),
  deepseekModel: varchar("deepseekModel", { length: 128 }),
  // OpenRouter, a fifth provider (Migration 0448). Read by itself too
  // (server/services/openrouterSettings.ts). NULL model = the newest Claude
  // Sonnet in OpenRouter's live list (services/openrouter).
  openrouterApiKeyEnc: text("openrouterApiKeyEnc"),
  openrouterModel: varchar("openrouterModel", { length: 128 }),
  // AI model tiers (Migration 0441, shared/aiTiers.ts). NULL = nothing set,
  // and every call uses the default provider and model above, as before.
  aiTierModels: json("aiTierModels"), // { fast?: {provider, model}, standard?: …, deep?: … }
  aiTaskTiers: json("aiTaskTiers"), // { <task>: "fast" | "standard" | "deep" }, only the tasks moved off their default
  // Elsie Assist (Migration 0442): model passes the pane may make per UTC day.
  // NULL = the default in shared/elsieAssist.ts; 0 = the rules' own lines only.
  elsieAssistDailyCap: int("elsieAssistDailyCap"),
  // Grok voice agents (Migration 0120) — xAI API key for the Voice Agent API
  // (wss://api.x.ai/v1/realtime + SIP). Same AES-256-GCM BYOK pattern as above.
  xaiApiKeyEnc: text("xaiApiKeyEnc"),
  xaiVoiceModel: varchar("xaiVoiceModel", { length: 64 }), // default grok-voice-latest (in code)
  // Plivo telephony (Migration 0193): places the AI agents' outbound calls
  // and answers calls to their Plivo numbers; the audio streams through
  // Velocity to xAI. Auth Token is AES-256-GCM like every BYOK key; the
  // application id is the Plivo app Velocity creates to point numbers here.
  plivoAuthId: varchar("plivoAuthId", { length: 64 }),
  plivoAuthTokenEnc: text("plivoAuthTokenEnc"),
  plivoAppId: varchar("plivoAppId", { length: 64 }),
  // AI calls' own switch (Migration 0196, owner ask 2026-10-05): while set,
  // approved AI calls wait instead of dialing. Separate from outboundPausedAt
  // (automated email), because every AI call is already approved by a person.
  aiCallsPausedAt: timestamp("aiCallsPausedAt"),
  // Calling capacity (Migration 0199, 2026-10-06): an admin's limits for AI
  // calls; null = the default. Clamped to the ceilings in shared/voiceCapacity.ts.
  aiCallsMaxConcurrent: int("aiCallsMaxConcurrent"),
  aiCallsDialsPerMinute: int("aiCallsDialsPerMinute"),
  aiCallsDailyMinutes: int("aiCallsDailyMinutes"),
  // Knowledge base (Migration 0194): the short overview every AI prompt and
  // every call gets; drafted from the documents by AI, editable by an admin.
  knowledgeSummary: text("knowledgeSummary"),
  knowledgeSummaryUpdatedAt: timestamp("knowledgeSummaryUpdatedAt"),
  // ── Apollo.io prospect source (Migration 0124) ──
  // Same AES-256-GCM BYOK pattern as above. Used SEARCH-ONLY: Apollo's People
  // Search returns names/titles/company/domain and consumes ZERO credits, but
  // never emails. We deliberately do NOT call the enrichment/match endpoints
  // (1 credit per email, +8 per mobile) — emails come from the existing
  // Reoon-backed finder using the company domain Apollo hands us.
  apolloApiKeyEnc: text("apolloApiKeyEnc"),
  // Max Apollo person records pulled per workspace per day. Guards the API
  // rate limit (no credit spend on the search-only path).
  apolloDailyPullCap: int("apolloDailyPullCap").default(50).notNull(),
  // ── Reoon Email Verifier (Migration 0131) ──
  // The verifier behind the first-party email finder (company-site scrape →
  // name patterns → verify). Was env-only (REOON_API_KEY), which made it the
  // one integration a user could not configure in the app; getReoonKey()
  // reads this first and falls back to the env var so existing deployments
  // keep working.
  reoonApiKeyEnc: text("reoonApiKeyEnc"),
  /** Reoon as the FINAL email-verification step is optional (owner ask,
   *  2026-08-11; migration 0157). OFF ⇒ getReoonKey() returns "" and every
   *  path degrades exactly as key-absent: candidates carry no verdict, are
   *  never marked valid, and therefore never promote or auto-send. */
  reoonVerificationEnabled: boolean("reoon_verification_enabled").default(true).notNull(),
  // ── SendGrid inbound replies (migration 0162, owner ask 2026-08-13) ──
  // A SendGrid API key has no mailbox; replies to campaign mail used to
  // need a human Reply-To inbox. With these set, SendGrid sends carry
  // Reply-To r-{token}@{domain}, that subdomain's MX routes to SendGrid
  // Inbound Parse, and /api/sendgrid/inbound feeds processInboundReply —
  // replies exist ONLY in Velocity. The token is the auth: the webhook is
  // public, so an unguessable local part is what separates real inbound
  // mail from junk posts.
  sendgridInboundDomain: varchar("sendgrid_inbound_domain", { length: 200 }),
  sendgridInboundToken: varchar("sendgrid_inbound_token", { length: 64 }),
  // ── QuickEnrich (Migration 0146) ──
  // B2B contact database keyed on LinkedIn URLs — evaluated 2026-08-06 as a
  // prospect SOURCE for ARE campaigns (their contact-finder discovery endpoint
  // is free; email delivery is 1 credit on success). ONLY the key lives here:
  // no cap, no mode, no toggle, because nothing in the pipeline consumes
  // QuickEnrich yet and a control nothing consults is this repo's signature
  // defect. Those columns arrive in the same commit as the engine pass that
  // reads them. The key itself IS consumed today — by quickenrich.test and the
  // trial tooling — and any address sourced from here still goes through Reoon
  // before promoteVerifiedProspect will touch it.
  quickenrichApiKeyEnc: text("quickenrichApiKeyEnc"),
  // Max prospects pulled from QuickEnrich contact-finder per workspace per day
  // (Migration 0148). Queue hygiene, not spend: discovery is their free
  // endpoint; credits are spent later by the sweep's lookup pass, only on
  // delivery. Consumed by discoverViaQuickenrich in areEngine.
  quickenrichDailyPullCap: int("quickenrichDailyPullCap").default(50).notNull(),
  // ── Shared deployment keys (migration 0215; owner decision 2026-10-27) ──
  // The env REOON_API_KEY / QUICKENRICH_API_KEY are the platform's accounts.
  // A workspace without its own key may use them only when the platform owner
  // has switched this on (routers/spend.ts); getReoonKey/getQuickEnrichKey
  // honour it. The daily caps bound that workspace's use of the shared key,
  // counted from spend_ledger; NULL = no cap beyond the vendor's own.
  sharedReoonKey: boolean("sharedReoonKey").default(false).notNull(),
  sharedQuickenrichKey: boolean("sharedQuickenrichKey").default(false).notNull(),
  sharedReoonDailyCap: int("sharedReoonDailyCap"),
  sharedQuickenrichDailyCap: int("sharedQuickenrichDailyCap"),
  // ── Membership plan (migration 0444; owner approved 2026-11-25) ──
  // trial | member | contributor | steward | founder, or NULL = not on a
  // membership plan of its own: it uses the amount of the workspace it was
  // made from (workspace_shared_allowance), or, linked to none, nothing is
  // counted, exactly as before. A plan sets the monthly number of records the
  // workspace may take from the platform's prospect databases (shared or lent
  // keys; never its own): shared/prospectAllowance.ts. varchar, not an enum
  // (enum inserts fail at runtime); a value that is not a plan is read as
  // "unknown", so no shared data is spent, never as "no plan". Set by the
  // platform owner (spend.setMembershipPlan); read only through
  // services/prospectAllowance.
  membershipPlan: varchar("membershipPlan", { length: 20 }),
  // ── The one prospect-database source (migration 0445; owner 2026-11-25) ──
  // A workspace on a membership plan finds people through ONE prospect
  // database at a time, chosen by its admins on Settings → Data sources and
  // shown as "Source N". A registry slug; NULL = the default (the pool source
  // with the most room, services/prospectSourceChoice). Ignored for a
  // workspace with no plan, which keeps its waterfall.
  prospectSource: varchar("prospectSource", { length: 32 }),
  // Per-workspace ARE source checking ORDER (Migration 0172): AreSourceId[].
  // Read ONLY through @shared/areSources.resolveSourceOrder together with
  // areScraperSources (the EXISTING enable mask — one vocabulary, runtime-
  // honored since 08-24); null = default order (quickenrich first). Order is
  // dedup PRIORITY in runDiscovery, not just cosmetics.
  areSourceOrder: json("areSourceOrder"),
  // ── Backlog enrichment sweeper (Migration 0132) ──
  // off      = never sweeps
  // approval = sweeps only when a human presses "Run sweep"
  // auto     = daily cron sweeps up to enrichmentSweepDailyCap prospects
  // Enrichment writes data and sends nothing, so the only thing worth gating
  // is unattended Reoon credit spend — hence approval means "attended run".
  enrichmentSweepMode: mysqlEnum("enrichmentSweepMode", ["off", "approval", "auto"]).default("off").notNull(),
  enrichmentSweepDailyCap: int("enrichmentSweepDailyCap").default(50).notNull(),
  enrichmentSweepLastRunAt: timestamp("enrichmentSweepLastRunAt"),
  // ── Last sweep result (Migration 0147) ──
  // The full SweepResult of the most recent run (+ an `at` ISO timestamp),
  // written beside the lastRunAt stamp in sweepWorkspace's finally — cron and
  // manual runs alike. Exists because the result of a manual run lived only in
  // a ~4-second toast: a user who blinked had no way to see what their own run
  // did, and manual runs send no owner notification.
  enrichmentSweepLastResult: json("enrichmentSweepLastResult"),
  // ── LinkedIn company backfill (Migration 0134) ──
  // Separate from the sweep on purpose: it spends LinkedIn lookups (a hard
  // ~100/day allowance on the connected account), not Reoon credits. One
  // switch over two different budgets is how a user ends up surprised.
  // approval = attended only (the prospects.backfillCompanies button); the
  // cron runs `auto` workspaces only.
  companyBackfillMode: mysqlEnum("companyBackfillMode", ["off", "approval", "auto"]).default("off").notNull(),
  companyBackfillDailyCap: int("companyBackfillDailyCap").default(50).notNull(),
  companyBackfillLastRunAt: timestamp("companyBackfillLastRunAt"),
  // ── Task Autopilot (Migration 0099) — the /v2/tasks autonomy engine ──
  // off      = AI never generates tasks (fully manual)
  // approval = AI drafts next-best-action tasks; a human approves before they go live
  // auto     = AI creates live open tasks with no human step (100% autonomous)
  taskAutopilotMode: mysqlEnum("taskAutopilotMode", ["off", "approval", "auto"]).default("off").notNull(),
  taskAutopilotDailyCap: int("taskAutopilotDailyCap").default(25).notNull(),
  /** Each other auto-task source's cap a workspace day (audit L15, migration 0321): website visits, Deal Autopilot, proposal follow-ups, sequence task steps. */
  autoTaskDailyCap: int("autoTaskDailyCap").default(25).notNull(),
  taskAutopilotLastRunAt: timestamp("taskAutopilotLastRunAt"),
  // ── Meeting Autopilot (Migration 0100) — the /v2/meetings autonomy engine ──
  // off = never; approval = AI proposes meetings for review; auto = AI proposes
  // AND sends the calendar invite automatically (when a calendar is connected).
  meetingAutopilotMode: mysqlEnum("meetingAutopilotMode", ["off", "approval", "auto"]).default("off").notNull(),
  meetingAutopilotDailyCap: int("meetingAutopilotDailyCap").default(10).notNull(),
  meetingAutopilotLastRunAt: timestamp("meetingAutopilotLastRunAt"),
  /** Owns EVERY new meeting proposal when set (Migration 0189); null = each prospect's rep. */
  meetingProposalOwnerUserId: int("meetingProposalOwnerUserId"),
  // ── Conversation Autopilot (Migration 0101) — autonomous reply handling ──
  // off = never; approval = AI classifies replies + suggests actions for review;
  // auto = AI classifies AND executes actions (propose meeting / task / suppress).
  conversationAutopilotMode: mysqlEnum("conversationAutopilotMode", ["off", "approval", "auto"]).default("off").notNull(),
  conversationAutopilotDailyCap: int("conversationAutopilotDailyCap").default(100).notNull(),
  conversationAutopilotLastRunAt: timestamp("conversationAutopilotLastRunAt"),
  /** An answer that shows interest starts the deal by itself (migration 0496; services/interestDeal.ts). */
  replyStartsDeal: boolean("replyStartsDeal").default(false).notNull(),
  // ── Deal Autopilot (Migration 0102) — autonomous pipeline manager ──
  // off = never; approval = AI writes a next-step/win-prob per open deal for review;
  // auto = AI also creates the follow-up task so deals keep moving toward close.
  dealAutopilotMode: mysqlEnum("dealAutopilotMode", ["off", "approval", "auto"]).default("off").notNull(),
  dealAutopilotDailyCap: int("dealAutopilotDailyCap").default(50).notNull(),
  dealAutopilotLastRunAt: timestamp("dealAutopilotLastRunAt"),

  // ─── Social Autopilot ───────────────────────────────────────────────────
  // Governs autonomous LinkedIn/social outreach: when a sent invite is
  // accepted (new_relation webhook), auto-send the AI opener DM; withdraw
  // stale pending invites to free LinkedIn's quota. Per-user identity — each
  // rep's OWN connected account performs the action. Off/Approve/Auto.
  socialAutopilotMode: mysqlEnum("socialAutopilotMode", ["off", "approval", "auto"]).default("off").notNull(),
  socialAutopilotDailyCap: int("socialAutopilotDailyCap").default(50).notNull(),
  socialAutopilotLastRunAt: timestamp("socialAutopilotLastRunAt"),

  // ─── Job Change Autopilot (Migration 0109) — re-engage on job moves ───────
  // A saved prospect changing companies is a top sales trigger (champion moves
  // → warm intro at the new company + backfill at the old). LinkedIn enrichment
  // already DETECTS company_changed; this governs the autonomous re-engagement:
  //   off      = the change is surfaced on Data enrichment › Job change alerts
  //              only (no task created)
  //   approval = AI drafts a re-engagement follow-up task (status='draft')
  //   auto     = AI creates a live re-engagement task (status='open')
  jobChangeAutopilotMode: mysqlEnum("jobChangeAutopilotMode", ["off", "approval", "auto"]).default("off").notNull(),
  jobChangeAutopilotDailyCap: int("jobChangeAutopilotDailyCap").default(25).notNull(),
  jobChangeAutopilotLastRunAt: timestamp("jobChangeAutopilotLastRunAt"),
  // Follow-up Autopilot (migration 0453, MissionForge review E3): drafts a
  // follow-up after a meeting, a proposal left unanswered, or a deal going
  // quiet. approval = each draft waits for review; auto = sent from the deal
  // owner's own mailbox through the usual send checks.
  followUpAutopilotMode: mysqlEnum("followUpAutopilotMode", ["off", "approval", "auto"]).default("off").notNull(),
  followUpAutopilotLastRunAt: timestamp("followUpAutopilotLastRunAt"),
  // Stage moves from email (migration 0454, MissionForge review E4): its own
  // dial, not the Deals one, because a workspace that put Deals on Auto for
  // next steps never chose to have stages moved by email.
  stageMoveAutopilotMode: mysqlEnum("stageMoveAutopilotMode", ["off", "approval", "auto"]).default("off").notNull(),
  // The Monday brief (migration 0459): drafted to the owner each Monday, never sent by itself.
  mondayBriefMode: mysqlEnum("mondayBriefMode", ["off", "draft"]).default("off").notNull(),
  mondayBriefLastAt: timestamp("mondayBriefLastAt"),

  // ── Self-optimisation (migration 0128) ──────────────────────────────────
  // Governs the continuous-optimisation layer, which differs from every other
  // autopilot above: those create tasks/drafts for people, this one edits the
  // outbound machine itself (retiring sequence steps, dropping sources).
  //   off      = analyzers don't run at all (zero cost)
  //   approval = proposals queue on /are/performance for a human (DEFAULT)
  //   auto     = high-confidence proposals apply themselves, with before/after
  //              tracking and automatic revert if the metric degrades
  // Default is deliberately 'approval', not 'auto': the system must earn trust
  // by making visibly good calls before it is allowed to act unattended.
  optimizationMode: mysqlEnum("optimizationMode", ["off", "approval", "auto"]).default("approval").notNull(),
  /** Change budget — max auto-applies per day. Thrash destroys attributability. */
  optimizationDailyCap: int("optimizationDailyCap").default(3).notNull(),
  optimizationLastRunAt: timestamp("optimizationLastRunAt"),

  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type WorkspaceSettings = typeof workspaceSettings.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Booking Links (Migration 0110) — public self-serve meeting scheduling.
   A prospect opens /b/:slug, picks an open slot from the rep's real calendar
   availability, and books — creating an inbound lead + a real calendar event
   via the existing sendMeetingInvite path. 100% hands-off for the rep.
   ────────────────────────────────────────────────────────────────────────── */
export const bookingLinks = mysqlTable(
  "booking_links",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(), // the rep whose calendar is booked
    slug: varchar("slug", { length: 80 }).notNull(),
    title: varchar("title", { length: 160 }).default("Book a meeting").notNull(),
    description: varchar("description", { length: 500 }),
    durationMin: int("durationMin").default(30).notNull(),
    active: boolean("active").default(true).notNull(),
    bookingCount: int("bookingCount").default(0).notNull(),
    /** IANA timezone the working-hours window is defined in (null = UTC). Migration 0115. */
    timezone: varchar("timezone", { length: 64 }),
    /** Working-hours window in the link's timezone (whole hours). */
    startHour: int("startHour").default(9).notNull(),
    endHour: int("endHour").default(17).notNull(),
    /** Bookable days as comma-separated JS weekday numbers (0=Sun … 6=Sat). */
    workDays: varchar("workDays", { length: 20 }).default("1,2,3,4,5").notNull(),
    /** Offer no time on a public holiday (@shared/publicHolidays), read in the link's timezone. Migration 0466. */
    skipHolidays: boolean("skipHolidays").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    bySlug: uniqueIndex("ux_booking_slug").on(t.slug),
    byUser: uniqueIndex("ux_booking_user").on(t.workspaceId, t.userId),
  }),
);
export type BookingLink = typeof bookingLinks.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Landing Pages (Migration 0112) — Admin-authored, publicly-hosted marketing
   pages with lead capture. Hosted at /l/:slug; a submission autonomously
   creates + routes + (optionally) enrolls a lead, exactly like public forms.
   Admin-only management (enforced in the router via adminWsProcedure).
   ────────────────────────────────────────────────────────────────────────── */
export const landingPages = mysqlTable(
  "landing_pages",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    slug: varchar("slug", { length: 80 }).notNull(), // public URL: /l/:slug
    name: varchar("name", { length: 160 }).notNull(), // internal name
    status: mysqlEnum("status", ["draft", "published"]).default("draft").notNull(),
    // ── Content ──
    headline: varchar("headline", { length: 240 }).notNull(),
    subheadline: varchar("subheadline", { length: 500 }),
    heroImageUrl: text("heroImageUrl"),
    themeColor: varchar("themeColor", { length: 16 }).default("#14B89A").notNull(),
    // sections: [{ heading, body }] rendered as text blocks (XSS-safe)
    sections: json("sections"),
    seoDescription: varchar("seoDescription", { length: 300 }),
    // ── Lead-capture form ──
    formHeading: varchar("formHeading", { length: 200 }).default("Get in touch").notNull(),
    ctaButtonLabel: varchar("ctaButtonLabel", { length: 80 }).default("Submit").notNull(),
    // formFields: array of { key, label, required } (name/email/company/phone/message)
    formFields: json("formFields"),
    autoCreateLead: boolean("autoCreateLead").default(true).notNull(),
    autoRoute: boolean("autoRoute").default(true).notNull(),
    autoEnrollSequenceId: int("autoEnrollSequenceId"),
    redirectUrl: text("redirectUrl"),
    // Show a "Book a meeting" CTA that links to the page creator's self-serve
    // booking page (/b/:slug), so a visitor can book directly (Migration 0113).
    showBookingCta: boolean("showBookingCta").default(false).notNull(),
    /** The product or service it sells (0491); null for nothing in particular. */
    productId: int("productId"),
    // ── Metrics ──
    viewCount: int("viewCount").default(0).notNull(),
    submitCount: int("submitCount").default(0).notNull(),
    createdByUserId: int("createdByUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    bySlug: uniqueIndex("ux_lp_slug").on(t.slug),
    byWs: index("ix_lp_ws").on(t.workspaceId, t.status),
  }),
);
export type LandingPage = typeof landingPages.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Chat agent knowledge (Migration 0136) — what the agent is allowed to KNOW.

   Measured on the live agent: asked things its persona did not cover, it
   invented — "we've helped nonprofits … save weeks each quarter". The claims
   scrubber stops it saying that, but restriction alone leaves it unable to
   answer. These rows are the other half: real facts it can ground an answer in,
   so "I don't know" is reserved for things genuinely not written down here.
   ────────────────────────────────────────────────────────────────────────── */
export const chatAgentKnowledge = mysqlTable(
  "chat_agent_knowledge",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    agentId: int("agentId").notNull(),
    /** The question or topic, e.g. "What happens on the audit call?" */
    title: varchar("title", { length: 240 }).notNull(),
    /** The answer, in the agent's own words. Plain text. */
    body: text("body").notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    sortOrder: int("sortOrder").default(0).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byAgent: index("ix_cak_agent").on(t.agentId, t.enabled),
  }),
);
export type ChatAgentKnowledge = typeof chatAgentKnowledge.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Inbound Chat Agent (Migration 0130) — Apollo "Chat" parity.

   An AI agent that talks to website visitors at /c/:slug (standalone page or
   iframe embed), qualifies them against the workspace ICP, captures a routed
   lead, and — in `auto` mode — offers real calendar slots and books the
   meeting itself through the SAME booking path as /b/:slug. This is the one
   meeting source that needs no outbound send, so it carries no deliverability
   or credit cost.

   `mode` follows the house Off/Approve/Auto convention: off = widget refuses
   to serve, approval = chat + capture but hand the booking to a human via a
   notification, auto = the agent books unattended.
   ────────────────────────────────────────────────────────────────────────── */
export const chatAgents = mysqlTable(
  "chat_agents",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    slug: varchar("slug", { length: 80 }).notNull(), // public URL: /c/:slug
    name: varchar("name", { length: 160 }).notNull(), // internal name
    status: mysqlEnum("status", ["draft", "published"]).default("draft").notNull(),
    /** Autonomy level — see the house Off/Approve/Auto convention. */
    mode: mysqlEnum("mode", ["off", "approval", "auto"]).default("off").notNull(),
    // ── Persona ──
    displayName: varchar("displayName", { length: 120 }).default("Assistant").notNull(),
    greeting: varchar("greeting", { length: 500 }).default("Hi! What brings you here today?").notNull(),
    /** Extra instructions layered on top of the built-in SDR system prompt. */
    persona: text("persona"),
    themeColor: varchar("themeColor", { length: 16 }).default("#14B89A").notNull(),
    /**
     * Ride along on the pages Velocity itself hosts — /l/:slug landing pages
     * and /b/:slug booking pages (Migration 0135). The in-app half of "install";
     * external sites paste /v/chat.js instead.
     */
    showOnHostedPages: boolean("showOnHostedPages").default(false).notNull(),
    /**
     * Abandonment follow-up (Migration 0137) — its OWN Off/Approve/Auto switch,
     * not the agent's `mode`. Booking a meeting a visitor asked for and emailing
     * someone who walked away are different acts with different risk, so they
     * get different switches (same reasoning as the 0132/0134 engines).
     */
    followUpMode: mysqlEnum("followUpMode", ["off", "approval", "auto"]).default("off").notNull(),
    /** Minutes of silence before a conversation counts as abandoned. */
    followUpDelayMin: int("followUpDelayMin").default(45).notNull(),
    /** qualifyingQuestions: string[] the agent should work through, in order. */
    qualifyingQuestions: json("qualifyingQuestions"),
    /** Score (0-100) at or above which a visitor counts as qualified. */
    qualifyThreshold: int("qualifyThreshold").default(60).notNull(),
    // ── Outcomes ──
    /** Whose calendar gets booked. Null: nobody's, the agent cannot book. */
    bookingUserId: int("bookingUserId"),
    /** The product or service it sells (0491); null for nothing in particular. */
    productId: int("productId"),
    autoCreateLead: boolean("autoCreateLead").default(true).notNull(),
    autoRoute: boolean("autoRoute").default(true).notNull(),
    autoEnrollSequenceId: int("autoEnrollSequenceId"),
    // ── Metrics ──
    sessionCount: int("sessionCount").default(0).notNull(),
    leadCount: int("leadCount").default(0).notNull(),
    meetingCount: int("meetingCount").default(0).notNull(),
    createdByUserId: int("createdByUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    bySlug: uniqueIndex("ux_chat_agent_slug").on(t.slug),
    byWs: index("ix_chat_agent_ws").on(t.workspaceId, t.status),
  }),
);
export type ChatAgent = typeof chatAgents.$inferSelect;

/** One visitor conversation. `token` is the visitor's opaque handle to it. */
export const chatSessions = mysqlTable(
  "chat_sessions",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    agentId: int("agentId").notNull(),
    /** Opaque per-visitor token — the only credential the public API accepts. */
    token: varchar("token", { length: 64 }).notNull(),
    // ── What the agent learned ──
    visitorName: varchar("visitorName", { length: 200 }),
    visitorEmail: varchar("visitorEmail", { length: 320 }),
    visitorCompany: varchar("visitorCompany", { length: 200 }),
    visitorPhone: varchar("visitorPhone", { length: 40 }),
    /** messages: [{ role: "visitor" | "agent", text, at }] */
    messages: json("messages"),
    messageCount: int("messageCount").default(0).notNull(),
    status: mysqlEnum("status", ["active", "qualified", "booked", "closed"]).default("active").notNull(),
    qualified: boolean("qualified").default(false).notNull(),
    score: int("score").default(0).notNull(),
    intent: varchar("intent", { length: 240 }),
    aiSummary: varchar("aiSummary", { length: 1000 }),
    // ── What it produced ──
    leadId: int("leadId"),
    meetingId: int("meetingId"),
    /**
     * Abandonment follow-up (Migration 0137). Set the moment a follow-up is
     * SENT or QUEUED for approval — it is the idempotency marker, so a session
     * can never be followed up twice however often the cron runs.
     */
    followUpAt: timestamp("followUpAt"),
    /**
     * Mid-chat escalation to a person (Migration 0139). Set once, on the turn
     * the handoff fires — the idempotency marker, so a visitor who keeps asking
     * for a human does not mint a task per message.
     */
    handoffAt: timestamp("handoffAt"),
    /** "requested" (the visitor asked) or "agent_stuck" (it could not help). */
    handoffReason: varchar("handoffReason", { length: 40 }),
    // ── Where they were when they started talking (Migration 0138) ──
    /** Page the widget was embedded on. The agent's only situational awareness. */
    pageUrl: varchar("pageUrl", { length: 1000 }),
    pageTitle: varchar("pageTitle", { length: 300 }),
    referrer: varchar("referrer", { length: 1000 }),
    // ── Proving who they are (Migration 0195) ──
    // A visitor's identity is whatever they type, so a matched visitor's
    // history is only given to the agent once they prove the address: a
    // 6-digit code is emailed to it and typed back (services/chatIdentity.ts).
    /** The address proven, and when. History only while it equals visitorEmail. */
    verifiedEmail: varchar("verifiedEmail", { length: 320 }),
    verifiedAt: timestamp("verifiedAt"),
    /** HMAC of the code outstanding, never the code itself. */
    verifyCodeHash: varchar("verifyCodeHash", { length: 128 }),
    verifyCodeExpiresAt: timestamp("verifyCodeExpiresAt"),
    verifyCodeSentAt: timestamp("verifyCodeSentAt"),
    verifyCodesSent: int("verifyCodesSent").default(0).notNull(),
    verifyAttempts: int("verifyAttempts").default(0).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byToken: uniqueIndex("ux_chat_session_token").on(t.token),
    byAgent: index("ix_chat_session_agent").on(t.workspaceId, t.agentId, t.status),
    byLead: index("ix_chat_session_lead").on(t.leadId),
  }),
);
export type ChatSession = typeof chatSessions.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Login History
   ────────────────────────────────────────────────────────────────────────── */
export const loginHistory = mysqlTable(
  "login_history",
  {
    id: int("id").autoincrement().primaryKey(),
    userId: int("userId").notNull(),
    workspaceId: int("workspaceId"),
    ipAddress: varchar("ipAddress", { length: 64 }),
    userAgent: text("userAgent"),
    /** success | failed | expired_invite */
    outcome: mysqlEnum("outcome", ["success", "failed", "expired_invite"]).default("success").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    /**
     * The session a successful sign-in started (migration 0311, audit
     * 2026-10-20, F3): its token id, expiry and the account's session version
     * when minted. The active-sessions list is the rows whose session is
     * still alive: not expired, same version as the account, jti not revoked.
     * NULL on failures and on rows from before this shipped.
     */
    sessionJti: varchar("sessionJti", { length: 32 }),
    sessionExpiresAt: timestamp("sessionExpiresAt"),
    sessionVersion: int("sessionVersion"),
  },
  (t) => ({
    byUser: index("ix_lh_user").on(t.userId),
    byWs: index("ix_lh_ws").on(t.workspaceId),
    byJti: index("ix_lh_jti").on(t.sessionJti),
  }),
);
export type LoginHistory = typeof loginHistory.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Monthly usage counters (for Billing tab)
   ────────────────────────────────────────────────────────────────────────── */

export const usageCounters = mysqlTable(
  "usage_counters",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    month: varchar("month", { length: 7 }).notNull(), // YYYY-MM
    llmTokens: int("llmTokens").default(0).notNull(),
    emailsSent: int("emailsSent").default(0).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    uq: uniqueIndex("uq_uc_ws_month").on(t.workspaceId, t.month),
  }),
);
export type UsageCounter = typeof usageCounters.$inferSelect;

/**
 * Every paid call, per workspace per UTC day (migration 0215, audit Phase 3).
 * One row per (workspace, day, vendor, meter, model, keySource, feature),
 * incremented atomically by services/spend.ts and nowhere else. workspaceId 0
 * = a call no workspace could be found for. `meter` names the vendor's billing
 * unit (input_tokens, power_credits, email_hits…), `keySource` whose account
 * paid ("workspace" = its own key, "shared" = the deployment's).
 */
export const spendLedger = mysqlTable(
  "spend_ledger",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    day: varchar("day", { length: 10 }).notNull(),
    vendor: varchar("vendor", { length: 24 }).notNull(),
    meter: varchar("meter", { length: 32 }).notNull(),
    model: varchar("model", { length: 96 }).default("").notNull(),
    keySource: varchar("keySource", { length: 12 }).notNull(),
    feature: varchar("feature", { length: 96 }).default("").notNull(),
    quantity: bigint("quantity", { mode: "number" }).default(0).notNull(),
    calls: int("calls").default(0).notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    ux: uniqueIndex("ux_spend_row").on(t.workspaceId, t.day, t.vendor, t.meter, t.model, t.keySource, t.feature),
    byDay: index("ix_spend_day").on(t.day),
  }),
);
export type SpendLedgerRow = typeof spendLedger.$inferSelect;

/**
 * Prospect data a workspace on a membership plan has used, per UTC month
 * (migration 0444; shared/prospectAllowance.ts says what counts). One row per
 * (workspace, "YYYY-MM"): a new month is a new row, so nothing resets it.
 * Written only by services/prospectAllowance, whose consume is a conditional
 * UPDATE that can never take `used` past the plan's number.
 */
export const prospectAllowanceUsage = mysqlTable(
  "prospect_allowance_usage",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    period: char("period", { length: 7 }).notNull(),
    used: int("used").default(0).notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    ux: uniqueIndex("ux_prospect_allowance_period").on(t.workspaceId, t.period),
  }),
);
export type ProspectAllowanceUsageRow = typeof prospectAllowanceUsage.$inferSelect;

/**
 * The people a workspace on a plan has been charged for, ever (migration
 * 0445; owner 2026-11-25: "a person counts once per workspace, ever"). One
 * row per identity key of a counted person (li:<LinkedIn slug>, e:<email>,
 * or n:<name>@<company> when a person has neither): a person is counted
 * when none of their keys is here, and never again once one is.
 * services/prospectAllowance writes it; `period` is the month it was counted.
 */
export const prospectAllowancePeople = mysqlTable(
  "prospect_allowance_people",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    personKey: varchar("personKey", { length: 191 }).notNull(),
    period: char("period", { length: 7 }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    ux: uniqueIndex("ux_prospect_allowance_person").on(t.workspaceId, t.personKey),
  }),
);

/**
 * A plan workspace's prospect data per source per UTC day (migration 0445):
 * the daily cap for shared use is ceil(plan monthly / 10), one counter per
 * (workspace, source, day). Written only by services/prospectAllowance.
 */
export const prospectAllowanceDaily = mysqlTable(
  "prospect_allowance_daily",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    source: varchar("source", { length: 32 }).notNull(),
    day: char("day", { length: 10 }).notNull(),
    used: int("used").default(0).notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    ux: uniqueIndex("ux_prospect_allowance_daily").on(t.workspaceId, t.source, t.day),
  }),
);

/**
 * Whose monthly prospect data a workspace uses, when it is not its own
 * (migration 0470; owner 2026-12-29: extra workspaces "share the first
 * workspace's monthly amount"). One row per workspace a member made from
 * another: `sharesWith` is the workspace whose amount it draws on. No row =
 * the workspace stands on its own plan, or on none (the platform owner's).
 * `closedWith` is the workspace whose ended membership archived this one, so
 * its renewal reopens it; NULL = not closed that way. Written and read only
 * by services/allowanceSharing.
 */
export const workspaceSharedAllowance = mysqlTable(
  "workspace_shared_allowance",
  {
    workspaceId: int("workspaceId").notNull().primaryKey(),
    sharesWith: int("sharesWith").notNull(),
    closedWith: int("closedWith"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    bySharesWith: index("ix_shared_allowance_with").on(t.sharesWith),
  }),
);

/**
 * One row per email sent about an ended membership (migration 0474), claimed
 * before it is sent and removed when it did not go out, so each person is
 * told each thing once. `noticeKey` is what and which ending:
 * "ended:<ms>" or "delete-soon:<ms>" (services/membershipNotices).
 */
export const membershipNotices = mysqlTable(
  "membership_notices",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(),
    noticeKey: varchar("noticeKey", { length: 64 }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    ux: uniqueIndex("ux_membership_notice").on(t.workspaceId, t.userId, t.noticeKey),
  }),
);

/**
 * The record that a workspace was deleted (migration 0475,
 * services/workspaceDeletion): its name, who deleted it, when and how many
 * rows, and nothing its customers would recognise. Written before the first
 * row goes, so a deletion that stops half way is known and can carry on.
 * `notifyTo` holds who to email, and is cleared once they were told.
 * `workingAt` is the claim of the server doing the work, renewed as it goes.
 */
export const workspaceDeletions = mysqlTable(
  "workspace_deletions",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    workspaceName: varchar("workspaceName", { length: 200 }).notNull(),
    requestedByUserId: int("requestedByUserId").notNull(),
    notifyTo: json("notifyTo"),
    rowsRemoved: int("rowsRemoved").default(0).notNull(),
    filesErased: int("filesErased").default(0).notNull(),
    workingAt: timestamp("workingAt"),
    lastError: varchar("lastError", { length: 500 }),
    finishedAt: timestamp("finishedAt"),
    emailedAt: timestamp("emailedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ ux: uniqueIndex("ux_workspace_deletion").on(t.workspaceId) }),
);

/**
 * Platform-wide settings, set only by the platform owner (users.role
 * 'admin'; migration 0445). One row per key, its value JSON. First key:
 * `prospectPool`, the workspace whose prospect-source keys every other
 * workspace may use (services/prospectPool).
 */
export const platformSettings = mysqlTable("platform_settings", {
  settingKey: varchar("settingKey", { length: 64 }).primaryKey(),
  value: json("value"),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

/**
 * The shared prospect pool, per source (migration 0445): whether the pool
 * workspace's key for it is shared with every workspace, the vendor
 * account's real monthly allowance (the platform ceiling), the public number
 * ("Source N") and description members see instead of the vendor's name.
 */
export const prospectPoolSources = mysqlTable("prospect_pool_sources", {
  slug: varchar("slug", { length: 32 }).primaryKey(),
  shared: boolean("shared").default(false).notNull(),
  monthlyCeiling: int("monthlyCeiling"),
  sourceNumber: int("sourceNumber"),
  description: varchar("description", { length: 255 }),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

/**
 * Pool data used per source per UTC month, across every workspace
 * (migration 0445): the counter the platform ceiling is held against,
 * consumed together with the workspace's own allowance.
 */
export const prospectPoolUsage = mysqlTable(
  "prospect_pool_usage",
  {
    id: int("id").autoincrement().primaryKey(),
    slug: varchar("slug", { length: 32 }).notNull(),
    period: char("period", { length: 7 }).notNull(),
    used: int("used").default(0).notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    ux: uniqueIndex("ux_prospect_pool_usage").on(t.slug, t.period),
  }),
);

/**
 * A workspace that exists because of a membership (migration 0447; owner,
 * 2026-11-26: sign-up from the website and from the app). One row per
 * membership: `source` is where it was sold ("meyousocial" for the membership
 * site, "app" for the app's own Trial sign-up) and `externalId` is that
 * source's own id for it, so the same sign-up sent twice finds its workspace
 * instead of making a second one. The signed API (server/membershipApi.ts)
 * can only ever touch a workspace that has a row here.
 * `status` "ended" is a membership that is over: its workspace is archived
 * and stays so until the membership is active again.
 */
export const membershipLinks = mysqlTable(
  "membership_links",
  {
    id: int("id").autoincrement().primaryKey(),
    source: varchar("source", { length: 40 }).notNull(),
    externalId: varchar("externalId", { length: 120 }).notNull(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(),
    email: varchar("email", { length: 320 }).notNull(),
    status: varchar("status", { length: 16 }).default("active").notNull(),
    endedAt: timestamp("endedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    ux: uniqueIndex("ux_membership_link_external").on(t.source, t.externalId),
    byWs: index("ix_membership_link_ws").on(t.workspaceId),
  }),
);
export type MembershipLinkRow = typeof membershipLinks.$inferSelect;

/**
 * Background work that survives a restart (migration 0216, audit A37/P11):
 * the bulk AI actions and "Recompute all", drained in slices by
 * services/jobs/runner.ts. `resumeFrom` is where the next slice starts (a
 * position or a last id, as the job's kind defines it); `heartbeatAt` tells
 * a live worker from a dead one.
 */
export const bulkJobs = mysqlTable(
  "bulk_jobs",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId"),
    kind: varchar("kind", { length: 48 }).notNull(),
    /** queued | running | done | failed | canceled */
    status: varchar("status", { length: 16 }).default("queued").notNull(),
    total: int("total").default(0).notNull(),
    done: int("done").default(0).notNull(),
    failed: int("failed").default(0).notNull(),
    resumeFrom: int("resumeFrom").default(0).notNull(),
    payload: json("payload"),
    failures: json("failures"),
    message: varchar("message", { length: 500 }),
    heartbeatAt: timestamp("heartbeatAt"),
    startedAt: timestamp("startedAt"),
    finishedAt: timestamp("finishedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byStatus: index("ix_bj_status").on(t.status, t.id),
    byWsKind: index("ix_bj_ws_kind").on(t.workspaceId, t.kind, t.status),
  }),
);
export type BulkJobRow = typeof bulkJobs.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Visual Canvas Sequence Builder (Sprint 2 — Tier 1)
   ────────────────────────────────────────────────────────────────────────── */

export const sequenceNodes = mysqlTable(
  "sequence_nodes",
  {
    // React Flow node id, unique per sequence (not globally). The PK is
    // composite (sequenceId, id) so the same React-Flow id (e.g.
    // "start-1") can exist in different sequences.
    id: varchar("id", { length: 64 }).notNull(),
    sequenceId: int("sequenceId").notNull(),
    workspaceId: int("workspaceId").notNull(),
    type: mysqlEnum("type", ["start", "email", "wait", "condition", "action", "goal", "linkedin_dm", "linkedin_invite"]).notNull(),
    positionX: int("positionX").default(0).notNull(),
    positionY: int("positionY").default(0).notNull(),
    data: json("data").notNull(), // node-type-specific config payload
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.sequenceId, t.id] }),
    byWs: index("ix_sn_ws").on(t.workspaceId),
  }),
);
export type SequenceNode = typeof sequenceNodes.$inferSelect;

export const sequenceEdges = mysqlTable(
  "sequence_edges",
  {
    // React Flow edge id, unique per sequence (not globally) — same
    // reasoning as sequence_nodes.
    id: varchar("id", { length: 64 }).notNull(),
    sequenceId: int("sequenceId").notNull(),
    workspaceId: int("workspaceId").notNull(),
    source: varchar("source", { length: 64 }).notNull(),
    target: varchar("target", { length: 64 }).notNull(),
    sourceHandle: varchar("sourceHandle", { length: 32 }), // "true" | "false" | null
    label: varchar("label", { length: 64 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.sequenceId, t.id] }),
  }),
);
export type SequenceEdge = typeof sequenceEdges.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Workspace Integrations (Settings → Integrations tab)
   ────────────────────────────────────────────────────────────────────────── */

export const workspaceIntegrations = mysqlTable(
  "workspace_integrations",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    provider: varchar("provider", { length: 64 }).notNull(), // "scim" | "stripe" | "webhook" | etc.
    status: mysqlEnum("status", ["connected", "disconnected", "error"]).default("disconnected").notNull(),
    config: json("config"), // provider-specific key/value (tokens stored masked)
    lastTestedAt: timestamp("lastTestedAt"),
    lastTestResult: text("lastTestResult"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    uq: uniqueIndex("uq_wi_ws_prov").on(t.workspaceId, t.provider),
    byWs: index("ix_wi_ws").on(t.workspaceId),
  }),
);
export type WorkspaceIntegration = typeof workspaceIntegrations.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Dashboard Layouts (per-user widget configuration)
   ────────────────────────────────────────────────────────────────────────── */

export const dashboardLayouts = mysqlTable(
  "dashboard_layouts",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(),
    dashboardId: int("dashboardId").notNull(),
    layout: json("layout").notNull(), // [{widgetId, col, row, w, h, title?}]
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    uq: uniqueIndex("uq_dl_ws_user_dash").on(t.workspaceId, t.userId, t.dashboardId),
    byWs: index("ix_dl_ws").on(t.workspaceId),
  }),
);
export type DashboardLayout = typeof dashboardLayouts.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Sprint 3 — AI Research-to-Draft Pipeline
   ────────────────────────────────────────────────────────────────────────── */

/** One pipeline run per email draft — tracks all 5 stages */
export const researchPipelines = mysqlTable(
  "research_pipelines",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    emailDraftId: int("emailDraftId"), // null until draft is created
    createdByUserId: int("createdByUserId").notNull(),
    toContactId: int("toContactId"),
    toLeadId: int("toLeadId"),
    toAccountId: int("toAccountId"),
    // Stage outputs stored as JSON blobs
    stage1_prospect: json("stage1_prospect"),   // company + person research
    stage2_signals: json("stage2_signals"),     // recent news / triggers
    stage3_angles: json("stage3_angles"),       // value-prop angles
    stage4_draft: json("stage4_draft"),         // subject + body candidates
    stage5_final: json("stage5_final"),         // chosen subject + body + personalization tokens
    // Overall status
    status: mysqlEnum("status", ["running", "complete", "failed"]).default("running").notNull(),
    currentStage: int("currentStage").default(1).notNull(), // 1-5
    errorMessage: text("errorMessage"),
    completedAt: timestamp("completedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_rp_ws").on(t.workspaceId),
    byDraft: index("ix_rp_draft").on(t.emailDraftId),
  }),
);
export type ResearchPipeline = typeof researchPipelines.$inferSelect;

/** Prompt version history for A/B and audit */
export const promptVersions = mysqlTable(
  "prompt_versions",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    entityType: varchar("entityType", { length: 64 }).notNull(), // "email_draft" | "sequence_node"
    entityId: int("entityId").notNull(),
    version: int("version").default(1).notNull(),
    subject: text("subject"),
    body: text("body"),
    promptUsed: text("promptUsed"),
    toneUsed: varchar("toneUsed", { length: 32 }),
    createdByUserId: int("createdByUserId").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byEntity: index("ix_pv_entity").on(t.entityType, t.entityId),
    byWs: index("ix_pv_ws").on(t.workspaceId),
  }),
);
export type PromptVersion = typeof promptVersions.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Sprint 4 — Quota Management
   ────────────────────────────────────────────────────────────────────────── */

export const quotaTargets = mysqlTable(
  "quota_targets",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(),
    period: varchar("period", { length: 7 }).notNull(), // YYYY-MM or YYYY-QN
    periodType: mysqlEnum("periodType", ["monthly", "quarterly", "annual"]).default("monthly").notNull(),
    revenueTarget: decimal("revenueTarget", { precision: 14, scale: 2 }).default("0").notNull(),
    dealsTarget: int("dealsTarget").default(0).notNull(),
    activitiesTarget: int("activitiesTarget").default(0).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    uq: uniqueIndex("uq_qt_ws_user_period").on(t.workspaceId, t.userId, t.period),
    byWs: index("ix_qt_ws").on(t.workspaceId),
  }),
);
export type QuotaTarget = typeof quotaTargets.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Sprint 4 — Subject-Line A/B variants + spam analysis
   ────────────────────────────────────────────────────────────────────────── */

export const subjectVariants = mysqlTable(
  "subject_variants",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    emailDraftId: int("emailDraftId").notNull(),
    subject: text("subject").notNull(),
    spamScore: decimal("spamScore", { precision: 5, scale: 2 }), // 0-100
    spamFlags: json("spamFlags"), // [{rule, severity, description}]
    aiRationale: text("aiRationale"),
    isSelected: boolean("isSelected").default(false).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byDraft: index("ix_sv_draft").on(t.emailDraftId),
    byWs: index("ix_sv_ws").on(t.workspaceId),
  }),
);
export type SubjectVariant = typeof subjectVariants.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Sequence A/B Variants
   ────────────────────────────────────────────────────────────────────────── */

export const sequenceAbVariants = mysqlTable(
  "sequence_ab_variants",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    sequenceId: int("sequenceId").notNull(),
    stepIndex: int("stepIndex").notNull(), // 0-based index into sequences.steps JSON
    variantLabel: varchar("variantLabel", { length: 32 }).notNull(), // "A", "B", "C"…
    subject: varchar("subject", { length: 240 }).notNull(),
    body: text("body").notNull(),
    splitPct: int("splitPct").default(50).notNull(), // 0-100 percentage of enrollments to receive this variant
    sentCount: int("sentCount").default(0).notNull(),
    openCount: int("openCount").default(0).notNull(),
    replyCount: int("replyCount").default(0).notNull(),
    isWinner: boolean("isWinner").default(false).notNull(),
    promotedAt: timestamp("promotedAt"),
    minSendsForPromotion: int("minSendsForPromotion").default(10).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    bySeq: index("ix_sav_seq").on(t.sequenceId, t.stepIndex),
    byWs: index("ix_sav_ws").on(t.workspaceId),
  }),
);
export type SequenceAbVariant = typeof sequenceAbVariants.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Sprint 5 — Custom Fields framework
   ────────────────────────────────────────────────────────────────────────── */

export const customFieldDefs = mysqlTable(
  "custom_field_defs",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    entityType: varchar("entityType", { length: 32 }).notNull(), // "lead" | "contact" | "account" | "opportunity"
    fieldKey: varchar("fieldKey", { length: 64 }).notNull(), // snake_case key used in customFields JSON
    label: varchar("label", { length: 120 }).notNull(),
    fieldType: mysqlEnum("fieldType", ["text", "number", "date", "boolean", "select", "multiselect", "url"]).notNull(),
    options: json("options"), // [{value, label}] for select/multiselect
    required: boolean("required").default(false).notNull(),
    showInList: boolean("showInList").default(false).notNull(),
    sortOrder: int("sortOrder").default(0).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    uq: uniqueIndex("uq_cfd_ws_entity_key").on(t.workspaceId, t.entityType, t.fieldKey),
    byWs: index("ix_cfd_ws").on(t.workspaceId),
  }),
);
export type CustomFieldDef = typeof customFieldDefs.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Sprint 6 — Opportunity Intelligence
   ────────────────────────────────────────────────────────────────────────── */

/** Stage movement history for opportunities */
export const opportunityStageHistory = mysqlTable(
  "opportunity_stage_history",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    opportunityId: int("opportunityId").notNull(),
    fromStage: varchar("fromStage", { length: 64 }),
    toStage: varchar("toStage", { length: 64 }).notNull(),
    changedByUserId: int("changedByUserId"),
    daysInPrevStage: int("daysInPrevStage"),
    note: text("note"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byOpp: index("ix_osh_opp").on(t.opportunityId),
    byWs: index("ix_osh_ws").on(t.workspaceId),
  }),
);
export type OpportunityStageHistory = typeof opportunityStageHistory.$inferSelect;

/** AI-generated intelligence snapshots per opportunity */
export const opportunityIntelligence = mysqlTable(
  "opportunity_intelligence",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    opportunityId: int("opportunityId").notNull(),
    winProbability: decimal("winProbability", { precision: 5, scale: 2 }), // 0-100
    winProbabilityRationale: text("winProbabilityRationale"),
    nextBestActions: json("nextBestActions"), // [{action, priority, rationale}]
    conversationSignals: json("conversationSignals"), // [{signal, sentiment, extractedAt}]
    actionItems: json("actionItems"), // [{item, owner, dueDate}]
    emailEffectivenessScore: decimal("emailEffectivenessScore", { precision: 5, scale: 2 }),
    altSubjectLines: json("altSubjectLines"), // [{subject, rationale}]
    winStory: text("winStory"),
    outreachSequenceSuggestion: json("outreachSequenceSuggestion"),
    /** AI-suggested next stage (e.g. "proposal") — null means no change suggested */
    suggestedStage: varchar("suggestedStage", { length: 64 }),
    suggestedStageRationale: text("suggestedStageRationale"),
    generatedAt: timestamp("generatedAt").defaultNow().notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byOpp: index("ix_oi_opp").on(t.opportunityId),
    byWs: index("ix_oi_ws").on(t.workspaceId),
  }),
);
export type OpportunityIntelligence = typeof opportunityIntelligence.$inferSelect;

/** Stage-change approval requests */
export const stageApprovals = mysqlTable(
  "stage_approvals",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    opportunityId: int("opportunityId").notNull(),
    requestedByUserId: int("requestedByUserId").notNull(),
    approverUserId: int("approverUserId"),
    fromStage: varchar("fromStage", { length: 64 }).notNull(),
    toStage: varchar("toStage", { length: 64 }).notNull(),
    status: mysqlEnum("status", ["pending", "approved", "rejected"]).default("pending").notNull(),
    note: text("note"),
    reviewNote: text("reviewNote"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byOpp: index("ix_sa_opp").on(t.opportunityId),
    byWs: index("ix_sa_ws").on(t.workspaceId),
  }),
);
export type StageApproval = typeof stageApprovals.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Email Dynamic Path — Templates, Snippets, Brand Voice, Prompt Templates
   ────────────────────────────────────────────────────────────────────────── */

/** Reusable email templates with drag-and-drop block design data */
export const emailTemplates = mysqlTable(
  "email_templates",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 200 }).notNull(),
    description: text("description"),
    category: varchar("category", { length: 64 }).default("general").notNull(),
    subject: text("subject"),
    designData: json("designData").notNull(), // [{id, type, props, sortOrder}]
    htmlOutput: text("htmlOutput"),           // compiled inline-CSS HTML
    plainOutput: text("plainOutput"),         // plain-text fallback
    /** The product it is for (owner, 2027-01-01); null for all of them. Migration 0491. */
    productId: int("productId"),
    status: mysqlEnum("status", ["draft", "active", "archived"]).default("draft").notNull(),
    // Sharing (Migration 0105): team = visible/usable by everyone; private = owner + managers only.
    visibility: mysqlEnum("visibility", ["private", "team"]).default("team").notNull(),
    createdByUserId: int("createdByUserId").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_et_ws").on(t.workspaceId, t.status),
  }),
);
export type EmailTemplate = typeof emailTemplates.$inferSelect;

/** Reusable content snippets (intros, CTAs, objection handles, P.S. lines) */
export const emailSnippets = mysqlTable(
  "email_snippets",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 200 }).notNull(),
    category: mysqlEnum("category", ["opener", "value_prop", "social_proof", "objection_handler", "cta", "closing", "ps"]).notNull(),
    bodyHtml: text("bodyHtml").notNull(),
    bodyPlain: text("bodyPlain").notNull(),
    mergeTagsUsed: json("mergeTagsUsed"), // ["{{firstName}}", "{{company}}"]
    // Sharing (Migration 0105): team = usable by everyone; private = owner + managers only.
    visibility: mysqlEnum("visibility", ["private", "team"]).default("team").notNull(),
    createdByUserId: int("createdByUserId").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_es_ws").on(t.workspaceId, t.category),
  }),
);
export type EmailSnippet = typeof emailSnippets.$inferSelect;

/** Brand voice profile — one per workspace */
export const brandVoiceProfiles = mysqlTable("brand_voice_profiles", {
  workspaceId: int("workspaceId").primaryKey(),
  tone: mysqlEnum("tone", ["professional", "conversational", "direct", "empathetic", "authoritative"]).default("professional").notNull(),
  vocabulary: json("vocabulary"),   // string[] — power words to use
  avoidWords: json("avoidWords"),   // string[] — words to avoid
  signatureHtml: text("signatureHtml"),
  fromName: varchar("fromName", { length: 120 }),
  fromEmail: varchar("fromEmail", { length: 200 }),
  primaryColor: varchar("primaryColor", { length: 16 }).default("#14B89A").notNull(),
  secondaryColor: varchar("secondaryColor", { length: 16 }).default("#0F766E").notNull(),
  applyToAI: boolean("applyToAI").default(true).notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type BrandVoiceProfile = typeof brandVoiceProfiles.$inferSelect;

/** Prompt template versions for AI email generation (A/B testing + audit) */
export const emailPromptTemplates = mysqlTable(
  "email_prompt_templates",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 200 }).notNull(),
    goal: mysqlEnum("goal", ["intro", "follow_up", "meeting_request", "value_prop", "breakup", "check_in"]).notNull(),
    promptText: text("promptText").notNull(),
    isActive: boolean("isActive").default(false).notNull(),
    abGroup: mysqlEnum("abGroup", ["A", "B"]).default("A").notNull(),
    draftsGenerated: int("draftsGenerated").default(0).notNull(),
    draftsApproved: int("draftsApproved").default(0).notNull(),
    avgSubjectScore: decimal("avgSubjectScore", { precision: 5, scale: 2 }),
    createdByUserId: int("createdByUserId").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_ept_ws").on(t.workspaceId, t.goal, t.isActive),
  }),
);
export type EmailPromptTemplate = typeof emailPromptTemplates.$inferSelect;

/** Reusable email sections saved from the Visual Email Builder canvas */
export const emailSavedSections = mysqlTable(
  "email_saved_sections",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 200 }).notNull(),
    description: varchar("description", { length: 500 }),
    category: mysqlEnum("category", [
      "layout",
      "header",
      "footer",
      "cta",
      "testimonial",
      "pricing",
      "custom",
    ])
      .default("custom")
      .notNull(),
    /** JSON array of Block objects (same shape as email_templates.designData) */
    blocks: json("blocks").notNull(),
    /** Pre-rendered HTML preview (server-side render of blocks at save time) */
    previewHtml: text("previewHtml"),
    createdByUserId: int("createdByUserId").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_ess_ws").on(t.workspaceId, t.category),
    byCreator: index("ix_ess_creator").on(t.createdByUserId),
  }),
);
export type EmailSavedSection = typeof emailSavedSections.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Module 13 — CSV Import (IMP-001..IMP-006)
   ────────────────────────────────────────────────────────────────────────── */

export const contactImports = mysqlTable(
  "contact_imports",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    filename: varchar("filename", { length: 255 }).notNull(),
    fileKey: text("fileKey"), // S3 key of original file
    status: mysqlEnum("status", [
      "pending",
      "validating",
      "ready",
      "importing",
      "completed",
      "failed",
    ])
      .default("pending")
      .notNull(),
    totalRows: int("totalRows").default(0).notNull(),
    importedRows: int("importedRows").default(0).notNull(),
    skippedRows: int("skippedRows").default(0).notNull(),
    errorRows: int("errorRows").default(0).notNull(),
    /** Column→field mapping JSON: { "CSV Column": "systemField" | null } */
    fieldMapping: json("fieldMapping"),
    /** Post-import actions JSON: { tag, ownerUserId }. sequenceId/segmentId were removed from the input — see routers/imports.ts. */
    postImportActions: json("postImportActions"),
    ownerId: int("ownerId").notNull(), // user who triggered the import
    completedAt: timestamp("completedAt"),
    /** contacts | prospects (migration 0371, audit F32); null on older imports. */
    destination: varchar("destination", { length: 16 }),
    /** The mapping preset that read the file ("leadrocks"), if any (0371). */
    preset: varchar("preset", { length: 32 }),
    /** Companies this import created, for Undo (0371). */
    createdAccountIds: json("createdAccountIds"),
    /** Set when "Undo this import" removed what it made (0371). */
    undoneAt: timestamp("undoneAt"),
    undoneByUserId: int("undoneByUserId"),
    undoSummary: json("undoSummary"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_ci_ws").on(t.workspaceId),
    byOwner: index("ix_ci_owner").on(t.ownerId),
  }),
);
export type ContactImport = typeof contactImports.$inferSelect;

/**
 * An uploaded import file, kept under a token for a day (migration 0371,
 * audit F32/R86): validation and commit read it here instead of the browser
 * sending the whole file again. One pending file per person per workspace.
 */
export const importFiles = mysqlTable(
  "import_files",
  {
    id: int("id").autoincrement().primaryKey(),
    token: varchar("token", { length: 64 }).notNull(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(),
    filename: varchar("filename", { length: 255 }).notNull(),
    preset: varchar("preset", { length: 32 }),
    content: longtext("content").notNull(),
    byteSize: int("byteSize").default(0).notNull(),
    rowCount: int("rowCount").default(0).notNull(),
    /** The last validation's error rows ({rowIndex, reason}), for the full report. */
    lastErrorRows: json("lastErrorRows"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    expiresAt: timestamp("expiresAt").notNull(),
  },
  (t) => ({
    byToken: uniqueIndex("ux_import_files_token").on(t.token),
    byOwner: index("ix_import_files_owner").on(t.workspaceId, t.userId),
  }),
);

export const contactImportRows = mysqlTable(
  "contact_import_rows",
  {
    id: int("id").autoincrement().primaryKey(),
    importId: int("importId").notNull(),
    rowIndex: int("rowIndex").notNull(), // 1-based row number in original CSV
    rowData: json("rowData").notNull(), // raw CSV row as { columnName: value }
    mappedData: json("mappedData"), // after field mapping applied
    status: mysqlEnum("status", [
      "pending",
      "valid",
      "duplicate",
      "error",
      "imported",
      "skipped",
    ])
      .default("pending")
      .notNull(),
    errorReason: text("errorReason"),
    contactId: int("contactId"), // set after successful import
    /** Set INSTEAD of contactId when the import targeted the prospects backlog
     *  (migration 0144). Exactly one of the two is populated per row. */
    prospectId: int("prospectId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byImport: index("ix_cir_import").on(t.importId),
    byStatus: index("ix_cir_status").on(t.importId, t.status),
  }),
);
export type ContactImportRow = typeof contactImportRows.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Module 13 — Email Verification (VER-001..VER-005)
   ────────────────────────────────────────────────────────────────────────── */

/** Bulk verification jobs (maps to a Reoon bulk task) */
export const emailVerificationJobs = mysqlTable(
  "email_verification_jobs",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    reoonTaskId: varchar("reoonTaskId", { length: 64 }), // Reoon task_id
    status: mysqlEnum("status", [
      "pending",
      "running",
      "completed",
      "failed",
    ])
      .default("pending")
      .notNull(),
    totalEmails: int("totalEmails").default(0).notNull(),
    checkedEmails: int("checkedEmails").default(0).notNull(),
    progressPct: decimal("progressPct", { precision: 5, scale: 2 }).default("0"),
    triggeredByUserId: int("triggeredByUserId"),
    completedAt: timestamp("completedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_evj_ws").on(t.workspaceId),
  }),
);
export type EmailVerificationJob = typeof emailVerificationJobs.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Email Verification Snapshots (daily health trend)
   ────────────────────────────────────────────────────────────────────────── */
export const emailVerificationSnapshots = mysqlTable(
  "email_verification_snapshots",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    snapshotDate: date("snapshotDate").notNull(), // YYYY-MM-DD
    valid: int("valid").default(0).notNull(),
    acceptAll: int("acceptAll").default(0).notNull(),
    risky: int("risky").default(0).notNull(),
    invalid: int("invalid").default(0).notNull(),
    unknown: int("unknown").default(0).notNull(),
    total: int("total").default(0).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byWsDate: index("ix_evs_ws_date").on(t.workspaceId, t.snapshotDate),
  }),
);
export type EmailVerificationSnapshot = typeof emailVerificationSnapshots.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Audience Segments (rule-based contact filters)
   ────────────────────────────────────────────────────────────────────────── */
export const audienceSegments = mysqlTable(
  "audience_segments",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 200 }).notNull(),
    description: text("description"),
    matchType: varchar("matchType", { length: 10 }).default("all").notNull(),
    rules: json("rules").notNull(),
    /** Migration 0363 (audit P21, F42): the table the segment reads, "people" or "contacts"; the count below is of that table. */
    subject: varchar("subject", { length: 16 }).default("people").notNull(),
    /** The product it is for (owner, 2027-01-01); null for all of them. Migration 0491. */
    productId: int("productId"),
    /** When migration 0363 moved this segment from CRM contacts to People; null for one made on People. */
    movedToPeopleAt: timestamp("movedToPeopleAt"),
    contactCount: int("contactCount").default(0),
    lastEvaluatedAt: timestamp("lastEvaluatedAt"),
    createdByUserId: int("createdByUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_as_ws").on(t.workspaceId),
  }),
);
export type AudienceSegment = typeof audienceSegments.$inferSelect;

// ── Record lists (Apollo-style static saved-record lists) ───────────────────
// Unlike audienceSegments (dynamic, rule-based), these hold an explicit set of
// members you add/remove by hand. entityType groups them People vs Companies on
// the /v2/lists index; members live in record_list_members. Migration 0093.
export const recordLists = mysqlTable(
  "record_lists",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 200 }).notNull(),
    entityType: varchar("entity_type", { length: 16 }).default("people").notNull(), // people | companies
    description: text("description"),
    /** The product it is for (owner, 2027-01-01); null for all of them. Migration 0491. */
    productId: int("productId"),
    createdByUserId: int("created_by_user_id"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ byWs: index("ix_rl_ws").on(t.workspaceId) }),
);
export type RecordList = typeof recordLists.$inferSelect;

export const recordListMembers = mysqlTable(
  "record_list_members",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    listId: int("list_id").notNull(),
    recordType: varchar("record_type", { length: 16 }).notNull(), // prospect | contact | account
    recordId: int("record_id").notNull(),
    addedByUserId: int("added_by_user_id"),
    addedAt: timestamp("added_at").defaultNow().notNull(),
  },
  (t) => ({ byList: index("ix_rlm_list").on(t.listId), byWs: index("ix_rlm_ws").on(t.workspaceId) }),
);
export type RecordListMember = typeof recordListMembers.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   AI Research-to-Email Pipeline Jobs (MKT-014..MKT-017)
   ────────────────────────────────────────────────────────────────────────── */
export const aiPipelineJobs = mysqlTable(
  "ai_pipeline_jobs",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    contactId: int("contactId"),
    leadId: int("leadId"),
    status: mysqlEnum("status", ["queued", "running", "done", "failed"]).default("queued").notNull(),
    orgResearch: text("orgResearch"),
    contactResearch: text("contactResearch"),
    fitAnalysis: json("fitAnalysis"), // {fit_score, pain_points, recommended_products, objection_risks}
    draftsGenerated: int("draftsGenerated").default(0).notNull(),
    errorMessage: text("errorMessage"),
    triggeredByUserId: int("triggeredByUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    completedAt: timestamp("completedAt"),
  },
  (t) => ({
    byWs: index("ix_apj_ws").on(t.workspaceId, t.status),
    byContact: index("ix_apj_contact").on(t.contactId),
  }),
);
export type AiPipelineJob = typeof aiPipelineJobs.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Pipeline Health Alerts (CRMA-012)
   ────────────────────────────────────────────────────────────────────────── */
export const pipelineAlerts = mysqlTable(
  "pipeline_alerts",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    opportunityId: int("opportunityId").notNull(),
    alertType: mysqlEnum("alertType", [
      "no_activity",
      "closing_soon_regression",
      "amount_change",
      "no_champion",
      // A close date that has passed (migration 0300, audit R38).
      "past_close_date",
    ]).notNull(),
    details: json("details"), // {daysSinceActivity, closeDate, previousAmount, currentAmount, etc.}
    dismissedAt: timestamp("dismissedAt"),
    dismissedByUserId: int("dismissedByUserId"),
    /**
     * Migration 0400 (audit 2026-10-20, U25): alerts as a work queue. A
     * snoozed alert stays live but is off the queue until this instant; an
     * alert resolved because the deal had new activity is held until then
     * too, so it does not come straight back. NULL = not snoozed.
     */
    snoozedUntil: timestamp("snoozedUntil"),
    snoozedByUserId: int("snoozedByUserId"),
    /** Why it left the queue: dismissed | cleared | closed | activity. NULL while live. */
    resolvedReason: varchar("resolvedReason", { length: 16 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_pa_ws").on(t.workspaceId),
    byOpp: index("ix_pa_opp").on(t.opportunityId),
  }),
);
export type PipelineAlert = typeof pipelineAlerts.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   AI Account Briefs (CRMA-010)
   ────────────────────────────────────────────────────────────────────────── */
export const accountBriefs = mysqlTable(
  "account_briefs",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    accountId: int("accountId").notNull(),
    content: text("content").notNull(), // 300-word markdown narrative
    pdfUrl: text("pdfUrl"), // S3 URL after export
    generatedAt: timestamp("generatedAt").defaultNow().notNull(),
    generatedByUserId: int("generatedByUserId"),
  },
  (t) => ({
    byWs: index("ix_ab_ws").on(t.workspaceId),
    byAccount: index("ix_ab_account").on(t.accountId),
  }),
);
export type AccountBrief = typeof accountBriefs.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Sequence Execution — add enrollmentTrigger + dailyCap to sequences
   (new columns added via ALTER TABLE in migration)
   ────────────────────────────────────────────────────────────────────────── */
// Note: sequences table gets enrollmentTrigger and dailyCap via migration
// enrollmentTrigger: json — [{type: 'status_change'|'tag_applied'|'score_threshold', value: string}]
// dailyCap: int — max emails per day for this sequence (null = unlimited)

/* ──────────────────────────────────────────────────────────────────────────
   SMTP Delivery Config (Feature 44)
   ────────────────────────────────────────────────────────────────────────── */
export const smtpConfigs = mysqlTable(
  "smtp_configs",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull().unique(),
    host: varchar("host", { length: 255 }).notNull(),
    port: int("port").default(587).notNull(),
    secure: boolean("secure").default(false).notNull(), // true = TLS/465, false = STARTTLS
    username: varchar("username", { length: 255 }).notNull(),
    encryptedPassword: text("encryptedPassword").notNull(), // AES-256 encrypted
    fromName: varchar("fromName", { length: 120 }),
    fromEmail: varchar("fromEmail", { length: 255 }).notNull(),
    replyTo: varchar("replyTo", { length: 255 }),
    enabled: boolean("enabled").default(true).notNull(),
    lastTestedAt: timestamp("lastTestedAt"),
    lastTestStatus: varchar("lastTestStatus", { length: 16 }), // 'ok' | 'error'
    lastTestError: text("lastTestError"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_smtp_ws").on(t.workspaceId),
  }),
);
export type SmtpConfig = typeof smtpConfigs.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Segment → Sequence Auto-Enroll Rules (Feature 46)
   ────────────────────────────────────────────────────────────────────────── */
export const segmentSequenceRules = mysqlTable(
  "segment_sequence_rules",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    segmentId: int("segmentId").notNull(),
    sequenceId: int("sequenceId").notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    lastRunAt: timestamp("lastRunAt"),
    enrolledCount: int("enrolledCount").default(0).notNull(),
    /** Migration 0212 (audit 2026-10-20, P2): what the last run matched, enrolled and skipped, and why. */
    lastRunSummary: json("lastRunSummary"),
    /** Migration 0363 (audit P21): why the rule is off when no person turned it off ("moved_to_people"); cleared when turned on. */
    offReason: varchar("offReason", { length: 32 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_ssr_ws").on(t.workspaceId),
    bySegment: index("ix_ssr_seg").on(t.segmentId),
    bySequence: index("ix_ssr_seq").on(t.sequenceId),
    uniq: index("ix_ssr_uniq").on(t.workspaceId, t.segmentId, t.sequenceId),
  }),
);
export type SegmentSequenceRule = typeof segmentSequenceRules.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Email Tracking Events (Feature 47)
   ────────────────────────────────────────────────────────────────────────── */
export const emailTrackingEvents = mysqlTable(
  "email_tracking_events",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    /**
     * Nullable since migration 0165: ARE campaign mail has no draft, and its
     * opens previously produced no event row at all — so the one table that
     * could have shown WHO fetched a pixel covered only half the sends.
     */
    draftId: int("draftId"),
    /** The ARE send this event belongs to, when it is not a draft (0165). */
    executionQueueId: int("executionQueueId"),
    type: mysqlEnum("type", ["open", "click"]).notNull(),
    url: varchar("url", { length: 2048 }), // for click events
    userAgent: varchar("userAgent", { length: 512 }),
    ip: varchar("ip", { length: 64 }),
    /**
     * Migration 0165 — was this fetch a machine rather than a person?
     *
     * A pixel measures image fetches, and most are Apple Mail Privacy
     * Protection, mail-security scanners, or link previewers, all firing
     * within seconds of the send. The raw event is still stored either way;
     * this flag is what keeps them out of the open counters.
     * @shared/openTracking owns the rule.
     */
    isMachine: boolean("isMachine").default(false).notNull(),
    /** Slug naming why it was classified a machine — the call is auditable. */
    machineReason: varchar("machineReason", { length: 32 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byDraft: index("ix_ete_draft").on(t.draftId),
    byWs: index("ix_ete_ws").on(t.workspaceId),
    byExec: index("ix_ete_exec").on(t.executionQueueId),
  }),
);
export type EmailTrackingEvent = typeof emailTrackingEvents.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Email Suppressions — unsubscribes, bounces, spam complaints (Feature 51)
   ────────────────────────────────────────────────────────────────────────── */
export const emailSuppressions = mysqlTable(
  "email_suppressions",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    email: varchar("email", { length: 320 }).notNull(),
    reason: mysqlEnum("reason", ["unsubscribe", "bounce", "spam_complaint", "manual"]).notNull(),
    /**
     * HOW the unsubscribe arrived (migration 0165):
     *   link_confirmed   the recipient clicked through and confirmed
     *   one_click_header their mail client's native Unsubscribe (RFC 8058)
     *   reply            asked in a reply, classified by the reply agent
     *   webhook | manual | import
     *
     * Recorded because the accuracy of this list depends on being able to
     * tell a deliberate opt-out from a mail scanner following a link — which
     * is precisely what a bare GET endpoint could not do.
     */
    source: varchar("source", { length: 32 }),
    draftId: int("draftId"), // the draft that triggered the suppression (if applicable)
    contactId: int("contactId"), // linked contact (if found)
    /**
     * The People row this opt-out is about, where it is known (migration 0341,
     * audit 2026-10-20 F7). Suppression was keyed only by address, so a
     * person who unsubscribed became mailable again at a new address (a
     * merge, an edit, enrichment). Checked beside the address by
     * services/suppression. Never set for a bounce: a bounce is about the
     * address, not the person.
     */
    prospectId: int("prospectId"),
    notes: text("notes"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_sup_ws").on(t.workspaceId),
    byEmail: index("ix_sup_email").on(t.email),
    uniq: index("ix_sup_uniq").on(t.workspaceId, t.email, t.reason),
    byPerson: index("ix_sup_person").on(t.workspaceId, t.prospectId),
  }),
);
export type EmailSuppression = typeof emailSuppressions.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Sending Accounts — multi-provider email sending infrastructure (Feature 64)
   Supports: outlook_oauth, amazon_ses, generic_smtp
   ────────────────────────────────────────────────────────────────────────── */
export const sendingAccounts = mysqlTable(
  "sending_accounts",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    provider: mysqlEnum("provider", [
      "outlook_oauth",
      "amazon_ses",
      "generic_smtp",
      "google_oauth",
      /**
       * SendGrid Web API v3 (Migration 0140). SEND-ONLY: an API key has no
       * inbox behind it, so replies come back to `replyTo` and are only visible
       * if that address is a mailbox connected separately. See SendGridAdapter.
       */
      "sendgrid",
    ]).notNull(),
    fromEmail: varchar("fromEmail", { length: 320 }).notNull(),
    fromName: varchar("fromName", { length: 120 }),
    replyTo: varchar("replyTo", { length: 320 }),
    /* OAuth fields */
    oauthAccessToken: text("oauthAccessToken"),
    oauthRefreshToken: text("oauthRefreshToken"),
    oauthTokenExpiry: timestamp("oauthTokenExpiry"),
    oauthScope: text("oauthScope"),
    /* SMTP fields */
    smtpHost: varchar("smtpHost", { length: 255 }),
    smtpPort: int("smtpPort").default(587),
    smtpSecure: boolean("smtpSecure").default(false),
    smtpUsername: varchar("smtpUsername", { length: 255 }),
    smtpPassword: text("smtpPassword"),
    sesRegion: varchar("sesRegion", { length: 32 }),
    /**
     * SendGrid API key, ENCRYPTED with _core/crypto (Migration 0140) — the same
     * BYOK pattern as the Apollo, Reoon and xAI keys. Note `smtpPassword` above
     * is plaintext; that is pre-existing and not the precedent to copy.
     */
    sendgridApiKeyEnc: text("sendgridApiKeyEnc"),
    /* IMAP fields (for reading inbox: Mailpool own SMTP/IMAP, generic IMAP) */
    imapHost: varchar("imapHost", { length: 255 }),
    imapPort: int("imapPort").default(993),
    imapSecure: boolean("imapSecure").default(true),
    imapUsername: varchar("imapUsername", { length: 255 }),
    imapPassword: text("imapPassword"), // AES-256-GCM encrypted
    /* Limits */
    dailySendLimit: int("dailySendLimit").default(500).notNull(),
    warmupStatus: mysqlEnum("warmupStatus", [
      "not_started",
      "in_progress",
      "complete",
    ]).default("not_started").notNull(),
    /* ── Warmup engine (migration 0121) — real ramped peer-to-peer sends ── */
    warmupStartedAt: timestamp("warmupStartedAt"), // stamped when the engine first picks the account up
    warmupSentToday: int("warmupSentToday").default(0).notNull(),
    warmupTodayDate: varchar("warmupTodayDate", { length: 10 }), // YYYY-MM-DD the counter belongs to (UTC)
    warmupTotalSent: int("warmupTotalSent").default(0).notNull(),
    warmupLastSentAt: timestamp("warmupLastSentAt"),
    /* ── Mailbox setup flow (migration 0118, Settings → Mailboxes) ── */
    isDefault: boolean("isDefault").default(false).notNull(),
    aliases: json("aliases"), // string[] of alternate send-as addresses
    hourlySendLimit: int("hourlySendLimit").default(6).notNull(),
    delaySeconds: int("delaySeconds").default(600).notNull(),
    signature: text("signature"),
    signatureCompleted: boolean("signatureCompleted").default(false).notNull(),
    sendingLimitsCompleted: boolean("sendingLimitsCompleted").default(false).notNull(),
    optOutCompleted: boolean("optOutCompleted").default(false).notNull(),
    optOutEnabled: boolean("optOutEnabled").default(false).notNull(),
    optOutMessage: text("optOutMessage"),
    forwardingEmail: varchar("forwardingEmail", { length: 320 }),
    /* Health */
    bounceRate: varchar("bounceRate", { length: 10 }).default("0").notNull(),
    spamRate: varchar("spamRate", { length: 10 }).default("0").notNull(),
    reputationTier: mysqlEnum("reputationTier", [
      "excellent",
      "good",
      "fair",
      "poor",
    ]).default("excellent").notNull(),
    connectionStatus: mysqlEnum("connectionStatus", [
      "connected",
      "error",
      "untested",
    ]).default("untested").notNull(),
    lastTestedAt: timestamp("lastTestedAt"),
    lastTestError: text("lastTestError"),
    enabled: boolean("enabled").default(true).notNull(),
    /** When set, this row bridges to a Unipile-managed account (Migration 0057). */
    unipileAccountId: varchar("unipileAccountId", { length: 64 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_sa_ws").on(t.workspaceId),
    byWsEmail: index("ix_sa_ws_email").on(t.workspaceId, t.fromEmail),
  }),
);
export type SendingAccount = typeof sendingAccounts.$inferSelect;

export const sendingAccountDailyStats = mysqlTable(
  "sending_account_daily_stats",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    accountId: int("accountId").notNull(),
    date: varchar("date", { length: 10 }).notNull(),
    sentCount: int("sentCount").default(0).notNull(),
    bounceCount: int("bounceCount").default(0).notNull(),
    spamCount: int("spamCount").default(0).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byAccount: index("ix_sads_acc").on(t.accountId),
    byDate: index("ix_sads_date").on(t.accountId, t.date),
  }),
);
export type SendingAccountDailyStat = typeof sendingAccountDailyStats.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Sender Pools — named groups of sending accounts with rotation strategy
   ────────────────────────────────────────────────────────────────────────── */
export const senderPools = mysqlTable(
  "sender_pools",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    description: text("description"),
    rotationStrategy: mysqlEnum("rotationStrategy", [
      "round_robin",
      "weighted",
      "random",
    ]).default("round_robin").notNull(),
    lastUsedIndex: int("lastUsedIndex").default(0).notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_sp_ws").on(t.workspaceId),
  }),
);
export type SenderPool = typeof senderPools.$inferSelect;

export const senderPoolMembers = mysqlTable(
  "sender_pool_members",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    poolId: int("poolId").notNull(),
    accountId: int("accountId").notNull(),
    weight: int("weight").default(10).notNull(),
    position: int("position").default(0).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byPool: index("ix_spm_pool").on(t.poolId),
    byAccount: index("ix_spm_acc").on(t.accountId),
    uniq: index("ix_spm_uniq").on(t.poolId, t.accountId),
  }),
);
export type SenderPoolMember = typeof senderPoolMembers.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Rep Mailbox & Calendar (Feature 73)
   ────────────────────────────────────────────────────────────────────────── */

export const emailReplies = mysqlTable(
  "email_replies",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    draftId: int("draftId"),
    sendingAccountId: int("sendingAccountId").notNull(),
    userId: int("userId"),
    fromEmail: varchar("fromEmail", { length: 320 }).notNull(),
    fromName: varchar("fromName", { length: 200 }),
    subject: varchar("subject", { length: 500 }),
    bodyText: text("bodyText"),
    bodyHtml: text("bodyHtml"),
    messageId: varchar("messageId", { length: 500 }),
    inReplyTo: varchar("inReplyTo", { length: 500 }),
    contactId: int("contactId"),
    leadId: int("leadId"),
    accountId: int("accountId"),
    /* Campaign linkage (migration 0174). The poller always MATCHED inbound
       mail to the ARE prospect queue, but only used the match transiently for
       processSignal — nothing persisted it, so a campaign reply's stored row
       looked identical to private mail and no surface could show it. These
       three make the match durable; see services/replyScope.ts. */
    prospectId: int("prospectId"),
    prospectQueueId: int("prospectQueueId"),
    campaignId: int("campaignId"),
    // The email_log row it answers, when one of us sent that one by hand from a
    // mailbox the workspace shares (migration 0486; services/replyScope.ts).
    answersLogId: int("answersLogId"),
    imapUid: bigint("imapUid", { mode: "number" }),
    gmailMessageId: varchar("gmailMessageId", { length: 200 }),
    receivedAt: timestamp("receivedAt").notNull(),
    readAt: timestamp("readAt"),
    // ── AI reply classification + autonomous handling (Migration 0101) ──
    // replyClass = the 8-class taxonomy from the email-activity spec.
    replyClass: varchar("replyClass", { length: 48 }), // willing_to_meet|follow_up_question|person_referral|out_of_office|already_left_company_or_not_right_person|not_interested|unsubscribe|none_of_the_above
    sentiment: varchar("sentiment", { length: 16 }),   // positive|neutral|negative|objection
    classConfidence: int("classConfidence"),
    classReasoning: text("classReasoning"),
    suggestedReply: text("suggestedReply"),            // AI-drafted reply body (approval mode)
    classifiedAt: timestamp("classifiedAt"),
    /* OOO snooze linkage (migration 0181). The poller pauses enrollments the
       moment ANY reply lands, long before anything knows it was a robot, so
       the classifier needs an exact, id-based record of what THIS reply
       stopped — re-deriving the person later would also catch a rep's own
       pause and a contact-merge rewrite (routers/dataHealth.ts). */
    pausedEnrollmentIds: json("pausedEnrollmentIds"), // enrollment ids THIS reply paused (written by inboundReplyPoller step 5)
    oooReturnsAt: timestamp("oooReturnsAt"),          // return date the auto-reply stated, when it stated one
    autoActionTaken: varchar("autoActionTaken", { length: 48 }), // meeting_proposed|task_created|suppressed|ooo_noted|ooo_snoozed|marked|none
    meetingId: int("meetingId"),                       // link to the meetings row a positive reply created
    handledAt: timestamp("handledAt"),
    handledBy: varchar("handledBy", { length: 16 }),   // ai|user
    // A booking-link auto-reply held for the send window (Migration 0191).
    bookingLinkPendingAt: timestamp("bookingLinkPendingAt"),
    // The email's own id, hashed (migration 0478). Its unique index refuses the
    // second of two announcements of one email that arrive in the same instant.
    emailKey: varchar("emailKey", { length: 64 }),
    // A second copy stored before that existed: the id of the row that stands
    // for both (0479). Lists and counts leave it out (services/replyScope.ts).
    copyOf: int("copyOf"),
    // It says that its sender no longer works there (migration 0498;
    // services/leaverNotices.ts). Null: not looked at.
    saysLeft: boolean("saysLeft"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byKey: uniqueIndex("ux_er_email_key").on(t.workspaceId, t.emailKey),
    byWs: index("ix_er_ws").on(t.workspaceId),
    byAccount: index("ix_er_account").on(t.sendingAccountId),
    // What the reply scan has recorded of a mailbox already (migration 0481).
    byAccountUid: index("ix_er_account_uid").on(t.sendingAccountId, t.imapUid),
    byDraft: index("ix_er_draft").on(t.draftId),
    byMsgId: index("ix_er_msgid").on(t.messageId),
    byCampaign: index("ix_er_campaign").on(t.campaignId),
    // The reply that booked a meeting (migration 0218).
    byMeeting: index("ix_er_ws_meeting").on(t.workspaceId, t.meetingId),
    // One person's calendar answers, asked on every read of the proposals (migration 0465).
    byFrom: index("ix_er_ws_from").on(t.workspaceId, t.fromEmail),
    // A workspace's recent mail, newest first (migration 0477): the Inbox's "Waiting on you".
    byReceived: index("ix_er_ws_received").on(t.workspaceId, t.receivedAt),
    // How many replies were sorted today, asked by the conversation autopilot (migration 0480).
    byClassified: index("ix_er_ws_classified").on(t.workspaceId, t.classifiedAt),
    // When a company, and one of its people, last wrote: on every company page (migration 0482).
    byCompany: index("ix_er_ws_company").on(t.workspaceId, t.accountId, t.receivedAt),
    byContact: index("ix_er_ws_contact").on(t.workspaceId, t.contactId, t.receivedAt),
    // Counts of what answers an email and what answers nothing, from the index alone (migration 0482).
    byAnswered: index("ix_er_ws_answered").on(t.workspaceId, t.draftId, t.campaignId, t.receivedAt, t.replyClass, t.copyOf),
    // The same for what the Replies list shows, answers to hand-written emails included (migration 0486).
    byListed: index("ix_er_ws_listed").on(t.workspaceId, t.draftId, t.campaignId, t.answersLogId, t.receivedAt, t.replyClass, t.copyOf),
    // Beside byDraft and byCampaign: the Replies list joins what the three give (migration 0487).
    byAnswers: index("ix_er_answers").on(t.answersLogId),
  }),
);
export type EmailReply = typeof emailReplies.$inferSelect;

export const calendarAccounts = mysqlTable(
  "calendar_accounts",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(),
    provider: mysqlEnum("provider", [
      "outlook_oauth",
      "outlook_caldav",
      "apple_caldav",
      "generic_caldav",
    ]).notNull(),
    label: varchar("label", { length: 120 }),
    email: varchar("email", { length: 320 }),
    oauthAccessToken: text("oauthAccessToken"),
    oauthRefreshToken: text("oauthRefreshToken"),
    oauthTokenExpiry: timestamp("oauthTokenExpiry"),
    oauthScope: text("oauthScope"),
    caldavUrl: varchar("caldavUrl", { length: 500 }),
    caldavUsername: varchar("caldavUsername", { length: 320 }),
    caldavPassword: text("caldavPassword"),
    calendarId: varchar("calendarId", { length: 500 }),
    syncEnabled: boolean("syncEnabled").default(true).notNull(),
    lastSyncAt: timestamp("lastSyncAt"),
    lastSyncError: text("lastSyncError"),
    /** When set, this row bridges to a Unipile-managed account (Migration 0057). */
    unipileAccountId: varchar("unipileAccountId", { length: 64 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byUser: index("ix_ca_user").on(t.workspaceId, t.userId),
  }),
);
export type CalendarAccount = typeof calendarAccounts.$inferSelect;

export const calendarEvents = mysqlTable(
  "calendar_events",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(),
    calendarAccountId: int("calendarAccountId").notNull(),
    externalId: varchar("externalId", { length: 500 }).notNull(),
    title: varchar("title", { length: 500 }).notNull(),
    description: text("description"),
    location: varchar("location", { length: 500 }),
    meetingUrl: varchar("meetingUrl", { length: 1000 }),
    startAt: timestamp("startAt").notNull(),
    endAt: timestamp("endAt").notNull(),
    allDay: boolean("allDay").default(false).notNull(),
    attendees: json("attendees"),
    relatedType: varchar("relatedType", { length: 30 }),
    relatedId: int("relatedId"),
    activityId: int("activityId"),
    aiSummary: text("aiSummary"),
    aiSummarizedAt: timestamp("aiSummarizedAt"),
    syncedAt: timestamp("syncedAt").defaultNow().notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byUser: index("ix_ce_user").on(t.workspaceId, t.userId),
    byAccount: index("ix_ce_account").on(t.calendarAccountId),
    byExtId: index("ix_ce_extid").on(t.calendarAccountId, t.externalId),
    byRange: index("ix_ce_range").on(t.workspaceId, t.userId, t.startAt, t.endAt),
  }),
);
export type CalendarEvent = typeof calendarEvents.$inferSelect;

// ─── Unipile Multichannel Tables ─────────────────────────────────────────────

export const unipileAccounts = mysqlTable(
  "unipile_accounts",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(),
    unipileAccountId: varchar("unipileAccountId", { length: 200 }).notNull(),
    provider: varchar("provider", { length: 30 }).notNull(),
    displayName: varchar("displayName", { length: 200 }),
    profilePicture: varchar("profilePicture", { length: 1000 }),
    status: varchar("status", { length: 30 }).default("CONNECTING").notNull(),
    connectedAt: timestamp("connectedAt"),
    lastSyncAt: timestamp("lastSyncAt"),
    metadata: json("metadata"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byUser: index("ix_ua_user").on(t.workspaceId, t.userId),
    byUnipileId: index("ix_ua_unipile_id").on(t.unipileAccountId),
  }),
);
export type UnipileAccount = typeof unipileAccounts.$inferSelect;

export const unipileMessages = mysqlTable(
  "unipile_messages",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    unipileAccountId: varchar("unipileAccountId", { length: 200 }).notNull(),
    provider: varchar("provider", { length: 30 }).notNull(),
    chatId: varchar("chatId", { length: 500 }).notNull(),
    messageId: varchar("messageId", { length: 500 }).notNull(),
    direction: varchar("direction", { length: 10 }).notNull(),
    senderName: varchar("senderName", { length: 200 }),
    senderProviderId: varchar("senderProviderId", { length: 500 }),
    recipientName: varchar("recipientName", { length: 200 }),
    recipientProviderId: varchar("recipientProviderId", { length: 500 }),
    text: text("text"),
    attachmentUrl: varchar("attachmentUrl", { length: 1000 }),
    linkedContactId: int("linkedContactId"),
    linkedLeadId: int("linkedLeadId"),
    linkedOpportunityId: int("linkedOpportunityId"),
    activityId: int("activityId"),
    readAt: timestamp("readAt"),
    // Inbound social-reply AI classification (Migration 0106) — mirrors
    // email_replies so the Conversation Autopilot handles social replies too.
    replyClass: varchar("replyClass", { length: 48 }),
    sentiment: varchar("sentiment", { length: 16 }),
    classConfidence: int("classConfidence"),
    classReasoning: text("classReasoning"),
    classifiedAt: timestamp("classifiedAt"),
    autoActionTaken: varchar("autoActionTaken", { length: 48 }),
    meetingId: int("meetingId"),
    handledAt: timestamp("handledAt"),
    // A booking-link DM held for the send window (Migration 0191).
    bookingLinkPendingAt: timestamp("bookingLinkPendingAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byAccount: index("ix_um_account").on(t.workspaceId, t.unipileAccountId),
    byChat: index("ix_um_chat").on(t.chatId),
    byContact: index("ix_um_contact").on(t.linkedContactId),
    byLead: index("ix_um_lead").on(t.linkedLeadId),
    byMsgId: index("ix_um_msgid").on(t.messageId),
  }),
);
export type UnipileMessage = typeof unipileMessages.$inferSelect;

export const unipileInvites = mysqlTable(
  "unipile_invites",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(),
    unipileAccountId: varchar("unipileAccountId", { length: 200 }).notNull(),
    recipientProviderId: varchar("recipientProviderId", { length: 500 }).notNull(),
    recipientName: varchar("recipientName", { length: 200 }),
    message: text("message"),
    status: varchar("status", { length: 20 }).default("pending").notNull(),
    linkedContactId: int("linkedContactId"),
    linkedLeadId: int("linkedLeadId"),
    activityId: int("activityId"),
    sentAt: timestamp("sentAt").defaultNow().notNull(),
    acceptedAt: timestamp("acceptedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byUser: index("ix_ui_user").on(t.workspaceId, t.userId),
    byAccount: index("ix_ui_account").on(t.unipileAccountId),
    byContact: index("ix_ui_contact").on(t.linkedContactId),
  }),
);
export type UnipileInvite = typeof unipileInvites.$inferSelect;

/**
 * unipile_emails_cache — Webhook-fed local cache of email events.
 *
 * Populated by POST /api/unipile/mail-webhook on mail_received / mail_sent /
 * mail_moved. The UnipileMailAdapter falls back to this table when Unipile's
 * /emails endpoint returns 0 items (the "sync hasn't indexed history" failure
 * mode). Once /emails comes online for an account, this cache continues to
 * serve as a write-through layer for real-time updates without polling.
 *
 * Note: this is NOT a full historical archive — only emails that arrived
 * after the webhook was registered. Historical mail requires Unipile's
 * server-side sync to complete.
 */
export const unipileEmailsCache = mysqlTable(
  "unipile_emails_cache",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    unipileAccountId: varchar("unipileAccountId", { length: 200 }).notNull(),
    emailId: varchar("emailId", { length: 200 }).notNull(),
    threadId: varchar("threadId", { length: 200 }),
    providerMessageId: varchar("providerMessageId", { length: 500 }),
    subject: text("subject"),
    fromName: varchar("fromName", { length: 320 }),
    fromEmail: varchar("fromEmail", { length: 320 }),
    toJson: json("toJson"),
    ccJson: json("ccJson"),
    bccJson: json("bccJson"),
    replyToJson: json("replyToJson"),
    bodyHtml: text("bodyHtml"),
    bodyPlain: text("bodyPlain"),
    attachmentsJson: json("attachmentsJson"),
    foldersJson: json("foldersJson"),
    role: varchar("role", { length: 40 }),
    hasAttachments: boolean("hasAttachments").default(false).notNull(),
    readDate: timestamp("readDate"),
    inReplyToId: varchar("inReplyToId", { length: 200 }),
    emailDate: timestamp("emailDate"),
    origin: varchar("origin", { length: 20 }),
    trackingId: varchar("trackingId", { length: 200 }),
    lastEvent: varchar("lastEvent", { length: 30 }),
    rawJson: json("rawJson"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    uqEmailId: uniqueIndex("uq_uec_emailid").on(t.emailId),
    byAccountDate: index("ix_uec_account_date").on(
      t.workspaceId,
      t.unipileAccountId,
      t.emailDate,
    ),
    byThread: index("ix_uec_thread").on(t.threadId),
    // When a mailbox last sent something, asked every few minutes (migration 0480).
    byAccountRole: index("ix_uec_account_role_date").on(t.workspaceId, t.unipileAccountId, t.role, t.emailDate),
    // What a mailbox sent, though it was moved to another folder since (migration 0488).
    byAccountEvent: index("ix_uec_account_event_date").on(t.workspaceId, t.unipileAccountId, t.lastEvent, t.emailDate),
    byMessageId: index("ix_uec_msgid").on(t.workspaceId, t.providerMessageId),
  }),
);
export type UnipileEmailCache = typeof unipileEmailsCache.$inferSelect;
export type InsertUnipileEmailCache = typeof unipileEmailsCache.$inferInsert;

/* ──────────────────────────────────────────────────────────────────────────
   Member Permissions
   ────────────────────────────────────────────────────────────────────────── */

export const memberPermissions = mysqlTable(
  "member_permissions",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(),
    feature: varchar("feature", { length: 80 }).notNull(),
    granted: boolean("granted").default(true).notNull(),
    grantedBy: int("grantedBy"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    uniq: uniqueIndex("ix_mp_uniq").on(t.workspaceId, t.userId, t.feature),
    byUser: index("ix_mp_user").on(t.workspaceId, t.userId),
  }),
);
export type MemberPermission = typeof memberPermissions.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Proposals
   ────────────────────────────────────────────────────────────────────────── */

export const proposals = mysqlTable(
  "proposals",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    createdBy: int("createdBy").notNull(),
    // Client info
    title: varchar("title", { length: 255 }).notNull(),
    clientName: varchar("clientName", { length: 255 }).notNull(),
    clientEmail: varchar("clientEmail", { length: 320 }),
    clientWebsite: varchar("clientWebsite", { length: 512 }),
    orgAbbr: varchar("orgAbbr", { length: 32 }),
    // Linked CRM records (optional)
    contactId: int("contactId"),
    accountId: int("accountId"),
    // Project details
    projectType: varchar("projectType", { length: 120 }),
    rfpDeadline: timestamp("rfpDeadline"),
    completionDate: timestamp("completionDate"),
    budget: decimal("budget", { precision: 14, scale: 2 }),
    description: text("description"),
    requirements: json("requirements").$type<string[]>().default([]),
    // Status workflow
    status: mysqlEnum("status", [
      "draft",
      "sent",
      "under_review",
      "accepted",
      "not_accepted",
      "revision_requested",
    ])
      .default("draft")
      .notNull(),
    // Sharing
    shareToken: varchar("shareToken", { length: 128 }).unique(),
    sentAt: timestamp("sentAt"),
    emailOpenedAt: timestamp("emailOpenedAt"),
    emailClickedAt: timestamp("emailClickedAt"),
    acceptedAt: timestamp("acceptedAt"),
    /**
     * Migration 0401 (audit 2026-10-20, F48): the e-signature record of a
     * portal acceptance — the name typed, the email given and the address the
     * accepting request came from; acceptedAt is its time. NULL for a
     * proposal a team member marked accepted, or one accepted before this.
     */
    acceptedSignerName: varchar("acceptedSignerName", { length: 200 }),
    acceptedSignerEmail: varchar("acceptedSignerEmail", { length: 320 }),
    acceptedIp: varchar("acceptedIp", { length: 64 }),
    /** Portal views (0401, F48): when, and how many visits. Nothing about who. */
    portalFirstViewedAt: timestamp("portalFirstViewedAt"),
    portalLastViewedAt: timestamp("portalLastViewedAt"),
    portalViewCount: int("portalViewCount").default(0).notNull(),
    expiresAt: timestamp("expiresAt"),
    /** When true, the email-open auto-extend logic is skipped for this proposal */
    skipAutoExtend: boolean("skipAutoExtend").default(false).notNull(),
    // Pipeline integration
    linkedOpportunityId: int("linkedOpportunityId"),  // fk to opportunities
    /**
     * Migration 0449 (proposals step 1, 2026-12-08): the brief the drafter
     * works from. winThemes: the two or three reasons we win, one per line.
     * aiInstructions: this proposal's own instructions for the drafter, read
     * before everything else.
     */
    winThemes: text("winThemes"),
    aiInstructions: text("aiInstructions"),
    /**
     * Migration 0450 (proposal templates): the template it was made from, and
     * its own list of sections, copied from the template and editable after.
     * NULL sectionPlan = the default eight (shared/proposalSections.ts).
     */
    templateId: int("templateId"),
    sectionPlan: json("sectionPlan").$type<unknown[] | null>(),
    /**
     * Migration 0451 (proposals step 2): the client's brief or RFP as text,
     * the last check of the draft against the requirements, and the state
     * of a "Build it for me" run (services/proposalBrief.ts).
     */
    briefText: mediumtext("briefText"),
    requirementCheck: json("requirementCheck").$type<unknown>(),
    buildState: json("buildState").$type<unknown>(),
    /**
     * Migration 0455 (MissionForge review P5/P6): the last review by each
     * buyer, keyed by lens (services/proposalReview.ts), and why it was won
     * or lost (shared/proposalOutcome.ts) with a note; a portal decline's
     * reason lands in the note.
     */
    reviews: json("reviews").$type<unknown>(),
    outcomeReason: varchar("outcomeReason", { length: 24 }),
    outcomeNote: text("outcomeNote"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWorkspace: index("ix_prop_ws").on(t.workspaceId),
    byCreator: index("ix_prop_creator").on(t.workspaceId, t.createdBy),
    byToken: uniqueIndex("ix_prop_token").on(t.shareToken),
  }),
);
export type Proposal = typeof proposals.$inferSelect;
export type InsertProposal = typeof proposals.$inferInsert;

export const proposalSections = mysqlTable(
  "proposal_sections",
  {
    id: int("id").autoincrement().primaryKey(),
    proposalId: int("proposalId").notNull(),
    sectionKey: varchar("sectionKey", { length: 64 }).notNull(),
    content: text("content").default("").notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    uniq: uniqueIndex("ix_ps_uniq").on(t.proposalId, t.sectionKey),
    byProposal: index("ix_ps_proposal").on(t.proposalId),
  }),
);
export type ProposalSection = typeof proposalSections.$inferSelect;

export const proposalMilestones = mysqlTable(
  "proposal_milestones",
  {
    id: int("id").autoincrement().primaryKey(),
    proposalId: int("proposalId").notNull(),
    name: varchar("name", { length: 255 }).notNull(),
    milestoneDate: timestamp("milestoneDate"),
    description: text("description"),
    // Migration 0450 renamed "lsi_media" (one tenant's name) to "our_team".
    owner: mysqlEnum("owner", ["our_team", "client", "both"]).default("our_team").notNull(),
    sortOrder: int("sortOrder").default(0).notNull(),
  },
  (t) => ({
    byProposal: index("ix_pm_proposal").on(t.proposalId),
  }),
);
export type ProposalMilestone = typeof proposalMilestones.$inferSelect;

export const proposalFeedback = mysqlTable(
  "proposal_feedback",
  {
    id: int("id").autoincrement().primaryKey(),
    proposalId: int("proposalId").notNull(),
    authorName: varchar("authorName", { length: 255 }).notNull(),
    authorEmail: varchar("authorEmail", { length: 320 }),
    message: text("message").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byProposal: index("ix_pf_proposal").on(t.proposalId),
  }),
);
export type ProposalFeedback = typeof proposalFeedback.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Proposal Revisions (version history)
   ────────────────────────────────────────────────────────────────────────── */
export const proposalRevisions = mysqlTable(
  "proposal_revisions",
  {
    id: int("id").autoincrement().primaryKey(),
    proposalId: int("proposalId").notNull(),
    sectionKey: varchar("sectionKey", { length: 64 }).notNull(),
    content: text("content").notNull(),
    savedByUserId: int("savedByUserId"),
    savedByName: varchar("savedByName", { length: 120 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byProposal: index("ix_pr_proposal").on(t.proposalId),
    bySection: index("ix_pr_section").on(t.proposalId, t.sectionKey),
  }),
);
export type ProposalRevision = typeof proposalRevisions.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Proposal Score History (daily engagement score snapshots)
   ────────────────────────────────────────────────────────────────────────── */
export const proposalScoreHistory = mysqlTable(
  "proposal_score_history",
  {
    id: int("id").autoincrement().primaryKey(),
    proposalId: int("proposalId").notNull(),
    score: int("score").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byProposal: index("ix_psh_proposal").on(t.proposalId),
    byProposalDate: index("ix_psh_proposal_date").on(t.proposalId, t.createdAt),
  }),
);
export type ProposalScoreHistory = typeof proposalScoreHistory.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Proposal library (Migration 0449, proposals step 1, 2026-12-08): what the
   proposal drafter may draw on, per workspace. kind:
     case_study   — client, challenge and result (title = the headline)
     service      — what we sell, in the client's terms
     team         — a person's role and experience (title = name)
     instructions — the workspace's standing instructions for the drafter
                    (one row; body is the text)
   Modelled on MissionForge's Library (server/proposals.js), commercial terms.
   ────────────────────────────────────────────────────────────────────────── */
export const proposalLibrary = mysqlTable(
  "proposal_library",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    kind: varchar("kind", { length: 24 }).notNull(),
    title: varchar("title", { length: 255 }).notNull(),
    /** The client a case study is about, or a team member's role. */
    subtitle: varchar("subtitle", { length: 255 }),
    body: text("body"),
    /** A case study's measurable result, one line. */
    outcome: text("outcome"),
    /** Words that say when this entry is relevant: industry, service, size. */
    tags: varchar("tags", { length: 500 }),
    sortOrder: int("sortOrder").default(0).notNull(),
    createdBy: int("createdBy"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWorkspaceKind: index("ix_plib_ws_kind").on(t.workspaceId, t.kind),
  }),
);
export type ProposalLibraryItem = typeof proposalLibrary.$inferSelect;

/* Proposal templates (Migration 0450): a named list of sections, each with
   its label, the drafter's instruction, a target length and what it reads
   (shared/proposalSections.ts ProposalSectionDef). */
export const proposalTemplates = mysqlTable(
  "proposal_templates",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 160 }).notNull(),
    description: text("description"),
    sections: json("sections").$type<unknown[]>().notNull(),
    createdBy: int("createdBy"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWorkspace: index("ix_ptpl_ws").on(t.workspaceId),
  }),
);
export type ProposalTemplate = typeof proposalTemplates.$inferSelect;

/* Agreements (migration 0456, MissionForge review section 4): an NDA or
   contract on a company or deal. status: draft → sent (a signing link,
   shareToken) → signed, or cancelled; a signed one with an endDate becomes
   expired after it. The signer's typed name, email and address are kept
   when they sign on the link (services/agreements.ts). */
export const agreements = mysqlTable(
  "agreements",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    accountId: int("accountId"),
    opportunityId: int("opportunityId"),
    kind: varchar("kind", { length: 16 }).default("nda").notNull(),
    title: varchar("title", { length: 200 }).notNull(),
    status: varchar("status", { length: 16 }).default("draft").notNull(),
    /** The text the signer agrees to, plain text. */
    body: mediumtext("body"),
    /** Or a link to the document, when the text lives elsewhere. */
    documentUrl: varchar("documentUrl", { length: 1000 }),
    signerName: varchar("signerName", { length: 200 }),
    signerEmail: varchar("signerEmail", { length: 320 }),
    shareToken: varchar("shareToken", { length: 64 }),
    sentAt: timestamp("sentAt"),
    signedAt: timestamp("signedAt"),
    signedName: varchar("signedName", { length: 200 }),
    signedEmail: varchar("signedEmail", { length: 320 }),
    signedIp: varchar("signedIp", { length: 64 }),
    startDate: timestamp("startDate"),
    endDate: timestamp("endDate"),
    remindedUnsignedAt: timestamp("remindedUnsignedAt"),
    remindedExpiryAt: timestamp("remindedExpiryAt"),
    ownerUserId: int("ownerUserId"),
    createdBy: int("createdBy"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byToken: uniqueIndex("uq_agreement_token").on(t.shareToken),
    byAccount: index("ix_agreement_account").on(t.workspaceId, t.accountId),
    byDeal: index("ix_agreement_deal").on(t.workspaceId, t.opportunityId),
    byStatus: index("ix_agreement_status").on(t.status, t.workspaceId),
  }),
);
export type Agreement = typeof agreements.$inferSelect;

/* Account plans (migration 0457, MissionForge review section 4): one per
   company. content is AccountPlanContent (services/accountPlans.ts): a
   summary, objectives, stakeholders, facts tagged public or internal, risks
   and actions (an action made into a task keeps its taskId). */
export const accountPlans = mysqlTable(
  "account_plans",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    accountId: int("accountId").notNull(),
    content: json("content").$type<unknown>().notNull(),
    generatedAt: timestamp("generatedAt"),
    updatedBy: int("updatedBy"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byAccount: uniqueIndex("uq_account_plan").on(t.workspaceId, t.accountId),
  }),
);
export type AccountPlan = typeof accountPlans.$inferSelect;

/* Deal qualification (migration 0458, MissionForge review section 5): the
   scorecard's answers, 0-5 per question (shared/qualification.ts), a note
   per question, and the weighted 0-100 they work out to. */
export const dealQualifications = mysqlTable(
  "deal_qualifications",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    opportunityId: int("opportunityId").notNull(),
    scores: json("scores").$type<unknown>().notNull(),
    notes: json("notes").$type<unknown>(),
    score: int("score"),
    updatedBy: int("updatedBy"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byDeal: uniqueIndex("uq_deal_qualification").on(t.workspaceId, t.opportunityId),
  }),
);
export type DealQualification = typeof dealQualifications.$inferSelect;

/* Claude connector tokens (migration 0460, MissionForge review section 5):
   only the SHA-256 of a token is stored; tokenHint is its last four
   characters, to tell tokens apart in the list. */
export const mcpTokens = mysqlTable(
  "mcp_tokens",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(),
    name: varchar("name", { length: 80 }).notNull(),
    tokenHash: varchar("tokenHash", { length: 64 }).notNull(),
    tokenHint: varchar("tokenHint", { length: 8 }).notNull(),
    lastUsedAt: timestamp("lastUsedAt"),
    revokedAt: timestamp("revokedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byHash: uniqueIndex("uq_mcp_token_hash").on(t.tokenHash),
    byOwner: index("ix_mcp_token_owner").on(t.workspaceId, t.userId),
  }),
);

/* OAuth sign-in for the Claude connector (migration 0461). Apps register
   themselves (public clients, no secret); clientId is the app's, not a row
   id. Codes and tokens are stored only as SHA-256 hashes. */
export const oauthClients = mysqlTable(
  "oauth_clients",
  {
    id: int("id").autoincrement().primaryKey(),
    clientId: varchar("clientId", { length: 64 }).notNull(),
    name: varchar("name", { length: 100 }).notNull(),
    redirectUris: json("redirectUris").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byClientId: uniqueIndex("uq_oauth_client_id").on(t.clientId) }),
);

export const oauthCodes = mysqlTable(
  "oauth_codes",
  {
    id: int("id").autoincrement().primaryKey(),
    codeHash: varchar("codeHash", { length: 64 }).notNull(),
    clientId: varchar("clientId", { length: 64 }).notNull(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(),
    redirectUri: varchar("redirectUri", { length: 500 }).notNull(),
    codeChallenge: varchar("codeChallenge", { length: 128 }).notNull(),
    expiresAt: timestamp("expiresAt").notNull(),
    usedAt: timestamp("usedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byHash: uniqueIndex("uq_oauth_code_hash").on(t.codeHash) }),
);

export const oauthGrants = mysqlTable(
  "oauth_grants",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(),
    clientId: varchar("clientId", { length: 64 }).notNull(),
    codeId: int("codeId"),
    accessHash: varchar("accessHash", { length: 64 }).notNull(),
    accessExpiresAt: timestamp("accessExpiresAt").notNull(),
    refreshHash: varchar("refreshHash", { length: 64 }).notNull(),
    refreshExpiresAt: timestamp("refreshExpiresAt").notNull(),
    lastUsedAt: timestamp("lastUsedAt"),
    revokedAt: timestamp("revokedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byAccess: uniqueIndex("uq_oauth_access_hash").on(t.accessHash),
    byRefresh: uniqueIndex("uq_oauth_refresh_hash").on(t.refreshHash),
    byOwner: index("ix_oauth_grant_owner").on(t.workspaceId, t.userId),
  }),
);

/* ══════════════════════════════════════════════════════════════════════════════
   AUTONOMOUS REVENUE ENGINE (ARE) — Round 19
   Tables: icp_profiles, are_campaigns, prospect_queue, prospect_intelligence,
           are_execution_queue, are_signal_log, are_ab_variants,
           are_suppression_list, are_scrape_jobs
   ══════════════════════════════════════════════════════════════════════════════ */

/* ──────────────────────────────────────────────────────────────────────────
   ICP Profiles — versioned Ideal Customer Profile inferred by AI
   ────────────────────────────────────────────────────────────────────────── */
export const icpProfiles = mysqlTable(
  "icp_profiles",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    version: int("version").default(1).notNull(),
    generatedAt: timestamp("generatedAt").defaultNow().notNull(),
    // Target dimensions (JSON arrays of weighted objects)
    targetIndustries: json("targetIndustries"),   // [{industry, weight, examples[]}]
    targetCompanySizeMin: int("targetCompanySizeMin"),
    targetCompanySizeMax: int("targetCompanySizeMax"),
    targetRevenueMin: decimal("targetRevenueMin", { precision: 18, scale: 2 }),
    targetRevenueMax: decimal("targetRevenueMax", { precision: 18, scale: 2 }),
    targetTitles: json("targetTitles"),           // [{title, seniority, role, weight}]
    targetGeographies: json("targetGeographies"), // [{country, region, weight}]
    targetTechStack: json("targetTechStack"),     // [{technology, signal_type, weight}]
    antiPatterns: json("antiPatterns"),           // [{dimension, value, reason}]
    // Deal metrics
    avgDealValue: decimal("avgDealValue", { precision: 14, scale: 2 }),
    avgSalesCycleDays: int("avgSalesCycleDays"),
    topConversionSignals: json("topConversionSignals"), // [{signal, correlation_score}]
    // Meta
    confidenceScore: int("confidenceScore").default(0).notNull(), // 0-100
    sampleWonDeals: int("sampleWonDeals").default(0).notNull(),
    aiRationale: text("aiRationale"),  // markdown narrative
    isActive: boolean("isActive").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    // Migration 0250 (audit A20): { field: stored value } for each field a
    // person set by hand; re-applied over the next inferred version.
    manualOverrides: json("manualOverrides"),
    /** The product this describes the buyers of (migration 0490); null = the company's own. One is active per product. */
    productId: int("productId"),
  },
  (t) => ({
    byWs: index("ix_icp_ws").on(t.workspaceId),
    byWsVersion: index("ix_icp_ws_ver").on(t.workspaceId, t.version),
    byWsProduct: index("ix_icp_ws_product").on(t.workspaceId, t.productId, t.isActive),
  }),
);
export type IcpProfile = typeof icpProfiles.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   ARE Campaigns — autonomous prospecting campaign configuration
   ────────────────────────────────────────────────────────────────────────── */
export const areCampaigns = mysqlTable(
  "are_campaigns",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 200 }).notNull(),
    description: text("description"),
    status: mysqlEnum("status", ["draft", "active", "paused", "completed"]).default("draft").notNull(),
    autonomyMode: mysqlEnum("autonomyMode", ["full", "batch_approval", "review_release"]).default("batch_approval").notNull(),
    icpProfileId: int("icpProfileId"),  // FK to icp_profiles; null = use latest active
    icpOverrides: json("icpOverrides"), // partial ICP overrides for this campaign
    /** What it sells (migration 0490): its blanks come from that product's ICP, and its emails are about that product. */
    productId: int("productId"),
    /** Research (migration 0203): the sector and persona whose research the AI writers use for this campaign. */
    researchSectorId: int("researchSectorId"),
    personaId: int("personaId"),
    // Sourcing
    prospectSources: json("prospectSources"), // ['internal','google_business','linkedin','web','news','apollo','zoominfo','clay','ai_research']
    targetProspectCount: int("targetProspectCount").default(100).notNull(),
    dailySendCap: int("dailySendCap").default(50).notNull(),
    // Channels
    channelsEnabled: json("channelsEnabled"), // {email:bool, linkedin:bool, sms:bool, voice:bool}
    sequenceTemplate: varchar("sequenceTemplate", { length: 64 }).default("standard_7step").notNull(),
    /** Days between consecutive steps (migration 0169). The campaign owns its
     *  cadence: enrolment schedules anchor + k × gap regardless of the `day`
     *  values in a generated sequence. Owner directive 2026-08-19: 7. */
    stepGapDays: int("stepGapDays").default(7).notNull(),
    /** Free-form instructions appended to the Sequence Agent system prompt
     *  for this campaign (voice/tone/constraints). Null → defaults only. */
    sequencePrompt: text("sequencePrompt"),
    /** Structured prompting editor (migration 0090). promptSubject/promptBody
     *  are AI GUIDANCE woven into the template + personalization prompts;
     *  promptSignature is a LITERAL block appended verbatim to every generated
     *  email body (the agent is told not to write its own sign-off). All null
     *  → behave exactly as before. */
    promptSubject: text("promptSubject"),
    promptBody: text("promptBody"),
    promptSignature: text("promptSignature"),
    /** Campaign-level N-step skeleton generated once (one LLM call) and
     *  reused across every prospect's personalization pass. N comes from
     *  sequenceTemplate above, via shared/areSequenceTemplates.ts. Stored as
     *  { steps: [{stepIndex, day, channel, archetype, skeleton, ctaPattern}] }. */
    generatedTemplate: json("generatedTemplate"),
    generatedTemplateAt: timestamp("generatedTemplateAt"),
    /* Copy mode (migration 0177, phase 6). `per_person`: the engine writes
       every email for each prospect (the ARE's native mode). `fixed`: one
       template per step, the same to everyone — the CRM Sequences product's
       model, now a mode of the ONE engine so both share the step model, the
       dispatcher, suppression and the approval queue. fixedSteps:
       [{ stepIndex, day, channel, subject, body }] with merge tags. */
    copyMode: mysqlEnum("copyMode", ["per_person", "fixed"]).default("per_person").notNull(),
    fixedSteps: json("fixedSteps"),
    /** Per-slice rotation state used by the discovery query fan-out
     *  (migration 0084). Shape:
     *    { slices: [{ id, q, lastSearchedAt, lastNewCount }], updatedAt }
     *  Engine seeds it on first tick and updates after every slice it
     *  runs, so the stalest slice always fires next. */
    discoveryQueryState: json("discoveryQueryState"),
    goalType: mysqlEnum("goalType", ["meeting_booked", "reply", "opportunity_created"]).default("reply").notNull(),
    // Metrics (denormalised for fast dashboard reads)
    prospectsDiscovered: int("prospectsDiscovered").default(0).notNull(),
    prospectsEnriched: int("prospectsEnriched").default(0).notNull(),
    prospectsApproved: int("prospectsApproved").default(0).notNull(),
    prospectsEnrolled: int("prospectsEnrolled").default(0).notNull(),
    prospectsContacted: int("prospectsContacted").default(0).notNull(),
    prospectsReplied: int("prospectsReplied").default(0).notNull(),
    meetingsBooked: int("meetingsBooked").default(0).notNull(),
    opportunitiesCreated: int("opportunitiesCreated").default(0).notNull(),
    ownerUserId: int("ownerUserId"),
    // Automation settings
    autoApproveThreshold: int("autoApproveThreshold"),  // null = manual review; 0-100 = auto-approve if icpMatchScore >= this
    minConfidence: int("minConfidence"),  // null = default 40; min icpMatchScore a prospect needs before enrichment spends LLM budget
    signalToOpportunityEnabled: boolean("signalToOpportunityEnabled").default(false).notNull(), // auto-create opp on meeting_booked signal
    startedAt: timestamp("startedAt"),
    completedAt: timestamp("completedAt"),
    /** Archived instead of deleted (migration 0390, audit F15): hidden from the
     *  list by default, never active; null on every campaign not archived. */
    archivedAt: timestamp("archivedAt"),
    /** When the "reached its target" / "every sequence has ended" notices went
     *  out (migration 0391, audit F15), so each is sent once per finish. */
    targetReachedNoticeAt: timestamp("targetReachedNoticeAt"),
    sequencesEndedNoticeAt: timestamp("sequencesEndedNoticeAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_arec_ws").on(t.workspaceId),
    byStatus: index("ix_arec_status").on(t.workspaceId, t.status),
  }),
);
export type AreCampaign = typeof areCampaigns.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Prospect Queue — staged prospects awaiting enrichment + sequence generation
   ────────────────────────────────────────────────────────────────────────── */
export const prospectQueue = mysqlTable(
  "prospect_queue",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    campaignId: int("campaignId").notNull(),
    // Source
    sourceType: mysqlEnum("sourceType", [
      "internal_contact", "internal_lead",
      "google_business", "linkedin_company", "linkedin_people",
      "web_scrape", "news_event", "industry_event",
      "apollo", "zoominfo", "clay", "ai_research",
      "quickenrich", // migration 0148
      "warmysender", // migration 0179
      "leadocean", // migration 0219
      "aleads", "clugtm", // migration 0446
    ]).notNull(),
    sourceId: varchar("sourceId", { length: 256 }), // external ID from data provider
    sourceUrl: text("sourceUrl"),                    // original URL scraped
    // Person
    firstName: varchar("firstName", { length: 80 }),
    lastName: varchar("lastName", { length: 80 }),
    email: varchar("email", { length: 320 }),
    linkedinUrl: text("linkedinUrl"),
    phone: varchar("phone", { length: 40 }),
    title: varchar("title", { length: 120 }),
    // Company
    companyName: varchar("companyName", { length: 200 }),
    companyDomain: varchar("companyDomain", { length: 200 }),
    companySize: varchar("companySize", { length: 40 }),
    industry: varchar("industry", { length: 80 }),
    geography: varchar("geography", { length: 120 }),
    // Scoring
    icpMatchScore: int("icpMatchScore").default(0).notNull(), // 0-100
    icpMatchBreakdown: json("icpMatchBreakdown"), // {industry, title, size, geo, tech, antiPattern}
    // Status
    enrichmentStatus: mysqlEnum("enrichmentStatus", ["pending", "enriching", "complete", "failed"]).default("pending").notNull(),
    enrichmentError: text("enrichmentError"),
    enrichedAt: timestamp("enrichedAt"),
    /** Failed enrichment attempts since the last success, and when the next may start (migration 0245, audit A7/A27). */
    enrichAttempts: int("enrichAttempts").default(0).notNull(),
    enrichRetryAt: timestamp("enrichRetryAt"),
    /** Failed sequence generations since the last success, and when the engine may try again (migration 0245, audit A28). */
    sequenceAttempts: int("sequenceAttempts").default(0).notNull(),
    sequenceRetryAt: timestamp("sequenceRetryAt"),
    // 'sourcing' (migration 0180, owner rule 2026-09-16): staged — discovered
    // without a usable email, invisible to the campaign queue and its counters
    // while the enrich phase hunts an address. The engine ADMIT step promotes
    // to 'pending' when one lands and rejects when enrichment exhausts.
    sequenceStatus: mysqlEnum("sequenceStatus", ["pending", "approved", "enrolled", "skipped", "completed", "replied", "paused", "canceled", "sourcing"]).default("pending").notNull(),
    approvedAt: timestamp("approvedAt"),
    approvedByUserId: int("approvedByUserId"),
    rejectedAt: timestamp("rejectedAt"),
    rejectedByUserId: int("rejectedByUserId"),
    rejectionReason: text("rejectionReason"),
    /** Who or what rejected the row — @shared/rejectionKind (migration 0331, audit F19). Null on a row never rejected. */
    rejectionKind: varchar("rejectionKind", { length: 24 }),
    // Linked CRM records (created after positive reply)
    linkedContactId: int("linkedContactId"),
    linkedOpportunityId: int("linkedOpportunityId"),
    // Canonical People record (migration 0153): every campaign prospect
    // references ONE prospects row; the person columns above become a
    // display/engine mirror, never a second source of truth.
    personProspectId: int("person_prospect_id"),
    /**
     * The row's identity keys, stored so a duplicate check reads only rows
     * that share one (migration 0333, audit A34). Made by queueIdentityColumns
     * (services/are/queueIdentity.ts) from queueIdentityKeys; identityVersion
     * 0 = not keyed yet (read by every lookup until keyed).
     */
    identityEmail: varchar("identityEmail", { length: 320 }),
    identityLinkedin: varchar("identityLinkedin", { length: 255 }),
    identityNameOrg: varchar("identityNameOrg", { length: 400 }),
    identityVersion: int("identityVersion").default(0).notNull(),
    /**
     * Campaign email goes only to an address marked valid (migration 0464,
     * services/are/emailGate.ts). addressReleasedFor is the exact address a
     * manager let through by hand: a different address is held again.
     * addressCheckedAt is when the held address had its one paid check.
     */
    addressReleasedFor: varchar("addressReleasedFor", { length: 320 }),
    addressCheckedAt: timestamp("addressCheckedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byCampaign: index("ix_pq_campaign").on(t.campaignId),
    byWs: index("ix_pq_ws").on(t.workspaceId),
    byEmail: index("ix_pq_email").on(t.email),
    byStatus: index("ix_pq_status").on(t.campaignId, t.enrichmentStatus),
    byPerson: index("ix_pq_person").on(t.personProspectId),
    byRejectionKind: index("ix_pq_rejkind").on(t.campaignId, t.rejectionKind),
    byIdentityEmail: index("ix_pq_id_email").on(t.workspaceId, t.identityEmail),
    byIdentityLinkedin: index("ix_pq_id_li").on(t.workspaceId, t.identityLinkedin),
    byIdentityNameOrg: index("ix_pq_id_nameorg").on(t.workspaceId, t.identityNameOrg),
    byIdentityVersion: index("ix_pq_id_version").on(t.workspaceId, t.identityVersion),
  }),
);
export type ProspectQueue = typeof prospectQueue.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Prospect Intelligence — enrichment dossier per prospect
   ────────────────────────────────────────────────────────────────────────── */
export const prospectIntelligence = mysqlTable(
  "prospect_intelligence",
  {
    id: int("id").autoincrement().primaryKey(),
    prospectQueueId: int("prospectQueueId").notNull().unique(),
    workspaceId: int("workspaceId").notNull(),
    // Enrichment data
    triggerEvents: json("triggerEvents"),       // [{type, description, date, recencyScore, sourceUrl}]
    painSignals: json("painSignals"),           // [{signal, evidence, strength, sourceUrl}]
    relationshipPaths: json("relationshipPaths"), // [{type, contactId, description}]
    personalisationHooks: json("personalisationHooks"), // [{hook, source, verifiedAt, hookType}]
    techStack: json("techStack"),               // string[]
    recentNews: json("recentNews"),             // [{headline, url, date, sentiment}]
    industryEvents: json("industryEvents"),     // [{eventName, date, role, url}]
    googleBusinessData: json("googleBusinessData"), // {rating, reviewCount, categories[], address, phone, website}
    linkedinSummary: text("linkedinSummary"),   // AI-generated 2-sentence summary
    companyOneLiner: text("companyOneLiner"),   // AI-generated one-sentence company description
    // Recommendations
    recommendedChannel: mysqlEnum("recommendedChannel", ["email", "linkedin", "sms", "voice"]).default("email").notNull(),
    recommendedTiming: json("recommendedTiming"), // {dayOfWeek, hourOfDay, timezone}
    enrichmentConfidence: int("enrichmentConfidence").default(0).notNull(), // 0-100
    // Generated sequence
    generatedSequence: json("generatedSequence"), // [{stepIndex, day, channel, subject?, body, variantKey}]
    /** Per-prospect timeline override (0170): cumulative day offsets for the
     *  ordered steps, set by the mass timeline editor. null = campaign cadence
     *  (are_campaigns.stepGapDays). Read ONLY through
     *  @shared/areStepCadence.sanitizeDayOffsets. */
    cadenceDayOffsets: json("cadenceDayOffsets"),
    sequenceQualityScore: int("sequenceQualityScore"), // 0-40 (sum of 4 dimensions × 10)
    sequenceQualityBreakdown: json("sequenceQualityBreakdown"), // {specificity, clarity, brevity, cta}
    sequenceRewriteCount: int("sequenceRewriteCount").default(0).notNull(),
    /** Bumped on every write of generatedSequence; a step edit writes only on the version it read (migration 0330, audit A75). */
    sequenceVersion: int("sequenceVersion").default(0).notNull(),
    /** Research avoid-rule hold (migration 0203): set when the generated copy breaks one; enrollment skips the prospect until a person releases or regenerates. */
    copyHoldReason: varchar("copyHoldReason", { length: 500 }),
    /** Research phase 6 (migration 0206): the research this prospect's copy was written from, for results. */
    researchSectorId: int("researchSectorId"),
    researchPersonaId: int("researchPersonaId"),
    /** @shared/researchResults ResearchUseRecord: pains, lead-with points, hook, opener, brief check. */
    researchUse: json("researchUse"),
    enhancedHook: text("enhancedHook"),           // AI-rewritten hook after signal enhancement
    signalEnhancedAt: timestamp("signalEnhancedAt"), // when the hook was last enhanced
    generatedAt: timestamp("generatedAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byProspect: index("ix_pi_prospect").on(t.prospectQueueId),
    byWs: index("ix_pi_ws").on(t.workspaceId),
    byResearchSector: index("ix_pi_rsector").on(t.workspaceId, t.researchSectorId),
    byResearchPersona: index("ix_pi_rpersona").on(t.workspaceId, t.researchPersonaId),
  }),
);
export type ProspectIntelligence = typeof prospectIntelligence.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   ARE Execution Queue — scheduled outreach steps across all channels
   ────────────────────────────────────────────────────────────────────────── */
export const areExecutionQueue = mysqlTable(
  "are_execution_queue",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    campaignId: int("campaignId").notNull(),
    prospectQueueId: int("prospectQueueId").notNull(),
    stepIndex: int("stepIndex").notNull(),
    channel: mysqlEnum("channel", ["email", "linkedin", "sms", "voice"]).notNull(),
    scheduledAt: timestamp("scheduledAt").notNull(),
    executedAt: timestamp("executedAt"),
    status: mysqlEnum("status", ["scheduled", "sent", "failed", "skipped", "paused"]).default("scheduled").notNull(),
    messageContent: json("messageContent"), // {subject?, body, variantKey, abVariantId?}
    /* ── Open tracking (migration 0129) ──────────────────────────────────
       ARE campaign mail goes out via sendCampaignEmailViaPool, which — unlike
       the email_drafts path — injected no tracking pixel, so opens were the one
       funnel stage the optimisation layer could not see at all. The token is
       per-SEND (not per-prospect) so an open resolves to an exact campaign +
       step + variant. openedAt records only the FIRST open: opens are noisy
       (Apple Mail Privacy Protection and security scanners prefetch images), so
       "did this message get opened" is far more trustworthy than a raw count,
       and the ARE signal fires once per message rather than once per pixel hit. */
    trackingToken: varchar("trackingToken", { length: 64 }),
    /** First HUMAN open — machine prefetches no longer set it (0165). */
    openedAt: timestamp("openedAt"),
    openCount: int("openCount").default(0).notNull(),
    /** Fetches classified as machines (0165) — see @shared/openTracking. */
    machineOpenCount: int("machineOpenCount").default(0).notNull(),
    externalId: varchar("externalId", { length: 256 }), // message ID from sending provider
    /**
     * Which mailbox actually sent it (migration 0166).
     *
     * The sender pool picks an account per send and returned it all along —
     * nothing stored it, so "Sent from" on the Emails page was blank for every
     * campaign message and the campaign tabs could not say which inbox a
     * prospect had heard from.
     */
    sendingAccountId: int("sendingAccountId"),
    fromEmail: varchar("fromEmail", { length: 320 }),
    failureReason: text("failureReason"),
    /** Times this step was put back unsent (no sending capacity), and when it may be asked again (migration 0334, audit F13). */
    attempts: int("attempts").default(0).notNull(),
    nextAttemptAt: timestamp("nextAttemptAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byCampaign: index("ix_aeq_campaign").on(t.campaignId),
    byProspect: index("ix_aeq_prospect").on(t.prospectQueueId),
    byScheduled: index("ix_aeq_scheduled").on(t.workspaceId, t.status, t.scheduledAt),
    // Every tracking-pixel hit looks a row up by this token — unindexed it would
    // be a full scan of the execution queue on each open.
    byToken: index("ix_aeq_token").on(t.trackingToken),
    byExternalId: index("ix_aeq_external").on(t.workspaceId, t.externalId),
  }),
);
export type AreExecutionQueue = typeof areExecutionQueue.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   ARE Signal Log — raw signal events (opens, replies, calls, clicks)
   ────────────────────────────────────────────────────────────────────────── */
export const areSignalLog = mysqlTable(
  "are_signal_log",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    executionQueueId: int("executionQueueId"),
    prospectQueueId: int("prospectQueueId").notNull(),
    campaignId: int("campaignId").notNull(),
    signalType: mysqlEnum("signalType", [
      "email_open", "email_click", "email_reply", "email_bounce", "email_unsubscribe",
      "linkedin_accepted", "linkedin_reply",
      "sms_reply", "sms_unsubscribe",
      "voice_connected_interested", "voice_connected_not_interested", "voice_voicemail", "voice_no_answer",
      "meeting_booked", "opportunity_created",
    ]).notNull(),
    rawPayload: json("rawPayload"),   // full webhook/event payload
    sentiment: mysqlEnum("sentiment", ["positive", "neutral", "negative", "objection"]),
    sentimentReason: text("sentimentReason"), // AI-extracted reason
    processedAt: timestamp("processedAt").defaultNow().notNull(),
    actionTaken: varchar("actionTaken", { length: 120 }), // 'paused_sequence' | 'created_opportunity' | 'added_suppression' | etc.
  },
  (t) => ({
    byProspect: index("ix_asl_prospect").on(t.prospectQueueId),
    byCampaign: index("ix_asl_campaign").on(t.campaignId),
    byType: index("ix_asl_type").on(t.workspaceId, t.signalType),
  }),
);
export type AreSignalLog = typeof areSignalLog.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   ARE Engine Logs — per-campaign timeline of engine actions (Logs tab)
   ────────────────────────────────────────────────────────────────────────── */
export const areEngineLogs = mysqlTable(
  "are_engine_logs",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    campaignId: int("campaignId").notNull(),
    /** Phase tag: enrich | screen | sequence | enroll | dispatch | discovery | counters | complete | tick | error */
    phase: varchar("phase", { length: 32 }).notNull(),
    /** info | warn | error */
    level: varchar("level", { length: 8 }).default("info").notNull(),
    message: text("message").notNull(),
    details: json("details"),
    /** How many times this exact line was written in a row (migration 0217, audit A24), and when last. */
    repeatCount: int("repeatCount").default(1).notNull(),
    lastSeenAt: timestamp("lastSeenAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byCampaign: index("ix_ael_campaign").on(t.campaignId, t.createdAt),
    byWs: index("ix_ael_ws").on(t.workspaceId, t.createdAt),
  }),
);
export type AreEngineLog = typeof areEngineLogs.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Personas — reusable target-profile templates applied to campaigns,
   searches, and sequences (Job Titles, Industries, Size, Geo, Keywords).
   ────────────────────────────────────────────────────────────────────────── */
export const personas = mysqlTable(
  "personas",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    description: text("description"),
    targetTitles: json("targetTitles"),
    targetIndustries: json("targetIndustries"),
    targetGeographies: json("targetGeographies"),
    employeeMin: int("employeeMin"),
    employeeMax: int("employeeMax"),
    keywords: json("keywords"),
    isPreset: boolean("isPreset").default(false).notNull(),
    categoryId: int("categoryId"),
    /** The Research sector this buyer belongs to (migration 0201); null = none. */
    sectorId: int("sectorId"),
    /** What they care about, in a sentence or two. */
    cares: text("cares"),
    pains: json("pains"),
    objections: json("objections"),
    /** The angle that works with them. */
    angle: text("angle"),
    source: mysqlEnum("source", ["manual", "ai", "downstream"]).default("manual").notNull(),
    /** Where an imported persona came from (a Downstream ref), for re-import. */
    sourceRef: varchar("sourceRef", { length: 300 }),
    createdByUserId: int("createdByUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_personas_ws").on(t.workspaceId),
    bySector: index("ix_personas_sector").on(t.workspaceId, t.sectorId),
  }),
);
export type Persona = typeof personas.$inferSelect;

/** User-defined groupings for the Personas page. NULL personas.categoryId =
 *  uncategorized. sortOrder drives section order (no FK — schema has none). */
export const personaCategories = mysqlTable(
  "persona_categories",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    sortOrder: int("sortOrder").default(0).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_persona_categories_ws").on(t.workspaceId, t.sortOrder),
  }),
);
export type PersonaCategory = typeof personaCategories.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   ARE A/B Variants — message variant performance tracking
   ────────────────────────────────────────────────────────────────────────── */
export const areAbVariants = mysqlTable(
  "are_ab_variants",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    campaignId: int("campaignId").notNull(),
    stepIndex: int("stepIndex").notNull(),
    variantKey: varchar("variantKey", { length: 8 }).notNull(), // 'A' | 'B'
    hookType: varchar("hookType", { length: 64 }), // 'trigger_event' | 'pain_signal' | 'relationship_path'
    subjectLine: varchar("subjectLine", { length: 240 }),
    bodyPreview: text("bodyPreview"), // first 300 chars
    sentCount: int("sentCount").default(0).notNull(),
    openCount: int("openCount").default(0).notNull(),
    replyCount: int("replyCount").default(0).notNull(),
    meetingCount: int("meetingCount").default(0).notNull(),
    isWinner: boolean("isWinner").default(false).notNull(),
    promotedAt: timestamp("promotedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byCampaign: index("ix_aav_campaign").on(t.campaignId),
    byVariant: uniqueIndex("ix_aav_variant").on(t.campaignId, t.stepIndex, t.variantKey),
  }),
);
export type AreAbVariant = typeof areAbVariants.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   ARE Suppression List — contacts that must never be contacted
   ────────────────────────────────────────────────────────────────────────── */
export const areSuppressionList = mysqlTable(
  "are_suppression_list",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    email: varchar("email", { length: 320 }),
    linkedinUrl: text("linkedinUrl"),
    companyDomain: varchar("companyDomain", { length: 200 }),
    reason: mysqlEnum("reason", ["unsubscribe", "bounce", "competitor", "existing_customer", "manual", "do_not_contact"]).notNull(),
    addedByUserId: int("addedByUserId"),
    addedAt: timestamp("addedAt").defaultNow().notNull(),
    /** The People row, where known (migration 0341, F7): stops the person, whatever address or profile they have later. */
    prospectId: int("prospectId"),
  },
  (t) => ({
    byWs: index("ix_asupp_ws").on(t.workspaceId),
    byEmail: index("ix_asupp_email").on(t.workspaceId, t.email),
    byPerson: index("ix_asupp_person").on(t.workspaceId, t.prospectId),
  }),
);
export type AreSuppressionList = typeof areSuppressionList.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Prospect Notes — rep-authored notes on a queued prospect
   ────────────────────────────────────────────────────────────────────────── */
export const prospectNotes = mysqlTable(
  "prospect_notes",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    prospectQueueId: int("prospectQueueId").notNull(),
    userId: int("userId").notNull(),
    body: text("body").notNull(),
    isPinned: boolean("isPinned").default(false).notNull(),
    category: varchar("category", { length: 32 }).default("general").notNull(),
    editedAt: timestamp("editedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byProspect: index("ix_pn_prospect").on(t.prospectQueueId),
    byWs: index("ix_pn_ws").on(t.workspaceId),
  }),
);
export type ProspectNote = typeof prospectNotes.$inferSelect;
/* ──────────────────────────────────────────────────────────────────────────
   ARE Scrape Jobs — web/Google Business/LinkedIn/news scrape job log
   ────────────────────────────────────────────────────────────────────────── */
export const areScrapeJobs = mysqlTable(
  "are_scrape_jobs",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    campaignId: int("campaignId"),
    sourceType: mysqlEnum("sourceType", [
      "google_business", "linkedin_company", "linkedin_people",
      "web_scrape", "news", "industry_events",
      "apollo", "internal", // migration 0124
      "quickenrich", // migration 0148
      "warmysender", // migration 0179
      "leadocean", // migration 0219
      "aleads", "clugtm", // migration 0446
    ]).notNull(),
    query: text("query").notNull(),          // search query or URL
    status: mysqlEnum("status", ["pending", "running", "complete", "failed"]).default("pending").notNull(),
    resultCount: int("resultCount").default(0).notNull(),
    rawResults: json("rawResults"),          // array of discovered prospect objects
    errorMessage: text("errorMessage"),
    scrapedAt: timestamp("scrapedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_asj_ws").on(t.workspaceId),
    byCampaign: index("ix_asj_campaign").on(t.campaignId),
    // "Pulled today" per source (migration 0218).
    byWsSourceDay: index("ix_asj_ws_src_at").on(t.workspaceId, t.sourceType, t.scrapedAt),
  }),
);
export type AreScrapeJob = typeof areScrapeJobs.$inferSelect;

// ── ARE Re-evaluation Run History ─────────────────────────────────────────────
export const reevalRuns = mysqlTable(
  "reeval_runs",
  {
    id: int("id").primaryKey().autoincrement(),
    workspaceId: int("workspaceId").notNull(),
    campaignId: int("campaignId").notNull(),
    createdByUserId: int("createdByUserId"),
    thresholdUsed: int("thresholdUsed").notNull(),
    processed: int("processed").notNull().default(0),
    requalified: int("requalified").notNull().default(0),
    runAt: timestamp("runAt").defaultNow().notNull(),
  },
  (t) => ({
    byCampaign: index("ix_rr_campaign").on(t.campaignId),
    byWs: index("ix_rr_ws").on(t.workspaceId),
  }),
);
export type ReevalRun = typeof reevalRuns.$inferSelect;

// ── Page Descriptions (editable per-page subtitles) ───────────────────────────
export const pageDescriptions = mysqlTable(
  "page_descriptions",
  {
    id: int("id").primaryKey().autoincrement(),
    pageKey: varchar("pageKey", { length: 100 }).notNull().unique(),
    description: text("description").notNull(),
    updatedByUserId: int("updatedByUserId"),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byKey: index("ix_pd_key").on(t.pageKey),
  }),
);
export type PageDescription = typeof pageDescriptions.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Clodura.ai — Prospect Search, Ingestion & Contact Enrichment (0048)
   ────────────────────────────────────────────────────────────────────────── */

// ── Standalone prospects table (Clodura-sourced outbound prospects) ───────────
export const prospects = mysqlTable(
  "prospects",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    // Generic organizational inbox preserved when a verified person-specific
    // email replaces it (migration 0153). NOT a Reoon verdict — see
    // shared/genericEmail.ts for the distinction.
    catchAllEmail: varchar("catch_all_email", { length: 320 }),
    cloduraPersonId: varchar("clodura_person_id", { length: 64 }).unique(),
    cloduraOrgId: varchar("clodura_org_id", { length: 64 }),
    cloduraSyncedAt: timestamp("clodura_synced_at"),
    firstName: varchar("firstName", { length: 80 }).notNull(),
    lastName: varchar("lastName", { length: 80 }).notNull(),
    title: varchar("title", { length: 120 }),
    seniority: varchar("seniority", { length: 64 }),
    functionalArea: varchar("functional_area", { length: 64 }),
    linkedinUrl: text("linkedin_url"),
    email: varchar("email", { length: 320 }),
    phone: varchar("phone", { length: 40 }),
    city: varchar("city", { length: 80 }),
    state: varchar("state", { length: 80 }),
    country: varchar("country", { length: 80 }),
    /**
     * The person's own IANA time zone, where someone set it (migration 0342,
     * audit 2026-10-20 F18). A sequence with "Send in each person's time
     * zone" on schedules their steps in it; without it the zone is told from
     * state/country where that is reliable, else the sequence's.
     */
    timezone: varchar("timezone", { length: 64 }),
    company: varchar("company", { length: 200 }),
    companyDomain: varchar("company_domain", { length: 200 }),
    industry: varchar("industry", { length: 80 }),
    // Free-text school / university, powering the People → Education filter.
    // Populated by enrichment; NULL until then. Migration 0092.
    education: varchar("education", { length: 200 }),
    emailStatus: varchar("email_status", { length: 20 }), // verified|unverified|unavailable
    emailRevealedAt: timestamp("email_revealed_at"),
    phoneRevealedAt: timestamp("phone_revealed_at"),
    // Set whenever the scraper service runs Reoon on this prospect.
    emailVerifiedAt: timestamp("email_verified_at"),
    // Full scraper output (emails/phones/socials found, patterns verified, etc.).
    // Shape: see EnrichmentData in server/services/scraper/index.ts.
    enrichmentData: json("enrichment_data"),
    /** field → {source, confidence, at, verification?} — migration 0151.
     *  The reconciliation ledger for comprehensive enrichment. */
    fieldProvenance: json("field_provenance"),
    linkedContactId: int("linked_contact_id"),
    // Set when a prospect is converted to a Lead (funnel: Prospect → Lead).
    // Migration 0088. Mirrors linkedContactId but for the lead-first funnel.
    linkedLeadId: int("linked_lead_id"),
    // ── Company association (migration 0098) — auto-linked from company/
    //    companyDomain by CompanyAssociationService. ──
    accountId: int("account_id"),
    globalOrganizationId: int("global_organization_id"),
    companyMatchStatus: varchar("company_match_status", { length: 16 }), // linked|needs_review|missing|conflict
    // ── Discovery v2 verification fields (migration 0078) ───────────────
    // confidence + verification let a saved prospect carry its provenance
    // forward: confidenceScore (0-100), tier bucket, status (verified /
    // needs_review / rejected), human-readable notes, every source URL
    // that contributed, whether the LinkedIn URL was verified via Unipile,
    // and which discovery run last touched the row.
    confidenceScore: int("confidenceScore"),
    confidenceTier: mysqlEnum("confidenceTier", ["high", "medium", "low"]),
    verificationStatus: mysqlEnum("verificationStatus", ["verified", "needs_review", "rejected"]),
    verificationNotes: text("verificationNotes"),
    /**
     * Migration 0213 (audit 2026-10-20, P3): who set verificationStatus —
     * "human" (People review, archive) or "discovery". A discovery run never
     * overwrites a human's verdict, never touches an archived person, and
     * never downgrades a verified one.
     */
    verificationSetBy: varchar("verificationSetBy", { length: 16 }),
    verificationSetByUserId: int("verificationSetByUserId"),
    verificationSetAt: timestamp("verificationSetAt"),
    sourceUrls: json("sourceUrls"),
    linkedinUrlVerified: boolean("linkedinUrlVerified").default(false).notNull(),
    lastEnrichedAt: timestamp("lastEnrichedAt"),
    lastDiscoveryRunId: int("lastDiscoveryRunId"),
    // ── Profile image (optional enrichment metadata; migration 0094) ───────
    // Only permitted sources may populate these (authorized enrichment
    // provider, CRM import, user upload, or a legally accessible URL) — NEVER
    // scraped from LinkedIn. Surfaced ONLY on the full prospect profile, never
    // in People Search results, bulk tables, or exports. resolver:
    // server/services/profileImage.ts.
    profileImageUrl: text("profile_image_url"),
    profileImageSource: mysqlEnum("profile_image_source", ["enrichment_provider", "crm_import", "user_uploaded", "public_authorized_url"]),
    profileImageSourceUrl: text("profile_image_source_url"),
    profileImageLastVerifiedAt: timestamp("profile_image_last_verified_at"),
    profileImageStatus: mysqlEnum("profile_image_status", ["unknown", "available", "unavailable", "failed_to_load", "removed", "blocked_by_policy"]).default("unknown").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_pro_ws").on(t.workspaceId),
    byEmail: index("ix_pro_email").on(t.email),
  }),
);
export type Prospect = typeof prospects.$inferSelect;

// ── Prospect field-change history (migration 0156, roadmap P3.2) ──────────────
// One row per REPLACED merge decision — the timeline MergeDecision.previous
// used to compute and discard. Written best-effort by every mergeAll consumer
// via recordFieldHistory(); never read on a hot path.
export const prospectFieldHistory = mysqlTable(
  "prospect_field_history",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    prospectId: int("prospect_id").notNull(),
    field: varchar("field", { length: 40 }).notNull(),
    oldValue: text("old_value"),
    newValue: text("new_value"),
    oldSource: varchar("old_source", { length: 40 }),
    newSource: varchar("new_source", { length: 40 }).notNull(),
    newConfidence: int("new_confidence").default(0).notNull(),
    trigger: varchar("trigger", { length: 40 }).notNull(),
    changedAt: timestamp("changed_at").defaultNow().notNull(),
  },
  (t) => ({
    byProspect: index("ix_pfh_prospect").on(t.workspaceId, t.prospectId, t.changedAt),
  }),
);
export type ProspectFieldHistory = typeof prospectFieldHistory.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Discovery v2 — unified person/account search with verification
   (see server/services/discovery/ for the runtime; migration 0078).
   ────────────────────────────────────────────────────────────────────────── */

export const rawFinds = mysqlTable(
  "raw_finds",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    runId: int("runId").notNull(),
    source: varchar("source", { length: 40 }).notNull(),
    sourceUrl: text("sourceUrl"),
    pageTitle: varchar("pageTitle", { length: 400 }),
    snippet: text("snippet"),
    firstName: varchar("firstName", { length: 80 }),
    lastName: varchar("lastName", { length: 80 }),
    title: varchar("title", { length: 200 }),
    companyName: varchar("companyName", { length: 200 }),
    companyDomain: varchar("companyDomain", { length: 200 }),
    linkedinUrl: text("linkedinUrl"),
    email: varchar("email", { length: 320 }),
    phone: varchar("phone", { length: 40 }),
    location: varchar("location", { length: 200 }),
    rawJson: json("rawJson"),
    /** Migration 0360 (audit F38): when found, was this someone already in People
     *  ("in_people"), only in a campaign's queue ("in_campaign"), or "new". Null: not checked. */
    knownAs: varchar("knownAs", { length: 16 }),
    knownProspectId: int("knownProspectId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byRun: index("ix_rf_run").on(t.runId),
    byWs: index("ix_rf_ws").on(t.workspaceId, t.createdAt),
  }),
);
export type RawFind = typeof rawFinds.$inferSelect;

export const discoveryRuns = mysqlTable(
  "discovery_runs",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId"),
    /** Optional link to an ARE campaign so the run surfaces in that
     *  campaign's Logs tab (migration 0079). Null for general searches
     *  fired from /find-prospects. */
    campaignId: int("campaignId"),
    mode: mysqlEnum("mode", ["person", "account"]).notNull(),
    input: json("input").notNull(),
    status: mysqlEnum("status", ["running", "complete", "failed"]).default("running").notNull(),
    rawFindCount: int("rawFindCount").default(0).notNull(),
    prospectsCreated: int("prospectsCreated").default(0).notNull(),
    /** What the save did besides creating (migration 0290, audit P61). */
    prospectsUpdated: int("prospectsUpdated").default(0).notNull(),
    prospectsSkipped: int("prospectsSkipped").default(0).notNull(),
    accountsCreated: int("accountsCreated").default(0).notNull(),
    highConfidenceCount: int("highConfidenceCount").default(0).notNull(),
    mediumConfidenceCount: int("mediumConfidenceCount").default(0).notNull(),
    lowConfidenceCount: int("lowConfidenceCount").default(0).notNull(),
    durationMs: int("durationMs").default(0).notNull(),
    errorMessage: text("errorMessage"),
    /** Migration 0360 (audit P72): when a worker began the fan-out. Set once,
     *  so a job picked up again after a restart never pays for it twice. */
    fanOutStartedAt: timestamp("fanOutStartedAt"),
    /** Migration 0360 (audit F38): finds kept unsaved for review, and how many were already in People. */
    heldForReview: boolean("heldForReview").default(false).notNull(),
    alreadyInPeople: int("alreadyInPeople").default(0).notNull(),
    /** Migration 0332 (audit A56): a campaign launch's saved people added to that campaign, and those it refused. Null: not a campaign launch. */
    addedToCampaign: int("addedToCampaign"),
    notAddedToCampaign: int("notAddedToCampaign"),
    startedAt: timestamp("startedAt").defaultNow().notNull(),
    completedAt: timestamp("completedAt"),
  },
  (t) => ({
    byWs: index("ix_dr_ws").on(t.workspaceId, t.startedAt),
  }),
);
export type DiscoveryRun = typeof discoveryRuns.$inferSelect;

export const discoveryLogs = mysqlTable(
  "discovery_logs",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    runId: int("runId").notNull(),
    phase: varchar("phase", { length: 32 }).notNull(),
    level: varchar("level", { length: 8 }).default("info").notNull(),
    message: text("message").notNull(),
    details: json("details"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byRun: index("ix_dl_run").on(t.runId, t.createdAt),
  }),
);
export type DiscoveryLog = typeof discoveryLogs.$inferSelect;

// (Clodura execution tables removed 2026-08-11 — integration retired; migration 0155 drops them.)

// ── Domain scrape cache (30-day TTL) ──────────────────────────────────────────
// Memoizes the company-site scrape (emails/phones/social URLs) so that when
// many prospects share a company domain we only touch the company website
// once per month. Workspace-agnostic — domains are public resources and
// rate-limiting/etiquette is a global concern.
export const domainScrapeCache = mysqlTable(
  "domain_scrape_cache",
  {
    domain: varchar("domain", { length: 253 }).primaryKey(),
    result: json("result").notNull(), // ScrapedSite shape
    scrapedAt: timestamp("scraped_at").defaultNow().notNull(),
  },
  (t) => ({
    byScrapedAt: index("ix_dsc_scraped_at").on(t.scrapedAt),
  }),
);
export type DomainScrapeCache = typeof domainScrapeCache.$inferSelect;

/**
 * A paid email lookup that came back empty, so the same lookup is not paid
 * for again for LOOKUP_MISS_TTL_DAYS (migration 0330, audit A75). Keys:
 * "qe:li:<linkedin slug>" and "finder:<first>|<last>|<domain>".
 * services/are/lookupMisses.ts is the only reader and writer.
 */
export const vendorLookupMisses = mysqlTable(
  "vendor_lookup_misses",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    lookupKey: varchar("lookupKey", { length: 400 }).notNull(),
    reason: varchar("reason", { length: 64 }).notNull(),
    missedAt: timestamp("missedAt").defaultNow().notNull(),
  },
  (t) => ({ byKey: uniqueIndex("ux_vlm_key").on(t.workspaceId, t.lookupKey) }),
);


/* ──────────────────────────────────────────────────────────────────────────
   AI Feature Gap Tables (Migration 0050)
   ────────────────────────────────────────────────────────────────────────── */

// ── AI Workflow Suggestions ────────────────────────────────────────────────────
export const aiWorkflowSuggestions = mysqlTable(
  "ai_workflow_suggestions",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    title: varchar("title", { length: 200 }).notNull(),
    description: text("description").notNull(),
    triggerType: varchar("triggerType", { length: 60 }).notNull(),
    triggerConfig: json("triggerConfig").notNull(),
    conditions: json("conditions").notNull(),
    actions: json("actions").notNull(),
    dismissed: boolean("dismissed").notNull().default(false),
    appliedRuleId: int("appliedRuleId"),
    generatedAt: timestamp("generatedAt").defaultNow().notNull(),
  },
  (t) => ({ byWs: index("ix_aiws_ws").on(t.workspaceId) }),
);
export type AiWorkflowSuggestion = typeof aiWorkflowSuggestions.$inferSelect;

// ── Forecast AI Commentary ─────────────────────────────────────────────────────
export const forecastAiCommentary = mysqlTable(
  "forecast_ai_commentary",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    periodLabel: varchar("periodLabel", { length: 20 }).notNull(),
    commentary: text("commentary").notNull(),
    highlights: json("highlights"),
    generatedAt: timestamp("generatedAt").defaultNow().notNull(),
  },
  (t) => ({ byWs: index("ix_fac_ws").on(t.workspaceId, t.periodLabel) }),
);
export type ForecastAiCommentary = typeof forecastAiCommentary.$inferSelect;

// ── Mailbox AI Triage ──────────────────────────────────────────────────────────
export const mailboxAiTriage = mysqlTable(
  "mailbox_ai_triage",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    accountId: int("accountId").notNull(),
    threadId: varchar("threadId", { length: 255 }).notNull(),
    triageLabel: varchar("triageLabel", { length: 20 }).notNull(),
    confidence: int("confidence").notNull().default(80),
    rationale: text("rationale"),
    labelledAt: timestamp("labelledAt").defaultNow().notNull(),
  },
  (t) => ({
    uqTriage: uniqueIndex("uq_triage").on(t.workspaceId, t.accountId, t.threadId),
    byWs: index("ix_triage_ws").on(t.workspaceId, t.accountId),
  }),
);
export type MailboxAiTriage = typeof mailboxAiTriage.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Help Center + Guided Tour Learning Layer (Migration 0051)
   ────────────────────────────────────────────────────────────────────────── */

export const helpCategories = mysqlTable(
  "help_categories",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    icon: varchar("icon", { length: 64 }).notNull().default("BookOpen"),
    sortOrder: int("sortOrder").notNull().default(0),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byWs: index("ix_hcat_ws").on(t.workspaceId) }),
);
export type HelpCategory = typeof helpCategories.$inferSelect;

export const helpArticles = mysqlTable(
  "help_articles",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    categoryId: int("categoryId"),
    slug: varchar("slug", { length: 200 }).notNull(),
    title: varchar("title", { length: 300 }).notNull(),
    summary: text("summary"),
    bodyMarkdown: text("bodyMarkdown"),
    tags: json("tags"),
    status: mysqlEnum("status", ["draft", "published", "archived"]).notNull().default("draft"),
    associatedTourId: int("associatedTourId"),
    authorId: int("authorId"),
    viewCount: int("viewCount").notNull().default(0),
    helpfulCount: int("helpfulCount").notNull().default(0),
    notHelpfulCount: int("notHelpfulCount").notNull().default(0),
    pageKey: varchar("pageKey", { length: 120 }),
    readingTimeMinutes: int("readingTimeMinutes"),
    pageKeys: json("pageKeys"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  (t) => ({
    uqSlug: uniqueIndex("uq_ha_ws_slug").on(t.workspaceId, t.slug),
    byWs: index("ix_ha_ws").on(t.workspaceId),
    byCat: index("ix_ha_cat").on(t.categoryId),
  }),
);
export type HelpArticle = typeof helpArticles.$inferSelect;

/**
 * Help articles and tours a person has edited or deleted (migration 0270). The
 * boot seed re-applies its content by slug or tour name on every deploy; it
 * leaves anything named here alone, so an admin's edit is not reverted and a
 * deleted article does not come back (audit 2026-10-20, G21). seedKey is the
 * slug or name the row had when it was first changed, so a rename still counts.
 */
export const helpSeedOverrides = mysqlTable(
  "help_seed_overrides",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    kind: varchar("kind", { length: 16 }).notNull(), // "article" | "tour"
    seedKey: varchar("seedKey", { length: 200 }).notNull(),
    action: varchar("action", { length: 16 }).notNull(), // "edited" | "deleted"
    userId: int("userId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ uq: uniqueIndex("ux_hso_key").on(t.workspaceId, t.kind, t.seedKey) }),
);

export const helpSearchLog = mysqlTable(
  "help_search_log",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(),
    query: varchar("query", { length: 500 }).notNull(),
    resultsCount: int("resultsCount").notNull().default(0),
    clickedResultId: int("clickedResultId"),
    satisfied: boolean("satisfied"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_hsl_ws").on(t.workspaceId),
    byUser: index("ix_hsl_user").on(t.userId),
  }),
);

export const aiHelpConversations = mysqlTable(
  "ai_help_conversations",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(),
    startedAt: timestamp("startedAt").defaultNow().notNull(),
    lastMessageAt: timestamp("lastMessageAt").defaultNow().notNull(),
  },
  (t) => ({ byWsUser: index("ix_ahc_ws_user").on(t.workspaceId, t.userId) }),
);
export type AiHelpConversation = typeof aiHelpConversations.$inferSelect;

export const aiHelpMessages = mysqlTable(
  "ai_help_messages",
  {
    id: int("id").autoincrement().primaryKey(),
    conversationId: int("conversationId").notNull(),
    role: mysqlEnum("role", ["user", "assistant"]).notNull(),
    body: text("body").notNull(),
    citedArticleIds: json("citedArticleIds"),
    confidence: decimal("confidence", { precision: 5, scale: 2 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byConv: index("ix_ahm_conv").on(t.conversationId) }),
);
export type AiHelpMessage = typeof aiHelpMessages.$inferSelect;

/**
 * A mutating action the AI Assistant PROPOSED and the user has not yet
 * confirmed or declined (migration 0168). The server writes it when the
 * model calls a mutating tool; the client only ever holds the nonce.
 * confirm/decline consume the row atomically — one outcome, once, inside
 * its TTL — and confirm executes the STORED args, never the client's.
 */
export const aiAssistantProposals = mysqlTable(
  "ai_assistant_proposals",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(),
    conversationId: int("conversationId").notNull(),
    nonce: varchar("nonce", { length: 64 }).notNull(),
    tool: varchar("tool", { length: 64 }).notNull(),
    args: json("args").notNull(),
    description: text("description").notNull(),
    expiresAt: timestamp("expiresAt").notNull(),
    consumedAt: timestamp("consumedAt"),
    /** confirmed | declined | failed */
    outcome: varchar("outcome", { length: 16 }),
    resultSummary: text("resultSummary"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byNonce: uniqueIndex("ix_aap_nonce").on(t.nonce), byWsUser: index("ix_aap_ws_user").on(t.workspaceId, t.userId) }),
);
export type AiAssistantProposal = typeof aiAssistantProposals.$inferSelect;

export const tours = mysqlTable(
  "tours",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 200 }).notNull(),
    description: text("description"),
    type: mysqlEnum("type", ["onboarding", "feature", "whats_new", "custom"]).notNull().default("feature"),
    roleTags: json("roleTags"),
    estimatedMinutes: int("estimatedMinutes").notNull().default(3),
    prerequisiteTourId: int("prerequisiteTourId"),
    status: mysqlEnum("status", ["draft", "published"]).notNull().default("draft"),
    createdBy: int("createdBy"),
    pageKey: varchar("pageKey", { length: 120 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  (t) => ({ byWs: index("ix_tours_ws").on(t.workspaceId) }),
);
export type Tour = typeof tours.$inferSelect;

export const tourSteps = mysqlTable(
  "tour_steps",
  {
    id: int("id").autoincrement().primaryKey(),
    tourId: int("tourId").notNull(),
    sortOrder: int("sortOrder").notNull().default(0),
    targetSelector: varchar("targetSelector", { length: 500 }),
    targetDataTourId: varchar("targetDataTourId", { length: 200 }),
    routeTo: varchar("routeTo", { length: 200 }),
    title: varchar("title", { length: 300 }).notNull(),
    bodyMarkdown: text("bodyMarkdown"),
    visualTreatment: mysqlEnum("visualTreatment", ["spotlight", "pulse", "arrow", "coach"]).notNull().default("spotlight"),
    advanceCondition: mysqlEnum("advanceCondition", ["next_button", "element_clicked", "form_field_filled", "route_changed", "custom_event"]).notNull().default("next_button"),
    advanceConfig: json("advanceConfig"),
    skipAllowed: boolean("skipAllowed").notNull().default(true),
    backAllowed: boolean("backAllowed").notNull().default(true),
    branchingRules: json("branchingRules"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byTour: index("ix_ts_tour").on(t.tourId) }),
);
export type TourStep = typeof tourSteps.$inferSelect;

export const userTourProgress = mysqlTable(
  "user_tour_progress",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(),
    tourId: int("tourId").notNull(),
    status: mysqlEnum("status", ["not_started", "in_progress", "completed", "skipped"]).notNull().default("not_started"),
    currentStep: int("currentStep").notNull().default(0),
    startedAt: timestamp("startedAt"),
    completedAt: timestamp("completedAt"),
    lastResumedAt: timestamp("lastResumedAt"),
  },
  (t) => ({
    uqUserTour: uniqueIndex("uq_utp_user_tour").on(t.userId, t.tourId),
    byWs: index("ix_utp_ws").on(t.workspaceId),
  }),
);
export type UserTourProgress = typeof userTourProgress.$inferSelect;

export const userLearningPreferences = mysqlTable(
  "user_learning_preferences",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(),
    showCoachMascot: boolean("showCoachMascot").notNull().default(true),
    showProactiveHints: boolean("showProactiveHints").notNull().default(true),
    completedOnboarding: boolean("completedOnboarding").notNull().default(false),
    preferredTourSpeed: mysqlEnum("preferredTourSpeed", ["slow", "normal", "fast"]).notNull().default("normal"),
    dontShowHints: boolean("dontShowHints").notNull().default(false),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  (t) => ({ uqWsUser: uniqueIndex("uq_ulp_ws_user").on(t.workspaceId, t.userId) }),
);
export type UserLearningPreferences = typeof userLearningPreferences.$inferSelect;

export const helpArticleFeedback = mysqlTable(
  "help_article_feedback",
  {
    id: int("id").autoincrement().primaryKey(),
    articleId: int("articleId").notNull(),
    userId: int("userId").notNull(),
    helpful: boolean("helpful").notNull(),
    comment: text("comment"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byArticle: index("ix_haf_article").on(t.articleId) }),
);
export type HelpArticleFeedback = typeof helpArticleFeedback.$inferSelect;

export const tourAchievements = mysqlTable(
  "tour_achievements",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(),
    tourId: int("tourId").notNull(),
    badge: varchar("badge", { length: 120 }),
    earnedAt: timestamp("earnedAt").defaultNow().notNull(),
  },
  (t) => ({ byWsUser: index("ix_ta_ws_user").on(t.workspaceId, t.userId) }),
);
export type TourAchievement = typeof tourAchievements.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Mindmaps
   ────────────────────────────────────────────────────────────────────────── */
export const mindmaps = mysqlTable(
  "mindmaps",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 240 }).notNull(),
    description: text("description"),
    createdByUserId: int("createdByUserId").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ byWs: index("ix_mindmap_ws").on(t.workspaceId) }),
);
export type Mindmap = typeof mindmaps.$inferSelect;

export const mindmapNodes = mysqlTable(
  "mindmap_nodes",
  {
    id: varchar("id", { length: 64 }).primaryKey(), // client-generated UUID
    mindmapId: int("mindmapId").notNull(),
    workspaceId: int("workspaceId").notNull(),
    type: mysqlEnum("type", ["root", "topic", "subtopic", "task", "note", "idea"]).default("topic").notNull(),
    label: varchar("label", { length: 240 }).notNull(),
    notes: text("notes"),
    posX: int("posX").default(0).notNull(),
    posY: int("posY").default(0).notNull(),
    color: varchar("color", { length: 30 }),
    parentId: varchar("parentId", { length: 64 }),
    linkedEntityType: varchar("linkedEntityType", { length: 30 }),
    linkedEntityId: int("linkedEntityId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byMap: index("ix_mmnode_map").on(t.mindmapId) }),
);
export type MindmapNode = typeof mindmapNodes.$inferSelect;

export const mindmapEdges = mysqlTable(
  "mindmap_edges",
  {
    id: varchar("id", { length: 64 }).primaryKey(),
    mindmapId: int("mindmapId").notNull(),
    workspaceId: int("workspaceId").notNull(),
    source: varchar("source", { length: 64 }).notNull(),
    target: varchar("target", { length: 64 }).notNull(),
    label: varchar("label", { length: 120 }),
  },
  (t) => ({ byMap: index("ix_mmedge_map").on(t.mindmapId) }),
);
export type MindmapEdge = typeof mindmapEdges.$inferSelect;

// ─── Google Places budget tracking ─────────────────────────────────────────
// One row per workspace. The auto-cap fires when usageCents reaches
// monthlyBudgetCents; the threshold alert fires when usageCents crosses
// (monthlyBudgetCents * thresholdPct / 100). Both reset at month boundary
// via lazy check on each insert (no cron required — see places service).
export const placesBudget = mysqlTable(
  "places_budget",
  {
    workspaceId: int("workspaceId").primaryKey(),
    // Limit in USD cents (e.g. 20000 = $200 = the free Google credit)
    monthlyBudgetCents: int("monthly_budget_cents").default(20000).notNull(),
    // Send the threshold alert when usage hits this percentage of budget
    thresholdPct: int("threshold_pct").default(80).notNull(),
    // Master kill switch — when false, no Places API calls are allowed
    enabled: boolean("enabled").default(true).notNull(),
    // Running totals for the current period
    usageCents: int("usage_cents").default(0).notNull(),
    callsCount: int("calls_count").default(0).notNull(),
    // Period bookkeeping
    periodStart: timestamp("period_start").defaultNow().notNull(),
    thresholdAlertSentAt: timestamp("threshold_alert_sent_at"),
    capReachedAt: timestamp("cap_reached_at"),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
);
export type PlacesBudget = typeof placesBudget.$inferSelect;

// Per-call audit log so admins can see what was spent on what.
export const placesSearchLog = mysqlTable(
  "places_search_log",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId"),
    endpoint: varchar("endpoint", { length: 64 }).notNull(), // "textsearch" | "details" | etc.
    query: text("query"),
    // Cost in cents (e.g. 1.7 cents per Text Search → store as 2 with rounding,
    // or just track call counts and bill per-endpoint cost in usageCents)
    costCents: int("cost_cents").notNull(),
    resultsCount: int("results_count"),
    status: varchar("status", { length: 16 }).notNull(), // "ok" | "blocked" | "error"
    error: text("error"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_psl_ws").on(t.workspaceId, t.createdAt),
  }),
);
export type PlacesSearchLog = typeof placesSearchLog.$inferSelect;

// ─── LinkedIn profile-lookup audit + rate-limit ───────────────────────────────
// One row per Unipile LinkedIn profile fetch. Used to enforce the per-account
// daily cap (LinkedIn throttles individual accounts at ~80-150 profile views
// /day; we default conservatively). Counting "today's rows for this
// unipileAccountId" gives the current usage without a separate counter table.
export const linkedinLookupLog = mysqlTable(
  "linkedin_lookup_log",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    // The Velocity user who initiated the lookup (may differ from the
    // account owner when an admin routes through the pool).
    requestedByUserId: int("requested_by_user_id").notNull(),
    // The Unipile account the lookup was performed THROUGH.
    unipileAccountId: varchar("unipile_account_id", { length: 200 }).notNull(),
    // The Velocity user who owns that bridged account.
    accountOwnerUserId: int("account_owner_user_id"),
    // LinkedIn URL / identifier that was looked up.
    targetUrl: text("target_url"),
    targetIdentifier: varchar("target_identifier", { length: 200 }),
    status: varchar("status", { length: 16 }).notNull(), // "ok" | "blocked" | "error"
    error: text("error"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byAccountDay: index("ix_lll_acct_day").on(t.unipileAccountId, t.createdAt),
    byWs: index("ix_lll_ws").on(t.workspaceId, t.createdAt),
  }),
);
export type LinkedinLookupLog = typeof linkedinLookupLog.$inferSelect;

// ─── LinkedIn per-account daily usage counter ─────────────────────────────────
// Load-bearing for the rate limit (linkedin_lookup_log is audit-only). The
// cap is enforced by an atomic conditional UPDATE on `count` — concurrent
// lookups can't blow past the cap the way a COUNT(*)-then-check could.
// Daily reset is implicit: usageDate is part of the PK, so a new UTC day is
// a fresh row starting at 0 (no cron needed).
export const linkedinDailyUsage = mysqlTable(
  "linkedin_daily_usage",
  {
    unipileAccountId: varchar("unipile_account_id", { length: 200 }).notNull(),
    /** UTC calendar date, "YYYY-MM-DD". */
    usageDate: varchar("usage_date", { length: 10 }).notNull(),
    count: int("count").default(0).notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    // Composite uniqueness (account + day). The actual PRIMARY KEY is
    // declared in migration 0068; this uniqueIndex gives Drizzle the key
    // it needs for typed onDuplicateKeyUpdate.
    byAcctDate: uniqueIndex("ix_ldu_acct_date").on(t.unipileAccountId, t.usageDate),
  }),
);
export type LinkedinDailyUsage = typeof linkedinDailyUsage.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   LinkedIn enrichment (Unipile) — migration 0095

   Compliant LinkedIn profile enrichment via the AUTHORIZED Unipile vendor
   layer ONLY (no scraping). Batch URL import → Unipile retrieval (reuses
   server/services/linkedinLookup) → match to an existing prospect → store
   enrichment as OPTIONAL metadata in its own tables (never overloads the
   prospects row) → daily change check → compact UI indicators.

   Connected accounts are NOT a new table — they reuse `unipile_accounts`
   (provider='LINKEDIN'); its `metadata` json + `lastSyncAt` cover the
   capability/health fields the spec called for.

   PK convention: int AUTO_INCREMENT to match the rest of this schema (the
   source spec's UUIDs are adapted to int — every other table here uses int).
   ────────────────────────────────────────────────────────────────────────── */

/** One batch of pasted/uploaded LinkedIn URLs to enrich. */
export const linkedinEnrichmentBatches = mysqlTable(
  "linkedin_enrichment_batches",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    uploadedByUserId: int("uploaded_by_user_id").notNull(),
    /** pasted_urls | csv_upload */
    sourceType: varchar("source_type", { length: 32 }).notNull(),
    /** created | validating | validated | queued | running | waiting | completed | failed */
    status: varchar("status", { length: 24 }).default("created").notNull(),
    /** Who queued the run (migration 0216): the account pool it may use. */
    runByUserId: int("run_by_user_id"),
    /** Why a "waiting" batch is waiting: the account limits held a lookup. */
    holdReason: varchar("hold_reason", { length: 300 }),
    heartbeatAt: timestamp("heartbeat_at"),
    totalRows: int("total_rows").default(0).notNull(),
    validRows: int("valid_rows").default(0).notNull(),
    invalidRows: int("invalid_rows").default(0).notNull(),
    matchedRows: int("matched_rows").default(0).notNull(),
    needsReviewRows: int("needs_review_rows").default(0).notNull(),
    failedRows: int("failed_rows").default(0).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    startedAt: timestamp("started_at"),
    completedAt: timestamp("completed_at"),
  },
  (t) => ({
    byWs: index("ix_leb_ws").on(t.workspaceId),
  }),
);
export type LinkedinEnrichmentBatch = typeof linkedinEnrichmentBatches.$inferSelect;

/** One URL row inside a batch: validation, matching, and enrichment status. */
export const linkedinEnrichmentBatchRows = mysqlTable(
  "linkedin_enrichment_batch_rows",
  {
    id: int("id").autoincrement().primaryKey(),
    batchId: int("batch_id").notNull(),
    workspaceId: int("workspaceId").notNull(),
    originalUrl: text("original_url").notNull(),
    normalizedUrl: varchar("normalized_url", { length: 255 }),
    providedFullName: varchar("provided_full_name", { length: 200 }),
    providedFirstName: varchar("provided_first_name", { length: 100 }),
    providedLastName: varchar("provided_last_name", { length: 100 }),
    providedCompany: varchar("provided_company", { length: 200 }),
    providedTitle: varchar("provided_title", { length: 200 }),
    providedEmail: varchar("provided_email", { length: 320 }),
    providedProspectId: int("provided_prospect_id"),
    /** valid | invalid | duplicate */
    validationStatus: varchar("validation_status", { length: 16 }).default("valid").notNull(),
    validationError: varchar("validation_error", { length: 300 }),
    /** exact_match | high_confidence | possible_match | no_match | conflict */
    matchStatus: varchar("match_status", { length: 24 }),
    matchedProspectId: int("matched_prospect_id"),
    matchScore: int("match_score"),
    matchReasons: json("match_reasons"),
    /** Resolved prospect_linkedin_enrichments.id once enrichment is applied. */
    enrichmentId: int("enrichment_id"),
    /** pending | enriched | partially_enriched | failed | no_match | needs_review | skipped */
    rowStatus: varchar("row_status", { length: 24 }).default("pending").notNull(),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byBatch: index("ix_lebr_batch").on(t.batchId),
    byMatched: index("ix_lebr_ws_matched").on(t.workspaceId, t.matchedProspectId),
  }),
);
export type LinkedinEnrichmentBatchRow = typeof linkedinEnrichmentBatchRows.$inferSelect;

/** Per-prospect LinkedIn enrichment record (optional metadata, one per prospect). */
export const prospectLinkedinEnrichments = mysqlTable(
  "prospect_linkedin_enrichments",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    prospectId: int("prospect_id").notNull(),
    linkedinProfileUrl: text("linkedin_profile_url").notNull(),
    linkedinProfileIdentifier: varchar("linkedin_profile_identifier", { length: 200 }),
    linkedinPublicId: varchar("linkedin_public_id", { length: 200 }),
    linkedinFullName: varchar("linkedin_full_name", { length: 200 }),
    linkedinFirstName: varchar("linkedin_first_name", { length: 100 }),
    linkedinLastName: varchar("linkedin_last_name", { length: 100 }),
    linkedinHeadline: varchar("linkedin_headline", { length: 500 }),
    linkedinLocation: varchar("linkedin_location", { length: 200 }),
    linkedinProfileImageUrl: text("linkedin_profile_image_url"),
    linkedinProfileImageAllowed: boolean("linkedin_profile_image_allowed").default(false).notNull(),
    currentTitle: varchar("current_title", { length: 200 }),
    currentCompanyName: varchar("current_company_name", { length: 200 }),
    currentCompanyLinkedinUrl: text("current_company_linkedin_url"),
    currentCompanyDomain: varchar("current_company_domain", { length: 200 }),
    currentCompanyStartDate: date("current_company_start_date"),
    experienceHistoryJson: json("experience_history_json"),
    educationHistoryJson: json("education_history_json"),
    skillsJson: json("skills_json"),
    summaryAbout: text("summary_about"),
    industry: varchar("industry", { length: 120 }),
    languagesJson: json("languages_json"),
    /** exact_match | high_confidence | possible_match | manual | created_new */
    linkedinMatchStatus: varchar("linkedin_match_status", { length: 24 }).default("manual").notNull(),
    linkedinConnectionDegree: varchar("linkedin_connection_degree", { length: 16 }),
    /** pending | enriched | partially_enriched | failed | no_match | blocked_by_policy | source_unavailable | vendor_error | needs_review */
    linkedinDataStatus: varchar("linkedin_data_status", { length: 24 }).default("pending").notNull(),
    /** unipile_linkedin_profile | unipile_sales_navigator | crm_import | user_uploaded_url | manual_user_entry | licensed_enrichment_provider */
    linkedinSourceType: varchar("linkedin_source_type", { length: 40 }).default("unipile_linkedin_profile").notNull(),
    linkedinSourceVendor: varchar("linkedin_source_vendor", { length: 32 }).default("unipile").notNull(),
    linkedinSourceAccountId: varchar("linkedin_source_account_id", { length: 200 }),
    linkedinLastRetrievedAt: timestamp("linkedin_last_retrieved_at"),
    linkedinLastCheckedAt: timestamp("linkedin_last_checked_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byProspect: uniqueIndex("uq_ple_ws_prospect").on(t.workspaceId, t.prospectId),
    byUrl: index("ix_ple_ws_url").on(t.workspaceId, t.linkedinProfileIdentifier),
  }),
);
export type ProspectLinkedinEnrichment = typeof prospectLinkedinEnrichments.$inferSelect;

/** Point-in-time snapshot of the normalized profile, for daily change diffing. */
export const prospectLinkedinFieldSnapshots = mysqlTable(
  "prospect_linkedin_field_snapshots",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    prospectId: int("prospect_id").notNull(),
    enrichmentId: int("enrichment_id").notNull(),
    snapshotHash: varchar("snapshot_hash", { length: 64 }).notNull(),
    snapshotJson: json("snapshot_json").notNull(),
    capturedAt: timestamp("captured_at").defaultNow().notNull(),
  },
  (t) => ({
    byProspect: index("ix_plfs_ws_prospect").on(t.workspaceId, t.prospectId),
  }),
);
export type ProspectLinkedinFieldSnapshot = typeof prospectLinkedinFieldSnapshots.$inferSelect;

/** A single detected field change (the source of the compact UI indicators). */
export const prospectLinkedinFieldChanges = mysqlTable(
  "prospect_linkedin_field_changes",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    prospectId: int("prospect_id").notNull(),
    enrichmentId: int("enrichment_id").notNull(),
    fieldName: varchar("field_name", { length: 64 }).notNull(),
    oldValue: text("old_value"),
    newValue: text("new_value"),
    oldValueHash: varchar("old_value_hash", { length: 64 }),
    newValueHash: varchar("new_value_hash", { length: 64 }),
    /** title_changed | company_changed | location_changed | headline_changed | new_profile_photo | … */
    changeType: varchar("change_type", { length: 40 }).notNull(),
    sourceVendor: varchar("source_vendor", { length: 32 }).default("unipile").notNull(),
    sourceType: varchar("source_type", { length: 40 }).notNull(),
    confidence: decimal("confidence", { precision: 5, scale: 2 }),
    detectedAt: timestamp("detected_at").defaultNow().notNull(),
    acknowledgedAt: timestamp("acknowledged_at"),
    acknowledgedByUserId: int("acknowledged_by_user_id"),
    /** high | medium | low | normal */
    displayPriority: varchar("display_priority", { length: 12 }).default("normal").notNull(),
    isVisible: boolean("is_visible").default(true).notNull(),
  },
  (t) => ({
    byProspect: index("ix_plfc_ws_prospect_detected").on(t.workspaceId, t.prospectId, t.detectedAt),
    byVisible: index("ix_plfc_ws_visible_ack").on(t.workspaceId, t.isVisible, t.acknowledgedAt),
  }),
);
export type ProspectLinkedinFieldChange = typeof prospectLinkedinFieldChanges.$inferSelect;

/** One run of the daily LinkedIn change-check job (per workspace). */
export const linkedinDailyCheckJobs = mysqlTable(
  "linkedin_daily_check_jobs",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    /** pending | running | waiting | completed | failed — one row per workspace per UTC day */
    status: varchar("status", { length: 16 }).default("pending").notNull(),
    /** Why a "waiting" day is waiting (migration 0216): the account limits held a lookup. */
    holdReason: varchar("hold_reason", { length: 300 }),
    checkedCount: int("checked_count").default(0).notNull(),
    changedCount: int("changed_count").default(0).notNull(),
    failedCount: int("failed_count").default(0).notNull(),
    /** manual | scheduled */
    trigger: varchar("trigger", { length: 16 }).default("scheduled").notNull(),
    startedAt: timestamp("started_at"),
    completedAt: timestamp("completed_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_ldcj_ws").on(t.workspaceId),
  }),
);
export type LinkedinDailyCheckJob = typeof linkedinDailyCheckJobs.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   One-click LinkedIn enrichment jobs (migration 0096)

   Prospect-oriented job (NOT URL-upload). The user selects prospects (or "all
   in a list") and clicks Enrich; the orchestrator resolves a lookup strategy
   per prospect (existing URL → name/company lookup → unavailable), retrieves
   via Unipile, auto-matches against the INTENDED prospect, applies, and
   schedules daily monitoring. The URL-upload batch tables stay for the
   advanced/admin import utility.
   ────────────────────────────────────────────────────────────────────────── */

/** One Enrich action (single, bulk, or whole-list). */
export const linkedinEnrichmentJobs = mysqlTable(
  "linkedin_enrichment_jobs",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    triggeredByUserId: int("triggered_by_user_id").notNull(),
    /** people_bulk_action | people_row_action | open_profile_action | full_profile_action | list_bulk_action | list_enrich_all | account_contacts_action | daily_monitoring | manual_admin_run */
    triggerType: varchar("trigger_type", { length: 32 }).notNull(),
    /** queued | running | waiting | completed | failed */
    status: varchar("status", { length: 16 }).default("queued").notNull(),
    /** The run's EnrichOptions (migration 0216), so the queue resumes it the same way. */
    options: json("options"),
    /** Why a "waiting" job is waiting: the account limits held a lookup. */
    holdReason: varchar("hold_reason", { length: 300 }),
    heartbeatAt: timestamp("heartbeat_at"),
    totalProspects: int("total_prospects").default(0).notNull(),
    eligibleCount: int("eligible_count").default(0).notNull(),
    enrichedCount: int("enriched_count").default(0).notNull(),
    skippedCount: int("skipped_count").default(0).notNull(),
    failedCount: int("failed_count").default(0).notNull(),
    needsReviewCount: int("needs_review_count").default(0).notNull(),
    conflictCount: int("conflict_count").default(0).notNull(),
    startedAt: timestamp("started_at"),
    completedAt: timestamp("completed_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_lej_ws").on(t.workspaceId),
  }),
);
export type LinkedinEnrichmentJob = typeof linkedinEnrichmentJobs.$inferSelect;

/** Per-prospect result within an Enrich job. */
export const linkedinEnrichmentJobItems = mysqlTable(
  "linkedin_enrichment_job_items",
  {
    id: int("id").autoincrement().primaryKey(),
    jobId: int("job_id").notNull(),
    workspaceId: int("workspaceId").notNull(),
    prospectId: int("prospect_id").notNull(),
    /** existing_prospect_linkedin_url | crm_imported_linkedin_url | prior_enrichment_linkedin_url | enrichment_provider_linkedin_url | unipile_name_company_lookup | unavailable */
    linkedinLookupStrategy: varchar("linkedin_lookup_strategy", { length: 40 }),
    linkedinUrlUsed: text("linkedin_url_used"),
    /** exact_match | high_confidence | possible_match | no_match | conflict */
    matchStatus: varchar("match_status", { length: 24 }),
    matchScore: int("match_score"),
    /** pending | skipped | retrieving | matched | enriched | needs_review | conflict | failed | blocked_by_policy | unavailable */
    status: varchar("status", { length: 20 }).default("pending").notNull(),
    errorMessage: text("error_message"),
    /** needs_review / conflict: the profile the run found, which "Confirm & apply" applies (migration 0216, audit P8). */
    candidateProfile: json("candidate_profile"),
    startedAt: timestamp("started_at"),
    completedAt: timestamp("completed_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byJob: index("ix_leji_job").on(t.jobId),
    byProspect: index("ix_leji_ws_prospect").on(t.workspaceId, t.prospectId),
  }),
);
export type LinkedinEnrichmentJobItem = typeof linkedinEnrichmentJobItems.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Scoring system — Velocity Priority Score (migration 0097)

   Apollo-style, explainable, configurable fit + priority scoring. Scored
   objects map to existing tables: object_type "person" → prospects/contacts,
   "company" → accounts. score_models + criteria define configurable fit models
   (person / company); the four remaining priority components (intent,
   engagement, data quality, sequence readiness) are computed by built-in
   calculators. The Velocity Priority Score blends all six.
   ────────────────────────────────────────────────────────────────────────── */

export const scoreModels = mysqlTable(
  "score_models",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 160 }).notNull(),
    description: text("description"),
    objectType: mysqlEnum("object_type", ["person", "company"]).notNull(),
    modelType: mysqlEnum("model_type", ["auto", "custom"]).notNull(),
    isPrimary: boolean("is_primary").default(false).notNull(),
    status: mysqlEnum("status", ["draft", "active", "archived"]).default("draft").notNull(),
    impactMode: mysqlEnum("impact_mode", ["label", "numeric"]).default("label").notNull(),
    excellentMin: int("excellent_min").default(80).notNull(),
    goodMin: int("good_min").default(60).notNull(),
    fairMin: int("fair_min").default(35).notNull(),
    notFitMax: int("not_fit_max").default(34).notNull(),
    createdByUserId: int("created_by_user_id").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
    archivedAt: timestamp("archived_at"),
  },
  (t) => ({
    byWs: index("ix_sm_ws").on(t.workspaceId, t.objectType, t.isPrimary),
  }),
);
export type ScoreModel = typeof scoreModels.$inferSelect;

export const scoreCriteriaGroups = mysqlTable(
  "score_criteria_groups",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    scoreModelId: int("score_model_id").notNull(),
    name: varchar("name", { length: 160 }).notNull(),
    description: text("description"),
    maxPoints: int("max_points").notNull(),
    weight: decimal("weight", { precision: 6, scale: 2 }),
    categoryKey: varchar("category_key", { length: 48 }),
    orderIndex: int("order_index").default(0).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byModel: index("ix_scg_model").on(t.workspaceId, t.scoreModelId),
  }),
);
export type ScoreCriteriaGroup = typeof scoreCriteriaGroups.$inferSelect;

export const scoreCriteria = mysqlTable(
  "score_criteria",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    scoreModelId: int("score_model_id").notNull(),
    groupId: int("group_id").notNull(),
    fieldName: varchar("field_name", { length: 80 }).notNull(),
    operator: varchar("operator", { length: 32 }).notNull(),
    valueJson: json("value_json").notNull(),
    points: int("points").notNull(),
    impactLabel: varchar("impact_label", { length: 32 }),
    criterionType: mysqlEnum("criterion_type", ["stackable", "mutually_exclusive", "negative", "disqualifier"]).notNull(),
    categoryKey: varchar("category_key", { length: 48 }),
    isNegative: boolean("is_negative").default(false).notNull(),
    isDisqualifier: boolean("is_disqualifier").default(false).notNull(),
    explanationTemplate: varchar("explanation_template", { length: 400 }),
    orderIndex: int("order_index").default(0).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byModel: index("ix_sc_model").on(t.workspaceId, t.scoreModelId),
    byGroup: index("ix_sc_group").on(t.groupId),
  }),
);
export type ScoreCriterion = typeof scoreCriteria.$inferSelect;

export const scoreResults = mysqlTable(
  "score_results",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    scoreModelId: int("score_model_id").notNull(),
    objectType: mysqlEnum("object_type", ["person", "company"]).notNull(),
    objectId: int("object_id").notNull(),
    rawScore: int("raw_score").notNull(),
    maxPossibleScore: int("max_possible_score").notNull(),
    normalizedScore: decimal("normalized_score", { precision: 6, scale: 2 }).notNull(),
    rating: mysqlEnum("rating", ["excellent", "good", "fair", "not_a_fit"]).notNull(),
    isDisqualified: boolean("is_disqualified").default(false).notNull(),
    disqualificationReasons: json("disqualification_reasons"),
    calculatedAt: timestamp("calculated_at").defaultNow().notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    uniq: uniqueIndex("ix_sr_uniq").on(t.scoreModelId, t.objectType, t.objectId),
    byObject: index("ix_sr_object").on(t.workspaceId, t.objectType, t.objectId),
    byModelScore: index("ix_sr_model_score").on(t.workspaceId, t.scoreModelId, t.normalizedScore),
    byRating: index("ix_sr_rating").on(t.workspaceId, t.rating),
  }),
);
export type ScoreResult = typeof scoreResults.$inferSelect;

export const scoreResultBreakdowns = mysqlTable(
  "score_result_breakdowns",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    scoreResultId: int("score_result_id").notNull(),
    criterionId: int("criterion_id"),
    groupName: varchar("group_name", { length: 160 }).notNull(),
    fieldName: varchar("field_name", { length: 80 }).notNull(),
    matched: boolean("matched").notNull(),
    pointsAwarded: int("points_awarded").notNull(),
    kind: varchar("kind", { length: 16 }).notNull(),
    explanation: varchar("explanation", { length: 400 }).notNull(),
    oldValue: varchar("old_value", { length: 255 }),
    currentValue: varchar("current_value", { length: 255 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byResult: index("ix_srb_result").on(t.scoreResultId),
  }),
);
export type ScoreResultBreakdown = typeof scoreResultBreakdowns.$inferSelect;

export const scoreHistory = mysqlTable(
  "score_history",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    scoreModelId: int("score_model_id").notNull(),
    objectType: mysqlEnum("object_type", ["person", "company"]).notNull(),
    objectId: int("object_id").notNull(),
    previousScore: decimal("previous_score", { precision: 6, scale: 2 }),
    newScore: decimal("new_score", { precision: 6, scale: 2 }).notNull(),
    previousRating: varchar("previous_rating", { length: 16 }),
    newRating: varchar("new_rating", { length: 16 }).notNull(),
    changeReason: varchar("change_reason", { length: 200 }),
    changedAt: timestamp("changed_at").defaultNow().notNull(),
  },
  (t) => ({
    byObject: index("ix_sh_object").on(t.workspaceId, t.objectType, t.objectId, t.changedAt),
  }),
);
export type ScoreHistoryRow = typeof scoreHistory.$inferSelect;

export const priorityScoreResults = mysqlTable(
  "priority_score_results",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    objectType: mysqlEnum("object_type", ["person", "company"]).notNull(),
    objectId: int("object_id").notNull(),
    personFitScore: decimal("person_fit_score", { precision: 6, scale: 2 }),
    companyFitScore: decimal("company_fit_score", { precision: 6, scale: 2 }),
    intentScore: decimal("intent_score", { precision: 6, scale: 2 }),
    engagementScore: decimal("engagement_score", { precision: 6, scale: 2 }),
    dataQualityScore: decimal("data_quality_score", { precision: 6, scale: 2 }),
    sequenceReadinessScore: decimal("sequence_readiness_score", { precision: 6, scale: 2 }),
    priorityScore: decimal("priority_score", { precision: 6, scale: 2 }).notNull(),
    priorityRating: varchar("priority_rating", { length: 16 }).notNull(),
    calculatedAt: timestamp("calculated_at").defaultNow().notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    uniq: uniqueIndex("ix_psr_uniq").on(t.objectType, t.objectId, t.workspaceId),
    byPriority: index("ix_psr_priority").on(t.workspaceId, t.priorityScore),
  }),
);
export type PriorityScoreResult = typeof priorityScoreResults.$inferSelect;

export const scoreRecalculationJobs = mysqlTable(
  "score_recalculation_jobs",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    scoreModelId: int("score_model_id"),
    jobType: varchar("job_type", { length: 32 }).notNull(),
    status: varchar("status", { length: 16 }).notNull(),
    totalRecords: int("total_records").default(0).notNull(),
    processedRecords: int("processed_records").default(0).notNull(),
    failedRecords: int("failed_records").default(0).notNull(),
    startedAt: timestamp("started_at"),
    completedAt: timestamp("completed_at"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byStatus: index("ix_srj_status").on(t.workspaceId, t.status),
  }),
);
export type ScoreRecalculationJob = typeof scoreRecalculationJobs.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Company / Account system (migration 0098)

   Two-layer model: `global_organizations` is the shared company-identity layer;
   the existing `accounts` table is the workspace-account layer (extended above
   with global_organization_id + firmographic/logo/stage columns). Prospects and
   contacts auto-link to accounts + global orgs via CompanyAssociationService.
   ────────────────────────────────────────────────────────────────────────── */

export const globalOrganizations = mysqlTable(
  "global_organizations",
  {
    id: int("id").autoincrement().primaryKey(),
    name: varchar("name", { length: 200 }).notNull(),
    normalizedName: varchar("normalized_name", { length: 200 }).notNull(),
    domain: varchar("domain", { length: 200 }),
    normalizedDomain: varchar("normalized_domain", { length: 200 }),
    websiteUrl: text("website_url"),
    linkedinCompanyUrl: text("linkedin_company_url"),
    industry: varchar("industry", { length: 80 }),
    subIndustry: varchar("sub_industry", { length: 80 }),
    employeeCount: int("employee_count"),
    employeeCountRange: varchar("employee_count_range", { length: 40 }),
    revenue: decimal("revenue", { precision: 16, scale: 2 }),
    revenueRange: varchar("revenue_range", { length: 40 }),
    description: text("description"),
    headquartersCity: varchar("headquarters_city", { length: 80 }),
    headquartersState: varchar("headquarters_state", { length: 80 }),
    headquartersCountry: varchar("headquarters_country", { length: 80 }),
    companyPhone: varchar("company_phone", { length: 40 }),
    foundedYear: int("founded_year"),
    logoUrl: text("logo_url"),
    logoSourceType: varchar("logo_source_type", { length: 32 }),
    logoStatus: varchar("logo_status", { length: 24 }).default("unknown").notNull(),
    dataStatus: varchar("data_status", { length: 16 }).default("partial").notNull(),
    lastEnrichedAt: timestamp("last_enriched_at"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byNormDomain: index("ix_go_norm_domain").on(t.normalizedDomain),
    byNormName: index("ix_go_norm_name").on(t.normalizedName),
  }),
);
export type GlobalOrganization = typeof globalOrganizations.$inferSelect;

export const contactAccountLinks = mysqlTable(
  "contact_account_links",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    /** Person side — a prospect OR a contact (personType distinguishes). */
    personType: varchar("person_type", { length: 12 }).notNull(), // prospect|contact
    personId: int("person_id").notNull(),
    accountId: int("account_id").notNull(),
    globalOrganizationId: int("global_organization_id"),
    relationshipType: varchar("relationship_type", { length: 24 }).notNull(),
    titleAtCompany: varchar("title_at_company", { length: 200 }),
    isCurrent: boolean("is_current").default(true).notNull(),
    sourceType: varchar("source_type", { length: 32 }).notNull(),
    confidence: decimal("confidence", { precision: 6, scale: 2 }),
    linkedAt: timestamp("linked_at").defaultNow().notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byPerson: index("ix_cal_person").on(t.workspaceId, t.personType, t.personId),
    byAccount: index("ix_cal_account").on(t.workspaceId, t.accountId),
  }),
);
export type ContactAccountLink = typeof contactAccountLinks.$inferSelect;

export const organizationDomains = mysqlTable(
  "organization_domains",
  {
    id: int("id").autoincrement().primaryKey(),
    globalOrganizationId: int("global_organization_id").notNull(),
    domain: varchar("domain", { length: 200 }).notNull(),
    normalizedDomain: varchar("normalized_domain", { length: 200 }).notNull(),
    isPrimary: boolean("is_primary").default(false).notNull(),
    sourceType: varchar("source_type", { length: 32 }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byNorm: index("ix_od_norm").on(t.normalizedDomain),
    byOrg: index("ix_od_org").on(t.globalOrganizationId),
  }),
);
export type OrganizationDomain = typeof organizationDomains.$inferSelect;

export const accountDomains = mysqlTable(
  "account_domains",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    accountId: int("account_id").notNull(),
    domain: varchar("domain", { length: 200 }).notNull(),
    normalizedDomain: varchar("normalized_domain", { length: 200 }).notNull(),
    isPrimary: boolean("is_primary").default(false).notNull(),
    sourceType: varchar("source_type", { length: 32 }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byNorm: index("ix_ad_norm").on(t.workspaceId, t.normalizedDomain),
    byAccount: index("ix_ad_account").on(t.accountId),
  }),
);
export type AccountDomain = typeof accountDomains.$inferSelect;

// (organization_locations removed 2026-08-12 — zero readers/writers since
// creation; migration 0158 drops it. Roadmap 5.5 disposition, owner-approved.)

export const organizationTechnologies = mysqlTable(
  "organization_technologies",
  {
    id: int("id").autoincrement().primaryKey(),
    globalOrganizationId: int("global_organization_id").notNull(),
    technologyName: varchar("technology_name", { length: 120 }).notNull(),
    technologyCategory: varchar("technology_category", { length: 80 }),
    sourceType: varchar("source_type", { length: 32 }).notNull(),
    detectedAt: timestamp("detected_at"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byOrg: index("ix_ot_org").on(t.globalOrganizationId) }),
);
export type OrganizationTechnology = typeof organizationTechnologies.$inferSelect;

export const organizationFundingEvents = mysqlTable(
  "organization_funding_events",
  {
    id: int("id").autoincrement().primaryKey(),
    globalOrganizationId: int("global_organization_id").notNull(),
    fundingType: varchar("funding_type", { length: 48 }),
    amount: decimal("amount", { precision: 18, scale: 2 }),
    currency: varchar("currency", { length: 8 }),
    announcedAt: date("announced_at"),
    sourceType: varchar("source_type", { length: 32 }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byOrg: index("ix_ofe_org").on(t.globalOrganizationId) }),
);
export type OrganizationFundingEvent = typeof organizationFundingEvents.$inferSelect;

export const organizationEnrichmentEvents = mysqlTable(
  "organization_enrichment_events",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    accountId: int("account_id"),
    globalOrganizationId: int("global_organization_id"),
    sourceVendor: varchar("source_vendor", { length: 48 }).notNull(),
    sourceType: varchar("source_type", { length: 32 }).notNull(),
    status: varchar("status", { length: 24 }).notNull(),
    fieldsUpdated: json("fields_updated"),
    rawSummary: json("raw_summary"),
    creditsUsed: decimal("credits_used", { precision: 10, scale: 2 }).default("0"),
    enrichedByUserId: int("enriched_by_user_id"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byAccount: index("ix_oee_account").on(t.workspaceId, t.accountId),
  }),
);
export type OrganizationEnrichmentEvent = typeof organizationEnrichmentEvents.$inferSelect;

export const companyLogoAssets = mysqlTable(
  "company_logo_assets",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId"),
    globalOrganizationId: int("global_organization_id"),
    accountId: int("account_id"),
    logoUrl: text("logo_url"),
    sourceType: varchar("source_type", { length: 32 }).notNull(),
    sourceUrl: text("source_url"),
    status: varchar("status", { length: 24 }).notNull(),
    lastVerifiedAt: timestamp("last_verified_at"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byAccount: index("ix_cla_account").on(t.accountId),
    byOrg: index("ix_cla_org").on(t.globalOrganizationId),
  }),
);
export type CompanyLogoAsset = typeof companyLogoAssets.$inferSelect;

// ── Brand identity observations (migration 0152) — one row per provider
//    sighting of an account's brand. The reconciler scores these
//    (observations → score → reconcile → canonical), never newest-wins.
//    Only facts WE derive are stored: names, domains, a constructed CDN URL,
//    hashes. Never provider bytes or expiring icon URLs (Brandfetch terms).
export const brandObservations = mysqlTable(
  "brand_observations",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    accountId: int("account_id").notNull(),
    provider: varchar("provider", { length: 32 }).notNull(),
    rawName: varchar("raw_name", { length: 240 }),
    normalizedName: varchar("normalized_name", { length: 200 }),
    rawDomain: varchar("raw_domain", { length: 200 }),
    normalizedDomain: varchar("normalized_domain", { length: 200 }),
    /** Constructed Logo Link CDN URL (metadata, hotlinked client-side only). */
    logoRef: text("logo_ref"),
    claimed: boolean("claimed").default(false).notNull(),
    /** 0–100, same vocabulary as fieldMerge CONFIDENCE. 0 = no match found. */
    matchConfidence: int("match_confidence").default(0).notNull(),
    matchBasis: varchar("match_basis", { length: 32 }).default("none").notNull(), // domain_exact|name_exact|name_fuzzy|none
    /** Hash of the normalized identity (name|domain) — change detection key. */
    contentHash: varchar("content_hash", { length: 64 }),
    /** Identity hash of the account AS QUERIED — staleness/negative-cache key. */
    queryHash: varchar("query_hash", { length: 64 }),
    evidence: json("evidence"),
    observedAt: timestamp("observed_at").defaultNow().notNull(),
  },
  (t) => ({
    byAccount: index("ix_bo_account").on(t.workspaceId, t.accountId),
    byAccountTime: index("ix_bo_account_time").on(t.accountId, t.observedAt),
  }),
);
export type BrandObservation = typeof brandObservations.$inferSelect;

/**
 * Official-company-name lookup cache (migration 0173). Domain-keyed and
 * workspace-independent: what an organization's own website calls it is a
 * fact about the domain. Consumed by the name-verification sweep, which only
 * rewrites prospect company strings that are slugs of the domain itself.
 * status: pending | verified | unusable (parked/spam/not an org site,
 * terminal for a while) | unreachable (transient, retried sooner).
 */
export const companyNameLookups = mysqlTable(
  "company_name_lookups",
  {
    id: int("id").autoincrement().primaryKey(),
    domain: varchar("domain", { length: 200 }).notNull(),
    status: varchar("status", { length: 16 }).default("pending").notNull(),
    officialName: varchar("officialName", { length: 200 }),
    acronym: varchar("acronym", { length: 40 }),
    confidence: int("confidence").default(0).notNull(),
    evidence: varchar("evidence", { length: 300 }),
    attempts: int("attempts").default(0).notNull(),
    checkedAt: timestamp("checkedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byDomain: uniqueIndex("ux_cnl_domain").on(t.domain),
  }),
);
export type CompanyNameLookup = typeof companyNameLookups.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Website visitor tracking (Migration 0108)

   First-party page-view tracking. A tiny script (served at /v/track.js) posts
   page views to /api/track with the workspace slug as the public key. Visits
   carrying a `vid` param (a lead/contact id embedded in tracked outbound links)
   are attributed to a KNOWN prospect — the honest, provider-free half of the
   "website visitors" surface. High-intent known visits (pricing/demo pages)
   fire an autonomous follow-up task. (Anonymous IP→company de-anonymization
   would require a paid IP-intelligence provider and is intentionally NOT faked.)
   ────────────────────────────────────────────────────────────────────────── */
export const websiteVisits = mysqlTable(
  "website_visits",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    visitorId: varchar("visitorId", { length: 64 }).notNull(),
    path: varchar("path", { length: 1000 }).notNull(),
    referrer: varchar("referrer", { length: 1000 }),
    contactId: int("contactId"),
    leadId: int("leadId"),
    /** A People row named by a signed "p…" id (migration 0343, audit 2026-10-20 F40). */
    prospectId: int("prospectId"),
    /**
     * The link's id was one Velocity signed for this workspace (0343, P5/P88):
     * the visit is that person's. Unsigned, it is a claim anyone could make.
     */
    signed: boolean("signed").default(false).notNull(),
    intent: varchar("intent", { length: 16 }), // low | medium | high
    userAgent: varchar("userAgent", { length: 500 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_wv_ws").on(t.workspaceId, t.createdAt),
    byVisitor: index("ix_wv_visitor").on(t.visitorId),
    byContact: index("ix_wv_contact").on(t.contactId),
    byLead: index("ix_wv_lead").on(t.leadId),
    byProspect: index("ix_wv_prospect").on(t.prospectId),
  }),
);
export type WebsiteVisit = typeof websiteVisits.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Grok voice agents (Migration 0120)

   xAI Voice Agent API integration (docs.x.ai → audio/voice-agent). An agent is
   a configured persona: voice + model + instructions, optionally bound to a
   SIP phone number registered with xAI. Two purposes:
     outbound_outreach    — workspace agent that places automated outreach calls
     callback_receptionist — receives inbound call-backs ON BEHALF OF a team
                             member (ownerUserId); xAI posts realtime.call.incoming
                             to our webhook and the agent answers.
   voice_calls is the call log both directions write into; rows link back to
   CRM records via relatedType/relatedId like tasks do.
   ────────────────────────────────────────────────────────────────────────── */
export const voiceAgents = mysqlTable(
  "voice_agents",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    /** null = shared workspace outreach agent; set = call-back agent answering
     *  on behalf of this team member. */
    ownerUserId: int("ownerUserId"),
    name: varchar("name", { length: 120 }).notNull(),
    purpose: mysqlEnum("purpose", ["outbound_outreach", "callback_receptionist"])
      .default("outbound_outreach")
      .notNull(),
    voice: varchar("voice", { length: 40 }).default("eve").notNull(),
    // Pinned to Think Fast 2.0 (owner 2026-10-04); grok-voice-latest is an
    // alias xAI can move. Migration 0193 moved existing agents over.
    model: varchar("model", { length: 64 }).default("grok-voice-think-fast-2.0").notNull(),
    instructions: text("instructions"),
    /** E.164 number registered with xAI SIP (CreatePhoneNumberV2); null until provisioned. */
    phoneNumber: varchar("phoneNumber", { length: 32 }),
    /** E.164 Plivo number (Migration 0193): outbound calls come from it, and
     *  calls to it are answered by this agent through Velocity. */
    plivoNumber: varchar("plivoNumber", { length: 32 }),
    /** The agent's other Plivo numbers (Migration 0199, 2026-10-06): calls
     *  are shared across all of them; see shared/voiceCapacity.ts. */
    plivoExtraNumbers: json("plivoExtraNumbers"),
    /** Questions an outreach agent works into the conversation, one at a time
     *  (Migration 0198, owner ask 2026-10-06: "more interrogative"). */
    discoveryQuestions: json("discoveryQuestions"),
    /** Webhook signing secret returned once by xAI at number registration (AES-GCM enc). */
    sipWebhookSecretEnc: text("sipWebhookSecretEnc"),
    languageHint: varchar("languageHint", { length: 16 }),
    /** Where calls that need a person go (Migration 0473, owner ask 2026-12-29). Null: the agent takes a message. */
    transferNumber: varchar("transferNumber", { length: 32 }),
    /** Off: only 9 AM-5 PM on weekdays, workspace time, so nobody's phone rings at night. */
    transferAnyTime: boolean("transferAnyTime").default(false).notNull(),
    status: mysqlEnum("status", ["active", "paused"]).default("active").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_va_ws").on(t.workspaceId),
    byOwner: index("ix_va_owner").on(t.ownerUserId),
  }),
);
export type VoiceAgent = typeof voiceAgents.$inferSelect;

export const voiceCalls = mysqlTable(
  "voice_calls",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    agentId: int("agentId").notNull(),
    direction: mysqlEnum("direction", ["outbound", "inbound"]).notNull(),
    toNumber: varchar("toNumber", { length: 32 }),
    fromNumber: varchar("fromNumber", { length: 32 }),
    /** xAI realtime call id (from realtime.call.incoming / outbound create). */
    xaiCallId: varchar("xaiCallId", { length: 128 }),
    status: mysqlEnum("status", ["queued", "ringing", "in_progress", "completed", "failed", "no_answer", "voicemail", "busy", "canceled"])
      .default("queued")
      .notNull(),
    /** Result, note, timing and the start of the transcript, capped at 8,000 characters. */
    outcome: text("outcome"),
    /** The whole transcript (Migration 0471, owner ask 2026-12-29); `outcome` cuts a long call short. */
    transcript: longtext("transcript"),
    /** Putting the caller through (Migration 0473): the states are in services/callTransfer.ts. */
    transferStatus: varchar("transferStatus", { length: 16 }),
    transferTo: varchar("transferTo", { length: 32 }),
    transferReason: varchar("transferReason", { length: 300 }),
    transferAt: timestamp("transferAt"),
    transferAnsweredAt: timestamp("transferAnsweredAt"),
    /** Seconds the AI agent was on, when a person took over: what counts toward the daily minutes. Null: the whole call. */
    agentSec: int("agentSec"),
    /** The message the caller left with the agent (Migration 0472; services/callMessage.ts). */
    message: json("message"),
    /** When that message became a task and a notice: once per call. */
    messageFiledAt: timestamp("messageFiledAt"),
    /** What the call was about, read after it ended (shared/callInsights.ts CallInsights). */
    insights: json("insights"),
    /** pending | working | done | skipped | failed; null on calls from before 0471. */
    insightsState: varchar("insightsState", { length: 16 }),
    insightsTries: int("insightsTries").default(0).notNull(),
    /** When the last attempt began: a reading cut off by a restart is picked up again. */
    insightsAt: timestamp("insightsAt"),
    /** Migration 0193 — Plivo calls. `provider` null = the original xAI SIP line. */
    provider: varchar("provider", { length: 16 }),
    /**
     * The workspace whose phone account carried the call, when another one
     * lends the agent (Migration 0501; services/lentVoiceAgents). Null: its own.
     */
    viaWorkspaceId: int("viaWorkspaceId"),
    plivoCallUuid: varchar("plivoCallUuid", { length: 64 }),
    /** The approved outbound request this call carried out. */
    requestId: int("requestId"),
    /** The meeting booked on this call, if any. */
    meetingId: int("meetingId"),
    /** What came of it: CALL_RESULTS in services/voiceCallScript.ts. */
    result: varchar("result", { length: 24 }),
    /**
     * A test call (Migration 0197, owner ask 2026-10-05: "a way to Test a
     * call any time"): who asked for it. The agent treats them as the
     * person called (their name and email), so nothing reaches a prospect.
     */
    testedByUserId: int("testedByUserId"),
    /** A test call playing this person (Migration 0198): their company, role,
     *  research and history, but the tester's phone and email. */
    testAsProspectId: int("testAsProspectId"),
    /** CRM link, same shape as tasks: account|contact|lead|opportunity|prospect. */
    relatedType: varchar("relatedType", { length: 24 }),
    relatedId: int("relatedId"),
    /** Rep on whose behalf the call happened (callback owner / outreach initiator). */
    userId: int("userId"),
    durationSec: int("durationSec"),
    startedAt: timestamp("startedAt"),
    endedAt: timestamp("endedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_vc_ws").on(t.workspaceId, t.createdAt),
    byAgent: index("ix_vc_agent").on(t.agentId),
    byXaiCall: index("ix_vc_xai").on(t.xaiCallId),
    byPlivoCall: index("ix_vc_plivo").on(t.plivoCallUuid),
    byVia: index("ix_vc_via").on(t.viaWorkspaceId, t.startedAt),
  }),
);
export type VoiceCall = typeof voiceCalls.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   AI call requests (Migration 0193)

   Owner ask 2026-10-04: outbound AI calls "need to be gated and not
   autonomous … approved, in batches and/or 1 by 1. This needs to book
   meetings." A person queues people to call (a draft per person); an
   approver approves them, one or many, confirming consent; the dialer places
   approved calls inside the person's calling hours. Nothing dials without an
   approval on the row.
   ────────────────────────────────────────────────────────────────────────── */
export const voiceCallRequests = mysqlTable(
  "voice_call_requests",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    agentId: int("agentId").notNull(),
    /** The person (People / prospects table). */
    prospectId: int("prospectId").notNull(),
    /** E.164, normalised when queued. */
    toNumber: varchar("toNumber", { length: 20 }).notNull(),
    personName: varchar("personName", { length: 160 }),
    company: varchar("company", { length: 200 }),
    email: varchar("email", { length: 320 }),
    /** The person's zone (from their state), else the workspace's. Calling hours are in it. */
    timezone: varchar("timezone", { length: 64 }).notNull(),
    /** What the agent is told about this person: shown to, and editable by, the approver. */
    callNotes: text("callNotes"),
    /** Whose calendar a meeting books on. */
    ownerUserId: int("ownerUserId"),
    status: mysqlEnum("status", ["draft", "approved", "dialing", "done", "rejected", "skipped"]).default("draft").notNull(),
    statusReason: varchar("statusReason", { length: 240 }),
    consentConfirmedByUserId: int("consentConfirmedByUserId"),
    consentConfirmedAt: timestamp("consentConfirmedAt"),
    approvedByUserId: int("approvedByUserId"),
    approvedAt: timestamp("approvedAt"),
    createdByUserId: int("createdByUserId"),
    voiceCallId: int("voiceCallId"),
    attempts: int("attempts").default(0).notNull(),
    lastAttemptAt: timestamp("lastAttemptAt"),
    /** Copied from the call: booked | not_interested | call_back | do_not_call | no_decision | voicemail | no_answer | busy | failed. */
    result: varchar("result", { length: 24 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWsStatus: index("ix_vcr_ws_status").on(t.workspaceId, t.status),
    byProspect: index("ix_vcr_prospect").on(t.prospectId),
  }),
);
export type VoiceCallRequest = typeof voiceCallRequests.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Knowledge base (Migration 0194)

   Owner ask 2026-10-05: "attach pdfs to provide full product/service/
   pricing/etc. knowledge to the agent and to inform the AI generated outputs
   (emails, etc.) in general". One per workspace: documents (PDF, text, a web
   page) become plain-text chunks; services/knowledgeBase.ts ranks them for a
   question or a writer's prompt and hands the best to the model.
   ────────────────────────────────────────────────────────────────────────── */
export const knowledgeDocuments = mysqlTable(
  "knowledge_documents",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    title: varchar("title", { length: 200 }).notNull(),
    sourceType: mysqlEnum("sourceType", ["pdf", "text", "url"]).notNull(),
    /** The page a `url` document was read from. */
    sourceUrl: text("sourceUrl"),
    /** Where the original file is kept (storage key), when it is kept. */
    storageKey: varchar("storageKey", { length: 500 }),
    mimeType: varchar("mimeType", { length: 100 }),
    sizeBytes: int("sizeBytes"),
    pageCount: int("pageCount"),
    charCount: int("charCount"),
    chunkCount: int("chunkCount"),
    status: mysqlEnum("status", ["processing", "ready", "failed"]).default("processing").notNull(),
    error: varchar("error", { length: 500 }),
    /** Off = kept but not used by any AI. */
    enabled: boolean("enabled").default(true).notNull(),
    /** The product it is about, for writing about that one alone; null = the whole company's (0490). */
    productId: int("productId"),
    uploadedByUserId: int("uploadedByUserId"),
    /** A web page: when it was last read, when that was last tried, and when it last said something else (0500). */
    readAt: timestamp("readAt"),
    triedAt: timestamp("triedAt"),
    changedAt: timestamp("changedAt"),
    contentHash: varchar("contentHash", { length: 64 }),
    /** Read again every week. */
    keepFresh: boolean("keepFresh").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ byWs: index("ix_kd_ws").on(t.workspaceId) }),
);
export type KnowledgeDocument = typeof knowledgeDocuments.$inferSelect;

export const knowledgeChunks = mysqlTable(
  "knowledge_chunks",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    documentId: int("documentId").notNull(),
    ordinal: int("ordinal").notNull(),
    page: int("page"),
    content: text("content").notNull(),
  },
  (t) => ({
    byWsDoc: index("ix_kc_ws_doc").on(t.workspaceId, t.documentId),
  }),
);
export type KnowledgeChunk = typeof knowledgeChunks.$inferSelect;

/**
 * What a person wrote about the company (productId null) or one product: one
 * text per topic (shared/knowledgeTopics.ts), and any number of questions with
 * their answers. Migration 0500; services/knowledgeFacts.ts.
 */
export const knowledgeFacts = mysqlTable(
  "knowledge_facts",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    productId: int("productId"),
    /** A topic's key, or `question`. */
    topic: varchar("topic", { length: 24 }).notNull(),
    question: varchar("question", { length: 300 }),
    body: text("body").notNull(),
    /** in_use | off */
    state: varchar("state", { length: 12 }).default("in_use").notNull(),
    /** One text per topic: "<productId or 0>:<topic>". Null for a question. */
    slot: varchar("slot", { length: 60 }),
    sourceDocumentId: int("sourceDocumentId"),
    sourceNote: varchar("sourceNote", { length: 255 }),
    createdByUserId: int("createdByUserId"),
    updatedByUserId: int("updatedByUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    bySlot: uniqueIndex("ux_kf_slot").on(t.workspaceId, t.slot),
    byProduct: index("ix_kf_ws_product").on(t.workspaceId, t.productId),
  }),
);
export type KnowledgeFact = typeof knowledgeFacts.$inferSelect;

/** Numbers that must never be called again (asked on a call, or added by hand). Migration 0193. */
export const callSuppressions = mysqlTable(
  "call_suppressions",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    /** E.164. */
    phone: varchar("phone", { length: 20 }).notNull(),
    reason: varchar("reason", { length: 32 }).notNull(), // asked_on_call | manual
    prospectId: int("prospectId"),
    createdByUserId: int("createdByUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    uniq: uniqueIndex("ux_cs_ws_phone").on(t.workspaceId, t.phone),
  }),
);
export type CallSuppression = typeof callSuppressions.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Saved reports (Migration 0121) — the /reports builder's saved definitions.
   `config` is the full report spec: { object, columns[], filters[], groupBy?,
   aggregate?, sort?, limit } — validated server-side against per-object
   column whitelists in server/routers/reports.ts (never raw SQL from input).
   ────────────────────────────────────────────────────────────────────────── */
export const savedReports = mysqlTable(
  "saved_reports",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    ownerUserId: int("ownerUserId").notNull(),
    name: varchar("name", { length: 160 }).notNull(),
    object: varchar("object", { length: 32 }).notNull(), // deals|leads|prospects|contacts|activities
    config: json("config").notNull(),
    /* Scheduling (migration 0122) — emailed via the SYSTEM sender. */
    scheduleFreq: mysqlEnum("scheduleFreq", ["none", "daily", "weekly", "monthly"]).default("none").notNull(),
    scheduleRecipients: text("scheduleRecipients"), // comma-separated emails
    scheduleLastSentAt: timestamp("scheduleLastSentAt"),
    /* The last send attempt and how it went (migration 0410, audit 2026-10-20 F45). */
    scheduleLastAttemptAt: timestamp("scheduleLastAttemptAt"),
    /** "sent" | "failed" */
    scheduleLastResult: varchar("scheduleLastResult", { length: 16 }),
    scheduleLastError: varchar("scheduleLastError", { length: 500 }),
    scheduleLastSentTo: int("scheduleLastSentTo"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ byWs: index("ix_sr_ws").on(t.workspaceId) }),
);
export type SavedReport = typeof savedReports.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Saved searches (migration 0185) — the People picker's saved searches.

   They were React state (People.tsx) that died on the next navigation, so one
   never survived an F5, let alone a second device: "Save as new search" wrote
   a row into useState and nothing else.

   PER USER AND PRIVATE. `ownerUserId` is the boundary, so every read and write
   is scoped by workspaceId AND ownerUserId. Sharing is deliberately NOT built
   — it needs an owner name on the row, an edit-permission rule and a
   departed-member story — which makes the create sheet's "Visibility and
   sharing: Restricted" row true rather than decorative.

   `config` is the PAGE's UI state — { columns: ColumnKey[], filters: {…},
   sort: { field, dir } } — validated by the zod mirror in
   server/routers/savedSearches.ts and re-checked on the way out by
   normalizeViewConfig (client/src/components/usip/people/savedSearchConfig.ts).
   It is NOT prospects.list's input: People.tsx translates (missingEmail →
   hasEmail:false, the promoted tri-state → a boolean) and the stored shape is
   the UI side of that.

   `surface` is carried so Companies/Deals can adopt the picker without a
   second migration; only "people" is written today.

   NOT record_lists (above): a LIST is a hand-picked set of records, a SAVED
   SEARCH is a query. One word apart, routinely confused.
   ────────────────────────────────────────────────────────────────────────── */
export const savedSearches = mysqlTable(
  "saved_searches",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    ownerUserId: int("ownerUserId").notNull(),
    surface: varchar("surface", { length: 16 }).default("people").notNull(),
    name: varchar("name", { length: 160 }).notNull(),
    config: json("config").notNull(),
    /** Stamped on apply; the client restores max(lastAppliedAt) on load. A
     *  timestamp rather than an isDefault flag: one UPDATE, no clearing pass,
     *  and two rows can never both claim to be the default. */
    lastAppliedAt: timestamp("lastAppliedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ byOwner: index("ix_ss_ws_owner").on(t.workspaceId, t.ownerUserId, t.surface) }),
);
export type SavedSearchRow = typeof savedSearches.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Optimisation recommendations (migration 0127)

   The single store for every "here's a tweak worth making" proposal the system
   produces, across ALL modules — sequences, messaging, sourcing, voice, CRM,
   ICP, SDR coaching. One table rather than per-module stores so the approve /
   dismiss / apply / attribute lifecycle is written once and every module
   inherits it.

   Two design rules that make later auto-apply possible at all:

   1. `proposedValue` is a MACHINE-APPLICABLE patch, not prose. "Consider
      shorter subject lines" cannot be applied by code; {"subject": "..."} can.
      `currentValue` is captured alongside it so a change can be reverted and so
      the UI can show a real before/after diff.
   2. `evidence` + `sampleSize` + `confidence` travel WITH the proposal. A
      recommendation with no evidence is an opinion; the UI shows the sample
      size on every card so a suggestion drawn from 3 sends can never look as
      authoritative as one drawn from 300.

   `resultDelta` is filled after a change is applied (the attribution pass) so
   the system can tell whether its own advice helped — and revert it if not.

   NOTE on dedupe: recommendations are deduped by check-then-insert in code, NOT
   a unique index. MySQL treats NULLs as distinct in unique indexes, and
   `scopeId` is NULL for global-scope rows, so a unique index would silently let
   duplicate global recommendations through. See the same trap in
   email_suppressions.
   ────────────────────────────────────────────────────────────────────────── */
export const optimizationRecommendations = mysqlTable(
  "optimization_recommendations",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    module: mysqlEnum("module", [
      "sequences", "messaging", "sourcing", "voice", "crm", "icp", "sdr_coaching",
    ]).notNull(),
    /** What the proposal targets. `global` = workspace-wide, scopeId NULL. */
    scopeType: mysqlEnum("scopeType", ["global", "campaign", "sequence", "source", "step"])
      .default("global").notNull(),
    scopeId: int("scopeId"),
    /** Human label for the target, so the card reads without extra lookups. */
    scopeLabel: varchar("scopeLabel", { length: 160 }),
    /** Stable machine key for the proposal type, e.g. `retire_dead_step`. */
    kind: varchar("kind", { length: 64 }).notNull(),
    title: varchar("title", { length: 240 }).notNull(),
    rationale: text("rationale"),
    /** {metric, value, comparison, …} — what the claim rests on. */
    evidence: json("evidence"),
    sampleSize: int("sampleSize").default(0).notNull(),
    confidence: mysqlEnum("confidence", ["low", "medium", "high"]).default("low").notNull(),
    currentValue: json("currentValue"),
    proposedValue: json("proposedValue"),
    status: mysqlEnum("status", [
      "pending", "approved", "applied", "dismissed", "reverted", "superseded",
    ]).default("pending").notNull(),
    appliedAt: timestamp("appliedAt"),
    appliedByUserId: int("appliedByUserId"),
    dismissedAt: timestamp("dismissedAt"),
    dismissedByUserId: int("dismissedByUserId"),
    /** Before/after metric window, written by the attribution pass. */
    resultDelta: json("resultDelta"),
    /** `rules` | `llm` — how this proposal was produced. */
    generatedBy: varchar("generatedBy", { length: 40 }).default("rules").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byWs: index("ix_optrec_ws").on(t.workspaceId, t.status),
    byScope: index("ix_optrec_scope").on(t.workspaceId, t.module, t.scopeType, t.scopeId),
  }),
);
export type OptimizationRecommendation = typeof optimizationRecommendations.$inferSelect;

/* ─── Microsoft Graph: OneNote + OneDrive (migration 0149) ─────────────────
 * Per-USER connections — Unipile bridges mail only, so Notes/Files ride
 * Velocity's own Graph OAuth app. refreshTokenEnc is AES-256-GCM via
 * _core/crypto; the access token is never persisted (refreshed on demand). */
export const graphConnections = mysqlTable(
  "graph_connections",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(),
    msEmail: varchar("msEmail", { length: 320 }),
    refreshTokenEnc: text("refreshTokenEnc"),
    scopes: varchar("scopes", { length: 500 }),
    status: varchar("status", { length: 20 }).default("active").notNull(),
    onenoteNotebookId: varchar("onenoteNotebookId", { length: 191 }),
    onenoteSyncedAt: timestamp("onenoteSyncedAt"),
    lastSyncResult: json("lastSyncResult"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ uqWsUser: uniqueIndex("uq_graph_ws_user").on(t.workspaceId, t.userId) }),
);
export type GraphConnection = typeof graphConnections.$inferSelect;

/** OneDrive items linked to CRM records (contact/lead/account/opportunity). */
export const recordFiles = mysqlTable(
  "record_files",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    relatedType: varchar("relatedType", { length: 30 }).notNull(),
    relatedId: int("relatedId").notNull(),
    source: varchar("source", { length: 20 }).default("onedrive").notNull(),
    driveItemId: varchar("driveItemId", { length: 191 }),
    name: varchar("name", { length: 512 }).notNull(),
    webUrl: text("webUrl"),
    sizeBytes: bigint("sizeBytes", { mode: "number" }),
    addedByUserId: int("addedByUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byRecord: index("idx_record_files_rec").on(t.workspaceId, t.relatedType, t.relatedId) }),
);
export type RecordFile = typeof recordFiles.$inferSelect;

/** Note activity ↔ OneNote page mapping — what makes the two-way sync
 *  idempotent instead of re-creating pages/notes on every run. */
export const onenoteLinks = mysqlTable(
  "onenote_links",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    activityId: int("activityId").notNull(),
    pageId: varchar("pageId", { length: 191 }).notNull(),
    lastPushedAt: timestamp("lastPushedAt"),
    lastPulledAt: timestamp("lastPulledAt"),
  },
  (t) => ({
    uqActivity: uniqueIndex("uq_onenote_activity").on(t.activityId),
    uqPage: uniqueIndex("uq_onenote_page").on(t.workspaceId, t.pageId),
  }),
);
export type OnenoteLink = typeof onenoteLinks.$inferSelect;

/* ──────────────────────────────────────────────────────────────────────────
   Research — markets and the sectors inside them (migration 0201). Owner plan
   2026-10-14: each workspace researches any number of industries; the research
   drives targeting, the Revenue Engine and the AI writers. The content shape
   and its cleaning rules live in shared/researchShape.ts. Nothing here is ever
   shared between workspaces.
   ────────────────────────────────────────────────────────────────────────── */
export const researchMarkets = mysqlTable(
  "research_markets",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    name: varchar("name", { length: 160 }).notNull(),
    tagline: varchar("tagline", { length: 300 }),
    /** {headline, lede} */
    overview: json("overview"),
    openQuestions: json("openQuestions"),
    /** [{name, why}] — sectors worth researching next. */
    suggestedSectors: json("suggestedSectors"),
    /** [{term, definition, source}] */
    glossary: json("glossary"),
    /** [{name, category, positioning, pricing, url}] */
    competitors: json("competitors"),
    /** [{title, url}] */
    sources: json("sources"),
    /** Downstream imports only (migration 0205): {stats, funders} — market statistics and the funders' public rules. */
    extras: json("extras"),
    status: mysqlEnum("status", ["draft", "researched", "verified"]).default("draft").notNull(),
    source: mysqlEnum("source", ["manual", "ai", "downstream"]).default("manual").notNull(),
    sourceRef: varchar("sourceRef", { length: 300 }),
    /** Bumped on every save; a save names the revision it started from. */
    revision: int("revision").default(1).notNull(),
    createdByUserId: int("createdByUserId"),
    updatedByUserId: int("updatedByUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ byWs: index("ix_rm_ws").on(t.workspaceId) }),
);
export type ResearchMarket = typeof researchMarkets.$inferSelect;

export const researchSectors = mysqlTable(
  "research_sectors",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    marketId: int("marketId").notNull(),
    name: varchar("name", { length: 160 }).notNull(),
    shortName: varchar("shortName", { length: 60 }),
    tagline: varchar("tagline", { length: 300 }),
    summary: text("summary"),
    status: mysqlEnum("status", ["draft", "researched", "verified"]).default("draft").notNull(),
    /** The date the research describes. */
    asOf: date("asOf", { mode: "string" }),
    /** {reach, money, pain, fit, access}, each 1–5 or null */
    scores: json("scores"),
    /** {roles, painPoints} */
    buyers: json("buyers"),
    /** {titles, industries, geographies, keywords, employeeMin, employeeMax, organizationTypes, exclude} */
    targeting: json("targeting"),
    /** {leadWith, avoid, vocabulary, sampleOpening} */
    messaging: json("messaging"),
    /** {marketSize, moneyFlow, programs, buying, obligations, helpers, policyWatch} */
    facts: json("facts"),
    openQuestions: json("openQuestions"),
    sources: json("sources"),
    source: mysqlEnum("source", ["manual", "ai", "downstream"]).default("manual").notNull(),
    sourceRef: varchar("sourceRef", { length: 300 }),
    revision: int("revision").default(1).notNull(),
    createdByUserId: int("createdByUserId"),
    updatedByUserId: int("updatedByUserId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ byMarket: index("ix_rs_ws_market").on(t.workspaceId, t.marketId) }),
);
export type ResearchSector = typeof researchSectors.$inferSelect;

/** Every saved version of a market or sector: who saved it, when, and what changed. */
export const researchRevisions = mysqlTable(
  "research_revisions",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    entityType: mysqlEnum("entityType", ["market", "sector"]).notNull(),
    entityId: int("entityId").notNull(),
    revision: int("revision").notNull(),
    /** The full content as saved (MarketContent or SectorContent). */
    data: json("data").notNull(),
    /** Top-level parts that differ from the version before. */
    changed: json("changed"),
    /** "Created", "Edited", "Restored version 3", later "AI research" or "Downstream import". */
    note: varchar("note", { length: 200 }),
    savedByUserId: int("savedByUserId"),
    savedAt: timestamp("savedAt").defaultNow().notNull(),
  },
  (t) => ({ byEntity: index("ix_rr_entity").on(t.workspaceId, t.entityType, t.entityId, t.revision) }),
);
export type ResearchRevision = typeof researchRevisions.$inferSelect;

/**
 * One AI research run (migration 0202): a market or sector researched on the
 * web with the workspace's own Anthropic key. The run writes a DRAFT here and
 * nothing else; a person reviews it and saves the parts they want into the
 * market or sector (owner plan 2026-10-14: research informs, a person decides).
 */
export const researchJobs = mysqlTable(
  "research_jobs",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(),
    kind: mysqlEnum("kind", ["market", "sector"]).notNull(),
    /** For a sector run, its market; for a market refresh, the market. */
    marketId: int("marketId"),
    /** For a sector refresh, the sector; null when researching a new one. */
    sectorId: int("sectorId"),
    subject: varchar("subject", { length: 160 }).notNull(),
    focus: text("focus"),
    status: mysqlEnum("status", ["queued", "running", "done", "failed", "cancelled"]).default("queued").notNull(),
    model: varchar("model", { length: 64 }).notNull(),
    /** [{at, line}] — what the run has done so far, for the page to show. */
    progress: json("progress"),
    /** The web-researched brief, with source links. */
    brief: mediumtext("brief"),
    /** [{title, url}] every page the run searched or read. */
    sources: json("sources"),
    /** {content, personas?} — the cleaned draft for review. */
    draft: json("draft"),
    /** What the cleaning removed: personal data, links the research never opened. */
    dropped: json("dropped"),
    inputTokens: int("inputTokens").default(0).notNull(),
    outputTokens: int("outputTokens").default(0).notNull(),
    cacheWriteTokens: int("cacheWriteTokens").default(0).notNull(),
    cacheReadTokens: int("cacheReadTokens").default(0).notNull(),
    searches: int("searches").default(0).notNull(),
    fetches: int("fetches").default(0).notNull(),
    costUsd: decimal("costUsd", { precision: 10, scale: 4 }).default("0").notNull(),
    /** Migration 0361 (audit F8): the cost the person set this run to stay under; null = none (older runs). */
    costCeilingUsd: decimal("costCeilingUsd", { precision: 10, scale: 4 }),
    error: varchar("error", { length: 500 }),
    startedAt: timestamp("startedAt"),
    finishedAt: timestamp("finishedAt"),
    outcome: mysqlEnum("outcome", ["accepted", "discarded"]),
    reviewedByUserId: int("reviewedByUserId"),
    reviewedAt: timestamp("reviewedAt"),
    /** Taken off the Research page (migration 0207). Still on record, and still counted toward the day's runs. */
    removedAt: timestamp("removedAt"),
    removedByUserId: int("removedByUserId"),
    /** What a save created or updated. */
    resultType: mysqlEnum("resultType", ["market", "sector"]),
    resultId: int("resultId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byUser: index("ix_rj_ws_user").on(t.workspaceId, t.userId, t.createdAt),
    byWs: index("ix_rj_ws").on(t.workspaceId, t.createdAt),
  }),
);
export type ResearchJob = typeof researchJobs.$inferSelect;

/**
 * Which Downstream workspaces feed this Velocity workspace (Research phase 5,
 * migration 0205). A file imports only into a workspace it is linked to; each
 * link keeps this company's own targeting settings and whether the file's
 * seller layer (product messaging written for one company) is theirs.
 */
export const downstreamLinks = mysqlTable(
  "downstream_links",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    /** The Downstream app's address (normalized source.url). */
    sourceUrl: varchar("sourceUrl", { length: 500 }).notNull(),
    downstreamWorkspaceId: varchar("downstreamWorkspaceId", { length: 120 }).notNull(),
    downstreamWorkspaceName: varchar("downstreamWorkspaceName", { length: 200 }).notNull(),
    kind: varchar("kind", { length: 40 }),
    status: mysqlEnum("status", ["active", "paused"]).default("active").notNull(),
    /** "seller" | "market", from the last import. */
    audience: varchar("audience", { length: 16 }),
    useSellerMessaging: boolean("useSellerMessaging").default(false).notNull(),
    /** DownstreamLinkSettings (shared/downstreamMap). */
    settings: json("settings"),
    /** The research market this link's imports land in. */
    marketId: int("marketId"),
    lastImportAt: timestamp("lastImportAt"),
    lastImportedByUserId: int("lastImportedByUserId"),
    lastFileHash: varchar("lastFileHash", { length: 64 }),
    lastExportedAt: varchar("lastExportedAt", { length: 40 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ byWs: index("ix_dl_ws").on(t.workspaceId, t.downstreamWorkspaceId) }),
);
export type DownstreamLink = typeof downstreamLinks.$inferSelect;

/**
 * What an import created in Velocity, by Downstream ref (migration 0205). The
 * ref is Downstream's stable id; the hash is of what the import last WROTE, so
 * a re-import of the same file changes nothing, and a record someone edited in
 * Velocity since (writtenRevision moved, or the persona's fields changed) is
 * shown as a conflict instead of being overwritten.
 */
export const researchExternalRefs = mysqlTable(
  "research_external_refs",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    linkId: int("linkId").notNull(),
    ref: varchar("ref", { length: 300 }).notNull(),
    kind: mysqlEnum("kind", ["market", "sector", "persona", "account"]).notNull(),
    velocityId: int("velocityId").notNull(),
    /** Downstream's revision of the item when it was last imported. */
    revision: int("revision"),
    contentHash: varchar("contentHash", { length: 64 }).notNull(),
    /** The Velocity record's revision right after the import wrote it (markets, sectors). */
    writtenRevision: int("writtenRevision"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ byLink: index("ix_rer_link").on(t.workspaceId, t.linkId, t.kind) }),
);
export type ResearchExternalRef = typeof researchExternalRefs.$inferSelect;

/**
 * Errors the browser reported (audit 2026-10-20, F49; migration 0320): window
 * errors, unhandled rejections and error-boundary catches, scrubbed of emails,
 * query strings and tokens (server/clientErrors.ts). Kept 30 days.
 */
export const clientErrors = mysqlTable(
  "client_errors",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    /** 0 for a visitor to a public page. */
    userId: int("userId").notNull(),
    /** error | rejection | boundary from a browser; server | visitor from failedCalls.ts */
    kind: varchar("kind", { length: 16 }).notNull(),
    message: varchar("message", { length: 500 }).notNull(),
    stack: text("stack"),
    /** The page's path, never its query string; for "server" and "visitor", the call's name. */
    path: varchar("path", { length: 255 }),
    release: varchar("release", { length: 40 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byWsCreated: index("ix_ce_ws_created").on(t.workspaceId, t.createdAt) }),
);
export type ClientErrorRow = typeof clientErrors.$inferSelect;

/**
 * Elsie Assist: each user's own settings for the pane (Migration 0442,
 * shared/elsieAssist.ts): open or closed, and the kinds of suggestion they
 * asked her to stop. A table of its own, not a column on `users`: every
 * signed-in request reads `users`, and the migration runs after the server
 * starts.
 */
export const elsieAssistPrefs = mysqlTable("elsie_assist_prefs", {
  userId: int("userId").primaryKey(),
  prefs: json("prefs"), // { open: boolean, muted: string[] }
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

/**
 * Introductions (MissionForge review I1-I3, migration 0452): who introduced
 * whom, from which email, and what came of it. "suggested" rows are spotted
 * in the inbox (services/introductions.ts detectIntroduction) and wait for
 * a person to confirm or dismiss them; "open" is confirmed; "replied" once
 * the reply has gone. Never sends anything by itself.
 */
export const introductions = mysqlTable(
  "introductions",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    introducerName: varchar("introducerName", { length: 200 }),
    introducerEmail: varchar("introducerEmail", { length: 320 }),
    introducerContactId: int("introducerContactId"),
    introducedName: varchar("introducedName", { length: 200 }),
    introducedEmail: varchar("introducedEmail", { length: 320 }),
    introducedTitle: varchar("introducedTitle", { length: 200 }),
    introducedCompany: varchar("introducedCompany", { length: 200 }),
    introducedContactId: int("introducedContactId"),
    accountId: int("accountId"),
    opportunityId: int("opportunityId"),
    emailReplyId: int("emailReplyId"),
    subject: varchar("subject", { length: 500 }),
    summary: text("summary"),
    source: varchar("source", { length: 16 }).default("inbox").notNull(), // inbox | pasted | manual
    status: varchar("status", { length: 16 }).default("suggested").notNull(), // suggested | open | replied | dismissed
    introducedAt: timestamp("introducedAt").defaultNow().notNull(),
    repliedAt: timestamp("repliedAt"),
    createdBy: int("createdBy"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({
    byStatus: index("ix_intro_ws_status").on(t.workspaceId, t.status),
    byIntroduced: index("ix_intro_ws_email").on(t.workspaceId, t.introducedEmail),
  }),
);

/**
 * A stage move suggested from a client's email (migration 0454, MissionForge
 * review E4): waits as "suggested" until someone accepts or dismisses it, or
 * is "applied" straight away when the Deals dial is on Auto.
 */
export const stageSuggestions = mysqlTable(
  "stage_suggestions",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    opportunityId: int("opportunityId").notNull(),
    fromStage: varchar("fromStage", { length: 60 }).notNull(),
    toStage: varchar("toStage", { length: 60 }).notNull(),
    signal: varchar("signal", { length: 16 }).default("other").notNull(), // meeting | proposal | terms | other
    quote: varchar("quote", { length: 500 }),
    reason: varchar("reason", { length: 300 }),
    source: varchar("source", { length: 16 }).default("email").notNull(),
    emailReplyId: int("emailReplyId"),
    status: varchar("status", { length: 16 }).default("suggested").notNull(), // suggested | applied | dismissed
    decidedBy: int("decidedBy"),
    decidedAt: timestamp("decidedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byDeal: index("ix_stage_sugg_deal").on(t.workspaceId, t.opportunityId, t.status),
    byReply: index("ix_stage_sugg_reply").on(t.workspaceId, t.emailReplyId),
  }),
);

/** Each Follow-up Autopilot draft, keyed so it is written once (migration 0453). */
export const followUpDrafts = mysqlTable(
  "follow_up_drafts",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    key: varchar("key", { length: 160 }).notNull(),
    kind: varchar("kind", { length: 16 }).notNull(), // meeting | proposal | quiet
    draftId: int("draftId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byKey: uniqueIndex("uq_follow_up_key").on(t.workspaceId, t.key),
  }),
);

/** Each time a playbook was started, and what it made (migration 0467; server/routers/playbooks.ts). */
export const playbookRuns = mysqlTable(
  "playbook_runs",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    playbook: varchar("playbook", { length: 40 }).notNull(), // shared/playbooks PLAYBOOK_KEYS
    name: varchar("name", { length: 200 }).notNull(),
    madeType: varchar("madeType", { length: 20 }).notNull(), // tasks | sequence | campaign | drafts
    madeId: int("madeId"), // the sequence or campaign; null for tasks and drafts
    people: int("people").default(0).notNull(),
    startedByUserId: int("startedByUserId").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byWs: index("ix_playbook_runs_ws").on(t.workspaceId, t.createdAt) }),
);

/**
 * Companies the In the news playbook found (services/companyNews.ts): one line
 * a company and audience, with the story as the feed published it. A story used
 * in a campaign keeps that campaign's id and the people written to about it.
 */
export const newsCompanies = mysqlTable(
  "news_companies",
  {
    id: int("id").autoincrement().primaryKey(),
    workspaceId: int("workspaceId").notNull(),
    audience: varchar("audience", { length: 20 }).notNull(), // "s12" a sector, "p4" a persona
    company: varchar("company", { length: 200 }).notNull(), // as the headline names it
    companyKey: varchar("companyKey", { length: 200 }).notNull(), // orgName(company).key
    state: varchar("state", { length: 40 }), // for a name other places share: which one the story is about; null = not known yet
    kind: varchar("kind", { length: 12 }).notNull(), // shared/companyNews NEWS_KINDS
    headline: varchar("headline", { length: 400 }).notNull(),
    url: varchar("url", { length: 1000 }).notNull(),
    publisher: varchar("publisher", { length: 160 }),
    publishedAt: timestamp("publishedAt").notNull(),
    searchedAt: timestamp("searchedAt"), // people were looked for there: once
    searchRunId: int("searchRunId"), // the prospect_search_runs row that did it
    campaignId: int("campaignId"), // the campaign that opens on it
    people: json("people"), // People ids put into that campaign
    createdByUserId: int("createdByUserId").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({
    byPublished: index("ix_news_companies_ws").on(t.workspaceId, t.publishedAt),
    byCampaign: index("ix_news_companies_campaign").on(t.workspaceId, t.campaignId),
  }),
);
