/**
 * Raw-SQL migration runner.
 *
 * WHY THIS EXISTS
 * ---------------
 * The Drizzle journal (drizzle/meta/_journal.json) was frozen at migration
 * 0047. Several newer SQL files (0048–0053) were committed without matching
 * journal/snapshot entries, so `drizzle-kit migrate` silently skipped them on
 * production. This broke Tour Builder (tours.pageKey missing), Guided Tours,
 * and parts of the Help Center.
 *
 * APPROACH
 * --------
 * Rather than reading SQL files from the filesystem at runtime (which is
 * fragile because the CWD on Railway may not contain the drizzle/ directory),
 * the critical SQL is embedded here as TypeScript string constants. They are
 * bundled directly into dist/index.js and are always available.
 *
 * HOW IT RUNS
 * -----------
 * Call runRawMigrations() as a fire-and-forget task AFTER server.listen().
 * Never await it at startup — some DDL (ALTER TABLE on large tables) can take
 * seconds to minutes and must not block the healthcheck.
 *
 * The runner is idempotent: it tracks applied migrations in a
 * __manus_migrations__ table and skips already-applied ones.
 */
import mysql, { type Connection, type RowDataPacket } from "mysql2/promise";

const TRACKING_TABLE = "__manus_migrations__";

// MySQL error codes treated as "already applied" — silently skip.
// 1050: ER_TABLE_EXISTS_ERROR
// 1060: ER_DUP_FIELDNAME (column already exists)
// 1061: ER_DUP_KEYNAME   (index already exists)
// 1091: ER_CANT_DROP_FIELD_OR_KEY
// 1146: ER_NO_SUCH_TABLE
// 1826: ER_FK_DUP_NAME
const TOLERATED_ERRNOS = new Set([1050, 1060, 1061, 1091, 1146, 1826]);

// Hard cap: if the entire run takes longer than this, abort.
const TOTAL_TIMEOUT_MS = 180_000; // 3 minutes

// ---------------------------------------------------------------------------
// Embedded SQL migrations (in application order)
// ---------------------------------------------------------------------------

/** Exported for server/rawMigrationColumns.test.ts, which checks every column they name. */
export const MIGRATIONS: Array<{ name: string; statements: string[] }> = [
  // ── 0048: Clodura prospect tables ─────────────────────────────────────────
  {
    name: "0048_clodura_prospects.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`prospects\` (
        \`id\` int AUTO_INCREMENT NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`clodura_person_id\` varchar(64) UNIQUE,
        \`clodura_org_id\` varchar(64),
        \`clodura_synced_at\` timestamp,
        \`firstName\` varchar(80) NOT NULL,
        \`lastName\` varchar(80) NOT NULL,
        \`title\` varchar(120),
        \`seniority\` varchar(64),
        \`functional_area\` varchar(64),
        \`linkedin_url\` text,
        \`email\` varchar(320),
        \`phone\` varchar(40),
        \`city\` varchar(80),
        \`state\` varchar(80),
        \`country\` varchar(80),
        \`company\` varchar(200),
        \`company_domain\` varchar(200),
        \`industry\` varchar(80),
        \`email_status\` varchar(20),
        \`email_revealed_at\` timestamp,
        \`phone_revealed_at\` timestamp,
        \`linked_contact_id\` int,
        \`createdAt\` timestamp NOT NULL DEFAULT (now()),
        \`updatedAt\` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
        CONSTRAINT \`prospects_id\` PRIMARY KEY(\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      // CREATE INDEX IF NOT EXISTS is not supported on MySQL < 8.0.3 — use plain, tolerate errno 1061.
      `CREATE INDEX \`ix_pro_ws\` ON \`prospects\` (\`workspaceId\`)`,
      // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
      `ALTER TABLE \`contacts\` ADD COLUMN \`source_prospect_id\` int`,
      `ALTER TABLE \`contacts\` ADD COLUMN \`clodura_person_id\` varchar(64)`,
      `ALTER TABLE \`contacts\` ADD COLUMN \`clodura_org_id\` varchar(64)`,
      `ALTER TABLE \`contacts\` ADD COLUMN \`functional_area\` varchar(64)`,
      `ALTER TABLE \`contacts\` ADD COLUMN \`industry\` varchar(80)`,
      `ALTER TABLE \`contacts\` ADD COLUMN \`company_domain\` varchar(200)`,
      `ALTER TABLE \`contacts\` ADD COLUMN \`company_employee_size\` varchar(40)`,
      `ALTER TABLE \`contacts\` ADD COLUMN \`company_revenue\` varchar(40)`,
      `ALTER TABLE \`contacts\` ADD COLUMN \`company_founded_year\` int`,
      `ALTER TABLE \`contacts\` ADD COLUMN \`company_phone\` varchar(40)`,
      `ALTER TABLE \`contacts\` ADD COLUMN \`company_city\` varchar(80)`,
      `ALTER TABLE \`contacts\` ADD COLUMN \`company_state\` varchar(80)`,
      `ALTER TABLE \`contacts\` ADD COLUMN \`company_country\` varchar(80)`,
      `ALTER TABLE \`contacts\` ADD COLUMN \`enriched_at\` timestamp`,
      `ALTER TABLE \`contacts\` ADD COLUMN \`enrichment_status\` varchar(20)`,
      `ALTER TABLE \`contacts\` ADD COLUMN \`enrichment_confidence\` varchar(20)`,
      `ALTER TABLE \`contacts\` ADD COLUMN \`manually_edited_fields\` json DEFAULT ('[]')`,
    ],
  },

  // ── 0049: Opportunity suggested stage ─────────────────────────────────────
  {
    name: "0049_opp_suggested_stage.sql",
    statements: [
      // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
      `ALTER TABLE \`opportunities\` ADD COLUMN \`suggestedStage\` varchar(80)`,
      `ALTER TABLE \`opportunities\` ADD COLUMN \`suggestedStageReason\` text`,
      `ALTER TABLE \`opportunities\` ADD COLUMN \`suggestedStageAt\` timestamp`,
    ],
  },

  // ── 0050: AI features columns ─────────────────────────────────────────────
  {
    name: "0050_ai_features.sql",
    statements: [
      // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
      `ALTER TABLE \`workspaces\` ADD COLUMN \`aiEnabled\` tinyint(1) NOT NULL DEFAULT 1`,
      `ALTER TABLE \`workspaces\` ADD COLUMN \`aiModel\` varchar(80)`,
      `ALTER TABLE \`workspaces\` ADD COLUMN \`aiProvider\` varchar(40)`,
      `ALTER TABLE \`workspaces\` ADD COLUMN \`aiApiKey\` varchar(500)`,
      `ALTER TABLE \`workspaces\` ADD COLUMN \`aiSystemPrompt\` text`,
      `ALTER TABLE \`contacts\` ADD COLUMN \`aiSummary\` text`,
      `ALTER TABLE \`contacts\` ADD COLUMN \`aiSummarizedAt\` timestamp`,
      `ALTER TABLE \`opportunities\` ADD COLUMN \`aiInsight\` text`,
    ],
  },

  // ── 0051: Help Center + Tours tables ──────────────────────────────────────
  {
    name: "0051_help_and_tours.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`help_categories\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`name\` varchar(120) NOT NULL,
        \`slug\` varchar(120) NOT NULL,
        \`icon\` varchar(80),
        \`sortOrder\` int NOT NULL DEFAULT 0,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        UNIQUE INDEX \`uq_hc_ws_slug\` (\`workspaceId\`, \`slug\`),
        INDEX \`ix_hc_ws\` (\`workspaceId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`help_articles\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`categoryId\` int,
        \`title\` varchar(300) NOT NULL,
        \`slug\` varchar(300) NOT NULL,
        \`body\` longtext NOT NULL,
        \`status\` enum('draft','published') NOT NULL DEFAULT 'draft',
        \`tags\` json,
        \`pageKey\` varchar(120),
        \`viewCount\` int NOT NULL DEFAULT 0,
        \`helpfulYes\` int NOT NULL DEFAULT 0,
        \`helpfulNo\` int NOT NULL DEFAULT 0,
        \`createdBy\` int,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        UNIQUE INDEX \`uq_ha_ws_slug\` (\`workspaceId\`, \`slug\`),
        INDEX \`ix_ha_ws\` (\`workspaceId\`),
        INDEX \`ix_ha_cat\` (\`categoryId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`help_search_log\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`userId\` int NOT NULL,
        \`query\` varchar(500) NOT NULL,
        \`resultsCount\` int NOT NULL DEFAULT 0,
        \`clickedResultId\` int,
        \`satisfied\` tinyint(1),
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_hsl_ws\` (\`workspaceId\`),
        INDEX \`ix_hsl_user\` (\`userId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`ai_help_conversations\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`userId\` int NOT NULL,
        \`startedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`lastMessageAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_ahc_ws_user\` (\`workspaceId\`, \`userId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`ai_help_messages\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`conversationId\` int NOT NULL,
        \`role\` enum('user','assistant') NOT NULL,
        \`body\` text NOT NULL,
        \`citedArticleIds\` json,
        \`confidence\` decimal(5,2),
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_ahm_conv\` (\`conversationId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`tours\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`name\` varchar(200) NOT NULL,
        \`description\` text,
        \`type\` enum('onboarding','feature','whats_new','custom') NOT NULL DEFAULT 'feature',
        \`roleTags\` json,
        \`estimatedMinutes\` int NOT NULL DEFAULT 3,
        \`prerequisiteTourId\` int,
        \`status\` enum('draft','published') NOT NULL DEFAULT 'draft',
        \`createdBy\` int,
        \`pageKey\` varchar(120),
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_tours_ws\` (\`workspaceId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`tour_steps\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`tourId\` int NOT NULL,
        \`sortOrder\` int NOT NULL DEFAULT 0,
        \`targetSelector\` varchar(500),
        \`targetDataTourId\` varchar(200),
        \`title\` varchar(300) NOT NULL,
        \`bodyMarkdown\` text,
        \`visualTreatment\` enum('spotlight','pulse','arrow','coach') NOT NULL DEFAULT 'spotlight',
        \`advanceCondition\` enum('next_button','element_clicked','form_field_filled','route_changed','custom_event') NOT NULL DEFAULT 'next_button',
        \`advanceConfig\` json,
        \`skipAllowed\` tinyint(1) NOT NULL DEFAULT 1,
        \`backAllowed\` tinyint(1) NOT NULL DEFAULT 1,
        \`branchingRules\` json,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_ts_tour\` (\`tourId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`user_tour_progress\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`userId\` int NOT NULL,
        \`tourId\` int NOT NULL,
        \`status\` enum('not_started','in_progress','completed','skipped') NOT NULL DEFAULT 'not_started',
        \`currentStep\` int NOT NULL DEFAULT 0,
        \`startedAt\` timestamp,
        \`completedAt\` timestamp,
        \`lastResumedAt\` timestamp,
        PRIMARY KEY (\`id\`),
        UNIQUE INDEX \`uq_utp_user_tour\` (\`userId\`, \`tourId\`),
        INDEX \`ix_utp_ws\` (\`workspaceId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`user_learning_preferences\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`userId\` int NOT NULL,
        \`showCoachMascot\` tinyint(1) NOT NULL DEFAULT 1,
        \`showProactiveHints\` tinyint(1) NOT NULL DEFAULT 1,
        \`completedOnboarding\` tinyint(1) NOT NULL DEFAULT 0,
        \`preferredTourSpeed\` enum('slow','normal','fast') NOT NULL DEFAULT 'normal',
        \`dontShowHints\` tinyint(1) NOT NULL DEFAULT 0,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        UNIQUE INDEX \`uq_ulp_ws_user\` (\`workspaceId\`, \`userId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`help_article_feedback\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`articleId\` int NOT NULL,
        \`userId\` int NOT NULL,
        \`helpful\` tinyint(1) NOT NULL,
        \`comment\` text,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_haf_article\` (\`articleId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`tour_achievements\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`userId\` int NOT NULL,
        \`tourId\` int NOT NULL,
        \`badge\` varchar(120),
        \`earnedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_ta_ws_user\` (\`workspaceId\`, \`userId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    ],
  },

  // ── 0053: Help articles extras ────────────────────────────────────────────
  {
    name: "0053_help_articles_extras.sql",
    statements: [
      // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
      `ALTER TABLE \`help_articles\` ADD COLUMN \`readingTimeMinutes\` int NULL`,
      `ALTER TABLE \`help_articles\` ADD COLUMN \`pageKeys\` json NULL`,
      // MODIFY COLUMN for enum extension — tolerated if already has 'archived'
      `ALTER TABLE \`help_articles\` MODIFY COLUMN \`status\` enum('draft','published','archived') NOT NULL DEFAULT 'draft'`,
    ],
  },

  // ── 0054: Tour step routeTo column ────────────────────────────────────────
  {
    name: "0054_tour_step_route.sql",
    statements: [
      // Plain ADD COLUMN — IF NOT EXISTS is not supported on MySQL < 8.0.3.
      // errno 1060 (ER_DUP_FIELDNAME) is in TOLERATED_ERRNOS so re-runs are safe.
      `ALTER TABLE \`tour_steps\` ADD COLUMN \`routeTo\` varchar(200) NULL`,
    ],
  },

  // ── 0055: Mindmaps ────────────────────────────────────────────────────────
  {
    name: "0055_mindmaps.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`mindmaps\` (
        \`id\` int NOT NULL AUTO_INCREMENT PRIMARY KEY,
        \`workspaceId\` int NOT NULL,
        \`name\` varchar(240) NOT NULL,
        \`description\` text NULL,
        \`createdByUserId\` int NOT NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX \`ix_mindmap_ws\` (\`workspaceId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`mindmap_nodes\` (
        \`id\` varchar(64) NOT NULL PRIMARY KEY,
        \`mindmapId\` int NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`type\` enum('root','topic','subtopic','task','note','idea') NOT NULL DEFAULT 'topic',
        \`label\` varchar(240) NOT NULL,
        \`notes\` text NULL,
        \`posX\` int NOT NULL DEFAULT 0,
        \`posY\` int NOT NULL DEFAULT 0,
        \`color\` varchar(30) NULL,
        \`parentId\` varchar(64) NULL,
        \`linkedEntityType\` varchar(30) NULL,
        \`linkedEntityId\` int NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX \`ix_mmnode_map\` (\`mindmapId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`mindmap_edges\` (
        \`id\` varchar(64) NOT NULL PRIMARY KEY,
        \`mindmapId\` int NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`source\` varchar(64) NOT NULL,
        \`target\` varchar(64) NOT NULL,
        \`label\` varchar(120) NULL,
        INDEX \`ix_mmedge_map\` (\`mindmapId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    ],
  },

  // ── 0056: BYOK AI provider credentials ─────────────────────────────────────
  // Plain ADD COLUMNs; errno 1060 (ER_DUP_FIELDNAME) is tolerated for re-runs.
  // API key columns hold AES-256-GCM ciphertext — never raw keys.
  {
    name: "0056_byok_ai_credentials.sql",
    statements: [
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`anthropicApiKeyEnc\` text NULL`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`openaiApiKeyEnc\` text NULL`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`geminiApiKeyEnc\` text NULL`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`anthropicModel\` varchar(128) NULL`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`openaiModel\` varchar(128) NULL`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`geminiModel\` varchar(128) NULL`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`aiDefaultProvider\` varchar(32) NULL`,
    ],
  },

  // ── 0057: Unipile bridge column on sending_accounts + calendar_accounts ───
  // Plain ADD COLUMN unipileAccountId — errno 1060 (ER_DUP_FIELDNAME) is
  // tolerated for re-runs. The previous iteration of this migration also
  // ran MODIFY COLUMN to widen the provider enum with 'unipile_microsoft',
  // but that triggered MySQL strict-mode errno 1265 "Data truncated for
  // column 'provider' at row 1" on production data. The architecture was
  // changed instead to reuse existing enum values for bridged rows, so
  // those MODIFYs are no longer needed.
  {
    name: "0057_unipile_bridge.sql",
    statements: [
      `ALTER TABLE \`sending_accounts\` ADD COLUMN \`unipileAccountId\` varchar(64) NULL`,
      `ALTER TABLE \`calendar_accounts\` ADD COLUMN \`unipileAccountId\` varchar(64) NULL`,
    ],
  },
  // ── 0058: Unipile email webhook cache ────────────────────────────────────
  // Local write-through cache populated by POST /api/unipile/mail-webhook.
  // Used by UnipileMailAdapter as a fallback when /emails returns items=0,
  // and as the canonical real-time source going forward.
  {
    name: "0058_unipile_emails_cache.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`unipile_emails_cache\` (
        \`id\` int AUTO_INCREMENT NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`unipileAccountId\` varchar(200) NOT NULL,
        \`emailId\` varchar(200) NOT NULL,
        \`threadId\` varchar(200),
        \`providerMessageId\` varchar(500),
        \`subject\` text,
        \`fromName\` varchar(320),
        \`fromEmail\` varchar(320),
        \`toJson\` json,
        \`ccJson\` json,
        \`bccJson\` json,
        \`replyToJson\` json,
        \`bodyHtml\` text,
        \`bodyPlain\` text,
        \`attachmentsJson\` json,
        \`foldersJson\` json,
        \`role\` varchar(40),
        \`hasAttachments\` boolean NOT NULL DEFAULT false,
        \`readDate\` timestamp NULL,
        \`inReplyToId\` varchar(200),
        \`emailDate\` timestamp NULL,
        \`origin\` varchar(20),
        \`trackingId\` varchar(200),
        \`lastEvent\` varchar(30),
        \`rawJson\` json,
        \`createdAt\` timestamp NOT NULL DEFAULT (now()),
        \`updatedAt\` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
        CONSTRAINT \`unipile_emails_cache_id\` PRIMARY KEY(\`id\`),
        CONSTRAINT \`uq_uec_emailid\` UNIQUE (\`emailId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_uec_account_date\` ON \`unipile_emails_cache\` (\`workspaceId\`, \`unipileAccountId\`, \`emailDate\`)`,
      `CREATE INDEX \`ix_uec_thread\` ON \`unipile_emails_cache\` (\`threadId\`)`,
    ],
  },
  // ── 0059: Schema drift catch-up ──────────────────────────────────────────
  // The embedded port of 0050_ai_features.sql shipped only a fraction of
  // the original SQL (just aiSummary on contacts + aiInsight on
  // opportunities). The rest — relStrength on contacts, churnRisk on
  // customers, aiNextAction on leads, aiPrice on quotes, aiAutoSend on
  // workspace_settings, and three new AI tables — never made it to prod
  // and silently broke INSERT contacts ("Unknown column 'relStrengthScore'")
  // plus SELECT workspace_settings ("Unknown column 'aiAutoSendEnabled'").
  //
  // Clodura enrichment tables (jobs/history/settings) were also referenced
  // by the schema and worker code but had no migration. Adding them here
  // stops the "Table 'usip.clodura_enrichment_jobs' doesn't exist" loop in
  // the background enrichment worker.
  //
  // All statements use ADD COLUMN / CREATE TABLE IF NOT EXISTS and rely on
  // the runner's TOLERATED_ERRNOS set (1050/1060/1061) so re-runs are safe.
  {
    name: "0059_schema_drift_catchup.sql",
    statements: [
      // contacts: relationship strength (was section 3 of 0050)
      `ALTER TABLE \`contacts\` ADD COLUMN \`relStrengthScore\` int`,
      `ALTER TABLE \`contacts\` ADD COLUMN \`relStrengthLabel\` varchar(16)`,
      `ALTER TABLE \`contacts\` ADD COLUMN \`relStrengthAt\` timestamp NULL`,
      // customers: churn risk (was section 1 of 0050)
      `ALTER TABLE \`customers\` ADD COLUMN \`churnRiskScore\` int`,
      `ALTER TABLE \`customers\` ADD COLUMN \`churnRiskLabel\` varchar(16)`,
      `ALTER TABLE \`customers\` ADD COLUMN \`churnRiskRationale\` text`,
      `ALTER TABLE \`customers\` ADD COLUMN \`churnRiskScoredAt\` timestamp NULL`,
      // leads: next-action suggestion (was section 2 of 0050)
      `ALTER TABLE \`leads\` ADD COLUMN \`aiNextAction\` varchar(40)`,
      `ALTER TABLE \`leads\` ADD COLUMN \`aiNextActionNote\` text`,
      `ALTER TABLE \`leads\` ADD COLUMN \`aiNextActionAt\` timestamp NULL`,
      // quotes: AI pricing (was section 4 of 0050)
      `ALTER TABLE \`quotes\` ADD COLUMN \`aiPriceMin\` decimal(14,2)`,
      `ALTER TABLE \`quotes\` ADD COLUMN \`aiPriceMax\` decimal(14,2)`,
      `ALTER TABLE \`quotes\` ADD COLUMN \`aiDiscountCeil\` decimal(5,2)`,
      `ALTER TABLE \`quotes\` ADD COLUMN \`aiPriceRationale\` text`,
      `ALTER TABLE \`quotes\` ADD COLUMN \`aiPriceScoredAt\` timestamp NULL`,
      // workspace_settings: auto-send toggle (was section 5 of 0050)
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`aiAutoSendEnabled\` boolean NOT NULL DEFAULT FALSE`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`aiAutoSendScoreMin\` int NOT NULL DEFAULT 70`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`aiAutoSendConfidenceMin\` int NOT NULL DEFAULT 75`,
      // ai_workflow_suggestions (was section 6 of 0050)
      `CREATE TABLE IF NOT EXISTS \`ai_workflow_suggestions\` (
        \`id\` int AUTO_INCREMENT NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`title\` varchar(200) NOT NULL,
        \`description\` text NOT NULL,
        \`triggerType\` varchar(60) NOT NULL,
        \`triggerConfig\` json NOT NULL,
        \`conditions\` json NOT NULL,
        \`actions\` json NOT NULL,
        \`dismissed\` boolean NOT NULL DEFAULT FALSE,
        \`appliedRuleId\` int,
        \`generatedAt\` timestamp NOT NULL DEFAULT (now()),
        CONSTRAINT \`ai_workflow_suggestions_id\` PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_aiws_ws\` ON \`ai_workflow_suggestions\` (\`workspaceId\`)`,
      // forecast_ai_commentary (was section 7 of 0050)
      `CREATE TABLE IF NOT EXISTS \`forecast_ai_commentary\` (
        \`id\` int AUTO_INCREMENT NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`periodLabel\` varchar(20) NOT NULL,
        \`commentary\` text NOT NULL,
        \`highlights\` json,
        \`generatedAt\` timestamp NOT NULL DEFAULT (now()),
        CONSTRAINT \`forecast_ai_commentary_id\` PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_fac_ws\` ON \`forecast_ai_commentary\` (\`workspaceId\`, \`periodLabel\`)`,
      // mailbox_ai_triage (was section 8 of 0050)
      `CREATE TABLE IF NOT EXISTS \`mailbox_ai_triage\` (
        \`id\` int AUTO_INCREMENT NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`accountId\` int NOT NULL,
        \`threadId\` varchar(255) NOT NULL,
        \`triageLabel\` varchar(20) NOT NULL,
        \`confidence\` int NOT NULL DEFAULT 80,
        \`rationale\` text,
        \`labelledAt\` timestamp NOT NULL DEFAULT (now()),
        CONSTRAINT \`mailbox_ai_triage_id\` PRIMARY KEY (\`id\`),
        CONSTRAINT \`uq_triage\` UNIQUE (\`workspaceId\`, \`accountId\`, \`threadId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_triage_ws\` ON \`mailbox_ai_triage\` (\`workspaceId\`, \`accountId\`)`,
      // clodura_enrichment_jobs — referenced by background worker but never
      // had a migration. Worker run failures appear once a minute in logs.
      `CREATE TABLE IF NOT EXISTS \`clodura_enrichment_jobs\` (
        \`id\` int AUTO_INCREMENT NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`contact_id\` int NOT NULL,
        \`trigger\` varchar(20) NOT NULL,
        \`identifier_set\` json NOT NULL,
        \`confidence\` varchar(20),
        \`status\` varchar(20) NOT NULL DEFAULT 'pending',
        \`credits_consumed\` int DEFAULT 0,
        \`raw_response\` json,
        \`raw_response_purged_at\` timestamp NULL,
        \`requested_by\` int,
        \`requested_at\` timestamp NOT NULL DEFAULT (now()),
        \`completed_at\` timestamp NULL,
        \`error\` text,
        CONSTRAINT \`clodura_enrichment_jobs_id\` PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_cej_contact\` ON \`clodura_enrichment_jobs\` (\`contact_id\`)`,
      `CREATE INDEX \`ix_cej_status\` ON \`clodura_enrichment_jobs\` (\`status\`, \`requested_at\`)`,
      `CREATE INDEX \`ix_cej_ws\` ON \`clodura_enrichment_jobs\` (\`workspaceId\`)`,
      // contact_enrichment_history (companion to clodura_enrichment_jobs)
      `CREATE TABLE IF NOT EXISTS \`contact_enrichment_history\` (
        \`id\` int AUTO_INCREMENT NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`contact_id\` int NOT NULL,
        \`enrichment_job_id\` int,
        \`field_name\` varchar(80) NOT NULL,
        \`old_value\` text,
        \`new_value\` text,
        \`applied_by\` int,
        \`applied_at\` timestamp NOT NULL DEFAULT (now()),
        \`source\` varchar(40) NOT NULL DEFAULT 'clodura_enrich',
        CONSTRAINT \`contact_enrichment_history_id\` PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_ceh_contact\` ON \`contact_enrichment_history\` (\`contact_id\`, \`applied_at\`)`,
      `CREATE INDEX \`ix_ceh_ws\` ON \`contact_enrichment_history\` (\`workspaceId\`)`,
      // clodura_enrichment_settings (per-workspace knobs)
      `CREATE TABLE IF NOT EXISTS \`clodura_enrichment_settings\` (
        \`workspaceId\` int NOT NULL,
        \`auto_enrich_on_create\` boolean NOT NULL DEFAULT FALSE,
        \`scheduled_reenrich_enabled\` boolean NOT NULL DEFAULT FALSE,
        \`stale_threshold_days\` int NOT NULL DEFAULT 90,
        \`daily_budget_cap\` int NOT NULL DEFAULT 1500,
        \`updated_by\` int,
        \`updated_at\` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
        CONSTRAINT \`clodura_enrichment_settings_workspaceId\` PRIMARY KEY (\`workspaceId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    ],
  },

  // ── 0060: Per-user email signature override ───────────────────────────────
  // Adds users.emailSignature so each rep can override the workspace
  // default (workspaceSettings.emailSignature). Send path prefers the
  // user value when present, otherwise falls back to the workspace value.
  {
    name: "0060_user_email_signature.sql",
    statements: [
      `ALTER TABLE \`users\` ADD COLUMN \`emailSignature\` text`,
    ],
  },

  // ── 0061: Track which sending account dispatched each emailDraft ─────────
  // Needed by the pool-aware send-resolution path: enforcing per-account
  // dailySendLimit requires knowing which account each sent draft used.
  {
    name: "0061_email_drafts_sending_account.sql",
    statements: [
      `ALTER TABLE \`email_drafts\` ADD COLUMN \`sendingAccountId\` int`,
      `CREATE INDEX \`ix_ed_sending_account\` ON \`email_drafts\` (\`sendingAccountId\`)`,
    ],
  },

  // ── 0062: Schema-drift audit pass — three items missed by earlier ports ──
  // 1. clodura_reveal_jobs (was in 0048 SQL but not ported into rawMigrations).
  //    Inserted into by the Clodura "Reveal email/phone" buttons; without
  //    the table those mutations would 500.
  // 2. clodura_saved_searches (also from 0048, also missed). Used by the
  //    Prospects page's saved-filter chips.
  // 3. opportunity_intelligence.suggestedStage + suggestedStageRationale.
  //    Original 0049 SQL added these to opportunity_intelligence; the
  //    rawMigrations port mistakenly added different-named columns on
  //    `opportunities` instead. Schema.ts references opportunity_intelligence
  //    so any reader of those fields gets undefined.
  {
    name: "0062_drift_audit_pass.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`clodura_reveal_jobs\` (
        \`id\` int AUTO_INCREMENT NOT NULL,
        \`tracking_id\` varchar(128) NOT NULL,
        \`prospect_id\` int NOT NULL,
        \`kind\` varchar(10) NOT NULL,
        \`status\` varchar(20) NOT NULL DEFAULT 'pending',
        \`requested_by\` int,
        \`requested_at\` timestamp NOT NULL DEFAULT (now()),
        \`completed_at\` timestamp NULL,
        \`error\` text,
        CONSTRAINT \`clodura_reveal_jobs_id\` PRIMARY KEY(\`id\`),
        CONSTRAINT \`uq_crj_tracking\` UNIQUE (\`tracking_id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_crj_prospect\` ON \`clodura_reveal_jobs\` (\`prospect_id\`)`,
      `CREATE INDEX \`ix_crj_tracking\` ON \`clodura_reveal_jobs\` (\`tracking_id\`)`,

      `CREATE TABLE IF NOT EXISTS \`clodura_saved_searches\` (
        \`id\` int AUTO_INCREMENT NOT NULL,
        \`user_id\` int NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`name\` varchar(120),
        \`filters\` json NOT NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT (now()),
        \`updatedAt\` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
        CONSTRAINT \`clodura_saved_searches_id\` PRIMARY KEY(\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_css_user\` ON \`clodura_saved_searches\` (\`user_id\`, \`workspaceId\`)`,

      `ALTER TABLE \`opportunity_intelligence\` ADD COLUMN \`suggestedStage\` varchar(64)`,
      `ALTER TABLE \`opportunity_intelligence\` ADD COLUMN \`suggestedStageRationale\` text`,
    ],
  },

  // ── 0063: emailDrafts.stepIndex for per-step sequence analytics ──────────
  // Without this we can't reconstruct which sequence step a draft was
  // created for after the enrollment.currentStep advances. Populated by
  // the sequence engine at draft-creation time.
  {
    name: "0063_email_drafts_step_index.sql",
    statements: [
      `ALTER TABLE \`email_drafts\` ADD COLUMN \`stepIndex\` int`,
      `CREATE INDEX \`ix_ed_seq_step\` ON \`email_drafts\` (\`sequenceId\`, \`stepIndex\`)`,
    ],
  },

  // ── 0064: clodura_search_cache table ─────────────────────────────────────
  // Another 0048-era table that wasn't ported into rawMigrations — the
  // Clodura "Search Clodura" panel writes here to memoize query results,
  // and threw "Failed query ... clodura_search_cache" on every search.
  // Composite PK on (cache_key, workspaceId) so the same hashed query
  // in different tenants doesn't collide.
  {
    name: "0064_clodura_search_cache.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`clodura_search_cache\` (
        \`cache_key\` varchar(128) NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`response\` json NOT NULL,
        \`cached_at\` timestamp NOT NULL DEFAULT (now()),
        CONSTRAINT \`clodura_search_cache_pk\` PRIMARY KEY (\`cache_key\`, \`workspaceId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_csc_ws_cached\` ON \`clodura_search_cache\` (\`workspaceId\`, \`cached_at\`)`,
    ],
  },

  // ── 0065: prospects enrichment + domain scrape cache ─────────────────────
  // Backs the new contact-info scraper (server/services/scraper). Adds:
  //   - prospects.email_verified_at   — when we last ran Reoon on this row
  //   - prospects.enrichment_data     — full scraper output (emails/phones/
  //                                     socials found + Reoon verifications)
  //   - domain_scrape_cache table     — 30-day memoization of company-site
  //                                     scrapes so popular domains aren't
  //                                     re-fetched per-prospect
  // ALTER TABLE ... ADD COLUMN errors on dup (1060) are in TOLERATED_ERRNOS,
  // so re-runs are safe without explicit IF NOT EXISTS dancing.
  {
    name: "0065_prospects_enrichment.sql",
    statements: [
      `ALTER TABLE \`prospects\` ADD COLUMN \`email_verified_at\` TIMESTAMP NULL`,
      `ALTER TABLE \`prospects\` ADD COLUMN \`enrichment_data\` JSON NULL`,
      `CREATE TABLE IF NOT EXISTS \`domain_scrape_cache\` (
        \`domain\` varchar(253) NOT NULL,
        \`result\` json NOT NULL,
        \`scraped_at\` timestamp NOT NULL DEFAULT (now()),
        CONSTRAINT \`domain_scrape_cache_pk\` PRIMARY KEY (\`domain\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_dsc_scraped_at\` ON \`domain_scrape_cache\` (\`scraped_at\`)`,
    ],
  },

  // ── 0066: Google Places budget tracking ─────────────────────────────────
  // Backs the new /find-prospects Google Places search. One budget row per
  // workspace + a per-call audit log. The hard-cap and 80% threshold logic
  // both live in app code (server/services/googlePlaces.ts) — schema just
  // stores the state.
  {
    name: "0066_places_budget.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`places_budget\` (
        \`workspaceId\` int NOT NULL,
        \`monthly_budget_cents\` int NOT NULL DEFAULT 20000,
        \`threshold_pct\` int NOT NULL DEFAULT 80,
        \`enabled\` tinyint(1) NOT NULL DEFAULT 1,
        \`usage_cents\` int NOT NULL DEFAULT 0,
        \`calls_count\` int NOT NULL DEFAULT 0,
        \`period_start\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`threshold_alert_sent_at\` timestamp NULL,
        \`cap_reached_at\` timestamp NULL,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        CONSTRAINT \`places_budget_pk\` PRIMARY KEY (\`workspaceId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`places_search_log\` (
        \`id\` int AUTO_INCREMENT NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`userId\` int NULL,
        \`endpoint\` varchar(64) NOT NULL,
        \`query\` text NULL,
        \`cost_cents\` int NOT NULL,
        \`results_count\` int NULL,
        \`status\` varchar(16) NOT NULL,
        \`error\` text NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT (now()),
        CONSTRAINT \`places_search_log_pk\` PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_psl_ws\` ON \`places_search_log\` (\`workspaceId\`, \`createdAt\`)`,
    ],
  },

  // ── 0067: LinkedIn lookup audit + rate-limit log ────────────────────────
  // Backs Phase 3 of the prospect scraper (LinkedIn via Unipile). The
  // per-account daily cap is enforced by counting rows for a given
  // unipile_account_id created since UTC midnight — no separate counter.
  {
    name: "0067_linkedin_lookup_log.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`linkedin_lookup_log\` (
        \`id\` int AUTO_INCREMENT NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`requested_by_user_id\` int NOT NULL,
        \`unipile_account_id\` varchar(200) NOT NULL,
        \`account_owner_user_id\` int NULL,
        \`target_url\` text NULL,
        \`target_identifier\` varchar(200) NULL,
        \`status\` varchar(16) NOT NULL,
        \`error\` text NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT \`linkedin_lookup_log_pk\` PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_lll_acct_day\` ON \`linkedin_lookup_log\` (\`unipile_account_id\`, \`createdAt\`)`,
      `CREATE INDEX \`ix_lll_ws\` ON \`linkedin_lookup_log\` (\`workspaceId\`, \`createdAt\`)`,
    ],
  },

  // ── 0068: LinkedIn per-account daily usage counter ──────────────────────
  // Makes the LinkedIn daily cap concurrency-safe. The cap is enforced by
  // `UPDATE ... SET count = count + 1 WHERE count < cap` (affectedRows
  // decides) instead of COUNT(*)-then-check, which had a TOCTOU window
  // under concurrent batch lookups (real LinkedIn-ban risk). Daily reset
  // is implicit — usage_date is part of the PK.
  {
    name: "0068_linkedin_daily_usage.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`linkedin_daily_usage\` (
        \`unipile_account_id\` varchar(200) NOT NULL,
        \`usage_date\` varchar(10) NOT NULL,
        \`count\` int NOT NULL DEFAULT 0,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        CONSTRAINT \`linkedin_daily_usage_pk\` PRIMARY KEY (\`unipile_account_id\`, \`usage_date\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    ],
  },

  // ── 0069: auto-send to unscored (cold) recipients ───────────────────────
  // Lets a workspace opt into auto-sending sequence drafts to recipients
  // with a NULL relationship-strength / lead score (the cold mass-outreach
  // case — freshly imported contacts are always NULL-scored and nothing
  // computes it server-side). Default FALSE = no behavior change for
  // workspaces that don't opt in. errno 1060 (dup column) is tolerated so
  // re-runs are safe.
  {
    name: "0069_autosend_allow_unscored.sql",
    statements: [
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`aiAutoSendAllowUnscored\` boolean NOT NULL DEFAULT FALSE`,
    ],
  },

  // ── 0070: sequence canvas tables (nodes + edges) ────────────────────────
  // sequence_nodes / sequence_edges were defined in drizzle/schema.ts and
  // old drizzle-kit SQL (0004/0029) but NEVER ported into rawMigrations,
  // which is what actually migrates prod on boot. So the Sequence Canvas
  // auto-seed insert ("Sequence start" + first email node) failed with
  // "Failed query: insert into `sequence_nodes` ..." on any workspace
  // whose DB was built from rawMigrations only. CREATE IF NOT EXISTS +
  // tolerated dup-errnos make this safe where the tables already exist.
  {
    name: "0070_sequence_canvas.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`sequence_nodes\` (
        \`id\` varchar(64) NOT NULL,
        \`sequenceId\` int NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`type\` enum('start','email','wait','condition','action','goal','linkedin_dm','linkedin_invite') NOT NULL,
        \`positionX\` int NOT NULL DEFAULT 0,
        \`positionY\` int NOT NULL DEFAULT 0,
        \`data\` json NOT NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        CONSTRAINT \`sequence_nodes_pk\` PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_sn_seq\` ON \`sequence_nodes\` (\`sequenceId\`)`,
      `CREATE INDEX \`ix_sn_ws\` ON \`sequence_nodes\` (\`workspaceId\`)`,
      `CREATE TABLE IF NOT EXISTS \`sequence_edges\` (
        \`id\` varchar(64) NOT NULL,
        \`sequenceId\` int NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`source\` varchar(64) NOT NULL,
        \`target\` varchar(64) NOT NULL,
        \`sourceHandle\` varchar(32) NULL,
        \`label\` varchar(64) NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT \`sequence_edges_pk\` PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_se_seq\` ON \`sequence_edges\` (\`sequenceId\`)`,
    ],
  },

  // ── 0071: ARE (Autonomous Revenue Engine) tables ────────────────────────
  // The are_* / prospect_* tables were defined in drizzle/schema.ts but were
  // NEVER ported into rawMigrations, which is the authoritative prod migrator
  // on boot. On any DB built from rawMigrations only, EVERY ARE hub tab
  // (Prospects/Scraper/A-B/Signals/Settings/Rejections) and the ARE demo
  // seeder fail with "Table doesn't exist". CREATE TABLE IF NOT EXISTS +
  // tolerated dup-errnos (1050/1061) make this safe where they already exist.
  {
    name: "0071_are_engine_tables.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`are_campaigns\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`name\` varchar(200) NOT NULL,
        \`description\` text NULL,
        \`status\` enum('draft','active','paused','completed') NOT NULL DEFAULT 'draft',
        \`autonomyMode\` enum('full','batch_approval','review_release') NOT NULL DEFAULT 'batch_approval',
        \`icpProfileId\` int NULL,
        \`icpOverrides\` json NULL,
        \`prospectSources\` json NULL,
        \`targetProspectCount\` int NOT NULL DEFAULT 100,
        \`dailySendCap\` int NOT NULL DEFAULT 50,
        \`channelsEnabled\` json NULL,
        \`sequenceTemplate\` varchar(64) NOT NULL DEFAULT 'standard_7step',
        \`goalType\` enum('meeting_booked','reply','opportunity_created') NOT NULL DEFAULT 'reply',
        \`prospectsDiscovered\` int NOT NULL DEFAULT 0,
        \`prospectsEnriched\` int NOT NULL DEFAULT 0,
        \`prospectsApproved\` int NOT NULL DEFAULT 0,
        \`prospectsEnrolled\` int NOT NULL DEFAULT 0,
        \`prospectsContacted\` int NOT NULL DEFAULT 0,
        \`prospectsReplied\` int NOT NULL DEFAULT 0,
        \`meetingsBooked\` int NOT NULL DEFAULT 0,
        \`opportunitiesCreated\` int NOT NULL DEFAULT 0,
        \`ownerUserId\` int NULL,
        \`autoApproveThreshold\` int NULL,
        \`signalToOpportunityEnabled\` tinyint NOT NULL DEFAULT 0,
        \`startedAt\` timestamp NULL,
        \`completedAt\` timestamp NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        CONSTRAINT \`are_campaigns_pk\` PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_arec_ws\` ON \`are_campaigns\` (\`workspaceId\`)`,
      `CREATE INDEX \`ix_arec_status\` ON \`are_campaigns\` (\`workspaceId\`, \`status\`)`,

      `CREATE TABLE IF NOT EXISTS \`prospect_queue\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`campaignId\` int NOT NULL,
        \`sourceType\` enum('internal_contact','internal_lead','google_business','linkedin_company','linkedin_people','web_scrape','news_event','industry_event','apollo','zoominfo','clay','ai_research') NOT NULL,
        \`sourceId\` varchar(256) NULL,
        \`sourceUrl\` text NULL,
        \`firstName\` varchar(80) NULL,
        \`lastName\` varchar(80) NULL,
        \`email\` varchar(320) NULL,
        \`linkedinUrl\` text NULL,
        \`phone\` varchar(40) NULL,
        \`title\` varchar(120) NULL,
        \`companyName\` varchar(200) NULL,
        \`companyDomain\` varchar(200) NULL,
        \`companySize\` varchar(40) NULL,
        \`industry\` varchar(80) NULL,
        \`geography\` varchar(120) NULL,
        \`icpMatchScore\` int NOT NULL DEFAULT 0,
        \`icpMatchBreakdown\` json NULL,
        \`enrichmentStatus\` enum('pending','enriching','complete','failed') NOT NULL DEFAULT 'pending',
        \`enrichedAt\` timestamp NULL,
        \`sequenceStatus\` enum('pending','approved','enrolled','skipped','completed','replied') NOT NULL DEFAULT 'pending',
        \`approvedAt\` timestamp NULL,
        \`approvedByUserId\` int NULL,
        \`rejectedAt\` timestamp NULL,
        \`rejectedByUserId\` int NULL,
        \`rejectionReason\` text NULL,
        \`linkedContactId\` int NULL,
        \`linkedOpportunityId\` int NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        CONSTRAINT \`prospect_queue_pk\` PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_pq_campaign\` ON \`prospect_queue\` (\`campaignId\`)`,
      `CREATE INDEX \`ix_pq_ws\` ON \`prospect_queue\` (\`workspaceId\`)`,
      `CREATE INDEX \`ix_pq_email\` ON \`prospect_queue\` (\`email\`)`,
      `CREATE INDEX \`ix_pq_status\` ON \`prospect_queue\` (\`campaignId\`, \`enrichmentStatus\`)`,

      `CREATE TABLE IF NOT EXISTS \`prospect_intelligence\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`prospectQueueId\` int NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`triggerEvents\` json NULL,
        \`painSignals\` json NULL,
        \`relationshipPaths\` json NULL,
        \`personalisationHooks\` json NULL,
        \`techStack\` json NULL,
        \`recentNews\` json NULL,
        \`industryEvents\` json NULL,
        \`googleBusinessData\` json NULL,
        \`linkedinSummary\` text NULL,
        \`companyOneLiner\` text NULL,
        \`recommendedChannel\` enum('email','linkedin','sms','voice') NOT NULL DEFAULT 'email',
        \`recommendedTiming\` json NULL,
        \`enrichmentConfidence\` int NOT NULL DEFAULT 0,
        \`generatedSequence\` json NULL,
        \`sequenceQualityScore\` int NULL,
        \`sequenceQualityBreakdown\` json NULL,
        \`sequenceRewriteCount\` int NOT NULL DEFAULT 0,
        \`enhancedHook\` text NULL,
        \`signalEnhancedAt\` timestamp NULL,
        \`generatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        CONSTRAINT \`prospect_intelligence_pk\` PRIMARY KEY (\`id\`),
        CONSTRAINT \`prospect_intelligence_prospectQueueId_unique\` UNIQUE (\`prospectQueueId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_pi_prospect\` ON \`prospect_intelligence\` (\`prospectQueueId\`)`,
      `CREATE INDEX \`ix_pi_ws\` ON \`prospect_intelligence\` (\`workspaceId\`)`,

      `CREATE TABLE IF NOT EXISTS \`are_execution_queue\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`campaignId\` int NOT NULL,
        \`prospectQueueId\` int NOT NULL,
        \`stepIndex\` int NOT NULL,
        \`channel\` enum('email','linkedin','sms','voice') NOT NULL,
        \`scheduledAt\` timestamp NOT NULL,
        \`executedAt\` timestamp NULL,
        \`status\` enum('scheduled','sent','failed','skipped','paused') NOT NULL DEFAULT 'scheduled',
        \`messageContent\` json NULL,
        \`externalId\` varchar(256) NULL,
        \`failureReason\` text NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT \`are_execution_queue_pk\` PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_aeq_campaign\` ON \`are_execution_queue\` (\`campaignId\`)`,
      `CREATE INDEX \`ix_aeq_prospect\` ON \`are_execution_queue\` (\`prospectQueueId\`)`,
      `CREATE INDEX \`ix_aeq_scheduled\` ON \`are_execution_queue\` (\`workspaceId\`, \`status\`, \`scheduledAt\`)`,

      `CREATE TABLE IF NOT EXISTS \`are_signal_log\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`executionQueueId\` int NULL,
        \`prospectQueueId\` int NOT NULL,
        \`campaignId\` int NOT NULL,
        \`signalType\` enum('email_open','email_click','email_reply','email_bounce','email_unsubscribe','linkedin_accepted','linkedin_reply','sms_reply','sms_unsubscribe','voice_connected_interested','voice_connected_not_interested','voice_voicemail','voice_no_answer','meeting_booked','opportunity_created') NOT NULL,
        \`rawPayload\` json NULL,
        \`sentiment\` enum('positive','neutral','negative','objection') NULL,
        \`sentimentReason\` text NULL,
        \`processedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`actionTaken\` varchar(120) NULL,
        CONSTRAINT \`are_signal_log_pk\` PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_asl_prospect\` ON \`are_signal_log\` (\`prospectQueueId\`)`,
      `CREATE INDEX \`ix_asl_campaign\` ON \`are_signal_log\` (\`campaignId\`)`,
      `CREATE INDEX \`ix_asl_type\` ON \`are_signal_log\` (\`workspaceId\`, \`signalType\`)`,

      `CREATE TABLE IF NOT EXISTS \`are_ab_variants\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`campaignId\` int NOT NULL,
        \`stepIndex\` int NOT NULL,
        \`variantKey\` varchar(8) NOT NULL,
        \`hookType\` varchar(64) NULL,
        \`subjectLine\` varchar(240) NULL,
        \`bodyPreview\` text NULL,
        \`sentCount\` int NOT NULL DEFAULT 0,
        \`openCount\` int NOT NULL DEFAULT 0,
        \`replyCount\` int NOT NULL DEFAULT 0,
        \`meetingCount\` int NOT NULL DEFAULT 0,
        \`isWinner\` tinyint NOT NULL DEFAULT 0,
        \`promotedAt\` timestamp NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT \`are_ab_variants_pk\` PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_aav_campaign\` ON \`are_ab_variants\` (\`campaignId\`)`,
      `CREATE UNIQUE INDEX \`ix_aav_variant\` ON \`are_ab_variants\` (\`campaignId\`, \`stepIndex\`, \`variantKey\`)`,

      `CREATE TABLE IF NOT EXISTS \`are_suppression_list\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`email\` varchar(320) NULL,
        \`linkedinUrl\` text NULL,
        \`companyDomain\` varchar(200) NULL,
        \`reason\` enum('unsubscribe','bounce','competitor','existing_customer','manual','do_not_contact') NOT NULL,
        \`addedByUserId\` int NULL,
        \`addedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT \`are_suppression_list_pk\` PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_asupp_ws\` ON \`are_suppression_list\` (\`workspaceId\`)`,
      `CREATE INDEX \`ix_asupp_email\` ON \`are_suppression_list\` (\`workspaceId\`, \`email\`)`,

      `CREATE TABLE IF NOT EXISTS \`prospect_notes\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`prospectQueueId\` int NOT NULL,
        \`userId\` int NOT NULL,
        \`body\` text NOT NULL,
        \`isPinned\` tinyint NOT NULL DEFAULT 0,
        \`category\` varchar(32) NOT NULL DEFAULT 'general',
        \`editedAt\` timestamp NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        CONSTRAINT \`prospect_notes_pk\` PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_pn_prospect\` ON \`prospect_notes\` (\`prospectQueueId\`)`,
      `CREATE INDEX \`ix_pn_ws\` ON \`prospect_notes\` (\`workspaceId\`)`,

      `CREATE TABLE IF NOT EXISTS \`are_scrape_jobs\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`campaignId\` int NULL,
        \`sourceType\` enum('google_business','linkedin_company','linkedin_people','web_scrape','news','industry_events') NOT NULL,
        \`query\` text NOT NULL,
        \`status\` enum('pending','running','complete','failed') NOT NULL DEFAULT 'pending',
        \`resultCount\` int NOT NULL DEFAULT 0,
        \`rawResults\` json NULL,
        \`errorMessage\` text NULL,
        \`scrapedAt\` timestamp NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT \`are_scrape_jobs_pk\` PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_asj_ws\` ON \`are_scrape_jobs\` (\`workspaceId\`)`,
      `CREATE INDEX \`ix_asj_campaign\` ON \`are_scrape_jobs\` (\`campaignId\`)`,

      `CREATE TABLE IF NOT EXISTS \`reeval_runs\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`campaignId\` int NOT NULL,
        \`createdByUserId\` int NULL,
        \`thresholdUsed\` int NOT NULL,
        \`processed\` int NOT NULL DEFAULT 0,
        \`requalified\` int NOT NULL DEFAULT 0,
        \`runAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT \`reeval_runs_pk\` PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_rr_campaign\` ON \`reeval_runs\` (\`campaignId\`)`,
      `CREATE INDEX \`ix_rr_ws\` ON \`reeval_runs\` (\`workspaceId\`)`,
    ],
  },

  // ── 0072: Help Center column drift ──────────────────────────────────────
  // schema.ts (the Drizzle source of truth) renamed/added help_articles
  // columns — body→bodyMarkdown, helpfulYes→helpfulCount,
  // helpfulNo→notHelpfulCount, createdBy→authorId, plus new summary +
  // associatedTourId — but the prod table was created by 0051 with the OLD
  // names. Drizzle emits explicit column lists, so every helpCenter.* query
  // and insert threw "Unknown column" and the entire Help Center 500'd.
  // Also: help_categories.slug is NOT NULL in prod but absent from schema.ts,
  // so upsertCategory's insert (which omits slug) failed too. Add the new
  // columns, backfill from the legacy ones, and relax the now-unwritten
  // columns to nullable. errno 1060 (dup column) is tolerated on re-run.
  {
    name: "0072_help_center_column_drift.sql",
    statements: [
      `ALTER TABLE \`help_articles\` ADD COLUMN \`summary\` text NULL`,
      `ALTER TABLE \`help_articles\` ADD COLUMN \`bodyMarkdown\` text NULL`,
      `ALTER TABLE \`help_articles\` ADD COLUMN \`associatedTourId\` int NULL`,
      `ALTER TABLE \`help_articles\` ADD COLUMN \`authorId\` int NULL`,
      `ALTER TABLE \`help_articles\` ADD COLUMN \`helpfulCount\` int NOT NULL DEFAULT 0`,
      `ALTER TABLE \`help_articles\` ADD COLUMN \`notHelpfulCount\` int NOT NULL DEFAULT 0`,
      // Backfill from the legacy columns 0051 created.
      `UPDATE \`help_articles\` SET \`bodyMarkdown\` = \`body\` WHERE \`bodyMarkdown\` IS NULL`,
      `UPDATE \`help_articles\` SET \`authorId\` = \`createdBy\` WHERE \`authorId\` IS NULL`,
      `UPDATE \`help_articles\` SET \`helpfulCount\` = \`helpfulYes\`, \`notHelpfulCount\` = \`helpfulNo\``,
      // `body` is NOT NULL with no default; Drizzle inserts omit it → relax it.
      `ALTER TABLE \`help_articles\` MODIFY COLUMN \`body\` longtext NULL`,
      // help_categories.slug is NOT NULL in prod but not in schema.ts → relax
      // it so Drizzle inserts (which omit slug) succeed.
      `ALTER TABLE \`help_categories\` MODIFY COLUMN \`slug\` varchar(120) NULL`,
    ],
  },

  // ── 0073: personas + ARE engine logs ────────────────────────────────────
  // Adds two new tables introduced together:
  //   personas: reusable target-profile templates (titles/industries/size/
  //             geographies/keywords) that can be applied to any campaign,
  //             find-prospects search, or sequence — replaces re-typing the
  //             same filters into every wizard.
  //   are_engine_logs: per-campaign timeline of every back-end engine action
  //             (enrich, screen, sequence, enroll, dispatch, discovery,
  //             counters, errors). Powers the new Logs tab on the ARE
  //             campaign detail page so operators can see what the engine
  //             actually did on each tick instead of just the counter deltas.
  {
    name: "0073_personas_and_engine_logs.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`personas\` (
         \`id\` int NOT NULL AUTO_INCREMENT PRIMARY KEY,
         \`workspaceId\` int NOT NULL,
         \`name\` varchar(120) NOT NULL,
         \`description\` text NULL,
         \`targetTitles\` json NULL,
         \`targetIndustries\` json NULL,
         \`targetGeographies\` json NULL,
         \`employeeMin\` int NULL,
         \`employeeMax\` int NULL,
         \`keywords\` json NULL,
         \`isPreset\` tinyint(1) NOT NULL DEFAULT 0,
         \`createdByUserId\` int NULL,
         \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
         \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
       ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_personas_ws\` ON \`personas\` (\`workspaceId\`)`,

      `CREATE TABLE IF NOT EXISTS \`are_engine_logs\` (
         \`id\` int NOT NULL AUTO_INCREMENT PRIMARY KEY,
         \`workspaceId\` int NOT NULL,
         \`campaignId\` int NOT NULL,
         \`phase\` varchar(32) NOT NULL,
         \`level\` varchar(8) NOT NULL DEFAULT 'info',
         \`message\` text NOT NULL,
         \`details\` json NULL,
         \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
       ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_ael_campaign\` ON \`are_engine_logs\` (\`campaignId\`, \`createdAt\`)`,
      `CREATE INDEX \`ix_ael_ws\` ON \`are_engine_logs\` (\`workspaceId\`, \`createdAt\`)`,
    ],
  },

  // ── 0074: enrichmentError on prospect_queue ──────────────────────────────
  // When enrichment fails we previously only flipped enrichmentStatus to
  // 'failed' and threw — the actual reason vanished into server logs. The
  // Prospects tab then showed an unexplained red 'failed' chip. Add a text
  // column so the failure reason persists with the row and can be surfaced
  // in the UI (tooltip + expandable detail) and used to drive retries.
  {
    name: "0074_prospect_queue_enrichment_error.sql",
    statements: [
      `ALTER TABLE \`prospect_queue\` ADD COLUMN \`enrichmentError\` TEXT NULL`,
    ],
  },

  // ── 0075: per-campaign sequence prompt ────────────────────────────────
  // Lets each campaign tune the system prompt fed to the Sequence Agent.
  // Without this, every campaign across every workspace used the same
  // hard-coded copywriter prompt — fine for generic outreach, useless for
  // a campaign that needs a specific voice (technical, executive, etc.).
  {
    name: "0075_are_campaigns_sequence_prompt.sql",
    statements: [
      `ALTER TABLE \`are_campaigns\` ADD COLUMN \`sequencePrompt\` TEXT NULL`,
    ],
  },

  // ── 0076: campaign-level generated template (cached skeleton) ──────────
  // Top-level architectural change: instead of running a full multi-call
  // LLM generation per prospect, generate a 7-step *skeleton* once per
  // campaign (cached on this column) and personalize cheaply per prospect.
  // Cuts LLM cost ~70% without sacrificing perceived personalization,
  // because we still rewrite the parts a human notices (opener + hooks).
  {
    name: "0076_are_campaigns_generated_template.sql",
    statements: [
      `ALTER TABLE \`are_campaigns\` ADD COLUMN \`generatedTemplate\` JSON NULL`,
      `ALTER TABLE \`are_campaigns\` ADD COLUMN \`generatedTemplateAt\` TIMESTAMP NULL`,
    ],
  },

  // ── 0078: Discovery v2 pipeline (raw_finds, runs, logs, prospects ext) ─
  // Replaces the scattered prospect-search UI with a single guided
  // Person/Account workflow whose every step is traceable. Three new
  // tables + verification fields on prospects:
  //   raw_finds       — every snippet a scraper returned (evidence with
  //                     a source URL the user can click back to).
  //   discovery_runs  — one row per user search (mode, input, counters,
  //                     duration). Powers the new Logs tab.
  //   discovery_logs  — per-step trace within a run, kept separate from
  //                     are_engine_logs (which is campaign-bound).
  //   prospects.*     — confidenceScore + tier + verificationStatus +
  //                     notes + sourceUrls + linkedinUrlVerified +
  //                     lastEnrichedAt + lastDiscoveryRunId so a saved
  //                     prospect always knows where it came from.
  {
    name: "0078_discovery_v2.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`raw_finds\` (
         \`id\` int NOT NULL AUTO_INCREMENT PRIMARY KEY,
         \`workspaceId\` int NOT NULL,
         \`runId\` int NOT NULL,
         \`source\` varchar(40) NOT NULL,
         \`sourceUrl\` text NULL,
         \`pageTitle\` varchar(400) NULL,
         \`snippet\` text NULL,
         \`firstName\` varchar(80) NULL,
         \`lastName\` varchar(80) NULL,
         \`title\` varchar(200) NULL,
         \`companyName\` varchar(200) NULL,
         \`companyDomain\` varchar(200) NULL,
         \`linkedinUrl\` text NULL,
         \`email\` varchar(320) NULL,
         \`phone\` varchar(40) NULL,
         \`location\` varchar(200) NULL,
         \`rawJson\` json NULL,
         \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
       ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_rf_run\` ON \`raw_finds\` (\`runId\`)`,
      `CREATE INDEX \`ix_rf_ws\` ON \`raw_finds\` (\`workspaceId\`, \`createdAt\`)`,

      `CREATE TABLE IF NOT EXISTS \`discovery_runs\` (
         \`id\` int NOT NULL AUTO_INCREMENT PRIMARY KEY,
         \`workspaceId\` int NOT NULL,
         \`userId\` int NULL,
         \`mode\` enum('person','account') NOT NULL,
         \`input\` json NOT NULL,
         \`status\` enum('running','complete','failed') NOT NULL DEFAULT 'running',
         \`rawFindCount\` int NOT NULL DEFAULT 0,
         \`prospectsCreated\` int NOT NULL DEFAULT 0,
         \`highConfidenceCount\` int NOT NULL DEFAULT 0,
         \`mediumConfidenceCount\` int NOT NULL DEFAULT 0,
         \`lowConfidenceCount\` int NOT NULL DEFAULT 0,
         \`durationMs\` int NOT NULL DEFAULT 0,
         \`errorMessage\` text NULL,
         \`startedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
         \`completedAt\` timestamp NULL
       ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_dr_ws\` ON \`discovery_runs\` (\`workspaceId\`, \`startedAt\`)`,

      `CREATE TABLE IF NOT EXISTS \`discovery_logs\` (
         \`id\` int NOT NULL AUTO_INCREMENT PRIMARY KEY,
         \`workspaceId\` int NOT NULL,
         \`runId\` int NOT NULL,
         \`phase\` varchar(32) NOT NULL,
         \`level\` varchar(8) NOT NULL DEFAULT 'info',
         \`message\` text NOT NULL,
         \`details\` json NULL,
         \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
       ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_dl_run\` ON \`discovery_logs\` (\`runId\`, \`createdAt\`)`,

      `ALTER TABLE \`prospects\` ADD COLUMN \`confidenceScore\` int NULL`,
      `ALTER TABLE \`prospects\` ADD COLUMN \`confidenceTier\` enum('high','medium','low') NULL`,
      `ALTER TABLE \`prospects\` ADD COLUMN \`verificationStatus\` enum('verified','needs_review','rejected') NULL`,
      `ALTER TABLE \`prospects\` ADD COLUMN \`verificationNotes\` text NULL`,
      `ALTER TABLE \`prospects\` ADD COLUMN \`sourceUrls\` json NULL`,
      `ALTER TABLE \`prospects\` ADD COLUMN \`linkedinUrlVerified\` tinyint(1) NOT NULL DEFAULT 0`,
      `ALTER TABLE \`prospects\` ADD COLUMN \`lastEnrichedAt\` timestamp NULL`,
      `ALTER TABLE \`prospects\` ADD COLUMN \`lastDiscoveryRunId\` int NULL`,
    ],
  },

  // ── 0080: extend sequenceStatus enum with paused + canceled ─────────
  // Lets a user pause an enrolled prospect (dispatcher already skips
  // anything where sequenceStatus != 'enrolled', so pause is a no-op
  // at the queue level — just flip the status). Cancel additionally
  // marks every scheduled execution_queue row as 'skipped' with a
  // 'Sequence canceled' reason so nothing accidentally fires later.
  // Both states keep the prospect row intact + history visible.
  {
    name: "0080_sequence_status_paused_canceled.sql",
    statements: [
      `ALTER TABLE \`prospect_queue\` MODIFY COLUMN \`sequenceStatus\` ENUM('pending','approved','enrolled','skipped','completed','replied','paused','canceled') NOT NULL DEFAULT 'pending'`,
    ],
  },

  // ── 0079: link discovery runs to campaigns ──────────────────────────
  // Discovery v2 launched as workspace-scoped. The follow-up requirement
  // is that prospect-discovery activity tied to a specific ARE campaign
  // surfaces in THAT campaign's Logs tab (no separate page). Add an
  // optional campaignId column so a run can carry its campaign of
  // origin; the per-campaign LogsTab filters on it.
  {
    name: "0079_discovery_runs_campaign_id.sql",
    statements: [
      `ALTER TABLE \`discovery_runs\` ADD COLUMN \`campaignId\` int NULL`,
      `CREATE INDEX \`ix_dr_campaign\` ON \`discovery_runs\` (\`campaignId\`)`,
    ],
  },

  // ── 0077: composite PK on sequence canvas tables ──────────────────────
  // React Flow gives the start node id "start-1" on every canvas. With a
  // global single-column PK, the first sequence to save claims it and
  // every other sequence's save throws "Duplicate entry 'start-1' for key
  // PRIMARY". Same problem for the auto-numbered email/wait nodes. Fix is
  // to make the PK composite (sequenceId, id) so the same React Flow id
  // can exist in different sequences. The old single-column PK was
  // already unique → all existing rows satisfy the new composite PK, so
  // the ALTER is safe in-place.
  {
    name: "0077_sequence_canvas_composite_pk.sql",
    statements: [
      `ALTER TABLE \`sequence_nodes\` DROP PRIMARY KEY, ADD PRIMARY KEY (\`sequenceId\`, \`id\`)`,
      `ALTER TABLE \`sequence_edges\` DROP PRIMARY KEY, ADD PRIMARY KEY (\`sequenceId\`, \`id\`)`,
    ],
  },

  // ── 0081: CRM polish — notes, pipelines, opportunity additions ──────
  // Foundation for the CRM gap-closure work:
  //  * `crm_notes`: workspace-scoped notes attached to any CRM entity
  //    (account/contact/lead/opportunity). The existing `activities`
  //    table covers timeline events; this is a dedicated, pinnable note
  //    surface so the detail pages can show notes separate from the
  //    activity log.
  //  * `crm_pipelines` + `crm_pipeline_stages`: multi-pipeline support
  //    per workspace. Each workspace bootstraps a "Default" pipeline
  //    mirroring the legacy 6 stages on first read (handled in router,
  //    not here, so existing data keeps working). `opportunities` gains
  //    a nullable `pipelineId` — NULL means "default pipeline" until
  //    backfilled.
  //  * `opportunities.winReason`: companion to the existing `lostReason`
  //    for closed-won revenue intelligence.
  //  * `opportunities.lastActivityAt`: drives the pipelineAlerts stale-
  //    deal scanner; updated by `crm.activities.create` and reply
  //    pollers. Nullable so we don't need a backfill.
  {
    name: "0081_crm_polish.sql",
    statements: [
      // Opportunity additions
      `ALTER TABLE \`opportunities\` ADD COLUMN \`winReason\` VARCHAR(120) NULL`,
      `ALTER TABLE \`opportunities\` ADD COLUMN \`lastActivityAt\` TIMESTAMP NULL`,
      `ALTER TABLE \`opportunities\` ADD COLUMN \`pipelineId\` INT NULL`,
      `CREATE INDEX \`ix_opp_pipeline\` ON \`opportunities\` (\`workspaceId\`, \`pipelineId\`)`,
      `CREATE INDEX \`ix_opp_last_activity\` ON \`opportunities\` (\`workspaceId\`, \`lastActivityAt\`)`,

      // Notes table — one row per note, attached to any CRM entity.
      `CREATE TABLE IF NOT EXISTS \`crm_notes\` (
        \`id\` int AUTO_INCREMENT NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`entityType\` varchar(30) NOT NULL,
        \`entityId\` int NOT NULL,
        \`body\` text NOT NULL,
        \`pinned\` tinyint(1) NOT NULL DEFAULT 0,
        \`createdByUserId\` int NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_crm_notes_entity\` ON \`crm_notes\` (\`workspaceId\`, \`entityType\`, \`entityId\`)`,

      // Pipelines and stages — per-workspace, ordered, with won/lost flags.
      `CREATE TABLE IF NOT EXISTS \`crm_pipelines\` (
        \`id\` int AUTO_INCREMENT NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`name\` varchar(120) NOT NULL,
        \`isDefault\` tinyint(1) NOT NULL DEFAULT 0,
        \`sortOrder\` int NOT NULL DEFAULT 0,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_crm_pipelines_ws\` ON \`crm_pipelines\` (\`workspaceId\`)`,

      `CREATE TABLE IF NOT EXISTS \`crm_pipeline_stages\` (
        \`id\` int AUTO_INCREMENT NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`pipelineId\` int NOT NULL,
        \`key\` varchar(60) NOT NULL,
        \`label\` varchar(120) NOT NULL,
        \`sortOrder\` int NOT NULL DEFAULT 0,
        \`defaultWinProb\` int NOT NULL DEFAULT 20,
        \`isWon\` tinyint(1) NOT NULL DEFAULT 0,
        \`isLost\` tinyint(1) NOT NULL DEFAULT 0,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_crm_stages_pipeline\` ON \`crm_pipeline_stages\` (\`workspaceId\`, \`pipelineId\`, \`sortOrder\`)`,
    ],
  },

  // ── 0082: widen opportunities.stage from ENUM to VARCHAR ──────────
  // The legacy 6 stages (discovery/qualified/proposal/negotiation/won/
  // lost) were a MySQL ENUM. Multi-pipeline support needs custom stage
  // keys (e.g. "demo_scheduled", "poc_running") that don't fit in the
  // enum. Widen to VARCHAR(60). Existing enum values are valid VARCHAR
  // strings, so no data migration is needed. The drizzle schema mirrors
  // this with `varchar` in place of `mysqlEnum`.
  {
    name: "0082_opportunities_stage_varchar.sql",
    statements: [
      `ALTER TABLE \`opportunities\` MODIFY COLUMN \`stage\` VARCHAR(60) NOT NULL DEFAULT 'discovery'`,
    ],
  },

  // ── 0085: prospects-as-first-class enrollment target ─────────────
  // Adds prospectId to enrollments + toProspectId to email_drafts so
  // a Prospect can be sequence-enrolled without first being promoted
  // to a Contact. The send engine learns the third branch (look up
  // email from prospects table when prospectId is set) and the reply
  // poller learns to log activity / pause enrollments matched by
  // prospect email. Indexes mirror the existing contactId/leadId
  // patterns. Both columns are nullable — legacy rows keep working.
  {
    name: "0085_enrollments_prospect_target.sql",
    statements: [
      `ALTER TABLE \`enrollments\` ADD COLUMN \`prospectId\` int NULL`,
      `CREATE INDEX \`ix_enr_prospect\` ON \`enrollments\` (\`prospectId\`)`,
      `ALTER TABLE \`email_drafts\` ADD COLUMN \`toProspectId\` int NULL`,
      `CREATE INDEX \`ix_drafts_to_prospect\` ON \`email_drafts\` (\`toProspectId\`)`,
    ],
  },

  // ── 0083: territory routing rules ─────────────────────────────────
  // Simple condition table: a rule matches on industry / country / state
  // / company-name-contains, in priority order. The first match wins and
  // sets the new account/lead's territoryId and ownerUserId. Wired into
  // accounts.create and leads.create on the server. Each match value is
  // optional — a NULL means "any". Rules with NO conditions are catch-all.
  // ── 0084: per-campaign discovery-query rotation state ────────────
  // Stores the Cartesian product of ICP slices (title × industry × geo
  // × keyword) the discovery engine cycles through, plus the
  // lastSearchedAt + lastResultCount per slice. The engine picks the
  // stalest slice every tick so over time it covers the full ICP grid
  // instead of hitting the same query string forever.
  //
  // Shape (JSON):
  //   {
  //     slices: [{ id: "h64hash", q: "VP Sales SaaS US", lastSearchedAt: ts, lastNewCount: N }],
  //     updatedAt: ts
  //   }
  //
  // Nullable — engine seeds it on first tick. Stored on are_campaigns
  // because it's strictly per-campaign and bounded (~30 slices max).
  {
    name: "0084_are_campaign_discovery_query_state.sql",
    statements: [
      `ALTER TABLE \`are_campaigns\` ADD COLUMN \`discoveryQueryState\` JSON NULL`,
    ],
  },

  {
    name: "0083_crm_territory_rules.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`crm_territory_rules\` (
        \`id\` int AUTO_INCREMENT NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`name\` varchar(120) NOT NULL,
        \`priority\` int NOT NULL DEFAULT 100,
        \`industry\` varchar(80) NULL,
        \`country\` varchar(80) NULL,
        \`state\` varchar(80) NULL,
        \`companyContains\` varchar(120) NULL,
        \`territoryId\` int NULL,
        \`ownerUserId\` int NULL,
        \`active\` tinyint(1) NOT NULL DEFAULT 1,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_crm_terr_rules_ws\` ON \`crm_territory_rules\` (\`workspaceId\`, \`priority\`, \`active\`)`,
    ],
  },

  // ── 0086: per-campaign enrichment score gate ─────────────────────
  // Minimum icpMatchScore a discovered prospect must reach before the
  // engine spends LLM enrichment budget on it. NULL = use the app
  // default (40). Rows scored 0 (queued before scoring existed) are
  // allowed through in the engine query so they aren't stranded.
  {
    name: "0086_are_campaign_min_confidence.sql",
    statements: [
      `ALTER TABLE \`are_campaigns\` ADD COLUMN \`minConfidence\` int NULL`,
    ],
  },

  // ── 0087: ARE Settings fields that had a UI but no persistence ────
  // The ARE Settings page rendered Brand Voice, Scraper Sources, ICP
  // regen schedule, and sequence-quality threshold, but updateAreSettings
  // never saved them (no columns existed). Add them so the controls work.
  {
    name: "0087_are_settings_persisted_fields.sql",
    statements: [
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`areBrandVoice\` varchar(40) NULL`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`areScraperSources\` JSON NULL`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`areIcpRegenSchedule\` varchar(20) NULL`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`areSequenceQualityThreshold\` int NULL`,
    ],
  },

  // ── 0088: Prospect → Lead funnel link ─────────────────────────────
  // The funnel now runs Prospect → Lead → Opportunity → Account/Customer.
  // prospects.promoteToLead sets this; mirrors linked_contact_id. errno 1060 tolerated.
  {
    name: "0088_prospect_linked_lead.sql",
    statements: [
      `ALTER TABLE \`prospects\` ADD COLUMN \`linked_lead_id\` int NULL`,
    ],
  },

  // ── 0089: Persona categories ───────────────────────────────────────
  // User-defined groupings on the Personas page (create/rename/delete/
  // reorder, per-section collapse). personas.categoryId NULL =
  // uncategorized; deleting a category nulls its personas' categoryId
  // in the router (no FK — schema has none).
  {
    name: "0089_persona_categories.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`persona_categories\` (
        \`id\` int AUTO_INCREMENT NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`name\` varchar(120) NOT NULL,
        \`sortOrder\` int NOT NULL DEFAULT 0,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_persona_categories_ws\` ON \`persona_categories\` (\`workspaceId\`, \`sortOrder\`)`,
      `ALTER TABLE \`personas\` ADD COLUMN \`categoryId\` int NULL`,
    ],
  },

  // ── 0090: Structured sequence prompting editor ─────────────────────
  // Breaks the single free-form sequencePrompt into purpose-specific
  // fields surfaced in the Sequences tab editor. promptSubject/promptBody
  // are AI guidance woven into the template + personalization prompts;
  // promptSignature is a literal block appended to every generated email.
  // All NULL → identical behaviour to before. errno 1060 tolerated.
  {
    name: "0090_sequence_prompt_fields.sql",
    statements: [
      `ALTER TABLE \`are_campaigns\` ADD COLUMN \`promptSubject\` text NULL`,
      `ALTER TABLE \`are_campaigns\` ADD COLUMN \`promptBody\` text NULL`,
      `ALTER TABLE \`are_campaigns\` ADD COLUMN \`promptSignature\` text NULL`,
    ],
  },

  // ── 0091: Role-scoped activation links ─────────────────────────────
  // Email-less, single-use invite links. A recipient opens /join?token=…,
  // registers their own email+password, and is added to the link's
  // workspace at the preset role. usedAt is set on first registration.
  // errno 1050 (table exists) tolerated.
  {
    name: "0091_workspace_invite_links.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`workspace_invite_links\` (
        \`id\` int AUTO_INCREMENT NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`token\` varchar(64) NOT NULL,
        \`role\` enum('super_admin','admin','manager','rep') NOT NULL DEFAULT 'rep',
        \`title\` varchar(120) NULL,
        \`quota\` decimal(14,2) NULL,
        \`createdByUserId\` int NOT NULL,
        \`expiresAt\` timestamp NULL,
        \`usedAt\` timestamp NULL,
        \`usedByUserId\` int NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`uq_wil_token\` (\`token\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_wil_workspace\` ON \`workspace_invite_links\` (\`workspaceId\`)`,
    ],
  },

  // ── 0092: Prospect education (People → Education filter) ────────────
  // Free-text school / university on a prospect so the People page's
  // Education filter is a real, queryable field instead of a locked
  // placeholder. NULL → no match (same as before); populated by
  // enrichment going forward. errno 1060 (duplicate column) tolerated.
  {
    name: "0092_prospect_education.sql",
    statements: [
      `ALTER TABLE \`prospects\` ADD COLUMN \`education\` varchar(200) NULL`,
    ],
  },

  // ── 0093: Static record lists (Apollo-style Lists) ─────────────────
  // record_lists holds named People/Companies lists; record_list_members
  // holds the explicit membership (recordType + recordId). Distinct from
  // the rule-based audience_segments. errno 1050 (table exists) tolerated.
  {
    name: "0093_record_lists.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`record_lists\` (
        \`id\` int AUTO_INCREMENT NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`name\` varchar(200) NOT NULL,
        \`entity_type\` varchar(16) NOT NULL DEFAULT 'people',
        \`description\` text NULL,
        \`created_by_user_id\` int NULL,
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updated_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_rl_ws\` ON \`record_lists\` (\`workspaceId\`)`,
      `CREATE TABLE IF NOT EXISTS \`record_list_members\` (
        \`id\` int AUTO_INCREMENT NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`list_id\` int NOT NULL,
        \`record_type\` varchar(16) NOT NULL,
        \`record_id\` int NOT NULL,
        \`added_by_user_id\` int NULL,
        \`added_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE INDEX \`ix_rlm_list\` ON \`record_list_members\` (\`list_id\`)`,
      `CREATE INDEX \`ix_rlm_ws\` ON \`record_list_members\` (\`workspaceId\`)`,
    ],
  },

  // ── 0094: Prospect profile image (full-profile avatar) ─────────────
  // Optional enrichment metadata — a permitted profile image URL plus its
  // source / status / last-verified timestamp. Populated only from authorized
  // sources (enrichment provider, CRM import, user upload, legal URL); never
  // scraped. Surfaced ONLY on the full prospect profile, never in People
  // Search results or exports. Stored as varchar (app validates the enum
  // values). errno 1060 (duplicate column) tolerated.
  {
    name: "0094_prospect_profile_image.sql",
    statements: [
      `ALTER TABLE \`prospects\` ADD COLUMN \`profile_image_url\` text NULL`,
      `ALTER TABLE \`prospects\` ADD COLUMN \`profile_image_source\` varchar(32) NULL`,
      `ALTER TABLE \`prospects\` ADD COLUMN \`profile_image_source_url\` text NULL`,
      `ALTER TABLE \`prospects\` ADD COLUMN \`profile_image_last_verified_at\` timestamp NULL`,
      `ALTER TABLE \`prospects\` ADD COLUMN \`profile_image_status\` varchar(20) NOT NULL DEFAULT 'unknown'`,
    ],
  },

  // ── 0095: LinkedIn enrichment (Unipile) ───────────────────────────────────
  // Compliant LinkedIn enrichment metadata. Connected accounts reuse the
  // existing `unipile_accounts` table (no new table here). Int PKs to match
  // the rest of the schema. All idempotent (CREATE TABLE IF NOT EXISTS).
  {
    name: "0095_linkedin_enrichment.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`linkedin_enrichment_batches\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`uploaded_by_user_id\` int NOT NULL,
        \`source_type\` varchar(32) NOT NULL,
        \`status\` varchar(24) NOT NULL DEFAULT 'created',
        \`total_rows\` int NOT NULL DEFAULT 0,
        \`valid_rows\` int NOT NULL DEFAULT 0,
        \`invalid_rows\` int NOT NULL DEFAULT 0,
        \`matched_rows\` int NOT NULL DEFAULT 0,
        \`needs_review_rows\` int NOT NULL DEFAULT 0,
        \`failed_rows\` int NOT NULL DEFAULT 0,
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`started_at\` timestamp NULL,
        \`completed_at\` timestamp NULL,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_leb_ws\` (\`workspaceId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`linkedin_enrichment_batch_rows\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`batch_id\` int NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`original_url\` text NOT NULL,
        \`normalized_url\` varchar(255) NULL,
        \`provided_full_name\` varchar(200) NULL,
        \`provided_first_name\` varchar(100) NULL,
        \`provided_last_name\` varchar(100) NULL,
        \`provided_company\` varchar(200) NULL,
        \`provided_title\` varchar(200) NULL,
        \`provided_email\` varchar(320) NULL,
        \`provided_prospect_id\` int NULL,
        \`validation_status\` varchar(16) NOT NULL DEFAULT 'valid',
        \`validation_error\` varchar(300) NULL,
        \`match_status\` varchar(24) NULL,
        \`matched_prospect_id\` int NULL,
        \`match_score\` int NULL,
        \`match_reasons\` json NULL,
        \`enrichment_id\` int NULL,
        \`row_status\` varchar(24) NOT NULL DEFAULT 'pending',
        \`error_message\` text NULL,
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updated_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_lebr_batch\` (\`batch_id\`),
        INDEX \`ix_lebr_ws_matched\` (\`workspaceId\`, \`matched_prospect_id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`prospect_linkedin_enrichments\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`prospect_id\` int NOT NULL,
        \`linkedin_profile_url\` text NOT NULL,
        \`linkedin_profile_identifier\` varchar(200) NULL,
        \`linkedin_public_id\` varchar(200) NULL,
        \`linkedin_full_name\` varchar(200) NULL,
        \`linkedin_first_name\` varchar(100) NULL,
        \`linkedin_last_name\` varchar(100) NULL,
        \`linkedin_headline\` varchar(500) NULL,
        \`linkedin_location\` varchar(200) NULL,
        \`linkedin_profile_image_url\` text NULL,
        \`linkedin_profile_image_allowed\` tinyint(1) NOT NULL DEFAULT 0,
        \`current_title\` varchar(200) NULL,
        \`current_company_name\` varchar(200) NULL,
        \`current_company_linkedin_url\` text NULL,
        \`current_company_domain\` varchar(200) NULL,
        \`current_company_start_date\` date NULL,
        \`experience_history_json\` json NULL,
        \`education_history_json\` json NULL,
        \`skills_json\` json NULL,
        \`summary_about\` text NULL,
        \`industry\` varchar(120) NULL,
        \`languages_json\` json NULL,
        \`linkedin_match_status\` varchar(24) NOT NULL DEFAULT 'manual',
        \`linkedin_connection_degree\` varchar(16) NULL,
        \`linkedin_data_status\` varchar(24) NOT NULL DEFAULT 'pending',
        \`linkedin_source_type\` varchar(40) NOT NULL DEFAULT 'unipile_linkedin_profile',
        \`linkedin_source_vendor\` varchar(32) NOT NULL DEFAULT 'unipile',
        \`linkedin_source_account_id\` varchar(200) NULL,
        \`linkedin_last_retrieved_at\` timestamp NULL,
        \`linkedin_last_checked_at\` timestamp NULL,
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updated_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        UNIQUE INDEX \`uq_ple_ws_prospect\` (\`workspaceId\`, \`prospect_id\`),
        INDEX \`ix_ple_ws_url\` (\`workspaceId\`, \`linkedin_profile_identifier\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`prospect_linkedin_field_snapshots\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`prospect_id\` int NOT NULL,
        \`enrichment_id\` int NOT NULL,
        \`snapshot_hash\` varchar(64) NOT NULL,
        \`snapshot_json\` json NOT NULL,
        \`captured_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_plfs_ws_prospect\` (\`workspaceId\`, \`prospect_id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`prospect_linkedin_field_changes\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`prospect_id\` int NOT NULL,
        \`enrichment_id\` int NOT NULL,
        \`field_name\` varchar(64) NOT NULL,
        \`old_value\` text NULL,
        \`new_value\` text NULL,
        \`old_value_hash\` varchar(64) NULL,
        \`new_value_hash\` varchar(64) NULL,
        \`change_type\` varchar(40) NOT NULL,
        \`source_vendor\` varchar(32) NOT NULL DEFAULT 'unipile',
        \`source_type\` varchar(40) NOT NULL,
        \`confidence\` decimal(5,2) NULL,
        \`detected_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`acknowledged_at\` timestamp NULL,
        \`acknowledged_by_user_id\` int NULL,
        \`display_priority\` varchar(12) NOT NULL DEFAULT 'normal',
        \`is_visible\` tinyint(1) NOT NULL DEFAULT 1,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_plfc_ws_prospect_detected\` (\`workspaceId\`, \`prospect_id\`, \`detected_at\`),
        INDEX \`ix_plfc_ws_visible_ack\` (\`workspaceId\`, \`is_visible\`, \`acknowledged_at\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`linkedin_daily_check_jobs\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`status\` varchar(16) NOT NULL DEFAULT 'pending',
        \`checked_count\` int NOT NULL DEFAULT 0,
        \`changed_count\` int NOT NULL DEFAULT 0,
        \`failed_count\` int NOT NULL DEFAULT 0,
        \`trigger\` varchar(16) NOT NULL DEFAULT 'scheduled',
        \`started_at\` timestamp NULL,
        \`completed_at\` timestamp NULL,
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_ldcj_ws\` (\`workspaceId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    ],
  },

  // ── 0096: One-click LinkedIn enrichment jobs ──────────────────────────────
  // Prospect-oriented Enrich jobs (the URL-upload batch tables stay for the
  // admin import utility). Idempotent.
  {
    name: "0096_linkedin_enrichment_jobs.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`linkedin_enrichment_jobs\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`triggered_by_user_id\` int NOT NULL,
        \`trigger_type\` varchar(32) NOT NULL,
        \`status\` varchar(16) NOT NULL DEFAULT 'queued',
        \`total_prospects\` int NOT NULL DEFAULT 0,
        \`eligible_count\` int NOT NULL DEFAULT 0,
        \`enriched_count\` int NOT NULL DEFAULT 0,
        \`skipped_count\` int NOT NULL DEFAULT 0,
        \`failed_count\` int NOT NULL DEFAULT 0,
        \`needs_review_count\` int NOT NULL DEFAULT 0,
        \`conflict_count\` int NOT NULL DEFAULT 0,
        \`started_at\` timestamp NULL,
        \`completed_at\` timestamp NULL,
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_lej_ws\` (\`workspaceId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`linkedin_enrichment_job_items\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`job_id\` int NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`prospect_id\` int NOT NULL,
        \`linkedin_lookup_strategy\` varchar(40) NULL,
        \`linkedin_url_used\` text NULL,
        \`match_status\` varchar(24) NULL,
        \`match_score\` int NULL,
        \`status\` varchar(20) NOT NULL DEFAULT 'pending',
        \`error_message\` text NULL,
        \`started_at\` timestamp NULL,
        \`completed_at\` timestamp NULL,
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updated_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_leji_job\` (\`job_id\`),
        INDEX \`ix_leji_ws_prospect\` (\`workspaceId\`, \`prospect_id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    ],
  },

  {
    name: "0097_scoring_system.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`score_models\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`name\` varchar(160) NOT NULL,
        \`description\` text NULL,
        \`object_type\` varchar(16) NOT NULL,
        \`model_type\` varchar(16) NOT NULL,
        \`is_primary\` boolean NOT NULL DEFAULT false,
        \`status\` varchar(16) NOT NULL DEFAULT 'draft',
        \`impact_mode\` varchar(16) NOT NULL DEFAULT 'label',
        \`excellent_min\` int NOT NULL DEFAULT 80,
        \`good_min\` int NOT NULL DEFAULT 60,
        \`fair_min\` int NOT NULL DEFAULT 35,
        \`not_fit_max\` int NOT NULL DEFAULT 34,
        \`created_by_user_id\` int NOT NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        \`archived_at\` timestamp NULL,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_sm_ws\` (\`workspaceId\`, \`object_type\`, \`is_primary\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`score_criteria_groups\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`score_model_id\` int NOT NULL,
        \`name\` varchar(160) NOT NULL,
        \`description\` text NULL,
        \`max_points\` int NOT NULL,
        \`weight\` decimal(6,2) NULL,
        \`category_key\` varchar(48) NULL,
        \`order_index\` int NOT NULL DEFAULT 0,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_scg_model\` (\`workspaceId\`, \`score_model_id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`score_criteria\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`score_model_id\` int NOT NULL,
        \`group_id\` int NOT NULL,
        \`field_name\` varchar(80) NOT NULL,
        \`operator\` varchar(32) NOT NULL,
        \`value_json\` json NOT NULL,
        \`points\` int NOT NULL,
        \`impact_label\` varchar(32) NULL,
        \`criterion_type\` varchar(24) NOT NULL,
        \`category_key\` varchar(48) NULL,
        \`is_negative\` boolean NOT NULL DEFAULT false,
        \`is_disqualifier\` boolean NOT NULL DEFAULT false,
        \`explanation_template\` varchar(400) NULL,
        \`order_index\` int NOT NULL DEFAULT 0,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_sc_model\` (\`workspaceId\`, \`score_model_id\`),
        INDEX \`ix_sc_group\` (\`group_id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`score_results\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`score_model_id\` int NOT NULL,
        \`object_type\` varchar(16) NOT NULL,
        \`object_id\` int NOT NULL,
        \`raw_score\` int NOT NULL,
        \`max_possible_score\` int NOT NULL,
        \`normalized_score\` decimal(6,2) NOT NULL,
        \`rating\` varchar(16) NOT NULL,
        \`is_disqualified\` boolean NOT NULL DEFAULT false,
        \`disqualification_reasons\` json NULL,
        \`calculated_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        UNIQUE INDEX \`ix_sr_uniq\` (\`score_model_id\`, \`object_type\`, \`object_id\`),
        INDEX \`ix_sr_object\` (\`workspaceId\`, \`object_type\`, \`object_id\`),
        INDEX \`ix_sr_model_score\` (\`workspaceId\`, \`score_model_id\`, \`normalized_score\`),
        INDEX \`ix_sr_rating\` (\`workspaceId\`, \`rating\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`score_result_breakdowns\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`score_result_id\` int NOT NULL,
        \`criterion_id\` int NULL,
        \`group_name\` varchar(160) NOT NULL,
        \`field_name\` varchar(80) NOT NULL,
        \`matched\` boolean NOT NULL,
        \`points_awarded\` int NOT NULL,
        \`kind\` varchar(16) NOT NULL,
        \`explanation\` varchar(400) NOT NULL,
        \`old_value\` varchar(255) NULL,
        \`current_value\` varchar(255) NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_srb_result\` (\`score_result_id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`score_history\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`score_model_id\` int NOT NULL,
        \`object_type\` varchar(16) NOT NULL,
        \`object_id\` int NOT NULL,
        \`previous_score\` decimal(6,2) NULL,
        \`new_score\` decimal(6,2) NOT NULL,
        \`previous_rating\` varchar(16) NULL,
        \`new_rating\` varchar(16) NOT NULL,
        \`change_reason\` varchar(200) NULL,
        \`changed_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_sh_object\` (\`workspaceId\`, \`object_type\`, \`object_id\`, \`changed_at\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`priority_score_results\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`object_type\` varchar(16) NOT NULL,
        \`object_id\` int NOT NULL,
        \`person_fit_score\` decimal(6,2) NULL,
        \`company_fit_score\` decimal(6,2) NULL,
        \`intent_score\` decimal(6,2) NULL,
        \`engagement_score\` decimal(6,2) NULL,
        \`data_quality_score\` decimal(6,2) NULL,
        \`sequence_readiness_score\` decimal(6,2) NULL,
        \`priority_score\` decimal(6,2) NOT NULL,
        \`priority_rating\` varchar(16) NOT NULL,
        \`calculated_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        UNIQUE INDEX \`ix_psr_uniq\` (\`object_type\`, \`object_id\`, \`workspaceId\`),
        INDEX \`ix_psr_priority\` (\`workspaceId\`, \`priority_score\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`score_recalculation_jobs\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`score_model_id\` int NULL,
        \`job_type\` varchar(32) NOT NULL,
        \`status\` varchar(16) NOT NULL,
        \`total_records\` int NOT NULL DEFAULT 0,
        \`processed_records\` int NOT NULL DEFAULT 0,
        \`failed_records\` int NOT NULL DEFAULT 0,
        \`started_at\` timestamp NULL,
        \`completed_at\` timestamp NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_srj_status\` (\`workspaceId\`, \`status\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    ],
  },

  {
    name: "0098_company_account_system.sql",
    statements: [
      // ── Extend accounts (= workspace-account layer). Plain ADD COLUMN; errno
      //    1060 (dup field) tolerated for re-runs. ──
      `ALTER TABLE \`accounts\` ADD COLUMN \`global_organization_id\` int NULL`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`normalized_name\` varchar(200) NULL`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`normalized_domain\` varchar(200) NULL`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`website_url\` text NULL`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`linkedin_company_url\` text NULL`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`sub_industry\` varchar(80) NULL`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`employee_count\` int NULL`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`revenue\` decimal(16,2) NULL`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`description\` text NULL`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`hq_city\` varchar(80) NULL`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`hq_state\` varchar(80) NULL`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`hq_country\` varchar(80) NULL`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`company_phone\` varchar(40) NULL`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`founded_year\` int NULL`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`logo_url\` text NULL`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`logo_source_type\` varchar(32) NULL`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`logo_source_url\` text NULL`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`logo_status\` varchar(24) NOT NULL DEFAULT 'unknown'`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`logo_last_verified_at\` timestamp NULL`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`account_stage\` varchar(64) NULL`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`account_score\` decimal(6,2) NULL`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`account_rating\` varchar(16) NULL`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`crm_sync_status\` varchar(24) NOT NULL DEFAULT 'not_synced'`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`crm_external_id\` varchar(128) NULL`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`source_type\` varchar(32) NULL`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`data_status\` varchar(16) NOT NULL DEFAULT 'partial'`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`last_enriched_at\` timestamp NULL`,
      `ALTER TABLE \`accounts\` ADD COLUMN \`archived_at\` timestamp NULL`,
      `ALTER TABLE \`accounts\` ADD INDEX \`ix_acc_norm_domain\` (\`workspaceId\`, \`normalized_domain\`)`,
      `ALTER TABLE \`accounts\` ADD INDEX \`ix_acc_norm_name\` (\`workspaceId\`, \`normalized_name\`)`,
      `ALTER TABLE \`accounts\` ADD INDEX \`ix_acc_global_org\` (\`global_organization_id\`)`,
      // ── Extend prospects + contacts with company links ──
      `ALTER TABLE \`prospects\` ADD COLUMN \`account_id\` int NULL`,
      `ALTER TABLE \`prospects\` ADD COLUMN \`global_organization_id\` int NULL`,
      `ALTER TABLE \`prospects\` ADD COLUMN \`company_match_status\` varchar(16) NULL`,
      `ALTER TABLE \`prospects\` ADD INDEX \`ix_pro_account\` (\`workspaceId\`, \`account_id\`)`,
      `ALTER TABLE \`contacts\` ADD COLUMN \`global_organization_id\` int NULL`,
      `ALTER TABLE \`contacts\` ADD COLUMN \`company_name\` varchar(200) NULL`,
      `ALTER TABLE \`contacts\` ADD COLUMN \`company_domain\` varchar(200) NULL`,
      // ── New tables ──
      `CREATE TABLE IF NOT EXISTS \`global_organizations\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`name\` varchar(200) NOT NULL,
        \`normalized_name\` varchar(200) NOT NULL,
        \`domain\` varchar(200) NULL,
        \`normalized_domain\` varchar(200) NULL,
        \`website_url\` text NULL,
        \`linkedin_company_url\` text NULL,
        \`industry\` varchar(80) NULL,
        \`sub_industry\` varchar(80) NULL,
        \`employee_count\` int NULL,
        \`employee_count_range\` varchar(40) NULL,
        \`revenue\` decimal(16,2) NULL,
        \`revenue_range\` varchar(40) NULL,
        \`description\` text NULL,
        \`headquarters_city\` varchar(80) NULL,
        \`headquarters_state\` varchar(80) NULL,
        \`headquarters_country\` varchar(80) NULL,
        \`company_phone\` varchar(40) NULL,
        \`founded_year\` int NULL,
        \`logo_url\` text NULL,
        \`logo_source_type\` varchar(32) NULL,
        \`logo_status\` varchar(24) NOT NULL DEFAULT 'unknown',
        \`data_status\` varchar(16) NOT NULL DEFAULT 'partial',
        \`last_enriched_at\` timestamp NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_go_norm_domain\` (\`normalized_domain\`),
        INDEX \`ix_go_norm_name\` (\`normalized_name\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`contact_account_links\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`person_type\` varchar(12) NOT NULL,
        \`person_id\` int NOT NULL,
        \`account_id\` int NOT NULL,
        \`global_organization_id\` int NULL,
        \`relationship_type\` varchar(24) NOT NULL,
        \`title_at_company\` varchar(200) NULL,
        \`is_current\` boolean NOT NULL DEFAULT true,
        \`source_type\` varchar(32) NOT NULL,
        \`confidence\` decimal(6,2) NULL,
        \`linked_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_cal_person\` (\`workspaceId\`, \`person_type\`, \`person_id\`),
        INDEX \`ix_cal_account\` (\`workspaceId\`, \`account_id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`organization_domains\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`global_organization_id\` int NOT NULL,
        \`domain\` varchar(200) NOT NULL,
        \`normalized_domain\` varchar(200) NOT NULL,
        \`is_primary\` boolean NOT NULL DEFAULT false,
        \`source_type\` varchar(32) NOT NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_od_norm\` (\`normalized_domain\`),
        INDEX \`ix_od_org\` (\`global_organization_id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`account_domains\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`account_id\` int NOT NULL,
        \`domain\` varchar(200) NOT NULL,
        \`normalized_domain\` varchar(200) NOT NULL,
        \`is_primary\` boolean NOT NULL DEFAULT false,
        \`source_type\` varchar(32) NOT NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_ad_norm\` (\`workspaceId\`, \`normalized_domain\`),
        INDEX \`ix_ad_account\` (\`account_id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`organization_locations\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`global_organization_id\` int NOT NULL,
        \`location_type\` varchar(24) NULL,
        \`city\` varchar(80) NULL,
        \`state\` varchar(80) NULL,
        \`country\` varchar(80) NULL,
        \`address_raw\` text NULL,
        \`is_headquarters\` boolean NOT NULL DEFAULT false,
        \`source_type\` varchar(32) NOT NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_ol_org\` (\`global_organization_id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`organization_technologies\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`global_organization_id\` int NOT NULL,
        \`technology_name\` varchar(120) NOT NULL,
        \`technology_category\` varchar(80) NULL,
        \`source_type\` varchar(32) NOT NULL,
        \`detected_at\` timestamp NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_ot_org\` (\`global_organization_id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`organization_funding_events\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`global_organization_id\` int NOT NULL,
        \`funding_type\` varchar(48) NULL,
        \`amount\` decimal(18,2) NULL,
        \`currency\` varchar(8) NULL,
        \`announced_at\` date NULL,
        \`source_type\` varchar(32) NOT NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_ofe_org\` (\`global_organization_id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`organization_enrichment_events\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`account_id\` int NULL,
        \`global_organization_id\` int NULL,
        \`source_vendor\` varchar(48) NOT NULL,
        \`source_type\` varchar(32) NOT NULL,
        \`status\` varchar(24) NOT NULL,
        \`fields_updated\` json NULL,
        \`raw_summary\` json NULL,
        \`credits_used\` decimal(10,2) NULL DEFAULT 0,
        \`enriched_by_user_id\` int NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_oee_account\` (\`workspaceId\`, \`account_id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`company_logo_assets\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NULL,
        \`global_organization_id\` int NULL,
        \`account_id\` int NULL,
        \`logo_url\` text NULL,
        \`source_type\` varchar(32) NOT NULL,
        \`source_url\` text NULL,
        \`status\` varchar(24) NOT NULL,
        \`last_verified_at\` timestamp NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_cla_account\` (\`account_id\`),
        INDEX \`ix_cla_org\` (\`global_organization_id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    ],
  },

  {
    name: "0099_task_autopilot.sql",
    statements: [
      // ── Expand the tasks taxonomy + lifecycle (tasks-calls-deals spec §1). ──
      //    MODIFY includes ALL prior enum values (superset) so existing rows are
      //    preserved; re-running just re-sets the same definition (no error).
      `ALTER TABLE \`tasks\` MODIFY COLUMN \`type\` ENUM('call','email','meeting','linkedin','todo','follow_up','social_touch','manual_email','meeting_prep','crm_update','generic_action') NOT NULL DEFAULT 'todo'`,
      `ALTER TABLE \`tasks\` MODIFY COLUMN \`status\` ENUM('open','done','cancelled','in_progress','snoozed','draft') NOT NULL DEFAULT 'open'`,
      // ── New task columns. errno 1060 (dup field) tolerated for re-runs. ──
      `ALTER TABLE \`tasks\` ADD COLUMN \`sequenceId\` int NULL`,
      `ALTER TABLE \`tasks\` ADD COLUMN \`disposition\` varchar(48) NULL`,
      `ALTER TABLE \`tasks\` ADD COLUMN \`snoozedUntil\` timestamp NULL`,
      `ALTER TABLE \`tasks\` ADD COLUMN \`source\` ENUM('manual','sequence','ai','import','workflow') NOT NULL DEFAULT 'manual'`,
      `ALTER TABLE \`tasks\` ADD COLUMN \`aiReasoning\` text NULL`,
      `ALTER TABLE \`tasks\` ADD COLUMN \`aiConfidence\` int NULL`,
      `ALTER TABLE \`tasks\` ADD INDEX \`ix_task_source\` (\`workspaceId\`, \`status\`, \`source\`)`,
      // ── Task Autopilot per-workspace config on workspace_settings. ──
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`taskAutopilotMode\` ENUM('off','approval','auto') NOT NULL DEFAULT 'off'`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`taskAutopilotDailyCap\` int NOT NULL DEFAULT 25`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`taskAutopilotLastRunAt\` timestamp NULL`,
    ],
  },

  {
    name: "0100_meetings.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`meetings\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`ownerUserId\` int NULL,
        \`relatedType\` varchar(30) NULL,
        \`relatedId\` int NULL,
        \`contactName\` varchar(200) NULL,
        \`contactEmail\` varchar(320) NULL,
        \`company\` varchar(200) NULL,
        \`title\` varchar(240) NOT NULL,
        \`status\` ENUM('proposed','invited','scheduled','completed','no_show','cancelled','rescheduled') NOT NULL DEFAULT 'proposed',
        \`proposedTimes\` json NULL,
        \`scheduledAt\` timestamp NULL,
        \`durationMin\` int NOT NULL DEFAULT 30,
        \`meetingUrl\` text NULL,
        \`location\` varchar(240) NULL,
        \`inviteMessage\` text NULL,
        \`source\` ENUM('manual','ai','are','inbound') NOT NULL DEFAULT 'manual',
        \`aiReasoning\` text NULL,
        \`aiConfidence\` int NULL,
        \`inviteSent\` boolean NOT NULL DEFAULT false,
        \`calendarEventId\` int NULL,
        \`calendarAccountId\` int NULL,
        \`disposition\` varchar(48) NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_meeting_status\` (\`workspaceId\`, \`status\`),
        INDEX \`ix_meeting_owner\` (\`workspaceId\`, \`ownerUserId\`),
        INDEX \`ix_meeting_rel\` (\`relatedType\`, \`relatedId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`meetingAutopilotMode\` ENUM('off','approval','auto') NOT NULL DEFAULT 'off'`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`meetingAutopilotDailyCap\` int NOT NULL DEFAULT 10`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`meetingAutopilotLastRunAt\` timestamp NULL`,
    ],
  },

  {
    name: "0101_reply_classification.sql",
    statements: [
      // ── AI reply classification + autonomous handling on email_replies ──
      `ALTER TABLE \`email_replies\` ADD COLUMN \`replyClass\` varchar(48) NULL`,
      `ALTER TABLE \`email_replies\` ADD COLUMN \`sentiment\` varchar(16) NULL`,
      `ALTER TABLE \`email_replies\` ADD COLUMN \`classConfidence\` int NULL`,
      `ALTER TABLE \`email_replies\` ADD COLUMN \`classReasoning\` text NULL`,
      `ALTER TABLE \`email_replies\` ADD COLUMN \`suggestedReply\` text NULL`,
      `ALTER TABLE \`email_replies\` ADD COLUMN \`classifiedAt\` timestamp NULL`,
      `ALTER TABLE \`email_replies\` ADD COLUMN \`autoActionTaken\` varchar(48) NULL`,
      `ALTER TABLE \`email_replies\` ADD COLUMN \`meetingId\` int NULL`,
      `ALTER TABLE \`email_replies\` ADD COLUMN \`handledAt\` timestamp NULL`,
      `ALTER TABLE \`email_replies\` ADD COLUMN \`handledBy\` varchar(16) NULL`,
      `ALTER TABLE \`email_replies\` ADD INDEX \`ix_er_class\` (\`workspaceId\`, \`replyClass\`)`,
      // ── Conversation Autopilot config ──
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`conversationAutopilotMode\` ENUM('off','approval','auto') NOT NULL DEFAULT 'off'`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`conversationAutopilotDailyCap\` int NOT NULL DEFAULT 100`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`conversationAutopilotLastRunAt\` timestamp NULL`,
    ],
  },

  {
    name: "0102_deal_autopilot.sql",
    statements: [
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`dealAutopilotMode\` ENUM('off','approval','auto') NOT NULL DEFAULT 'off'`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`dealAutopilotDailyCap\` int NOT NULL DEFAULT 50`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`dealAutopilotLastRunAt\` timestamp NULL`,
    ],
  },

  {
    name: "0103_forms.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`forms\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`publicId\` varchar(32) NOT NULL,
        \`title\` varchar(200) NOT NULL,
        \`description\` text NULL,
        \`fields\` json NULL,
        \`status\` ENUM('active','inactive') NOT NULL DEFAULT 'active',
        \`autoCreateLead\` boolean NOT NULL DEFAULT true,
        \`autoRoute\` boolean NOT NULL DEFAULT true,
        \`autoEnrollSequenceId\` int NULL,
        \`redirectUrl\` text NULL,
        \`submitCount\` int NOT NULL DEFAULT 0,
        \`createdByUserId\` int NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`uq_form_public\` (\`publicId\`),
        INDEX \`ix_form_ws\` (\`workspaceId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`form_submissions\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`formId\` int NOT NULL,
        \`data\` json NULL,
        \`name\` varchar(200) NULL,
        \`email\` varchar(320) NULL,
        \`company\` varchar(200) NULL,
        \`leadId\` int NULL,
        \`routedToUserId\` int NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        INDEX \`ix_fsub_form\` (\`workspaceId\`, \`formId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    ],
  },

  {
    name: "0104_sequence_templates.sql",
    statements: [
      `ALTER TABLE \`sequences\` ADD COLUMN \`isTemplate\` boolean NOT NULL DEFAULT false`,
      `ALTER TABLE \`sequences\` ADD COLUMN \`visibility\` ENUM('private','team') NOT NULL DEFAULT 'team'`,
      `ALTER TABLE \`sequences\` ADD COLUMN \`sourceTemplateId\` int NULL`,
      `ALTER TABLE \`sequences\` ADD COLUMN \`assignedToUserId\` int NULL`,
      `ALTER TABLE \`sequences\` ADD INDEX \`ix_seq_template\` (\`workspaceId\`, \`isTemplate\`)`,
    ],
  },

  {
    name: "0105_template_snippet_sharing.sql",
    statements: [
      `ALTER TABLE \`email_templates\` ADD COLUMN \`visibility\` ENUM('private','team') NOT NULL DEFAULT 'team'`,
      `ALTER TABLE \`email_snippets\` ADD COLUMN \`visibility\` ENUM('private','team') NOT NULL DEFAULT 'team'`,
    ],
  },

  {
    name: "0106_social_message_classification.sql",
    statements: [
      `ALTER TABLE \`unipile_messages\` ADD COLUMN \`replyClass\` varchar(48) NULL`,
      `ALTER TABLE \`unipile_messages\` ADD COLUMN \`sentiment\` varchar(16) NULL`,
      `ALTER TABLE \`unipile_messages\` ADD COLUMN \`classConfidence\` int NULL`,
      `ALTER TABLE \`unipile_messages\` ADD COLUMN \`classReasoning\` text NULL`,
      `ALTER TABLE \`unipile_messages\` ADD COLUMN \`classifiedAt\` timestamp NULL`,
      `ALTER TABLE \`unipile_messages\` ADD COLUMN \`autoActionTaken\` varchar(48) NULL`,
      `ALTER TABLE \`unipile_messages\` ADD COLUMN \`meetingId\` int NULL`,
      `ALTER TABLE \`unipile_messages\` ADD COLUMN \`handledAt\` timestamp NULL`,
    ],
  },

  {
    name: "0107_social_autopilot_settings.sql",
    statements: [
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`socialAutopilotMode\` enum('off','approval','auto') NOT NULL DEFAULT 'off'`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`socialAutopilotDailyCap\` int NOT NULL DEFAULT 50`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`socialAutopilotLastRunAt\` timestamp NULL`,
    ],
  },

  {
    name: "0108_website_visits.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`website_visits\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`visitorId\` varchar(64) NOT NULL,
        \`path\` varchar(1000) NOT NULL,
        \`referrer\` varchar(1000) NULL,
        \`contactId\` int NULL,
        \`leadId\` int NULL,
        \`intent\` varchar(16) NULL,
        \`userAgent\` varchar(500) NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        KEY \`ix_wv_ws\` (\`workspaceId\`, \`createdAt\`),
        KEY \`ix_wv_visitor\` (\`visitorId\`),
        KEY \`ix_wv_contact\` (\`contactId\`),
        KEY \`ix_wv_lead\` (\`leadId\`)
      )`,
    ],
  },

  {
    name: "0109_job_change_autopilot.sql",
    statements: [
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`jobChangeAutopilotMode\` enum('off','approval','auto') NOT NULL DEFAULT 'off'`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`jobChangeAutopilotDailyCap\` int NOT NULL DEFAULT 25`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`jobChangeAutopilotLastRunAt\` timestamp NULL`,
    ],
  },

  {
    name: "0110_booking_links.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`booking_links\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`userId\` int NOT NULL,
        \`slug\` varchar(80) NOT NULL,
        \`title\` varchar(160) NOT NULL DEFAULT 'Book a meeting',
        \`description\` varchar(500) NULL,
        \`durationMin\` int NOT NULL DEFAULT 30,
        \`active\` boolean NOT NULL DEFAULT true,
        \`bookingCount\` int NOT NULL DEFAULT 0,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`ux_booking_slug\` (\`slug\`),
        UNIQUE KEY \`ux_booking_user\` (\`workspaceId\`, \`userId\`)
      )`,
    ],
  },

  {
    name: "0111_meeting_reminder.sql",
    statements: [
      `ALTER TABLE \`meetings\` ADD COLUMN \`reminderSentAt\` timestamp NULL`,
    ],
  },

  {
    name: "0112_landing_pages.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`landing_pages\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`slug\` varchar(80) NOT NULL,
        \`name\` varchar(160) NOT NULL,
        \`status\` enum('draft','published') NOT NULL DEFAULT 'draft',
        \`headline\` varchar(240) NOT NULL,
        \`subheadline\` varchar(500) NULL,
        \`heroImageUrl\` text NULL,
        \`themeColor\` varchar(16) NOT NULL DEFAULT '#14B89A',
        \`sections\` json NULL,
        \`seoDescription\` varchar(300) NULL,
        \`formHeading\` varchar(200) NOT NULL DEFAULT 'Get in touch',
        \`ctaButtonLabel\` varchar(80) NOT NULL DEFAULT 'Submit',
        \`formFields\` json NULL,
        \`autoCreateLead\` boolean NOT NULL DEFAULT true,
        \`autoRoute\` boolean NOT NULL DEFAULT true,
        \`autoEnrollSequenceId\` int NULL,
        \`redirectUrl\` text NULL,
        \`viewCount\` int NOT NULL DEFAULT 0,
        \`submitCount\` int NOT NULL DEFAULT 0,
        \`createdByUserId\` int NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`ux_lp_slug\` (\`slug\`),
        KEY \`ix_lp_ws\` (\`workspaceId\`, \`status\`)
      )`,
    ],
  },

  {
    name: "0113_landing_page_booking_cta.sql",
    statements: [
      `ALTER TABLE \`landing_pages\` ADD COLUMN \`showBookingCta\` boolean NOT NULL DEFAULT false`,
    ],
  },

  // ── 0114: per-user colour theme (synced across devices) ──────────────────
  {
    name: "0114_user_theme_palette.sql",
    statements: [
      `ALTER TABLE \`users\` ADD COLUMN \`theme_palette\` varchar(16) NULL`,
    ],
  },

  // ── 0115: booking-link working hours + timezone ───────────────────────────
  {
    name: "0115_booking_link_hours.sql",
    statements: [
      `ALTER TABLE \`booking_links\` ADD COLUMN \`timezone\` varchar(64) NULL`,
      `ALTER TABLE \`booking_links\` ADD COLUMN \`startHour\` int NOT NULL DEFAULT 9`,
      `ALTER TABLE \`booking_links\` ADD COLUMN \`endHour\` int NOT NULL DEFAULT 17`,
      `ALTER TABLE \`booking_links\` ADD COLUMN \`workDays\` varchar(20) NOT NULL DEFAULT '1,2,3,4,5'`,
    ],
  },

  // ── 0116: per-user TOTP multi-factor authentication ──────────────────────
  {
    name: "0116_user_mfa_totp.sql",
    statements: [
      `ALTER TABLE \`users\` ADD COLUMN \`mfa_totp_secret\` varchar(64) NULL`,
      `ALTER TABLE \`users\` ADD COLUMN \`mfa_totp_enabled_at\` timestamp NULL`,
    ],
  },

  // ── 0117: workspace email sending preferences ─────────────────────────────
  {
    name: "0117_email_sending_prefs.sql",
    statements: [
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`emailOpenTracking\` boolean NOT NULL DEFAULT true`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`emailClickTracking\` boolean NOT NULL DEFAULT true`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`emailUnsubscribeHeader\` boolean NOT NULL DEFAULT false`,
    ],
  },

  // ── 0118: sending_accounts mailbox setup flow (Settings → Mailboxes) ──────
  {
    name: "0118_sending_account_mailbox_setup.sql",
    statements: [
      `ALTER TABLE \`sending_accounts\` MODIFY COLUMN \`provider\` ENUM('outlook_oauth','amazon_ses','generic_smtp','google_oauth') NOT NULL`,
      `ALTER TABLE \`sending_accounts\` ADD COLUMN \`isDefault\` boolean NOT NULL DEFAULT false`,
      `ALTER TABLE \`sending_accounts\` ADD COLUMN \`aliases\` json NULL`,
      `ALTER TABLE \`sending_accounts\` ADD COLUMN \`hourlySendLimit\` int NOT NULL DEFAULT 6`,
      `ALTER TABLE \`sending_accounts\` ADD COLUMN \`delaySeconds\` int NOT NULL DEFAULT 600`,
      `ALTER TABLE \`sending_accounts\` ADD COLUMN \`signature\` text NULL`,
      `ALTER TABLE \`sending_accounts\` ADD COLUMN \`signatureCompleted\` boolean NOT NULL DEFAULT false`,
      `ALTER TABLE \`sending_accounts\` ADD COLUMN \`sendingLimitsCompleted\` boolean NOT NULL DEFAULT false`,
      `ALTER TABLE \`sending_accounts\` ADD COLUMN \`optOutCompleted\` boolean NOT NULL DEFAULT false`,
      `ALTER TABLE \`sending_accounts\` ADD COLUMN \`optOutEnabled\` boolean NOT NULL DEFAULT false`,
      `ALTER TABLE \`sending_accounts\` ADD COLUMN \`optOutMessage\` text NULL`,
      `ALTER TABLE \`sending_accounts\` ADD COLUMN \`forwardingEmail\` varchar(320) NULL`,
    ],
  },

  // ── 0119: workspace sequence opt-out footer (Settings → Email settings) ────
  {
    name: "0119_email_sequence_optout.sql",
    statements: [
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`emailSequenceOptOutEnabled\` boolean NOT NULL DEFAULT false`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`emailSequenceOptOutMessage\` text NULL`,
    ],
  },

  // ── 0120: Grok voice agents (xAI Voice Agent API) ──────────────────────────
  {
    name: "0120_grok_voice_agents.sql",
    statements: [
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`xaiApiKeyEnc\` text NULL`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`xaiVoiceModel\` varchar(64) NULL`,
      `CREATE TABLE IF NOT EXISTS \`voice_agents\` (
        \`id\` int AUTO_INCREMENT NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`ownerUserId\` int NULL,
        \`name\` varchar(120) NOT NULL,
        \`purpose\` enum('outbound_outreach','callback_receptionist') NOT NULL DEFAULT 'outbound_outreach',
        \`voice\` varchar(40) NOT NULL DEFAULT 'eve',
        \`model\` varchar(64) NOT NULL DEFAULT 'grok-voice-latest',
        \`instructions\` text NULL,
        \`phoneNumber\` varchar(32) NULL,
        \`sipWebhookSecretEnc\` text NULL,
        \`languageHint\` varchar(16) NULL,
        \`status\` enum('active','paused') NOT NULL DEFAULT 'active',
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        CONSTRAINT \`voice_agents_id\` PRIMARY KEY(\`id\`),
        INDEX \`ix_va_ws\` (\`workspaceId\`),
        INDEX \`ix_va_owner\` (\`ownerUserId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS \`voice_calls\` (
        \`id\` int AUTO_INCREMENT NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`agentId\` int NOT NULL,
        \`direction\` enum('outbound','inbound') NOT NULL,
        \`toNumber\` varchar(32) NULL,
        \`fromNumber\` varchar(32) NULL,
        \`xaiCallId\` varchar(128) NULL,
        \`status\` enum('queued','ringing','in_progress','completed','failed','no_answer') NOT NULL DEFAULT 'queued',
        \`outcome\` text NULL,
        \`relatedType\` varchar(24) NULL,
        \`relatedId\` int NULL,
        \`userId\` int NULL,
        \`durationSec\` int NULL,
        \`startedAt\` timestamp NULL,
        \`endedAt\` timestamp NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT \`voice_calls_id\` PRIMARY KEY(\`id\`),
        INDEX \`ix_vc_ws\` (\`workspaceId\`,\`createdAt\`),
        INDEX \`ix_vc_agent\` (\`agentId\`),
        INDEX \`ix_vc_xai\` (\`xaiCallId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    ],
  },

  // ── 0121: saved reports (/reports builder) + mailbox warmup engine ─────────
  {
    name: "0121_reports_and_warmup.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`saved_reports\` (
        \`id\` int AUTO_INCREMENT NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`ownerUserId\` int NOT NULL,
        \`name\` varchar(160) NOT NULL,
        \`object\` varchar(32) NOT NULL,
        \`config\` json NOT NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        CONSTRAINT \`saved_reports_id\` PRIMARY KEY(\`id\`),
        INDEX \`ix_sr_ws\` (\`workspaceId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `ALTER TABLE \`sending_accounts\` ADD COLUMN \`warmupStartedAt\` timestamp NULL`,
      `ALTER TABLE \`sending_accounts\` ADD COLUMN \`warmupSentToday\` int NOT NULL DEFAULT 0`,
      `ALTER TABLE \`sending_accounts\` ADD COLUMN \`warmupTodayDate\` varchar(10) NULL`,
      `ALTER TABLE \`sending_accounts\` ADD COLUMN \`warmupTotalSent\` int NOT NULL DEFAULT 0`,
      `ALTER TABLE \`sending_accounts\` ADD COLUMN \`warmupLastSentAt\` timestamp NULL`,
    ],
  },

  // ── 0122: scheduled report emailing ────────────────────────────────────────
  {
    name: "0122_report_scheduling.sql",
    statements: [
      `ALTER TABLE \`saved_reports\` ADD COLUMN \`scheduleFreq\` enum('none','daily','weekly','monthly') NOT NULL DEFAULT 'none'`,
      `ALTER TABLE \`saved_reports\` ADD COLUMN \`scheduleRecipients\` text NULL`,
      `ALTER TABLE \`saved_reports\` ADD COLUMN \`scheduleLastSentAt\` timestamp NULL`,
    ],
  },

  // ── 0123: one-time — start warmup on every sender-pool member mailbox ──────
  // (User-requested 2026-07-12. The engine still skips accounts without SMTP
  //  creds, ramps 2/day → 40/day, and only mails connection-verified peers.)
  {
    name: "0123_enable_warmup_for_pool_members.sql",
    statements: [
      `UPDATE \`sending_accounts\` sa
        JOIN \`sender_pool_members\` spm ON spm.\`accountId\` = sa.\`id\`
        SET sa.\`warmupStatus\` = 'in_progress'
        WHERE sa.\`warmupStatus\` = 'not_started' AND sa.\`enabled\` = 1`,
    ],
  },

  // ── 0124: Apollo.io as an ARE prospect source ─────────────────────────────
  // BYOK Apollo key (same AES-256-GCM pattern as the AI/xAI keys) + a daily
  // record-pull cap. Apollo is used SEARCH-ONLY (zero Apollo credits): the
  // People Search endpoint returns names/titles/company/domain but no emails,
  // and costs nothing. Emails are then resolved by the existing Reoon-backed
  // finder from the company domain Apollo supplies.
  //
  // are_scrape_jobs.sourceType gains 'apollo' and 'internal' so those sources
  // get their own job rows in the Scraper tab. prospect_queue.sourceType
  // already carries 'apollo'/'internal_contact'/'internal_lead' — no change
  // needed there.
  {
    name: "0124_apollo_source.sql",
    statements: [
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`apolloApiKeyEnc\` text NULL`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`apolloDailyPullCap\` int NOT NULL DEFAULT 50`,
      `ALTER TABLE \`are_scrape_jobs\` MODIFY COLUMN \`sourceType\` enum('google_business','linkedin_company','linkedin_people','web_scrape','news','industry_events','apollo','internal') NOT NULL`,
    ],
  },

  // ── 0125: per-workspace company/branding profile ──────────────────────────
  // Branding was almost entirely dead-wired: brandPrimary/brandAccent were
  // stored but never applied, brand_voice_profiles were never read by any AI
  // path, and there was NO store for the seller's OWN company facts (every
  // ARE/outreach prompt described the PROSPECT's company, never ours). These
  // columns hold the workspace's own company profile so the app UI (colors,
  // logo) and the AI generators (sequence/email writers) can finally reflect
  // each workspace's brand. Colours already exist on this table; the logo
  // reuses workspaces.logoUrl (set via workspace.updateBranding).
  {
    name: "0125_workspace_company_branding.sql",
    statements: [
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`companyDescription\` text NULL`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`valueProposition\` text NULL`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`companyIndustry\` varchar(120) NULL`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`companyWebsite\` varchar(255) NULL`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`companyKeywords\` json NULL`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`companyTopics\` json NULL`,
    ],
  },

  // ── 0126: drop the two dead social/LinkedIn systems' tables ───────────────
  // Their code was removed in b9cc065 (user-directed) and this drop was
  // explicitly approved afterwards. Both systems were fake:
  //   - social_accounts / social_posts backed the stub publishing router —
  //     connectAccount wrote a placeholder token ("Connected (stub)") and
  //     publishNowStub INVENTED impressions/engagements/clicks, which then
  //     flowed into campaign analytics as if real.
  //   - linkedin_connections backed the legacy /my-linkedin page, a
  //     non-Unipile store that automated nothing.
  // The real social integration is Unipile (`unipile_accounts`) — untouched.
  // DESTRUCTIVE + IRREVERSIBLE: verify with dangerZone.tableStatus first.
  {
    name: "0126_drop_dead_social_tables.sql",
    statements: [
      "DROP TABLE IF EXISTS `social_posts`",
      "DROP TABLE IF EXISTS `social_accounts`",
      "DROP TABLE IF EXISTS `linkedin_connections`",
    ],
  },

  // ── 0127: optimisation recommendations store ──────────────────────────────
  // Phase 2 of the continuous-optimisation layer. ONE table for every
  // "here's a tweak worth making" proposal across all modules, so the
  // approve → apply → attribute → revert lifecycle is implemented once.
  //
  // `proposedValue` holds a machine-applicable patch (not prose) and
  // `currentValue` the value it replaces — that pairing is what makes the
  // later Auto mode and its auto-revert possible. `evidence`/`sampleSize`/
  // `confidence` travel with the proposal so a claim from 3 sends can never be
  // displayed as confidently as one from 300.
  //
  // Dedupe is check-then-insert in code, NOT a unique index: scopeId is NULL
  // for global-scope rows and MySQL treats NULLs as distinct in unique
  // indexes, so a unique index would silently admit duplicate globals.
  {
    name: "0127_optimization_recommendations.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`optimization_recommendations\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`module\` enum('sequences','messaging','sourcing','voice','crm','icp','sdr_coaching') NOT NULL,
        \`scopeType\` enum('global','campaign','sequence','source','step') NOT NULL DEFAULT 'global',
        \`scopeId\` int NULL,
        \`scopeLabel\` varchar(160) NULL,
        \`kind\` varchar(64) NOT NULL,
        \`title\` varchar(240) NOT NULL,
        \`rationale\` text NULL,
        \`evidence\` json NULL,
        \`sampleSize\` int NOT NULL DEFAULT 0,
        \`confidence\` enum('low','medium','high') NOT NULL DEFAULT 'low',
        \`currentValue\` json NULL,
        \`proposedValue\` json NULL,
        \`status\` enum('pending','approved','applied','dismissed','reverted','superseded') NOT NULL DEFAULT 'pending',
        \`appliedAt\` timestamp NULL,
        \`appliedByUserId\` int NULL,
        \`dismissedAt\` timestamp NULL,
        \`dismissedByUserId\` int NULL,
        \`resultDelta\` json NULL,
        \`generatedBy\` varchar(40) NOT NULL DEFAULT 'rules',
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        KEY \`ix_optrec_ws\` (\`workspaceId\`, \`status\`),
        KEY \`ix_optrec_scope\` (\`workspaceId\`, \`module\`, \`scopeType\`, \`scopeId\`)
      )`,
    ],
  },

  // ── 0128: self-optimisation autonomy mode ─────────────────────────────────
  // Phase 3. Unlike the other autopilots (which create tasks/drafts for
  // humans), this one edits the outbound machine itself — retiring sequence
  // steps, dropping prospect sources. Default is 'approval', NOT 'auto': the
  // system should earn trust by making visibly good calls under review before
  // it is allowed to change live outbound unattended.
  // optimizationDailyCap is a change budget — constant tweaking would destroy
  // the ability to attribute any result to any change.
  {
    name: "0128_optimization_autonomy.sql",
    statements: [
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`optimizationMode\` enum('off','approval','auto') NOT NULL DEFAULT 'approval'`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`optimizationDailyCap\` int NOT NULL DEFAULT 3`,
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`optimizationLastRunAt\` timestamp NULL`,
    ],
  },

  // ── 0129: ARE open tracking ───────────────────────────────────────────────
  // ARE campaign mail goes out through sendCampaignEmailViaPool, which injected
  // no tracking pixel — so opens were the one funnel stage the optimisation
  // layer was blind to (the A/B tab honestly reported "Opens: not tracked").
  // The token is per-SEND so an open resolves to an exact campaign + step +
  // variant, which a per-prospect token could not do.
  // openedAt records only the FIRST open: Apple Mail Privacy Protection and
  // security scanners prefetch images, so "was this opened at all" is far more
  // trustworthy than a raw count — and it lets the ARE email_open signal fire
  // once per message instead of once per pixel hit (that signal triggers an LLM
  // enhancement pass, so per-hit firing would be a cost explosion).
  {
    name: "0129_are_open_tracking.sql",
    statements: [
      "ALTER TABLE `are_execution_queue` ADD COLUMN `trackingToken` varchar(64) NULL",
      "ALTER TABLE `are_execution_queue` ADD COLUMN `openedAt` timestamp NULL",
      "ALTER TABLE `are_execution_queue` ADD COLUMN `openCount` int NOT NULL DEFAULT 0",
      "CREATE INDEX `ix_aeq_token` ON `are_execution_queue` (`trackingToken`)",
    ],
  },

  // ── 0130: inbound AI chat agent ───────────────────────────────────────────
  // Apollo "Chat" parity: an AI agent on a public page (/c/:slug, embeddable
  // as an iframe) that qualifies visitors, captures a routed lead, and in
  // `auto` mode books a real meeting through the same path as /b/:slug.
  //
  // Every other meeting source in the product depends on outbound sending.
  // This one does not, which is the point: it produces booked meetings with
  // zero send volume, zero deliverability exposure and zero credit spend.
  //
  // Transcript lives in a json column on the session rather than a messages
  // table — a conversation is only ever read whole, and the alternative adds
  // a join to every public turn for no query we actually make.
  //
  // `token` is the visitor's ONLY credential: it is the unique key, it is
  // generated server-side, and no public procedure accepts a session id.
  {
    name: "0130_chat_agents.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`chat_agents\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`slug\` varchar(80) NOT NULL,
        \`name\` varchar(160) NOT NULL,
        \`status\` enum('draft','published') NOT NULL DEFAULT 'draft',
        \`mode\` enum('off','approval','auto') NOT NULL DEFAULT 'off',
        \`displayName\` varchar(120) NOT NULL DEFAULT 'Assistant',
        \`greeting\` varchar(500) NOT NULL DEFAULT 'Hi! What brings you here today?',
        \`persona\` text NULL,
        \`themeColor\` varchar(16) NOT NULL DEFAULT '#14B89A',
        \`qualifyingQuestions\` json NULL,
        \`qualifyThreshold\` int NOT NULL DEFAULT 60,
        \`bookingUserId\` int NULL,
        \`autoCreateLead\` boolean NOT NULL DEFAULT true,
        \`autoRoute\` boolean NOT NULL DEFAULT true,
        \`autoEnrollSequenceId\` int NULL,
        \`sessionCount\` int NOT NULL DEFAULT 0,
        \`leadCount\` int NOT NULL DEFAULT 0,
        \`meetingCount\` int NOT NULL DEFAULT 0,
        \`createdByUserId\` int NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`ux_chat_agent_slug\` (\`slug\`),
        KEY \`ix_chat_agent_ws\` (\`workspaceId\`, \`status\`)
      )`,
      `CREATE TABLE IF NOT EXISTS \`chat_sessions\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`agentId\` int NOT NULL,
        \`token\` varchar(64) NOT NULL,
        \`visitorName\` varchar(200) NULL,
        \`visitorEmail\` varchar(320) NULL,
        \`visitorCompany\` varchar(200) NULL,
        \`visitorPhone\` varchar(40) NULL,
        \`messages\` json NULL,
        \`messageCount\` int NOT NULL DEFAULT 0,
        \`status\` enum('active','qualified','booked','closed') NOT NULL DEFAULT 'active',
        \`qualified\` boolean NOT NULL DEFAULT false,
        \`score\` int NOT NULL DEFAULT 0,
        \`intent\` varchar(240) NULL,
        \`aiSummary\` varchar(1000) NULL,
        \`leadId\` int NULL,
        \`meetingId\` int NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`ux_chat_session_token\` (\`token\`),
        KEY \`ix_chat_session_agent\` (\`workspaceId\`, \`agentId\`, \`status\`)
      )`,
    ],
  },

  // ── 0131: Reoon API key as workspace BYOK ─────────────────────────────────
  // Reoon backs the first-party email finder (company-site scrape → name
  // patterns → verify) — the ONLY email path left now that paid Apollo
  // enrichment is permanently off the table. It was also the only integration
  // whose key could not be entered in the app: `process.env.REOON_API_KEY` and
  // nothing else, while Anthropic/OpenAI/Gemini/xAI/Apollo all had encrypted
  // per-workspace columns.
  //
  // getReoonKey() reads this column FIRST and falls back to the env var, so a
  // deployment that already sets REOON_API_KEY keeps working untouched and can
  // migrate whenever it likes.
  {
    name: "0131_reoon_byok.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `reoonApiKeyEnc` text NULL",
    ],
  },

  // ── 0132: backlog enrichment sweeper ──────────────────────────────────────
  // The first-party email finder only ever ran at SOURCING time (inside the ARE
  // engine) or one prospect at a time from the UI. Nothing swept prospects that
  // predate that path — which is why a workspace can hold hundreds of sourced
  // people with a company domain, a real name, and no email.
  //
  // 'approval' here means "runs only when a human presses the button", not
  // "queues a draft for review": enrichment writes data, it never sends
  // anything, so the only thing worth gating is unattended Reoon credit spend.
  // Default 'off' — never start spending someone's verification credits on a
  // backlog they didn't ask you to touch.
  {
    name: "0132_enrichment_sweeper.sql",
    statements: [
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`enrichmentSweepMode\` enum('off','approval','auto') NOT NULL DEFAULT 'off'`,
      "ALTER TABLE `workspace_settings` ADD COLUMN `enrichmentSweepDailyCap` int NOT NULL DEFAULT 50",
      "ALTER TABLE `workspace_settings` ADD COLUMN `enrichmentSweepLastRunAt` timestamp NULL",
    ],
  },

  // ── 0133: Elsie on/off follows the user ───────────────────────────────────
  // The in-app guide toggle was localStorage only, so a user who turned it off
  // met it again on their next machine. Mirrors themePalette (0114), which
  // already syncs a per-user UI choice for exactly this reason.
  //
  // NULL means "never set", which resolves to ON — a new user is precisely who
  // the guide exists for, and the toggle is one visible click away.
  {
    name: "0133_elsie_pref.sql",
    statements: [
      "ALTER TABLE `users` ADD COLUMN `elsie_enabled` boolean NULL",
    ],
  },

  // ── 0134: daily LinkedIn company backfill ─────────────────────────────────
  // Measured before building the schedule, not after: LinkedIn withholds work
  // history for out-of-network profiles, so the employer has to be read out of
  // the headline, and only ~30% of headlines carry one ("CFO at Acme" yes,
  // "Making numbers make sense!" no). Clearing a ~212-row backlog is therefore
  // days of allowance, which is precisely why it belongs on a capped schedule
  // rather than in one long attended run.
  //
  // Its own switch and its own cap because it spends a different budget from
  // the enrichment sweep: LinkedIn lookups (~100/day on the connected account)
  // rather than Reoon credits. Default cap 50 leaves half the day's allowance
  // for interactive use, same reasoning as the sweep's CREDIT_FLOOR.
  {
    name: "0134_company_backfill.sql",
    statements: [
      `ALTER TABLE \`workspace_settings\` ADD COLUMN \`companyBackfillMode\` enum('off','approval','auto') NOT NULL DEFAULT 'off'`,
      "ALTER TABLE `workspace_settings` ADD COLUMN `companyBackfillDailyCap` int NOT NULL DEFAULT 50",
      "ALTER TABLE `workspace_settings` ADD COLUMN `companyBackfillLastRunAt` timestamp NULL",
    ],
  },

  // ── 0135: install the chat agent on Velocity-hosted public pages ──────────
  // The agent has been autonomous and correct since 0130 and has booked nothing,
  // for the dullest possible reason: it was not installed anywhere. It converts
  // where visitors already are, and Velocity already hosts pages visitors land
  // on — /l/:slug landing pages and /b/:slug booking pages.
  //
  // ONE switch on the agent, not a picker on each page. "Install my agent on
  // the pages you host for me" is a single decision; a per-page picker would be
  // one more place to forget, and forgetting looks identical to working.
  {
    name: "0135_chat_agent_hosted_pages.sql",
    statements: [
      "ALTER TABLE `chat_agents` ADD COLUMN `showOnHostedPages` boolean NOT NULL DEFAULT false",
    ],
  },

  // ── 0136: what the chat agent is allowed to KNOW ──────────────────────────
  // Measured, not assumed: asked anything its persona did not cover, the live
  // agent invented — including an unnamed client claim and a savings figure its
  // own persona forbade. scrubUnsupportedClaims stops it SAYING that, but
  // restriction alone just leaves it unable to answer. These rows are the other
  // half — real facts to ground an answer in, so "I don't know" is reserved for
  // things genuinely not written down.
  {
    name: "0136_chat_agent_knowledge.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`chat_agent_knowledge\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`workspaceId\` int NOT NULL,
        \`agentId\` int NOT NULL,
        \`title\` varchar(240) NOT NULL,
        \`body\` text NOT NULL,
        \`enabled\` boolean NOT NULL DEFAULT true,
        \`sortOrder\` int NOT NULL DEFAULT 0,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        KEY \`ix_cak_agent\` (\`agentId\`, \`enabled\`)
      )`,
    ],
  },

  // ── 0137: abandoned-conversation follow-up ────────────────────────────────
  // A visitor who gave an email and then left is the most recoverable thing the
  // chat produces, and until now it was simply lost.
  //
  // Its OWN Off/Approve/Auto switch rather than reusing the agent's `mode`:
  // booking a meeting a visitor just asked for and emailing someone who walked
  // away are different acts carrying different risk. Same reasoning that gave
  // the 0132 sweep and 0134 backfill separate switches. Default off.
  //
  // `followUpAt` on the session is the idempotency marker — set when a follow-up
  // is sent OR queued for approval, so no cron cadence can double-send.
  {
    name: "0137_chat_followup.sql",
    statements: [
      `ALTER TABLE \`chat_agents\` ADD COLUMN \`followUpMode\` enum('off','approval','auto') NOT NULL DEFAULT 'off'`,
      "ALTER TABLE `chat_agents` ADD COLUMN `followUpDelayMin` int NOT NULL DEFAULT 45",
      "ALTER TABLE `chat_sessions` ADD COLUMN `followUpAt` timestamp NULL",
    ],
  },

  // ── 0138: the agent finds out where the visitor is standing ───────────────
  // Until now it opened with the same line whether someone was on the pricing
  // page or the careers page, because it was told nothing about the page it was
  // embedded in. The page is the strongest intent signal available before the
  // visitor types anything, and it cost nothing to collect.
  //
  // Stored on the session rather than passed per-turn so a transcript can be
  // read later WITH the context that produced it.
  {
    name: "0138_chat_page_context.sql",
    statements: [
      "ALTER TABLE `chat_sessions` ADD COLUMN `pageUrl` varchar(1000) NULL",
      "ALTER TABLE `chat_sessions` ADD COLUMN `pageTitle` varchar(300) NULL",
      "ALTER TABLE `chat_sessions` ADD COLUMN `referrer` varchar(1000) NULL",
    ],
  },

  // ── 0139: mid-chat handoff to a person ────────────────────────────────────
  // The agent could already hand a QUALIFIED visitor to a rep in approval mode.
  // What it could not do was react to "can I speak to someone?" — it kept
  // answering as a bot, which is the fastest way to lose a person who has
  // already decided they want a human.
  //
  // Deliberately NOT behind an autonomy switch. `auto` means "books without
  // asking", not "never escalates", so an explicit request for a human is
  // honoured in every mode. Adding a switch here would let a workspace turn off
  // the one thing a frustrated visitor is actually asking for.
  //
  // handoffAt is the idempotency marker: a visitor who asks three times gets
  // one task, not three.
  {
    name: "0139_chat_handoff.sql",
    statements: [
      "ALTER TABLE `chat_sessions` ADD COLUMN `handoffAt` timestamp NULL",
      "ALTER TABLE `chat_sessions` ADD COLUMN `handoffReason` varchar(40) NULL",
    ],
  },

  // ── 0140: SendGrid as a first-class sending account ───────────────────────
  // SendGrid belongs on `sending_accounts`, NOT on `smtp_configs`. Campaign
  // sends go through sendCampaignEmailViaPool → the sending-account pool;
  // smtp_configs is only the fallback when a workspace has no accounts at all.
  // Putting it on the wrong table would build something that never touches a
  // campaign — the exact dead-wiring failure this codebase keeps producing.
  //
  // The key is stored ENCRYPTED via _core/crypto (the Apollo/Reoon/xAI BYOK
  // pattern). Note `smtpPassword` on this same table is plaintext — that is
  // pre-existing and deliberately not the precedent followed here.
  //
  // MODIFY (not ADD) on the enum: it must list every existing value or the
  // column loses them. Written idempotently like every other migration, since
  // rawMigrations swallows failures and re-runs are normal.
  {
    name: "0140_sendgrid_sending_account.sql",
    statements: [
      "ALTER TABLE `sending_accounts` MODIFY COLUMN `provider` ENUM('outlook_oauth','amazon_ses','generic_smtp','google_oauth','sendgrid') NOT NULL",
      "ALTER TABLE `sending_accounts` ADD COLUMN `sendgridApiKeyEnc` text NULL",
    ],
  },

  {
    /**
     * A/B attribution. `sequence_ab_variants.openCount` / `replyCount` were
     * written by nothing and could not be: a draft recorded its stepIndex but
     * not WHICH VARIANT supplied its copy, so an open or a reply had no variant
     * to be counted against. Both stayed 0, which made autoPromoteAbWinners
     * score every variant equally and promote the first one by array order.
     *
     * `abVariantId` closes that gap. `firstReplyAt` exists so replyCount counts
     * one reply per draft — inboundReplyPoller inserts a row per inbound
     * message, so a four-message thread would otherwise report a reply rate
     * over 100%.
     *
     * Index on abVariantId because the aggregation reads drafts by variant.
     */
    name: "0141_ab_variant_attribution.sql",
    statements: [
      "ALTER TABLE `email_drafts` ADD COLUMN `abVariantId` int NULL",
      "ALTER TABLE `email_drafts` ADD COLUMN `firstReplyAt` timestamp NULL",
      "CREATE INDEX `ix_ed_ab_variant` ON `email_drafts` (`abVariantId`)",
    ],
  },

  // ── 0142: forgot-password reset tokens ────────────────────────────────────
  // There was no self-service password reset at all: a user whose account had
  // a password they had forgotten could only be recovered by ANOTHER admin
  // sending a password-setup email, or by profile.changeMyPassword while
  // already signed in. A sole owner locking themselves out had no route back.
  //
  // The column holds the SHA-256 HASH of the token, never the token — a reset
  // token is a full account takeover, so a database dump must not hand one out.
  {
    name: "0142_password_reset_tokens.sql",
    statements: [
      "ALTER TABLE `users` ADD COLUMN `password_reset_token_hash` varchar(64) NULL",
      "ALTER TABLE `users` ADD COLUMN `password_reset_expires_at` timestamp NULL",
      // The reset lookup is BY TOKEN HASH — without this it is a full scan of
      // the users table on a public, unauthenticated endpoint.
      "CREATE INDEX `ix_users_pw_reset` ON `users` (`password_reset_token_hash`)",
    ],
  },

  // ── 0143: per-workspace monthly LLM token budget ──────────────────────────
  // Nothing bounded an authenticated user driving LLM-backed procedures: 47
  // call sites across 22 routers, no ceiling of any kind. The counter that
  // would have shown the damage (usage_counters.llmTokens) was never written
  // either, so the spend was invisible as well as unbounded.
  //
  // NULL means UNLIMITED, and that is the default on purpose. What a month's
  // budget should be is a billing decision this codebase cannot derive, and
  // inventing one would silently cut off workspaces mid-campaign on deploy.
  // The mechanism ships off; the owner sets the number in Settings.
  {
    name: "0143_llm_monthly_token_cap.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `llmMonthlyTokenCap` int NULL",
    ],
  },

  // ── 0144: CSV import can target the prospects backlog ─────────────────────
  // Import wrote `contacts`; the enrichment sweeper only ever reads `prospects`
  // and `prospect_queue`. So an imported list was never cleaned — the chain
  // import → clean → enrol had no middle. Importing into `prospects` puts the
  // list where the sweeper already looks, and promoteVerifiedProspect moves the
  // ones that come back with a verified address into the CRM.
  //
  // The audit row needs to say what it created: `contactId` cannot describe a
  // prospect, and leaving it NULL makes an imported row look like it produced
  // nothing.
  {
    name: "0144_import_rows_prospect_id.sql",
    statements: [
      "ALTER TABLE `contact_import_rows` ADD COLUMN `prospectId` int NULL",
    ],
  },

  // ── 0145: landing-page submissions are stored, not just counted ───────────
  // `landingPages.submit` created a lead, routed it, enrolled it and bumped
  // `submitCount` — and kept the submitted data nowhere. Three ordinary paths
  // lost it outright: `autoCreateLead` switched off, a submission with neither
  // email nor first name, and a lead insert that throws (caught and continued,
  // by design). The counter ticks in all three, so the page reports a
  // submission whose contents no longer exist.
  //
  // Same columns as `form_submissions` on purpose. The two capture surfaces are
  // one product idea and had already drifted apart once by being written twice.
  {
    name: "0145_landing_page_submissions.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `landing_page_submissions` (" +
        "`id` int NOT NULL AUTO_INCREMENT, " +
        "`workspaceId` int NOT NULL, " +
        "`pageId` int NOT NULL, " +
        "`data` json NULL, " +
        "`name` varchar(200) NULL, " +
        "`email` varchar(320) NULL, " +
        "`company` varchar(200) NULL, " +
        "`leadId` int NULL, " +
        "`routedToUserId` int NULL, " +
        "`createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
        "PRIMARY KEY (`id`)" +
        ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
      "CREATE INDEX `ix_lpsub_page` ON `landing_page_submissions` (`workspaceId`, `pageId`)",
    ],
  },

  // ── 0146: QuickEnrich BYOK key ────────────────────────────────────────────
  // Same shape as Reoon (0131) and Apollo: encrypted per-workspace key with an
  // env-var fallback, managed from Settings → Data sources. ONE column, no
  // cap/mode — controls ship with the engine pass that consults them, not
  // before (the inert-settings class: three switches found saving to nothing
  // on 2026-08-03). Verify the same way as every recent migration: the
  // settings card's status query selects this column, so the card rendering
  // IS the proof the column exists — a clean boot proves nothing because
  // runRawMigrations swallows failures.
  {
    name: "0146_quickenrich_key.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `quickenrichApiKeyEnc` text NULL",
    ],
  },

  // ── 0147: the last sweep result survives its toast ────────────────────────
  // A manual sweep's result was returned to the caller, toasted for ~4 seconds
  // and thrown away; manual runs send no owner notification, so a user who
  // blinked had no record of what their own run did. sweepWorkspace now writes
  // the full result JSON beside the lastRunAt stamp (same finally, both cron
  // and manual paths), and the Autonomy Center card renders it. Verify like
  // every recent migration: run a sweep and see the "Last sweep" line appear —
  // the card's query selects this column, so the line rendering IS the proof.
  {
    name: "0147_sweep_last_result.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `enrichmentSweepLastResult` json NULL",
    ],
  },

  // ── 0148: QuickEnrich as an ARE prospect source ───────────────────────────
  // Mirrors 0124 (Apollo) deliberately: discovery via their FREE contact-finder
  // endpoint (0 credits — returns names/titles/LinkedIn URLs + has_email flags,
  // never addresses), a daily pull cap for queue hygiene, and 'quickenrich' in
  // BOTH sourceType enums — prospect_queue and are_scrape_jobs — because an
  // enum value the DB doesn't know fails at runtime INSERT with the reason on
  // e.cause, not at compile time (the `as never` class). Emails are resolved
  // later by the sweep's QuickEnrich pass (1 credit, only on delivery,
  // Reoon-verified) or the pattern path when a domain exists.
  // Coverage justifying this: measured 2026-08-07, ~85% hit rate on the ICP.
  {
    name: "0148_quickenrich_source.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `quickenrichDailyPullCap` int NOT NULL DEFAULT 50",
      "ALTER TABLE `are_scrape_jobs` MODIFY COLUMN `sourceType` enum('google_business','linkedin_company','linkedin_people','web_scrape','news','industry_events','apollo','internal','quickenrich') NOT NULL",
      "ALTER TABLE `prospect_queue` MODIFY COLUMN `sourceType` enum('internal_contact','internal_lead','google_business','linkedin_company','linkedin_people','web_scrape','news_event','industry_event','apollo','zoominfo','clay','ai_research','quickenrich') NOT NULL",
    ],
  },

  // ── 0149: Microsoft Graph (OneNote + OneDrive) ────────────────────────────
  // Per-USER Graph connections — Unipile bridges mail only, so Notes/Files
  // need Velocity's own OAuth app (env MS_GRAPH_CLIENT_ID/SECRET; the flow
  // fails closed with a clear message until both are set on Railway).
  // record_files links OneDrive items to CRM records; onenote_links maps a
  // note activity to its OneNote page so the two-way sync is idempotent
  // instead of duplicating on every run. VERIFY: the Microsoft 365 card on
  // /connected-accounts renders its status from graph_connections — the card
  // loading IS the proof the table exists.
  {
    name: "0149_msgraph_onenote_onedrive.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`graph_connections\` (
        \`id\` int AUTO_INCREMENT PRIMARY KEY,
        \`workspaceId\` int NOT NULL,
        \`userId\` int NOT NULL,
        \`msEmail\` varchar(320),
        \`refreshTokenEnc\` text,
        \`scopes\` varchar(500),
        \`status\` varchar(20) NOT NULL DEFAULT 'active',
        \`onenoteNotebookId\` varchar(191),
        \`onenoteSyncedAt\` timestamp NULL,
        \`lastSyncResult\` json,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY \`uq_graph_ws_user\` (\`workspaceId\`, \`userId\`)
      )`,
      `CREATE TABLE IF NOT EXISTS \`record_files\` (
        \`id\` int AUTO_INCREMENT PRIMARY KEY,
        \`workspaceId\` int NOT NULL,
        \`relatedType\` varchar(30) NOT NULL,
        \`relatedId\` int NOT NULL,
        \`source\` varchar(20) NOT NULL DEFAULT 'onedrive',
        \`driveItemId\` varchar(191),
        \`name\` varchar(512) NOT NULL,
        \`webUrl\` text,
        \`sizeBytes\` bigint,
        \`addedByUserId\` int,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY \`idx_record_files_rec\` (\`workspaceId\`, \`relatedType\`, \`relatedId\`)
      )`,
      `CREATE TABLE IF NOT EXISTS \`onenote_links\` (
        \`id\` int AUTO_INCREMENT PRIMARY KEY,
        \`workspaceId\` int NOT NULL,
        \`activityId\` int NOT NULL,
        \`pageId\` varchar(191) NOT NULL,
        \`lastPushedAt\` timestamp NULL,
        \`lastPulledAt\` timestamp NULL,
        UNIQUE KEY \`uq_onenote_activity\` (\`activityId\`),
        UNIQUE KEY \`uq_onenote_page\` (\`workspaceId\`, \`pageId\`)
      )`,
    ],
  },

  // ── 0150: backfill prospects.company/title/domain from enrichment ─────────
  // Enrichment saved currentCompanyName into its OWN table and never wrote it
  // back to prospects — so the People list ("prospects.company") showed "—"
  // for enriched rows while the detail drawer showed the company (owner
  // report, 2026-08-10). The service now writes back on every enrichment;
  // this one-shot heals rows enriched BEFORE the fix (event-time-only wiring,
  // dead-wiring shape #8). Fill-if-empty only — a user-entered value wins.
  // VERIFY: the People list shows company names for previously enriched rows.
  {
    name: "0150_backfill_prospect_company_from_enrichment.sql",
    statements: [
      `UPDATE \`prospects\` p
        JOIN \`prospect_linkedin_enrichments\` e
          ON e.\`prospect_id\` = p.\`id\` AND e.\`workspaceId\` = p.\`workspaceId\`
        SET p.\`company\` = e.\`current_company_name\`
        WHERE (p.\`company\` IS NULL OR p.\`company\` = '')
          AND e.\`current_company_name\` IS NOT NULL AND e.\`current_company_name\` <> ''`,
      `UPDATE \`prospects\` p
        JOIN \`prospect_linkedin_enrichments\` e
          ON e.\`prospect_id\` = p.\`id\` AND e.\`workspaceId\` = p.\`workspaceId\`
        SET p.\`company_domain\` = e.\`current_company_domain\`
        WHERE (p.\`company_domain\` IS NULL OR p.\`company_domain\` = '')
          AND e.\`current_company_domain\` IS NOT NULL AND e.\`current_company_domain\` <> ''`,
      `UPDATE \`prospects\` p
        JOIN \`prospect_linkedin_enrichments\` e
          ON e.\`prospect_id\` = p.\`id\` AND e.\`workspaceId\` = p.\`workspaceId\`
        SET p.\`title\` = LEFT(e.\`current_title\`, 120)
        WHERE (p.\`title\` IS NULL OR p.\`title\` = '')
          AND e.\`current_title\` IS NOT NULL AND e.\`current_title\` <> ''`,
    ],
  },

  // ── 0151: field-level provenance for comprehensive enrichment ─────────────
  // One JSON map per prospect: field → { source, confidence, at,
  // verification?, corroboratedBy? }. This is what lets the comprehensive
  // pass reconcile multiple sources without ever downgrading stronger data —
  // a rule can only be enforced if "how do we know this" is stored next to
  // the value. Absent map = legacy row; the merge layer assigns pre-existing
  // non-empty values a baseline confidence so they are protected but
  // correctable. VERIFY: enrich any prospect via "Find contact info" and the
  // drawer's provenance chips render.
  {
    name: "0151_prospect_field_provenance.sql",
    statements: [
      "ALTER TABLE `prospects` ADD COLUMN `field_provenance` json NULL",
    ],
  },

  // ── 0152: brand identity reconciliation (company-enrichment stack) ────────
  // brand_observations = one row per provider sighting of an account's brand;
  // the reconciler scores them (observations → score → reconcile → canonical,
  // never newest-wins) and writes derived canonical facts onto accounts:
  // legal_name (suffixed legal form), brand_confidence (0–100, fieldMerge
  // vocabulary), brand_verified_at, brand_override (manual override — the
  // reconciler never touches overridden fields). Only facts WE derive are
  // stored — never Brandfetch bytes or their 24h-expiring icon URLs (terms).
  // VERIFY: Companies → a profile → Brand identity card → "Resolve brand"
  // writes an observation row and an Enrichment History event.
  {
    name: "0152_brand_identity_reconciliation.sql",
    statements: [
      "ALTER TABLE `accounts` ADD COLUMN `legal_name` varchar(240) NULL",
      "ALTER TABLE `accounts` ADD COLUMN `brand_confidence` int NULL",
      "ALTER TABLE `accounts` ADD COLUMN `brand_verified_at` timestamp NULL",
      "ALTER TABLE `accounts` ADD COLUMN `brand_override` json NULL",
      `CREATE TABLE IF NOT EXISTS \`brand_observations\` (
        \`id\` int NOT NULL AUTO_INCREMENT PRIMARY KEY,
        \`workspaceId\` int NOT NULL,
        \`account_id\` int NOT NULL,
        \`provider\` varchar(32) NOT NULL,
        \`raw_name\` varchar(240) NULL,
        \`normalized_name\` varchar(200) NULL,
        \`raw_domain\` varchar(200) NULL,
        \`normalized_domain\` varchar(200) NULL,
        \`logo_ref\` text NULL,
        \`claimed\` boolean NOT NULL DEFAULT false,
        \`match_confidence\` int NOT NULL DEFAULT 0,
        \`match_basis\` varchar(32) NOT NULL DEFAULT 'none',
        \`content_hash\` varchar(64) NULL,
        \`query_hash\` varchar(64) NULL,
        \`evidence\` json NULL,
        \`observed_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX \`ix_bo_account\` (\`workspaceId\`, \`account_id\`),
        INDEX \`ix_bo_account_time\` (\`account_id\`, \`observed_at\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    ],
  },

  // ── 0153: People-as-master for campaign prospects + catch-all emails ──────
  // person_prospect_id links every prospect_queue row to its canonical
  // People (prospects) record — one person, many campaigns, zero duplicate
  // person records. catch_all_email preserves a generic organizational inbox
  // (info@/admissions@/…) when a verified person-specific address replaces it
  // as primary. Both additive; existing rows stay valid (link is nullable,
  // queue mirror columns keep working for every existing reader).
  // VERIFY: a campaign Prospects row shows the linked person's data, and
  // upgrading a generic email leaves it visible as "Catch-all".
  {
    name: "0153_person_link_and_catch_all_email.sql",
    statements: [
      "ALTER TABLE `prospects` ADD COLUMN `catch_all_email` varchar(320) NULL",
      "ALTER TABLE `prospect_queue` ADD COLUMN `person_prospect_id` int NULL",
      "CREATE INDEX `ix_pq_person` ON `prospect_queue` (`person_prospect_id`)",
    ],
  },

  // ── 0154: company-side field provenance (roadmap P2.1) ────────────────────
  // The same ledger prospects got in 0151, for accounts: field →
  // {source, confidence, at, corroboratedBy?}. Written by the paths that
  // reconcile (brand reconciler, manual brand pins at user·100); legacy
  // values get the `preexisting` baseline exactly as fieldMerge does.
  // Absent map = legacy row — protected but correctable, never rewritten
  // by the migration itself. VERIFY: "Resolve brand" on a company, then
  // its accounts row carries field_provenance entries for what changed.
  {
    name: "0154_account_field_provenance.sql",
    statements: [
      "ALTER TABLE `accounts` ADD COLUMN `field_provenance` json NULL",
    ],
  },

  // ── 0155: retire Clodura (owner-approved removal, 2026-08-11) ─────────────
  // The integration was removed long ago; these execution tables had ZERO
  // live references (the last two were cascade-delete lines, now gone).
  // The legacy clodura_* COLUMNS on `prospects` are left physically in
  // place (live table; the code layer no longer declares them).
  {
    name: "0155_retire_clodura_tables.sql",
    statements: [
      "DROP TABLE IF EXISTS `clodura_reveal_jobs`",
      "DROP TABLE IF EXISTS `clodura_saved_searches`",
      "DROP TABLE IF EXISTS `clodura_search_cache`",
      "DROP TABLE IF EXISTS `clodura_enrichment_jobs`",
      "DROP TABLE IF EXISTS `clodura_enrichment_settings`",
      "DROP TABLE IF EXISTS `contact_enrichment_history`",
    ],
  },

  // ── 0156: prospect field-change history (roadmap P3.2) ────────────────────
  // MergeDecision.previous was computed and discarded — replaced values had
  // no timeline. One row per REPLACED merge decision, written best-effort by
  // every mergeAll consumer. VERIFY: enrich a prospect so a field replaces,
  // then the row appears here.
  {
    name: "0156_prospect_field_history.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`prospect_field_history\` (
        \`id\` int NOT NULL AUTO_INCREMENT PRIMARY KEY,
        \`workspaceId\` int NOT NULL,
        \`prospect_id\` int NOT NULL,
        \`field\` varchar(40) NOT NULL,
        \`old_value\` text NULL,
        \`new_value\` text NULL,
        \`old_source\` varchar(40) NULL,
        \`new_source\` varchar(40) NOT NULL,
        \`new_confidence\` int NOT NULL DEFAULT 0,
        \`trigger\` varchar(40) NOT NULL,
        \`changed_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX \`ix_pfh_prospect\` (\`workspaceId\`, \`prospect_id\`, \`changed_at\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    ],
  },

  // ── 0157: Reoon verification is optional (owner ask, 2026-08-11) ──────────
  // Reoon stays the FINAL step of the email chain; this toggle turns it off
  // per workspace. Enforced at the ONE choke point (getReoonKey → ""), so
  // every consumer degrades exactly as key-absent and no unverified address
  // is ever marked valid. VERIFY: toggle off in Settings → Mailboxes, run
  // "Find contact info" — phases show "no key", email lands unverified.
  {
    name: "0157_reoon_verification_toggle.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `reoon_verification_enabled` boolean NOT NULL DEFAULT true",
    ],
  },

  // ── 0158: drop organization_locations (owner-approved removal, 2026-08-12) ─
  // Zero readers, zero writers since it was created — the roadmap 5.5
  // disposition chose drop over feed. The `organization_locations` string in
  // apollo.ts is Apollo's own API request parameter, not this table.
  {
    name: "0158_drop_organization_locations.sql",
    statements: [
      "DROP TABLE IF EXISTS `organization_locations`",
    ],
  },

  // ── 0159: scrub scraper placeholder tokens out of stored rows ─────────────
  // LLM scrapers wrote literal "<UNKNOWN>"/"N/A" into prospect_queue fields
  // (only NAMES were cleaned at ingest until 2026-08-12 — @shared/fieldHygiene
  // now cleans every field). Shape rules, matching that module: an email must
  // contain an @, a phone must contain a digit, a domain must contain a dot;
  // free-text fields match the placeholder token list. Nulling a garbage
  // email is what returns the row to the enrichment candidate pool — every
  // "has an email" gate is a truthiness check, so these rows were stuck.
  // prospects gets the shape-based repairs only: its text fields are managed
  // by the provenance merge and are not touched behind its back.
  // Idempotent; names are deliberately excluded (the "(unknown)" first-name
  // sentinel is load-bearing for isSyntheticNameProspect).
  {
    name: "0159_scrub_placeholder_fields.sql",
    statements: [
      "UPDATE `prospect_queue` SET `email` = NULL WHERE `email` IS NOT NULL AND `email` NOT LIKE '%@%'",
      "UPDATE `prospect_queue` SET `phone` = NULL WHERE `phone` IS NOT NULL AND `phone` NOT REGEXP '[0-9]'",
      "UPDATE `prospect_queue` SET `companyDomain` = NULL WHERE `companyDomain` IS NOT NULL AND `companyDomain` NOT LIKE '%.%'",
      "UPDATE `prospect_queue` SET `title` = NULL WHERE `title` IS NOT NULL AND LOWER(TRIM(REPLACE(REPLACE(REPLACE(REPLACE(`title`, '<', ''), '>', ''), '(', ''), ')', ''))) IN ('unknown','n/a','na','none','null','not available','not found','not known','-','--','---')",
      "UPDATE `prospect_queue` SET `companyName` = NULL WHERE `companyName` IS NOT NULL AND LOWER(TRIM(REPLACE(REPLACE(REPLACE(REPLACE(`companyName`, '<', ''), '>', ''), '(', ''), ')', ''))) IN ('unknown','n/a','na','none','null','not available','not found','not known','-','--','---')",
      "UPDATE `prospect_queue` SET `industry` = NULL WHERE `industry` IS NOT NULL AND LOWER(TRIM(REPLACE(REPLACE(REPLACE(REPLACE(`industry`, '<', ''), '>', ''), '(', ''), ')', ''))) IN ('unknown','n/a','na','none','null','not available','not found','not known','-','--','---')",
      "UPDATE `prospect_queue` SET `geography` = NULL WHERE `geography` IS NOT NULL AND LOWER(TRIM(REPLACE(REPLACE(REPLACE(REPLACE(`geography`, '<', ''), '>', ''), '(', ''), ')', ''))) IN ('unknown','n/a','na','none','null','not available','not found','not known','-','--','---')",
      "UPDATE `prospects` SET `email` = NULL, `email_status` = NULL WHERE `email` IS NOT NULL AND `email` <> '' AND `email` NOT LIKE '%@%'",
      "UPDATE `prospects` SET `phone` = NULL WHERE `phone` IS NOT NULL AND `phone` <> '' AND `phone` NOT REGEXP '[0-9]'",
    ],
  },

  // ── 0160: People-as-master for CRM contacts (owner-approved 2026-08-12) ──
  // The People tab lists only `prospects`; contacts lived in a disjoint
  // table and never appeared there. This is the contacts-side mirror of
  // 0153's prospect_queue.person_prospect_id: every contact gets a linked
  // canonical People record (personLink tiered matching; promotion pairs
  // reuse prospects.linkedContactId), backfilled daily + at boot.
  {
    name: "0160_contacts_person_link.sql",
    statements: [
      "ALTER TABLE `contacts` ADD COLUMN `person_prospect_id` int NULL",
      "CREATE INDEX `ix_contacts_person` ON `contacts` (`person_prospect_id`)",
    ],
  },

  // ── 0161: fold-in pairs must not read as "Saved" on People — RETIRED ──────
  // Written 2026-08-12 to undo af54ddc's two-way fold-in links (about 900
  // imported people shown as "Saved"), keyed on both sides having no email.
  // It NEVER RAN: it named `linkedContactId`, and on `prospects` the column is
  // `linked_contact_id`, so MySQL refused it (1054) at every boot from August
  // to December — on every database, which is why it can be changed here.
  //
  // Retired 2026-12-16 rather than corrected, because its signature no longer
  // picks out fold-in pairs only: lead conversion writes the same link with no
  // email check (routers/crm.ts, the convert writeback), and a promoted
  // person whose email is later blanked matches too. Run today it could undo
  // real links, with no way to count them first. The page it protected has
  // also changed: "Saved" lists everyone since 2026-12-06, and the old split
  // is the Lead/contact / Not yet tiles. Any fold-in links still left show
  // under Lead/contact; repairing them needs the rows looked at, not a rule.
  // No statements: the runner records it once and the boot error stops.
  // rawMigrationColumns.test.ts now catches a misnamed column before it ships.
  {
    name: "0161_unlink_foldin_saved_status.sql",
    statements: [],
  },

  // ── 0162: SendGrid inbound-reply routing (owner ask 2026-08-13) ───────────
  // Replies to SendGrid-sent campaign mail collect ONLY in Velocity: sends
  // carry Reply-To r-{token}@{domain}; the domain's MX points at SendGrid
  // Inbound Parse which POSTs to /api/sendgrid/inbound.
  {
    name: "0162_sendgrid_inbound_reply.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `sendgrid_inbound_domain` varchar(200) NULL",
      "ALTER TABLE `workspace_settings` ADD COLUMN `sendgrid_inbound_token` varchar(64) NULL",
    ],
  },

  // ── 0163: email_log — every email sitewide, in one place ─────────────────
  // Owner ask 2026-08-14: "all emails sitewide, especially ARE Hub emails,
  // should appear in the Emails sidebar with all of the relevant data and
  // records." The page read `email_drafts` and nothing else, so it showed CRM
  // ad-hoc sends and AI drafts only: ARE campaign mail lived in
  // are_execution_queue, and Inbox composes, proposal mail and every
  // transactional message were recorded NOWHERE.
  //
  // Going forward the transmission chokepoints write this table (see
  // services/email/logSend.ts). The two INSERT…SELECTs below give the page a
  // history to show on day one rather than starting empty — without them the
  // fix would look like it had not worked.
  //
  // Engagement counters are deliberately NOT copied: opens/clicks/bounces stay
  // on the row that owns them and are joined on read.
  {
    name: "0163_email_log.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `email_log` (" +
        "`id` int NOT NULL AUTO_INCREMENT PRIMARY KEY," +
        "`workspaceId` int NOT NULL," +
        "`source` varchar(32) NOT NULL," +
        "`sourceLabel` varchar(200) NULL," +
        "`draftId` int NULL," +
        "`executionQueueId` int NULL," +
        "`campaignId` int NULL," +
        "`prospectQueueId` int NULL," +
        "`contactId` int NULL," +
        "`leadId` int NULL," +
        "`sequenceId` int NULL," +
        "`sendingAccountId` int NULL," +
        "`userId` int NULL," +
        "`fromEmail` varchar(320) NULL," +
        "`fromName` varchar(200) NULL," +
        "`toEmail` varchar(320) NULL," +
        "`cc` varchar(500) NULL," +
        "`bcc` varchar(500) NULL," +
        "`subject` varchar(500) NULL," +
        "`bodyPreview` text NULL," +
        "`status` varchar(16) NOT NULL DEFAULT 'sent'," +
        "`failureReason` text NULL," +
        "`messageId` varchar(500) NULL," +
        "`sentAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP," +
        "`createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP" +
        ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
      "CREATE INDEX `ix_elog_ws_sent` ON `email_log` (`workspaceId`, `sentAt`)",
      "CREATE INDEX `ix_elog_source` ON `email_log` (`workspaceId`, `source`)",
      "CREATE INDEX `ix_elog_draft` ON `email_log` (`draftId`)",
      "CREATE INDEX `ix_elog_exec` ON `email_log` (`executionQueueId`)",
      "CREATE INDEX `ix_elog_to` ON `email_log` (`toEmail`)",

      // History 1/2 — sent drafts. `sequenceId` distinguishes a sequence step
      // from a one-off; `aiGenerated` distinguishes an AI draft a human
      // released from mail a human wrote.
      "INSERT INTO `email_log` (`workspaceId`, `source`, `draftId`, `sequenceId`, `contactId`, `leadId`, " +
        "`sendingAccountId`, `userId`, `toEmail`, `subject`, `bodyPreview`, `status`, `messageId`, `sentAt`) " +
        "SELECT d.`workspaceId`, " +
        "CASE WHEN d.`sequenceId` IS NOT NULL THEN 'sequence' " +
        "     WHEN d.`aiGenerated` = 1 THEN 'ai_draft' ELSE 'crm' END, " +
        "d.`id`, d.`sequenceId`, d.`toContactId`, d.`toLeadId`, d.`sendingAccountId`, d.`createdByUserId`, " +
        "d.`toEmail`, LEFT(d.`subject`, 500), LEFT(d.`body`, 2000), 'sent', d.`trackingToken`, " +
        "COALESCE(d.`sentAt`, d.`createdAt`) " +
        "FROM `email_drafts` d WHERE d.`status` = 'sent' " +
        "AND NOT EXISTS (SELECT 1 FROM `email_log` l WHERE l.`draftId` = d.`id`)",

      // History 2/2 — ARE campaign mail. Failed sends are included on purpose:
      // "it never went out, and here is why" is the single most useful row on
      // this page, and it existed only inside the campaign's own tab.
      "INSERT INTO `email_log` (`workspaceId`, `source`, `sourceLabel`, `executionQueueId`, `campaignId`, " +
        "`prospectQueueId`, `toEmail`, `subject`, `bodyPreview`, `status`, `failureReason`, `sentAt`) " +
        "SELECT q.`workspaceId`, 'campaign', c.`name`, q.`id`, q.`campaignId`, q.`prospectQueueId`, " +
        "p.`email`, LEFT(JSON_UNQUOTE(JSON_EXTRACT(q.`messageContent`, '$.subject')), 500), " +
        "LEFT(JSON_UNQUOTE(JSON_EXTRACT(q.`messageContent`, '$.body')), 2000), " +
        "CASE WHEN q.`status` = 'sent' THEN 'sent' ELSE 'failed' END, q.`failureReason`, " +
        "COALESCE(q.`executedAt`, q.`scheduledAt`) " +
        "FROM `are_execution_queue` q " +
        "LEFT JOIN `prospect_queue` p ON p.`id` = q.`prospectQueueId` " +
        "LEFT JOIN `are_campaigns` c ON c.`id` = q.`campaignId` " +
        "WHERE q.`channel` = 'email' AND q.`status` IN ('sent', 'failed') " +
        "AND NOT EXISTS (SELECT 1 FROM `email_log` l WHERE l.`executionQueueId` = q.`id`)",
    ],
  },

  // ── 0164: a sent row cannot also carry a failure reason ──────────────────
  // The ARE dispatcher pre-marks its execution row `failed` with "Dispatch
  // interrupted — send state unknown" BEFORE sending — deliberately, so an
  // interrupted dispatch settles as a visible failure nobody auto-retries
  // rather than as a silent resend. The success branch then overwrote
  // `status` and LEFT THE REASON IN PLACE, so every successfully sent row has
  // carried that sentence ever since.
  //
  // Invisible until 2026-08-14: the ARE tabs read `status`, and nothing read
  // `failureReason` on a sent row. The Emails page (0163) reads both, and put
  // "send state unknown" on a message with three recorded opens — which is
  // how the owner found it. Fixed at the source in areEngine's success branch;
  // this repairs the rows already written, in both tables.
  //
  // Scoped to rows that contradict themselves, so a genuine failure keeps its
  // reason. Idempotent.
  {
    name: "0164_clear_stale_dispatch_failure.sql",
    statements: [
      "UPDATE `are_execution_queue` SET `failureReason` = NULL " +
        "WHERE `status` = 'sent' AND `failureReason` IS NOT NULL",
      "UPDATE `email_log` SET `failureReason` = NULL " +
        "WHERE `status` = 'sent' AND `failureReason` IS NOT NULL",
    ],
  },

  // ── 0165: open tracking that measures reading, not fetching ──────────────
  // An open pixel records IMAGE FETCHES. Most are not people: Apple Mail
  // Privacy Protection fetches every remote image at DELIVERY for every Apple
  // Mail user on the default setting; corporate mail security (Proofpoint,
  // Mimecast, Barracuda, Defender) fetches everything it scans; link
  // previewers fetch on forward. All three land within seconds of the send,
  // and every one of them was counted as a human opening the email — and, on
  // the ARE side, fired the signal that runs an LLM and notifies the owner.
  //
  // openCount now means human opens. Machine fetches are counted separately
  // rather than discarded, so nothing is lost and the split is auditable.
  // @shared/openTracking owns the rule; both open paths import it.
  //
  // email_tracking_events gains the ARE side it never had: draftId becomes
  // nullable and executionQueueId appears, so campaign opens finally produce
  // an event row with a user agent instead of just a counter bump.
  //
  // Existing openCount values are LEFT ALONE. They are a mix of human and
  // machine fetches with no stored user agent to re-decide from, so there is
  // nothing to recompute — inventing a split would be worse than an honest
  // discontinuity dated to this migration.
  {
    name: "0165_open_tracking_accuracy.sql",
    statements: [
      "ALTER TABLE `email_tracking_events` MODIFY COLUMN `draftId` int NULL",
      "ALTER TABLE `email_tracking_events` ADD COLUMN `executionQueueId` int NULL",
      "ALTER TABLE `email_tracking_events` ADD COLUMN `isMachine` boolean NOT NULL DEFAULT false",
      "ALTER TABLE `email_tracking_events` ADD COLUMN `machineReason` varchar(32) NULL",
      "CREATE INDEX `ix_ete_exec` ON `email_tracking_events` (`executionQueueId`)",
      "ALTER TABLE `email_drafts` ADD COLUMN `machineOpenCount` int NOT NULL DEFAULT 0",
      "ALTER TABLE `are_execution_queue` ADD COLUMN `machineOpenCount` int NOT NULL DEFAULT 0",
      // How an unsubscribe arrived — see the column comment in schema.ts.
      "ALTER TABLE `email_suppressions` ADD COLUMN `source` varchar(32) NULL",
      // Everything already on the list came through the old GET-only link.
      "UPDATE `email_suppressions` SET `source` = 'legacy' WHERE `source` IS NULL",
    ],
  },

  // ── 0166: record which mailbox sent each campaign message ────────────────
  // sendCampaignEmailViaPool picks an account per send and has always RETURNED
  // it ({accountId, fromEmail}); areEngine threw the value away. So "Sent from"
  // on the Emails page was blank for every campaign message, and no campaign
  // surface could say which inbox a given prospect had heard from — which also
  // makes a reply impossible to route back by hand.
  //
  // Historical rows stay NULL on purpose. The information was never written
  // anywhere and there is nothing to recover it from: a pool with four
  // mailboxes gives no way to tell which one a past send used, and guessing
  // would put a specific wrong address in front of the owner. The UI says "not
  // recorded" for those rather than inventing one.
  {
    name: "0166_execution_queue_sender.sql",
    statements: [
      "ALTER TABLE `are_execution_queue` ADD COLUMN `sendingAccountId` int NULL",
      "ALTER TABLE `are_execution_queue` ADD COLUMN `fromEmail` varchar(320) NULL",
      "CREATE INDEX `ix_aeq_account` ON `are_execution_queue` (`sendingAccountId`)",
    ],
  },

  // ── 0167: LinkedIn activity limits (owner ask 2026-08-14) ────────────────
  // The protections were four unrelated constants in four files — 100 lookups,
  // 20 invites, 50 DMs, 25 re-engagements — none of which could see the
  // others, so one account could take 170 actions in a day with every
  // subsystem correctly believing it was inside its limit. All four were
  // DAILY, while the invite ceiling LinkedIn actually restricts on is WEEKLY:
  // 20/day is 140/week, past the ~100/week figure widely reported since 2022.
  // Respecting the daily cap every single day was a way to breach the real one.
  //
  // Nothing throttled by time of day, nothing spaced actions apart (twenty
  // invites went out back-to-back in one tick), and a LinkedIn account
  // connected yesterday got the same allowance as one held for a decade.
  //
  // The default row (unipileAccountId NULL) is seeded per workspace at first
  // read, so an account is governed the moment it connects rather than running
  // unlimited until someone visits the settings page.
  {
    name: "0167_linkedin_activity_limits.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `linkedin_activity_limits` (" +
        "`id` int NOT NULL AUTO_INCREMENT PRIMARY KEY," +
        "`workspaceId` int NOT NULL," +
        "`unipileAccountId` varchar(200) NULL," +
        "`enabled` boolean NOT NULL DEFAULT true," +
        "`weeklyInviteCap` int NOT NULL DEFAULT 80," +
        "`dailyInviteCap` int NOT NULL DEFAULT 15," +
        "`dailyMessageCap` int NOT NULL DEFAULT 40," +
        "`dailyLookupCap` int NOT NULL DEFAULT 100," +
        "`dailyActionCap` int NOT NULL DEFAULT 120," +
        "`minSpacingSeconds` int NOT NULL DEFAULT 90," +
        "`jitterSeconds` int NOT NULL DEFAULT 60," +
        "`workingHourStart` int NOT NULL DEFAULT 8," +
        "`workingHourEnd` int NOT NULL DEFAULT 18," +
        "`workingDays` varchar(32) NOT NULL DEFAULT '1,2,3,4,5'," +
        "`timezone` varchar(64) NOT NULL DEFAULT 'UTC'," +
        "`warmupDays` int NOT NULL DEFAULT 14," +
        "`updatedByUserId` int NULL," +
        "`createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP," +
        "`updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP" +
        ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
      "CREATE INDEX `ix_lal_ws` ON `linkedin_activity_limits` (`workspaceId`)",
      // Unique on (workspace, account) so a default row and a per-account
      // override cannot both be created twice by concurrent first reads.
      "CREATE UNIQUE INDEX `ix_lal_ws_acct` ON `linkedin_activity_limits` (`workspaceId`, `unipileAccountId`)",

      "CREATE TABLE IF NOT EXISTS `linkedin_activity_log` (" +
        "`id` int NOT NULL AUTO_INCREMENT PRIMARY KEY," +
        "`workspaceId` int NOT NULL," +
        "`unipileAccountId` varchar(200) NOT NULL," +
        "`kind` varchar(16) NOT NULL," +
        "`source` varchar(32) NULL," +
        "`targetIdentifier` varchar(200) NULL," +
        "`occurredAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP" +
        ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
      "CREATE INDEX `ix_lact_acct_time` ON `linkedin_activity_log` (`unipileAccountId`, `occurredAt`)",
      "CREATE INDEX `ix_lact_ws_time` ON `linkedin_activity_log` (`workspaceId`, `occurredAt`)",

      // Seed the ledger from the lookups already counted, so the first week of
      // readouts is not blank and today's budget accounts for work already
      // done. Only today's row: older per-day counts carry no clock time, and
      // inventing one would corrupt the spacing signal.
      "INSERT INTO `linkedin_activity_log` (`workspaceId`, `unipileAccountId`, `kind`, `source`, `occurredAt`) " +
        "SELECT ua.`workspaceId`, u.`unipile_account_id`, 'lookup', 'legacy_counter', u.`updatedAt` " +
        "FROM `linkedin_daily_usage` u " +
        "JOIN `unipile_accounts` ua ON ua.`unipileAccountId` = u.`unipile_account_id` " +
        "WHERE u.`usage_date` = DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AND u.`count` > 0",
    ],
  },

  // ── 0168: AI Assistant proposals — a server-held nonce per confirm card ───
  // Until now assistant.confirmAction took {tool, args} straight from the
  // client. Safe for privilege (it runs as the caller via createCaller), but
  // it meant the confirmation card was a UI-side gate: any client code could
  // "confirm" an action the assistant never proposed, with any args. A
  // proposal is now a row the server writes when the model calls a mutating
  // tool; the client gets back only a nonce; confirm/decline consume that row
  // atomically (one outcome, once, within its TTL) and execute the STORED
  // args. Owner ask 2026-08-19.
  {
    name: "0168_ai_assistant_proposals.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `ai_assistant_proposals` (" +
        "`id` int NOT NULL AUTO_INCREMENT PRIMARY KEY," +
        "`workspaceId` int NOT NULL," +
        "`userId` int NOT NULL," +
        "`conversationId` int NOT NULL," +
        "`nonce` varchar(64) NOT NULL," +
        "`tool` varchar(64) NOT NULL," +
        "`args` json NOT NULL," +
        "`description` text NOT NULL," +
        "`expiresAt` timestamp NOT NULL," +
        "`consumedAt` timestamp NULL," +
        "`outcome` varchar(16) NULL," +
        "`resultSummary` text NULL," +
        "`createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP" +
        ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
      "CREATE UNIQUE INDEX `ix_aap_nonce` ON `ai_assistant_proposals` (`nonce`)",
      "CREATE INDEX `ix_aap_ws_user` ON `ai_assistant_proposals` (`workspaceId`, `userId`)",
    ],
  },

  // ── 0169: the campaign owns its step cadence (owner ask 2026-08-19) ─────
  // "Make all of the current sequence steps automatically 1 week apart." The
  // gap between steps was whatever `day` the Sequence Agent wrote into each
  // prospect's generated sequence; DEFAULT_STEP_GAP_DAYS (7, owner directive
  // 08-17) was only the fallback for steps without one. 141 in-flight
  // CommunityForce prospects still carried the pre-08-17 rhythm (gaps of 1–4
  // days). The campaign now carries `stepGapDays` (default 7); enrolment
  // schedules anchor + k × gap, and are.campaigns.respaceSteps moves pending
  // rows of in-flight prospects onto the same grid. Editable on the campaign's
  // Settings tab next to the new Autonomy control.
  {
    name: "0169_are_campaign_step_gap.sql",
    statements: [
      // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
      "ALTER TABLE `are_campaigns` ADD COLUMN `stepGapDays` int NOT NULL DEFAULT 7",
    ],
  },

  // ── 0170: per-prospect sequence timeline override (owner ask 2026-08-20) ─
  // "Mass edit the sequences, especially the sequence timeline" on the
  // campaign's Sequences tab. 0169 made the campaign own the cadence, which
  // left no honest place for a per-prospect schedule — a timeline editor
  // writing the sequence JSON's `day` fields would be editing values nothing
  // reads (the inert-settings shape). The override is cumulative day offsets,
  // position-aligned with the ordered steps; null = campaign cadence.
  // Enrolment and respace both read it through the ONE sanitiser
  // (@shared/areStepCadence.sanitizeDayOffsets).
  {
    name: "0170_prospect_intelligence_cadence_offsets.sql",
    statements: [
      "ALTER TABLE `prospect_intelligence` ADD COLUMN `cadenceDayOffsets` json NULL",
    ],
  },

  // ── 0171: re-scrub prospect_queue placeholders (the enrich-agent leak) ────
  // 0159 scrubbed these on 2026-08-12, but ONE writer kept minting them: the
  // enrich agent's company backfill wrote the LLM's `inferredCompanyName`
  // after a bare trim, and the model's dunno-token is "<UNKNOWN>" — truthy,
  // so it landed verbatim (pq 16331/16386, enriched 08-16/17). One of them
  // then went to a real recipient as a subject line reading
  // "Grants administration at <UNKNOWN>" (send of 08-20; the merge seam now
  // guards display, this repairs the rows). The writer reads through
  // shared/fieldHygiene as of the same commit; mergeIntoPerson's candidate
  // boundary too. Statements are 0159's, idempotent, prospect_queue only —
  // names stay excluded (the "(unknown)" first-name sentinel is load-bearing
  // for isSyntheticNameProspect).
  {
    name: "0171_rescrub_prospect_queue_placeholders.sql",
    statements: [
      "UPDATE `prospect_queue` SET `email` = NULL WHERE `email` IS NOT NULL AND `email` NOT LIKE '%@%'",
      "UPDATE `prospect_queue` SET `phone` = NULL WHERE `phone` IS NOT NULL AND `phone` NOT REGEXP '[0-9]'",
      "UPDATE `prospect_queue` SET `companyDomain` = NULL WHERE `companyDomain` IS NOT NULL AND `companyDomain` NOT LIKE '%.%'",
      "UPDATE `prospect_queue` SET `title` = NULL WHERE `title` IS NOT NULL AND LOWER(TRIM(REPLACE(REPLACE(REPLACE(REPLACE(`title`, '<', ''), '>', ''), '(', ''), ')', ''))) IN ('unknown','n/a','na','none','null','not available','not found','not known','-','--','---')",
      "UPDATE `prospect_queue` SET `companyName` = NULL WHERE `companyName` IS NOT NULL AND LOWER(TRIM(REPLACE(REPLACE(REPLACE(REPLACE(`companyName`, '<', ''), '>', ''), '(', ''), ')', ''))) IN ('unknown','n/a','na','none','null','not available','not found','not known','-','--','---')",
      "UPDATE `prospect_queue` SET `industry` = NULL WHERE `industry` IS NOT NULL AND LOWER(TRIM(REPLACE(REPLACE(REPLACE(REPLACE(`industry`, '<', ''), '>', ''), '(', ''), ')', ''))) IN ('unknown','n/a','na','none','null','not available','not found','not known','-','--','---')",
      "UPDATE `prospect_queue` SET `geography` = NULL WHERE `geography` IS NOT NULL AND LOWER(TRIM(REPLACE(REPLACE(REPLACE(REPLACE(`geography`, '<', ''), '>', ''), '(', ''), ')', ''))) IN ('unknown','n/a','na','none','null','not available','not found','not known','-','--','---')",
    ],
  },

  // ── 0172: per-workspace ARE source checking order (owner ask 08-24) ──────
  // "Make QuickEnrich the first source the system checks; give me the
  // ability to change the source checking order and unselect/select
  // configured sources for each workspace." The order is a JSON array of
  // source ids read ONLY through @shared/areSources.resolveSourceOrder
  // (unknown ids dropped, unmentioned sources appended in the default order
  // so a new vocabulary entry cannot vanish behind a stale stored order).
  // Enable/disable reuses the EXISTING areScraperSources mask — same column
  // the wizard seeds from, now honored at engine runtime too, one
  // vocabulary. NULL order = the default, which since this date puts
  // quickenrich FIRST — order is dedup priority in runDiscovery.
  {
    name: "0172_workspace_are_source_order.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `areSourceOrder` json NULL",
    ],
  },

  // ── 0173: official-company-name lookup cache (owner ask 08-26) ───────────
  // "I'd like this entire process to run in the background, whenever a
  // prospect is imported, scraped, or enriched sitewide" — the process being:
  // read the org's OWN website and fix scraper-slugged company display
  // strings ("Mncsf" → "Mission Neighborhood Centers (MNC)"). The cache is
  // domain-keyed and workspace-independent (a domain's official name is a
  // fact about the domain); the sweep that consumes it only ever rewrites
  // strings that are slugs of the domain itself, so no identity can change.
  {
    name: "0173_company_name_lookups.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `company_name_lookups` (" +
        "`id` INT AUTO_INCREMENT PRIMARY KEY, " +
        "`domain` VARCHAR(200) NOT NULL, " +
        "`status` VARCHAR(16) NOT NULL DEFAULT 'pending', " +
        "`officialName` VARCHAR(200) NULL, " +
        "`acronym` VARCHAR(40) NULL, " +
        "`confidence` INT NOT NULL DEFAULT 0, " +
        "`evidence` VARCHAR(300) NULL, " +
        "`attempts` INT NOT NULL DEFAULT 0, " +
        "`checkedAt` TIMESTAMP NULL, " +
        "`createdAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
        "UNIQUE KEY `ux_cnl_domain` (`domain`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
    ],
  },

  // ── 0174: persist the campaign linkage on inbound replies ────────────────
  // The poller matched every inbound message against the ARE prospect queue
  // but only used the match transiently (processSignal) — nothing stored it.
  // A genuine campaign reply was therefore invisible on every reply surface
  // (Conversations, Home, attention, Emails) while the campaign engine
  // reacted to it (owner report 2026-08-28). Columns + backfill: the same
  // rule the live poller uses — sender email equals an enrolled queue row's
  // email in the same workspace, newest queue row wins; prospectId comes
  // from the prospects table by the same email rule.
  {
    name: "0174_email_replies_campaign_linkage.sql",
    statements: [
      "ALTER TABLE `email_replies` ADD COLUMN `prospectId` INT NULL",
      "ALTER TABLE `email_replies` ADD COLUMN `prospectQueueId` INT NULL",
      "ALTER TABLE `email_replies` ADD COLUMN `campaignId` INT NULL",
      "ALTER TABLE `email_replies` ADD INDEX `ix_er_campaign` (`campaignId`)",
      // Backfill queue linkage: newest queue row per (workspace, email).
      "UPDATE `email_replies` er " +
        "JOIN (SELECT workspaceId, email, MAX(id) maxId FROM `prospect_queue` WHERE email IS NOT NULL AND email <> '' GROUP BY workspaceId, email) m " +
        "ON m.workspaceId = er.workspaceId AND m.email = er.fromEmail " +
        "JOIN `prospect_queue` pq ON pq.id = m.maxId " +
        "SET er.prospectQueueId = pq.id, er.campaignId = pq.campaignId " +
        "WHERE er.prospectQueueId IS NULL",
      // Backfill prospect linkage by the same email rule (newest wins).
      "UPDATE `email_replies` er " +
        "JOIN (SELECT workspaceId, email, MAX(id) maxId FROM `prospects` WHERE email IS NOT NULL AND email <> '' GROUP BY workspaceId, email) m " +
        "ON m.workspaceId = er.workspaceId AND m.email = er.fromEmail " +
        "SET er.prospectId = m.maxId " +
        "WHERE er.prospectId IS NULL",
    ],
  },

  // ── 0175: delete phantom meetings and revert the lies they seeded ────────
  // Meeting Autopilot's auto mode, with no calendar connected, "booked
  // locally": status 'scheduled' + a scheduledAt the attendee never received,
  // then attributed a meeting_booked signal that flipped the prospect to
  // sequenceStatus 'replied', bumped are_campaigns.meetingsBooked, and
  // promoted the prospect to CRM — counterparty agreement manufactured out
  // of thin air. Owner (2026-08-28): "You can delete phantom meeting data."
  // Phantom = AI-created, invite never sent, no calendar event, presented as
  // scheduled (or since cancelled). Order matters: the KPI decrement, queue
  // revert, and signal delete all JOIN through the meetings rows, so the
  // meetings delete comes last. CRM promotions are deliberately NOT deleted
  // (real-person records with cascading references) — reported instead.
  {
    name: "0175_delete_phantom_meetings.sql",
    statements: [
      // 1. Give back the campaign KPI credit the phantoms earned.
      "UPDATE `are_campaigns` c JOIN (" +
        "SELECT s.campaignId AS cid, COUNT(*) AS n FROM `are_signal_log` s " +
        "JOIN `meetings` m ON JSON_EXTRACT(s.rawPayload, '$.meetingId') = m.id " +
        "WHERE s.signalType = 'meeting_booked' AND m.source = 'ai' " +
        "AND m.inviteSent = 0 AND m.calendarEventId IS NULL " +
        "AND m.status IN ('scheduled','cancelled') GROUP BY s.campaignId" +
      ") d ON d.cid = c.id " +
        "SET c.meetingsBooked = GREATEST(0, c.meetingsBooked - d.n)",
      // 2. Un-mark prospects a phantom flipped to 'replied' — unless a real
      //    email_reply signal independently justifies the status.
      "UPDATE `prospect_queue` pq " +
        "JOIN `are_signal_log` s ON s.prospectQueueId = pq.id AND s.signalType = 'meeting_booked' " +
        "JOIN `meetings` m ON JSON_EXTRACT(s.rawPayload, '$.meetingId') = m.id " +
        "SET pq.sequenceStatus = 'enrolled' " +
        "WHERE pq.sequenceStatus = 'replied' " +
        "AND m.source = 'ai' AND m.inviteSent = 0 AND m.calendarEventId IS NULL " +
        "AND m.status IN ('scheduled','cancelled') " +
        "AND NOT EXISTS (SELECT 1 FROM `are_signal_log` s2 " +
        "WHERE s2.prospectQueueId = pq.id AND s2.signalType = 'email_reply')",
      // 3. Delete the phantom meeting_booked signals themselves.
      "DELETE s FROM `are_signal_log` s " +
        "JOIN `meetings` m ON JSON_EXTRACT(s.rawPayload, '$.meetingId') = m.id " +
        "WHERE s.signalType = 'meeting_booked' AND m.source = 'ai' " +
        "AND m.inviteSent = 0 AND m.calendarEventId IS NULL " +
        "AND m.status IN ('scheduled','cancelled')",
      // 4. Delete the phantom meetings. Scheduled EMAIL data (the campaign
      //    send queue) is untouched by every statement here — explicitly out
      //    of scope per the owner's authorization.
      "DELETE FROM `meetings` WHERE source = 'ai' AND inviteSent = 0 " +
        "AND calendarEventId IS NULL AND status IN ('scheduled','cancelled')",
    ],
  },

  // ── 0176: campaign routing — the best-fit campaign router (phase 3) ─────
  // Nothing in the product evaluated a person against more than one
  // campaign; a prospect was bound to whichever campaign claimed it first.
  // The router scores every active campaign and either suggests (approval)
  // or enrolls (auto) under the house Off/Approve/Auto dial.
  {
    name: "0176_campaign_routing.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `campaignRoutingMode` ENUM('off','approval','auto') NOT NULL DEFAULT 'off'",
      "ALTER TABLE `workspace_settings` ADD COLUMN `campaignRoutingDailyCap` INT NOT NULL DEFAULT 25",
      "ALTER TABLE `workspace_settings` ADD COLUMN `campaignRoutingLastRunAt` TIMESTAMP NULL",
      "CREATE TABLE IF NOT EXISTS `campaign_routing_suggestions` (" +
        "`id` INT AUTO_INCREMENT PRIMARY KEY, " +
        "`workspaceId` INT NOT NULL, " +
        "`prospectId` INT NOT NULL, " +
        "`campaignId` INT NOT NULL, " +
        "`fit` INT NOT NULL, " +
        "`reasoning` TEXT NULL, " +
        "`alternatives` JSON NULL, " +
        "`status` ENUM('pending','accepted','dismissed') NOT NULL DEFAULT 'pending', " +
        "`source` ENUM('manual','sweep') NOT NULL DEFAULT 'sweep', " +
        "`createdAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
        "`decidedAt` TIMESTAMP NULL, " +
        "`decidedBy` INT NULL, " +
        "INDEX `ix_crs_ws` (`workspaceId`, `status`), " +
        "INDEX `ix_crs_prospect` (`prospectId`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
    ],
  },

  // ── 0177: fixed-copy campaigns — Sequences fold into the engine (phase 6) ─
  // Two outreach engines shared no code and no suppression list. The
  // Sequences product's one real difference — one fixed message per step,
  // the same to everyone — becomes a copy MODE of the ARE campaign, so both
  // run on one step model, one dispatcher, one suppression list and one
  // approval queue. Existing sequences convert into fixed-copy campaigns.
  {
    name: "0177_campaign_copy_mode.sql",
    statements: [
      "ALTER TABLE `are_campaigns` ADD COLUMN `copyMode` ENUM('per_person','fixed') NOT NULL DEFAULT 'per_person'",
      "ALTER TABLE `are_campaigns` ADD COLUMN `fixedSteps` JSON NULL",
    ],
  },

  // ── 0178: campaign proposals — the engine suggests NEW campaigns for the
  //    People no active campaign fits (owner ask 2026-09-04). Same dial as
  //    campaign routing (0176): approval = pending row, auto = created.
  {
    name: "0178_campaign_proposals.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `campaign_proposals` (" +
        "`id` INT AUTO_INCREMENT PRIMARY KEY, " +
        "`workspaceId` INT NOT NULL, " +
        "`status` ENUM('pending','accepted','dismissed') NOT NULL DEFAULT 'pending', " +
        "`source` ENUM('sweep','manual') NOT NULL DEFAULT 'sweep', " +
        "`name` VARCHAR(200) NOT NULL, " +
        "`description` TEXT NULL, " +
        "`valueProposition` TEXT NULL, " +
        "`targeting` JSON NULL, " +
        "`copyMode` ENUM('per_person','fixed') NOT NULL DEFAULT 'per_person', " +
        "`reasoning` TEXT NULL, " +
        "`clusterKey` VARCHAR(200) NULL, " +
        "`prospectIds` JSON NULL, " +
        "`size` INT NOT NULL DEFAULT 0, " +
        "`createdCampaignId` INT NULL, " +
        "`createdAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
        "`decidedAt` TIMESTAMP NULL, " +
        "`decidedBy` INT NULL, " +
        "INDEX `ix_cp_ws` (`workspaceId`, `status`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
    ],
  },

  // ── 0179: prospect-source registry — vendor credentials, the per-workspace
  //    per-vendor budget ledger, staged search runs, and WarmySender as an
  //    ARE source (owner ask 2026-09-14: capability-aware waterfall + ledger).
  //    Both sourceType enums widen — the enum-insert class: an unlisted value
  //    fails at runtime INSERT, not at compile time.
  {
    name: "0179_prospect_source_registry.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `prospect_source_credentials` (" +
        "`id` INT AUTO_INCREMENT PRIMARY KEY, " +
        "`workspaceId` INT NOT NULL, " +
        "`sourceSlug` VARCHAR(40) NOT NULL, " +
        "`credentialsEnc` TEXT NULL, " +
        "`config` JSON NULL, " +
        "`status` ENUM('unvalidated','valid','invalid','revoked') NOT NULL DEFAULT 'unvalidated', " +
        "`lastValidatedAt` TIMESTAMP NULL, " +
        "`validationError` TEXT NULL, " +
        "`consecutiveFailures` INT NOT NULL DEFAULT 0, " +
        "`circuitOpenUntil` TIMESTAMP NULL, " +
        "`createdAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
        "`updatedAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
        "UNIQUE KEY `uq_psc_ws_source` (`workspaceId`, `sourceSlug`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
      "CREATE TABLE IF NOT EXISTS `prospect_source_budget_ledger` (" +
        "`id` INT AUTO_INCREMENT PRIMARY KEY, " +
        "`workspaceId` INT NOT NULL, " +
        "`sourceSlug` VARCHAR(40) NOT NULL, " +
        "`bucket` VARCHAR(24) NOT NULL, " +
        "`granularity` ENUM('daily','monthly','credits') NOT NULL, " +
        "`periodKey` VARCHAR(16) NOT NULL, " +
        "`unitsConsumed` INT NOT NULL DEFAULT 0, " +
        "`unitsReserved` INT NOT NULL DEFAULT 0, " +
        "`unitsLimit` INT NULL, " +
        "`resetsAt` TIMESTAMP NULL, " +
        "`updatedAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
        "UNIQUE KEY `uq_psbl_period` (`workspaceId`, `sourceSlug`, `bucket`, `granularity`, `periodKey`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
      "CREATE TABLE IF NOT EXISTS `prospect_search_runs` (" +
        "`id` INT AUTO_INCREMENT PRIMARY KEY, " +
        "`workspaceId` INT NOT NULL, " +
        "`userId` INT NULL, " +
        "`criteria` JSON NULL, " +
        "`batchTarget` INT NOT NULL DEFAULT 25, " +
        "`status` ENUM('queued','running','complete','failed','interrupted') NOT NULL DEFAULT 'queued', " +
        "`startedAt` TIMESTAMP NULL, " +
        "`completedAt` TIMESTAMP NULL, " +
        "`recordsReturned` INT NOT NULL DEFAULT 0, " +
        "`recordsNetNew` INT NOT NULL DEFAULT 0, " +
        "`perSource` JSON NULL, " +
        "`error` TEXT NULL, " +
        "`createdAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
        "INDEX `ix_psr_ws` (`workspaceId`, `status`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
      "CREATE TABLE IF NOT EXISTS `prospect_search_results` (" +
        "`id` INT AUTO_INCREMENT PRIMARY KEY, " +
        "`workspaceId` INT NOT NULL, " +
        "`runId` INT NOT NULL, " +
        "`sourceSlug` VARCHAR(40) NOT NULL, " +
        "`externalId` VARCHAR(191) NOT NULL, " +
        "`rawPayload` JSON NULL, " +
        "`normalized` JSON NULL, " +
        "`dedupeKey` VARCHAR(400) NULL, " +
        "`isNetNew` TINYINT(1) NOT NULL DEFAULT 1, " +
        "`wasCharged` TINYINT(1) NOT NULL DEFAULT 0, " +
        "`emailIsMasked` TINYINT(1) NOT NULL DEFAULT 0, " +
        "`promotedProspectId` INT NULL, " +
        "`createdAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
        "INDEX `ix_psres_run` (`runId`, `isNetNew`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
      "ALTER TABLE `are_scrape_jobs` MODIFY COLUMN `sourceType` enum('google_business','linkedin_company','linkedin_people','web_scrape','news','industry_events','apollo','internal','quickenrich','warmysender') NOT NULL",
      "ALTER TABLE `prospect_queue` MODIFY COLUMN `sourceType` enum('internal_contact','internal_lead','google_business','linkedin_company','linkedin_people','web_scrape','news_event','industry_event','apollo','zoominfo','clay','ai_research','quickenrich','warmysender') NOT NULL",
    ],
  },

  // ── 0180: the no-email door (owner rule 2026-09-16) ─────────────────────
  // "If a prospect doesn't have an email they should never be added to a
  // queue of a campaign." New sequenceStatus 'sourcing': every insert path
  // stages email-less candidates there — invisible to the Prospects tab and
  // every counter — while the enrich phase hunts the address; the engine's
  // ADMIT step promotes to 'pending' when an email lands and rejects the
  // rows enrichment exhausted. Enum-insert class: the code writes the value
  // this migration adds, so the two must ship together (boot applies
  // migrations before the first engine tick).
  {
    name: "0180_prospect_queue_sourcing_status.sql",
    statements: [
      "ALTER TABLE `prospect_queue` MODIFY COLUMN `sequenceStatus` enum('pending','approved','enrolled','skipped','completed','replied','paused','canceled','sourcing') NOT NULL DEFAULT 'pending'",
    ],
  },

  // ── 0181: OOO snooze — a bounded pause instead of a permanent one ────────
  // The inbound poller pauses every active enrollment for a person the moment
  // any reply lands, and processEnrollments only ever selects status='active'.
  // An out-of-office auto-responder therefore ended the outreach forever.
  // `enrollments.resumeAt` is when the sweep may flip a row back; the two
  // email_replies columns are the evidence the classifier acts on — which
  // enrollments THIS reply paused, and the return date it stated.
  // NO BACKFILL, deliberately: resumeAt starts NULL on every existing paused
  // row, so the first deploy resumes nothing historic. Backfilling would wake
  // months-dead enrollments in a single tick.
  {
    name: "0181_enrollment_ooo_resume.sql",
    statements: [
      "ALTER TABLE `enrollments` ADD COLUMN `resumeAt` timestamp NULL",
      "CREATE INDEX `ix_enr_resume` ON `enrollments` (`status`, `resumeAt`)",
      "ALTER TABLE `email_replies` ADD COLUMN `pausedEnrollmentIds` json NULL",
      "ALTER TABLE `email_replies` ADD COLUMN `oooReturnsAt` timestamp NULL",
    ],
  },

  // ── 0182: index the per-account daily send budget ────────────────────────
  // sendLimits.accountsSentToday and getAccountSentLastHour now run once per
  // send (emailDelivery.choosePoolAccount picks a mailbox on every campaign
  // step). Their predicate is sendingAccountId = ? AND sentAt >= ?, so the
  // leading equality plus the range is a pure index range scan; status and
  // workspaceId ride along so the COUNT(*) never fetches the row.
  // ix_elog_ws_sent (workspaceId, sentAt) is wrong for this — it scans the
  // workspace's whole day and filters by account in the server.
  {
    name: "0182_email_log_account_budget_index.sql",
    statements: [
      "ALTER TABLE `email_log` ADD INDEX `ix_elog_acct_sent` (`sendingAccountId`, `sentAt`, `status`, `workspaceId`)",
    ],
  },

  // ── 0183: indexes for the derived social reply scope ─────────────────────
  // genuineSocialReplyScope() (services/replyScope.ts) asks three questions of
  // every inbound row: did we send in this chat, did we DM this provider id,
  // did we invite it. Only the first had an index, and it was chatId alone —
  // unscoped by workspace or direction. The live opener dedupe at
  // socialAutopilot.ts was scanning for the same reason. Prefix lengths keep
  // these inside InnoDB's 3072-byte key limit for varchar(500) utf8mb4.
  // Indexes only: the scope is DERIVED, so there is nothing to backfill and
  // no full-table UPDATE to eat the whole run's 180s budget.
  {
    name: "0183_unipile_social_scope_indexes.sql",
    statements: [
      "ALTER TABLE `unipile_messages` ADD INDEX `ix_um_ws_chat` (`workspaceId`,`chatId`(191),`direction`)",
      "ALTER TABLE `unipile_messages` ADD INDEX `ix_um_ws_recipient` (`workspaceId`,`recipientProviderId`(191),`direction`)",
      "ALTER TABLE `unipile_invites` ADD INDEX `ix_ui_ws_recipient` (`workspaceId`,`recipientProviderId`(191))",
    ],
  },

  // ── 0184: make Max Concurrent Campaigns safe to start enforcing ──────────
  // The slider has saved areMaxConcurrentCampaigns since it shipped and
  // nothing read it; routers/are/campaigns.ts and services/campaignProposals
  // now refuse an ACTIVATION past the limit. 0044 back-filled every existing
  // row to the default 5, so without this a workspace quietly running 6+
  // active campaigns is locked out of its next activation the moment this
  // deploys — a regression created by honouring a number the user never
  // actually chose. Raise the cap to what each workspace is already doing.
  // LEAST(50, …) because the slider is min 1 / max 50 and cannot render more.
  //
  // The DROP is the first in this file. It is safe: errno 1091 is tolerated,
  // so a re-run or a database that never had the column is a no-op. It is
  // also irreversible — a workspace that picked "consultative" loses that
  // string. Nothing has ever read it, so no behaviour changes with it.
  {
    name: "0184_are_campaign_cap_backfill.sql",
    statements: [
      "UPDATE `workspace_settings` ws SET ws.`areMaxConcurrentCampaigns` = LEAST(50, GREATEST(ws.`areMaxConcurrentCampaigns`, (SELECT COUNT(*) FROM `are_campaigns` c WHERE c.`workspaceId` = ws.`workspaceId` AND c.`status` = 'active')))",
      "ALTER TABLE `workspace_settings` DROP COLUMN `areBrandVoice`",
    ],
  },

  // ── 0185: saved searches for the People picker ───────────────────────────
  // The picker's saved searches lived in People.tsx's useState, so one never
  // survived a navigation — "Save as new search" wrote a row into memory and
  // nothing else. Per user and PRIVATE: (workspaceId, ownerUserId) is the
  // boundary, which is also what makes the create sheet's "Visibility and
  // sharing: Restricted" row true for the first time.
  // `config` carries columns + filters + sort, so a search restores the whole
  // page rather than just its columns — the actual product gap.
  // No backfill: there is nothing to migrate. The old state was per-tab and
  // already gone by the time anyone looked.
  {
    name: "0185_saved_searches.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `saved_searches` (" +
        "`id` INT AUTO_INCREMENT PRIMARY KEY, " +
        "`workspaceId` INT NOT NULL, " +
        "`ownerUserId` INT NOT NULL, " +
        "`surface` VARCHAR(16) NOT NULL DEFAULT 'people', " +
        "`name` VARCHAR(160) NOT NULL, " +
        "`config` JSON NOT NULL, " +
        "`lastAppliedAt` TIMESTAMP NULL, " +
        "`createdAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
        "`updatedAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
        "INDEX `ix_ss_ws_owner` (`workspaceId`, `ownerUserId`, `surface`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
    ],
  },

  // ── 0186: make sessionTimeoutMin safe to start honouring ────────────────
  // Settings → Security rendered the session timeout as an ordinary live
  // control for months while NOTHING read it, so an admin could set 15 and
  // reasonably believe sessions expired (audit 2026-09-20). passwordAuth now
  // derives the session lifetime from this column at both mint sites, which
  // means a stored 15 becomes a real 15-minute forced re-login on the day
  // this deploys — a regression created by honouring a number the user never
  // saw take effect. Reset every row to the zod maximum (7 days), which is
  // the least-surprising stand-in for the "signed in indefinitely" behaviour
  // they have actually been getting, and move the column default with it so
  // a newly seeded workspace matches.
  {
    name: "0186_session_timeout_default.sql",
    statements: [
      "UPDATE `workspace_settings` SET `sessionTimeoutMin` = 10080",
      "ALTER TABLE `workspace_settings` MODIFY COLUMN `sessionTimeoutMin` int NOT NULL DEFAULT 10080",
    ],
  },

  // 0187 — LinkedIn people searches join the activity gate (2026-09-22).
  // Until now every search path (Revenue Engine LinkedIn discovery, the
  // finder, the scraper, reconcile, name-and-company enrichment, the Social
  // page search) ran outside the per-account policy: the Paused switch did
  // not stop them, no cap bounded them, and the activity ledger never saw
  // them — while a search is precisely the action LinkedIn flags as
  // "unusual search activity". Searches now carry kind "search" in
  // linkedin_activity_log and are bounded by this new per-day cap.
  // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
  {
    name: "0187_linkedin_search_cap.sql",
    statements: [
      "ALTER TABLE `linkedin_activity_limits` ADD COLUMN `dailySearchCap` int NOT NULL DEFAULT 30",
    ],
  },

  // 0188 — meeting proposals are approval-only (owner ask 2026-09-24: "the
  // Proposal generation function should not have an Autonomous mode. Should
  // require approval and/or edits"). The engine no longer sends on its own;
  // every workspace that had the dial on 'auto' moves to 'approval' so the
  // setting says what the engine does. The ENUM keeps 'auto' so a rollback
  // cannot fail on a narrowed column; nothing writes it any more.
  {
    name: "0188_meeting_autopilot_approval_only.sql",
    statements: [
      "UPDATE `workspace_settings` SET `meetingAutopilotMode` = 'approval' WHERE `meetingAutopilotMode` = 'auto'",
    ],
  },

  // ── 0189: who owns new meeting proposals ──────────────────────────────────
  // Owner ask 2026-09-24: an invite sends from its proposal owner's calendar,
  // and CommunityForce's proposals should all be Khaja Syed's. NULL keeps the
  // old routing (each prospect's rep, else whoever asked / a workspace admin).
  // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
  {
    name: "0189_meeting_proposal_owner.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `meetingProposalOwnerUserId` int NULL",
    ],
  },

  // ── 0190: the attendee's answer to a meeting invite ───────────────────────
  // Owner ask 2026-09-24: "Count bookings only when the prospect accepts". An
  // offered invite is now `invited` until the attendee accepts on the owner's
  // calendar; meetingResponses reads the answer back into these columns.
  // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
  {
    name: "0190_meeting_attendee_response.sql",
    statements: [
      "ALTER TABLE `meetings` ADD COLUMN `attendeeResponse` varchar(16) NULL",
      "ALTER TABLE `meetings` ADD COLUMN `attendeeRespondedAt` timestamp NULL",
    ],
  },

  // ── 0191: the workspace send window ───────────────────────────────────────
  // Owner ask 2026-09-25: "Build the send window, 6 AM–5 PM weekdays", adjustable
  // per workspace. Everything sent to prospects without a person clicking waits
  // for it (see @shared/sendWindow). The two bookingLinkPendingAt columns hold a
  // booking-link auto-reply until the window opens instead of dropping it.
  // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
  {
    name: "0191_send_window.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `sendWindowStartHour` int NOT NULL DEFAULT 6",
      "ALTER TABLE `workspace_settings` ADD COLUMN `sendWindowEndHour` int NOT NULL DEFAULT 17",
      "ALTER TABLE `workspace_settings` ADD COLUMN `sendWindowDays` varchar(20) NOT NULL DEFAULT '1,2,3,4,5'",
      "ALTER TABLE `email_replies` ADD COLUMN `bookingLinkPendingAt` timestamp NULL",
      "ALTER TABLE `unipile_messages` ADD COLUMN `bookingLinkPendingAt` timestamp NULL",
    ],
  },

  // ── 0192: pause all outbound ──────────────────────────────────────────────
  // Owner ask 2026-09-28: "pause all outbound emails across all workspaces",
  // then "build the switch". While set, the send window reads as closed, so
  // everything Velocity sends on its own waits; what a person clicks does not
  // (owner: "dont worry about stopping the human sends").
  // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
  {
    name: "0192_outbound_pause.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `outboundPausedAt` timestamp NULL",
    ],
  },

  // ── 0193: AI calls through Plivo, approved before they dial ──────────────
  // Owner ask 2026-10-04: outbound AI calls, "gated and not autonomous …
  // approved, in batches and/or 1 by 1 … needs to book meetings", on
  // Plivo with grok-voice-think-fast-2.0. Plivo credentials, the agent's
  // Plivo number, the call-request queue, a do-not-call list, three call
  // statuses a dialed call can end in, and the model pinned by name.
  // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
  {
    name: "0193_ai_calls_plivo.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `plivoAuthId` varchar(64) NULL",
      "ALTER TABLE `workspace_settings` ADD COLUMN `plivoAuthTokenEnc` text NULL",
      "ALTER TABLE `workspace_settings` ADD COLUMN `plivoAppId` varchar(64) NULL",
      "ALTER TABLE `voice_agents` ADD COLUMN `plivoNumber` varchar(32) NULL",
      "ALTER TABLE `voice_agents` MODIFY COLUMN `model` varchar(64) NOT NULL DEFAULT 'grok-voice-think-fast-2.0'",
      "UPDATE `voice_agents` SET `model` = 'grok-voice-think-fast-2.0' WHERE `model` = 'grok-voice-latest'",
      "ALTER TABLE `voice_calls` MODIFY COLUMN `status` enum('queued','ringing','in_progress','completed','failed','no_answer','voicemail','busy','canceled') NOT NULL DEFAULT 'queued'",
      "ALTER TABLE `voice_calls` ADD COLUMN `provider` varchar(16) NULL",
      "ALTER TABLE `voice_calls` ADD COLUMN `plivoCallUuid` varchar(64) NULL",
      "ALTER TABLE `voice_calls` ADD COLUMN `requestId` int NULL",
      "ALTER TABLE `voice_calls` ADD COLUMN `meetingId` int NULL",
      "ALTER TABLE `voice_calls` ADD COLUMN `result` varchar(24) NULL",
      "CREATE INDEX `ix_vc_plivo` ON `voice_calls` (`plivoCallUuid`)",
      "CREATE TABLE IF NOT EXISTS `voice_call_requests` (" +
        "`id` INT AUTO_INCREMENT PRIMARY KEY, " +
        "`workspaceId` INT NOT NULL, " +
        "`agentId` INT NOT NULL, " +
        "`prospectId` INT NOT NULL, " +
        "`toNumber` VARCHAR(20) NOT NULL, " +
        "`personName` VARCHAR(160) NULL, " +
        "`company` VARCHAR(200) NULL, " +
        "`email` VARCHAR(320) NULL, " +
        "`timezone` VARCHAR(64) NOT NULL, " +
        "`callNotes` TEXT NULL, " +
        "`ownerUserId` INT NULL, " +
        "`status` ENUM('draft','approved','dialing','done','rejected','skipped') NOT NULL DEFAULT 'draft', " +
        "`statusReason` VARCHAR(240) NULL, " +
        "`consentConfirmedByUserId` INT NULL, " +
        "`consentConfirmedAt` TIMESTAMP NULL, " +
        "`approvedByUserId` INT NULL, " +
        "`approvedAt` TIMESTAMP NULL, " +
        "`createdByUserId` INT NULL, " +
        "`voiceCallId` INT NULL, " +
        "`attempts` INT NOT NULL DEFAULT 0, " +
        "`lastAttemptAt` TIMESTAMP NULL, " +
        "`result` VARCHAR(24) NULL, " +
        "`createdAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
        "`updatedAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
        "INDEX `ix_vcr_ws_status` (`workspaceId`, `status`), " +
        "INDEX `ix_vcr_prospect` (`prospectId`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
      "CREATE TABLE IF NOT EXISTS `call_suppressions` (" +
        "`id` INT AUTO_INCREMENT PRIMARY KEY, " +
        "`workspaceId` INT NOT NULL, " +
        "`phone` VARCHAR(20) NOT NULL, " +
        "`reason` VARCHAR(32) NOT NULL, " +
        "`prospectId` INT NULL, " +
        "`createdByUserId` INT NULL, " +
        "`createdAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
        "UNIQUE INDEX `ux_cs_ws_phone` (`workspaceId`, `phone`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
    ],
  },

  // ── 0194: the workspace knowledge base ───────────────────────────────────
  // Owner ask 2026-10-05: PDFs (and web pages) giving full product/service/
  // pricing knowledge to the voice agent and to every AI writer. Documents,
  // their text chunks (ranked in process with BM25, so no FULLTEXT index is
  // needed), and the editable overview on workspace_settings.
  // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
  {
    name: "0194_knowledge_base.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `knowledge_documents` (" +
        "`id` INT AUTO_INCREMENT PRIMARY KEY, " +
        "`workspaceId` INT NOT NULL, " +
        "`title` VARCHAR(200) NOT NULL, " +
        "`sourceType` ENUM('pdf','text','url') NOT NULL, " +
        "`sourceUrl` TEXT NULL, " +
        "`storageKey` VARCHAR(500) NULL, " +
        "`mimeType` VARCHAR(100) NULL, " +
        "`sizeBytes` INT NULL, " +
        "`pageCount` INT NULL, " +
        "`charCount` INT NULL, " +
        "`chunkCount` INT NULL, " +
        "`status` ENUM('processing','ready','failed') NOT NULL DEFAULT 'processing', " +
        "`error` VARCHAR(500) NULL, " +
        "`enabled` BOOLEAN NOT NULL DEFAULT TRUE, " +
        "`uploadedByUserId` INT NULL, " +
        "`createdAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
        "`updatedAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
        "INDEX `ix_kd_ws` (`workspaceId`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
      "CREATE TABLE IF NOT EXISTS `knowledge_chunks` (" +
        "`id` INT AUTO_INCREMENT PRIMARY KEY, " +
        "`workspaceId` INT NOT NULL, " +
        "`documentId` INT NOT NULL, " +
        "`ordinal` INT NOT NULL, " +
        "`page` INT NULL, " +
        "`content` TEXT NOT NULL, " +
        "INDEX `ix_kc_ws_doc` (`workspaceId`, `documentId`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
      "ALTER TABLE `workspace_settings` ADD COLUMN `knowledgeSummary` text NULL",
      "ALTER TABLE `workspace_settings` ADD COLUMN `knowledgeSummaryUpdatedAt` timestamp NULL",
    ],
  },

  // ── 0195: website chat visitors prove their email before history ─────────
  // Owner ask 2026-10-05: "Give the chat agent the visitor's history too",
  // with "safe now, full after code": a visitor is whoever they type, so the
  // agent gets a matched person's history only after a code emailed to that
  // address is typed back. The code is stored as an HMAC, never in clear.
  // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
  {
    name: "0195_chat_visitor_verification.sql",
    statements: [
      "ALTER TABLE `chat_sessions` ADD COLUMN `verifiedEmail` varchar(320) NULL",
      "ALTER TABLE `chat_sessions` ADD COLUMN `verifiedAt` timestamp NULL",
      "ALTER TABLE `chat_sessions` ADD COLUMN `verifyCodeHash` varchar(128) NULL",
      "ALTER TABLE `chat_sessions` ADD COLUMN `verifyCodeExpiresAt` timestamp NULL",
      "ALTER TABLE `chat_sessions` ADD COLUMN `verifyCodeSentAt` timestamp NULL",
      "ALTER TABLE `chat_sessions` ADD COLUMN `verifyCodesSent` int NOT NULL DEFAULT 0",
      "ALTER TABLE `chat_sessions` ADD COLUMN `verifyAttempts` int NOT NULL DEFAULT 0",
    ],
  },

  // ── 0196: AI calls get their own on/off switch ──────────────────────────
  // Owner ask 2026-10-05: "Add the AI calls switch". Approved AI calls stop
  // following Pause all outbound (which holds automated email) and follow
  // this instead: every call is already approved by a person, and the owner
  // wants to test calls while a workspace's email stays held.
  // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
  {
    name: "0196_ai_calls_switch.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `aiCallsPausedAt` timestamp NULL",
    ],
  },

  // ── 0197: test calls ──────────────────────────────────────────────────────
  // Owner ask 2026-10-05: "Can you give me a way to 'Test' a call any time".
  // An admin can have an outreach agent call a number right away, outside
  // calling hours too. The row records who asked; the agent treats them as the
  // person called, so a test can never invite or mention a prospect.
  // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
  {
    name: "0197_voice_test_calls.sql",
    statements: [
      "ALTER TABLE `voice_calls` ADD COLUMN `testedByUserId` int NULL",
    ],
  },

  // ── 0198: a consultative phone agent, and testing it as a real person ────
  // Owner ask 2026-10-06: the agent should be "more interrogative and
  // reference ... why the company called them and relevance of the
  // services/products to their benefits". Agents get discovery questions; a
  // test call can play a People record (their research and history, the
  // tester's phone and email) so that behaviour can be heard before it is
  // used on a prospect.
  // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
  {
    name: "0198_voice_discovery.sql",
    statements: [
      "ALTER TABLE `voice_agents` ADD COLUMN `discoveryQuestions` json NULL",
      "ALTER TABLE `voice_calls` ADD COLUMN `testAsProspectId` int NULL",
    ],
  },

  // Calling capacity (owner ask 2026-10-06: "multiple numbers/agents so
  // that I can make more outbound calls"): an agent's other Plivo numbers,
  // and the workspace's adjustable AI-call limits (null = default).
  {
    name: "0199_voice_capacity.sql",
    statements: [
      "ALTER TABLE `voice_agents` ADD COLUMN `plivoExtraNumbers` json NULL",
      "ALTER TABLE `workspace_settings` ADD COLUMN `aiCallsMaxConcurrent` int NULL",
      "ALTER TABLE `workspace_settings` ADD COLUMN `aiCallsDialsPerMinute` int NULL",
      "ALTER TABLE `workspace_settings` ADD COLUMN `aiCallsDailyMinutes` int NULL",
    ],
  },

  // No event until accepted (owner ask 2026-10-06, "why are you still
  // booking meetings on my calendar for meetings that haven't been accepted
  // yet"): proposals are emailed with one-click times; the calendar event is
  // made only when the prospect confirms one at /m/:token.
  {
    name: "0200_meeting_proposal_links.sql",
    statements: [
      "ALTER TABLE `meetings` ADD COLUMN `proposalToken` varchar(64) NULL",
      "ALTER TABLE `meetings` ADD COLUMN `proposalSentAt` timestamp NULL",
      "CREATE UNIQUE INDEX `ux_meetings_proposal_token` ON `meetings` (`proposalToken`)",
    ],
  },

  // ── 0201: Research, phase 1 — markets, sectors, versions, richer personas ─
  // Owner plan 2026-10-14 ("start phase 1"): each workspace researches any
  // number of markets and the sectors inside them, by hand for now; every save
  // is kept as a version. Personas gain the sector they belong to and what the
  // AI writers will need about them (cares, pains, objections, angle).
  // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
  {
    name: "0201_research_foundation.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `research_markets` (" +
        "`id` INT AUTO_INCREMENT PRIMARY KEY, " +
        "`workspaceId` INT NOT NULL, " +
        "`name` VARCHAR(160) NOT NULL, " +
        "`tagline` VARCHAR(300) NULL, " +
        "`overview` JSON NULL, " +
        "`openQuestions` JSON NULL, " +
        "`suggestedSectors` JSON NULL, " +
        "`glossary` JSON NULL, " +
        "`competitors` JSON NULL, " +
        "`sources` JSON NULL, " +
        "`status` ENUM('draft','researched','verified') NOT NULL DEFAULT 'draft', " +
        "`source` ENUM('manual','ai','downstream') NOT NULL DEFAULT 'manual', " +
        "`sourceRef` VARCHAR(300) NULL, " +
        "`revision` INT NOT NULL DEFAULT 1, " +
        "`createdByUserId` INT NULL, " +
        "`updatedByUserId` INT NULL, " +
        "`createdAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
        "`updatedAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
        "INDEX `ix_rm_ws` (`workspaceId`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
      "CREATE TABLE IF NOT EXISTS `research_sectors` (" +
        "`id` INT AUTO_INCREMENT PRIMARY KEY, " +
        "`workspaceId` INT NOT NULL, " +
        "`marketId` INT NOT NULL, " +
        "`name` VARCHAR(160) NOT NULL, " +
        "`shortName` VARCHAR(60) NULL, " +
        "`tagline` VARCHAR(300) NULL, " +
        "`summary` TEXT NULL, " +
        "`status` ENUM('draft','researched','verified') NOT NULL DEFAULT 'draft', " +
        "`asOf` DATE NULL, " +
        "`scores` JSON NULL, " +
        "`buyers` JSON NULL, " +
        "`targeting` JSON NULL, " +
        "`messaging` JSON NULL, " +
        "`facts` JSON NULL, " +
        "`openQuestions` JSON NULL, " +
        "`sources` JSON NULL, " +
        "`source` ENUM('manual','ai','downstream') NOT NULL DEFAULT 'manual', " +
        "`sourceRef` VARCHAR(300) NULL, " +
        "`revision` INT NOT NULL DEFAULT 1, " +
        "`createdByUserId` INT NULL, " +
        "`updatedByUserId` INT NULL, " +
        "`createdAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
        "`updatedAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
        "INDEX `ix_rs_ws_market` (`workspaceId`, `marketId`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
      "CREATE TABLE IF NOT EXISTS `research_revisions` (" +
        "`id` INT AUTO_INCREMENT PRIMARY KEY, " +
        "`workspaceId` INT NOT NULL, " +
        "`entityType` ENUM('market','sector') NOT NULL, " +
        "`entityId` INT NOT NULL, " +
        "`revision` INT NOT NULL, " +
        "`data` JSON NOT NULL, " +
        "`changed` JSON NULL, " +
        "`note` VARCHAR(200) NULL, " +
        "`savedByUserId` INT NULL, " +
        "`savedAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
        "INDEX `ix_rr_entity` (`workspaceId`, `entityType`, `entityId`, `revision`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
      "ALTER TABLE `personas` ADD COLUMN `sectorId` int NULL",
      "ALTER TABLE `personas` ADD COLUMN `cares` text NULL",
      "ALTER TABLE `personas` ADD COLUMN `pains` json NULL",
      "ALTER TABLE `personas` ADD COLUMN `objections` json NULL",
      "ALTER TABLE `personas` ADD COLUMN `angle` text NULL",
      "ALTER TABLE `personas` ADD COLUMN `source` enum('manual','ai','downstream') NOT NULL DEFAULT 'manual'",
      "ALTER TABLE `personas` ADD COLUMN `sourceRef` varchar(300) NULL",
      "CREATE INDEX `ix_personas_sector` ON `personas` (`workspaceId`, `sectorId`)",
    ],
  },

  // ── 0202: Research, phase 2 — AI research runs ──────────────────────────
  // Owner, 2026-10-14 ("start phase 2"): a run researches a market or sector
  // on the web with the workspace's own Anthropic key and writes a draft that
  // a person reviews. Admins choose the model and the runs per person per day.
  // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
  {
    name: "0202_research_jobs.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `research_jobs` (" +
        "`id` INT AUTO_INCREMENT PRIMARY KEY, " +
        "`workspaceId` INT NOT NULL, " +
        "`userId` INT NOT NULL, " +
        "`kind` ENUM('market','sector') NOT NULL, " +
        "`marketId` INT NULL, " +
        "`sectorId` INT NULL, " +
        "`subject` VARCHAR(160) NOT NULL, " +
        "`focus` TEXT NULL, " +
        "`status` ENUM('queued','running','done','failed','cancelled') NOT NULL DEFAULT 'queued', " +
        "`model` VARCHAR(64) NOT NULL, " +
        "`progress` JSON NULL, " +
        "`brief` MEDIUMTEXT NULL, " +
        "`sources` JSON NULL, " +
        "`draft` JSON NULL, " +
        "`dropped` JSON NULL, " +
        "`inputTokens` INT NOT NULL DEFAULT 0, " +
        "`outputTokens` INT NOT NULL DEFAULT 0, " +
        "`cacheWriteTokens` INT NOT NULL DEFAULT 0, " +
        "`cacheReadTokens` INT NOT NULL DEFAULT 0, " +
        "`searches` INT NOT NULL DEFAULT 0, " +
        "`fetches` INT NOT NULL DEFAULT 0, " +
        "`costUsd` DECIMAL(10,4) NOT NULL DEFAULT 0, " +
        "`error` VARCHAR(500) NULL, " +
        "`startedAt` TIMESTAMP NULL, " +
        "`finishedAt` TIMESTAMP NULL, " +
        "`outcome` ENUM('accepted','discarded') NULL, " +
        "`reviewedByUserId` INT NULL, " +
        "`reviewedAt` TIMESTAMP NULL, " +
        "`resultType` ENUM('market','sector') NULL, " +
        "`resultId` INT NULL, " +
        "`createdAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
        "`updatedAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
        "INDEX `ix_rj_ws_user` (`workspaceId`, `userId`, `createdAt`), " +
        "INDEX `ix_rj_ws` (`workspaceId`, `createdAt`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
      "ALTER TABLE `workspace_settings` ADD COLUMN `researchModel` varchar(64) NULL",
      "ALTER TABLE `workspace_settings` ADD COLUMN `researchDailyRuns` int NULL",
    ],
  },

  // ── 0203: Research, phase 3 — which research a campaign uses ─────────────
  // Owner, 2026-10-14 ("start phase 3"): every AI writer gets the research for
  // the prospect's market; a campaign names its sector and persona so its
  // writers do not have to guess from job titles.
  // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
  {
    name: "0203_campaign_research.sql",
    statements: [
      "ALTER TABLE `are_campaigns` ADD COLUMN `researchSectorId` int NULL",
      "ALTER TABLE `are_campaigns` ADD COLUMN `personaId` int NULL",
      "ALTER TABLE `prospect_intelligence` ADD COLUMN `copyHoldReason` varchar(500) NULL",
    ],
  },

  // ── 0204: Research, phase 4 — the ICP fallback ───────────────────────────
  // Owner, 2026-10-14 ("start phase 4"): when a campaign has no targeting of
  // its own, discovery can fall back to the learned ICP (as before), to the
  // researched sectors, or to both.
  // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
  {
    name: "0204_icp_fallback.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `icpFallback` varchar(16) NULL",
    ],
  },

  // ── 0205: Research, phase 5 — Downstream imports ─────────────────────────
  // Owner, 2026-10-14 ("start phase 5"): a Downstream v2 export imports into
  // the workspace it is linked to, as a market, sectors, personas and
  // accounts; refs make a re-import idempotent.
  // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
  {
    name: "0205_downstream_import.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `downstream_links` (" +
        "`id` INT AUTO_INCREMENT PRIMARY KEY, " +
        "`workspaceId` INT NOT NULL, " +
        "`sourceUrl` VARCHAR(500) NOT NULL, " +
        "`downstreamWorkspaceId` VARCHAR(120) NOT NULL, " +
        "`downstreamWorkspaceName` VARCHAR(200) NOT NULL, " +
        "`kind` VARCHAR(40) NULL, " +
        "`status` ENUM('active','paused') NOT NULL DEFAULT 'active', " +
        "`audience` VARCHAR(16) NULL, " +
        "`useSellerMessaging` BOOLEAN NOT NULL DEFAULT FALSE, " +
        "`settings` JSON NULL, " +
        "`marketId` INT NULL, " +
        "`lastImportAt` TIMESTAMP NULL, " +
        "`lastImportedByUserId` INT NULL, " +
        "`lastFileHash` VARCHAR(64) NULL, " +
        "`lastExportedAt` VARCHAR(40) NULL, " +
        "`createdAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
        "`updatedAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
        "INDEX `ix_dl_ws` (`workspaceId`, `downstreamWorkspaceId`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
      "CREATE TABLE IF NOT EXISTS `research_external_refs` (" +
        "`id` INT AUTO_INCREMENT PRIMARY KEY, " +
        "`workspaceId` INT NOT NULL, " +
        "`linkId` INT NOT NULL, " +
        "`ref` VARCHAR(300) NOT NULL, " +
        "`kind` ENUM('market','sector','persona','account') NOT NULL, " +
        "`velocityId` INT NOT NULL, " +
        "`revision` INT NULL, " +
        "`contentHash` VARCHAR(64) NOT NULL, " +
        "`writtenRevision` INT NULL, " +
        "`createdAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
        "`updatedAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
        "INDEX `ix_rer_link` (`workspaceId`, `linkId`, `kind`)" +
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
      "ALTER TABLE `research_markets` ADD COLUMN `extras` json NULL",
    ],
  },

  // ── 0206: Research, phase 6 — learning from results ──────────────────────
  // Which research each prospect's copy was written from (sector, persona,
  // pains, lead-with points, hook, opener, brief check), so the sector and
  // persona pages can show what gets replies.
  {
    name: "0206_research_results.sql",
    statements: [
      "ALTER TABLE `prospect_intelligence` ADD COLUMN `researchSectorId` int NULL",
      "ALTER TABLE `prospect_intelligence` ADD COLUMN `researchPersonaId` int NULL",
      "ALTER TABLE `prospect_intelligence` ADD COLUMN `researchUse` json NULL",
      "CREATE INDEX `ix_pi_rsector` ON `prospect_intelligence` (`workspaceId`, `researchSectorId`)",
      "CREATE INDEX `ix_pi_rpersona` ON `prospect_intelligence` (`workspaceId`, `researchPersonaId`)",
    ],
  },

  // ── 0207: Research runs can be removed from the Research page ────────────
  // Owner, 2026-10-15: "give me the ability to remove failed (any) searches".
  // A removed run is hidden, not deleted: what it cost stays recorded and it
  // still counts toward the person's runs for the day.
  {
    name: "0207_research_run_removed.sql",
    statements: [
      "ALTER TABLE `research_jobs` ADD COLUMN `removedAt` timestamp NULL",
      "ALTER TABLE `research_jobs` ADD COLUMN `removedByUserId` int NULL",
    ],
  },

  // ── 0208: Companies sourced by Research ─────────────────────────────────
  // Owner, 2026-10-16: companies the Research module imports or identifies
  // are marked as sourced by Research. The research sector a company belongs
  // to; the source itself is accounts.source_type ("research_downstream",
  // "research_campaign"). Existing Downstream imports are marked by the app
  // (services/research/accountSource), not here.
  {
    name: "0208_account_research_sector.sql",
    statements: [
      "ALTER TABLE `accounts` ADD COLUMN `research_sector_id` int NULL",
      "CREATE INDEX `ix_accounts_research_sector` ON `accounts` (`workspaceId`, `research_sector_id`)",
    ],
  },

  // ── 0209: Sessions that can be ended, and 2FA codes that work once ──────
  // Audit 2026-10-20 (Phase 0): logout, a password reset or a 2FA change left
  // every old session token valid for up to a year, and a TOTP code could be
  // replayed for its whole ~90 s window. session_version ends every session
  // of an account at once; revoked_sessions ends one (logout); mfa_last_step
  // remembers the last code's time-step.
  {
    name: "0209_session_revocation.sql",
    statements: [
      "ALTER TABLE `users` ADD COLUMN `session_version` int NOT NULL DEFAULT 0",
      "ALTER TABLE `users` ADD COLUMN `mfa_last_step` int NULL",
      "CREATE TABLE IF NOT EXISTS `revoked_sessions` (`jti` varchar(32) NOT NULL PRIMARY KEY, `userId` int NOT NULL, `expiresAt` timestamp NOT NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, INDEX `ix_rs_expires` (`expiresAt`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
    ],
  },

  // ── 0210: A draft is claimed before it is sent ───────────────────────────
  // Audit 2026-10-20 (Phase 1, O14/O16/O17): four paths sent drafts without
  // taking them first, so a second click or an overlapping tick sent twice,
  // and a failed auto-send sat in 'approved' for good. 'sending' is the claim,
  // 'failed' a send whose outcome is unknown; sendError says why. The index
  // serves the sequence engine's per-tick "is a draft still waiting?" read.
  {
    name: "0210_draft_send_claim.sql",
    statements: [
      "ALTER TABLE `email_drafts` MODIFY COLUMN `status` enum('pending_review','approved','rejected','sent','ai_pending_review','sending','failed') NOT NULL DEFAULT 'pending_review'",
      "ALTER TABLE `email_drafts` ADD COLUMN `sendError` varchar(500) NULL",
      "ALTER TABLE `email_drafts` ADD COLUMN `sendClaimedAt` timestamp NULL",
      "CREATE INDEX `ix_ed_enrollment` ON `email_drafts` (`enrollmentId`, `status`)",
    ],
  },

  // ── 0211: When a deal entered its stage, and when it was won or lost ────
  // Audit 2026-10-20 (Phase 2, R14/R16/R17): daysInStage never counted up and
  // nothing recorded when a deal closed, so quota and "won this month" read
  // updatedAt. Existing deals are backfilled once by the app
  // (services/dealDates.backfillDealDates), which needs the per-pipeline stage
  // flags to know which deals are won or lost.
  {
    name: "0211_opportunity_stage_dates.sql",
    statements: [
      "ALTER TABLE `opportunities` ADD COLUMN `stageEnteredAt` timestamp NULL",
      "ALTER TABLE `opportunities` ADD COLUMN `wonAt` timestamp NULL",
      "ALTER TABLE `opportunities` ADD COLUMN `lostAt` timestamp NULL",
      "CREATE INDEX `ix_opp_won_at` ON `opportunities` (`workspaceId`, `wonAt`)",
    ],
  },

  // ── 0212: Why a segment auto-enrol rule skipped people ─────────────────
  // Audit 2026-10-20 (Phase 2, P2): the hourly run skipped the guards normal
  // enrolment applies and said nothing about who it left out. It now screens
  // through sequences.screenEnrollmentCandidates and records the counts here.
  {
    name: "0212_segment_rule_run_summary.sql",
    statements: [
      "ALTER TABLE `segment_sequence_rules` ADD COLUMN `lastRunSummary` json NULL",
    ],
  },

  // ── 0213: Who set a person's review status ──────────────────────────────
  // Audit 2026-10-20 (Phase 2, P3): every discovery run rewrote
  // prospects.verificationStatus, so archived people came back and manual
  // verifications were downgraded. Existing rows have no setter recorded;
  // the run treats them conservatively (never touches rejected, never
  // downgrades verified).
  {
    name: "0213_prospect_verification_setter.sql",
    statements: [
      "ALTER TABLE `prospects` ADD COLUMN `verificationSetBy` varchar(16) NULL",
      "ALTER TABLE `prospects` ADD COLUMN `verificationSetByUserId` int NULL",
      "ALTER TABLE `prospects` ADD COLUMN `verificationSetAt` timestamp NULL",
    ],
  },

  // ── 0214: One wording for proposal extension events ─────────────────────
  // Audit 2026-10-20 (Phase 2, R23): requests were written as "Client
  // requested an extension" and declines as "Extension request declined",
  // which no reader matched. Old rows take the wording shared/
  // proposalExtension.ts writes now.
  {
    name: "0214_proposal_extension_subjects.sql",
    statements: [
      "UPDATE `activities` SET `subject` = 'Extension requested' WHERE `relatedType` = 'proposal' AND `subject` = 'Client requested an extension'",
      "UPDATE `activities` SET `subject` = 'Extension declined' WHERE `relatedType` = 'proposal' AND `subject` = 'Extension request declined'",
    ],
  },

  // ── 0215: What every paid call cost, per workspace per day ──────────────
  // Audit 2026-10-20 (Phase 3): AI calls outside a request, every streamed
  // reply, Reoon verifications and QuickEnrich hits were spent but never
  // counted, so no report could match a vendor's dashboard. spend_ledger is
  // one row per workspace, UTC day, vendor, meter, model, key source and
  // feature, incremented atomically (services/spend.ts). workspaceId 0 holds
  // calls no workspace could be found for.
  //
  // Shared deployment keys are opt-in per workspace (owner decision
  // 2026-10-27): the platform owner switches them on, and they start ON only
  // for Reoon in workspaces 2, 4 and 5, which verify through the shared Reoon
  // key today. All three have their own QuickEnrich key. The caps are NULL
  // (none) until the owner sets them from a week of this ledger.
  {
    name: "0215_spend_ledger.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `spend_ledger` (`id` int AUTO_INCREMENT PRIMARY KEY, `workspaceId` int NOT NULL, `day` varchar(10) NOT NULL, `vendor` varchar(24) NOT NULL, `meter` varchar(32) NOT NULL, `model` varchar(96) NOT NULL DEFAULT '', `keySource` varchar(12) NOT NULL, `feature` varchar(96) NOT NULL DEFAULT '', `quantity` bigint NOT NULL DEFAULT 0, `calls` int NOT NULL DEFAULT 0, `updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, UNIQUE KEY `ux_spend_row` (`workspaceId`, `day`, `vendor`, `meter`, `model`, `keySource`, `feature`), INDEX `ix_spend_day` (`day`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
      "ALTER TABLE `workspace_settings` ADD COLUMN `sharedReoonKey` boolean NOT NULL DEFAULT false",
      "ALTER TABLE `workspace_settings` ADD COLUMN `sharedQuickenrichKey` boolean NOT NULL DEFAULT false",
      "ALTER TABLE `workspace_settings` ADD COLUMN `sharedReoonDailyCap` int NULL",
      "ALTER TABLE `workspace_settings` ADD COLUMN `sharedQuickenrichDailyCap` int NULL",
      "UPDATE `workspace_settings` SET `sharedReoonKey` = true WHERE `workspaceId` IN (2, 4, 5) AND (`reoonApiKeyEnc` IS NULL OR `reoonApiKeyEnc` = '')",
    ],
  },

  // ── 0216: Background work that survives a restart, and one LinkedIn queue ─
  // Audit 2026-10-20 (Phase 3: A37, P11, P6, P7, P8, P90). bulk_jobs holds
  // the bulk AI actions and "Recompute all" that ran inside a request or in a
  // promise the request left behind (services/jobs/runner.ts drains it). The
  // LinkedIn job tables learn to wait: a lookup the account limits hold parks
  // the job, batch or day's check (hold_reason) for the queue to resume
  // (heartbeat_at tells a live worker from a dead one). Enrich jobs keep their
  // options so a resumed job runs the same way, and a review item keeps the
  // candidate profile its reviewer confirms.
  {
    name: "0216_bulk_jobs_and_linkedin_queue.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `bulk_jobs` (`id` int AUTO_INCREMENT PRIMARY KEY, `workspaceId` int NOT NULL, `userId` int NULL, `kind` varchar(48) NOT NULL, `status` varchar(16) NOT NULL DEFAULT 'queued', `total` int NOT NULL DEFAULT 0, `done` int NOT NULL DEFAULT 0, `failed` int NOT NULL DEFAULT 0, `resumeFrom` int NOT NULL DEFAULT 0, `payload` json NULL, `failures` json NULL, `message` varchar(500) NULL, `heartbeatAt` timestamp NULL, `startedAt` timestamp NULL, `finishedAt` timestamp NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, `updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, INDEX `ix_bj_status` (`status`, `id`), INDEX `ix_bj_ws_kind` (`workspaceId`, `kind`, `status`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
      "ALTER TABLE `linkedin_enrichment_jobs` ADD COLUMN `options` json NULL",
      "ALTER TABLE `linkedin_enrichment_jobs` ADD COLUMN `hold_reason` varchar(300) NULL",
      "ALTER TABLE `linkedin_enrichment_jobs` ADD COLUMN `heartbeat_at` timestamp NULL",
      "ALTER TABLE `linkedin_enrichment_job_items` ADD COLUMN `candidate_profile` json NULL",
      "ALTER TABLE `linkedin_enrichment_batches` ADD COLUMN `run_by_user_id` int NULL",
      "ALTER TABLE `linkedin_enrichment_batches` ADD COLUMN `hold_reason` varchar(300) NULL",
      "ALTER TABLE `linkedin_enrichment_batches` ADD COLUMN `heartbeat_at` timestamp NULL",
      "ALTER TABLE `linkedin_daily_check_jobs` ADD COLUMN `hold_reason` varchar(300) NULL",
    ],
  },

  // ── 0217: An engine log line that repeats is counted, not re-written ────
  // Audit 2026-10-20 (Phase 3, A24): every tick wrote the same lines for every
  // campaign ("Discovery skipped — queue full", "Dispatched … 0"), thousands a
  // day, so a real error scrolled out of the Logs tab within the hour. A line
  // identical to the last one its campaign's phase wrote now bumps that row
  // (repeatCount, lastSeenAt); logs older than 30 days are deleted daily.
  {
    name: "0217_engine_log_repeats.sql",
    statements: [
      "ALTER TABLE `are_engine_logs` ADD COLUMN `repeatCount` int NOT NULL DEFAULT 1",
      "ALTER TABLE `are_engine_logs` ADD COLUMN `lastSeenAt` timestamp NULL",
    ],
  },

  // Phase 4 (audit 2026-10-20, L9 and Calendar): two reads that went through
  // every row a workspace has, bodies and raw results included.
  //  - "Pulled today" for Apollo and QuickEnrich sums today's are_scrape_jobs
  //    rows for one source: 1.3-1.9 s on each Settings card, on the source
  //    strip, and in every discovery's cap check.
  //  - meetings.list finds the reply that booked each meeting by meetingId:
  //    0.9 s on Calendar and Meetings.
  {
    name: "0218_read_indexes.sql",
    statements: [
      "CREATE INDEX `ix_asj_ws_src_at` ON `are_scrape_jobs` (`workspaceId`, `sourceType`, `scrapedAt`)",
      "CREATE INDEX `ix_er_ws_meeting` ON `email_replies` (`workspaceId`, `meetingId`)",
    ],
  },

  // LeadOcean as a prospect source: an enum value the DB does not know fails at
  // the runtime INSERT, on the first campaign that ticks it.
  {
    name: "0219_leadocean_source.sql",
    statements: [
      "ALTER TABLE `are_scrape_jobs` MODIFY COLUMN `sourceType` enum('google_business','linkedin_company','linkedin_people','web_scrape','news','industry_events','apollo','internal','quickenrich','warmysender','leadocean') NOT NULL",
      "ALTER TABLE `prospect_queue` MODIFY COLUMN `sourceType` enum('internal_contact','internal_lead','google_business','linkedin_company','linkedin_people','web_scrape','news_event','industry_event','apollo','zoominfo','clay','ai_research','quickenrich','warmysender','leadocean') NOT NULL",
    ],
  },

  // Audit 2026-10-20, A7/A27/A28: a prospect whose enrichment or sequence
  // generation keeps failing was retried on every tick, holding the head of the
  // page; a failed enrichment was never retried and held its queue slot for
  // ever. Each now counts its failed attempts and waits before the next.
  {
    name: "0245_are_attempt_backoff.sql",
    statements: [
      "ALTER TABLE `prospect_queue` ADD COLUMN `enrichAttempts` int NOT NULL DEFAULT 0",
      "ALTER TABLE `prospect_queue` ADD COLUMN `enrichRetryAt` timestamp NULL",
      "ALTER TABLE `prospect_queue` ADD COLUMN `sequenceAttempts` int NOT NULL DEFAULT 0",
      "ALTER TABLE `prospect_queue` ADD COLUMN `sequenceRetryAt` timestamp NULL",
    ],
  },

  // Audit A59: a double click on Promote bought the same leads twice. A
  // promotion claims its rows first (a token, conditional on nobody holding
  // them), and lets go when it ends.
  {
    name: "0246_search_result_promote_claim.sql",
    statements: [
      "ALTER TABLE `prospect_search_results` ADD COLUMN `promoteClaim` varchar(64) NULL",
      "ALTER TABLE `prospect_search_results` ADD COLUMN `promoteClaimedAt` timestamp NULL",
    ],
  },

  // Audit A72: a hold leaked by a crashed run was released only once the row
  // had not been written for two hours, which a busy monthly or credits row
  // never reaches. The hold's own start time is kept instead.
  {
    name: "0247_ledger_held_at.sql",
    statements: [
      "ALTER TABLE `prospect_source_budget_ledger` ADD COLUMN `heldAt` timestamp NULL",
    ],
  },

  // ── 0280: When a lead was last scored (audit 2026-10-20, P12) ───────────
  // Scores only changed when a rep pressed Recompute. The hourly re-score
  // takes leads never scored (NULL) or not scored for a day, oldest first,
  // per workspace, which is what the index serves; the lead panel shows it.
  // Nullable with no default, so existing rows read "never" and the first
  // sweeps score them.
  {
    name: "0280_lead_scored_at.sql",
    statements: [
      "ALTER TABLE `leads` ADD COLUMN `scoredAt` timestamp NULL",
      "CREATE INDEX `ix_lead_scored` ON `leads` (`workspaceId`, `scoredAt`)",
    ],
  },

  // ── 0250: The ICP fields a person set by hand (audit 2026-10-20, A20) ───
  // The daily re-inference wrote a fresh version over every manual override.
  // The fields a person edited, and their values, are kept on each version
  // and applied again over the next inferred one. NULL: nothing edited.
  {
    name: "0250_icp_manual_overrides.sql",
    statements: [
      "ALTER TABLE `icp_profiles` ADD COLUMN `manualOverrides` json NULL",
    ],
  },

  // The help seed re-applied its articles and tours on every boot, reverting an
  // admin's edits and restoring what they deleted (audit G21). This records
  // what a person changed so the seed leaves it alone. New table, additive.
  {
    name: "0270_help_seed_overrides.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `help_seed_overrides` (`id` int AUTO_INCREMENT PRIMARY KEY, `workspaceId` int NOT NULL, `kind` varchar(16) NOT NULL, `seedKey` varchar(200) NOT NULL, `action` varchar(16) NOT NULL, `userId` int NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY `ux_hso_key` (`workspaceId`, `kind`, `seedKey`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
    ],
  },

  // Audit 2026-10-20, P61: a discovery run recorded only the people it
  // created, so a run that updated twenty and skipped five read "0 new" and
  // nothing else, and the companies it saved were nowhere on it.
  {
    name: "0290_discovery_run_counts.sql",
    statements: [
      "ALTER TABLE `discovery_runs` ADD COLUMN `prospectsUpdated` int NOT NULL DEFAULT 0",
      "ALTER TABLE `discovery_runs` ADD COLUMN `prospectsSkipped` int NOT NULL DEFAULT 0",
      "ALTER TABLE `discovery_runs` ADD COLUMN `accountsCreated` int NOT NULL DEFAULT 0",
    ],
  },

  // A deal whose close date has passed was alerted as "closing soon" (audit
  // 2026-10-20, R38). Appending an enum value is in place in MySQL: no copy,
  // and every stored value keeps its meaning.
  {
    name: "0300_pipeline_alert_past_close.sql",
    statements: [
      "ALTER TABLE `pipeline_alerts` MODIFY COLUMN `alertType` enum('no_activity','closing_soon_regression','amount_change','no_champion','past_close_date') NOT NULL",
    ],
  },

  // A rep's forecast category on a deal (audit 2026-10-20, R41): Commit was
  // "90% or more" and no stage defaults that high. Nullable with no default,
  // so every existing deal keeps being counted by its win %.
  {
    name: "0301_opportunity_forecast_category.sql",
    statements: [
      "ALTER TABLE `opportunities` ADD COLUMN `forecastCategory` varchar(16) NULL",
    ],
  },

  // One-time 2FA recovery codes (audit 2026-10-20, G15). New table, additive:
  // no account has codes until it sets up 2FA or asks for a set.
  {
    name: "0310_mfa_backup_codes.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `mfa_backup_codes` (`id` int AUTO_INCREMENT PRIMARY KEY, `userId` int NOT NULL, `codeHash` varchar(64) NOT NULL, `usedAt` timestamp NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY `ix_mbc_user` (`userId`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
    ],
  },

  // The session each sign-in started (audit 2026-10-20, F3), for the
  // active-sessions list and signing out one device. Nullable columns with no
  // default: every existing row is a sign-in from before, which lists nothing.
  {
    name: "0311_login_history_sessions.sql",
    statements: [
      "ALTER TABLE `login_history` ADD COLUMN `sessionJti` varchar(32) NULL",
      "ALTER TABLE `login_history` ADD COLUMN `sessionExpiresAt` timestamp NULL",
      "ALTER TABLE `login_history` ADD COLUMN `sessionVersion` int NULL",
      "CREATE INDEX `ix_lh_jti` ON `login_history` (`sessionJti`)",
    ],
  },

  // Email verification for self-registered accounts (audit 2026-10-20, F1).
  // Nullable columns, then an idempotent backfill: every account that exists
  // counts as verified (stamped with when it was created). The backfill skips
  // any row with a pending token, so running it again can never verify an
  // account that registered after this shipped and has not opened its link.
  {
    name: "0312_user_email_verification.sql",
    statements: [
      "ALTER TABLE `users` ADD COLUMN `email_verified_at` timestamp NULL",
      "ALTER TABLE `users` ADD COLUMN `email_verify_token_hash` varchar(64) NULL",
      "ALTER TABLE `users` ADD COLUMN `email_verify_expires_at` timestamp NULL",
      "CREATE INDEX `ix_users_email_verify` ON `users` (`email_verify_token_hash`)",
      "UPDATE `users` SET `email_verified_at` = `createdAt` WHERE `email_verified_at` IS NULL AND `email_verify_token_hash` IS NULL",
    ],
  },

  // Replies are matched by the sent email's full Message-ID (audit
  // 2026-10-20, F5). trackingToken is varchar(64), so a full RFC Message-ID
  // never matched and a reply fell back to the newest draft to that address.
  // Nullable columns, nothing backfilled: older sends keep matching the way
  // they did (email_log.messageId already holds the SMTP Message-ID).
  {
    name: "0340_send_message_ids.sql",
    statements: [
      "ALTER TABLE `email_drafts` ADD COLUMN `messageId` varchar(500) NULL",
      "CREATE INDEX `ix_ed_msgid` ON `email_drafts` (`workspaceId`, `messageId`)",
      "ALTER TABLE `email_log` ADD COLUMN `rfcMessageId` varchar(500) NULL",
      "CREATE INDEX `ix_elog_rfc` ON `email_log` (`workspaceId`, `rfcMessageId`)",
    ],
  },

  // Suppression by person, not only by address (audit 2026-10-20, F7). A
  // nullable People id on both lists, then filled where it can be told: the
  // linked contact's People row first, else the People row with that address
  // in the workspace (lowest id). Bounces stay address-only. Idempotent: only
  // rows still without a person are touched, and re-running finds none. This
  // can only stop more sends, never fewer.
  {
    name: "0341_suppression_person.sql",
    statements: [
      "ALTER TABLE `email_suppressions` ADD COLUMN `prospectId` int NULL",
      "CREATE INDEX `ix_sup_person` ON `email_suppressions` (`workspaceId`, `prospectId`)",
      "ALTER TABLE `are_suppression_list` ADD COLUMN `prospectId` int NULL",
      "CREATE INDEX `ix_asupp_person` ON `are_suppression_list` (`workspaceId`, `prospectId`)",
      "UPDATE `email_suppressions` s JOIN `contacts` c ON c.`id` = s.`contactId` AND c.`workspaceId` = s.`workspaceId` SET s.`prospectId` = c.`person_prospect_id` WHERE s.`prospectId` IS NULL AND s.`reason` <> 'bounce' AND c.`person_prospect_id` IS NOT NULL",
      "UPDATE `email_suppressions` s SET s.`prospectId` = (SELECT MIN(p.`id`) FROM `prospects` p WHERE p.`workspaceId` = s.`workspaceId` AND p.`email` = s.`email`) WHERE s.`prospectId` IS NULL AND s.`reason` <> 'bounce'",
      "UPDATE `are_suppression_list` a SET a.`prospectId` = (SELECT MIN(p.`id`) FROM `prospects` p WHERE p.`workspaceId` = a.`workspaceId` AND p.`email` = a.`email`) WHERE a.`prospectId` IS NULL AND a.`reason` <> 'bounce' AND a.`email` IS NOT NULL AND a.`email` <> ''",
    ],
  },

  // A person's own time zone (audit 2026-10-20, F18), read only by sequences
  // that send in each person's time zone, which is off unless set. Nullable,
  // nothing backfilled.
  {
    name: "0342_prospect_timezone.sql",
    statements: [
      "ALTER TABLE `prospects` ADD COLUMN `timezone` varchar(64) NULL",
    ],
  },

  // Signed visitor links (audit 2026-10-20, P5, P88, F40): a visit can name a
  // People row, says whether its id was one we signed, and a workspace can
  // list more of its own sites than the company website. Additive; existing
  // visits stay unsigned, which is what they were.
  {
    name: "0343_signed_visitor_links.sql",
    statements: [
      "ALTER TABLE `website_visits` ADD COLUMN `prospectId` int NULL",
      "ALTER TABLE `website_visits` ADD COLUMN `signed` boolean NOT NULL DEFAULT false",
      "CREATE INDEX `ix_wv_prospect` ON `website_visits` (`prospectId`)",
      "ALTER TABLE `workspace_settings` ADD COLUMN `trackedSiteDomains` varchar(1000) NULL",
    ],
  },

  // Audit 2026-10-20, P72 and F38. A discovery search runs as a background job
  // now: fanOutStartedAt is set once when a worker begins, so a job picked up
  // again after a restart never pays for the fan-out twice. Each raw find says
  // whether it was already in People when found, and a run can be kept
  // unsaved for review. All nullable or defaulted: existing runs read as before.
  {
    name: "0360_discovery_run_job.sql",
    statements: [
      "ALTER TABLE `discovery_runs` ADD COLUMN `fanOutStartedAt` timestamp NULL",
      "ALTER TABLE `discovery_runs` ADD COLUMN `heldForReview` boolean NOT NULL DEFAULT false",
      "ALTER TABLE `discovery_runs` ADD COLUMN `alreadyInPeople` int NOT NULL DEFAULT 0",
      "ALTER TABLE `raw_finds` ADD COLUMN `knownAs` varchar(16) NULL",
      "ALTER TABLE `raw_finds` ADD COLUMN `knownProspectId` int NULL",
    ],
  },

  // Audit 2026-10-20, F8: a research run carries the cost ceiling the person
  // confirmed when starting it. Nullable: runs already queued have none and
  // run as before.
  {
    name: "0361_research_run_ceiling.sql",
    statements: [
      "ALTER TABLE `research_jobs` ADD COLUMN `costCeilingUsd` decimal(10,4) NULL",
    ],
  },

  // Audit 2026-10-20, F43: capacity-aware routing. A rule may cap the open
  // leads a target owns before it passes them by. Nullable: every existing
  // rule keeps no limit.
  {
    name: "0362_routing_capacity.sql",
    statements: [
      "ALTER TABLE `lead_routing_rules` ADD COLUMN `capacityPerRep` int NULL",
    ],
  },

  // Audit 2026-10-20, P21 and F42: segments on People. Each segment records
  // the table it reads. Every existing segment was on CRM contacts; this moves
  // them to People with their rules unchanged (the People field map reads the
  // same field names; a rule People have no field for, "Is primary contact",
  // is kept and flagged, and such a segment enrols no one until edited).
  //
  // Moving a segment changes who its auto-enrol rule would enrol, so FIRST
  // every rule on a segment still on contacts is switched off and marked
  // "moved_to_people", for a person to turn on again after the dry run; THEN
  // the segments move. Both UPDATEs touch only rows still on contacts, so a
  // re-run after a partial failure finds nothing to do twice. Counts are
  // cleared, so a card says "not counted on People yet" rather than showing a
  // contacts number as People. New segments default to People.
  {
    name: "0363_segments_on_people.sql",
    statements: [
      "ALTER TABLE `audience_segments` ADD COLUMN `subject` varchar(16) NOT NULL DEFAULT 'contacts'",
      "ALTER TABLE `audience_segments` ADD COLUMN `movedToPeopleAt` timestamp NULL",
      "ALTER TABLE `segment_sequence_rules` ADD COLUMN `offReason` varchar(32) NULL",
      "UPDATE `segment_sequence_rules` SET `enabled` = 0, `offReason` = 'moved_to_people' WHERE `enabled` = 1 AND `segmentId` IN (SELECT `id` FROM `audience_segments` WHERE `subject` = 'contacts')",
      "UPDATE `audience_segments` SET `subject` = 'people', `movedToPeopleAt` = NOW(), `contactCount` = NULL, `lastEvaluatedAt` = NULL WHERE `subject` = 'contacts'",
      "ALTER TABLE `audience_segments` ALTER COLUMN `subject` SET DEFAULT 'people'",
    ],
  },

  // ── Batch ARES (audit 2026-10-20 final pass), migrations 0330–0339 ──

  // A75: a step edit writes only on the sequence version it read, and a paid
  // email lookup that came back empty is remembered. Additive: every existing
  // dossier starts at version 0, and the miss table starts empty.
  {
    name: "0330_sequence_version_and_lookup_misses.sql",
    statements: [
      "ALTER TABLE `prospect_intelligence` ADD COLUMN `sequenceVersion` int NOT NULL DEFAULT 0",
      "CREATE TABLE IF NOT EXISTS `vendor_lookup_misses` (`id` int AUTO_INCREMENT PRIMARY KEY, `workspaceId` int NOT NULL, `lookupKey` varchar(400) NOT NULL, `reason` varchar(64) NOT NULL, `missedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY `ux_vlm_key` (`workspaceId`, `lookupKey`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
    ],
  },
  // F19: who or what rejected each campaign prospect, as a kind beside the
  // free-text reason. Older rejected rows are backfilled from their reason
  // only where the text names exactly one writer (@shared/rejectionKind,
  // REJECTION_REASON_PATTERNS, in the same order); every other rejected row
  // is 'other'. Each UPDATE touches only rows still without a kind, so a
  // re-run finds nothing twice.
  {
    name: "0331_rejection_kind.sql",
    statements: [
      "ALTER TABLE `prospect_queue` ADD COLUMN `rejectionKind` varchar(24) NULL",
      "CREATE INDEX `ix_pq_rejkind` ON `prospect_queue` (`campaignId`, `rejectionKind`)",
      "UPDATE `prospect_queue` SET `rejectionKind` = 'dedupe' WHERE `sequenceStatus` = 'skipped' AND `rejectionKind` IS NULL AND `rejectionReason` LIKE 'Audit & fix: the same person as row %'",
      "UPDATE `prospect_queue` SET `rejectionKind` = 'unidentifiable' WHERE `sequenceStatus` = 'skipped' AND `rejectionKind` IS NULL AND `rejectionReason` LIKE 'Audit & fix: no name, email or LinkedIn profile%'",
      "UPDATE `prospect_queue` SET `rejectionKind` = 'person' WHERE `sequenceStatus` = 'skipped' AND `rejectionKind` IS NULL AND `rejectedByUserId` IS NOT NULL",
      "UPDATE `prospect_queue` SET `rejectionKind` = 'screen' WHERE `sequenceStatus` = 'skipped' AND `rejectionKind` IS NULL AND `rejectionReason` LIKE 'Auto-screened: ICP match %'",
      "UPDATE `prospect_queue` SET `rejectionKind` = 'suppression' WHERE `sequenceStatus` = 'skipped' AND `rejectionKind` IS NULL AND `rejectionReason` LIKE 'On suppression list%'",
      "UPDATE `prospect_queue` SET `rejectionKind` = 'dedupe' WHERE `sequenceStatus` = 'skipped' AND `rejectionKind` IS NULL AND `rejectionReason` LIKE 'Already in a sequence as prospect #%'",
      "UPDATE `prospect_queue` SET `rejectionKind` = 'no_email' WHERE `sequenceStatus` = 'skipped' AND `rejectionKind` IS NULL AND `rejectionReason` LIKE 'No verifiable email address found%'",
      "UPDATE `prospect_queue` SET `rejectionKind` = 'distress' WHERE `sequenceStatus` = 'skipped' AND `rejectionKind` IS NULL AND `rejectionReason` LIKE 'Downstream: the organization is in financial distress%'",
      "UPDATE `prospect_queue` SET `rejectionKind` = 'never_target' WHERE `sequenceStatus` = 'skipped' AND `rejectionKind` IS NULL AND `rejectionReason` LIKE 'Never-target word %'",
      "UPDATE `prospect_queue` SET `rejectionKind` = 'territory' WHERE `sequenceStatus` = 'skipped' AND `rejectionKind` IS NULL AND `rejectionReason` = 'Outside target geography'",
      "UPDATE `prospect_queue` SET `rejectionKind` = 'enrichment_failed' WHERE `sequenceStatus` = 'skipped' AND `rejectionKind` IS NULL AND `rejectionReason` LIKE 'Enrichment failed %'",
      "UPDATE `prospect_queue` SET `rejectionKind` = 'no_steps' WHERE `sequenceStatus` = 'skipped' AND `rejectionKind` IS NULL AND `rejectionReason` = 'Generated sequence has no usable steps'",
      "UPDATE `prospect_queue` SET `rejectionKind` = 'other' WHERE `sequenceStatus` = 'skipped' AND `rejectionKind` IS NULL",
    ],
  },

  // A56: a discovery run launched from a campaign's Scraper tab adds its saved
  // people to that campaign; the run records how many were added and how many
  // the campaign refused. Nullable: every other run is not a campaign launch.
  {
    name: "0332_discovery_run_campaign_add.sql",
    statements: [
      "ALTER TABLE `discovery_runs` ADD COLUMN `addedToCampaign` int NULL",
      "ALTER TABLE `discovery_runs` ADD COLUMN `notAddedToCampaign` int NULL",
    ],
  },

  // A34: each campaign prospect's identity keys, stored and indexed, so the
  // duplicate check reads only the rows sharing a key instead of the whole
  // queue. Every existing row starts at identityVersion 0 ("not keyed yet"),
  // which every lookup still reads; the keys are made in code (the one
  // definition, queueIdentityKeys), by the boot backfill and on read, never
  // here, so this is additive and safe on a live table.
  {
    name: "0333_queue_identity_columns.sql",
    statements: [
      "ALTER TABLE `prospect_queue` ADD COLUMN `identityEmail` varchar(320) NULL",
      "ALTER TABLE `prospect_queue` ADD COLUMN `identityLinkedin` varchar(255) NULL",
      "ALTER TABLE `prospect_queue` ADD COLUMN `identityNameOrg` varchar(400) NULL",
      "ALTER TABLE `prospect_queue` ADD COLUMN `identityVersion` int NOT NULL DEFAULT 0",
      "CREATE INDEX `ix_pq_id_email` ON `prospect_queue` (`workspaceId`, `identityEmail`)",
      "CREATE INDEX `ix_pq_id_li` ON `prospect_queue` (`workspaceId`, `identityLinkedin`)",
      "CREATE INDEX `ix_pq_id_nameorg` ON `prospect_queue` (`workspaceId`, `identityNameOrg`)",
      "CREATE INDEX `ix_pq_id_version` ON `prospect_queue` (`workspaceId`, `identityVersion`)",
    ],
  },

  // F13: a campaign step put back unsent for lack of sending capacity counts
  // its tries and waits before it is asked again. Defaulted and nullable:
  // every existing step reads as never put back.
  {
    name: "0334_execution_queue_attempts.sql",
    statements: [
      "ALTER TABLE `are_execution_queue` ADD COLUMN `attempts` int NOT NULL DEFAULT 0",
      "ALTER TABLE `are_execution_queue` ADD COLUMN `nextAttemptAt` timestamp NULL",
    ],
  },

  // The authenticator secret is stored encrypted (services/totpSecret.ts,
  // follow-up to the final pass, 2026-11-07): iv:tag:ciphertext in hex is
  // about 122 characters, so the column widens from 64. Widening a varchar
  // keeps every value; the boot pass in secretBackfill.ts encrypts the old
  // plaintext rows and checks each write read back whole.
  {
    name: "0350_totp_secret_encrypted.sql",
    statements: [
      "ALTER TABLE `users` MODIFY COLUMN `mfa_totp_secret` varchar(255) NULL",
    ],
  },

  // A booking's own reschedule-or-cancel page (audit 2026-10-20, F47). Nullable
  // and unset on every existing meeting: only new bookings get a token, and a
  // UNIQUE index allows any number of NULLs.
  {
    name: "0380_meeting_manage_token.sql",
    statements: [
      "ALTER TABLE `meetings` ADD COLUMN `manageToken` varchar(64) NULL",
      "CREATE UNIQUE INDEX `ux_meetings_manage_token` ON `meetings` (`manageToken`)",
    ],
  },

  // Form views, for a per-form conversion rate (audit 2026-10-20, F47). Starts
  // at 0 for every form: views were never counted before.
  {
    name: "0381_form_view_count.sql",
    statements: [
      "ALTER TABLE `forms` ADD COLUMN `viewCount` int NOT NULL DEFAULT 0",
    ],
  },

  // A daily cap on the other auto-task sources (audit 2026-10-20, L15). Two
  // additive columns: the cap, 25 as Task Autopilot's is, and the source on a
  // task, null on every existing one (only new auto tasks are counted).
  {
    name: "0321_auto_task_cap.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `autoTaskDailyCap` int NOT NULL DEFAULT 25",
      "ALTER TABLE `tasks` ADD COLUMN `autoSource` varchar(32) NULL",
      "CREATE INDEX `ix_tasks_ws_autosrc` ON `tasks` (`workspaceId`, `autoSource`, `createdAt`)",
    ],
  },

  // Errors the browser reports (audit 2026-10-20, F49): a new table, nothing
  // existing changes. Rows are scrubbed before they are written and kept 30
  // days (server/clientErrors.ts).
  {
    name: "0320_client_errors.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `client_errors` (" +
        "`id` int AUTO_INCREMENT NOT NULL, " +
        "`workspaceId` int NOT NULL, " +
        "`userId` int NOT NULL, " +
        "`kind` varchar(16) NOT NULL, " +
        "`message` varchar(500) NOT NULL, " +
        "`stack` text NULL, " +
        "`path` varchar(255) NULL, " +
        "`release` varchar(40) NULL, " +
        "`createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
        "PRIMARY KEY (`id`), " +
        "KEY `ix_ce_ws_created` (`workspaceId`, `createdAt`))",
    ],
  },

  // A scheduled report's last send, and how it went (audit 2026-10-20, F45):
  // only scheduleLastSentAt was kept, and only on success, so a schedule that
  // kept failing showed nothing. Additive, nullable, nothing backfilled; when a
  // report is due is unchanged (it still reads scheduleLastSentAt).
  {
    name: "0410_saved_report_send_outcome.sql",
    statements: [
      "ALTER TABLE `saved_reports` ADD COLUMN `scheduleLastAttemptAt` timestamp NULL",
      "ALTER TABLE `saved_reports` ADD COLUMN `scheduleLastResult` varchar(16) NULL",
      "ALTER TABLE `saved_reports` ADD COLUMN `scheduleLastError` varchar(500) NULL",
      "ALTER TABLE `saved_reports` ADD COLUMN `scheduleLastSentTo` int NULL",
    ],
  },

  // Audit 2026-10-20, U27: a QBR can be scheduled at a time, for a length.
  // Nullable: every existing QBR stays a day-only one, as it was scheduled.
  {
    name: "0370_qbr_time.sql",
    statements: [
      "ALTER TABLE `qbrs` ADD COLUMN `durationMinutes` int NULL",
    ],
  },

  // Audit 2026-10-20, F32 and R86: one import pipeline. The uploaded file is
  // kept here under a token for a day, so validation and commit read it
  // instead of the browser sending it again; the last validation's error rows
  // ride with it for the full error report. An import records where it went,
  // which preset read it and the companies it created, so "Undo this import"
  // can remove what that import made and nothing else. All additive and
  // nullable: existing imports read as before (and cannot be undone, having
  // recorded no companies).
  {
    name: "0371_import_files.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `import_files` (`id` int AUTO_INCREMENT PRIMARY KEY, `token` varchar(64) NOT NULL, `workspaceId` int NOT NULL, `userId` int NOT NULL, `filename` varchar(255) NOT NULL, `preset` varchar(32) NULL, `content` longtext NOT NULL, `byteSize` int NOT NULL DEFAULT 0, `rowCount` int NOT NULL DEFAULT 0, `lastErrorRows` json NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, `expiresAt` timestamp NOT NULL, UNIQUE KEY `ux_import_files_token` (`token`), KEY `ix_import_files_owner` (`workspaceId`, `userId`))",
      "ALTER TABLE `contact_imports` ADD COLUMN `destination` varchar(16) NULL",
      "ALTER TABLE `contact_imports` ADD COLUMN `preset` varchar(32) NULL",
      "ALTER TABLE `contact_imports` ADD COLUMN `createdAccountIds` json NULL",
      "ALTER TABLE `contact_imports` ADD COLUMN `undoneAt` timestamp NULL",
      "ALTER TABLE `contact_imports` ADD COLUMN `undoneByUserId` int NULL",
      "ALTER TABLE `contact_imports` ADD COLUMN `undoSummary` json NULL",
    ],
  },

  // ── Batch AREUI (audit 2026-10-20 final pass), migrations 0390–0399 ──
  // F15: a Revenue Engine campaign can be archived instead of deleted. Nullable
  // and unset on every existing campaign, so every one reads as not archived;
  // archiving pauses an active campaign, so it only ever sends less.
  {
    name: "0390_are_campaign_archived.sql",
    statements: [
      "ALTER TABLE `are_campaigns` ADD COLUMN `archivedAt` timestamp NULL",
    ],
  },
  // F15: when the campaign-finished notices were sent, so each is sent once
  // (and again only after the campaign has started working again). Nullable,
  // nothing backfilled: a campaign already finished gets its notice on its
  // next tick, once.
  {
    name: "0391_are_campaign_finished_notices.sql",
    statements: [
      "ALTER TABLE `are_campaigns` ADD COLUMN `targetReachedNoticeAt` timestamp NULL",
      "ALTER TABLE `are_campaigns` ADD COLUMN `sequencesEndedNoticeAt` timestamp NULL",
    ],
  },

  // Audit 2026-10-20, U25: pipeline alerts as a work queue — snooze until a
  // date, and say why an alert left the queue (an alert resolved by new
  // activity on its deal is held like a snooze). Additive and nullable:
  // every existing alert reads as live and not snoozed, as it was.
  {
    name: "0400_pipeline_alert_snooze.sql",
    statements: [
      "ALTER TABLE `pipeline_alerts` ADD COLUMN `snoozedUntil` timestamp NULL",
      "ALTER TABLE `pipeline_alerts` ADD COLUMN `snoozedByUserId` int NULL",
      "ALTER TABLE `pipeline_alerts` ADD COLUMN `resolvedReason` varchar(16) NULL",
    ],
  },

  // Audit 2026-10-20, F48: a portal acceptance's e-signature record (signer
  // name, email and address; acceptedAt is its time) and portal views (first,
  // last, count — nothing about the viewer). Additive: existing proposals
  // read as unsigned and never viewed, which is what is known about them.
  {
    name: "0401_proposal_signature_views.sql",
    statements: [
      "ALTER TABLE `proposals` ADD COLUMN `acceptedSignerName` varchar(200) NULL",
      "ALTER TABLE `proposals` ADD COLUMN `acceptedSignerEmail` varchar(320) NULL",
      "ALTER TABLE `proposals` ADD COLUMN `acceptedIp` varchar(64) NULL",
      "ALTER TABLE `proposals` ADD COLUMN `portalFirstViewedAt` timestamp NULL",
      "ALTER TABLE `proposals` ADD COLUMN `portalLastViewedAt` timestamp NULL",
      "ALTER TABLE `proposals` ADD COLUMN `portalViewCount` int NOT NULL DEFAULT 0",
    ],
  },

  // Audit 2026-10-20, F36: "Record churn" keeps the day and the reason on the
  // customer. Nullable: no existing customer gains a churn it did not have.
  {
    name: "0402_customer_churn_record.sql",
    statements: [
      "ALTER TABLE `customers` ADD COLUMN `churnedAt` timestamp NULL",
      "ALTER TABLE `customers` ADD COLUMN `churnReason` varchar(200) NULL",
    ],
  },

  // Audit 2026-10-20, F29 and R41: a fiscal calendar and a workspace currency.
  // The defaults are January and USD — calendar quarters and dollars, what
  // every workspace showed before — so nothing moves until an admin chooses.
  // And a deal's forecast-category history: who set it, when, from what, and
  // whether it was a manager overriding the deal's owner. New table, additive.
  {
    name: "0403_fiscal_calendar_currency_forecast_history.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `fiscalYearStartMonth` int NOT NULL DEFAULT 1",
      "ALTER TABLE `workspace_settings` ADD COLUMN `currency` varchar(3) NOT NULL DEFAULT 'USD'",
      "CREATE TABLE IF NOT EXISTS `opportunity_forecast_changes` (`id` int AUTO_INCREMENT PRIMARY KEY, `workspaceId` int NOT NULL, `opportunityId` int NOT NULL, `fromCategory` varchar(16) NULL, `toCategory` varchar(16) NULL, `changedByUserId` int NULL, `ownerUserId` int NULL, `isOverride` boolean NOT NULL DEFAULT false, `note` varchar(500) NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY `ix_ofc_opp` (`workspaceId`, `opportunityId`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
    ],
  },

  // Audit 2026-10-20, F34 and F36: quotes fold into proposals as their
  // pricing section, with versions. Additive columns only; every existing
  // quote reads as version 1, current, not yet attached. The attaching (each
  // quote to its deal's newest proposal, or a new draft proposal for a deal
  // with none) is services/quoteFold, run at boot: idempotent, it touches
  // only quotes not attached yet.
  {
    name: "0404_quotes_in_proposals.sql",
    statements: [
      "ALTER TABLE `quotes` ADD COLUMN `proposalId` int NULL",
      "ALTER TABLE `quotes` ADD COLUMN `version` int NOT NULL DEFAULT 1",
      "ALTER TABLE `quotes` ADD COLUMN `supersededAt` timestamp NULL",
      "CREATE INDEX `ix_quote_proposal` ON `quotes` (`workspaceId`, `proposalId`)",
    ],
  },

  // Audit 2026-10-20, U33 (batch CONB, 2026-11-08): "Set as home" follows the
  // person, not the browser. Which view of the one home page Velocity opens
  // on: "today" (what needs you) or "pipeline" (the dashboard numbers).
  // Nullable: NULL is "never chose", which opens the dashboard as before; a
  // choice kept in a browser is carried over by that browser once.
  {
    name: "0430_user_home_view.sql",
    statements: [
      "ALTER TABLE `users` ADD COLUMN `home_view` varchar(16) NULL",
    ],
  },


  // ── 0440: Keys one workspace lends another (owner ask 2026-11-13) ────────
  // "Give admins the ability to share API keys and tokens with other Spaces."
  // A live link, not a copy: the row names the lender, the borrower and which
  // key; the key stays in the lender's settings and is read from there. One
  // lender per key per borrower (the unique index). New table, additive.
  {
    name: "0440_workspace_key_shares.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `workspace_key_shares` (`id` int AUTO_INCREMENT PRIMARY KEY, `ownerWorkspaceId` int NOT NULL, `targetWorkspaceId` int NOT NULL, `keyKind` varchar(32) NOT NULL, `createdByUserId` int NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY `uq_wks_target_kind` (`targetWorkspaceId`, `keyKind`), KEY `ix_wks_owner` (`ownerWorkspaceId`))",
    ],
  },

  // ── 0441: AI model tiers (owner ask 2026-11-16) ──────────────────────────
  // "Can she use a low cost model … pick based on the level of complexity?"
  // A workspace had one model for every AI call. Now three tiers (fast,
  // standard, deep), each a provider and model its admin picks, and a tier per
  // kind of work (shared/aiTiers.ts). Both columns NULL = nothing set, and
  // every call uses the default provider and model exactly as before.
  // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
  {
    name: "0441_ai_model_tiers.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `aiTierModels` json NULL",
      "ALTER TABLE `workspace_settings` ADD COLUMN `aiTaskTiers` json NULL",
    ],
  },

  // ── 0442: Elsie Assist (owner ask 2026-11-16) ────────────────────────────
  // "A pane … where she can be advising, recommending … as the user is
  // navigating." Each user's own settings for it (open or closed, kinds
  // muted) in a new table, so nothing that reads `users` depends on this
  // migration; and the workspace's daily number of model passes for the pane
  // (NULL = the default in code). Both additive.
  // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
  {
    name: "0442_elsie_assist.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `elsie_assist_prefs` (`userId` int NOT NULL PRIMARY KEY, `prefs` json NULL, `updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)",
      "ALTER TABLE `workspace_settings` ADD COLUMN `elsieAssistDailyCap` int NULL",
    ],
  },

  // ── 0443: DeepSeek, a fourth AI provider (owner ask 2026-11-16) ──────────
  // "Have her use a low cost model such as Haiku, Sonnet, Deepseek v4 flash."
  // The tiers (0441) could only name Anthropic, OpenAI or Gemini. A workspace
  // can now enter a DeepSeek key and a model beside the other three. Both
  // NULL = no DeepSeek, which is every workspace until an admin adds a key.
  // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
  {
    name: "0443_deepseek_provider.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `deepseekApiKeyEnc` text NULL",
      "ALTER TABLE `workspace_settings` ADD COLUMN `deepseekModel` varchar(128) NULL",
    ],
  },

  // ── 0444: Monthly prospect-data allowance by membership plan (owner, 2026-11-25) ──
  // A workspace's membership plan (trial, member, contributor, steward,
  // founder) sets how many records a month it may take from the platform's
  // prospect databases; its own keys never count (shared/prospectAllowance.ts).
  // NULL = no plan = nothing counted or held back, which is every workspace
  // until the platform owner sets one. Usage is one row per workspace per UTC
  // month, so a new month needs no reset job. Both additive.
  // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
  {
    name: "0444_prospect_allowance.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `membershipPlan` varchar(20) NULL",
      "CREATE TABLE IF NOT EXISTS `prospect_allowance_usage` (`id` int AUTO_INCREMENT PRIMARY KEY, `workspaceId` int NOT NULL, `period` char(7) NOT NULL, `used` int NOT NULL DEFAULT 0, `updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, UNIQUE KEY `ux_prospect_allowance_period` (`workspaceId`, `period`))",
    ],
  },

  // ── 0445: One shared prospect pool, one source per plan workspace, each person once (owner, 2026-11-25) ──
  // The platform owner names a pool workspace whose prospect-source keys every
  // workspace may use (platform_settings, prospect_pool_sources), each pool
  // source with a monthly platform ceiling (prospect_pool_usage). A workspace
  // on a plan finds people through one chosen source (prospectSource; NULL =
  // the default), counts each person once, ever (prospect_allowance_people),
  // and has a daily cap per source for shared use (prospect_allowance_daily).
  // All additive; nothing changes until the owner names a pool.
  // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
  {
    name: "0445_prospect_pool.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `prospectSource` varchar(32) NULL",
      "CREATE TABLE IF NOT EXISTS `prospect_allowance_people` (`id` int AUTO_INCREMENT PRIMARY KEY, `workspaceId` int NOT NULL, `personKey` varchar(191) NOT NULL, `period` char(7) NOT NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY `ux_prospect_allowance_person` (`workspaceId`, `personKey`))",
      "CREATE TABLE IF NOT EXISTS `prospect_allowance_daily` (`id` int AUTO_INCREMENT PRIMARY KEY, `workspaceId` int NOT NULL, `source` varchar(32) NOT NULL, `day` char(10) NOT NULL, `used` int NOT NULL DEFAULT 0, `updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, UNIQUE KEY `ux_prospect_allowance_daily` (`workspaceId`, `source`, `day`))",
      "CREATE TABLE IF NOT EXISTS `platform_settings` (`settingKey` varchar(64) NOT NULL PRIMARY KEY, `value` json NULL, `updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)",
      "CREATE TABLE IF NOT EXISTS `prospect_pool_sources` (`slug` varchar(32) NOT NULL PRIMARY KEY, `shared` boolean NOT NULL DEFAULT false, `monthlyCeiling` int NULL, `sourceNumber` int NULL, `description` varchar(255) NULL, `updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)",
      "CREATE TABLE IF NOT EXISTS `prospect_pool_usage` (`id` int AUTO_INCREMENT PRIMARY KEY, `slug` varchar(32) NOT NULL, `period` char(7) NOT NULL, `used` int NOT NULL DEFAULT 0, `updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, UNIQUE KEY `ux_prospect_pool_usage` (`slug`, `period`))",
    ],
  },
  // 0446 — the A-Leads and CluGTM prospect sources (owner go-ahead
  // 2026-11-25). The scrape job and queue row record their source in two
  // existing ENUM columns, so each new vendor needs its value there (the
  // 0219 LeadOcean precedent): without it the engine's insert fails in strict
  // MySQL. Additive: the existing values are kept, in order.
  {
    name: "0446_aleads_clugtm_sources.sql",
    statements: [
      "ALTER TABLE `are_scrape_jobs` MODIFY COLUMN `sourceType` enum('google_business','linkedin_company','linkedin_people','web_scrape','news','industry_events','apollo','internal','quickenrich','warmysender','leadocean','aleads','clugtm') NOT NULL",
      "ALTER TABLE `prospect_queue` MODIFY COLUMN `sourceType` enum('internal_contact','internal_lead','google_business','linkedin_company','linkedin_people','web_scrape','news_event','industry_event','apollo','zoominfo','clay','ai_research','quickenrich','warmysender','leadocean','aleads','clugtm') NOT NULL",
    ],
  },

  // Sign-up from the website and from the app (owner, 2026-11-26). One row per
  // membership: which workspace it made, and whether it is still paid up. The
  // unique key is what makes a sign-up sent twice find its workspace. Additive.
  // 0445 and 0446 are taken by two branches still open (the prospect pool and
  // the CluGTM and A-Leads sources), so this is 0447.
  {
    name: "0447_membership_links.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `membership_links` (`id` int AUTO_INCREMENT PRIMARY KEY, `source` varchar(40) NOT NULL, `externalId` varchar(120) NOT NULL, `workspaceId` int NOT NULL, `userId` int NOT NULL, `email` varchar(320) NOT NULL, `status` varchar(16) NOT NULL DEFAULT 'active', `endedAt` timestamp NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, `updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, UNIQUE KEY `ux_membership_link_external` (`source`, `externalId`), KEY `ix_membership_link_ws` (`workspaceId`))",
    ],
  },

  // ── 0448: OpenRouter, a fifth AI provider (owner decisions 2026-11-27) ───
  // One key for many vendors' models. A workspace can enter its own key and
  // pick a model from OpenRouter's list; without one it uses the platform's
  // shared key (OPENROUTER_API_KEY). Both NULL = no key of its own, and a
  // NULL model = the newest Claude Sonnet in OpenRouter's live list. The
  // platform default provider needs no column: it is a platform_settings row
  // (0445's table), absent until the platform owner sets it.
  // Plain ADD COLUMN — IF NOT EXISTS not supported on MySQL < 8.0.3. errno 1060 is tolerated.
  {
    name: "0448_openrouter_provider.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `openrouterApiKeyEnc` text NULL",
      "ALTER TABLE `workspace_settings` ADD COLUMN `openrouterModel` varchar(128) NULL",
    ],
  },
  // ── 0449: proposal library and the proposal's brief ──────────────────────
  // Proposals step 1 (owner, 2026-12-08: model MissionForge's proposal
  // generation). The library holds case studies, services, team bios and the
  // workspace's standing instructions for the drafter; a proposal gains its
  // win themes and its own instructions. Plain ADD COLUMN (errno 1060 tolerated).
  {
    name: "0449_proposal_library.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `proposal_library` (" +
        "`id` int NOT NULL AUTO_INCREMENT PRIMARY KEY," +
        "`workspaceId` int NOT NULL," +
        "`kind` varchar(24) NOT NULL," +
        "`title` varchar(255) NOT NULL," +
        "`subtitle` varchar(255) NULL," +
        "`body` text NULL," +
        "`outcome` text NULL," +
        "`tags` varchar(500) NULL," +
        "`sortOrder` int NOT NULL DEFAULT 0," +
        "`createdBy` int NULL," +
        "`createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP," +
        "`updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP" +
        ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
      "CREATE INDEX `ix_plib_ws_kind` ON `proposal_library` (`workspaceId`, `kind`)",
      "ALTER TABLE `proposals` ADD COLUMN `winThemes` text NULL",
      "ALTER TABLE `proposals` ADD COLUMN `aiInstructions` text NULL",
    ],
  },
  // ── 0450: proposal templates, a proposal's own sections, "our_team" ──────
  // Proposals step 1, PR B. A template is a named list of sections; a
  // proposal copies one into sectionPlan (NULL = the default eight). The
  // milestone owner "lsi_media" was one tenant's name for "the proposing
  // company": widen the enum, move the rows, then drop the old value.
  {
    name: "0450_proposal_templates.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `proposal_templates` (" +
        "`id` int NOT NULL AUTO_INCREMENT PRIMARY KEY," +
        "`workspaceId` int NOT NULL," +
        "`name` varchar(160) NOT NULL," +
        "`description` text NULL," +
        "`sections` json NOT NULL," +
        "`createdBy` int NULL," +
        "`createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP," +
        "`updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP" +
        ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
      "CREATE INDEX `ix_ptpl_ws` ON `proposal_templates` (`workspaceId`)",
      "ALTER TABLE `proposals` ADD COLUMN `templateId` int NULL",
      "ALTER TABLE `proposals` ADD COLUMN `sectionPlan` json NULL",
      "ALTER TABLE `proposal_milestones` MODIFY COLUMN `owner` enum('lsi_media','our_team','client','both') NOT NULL DEFAULT 'our_team'",
      "UPDATE `proposal_milestones` SET `owner` = 'our_team' WHERE `owner` = 'lsi_media'",
      "ALTER TABLE `proposal_milestones` MODIFY COLUMN `owner` enum('our_team','client','both') NOT NULL DEFAULT 'our_team'",
    ],
  },
  // ── 0451: a proposal's client brief, requirement check and build run ─────
  // Proposals step 2 (MissionForge review P3-P4). Plain ADD COLUMN (errno
  // 1060 tolerated).
  {
    name: "0451_proposal_brief_build.sql",
    statements: [
      "ALTER TABLE `proposals` ADD COLUMN `briefText` mediumtext NULL",
      "ALTER TABLE `proposals` ADD COLUMN `requirementCheck` json NULL",
      "ALTER TABLE `proposals` ADD COLUMN `buildState` json NULL",
    ],
  },
  // ── 0452: introductions ──────────────────────────────────────────────────
  // MissionForge review I1-I3 (step 3). CREATE TABLE IF NOT EXISTS; the
  // indexes tolerate errno 1061.
  {
    name: "0452_introductions.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `introductions` (`id` int AUTO_INCREMENT NOT NULL, `workspaceId` int NOT NULL, `introducerName` varchar(200), `introducerEmail` varchar(320), `introducerContactId` int, `introducedName` varchar(200), `introducedEmail` varchar(320), `introducedTitle` varchar(200), `introducedCompany` varchar(200), `introducedContactId` int, `accountId` int, `opportunityId` int, `emailReplyId` int, `subject` varchar(500), `summary` text, `source` varchar(16) NOT NULL DEFAULT 'inbox', `status` varchar(16) NOT NULL DEFAULT 'suggested', `introducedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, `repliedAt` timestamp NULL, `createdBy` int, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, `updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, PRIMARY KEY (`id`))",
      "CREATE INDEX `ix_intro_ws_status` ON `introductions` (`workspaceId`, `status`)",
      "CREATE INDEX `ix_intro_ws_email` ON `introductions` (`workspaceId`, `introducedEmail`)",
    ],
  },
  // ── 0453: follow-up drafts ───────────────────────────────────────────────
  // MissionForge review E3 (step 4): the Follow-up Autopilot dial, and the
  // keys that make each follow-up draft written once. The unique index is
  // what stops a second run or worker drafting the same follow-up twice.
  {
    name: "0453_follow_up_drafts.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `followUpAutopilotMode` enum('off','approval','auto') NOT NULL DEFAULT 'off'",
      "ALTER TABLE `workspace_settings` ADD COLUMN `followUpAutopilotLastRunAt` timestamp NULL",
      "CREATE TABLE IF NOT EXISTS `follow_up_drafts` (`id` int AUTO_INCREMENT NOT NULL, `workspaceId` int NOT NULL, `key` varchar(160) NOT NULL, `kind` varchar(16) NOT NULL, `draftId` int NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (`id`))",
      "CREATE UNIQUE INDEX `uq_follow_up_key` ON `follow_up_drafts` (`workspaceId`, `key`)",
    ],
  },
  // ── 0454: stage suggestions and meeting minutes ──────────────────────────
  // MissionForge review E4 and section 4 (step 5): a stage move suggested
  // from a client's email, waiting for a decision; and a meeting's
  // transcript and the minutes someone ticked and saved.
  {
    name: "0454_stage_suggestions_minutes.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `stage_suggestions` (`id` int AUTO_INCREMENT NOT NULL, `workspaceId` int NOT NULL, `opportunityId` int NOT NULL, `fromStage` varchar(60) NOT NULL, `toStage` varchar(60) NOT NULL, `signal` varchar(16) NOT NULL DEFAULT 'other', `quote` varchar(500), `reason` varchar(300), `source` varchar(16) NOT NULL DEFAULT 'email', `emailReplyId` int, `status` varchar(16) NOT NULL DEFAULT 'suggested', `decidedBy` int, `decidedAt` timestamp NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (`id`))",
      "CREATE INDEX `ix_stage_sugg_deal` ON `stage_suggestions` (`workspaceId`, `opportunityId`, `status`)",
      "CREATE INDEX `ix_stage_sugg_reply` ON `stage_suggestions` (`workspaceId`, `emailReplyId`)",
      "ALTER TABLE `meetings` ADD COLUMN `transcript` mediumtext NULL",
      "ALTER TABLE `meetings` ADD COLUMN `minutes` json NULL",
      "ALTER TABLE `workspace_settings` ADD COLUMN `stageMoveAutopilotMode` enum('off','approval','auto') NOT NULL DEFAULT 'off'",
    ],
  },
  // ── 0455: proposal reviews and win/loss ──────────────────────────────────
  // MissionForge review P5 and P6 (step 6): the last review by each buyer
  // (economic, technical, procurement), and why a proposal was won or lost.
  {
    name: "0455_proposal_review_outcome.sql",
    statements: [
      "ALTER TABLE `proposals` ADD COLUMN `reviews` json NULL",
      "ALTER TABLE `proposals` ADD COLUMN `outcomeReason` varchar(24) NULL",
      "ALTER TABLE `proposals` ADD COLUMN `outcomeNote` text NULL",
    ],
  },
  // ── 0456: agreements ─────────────────────────────────────────────────────
  // MissionForge review section 4 (step 6): NDA and contract records on a
  // company or deal, a light e-sign link, and reminders to the owner.
  {
    name: "0456_agreements.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `agreements` (`id` int AUTO_INCREMENT NOT NULL, `workspaceId` int NOT NULL, `accountId` int NULL, `opportunityId` int NULL, `kind` varchar(16) NOT NULL DEFAULT 'nda', `title` varchar(200) NOT NULL, `status` varchar(16) NOT NULL DEFAULT 'draft', `body` mediumtext NULL, `documentUrl` varchar(1000) NULL, `signerName` varchar(200) NULL, `signerEmail` varchar(320) NULL, `shareToken` varchar(64) NULL, `sentAt` timestamp NULL, `signedAt` timestamp NULL, `signedName` varchar(200) NULL, `signedEmail` varchar(320) NULL, `signedIp` varchar(64) NULL, `startDate` timestamp NULL, `endDate` timestamp NULL, `remindedUnsignedAt` timestamp NULL, `remindedExpiryAt` timestamp NULL, `ownerUserId` int NULL, `createdBy` int NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, `updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, PRIMARY KEY (`id`))",
      "CREATE UNIQUE INDEX `uq_agreement_token` ON `agreements` (`shareToken`)",
      "CREATE INDEX `ix_agreement_account` ON `agreements` (`workspaceId`, `accountId`)",
      "CREATE INDEX `ix_agreement_deal` ON `agreements` (`workspaceId`, `opportunityId`)",
      "CREATE INDEX `ix_agreement_status` ON `agreements` (`status`, `workspaceId`)",
    ],
  },
  // ── 0457: account plans ──────────────────────────────────────────────────
  // MissionForge review section 4 (step 6): one plan per company, generated
  // from the records and edited by the team (services/accountPlans.ts).
  {
    name: "0457_account_plans.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `account_plans` (`id` int AUTO_INCREMENT NOT NULL, `workspaceId` int NOT NULL, `accountId` int NOT NULL, `content` json NOT NULL, `generatedAt` timestamp NULL, `updatedBy` int NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, `updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, PRIMARY KEY (`id`))",
      "CREATE UNIQUE INDEX `uq_account_plan` ON `account_plans` (`workspaceId`, `accountId`)",
    ],
  },
  // ── 0458: deal qualification ─────────────────────────────────────────────
  // MissionForge review section 5 (step 6): a deal's scorecard answers
  // (shared/qualification.ts) and the 0-100 worked out from them.
  {
    name: "0458_deal_qualifications.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `deal_qualifications` (`id` int AUTO_INCREMENT NOT NULL, `workspaceId` int NOT NULL, `opportunityId` int NOT NULL, `scores` json NOT NULL, `notes` json NULL, `score` int NULL, `updatedBy` int NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, `updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, PRIMARY KEY (`id`))",
      "CREATE UNIQUE INDEX `uq_deal_qualification` ON `deal_qualifications` (`workspaceId`, `opportunityId`)",
    ],
  },
  // ── 0459: the Monday brief ───────────────────────────────────────────────
  // MissionForge review section 5 (step 6): whether the brief is drafted to
  // the owner each Monday (off by default; it is never sent by itself), and
  // when it last was, so one run claims each week once.
  {
    name: "0459_monday_brief.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `mondayBriefMode` enum('off','draft') NOT NULL DEFAULT 'off'",
      "ALTER TABLE `workspace_settings` ADD COLUMN `mondayBriefLastAt` timestamp NULL",
    ],
  },
  // ── 0460: Claude connector tokens ────────────────────────────────────────
  // MissionForge review section 5 (step 6): a person's tokens for the
  // read-only MCP connector at /api/mcp. Only the SHA-256 of a token is kept,
  // with its last four characters to name it.
  {
    name: "0460_mcp_tokens.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `mcp_tokens` (`id` int AUTO_INCREMENT NOT NULL, `workspaceId` int NOT NULL, `userId` int NOT NULL, `name` varchar(80) NOT NULL, `tokenHash` varchar(64) NOT NULL, `tokenHint` varchar(8) NOT NULL, `lastUsedAt` timestamp NULL, `revokedAt` timestamp NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (`id`))",
      "CREATE UNIQUE INDEX `uq_mcp_token_hash` ON `mcp_tokens` (`tokenHash`)",
      "CREATE INDEX `ix_mcp_token_owner` ON `mcp_tokens` (`workspaceId`, `userId`)",
    ],
  },
  // ── 0461: OAuth sign-in for the Claude connector ─────────────────────────
  // Registered apps (public clients, no secrets), one-time authorization
  // codes, and the grants they turn into. Codes and tokens are kept only as
  // SHA-256 hashes.
  {
    name: "0461_mcp_oauth.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `oauth_clients` (`id` int AUTO_INCREMENT NOT NULL, `clientId` varchar(64) NOT NULL, `name` varchar(100) NOT NULL, `redirectUris` json NOT NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (`id`))",
      "CREATE UNIQUE INDEX `uq_oauth_client_id` ON `oauth_clients` (`clientId`)",
      "CREATE TABLE IF NOT EXISTS `oauth_codes` (`id` int AUTO_INCREMENT NOT NULL, `codeHash` varchar(64) NOT NULL, `clientId` varchar(64) NOT NULL, `workspaceId` int NOT NULL, `userId` int NOT NULL, `redirectUri` varchar(500) NOT NULL, `codeChallenge` varchar(128) NOT NULL, `expiresAt` timestamp NOT NULL, `usedAt` timestamp NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (`id`))",
      "CREATE UNIQUE INDEX `uq_oauth_code_hash` ON `oauth_codes` (`codeHash`)",
      "CREATE TABLE IF NOT EXISTS `oauth_grants` (`id` int AUTO_INCREMENT NOT NULL, `workspaceId` int NOT NULL, `userId` int NOT NULL, `clientId` varchar(64) NOT NULL, `codeId` int NULL, `accessHash` varchar(64) NOT NULL, `accessExpiresAt` timestamp NOT NULL, `refreshHash` varchar(64) NOT NULL, `refreshExpiresAt` timestamp NOT NULL, `lastUsedAt` timestamp NULL, `revokedAt` timestamp NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (`id`))",
      "CREATE UNIQUE INDEX `uq_oauth_access_hash` ON `oauth_grants` (`accessHash`)",
      "CREATE UNIQUE INDEX `uq_oauth_refresh_hash` ON `oauth_grants` (`refreshHash`)",
      "CREATE INDEX `ix_oauth_grant_owner` ON `oauth_grants` (`workspaceId`, `userId`)",
    ],
  },
  // ── 0462: What's new ─────────────────────────────────────────────────────
  // When each person last dismissed the What's new banner, so it shows only
  // what changed since (owner, 2026-12-09).
  {
    name: "0462_whats_new_seen.sql",
    statements: ["ALTER TABLE `users` ADD COLUMN `whatsNewSeenAt` timestamp NULL"],
  },
  // ── 0463: why an enrolment ended ─────────────────────────────────────────
  // A sequence now stops for anyone who books a meeting, at any step
  // (@shared/sequenceBookingStop), and the enrolment list says so. NULL on
  // every existing row: nothing before this recorded a reason.
  {
    name: "0463_enrollment_exit_reason.sql",
    statements: ["ALTER TABLE `enrollments` ADD COLUMN `exitReason` varchar(40) NULL"],
  },
  // Bounces kept on the send itself, so campaign mail's show (they had nowhere
  // to go), and the two facts the "valid addresses only" gate needs on a
  // campaign prospect (owner decision 2026-12-24): the address a manager let
  // through by hand, and when a held address had its check.
  {
    name: "0464_email_bounces_and_address_gate.sql",
    statements: [
      "ALTER TABLE `email_log` ADD COLUMN `bouncedAt` timestamp NULL",
      "ALTER TABLE `email_log` ADD COLUMN `bounceType` varchar(16) NULL",
      "ALTER TABLE `prospect_queue` ADD COLUMN `addressReleasedFor` varchar(320) NULL",
      "ALTER TABLE `prospect_queue` ADD COLUMN `addressCheckedAt` timestamp NULL",
    ],
  },
  // "Has this person declined a meeting?" reads their calendar answers out of
  // email_replies by sender (services/meetingStanding), on every load of the
  // proposals. The table holds each mailbox's whole inbox, so without this it
  // walks every message the workspace has.
  {
    name: "0465_email_replies_by_sender.sql",
    statements: ["CREATE INDEX `ix_er_ws_from` ON `email_replies` (`workspaceId`, `fromEmail`)"],
  },
  // Booking links offer no public holiday unless their owner switches that off
  // (owner, 2026-12-27). On for every existing link.
  {
    name: "0466_booking_link_holidays.sql",
    statements: ["ALTER TABLE `booking_links` ADD COLUMN `skipHolidays` boolean NOT NULL DEFAULT true"],
  },
  // What each playbook was used for: the page's "Started" list (owner, 2026-12-27).
  {
    name: "0467_playbook_runs.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`playbook_runs\` (
        \`id\` int AUTO_INCREMENT NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`playbook\` varchar(40) NOT NULL,
        \`name\` varchar(200) NOT NULL,
        \`madeType\` varchar(20) NOT NULL,
        \`madeId\` int,
        \`people\` int NOT NULL DEFAULT 0,
        \`startedByUserId\` int NOT NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        KEY \`ix_playbook_runs_ws\` (\`workspaceId\`, \`createdAt\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    ],
  },
  // Companies the In the news playbook found (owner, 2026-12-27).
  {
    name: "0468_news_companies.sql",
    statements: [
      `CREATE TABLE IF NOT EXISTS \`news_companies\` (
        \`id\` int AUTO_INCREMENT NOT NULL,
        \`workspaceId\` int NOT NULL,
        \`audience\` varchar(20) NOT NULL,
        \`company\` varchar(200) NOT NULL,
        \`companyKey\` varchar(200) NOT NULL,
        \`kind\` varchar(12) NOT NULL,
        \`headline\` varchar(400) NOT NULL,
        \`url\` varchar(1000) NOT NULL,
        \`publisher\` varchar(160),
        \`publishedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`searchedAt\` timestamp NULL DEFAULT NULL,
        \`searchRunId\` int,
        \`campaignId\` int,
        \`people\` json,
        \`createdByUserId\` int NOT NULL,
        \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        KEY \`ix_news_companies_ws\` (\`workspaceId\`, \`publishedAt\`),
        KEY \`ix_news_companies_campaign\` (\`workspaceId\`, \`campaignId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    ],
  },
  // Which state's county of that name a story is about (owner, 2026-12-27).
  {
    name: "0469_news_company_state.sql",
    statements: ["ALTER TABLE `news_companies` ADD COLUMN `state` varchar(40) NULL"],
  },
  // ── 0470: Extra workspaces share the first one's monthly prospect data (owner, 2026-12-29) ──
  // One row per workspace a member made from another: whose amount it draws on,
  // and whether that membership's ending archived it (so a renewal reopens it).
  // A new table and no backfill: every workspace that exists keeps what it had.
  {
    name: "0470_shared_allowance.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `workspace_shared_allowance` (`workspaceId` int NOT NULL PRIMARY KEY, `sharesWith` int NOT NULL, `closedWith` int NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY `ix_shared_allowance_with` (`sharesWith`))",
    ],
  },
  // Owner ask 2026-12-29: understand each AI call. The whole transcript, and
  // what the call was about. No backfill: older calls keep their digest.
  {
    name: "0471_call_insights.sql",
    statements: [
      "ALTER TABLE `voice_calls` ADD COLUMN `transcript` longtext NULL",
      "ALTER TABLE `voice_calls` ADD COLUMN `insights` json NULL",
      "ALTER TABLE `voice_calls` ADD COLUMN `insightsState` varchar(16) NULL",
      "ALTER TABLE `voice_calls` ADD COLUMN `insightsTries` int NOT NULL DEFAULT 0",
      "ALTER TABLE `voice_calls` ADD COLUMN `insightsAt` timestamp NULL",
    ],
  },
  // Same ask, step 2: the message a caller leaves with the agent.
  {
    name: "0472_call_message.sql",
    statements: [
      "ALTER TABLE `voice_calls` ADD COLUMN `message` json NULL",
      "ALTER TABLE `voice_calls` ADD COLUMN `messageFiledAt` timestamp NULL",
    ],
  },
  // Same ask, step 3: put a caller through to a person. No number is set on
  // any agent, so nothing changes until an admin enters one.
  {
    name: "0473_call_transfer.sql",
    statements: [
      "ALTER TABLE `voice_agents` ADD COLUMN `transferNumber` varchar(32) NULL",
      "ALTER TABLE `voice_agents` ADD COLUMN `transferAnyTime` tinyint(1) NOT NULL DEFAULT 0",
      "ALTER TABLE `voice_calls` ADD COLUMN `transferStatus` varchar(16) NULL",
      "ALTER TABLE `voice_calls` ADD COLUMN `transferTo` varchar(32) NULL",
      "ALTER TABLE `voice_calls` ADD COLUMN `transferReason` varchar(300) NULL",
      "ALTER TABLE `voice_calls` ADD COLUMN `transferAt` timestamp NULL",
      "ALTER TABLE `voice_calls` ADD COLUMN `transferAnsweredAt` timestamp NULL",
      "ALTER TABLE `voice_calls` ADD COLUMN `agentSec` int NULL",
    ],
  },
  {
    // Which emails about an ended membership went out (services/membershipNotices).
    // Additive: with no table yet the sweep sends nothing and tries again in an hour.
    name: "0474_membership_notices.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `membership_notices` (`id` int NOT NULL AUTO_INCREMENT PRIMARY KEY, `workspaceId` int NOT NULL, `userId` int NOT NULL, `noticeKey` varchar(64) NOT NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY `ux_membership_notice` (`workspaceId`, `userId`, `noticeKey`))",
    ],
  },
  {
    // The record that a workspace was deleted (services/workspaceDeletion). Additive.
    name: "0475_workspace_deletions.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `workspace_deletions` (`id` int NOT NULL AUTO_INCREMENT PRIMARY KEY, `workspaceId` int NOT NULL, `workspaceName` varchar(200) NOT NULL, `requestedByUserId` int NOT NULL, `notifyTo` json NULL, `rowsRemoved` int NOT NULL DEFAULT 0, `filesErased` int NOT NULL DEFAULT 0, `workingAt` timestamp NULL, `lastError` varchar(500) NULL, `finishedAt` timestamp NULL, `emailedAt` timestamp NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY `ux_workspace_deletion` (`workspaceId`))",
    ],
  },
  {
    // The People email index. drizzle/0048 creates it, but that file was never
    // in drizzle's journal, and the copy of 0048 at the top of this list left
    // it out, so it never existed: matching contacts to People by address
    // (Data Health) read every person for every contact, 36 s on 2026-12-30.
    // Additive. server/declaredIndexes.test.ts now checks every declared index.
    name: "0476_people_email_index.sql",
    statements: ["CREATE INDEX `ix_pro_email` ON `prospects` (`email`)"],
  },
  {
    // A workspace's recent mail without reading its whole mailbox: the Inbox's
    // "Waiting on you" looks at the last 14 days on every visit. Additive.
    name: "0477_email_replies_received_index.sql",
    statements: ["CREATE INDEX `ix_er_ws_received` ON `email_replies` (`workspaceId`, `receivedAt`)"],
  },
  {
    // One email, one row (the mail service can announce the same email twice in
    // the same instant). Empty columns only, a release ahead of the code that
    // reads and writes them: migrations run a few seconds after the server
    // starts taking mail, and an insert naming a column that isn't there yet
    // would lose that email.
    name: "0478_email_replies_one_copy_columns.sql",
    statements: [
      "ALTER TABLE `email_replies` ADD COLUMN `emailKey` varchar(64) NULL",
      "ALTER TABLE `email_replies` ADD COLUMN `copyOf` int NULL",
      "CREATE UNIQUE INDEX `ux_er_email_key` ON `email_replies` (`workspaceId`, `emailKey`)",
    ],
  },
  {
    // Emails already stored twice: every row but one points at the one kept,
    // which is the one that booked a meeting, else the one marked done, else
    // the first. Nothing is deleted; SET `copyOf` = NULL undoes it.
    name: "0479_email_replies_mark_copies.sql",
    statements: [
      "UPDATE `email_replies` r JOIN (" +
        "SELECT `workspaceId`, `messageId`, `fromEmail`, COALESCE(" +
        "MIN(CASE WHEN `meetingId` IS NOT NULL THEN `id` END), MIN(CASE WHEN `handledAt` IS NOT NULL THEN `id` END), MIN(`id`)) AS keepId " +
        "FROM `email_replies` WHERE `messageId` IS NOT NULL AND `messageId` <> '' " +
        "GROUP BY `workspaceId`, `messageId`, `fromEmail` HAVING COUNT(*) > 1" +
        ") d ON d.`workspaceId` = r.`workspaceId` AND d.`messageId` = r.`messageId` AND d.`fromEmail` = r.`fromEmail` " +
        "SET r.`copyOf` = d.keepId WHERE r.`id` <> d.keepId AND r.`copyOf` IS NULL",
    ],
  },
  {
    // Two questions the engines ask every few minutes, each answered by reading
    // a whole mailbox, bodies and all (1.8 s and 1.4 s on Engine status,
    // 2026-12-31): when a connected mailbox last sent something, and how many
    // replies were sorted today. Additive.
    name: "0480_mailbox_question_indexes.sql",
    statements: [
      "CREATE INDEX `ix_uec_account_role_date` ON `unipile_emails_cache` (`workspaceId`, `unipileAccountId`, `role`, `emailDate`)",
      "CREATE INDEX `ix_er_ws_classified` ON `email_replies` (`workspaceId`, `classifiedAt`)",
    ],
  },
  {
    // Which of a mailbox's newest messages are recorded already, asked for
    // every mailbox on every scan: with the mailbox alone as the key it read
    // all of that mailbox's replies (0.63 and 0.69 s on Engine status,
    // 2026-12-31). Additive.
    name: "0481_reply_scan_index.sql",
    statements: ["CREATE INDEX `ix_er_account_uid` ON `email_replies` (`sendingAccountId`, `imapUid`)"],
  },
  {
    // Pages that waited for the replies table to be read row by row, emails
    // and all (Engine status and a walk through the pages, 2026-12-31): a
    // company's page 2.3 s, for when it last wrote; Campaign results 2.0 s,
    // for two counts. Additive.
    name: "0482_reply_page_indexes.sql",
    statements: [
      "CREATE INDEX `ix_er_ws_company` ON `email_replies` (`workspaceId`, `accountId`, `receivedAt`)",
      "CREATE INDEX `ix_er_ws_contact` ON `email_replies` (`workspaceId`, `contactId`, `receivedAt`)",
      "CREATE INDEX `ix_er_ws_answered` ON `email_replies` (`workspaceId`, `draftId`, `campaignId`, `receivedAt`, `replyClass`, `copyOf`)",
    ],
  },
  {
    // Which of our emails a reply answers is found by the Message-ID it
    // quotes. Three of the four tables looked in had no index for it, so each
    // incoming reply read all of them: 1.3 s for the mailbox copies alone
    // (Engine status, 2026-12-31). Additive.
    name: "0483_message_id_indexes.sql",
    statements: [
      "CREATE INDEX `ix_elog_msgid` ON `email_log` (`workspaceId`, `messageId`)",
      "CREATE INDEX `ix_aeq_external` ON `are_execution_queue` (`workspaceId`, `externalId`)",
      "CREATE INDEX `ix_uec_msgid` ON `unipile_emails_cache` (`workspaceId`, `providerMessageId`)",
    ],
  },

  // ── 0484: Mailboxes and settings one workspace shares with another ───────
  // Owner, 2026-12-31: CommunityForce shares its settings, "including email
  // senders", with FundMyOrg. Two new tables, both a link and not a copy of a
  // secret: which mailbox (services/lentMailboxes) and which group of settings
  // (services/sharedSettings). Additive.
  {
    name: "0484_workspace_mailbox_and_setting_shares.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `workspace_mailbox_shares` (`id` int AUTO_INCREMENT PRIMARY KEY, `ownerWorkspaceId` int NOT NULL, `ownerAccountId` int NOT NULL, `targetWorkspaceId` int NOT NULL, `targetAccountId` int NOT NULL, `offInTarget` boolean NOT NULL DEFAULT false, `gaveReplyDomain` boolean NOT NULL DEFAULT false, `createdByUserId` int NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY `uq_wms_target_account` (`targetWorkspaceId`, `ownerAccountId`), KEY `ix_wms_owner` (`ownerWorkspaceId`))",
      "CREATE TABLE IF NOT EXISTS `workspace_setting_shares` (`id` int AUTO_INCREMENT PRIMARY KEY, `ownerWorkspaceId` int NOT NULL, `targetWorkspaceId` int NOT NULL, `settingGroup` varchar(32) NOT NULL, `before` json NULL, `createdByUserId` int NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY `uq_wss_target_group` (`targetWorkspaceId`, `settingGroup`), KEY `ix_wss_owner` (`ownerWorkspaceId`))",
    ],
  },

  // ── 0485: Mailbox shares that ended ──────────────────────────────────────
  // Owner, 2026-12-31: mailboxes can be shared with any workspace, so those
  // whose inbox Velocity reads as well. Answers to what a borrower sent keep
  // arriving after the share ends; this says whose they are
  // (services/sharedInbox). One new table. Additive.
  {
    name: "0485_workspace_mailbox_past_shares.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `workspace_mailbox_past_shares` (`id` int AUTO_INCREMENT PRIMARY KEY, `ownerWorkspaceId` int NOT NULL, `ownerAccountId` int NOT NULL, `targetWorkspaceId` int NOT NULL, `targetAccountId` int NOT NULL, `endedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY `ix_wmps_owner` (`ownerWorkspaceId`, `ownerAccountId`), KEY `ix_wmps_target` (`targetWorkspaceId`))",
    ],
  },

  // ── 0486: An answer to an email written by hand ──────────────────────────
  // The email_log row an incoming email answers, when a colleague wrote that
  // one from a shared mailbox: until then such an answer looks like private
  // mail, and nobody is shown it. An empty column and its index, a release
  // ahead of the code that reads and writes them (as 0478). Additive.
  {
    name: "0486_email_replies_answers_log.sql",
    statements: [
      "ALTER TABLE `email_replies` ADD COLUMN `answersLogId` int NULL",
      "CREATE INDEX `ix_er_ws_listed` ON `email_replies` (`workspaceId`, `draftId`, `campaignId`, `answersLogId`, `receivedAt`, `replyClass`, `copyOf`)",
    ],
  },

  // ── 0487: The Replies list finds its rows through an index each ─────────
  // The list asks for emails that answer a draft, a campaign, or an email
  // written by hand. The first two columns each start an index, and the
  // database joins what those give. With the third in the middle of 0486's
  // index only, it read every stored email: 7 to 12 seconds (2027-01-01).
  // A release ahead of the code that asks for the third. Additive.
  {
    name: "0487_email_replies_answers_index.sql",
    statements: ["CREATE INDEX `ix_er_answers` ON `email_replies` (`answersLogId`)"],
  },

  // ── 0488: What a mailbox sent, found through an index either way ─────────
  // "In the Sent folder" has an index (0480); "sent, and moved since" had
  // none, so Home's people card opened every stored email (2027-01-01).
  // Until it is there the second question is as slow as the old one was.
  // Additive.
  {
    name: "0488_mailbox_sent_event_index.sql",
    statements: ["CREATE INDEX `ix_uec_account_event_date` ON `unipile_emails_cache` (`workspaceId`, `unipileAccountId`, `lastEvent`, `emailDate`)"],
  },

  // ── 0489: Everybody at a company is on its page ──────────────────────────
  // A company's page lists people by contact_account_links; the person's row
  // says which company they are at (account_id). Becoming a contact wrote the
  // second and not the first, so about one in six of one workspace's contacts
  // were missing from their own company's page (2027-01-01). Adds the missing
  // links, and marks as past those to a company they have left since, their
  // contact's too: it stood on the old company's page in their place. Takes no
  // row out; run again it finds nothing to do.
  {
    name: "0489_everybody_on_their_company.sql",
    statements: [
      "INSERT INTO `contact_account_links` (`workspaceId`, `person_type`, `person_id`, `account_id`, `global_organization_id`, `relationship_type`, `title_at_company`, `is_current`, `source_type`) SELECT p.`workspaceId`, 'prospect', p.`id`, p.`account_id`, p.`global_organization_id`, 'current_employer', p.`title`, 1, 'backfill_0489' FROM `prospects` p JOIN `accounts` a ON a.`id` = p.`account_id` AND a.`workspaceId` = p.`workspaceId` LEFT JOIN `contact_account_links` l ON l.`workspaceId` = p.`workspaceId` AND l.`person_type` = 'prospect' AND l.`person_id` = p.`id` AND l.`account_id` = p.`account_id` WHERE l.`id` IS NULL",
      "UPDATE `contact_account_links` l JOIN `prospects` p ON p.`id` = l.`person_id` AND p.`workspaceId` = l.`workspaceId` SET l.`is_current` = 0 WHERE l.`person_type` = 'prospect' AND l.`is_current` = 1 AND p.`account_id` IS NOT NULL AND p.`account_id` <> l.`account_id`",
      "UPDATE `contact_account_links` l JOIN `contacts` c ON c.`id` = l.`person_id` AND c.`workspaceId` = l.`workspaceId` JOIN `prospects` p ON p.`id` = c.`person_prospect_id` AND p.`workspaceId` = l.`workspaceId` SET l.`is_current` = 0 WHERE l.`person_type` = 'contact' AND l.`is_current` = 1 AND p.`account_id` IS NOT NULL AND p.`account_id` <> l.`account_id`",
    ],
  },

  // ── 0490: Products and services with their own customers and knowledge ───
  // One company, several things to sell, each to other people (owner,
  // 2027-01-01). A product says what it is and who it is for; an ICP, a
  // campaign, a sequence and a knowledge document can belong to one. Empty
  // columns, a release ahead of the code that reads them (as 0478), so NULL
  // means what it means today: the whole company's. Additive.
  {
    name: "0490_product_profiles.sql",
    statements: [
      "ALTER TABLE `products` ADD COLUMN `kind` varchar(16) NOT NULL DEFAULT 'product'",
      "ALTER TABLE `products` ADD COLUMN `websiteUrl` varchar(500) NULL",
      "ALTER TABLE `products` ADD COLUMN `valueProposition` text NULL",
      "ALTER TABLE `products` ADD COLUMN `links` json NULL",
      "ALTER TABLE `products` ADD COLUMN `priceOnRequest` tinyint(1) NOT NULL DEFAULT 0",
      "ALTER TABLE `products` ADD COLUMN `knowledgeSummary` text NULL",
      "ALTER TABLE `products` ADD COLUMN `knowledgeSummaryAt` timestamp NULL",
      "ALTER TABLE `icp_profiles` ADD COLUMN `productId` int NULL",
      "CREATE INDEX `ix_icp_ws_product` ON `icp_profiles` (`workspaceId`, `productId`, `isActive`)",
      "ALTER TABLE `are_campaigns` ADD COLUMN `productId` int NULL",
      "ALTER TABLE `sequences` ADD COLUMN `productId` int NULL",
      "ALTER TABLE `knowledge_documents` ADD COLUMN `productId` int NULL",
    ],
  },

  // ── 0491: Everything that is grouped can be for one product ──────────────
  // Lists, segments, templates, booking links, forms, landing pages, the
  // website chat, mailboxes, pipelines, deals and proposals (owner,
  // 2027-01-01: "Campaigns, sequences, lists and other groupings should be
  // able to be associated with a companies different products or services").
  // Empty columns a release ahead of the code that reads them, as 0490; NULL
  // stays "the whole company's". Additive.
  {
    name: "0491_product_on_every_grouping.sql",
    statements: [
      "record_lists", "audience_segments", "email_templates", "booking_links", "forms", "landing_pages",
      "chat_agents", "sending_accounts", "crm_pipelines", "opportunities", "proposals",
    ].map((t) => `ALTER TABLE \`${t}\` ADD COLUMN \`productId\` int NULL`),
  },
  // The sequence a contact or lead is in decides which product a message to
  // them is about (services/research/recipient), and only People had an index.
  {
    name: "0492_enrollment_person_indexes.sql",
    statements: [
      "CREATE INDEX `ix_enr_contact` ON `enrollments` (`contactId`)",
      "CREATE INDEX `ix_enr_lead` ON `enrollments` (`leadId`)",
    ],
  },
  // Nor had what somebody filled in, or a chat of theirs: both are now asked
  // for when a message is written to them, for what it was about.
  {
    name: "0493_enquiry_person_indexes.sql",
    statements: [
      "CREATE INDEX `ix_fsub_lead` ON `form_submissions` (`leadId`)",
      "CREATE INDEX `ix_lpsub_lead` ON `landing_page_submissions` (`leadId`)",
      "CREATE INDEX `ix_chat_session_lead` ON `chat_sessions` (`leadId`)",
      "CREATE INDEX `ix_lead_email` ON `leads` (`workspaceId`, `email`)",
    ],
  },
  // What a deal's stage is for, and what to do in it (owner, 2027-01-01). Empty
  // columns a release ahead of the code that reads them, as 0490. Additive.
  {
    name: "0494_stage_guidance.sql",
    statements: [
      "ALTER TABLE `crm_pipeline_stages` ADD COLUMN `goal` varchar(300) NULL, ADD COLUMN `steps` json NULL",
    ],
  },
  {
    // Which of a stage's steps are done on a deal (owner, 2027-01-01). One
    // release ahead of the code that reads it. A reworded step is another step.
    name: "0495_deal_stage_steps.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `deal_stage_steps` (`id` int AUTO_INCREMENT PRIMARY KEY, `workspaceId` int NOT NULL, `opportunityId` int NOT NULL, `stage` varchar(60) NOT NULL, `step` varchar(200) NOT NULL, `doneByUserId` int NULL, `doneAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY `uq_dss_step` (`opportunityId`, `stage`, `step`), KEY `ix_dss_ws` (`workspaceId`))",
    ],
  },
  {
    // An answer that shows interest starts the deal by itself, where an admin
    // switches that on (owner, 2027-01-01: whoever answers with interest moves
    // into the sale). One release ahead of the code that reads it.
    name: "0496_reply_starts_deal.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `replyStartsDeal` boolean NOT NULL DEFAULT false",
    ],
  },
  {
    // Sending outside business hours for a while (owner, 2027-01-02): until
    // when, and the moment the send hours put a sequence step off to, so that
    // switching it on can bring exactly those forward. One release ahead of
    // the code that reads them.
    name: "0497_send_outside_hours.sql",
    statements: [
      "ALTER TABLE `workspace_settings` ADD COLUMN `outsideHoursUntil` timestamp NULL",
      "ALTER TABLE `enrollments` ADD COLUMN `heldForHoursUntil` timestamp NULL",
    ],
  },
  {
    // The email says that its sender no longer works there (owner, 2027-01-02:
    // such a notice is no answer). Read from its words once, so that no count
    // has to read them. NULL: not looked at. One release ahead of the code.
    name: "0498_reply_says_left.sql",
    statements: [
      "ALTER TABLE `email_replies` ADD COLUMN `saysLeft` boolean NULL",
    ],
  },
  {
    // A check-in somebody snoozed or deleted (owner, 2027-01-02). Check-ins are
    // worked out, not kept, so what is kept is that one is put away: until
    // `until`, or where that is NULL until somebody is in touch after `heldAt`.
    // One release ahead of the code.
    name: "0499_check_in_holds.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `check_in_holds` (`id` int AUTO_INCREMENT PRIMARY KEY, `workspaceId` int NOT NULL, `accountId` int NOT NULL, `until` timestamp NULL, `heldAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, `byUserId` int NULL, UNIQUE KEY `ux_cih_account` (`workspaceId`, `accountId`))",
    ],
  },

  // ── 0500: What Velocity knows about what is sold (owner, 2027-01-02) ─────
  // knowledge_facts: what a person wrote, or took over from a document, about
  // the company (productId NULL) or one product: one text per topic (`slot`
  // keeps it to one) and any number of questions with their answers.
  // knowledge_gaps: what somebody asked and nothing written answers, once per
  // question (`askKey`). The document columns are for reading a web page again:
  // when it was last read and tried, and whether its words changed.
  // One release ahead of the code. Additive.
  {
    name: "0500_knowledge_facts.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `knowledge_facts` (`id` int AUTO_INCREMENT PRIMARY KEY, `workspaceId` int NOT NULL, `productId` int NULL, `topic` varchar(24) NOT NULL, `question` varchar(300) NULL, `body` text NOT NULL, `state` varchar(12) NOT NULL DEFAULT 'in_use', `slot` varchar(60) NULL, `sourceDocumentId` int NULL, `sourceNote` varchar(255) NULL, `createdByUserId` int NULL, `updatedByUserId` int NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, `updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, UNIQUE KEY `ux_kf_slot` (`workspaceId`, `slot`), KEY `ix_kf_ws_product` (`workspaceId`, `productId`))",
      "CREATE TABLE IF NOT EXISTS `knowledge_gaps` (`id` int AUTO_INCREMENT PRIMARY KEY, `workspaceId` int NOT NULL, `productId` int NULL, `question` varchar(500) NOT NULL, `via` varchar(12) NOT NULL, `refId` int NULL, `askKey` varchar(64) NOT NULL, `timesAsked` int NOT NULL DEFAULT 1, `state` varchar(12) NOT NULL DEFAULT 'open', `factId` int NULL, `closedByUserId` int NULL, `closedAt` timestamp NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, `lastAskedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY `ux_kg_key` (`workspaceId`, `askKey`), KEY `ix_kg_ws_state` (`workspaceId`, `state`))",
      "ALTER TABLE `knowledge_documents` ADD COLUMN `readAt` timestamp NULL",
      "ALTER TABLE `knowledge_documents` ADD COLUMN `triedAt` timestamp NULL",
      "ALTER TABLE `knowledge_documents` ADD COLUMN `changedAt` timestamp NULL",
      "ALTER TABLE `knowledge_documents` ADD COLUMN `contentHash` varchar(64) NULL",
      "ALTER TABLE `knowledge_documents` ADD COLUMN `keepFresh` tinyint(1) NOT NULL DEFAULT 1",
    ],
  },

  // ── 0501: Voice agents one workspace shares with another ─────────────────
  // Owner, 2027-01-02: "Allow me to share the Voice Agents … to other
  // workspaces." workspace_voice_agent_shares ties the borrower's own agent
  // row to the lender's, as 0484 does for mailboxes. voice_calls.viaWorkspaceId
  // is the workspace whose phone account carried a call, when it is not the
  // one the call belongs to: its callbacks are checked with that account, and
  // that account's limits count it. A release ahead of the code. Additive.
  {
    name: "0501_workspace_voice_agent_shares.sql",
    statements: [
      "CREATE TABLE IF NOT EXISTS `workspace_voice_agent_shares` (`id` int AUTO_INCREMENT PRIMARY KEY, `ownerWorkspaceId` int NOT NULL, `ownerAgentId` int NOT NULL, `targetWorkspaceId` int NOT NULL, `targetAgentId` int NOT NULL, `offInTarget` boolean NOT NULL DEFAULT false, `ownWords` boolean NOT NULL DEFAULT false, `createdByUserId` int NULL, `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY `uq_wvas_target_agent` (`targetWorkspaceId`, `ownerAgentId`), KEY `ix_wvas_owner` (`ownerWorkspaceId`))",
      "ALTER TABLE `voice_calls` ADD COLUMN `viaWorkspaceId` int NULL",
      "CREATE INDEX `ix_vc_via` ON `voice_calls` (`viaWorkspaceId`, `startedAt`)",
    ],
  },
];

// ---------------------------------------------------------------------------
// Runner internals
// ---------------------------------------------------------------------------

async function ensureTrackingTable(conn: Connection): Promise<void> {
  await conn.query(
    `CREATE TABLE IF NOT EXISTS \`${TRACKING_TABLE}\` (
       \`name\` VARCHAR(255) NOT NULL PRIMARY KEY,
       \`applied_at\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  );
}

async function getAppliedSet(conn: Connection): Promise<Set<string>> {
  type Row = RowDataPacket & { name: string };
  const [rows] = await conn.query<Row[]>(
    `SELECT \`name\` FROM \`${TRACKING_TABLE}\``,
  );
  const applied = new Set<string>();
  for (const r of rows) applied.add(r.name);
  return applied;
}

async function markApplied(conn: Connection, name: string): Promise<void> {
  await conn.query(
    `INSERT IGNORE INTO \`${TRACKING_TABLE}\` (\`name\`) VALUES (?)`,
    [name],
  );
}

async function applyMigration(
  conn: Connection,
  name: string,
  statements: string[],
): Promise<void> {
  for (const stmt of statements) {
    const trimmed = stmt.trim();
    if (!trimmed) continue;
    try {
      await conn.query(trimmed);
    } catch (err: unknown) {
      const code = (err as { errno?: number }).errno;
      if (code !== undefined && TOLERATED_ERRNOS.has(code)) {
        continue; // already exists — idempotent
      }
      const msg = (err as Error)?.message ?? String(err);
      throw new Error(`[${name}] ${msg} (errno=${code ?? "n/a"})`);
    }
  }
}

async function _runMigrations(): Promise<void> {
  if (!process.env.DATABASE_URL) {
    console.log("[RawMigrations] DATABASE_URL not set — skipping");
    return;
  }

  let conn: Connection | null = null;
  try {
    conn = await mysql.createConnection({
      uri: process.env.DATABASE_URL,
      multipleStatements: false,
      connectTimeout: 15_000,
    });

    // Set session-level DDL lock timeout so any ALTER that can't acquire a
    // metadata lock within 30 s fails fast rather than hanging.
    try {
      await conn.query("SET SESSION lock_wait_timeout = 30");
      await conn.query("SET SESSION innodb_lock_wait_timeout = 30");
    } catch {
      // Non-fatal — some managed MySQL variants don't allow this.
    }

    await ensureTrackingTable(conn);
    const applied = await getAppliedSet(conn);

    let newlyApplied = 0;
    let skipped = 0;

    for (const migration of MIGRATIONS) {
      if (applied.has(migration.name)) {
        skipped++;
        continue;
      }
      try {
        await applyMigration(conn, migration.name, migration.statements);
        await markApplied(conn, migration.name);
        newlyApplied++;
        console.log(`[RawMigrations] applied ${migration.name}`);
      } catch (err) {
        console.error(
          `[RawMigrations] FAILED ${migration.name}:`,
          (err as Error)?.message ?? err,
        );
        // Continue to next migration — one failure shouldn't block others.
      }
    }

    console.log(
      `[RawMigrations] done: ${newlyApplied} newly applied, ${skipped} already applied, ${MIGRATIONS.length} total`,
    );
  } catch (err) {
    console.error(
      "[RawMigrations] runner crashed:",
      (err as Error)?.message ?? err,
    );
  } finally {
    if (conn) {
      try {
        await conn.end();
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Public entry point. Fire-and-forget — do NOT await at server startup.
 * Call it like: runRawMigrations().catch(e => console.error(e));
 *
 * Wraps execution in a hard total timeout so it can never run forever.
 */
export async function runRawMigrations(): Promise<void> {
  const timeout = new Promise<void>((_, reject) =>
    setTimeout(
      () =>
        reject(
          new Error(
            `[RawMigrations] timed out after ${TOTAL_TIMEOUT_MS / 1000}s`,
          ),
        ),
      TOTAL_TIMEOUT_MS,
    ),
  );
  try {
    await Promise.race([_runMigrations(), timeout]);
  } catch (err) {
    console.error(
      "[RawMigrations] aborted:",
      (err as Error)?.message ?? err,
    );
  }
}
