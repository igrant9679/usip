/**
 * workspaceTables — which tables hold a workspace's data (Terms, section 17;
 * owner, 2026-12-29). The one list, read from the schema, that both the full
 * export (services/workspaceExport) and the delete (services/workspaceDeletion)
 * go by, so whatever is deleted was offered for download first.
 *
 * Every table belongs to exactly one group:
 *   · it carries `workspaceId`: found by itself, a new table included;
 *   · it hangs off one that does (CHILD_TABLES);
 *   · it names two workspaces (TWO_SIDED: what one lends another);
 *   · it is `workspaces`;
 *   · it is kept (KEPT_TABLES), with the reason.
 * workspaceTables.test.ts fails for a table in none of them. The database has
 * no foreign keys, so nothing else would notice one left behind.
 */
import { getTableColumns, getTableName, is } from "drizzle-orm";
import { MySqlTable, type MySqlColumn } from "drizzle-orm/mysql-core";
import * as schema from "../../drizzle/schema";

/** Tables that are not one workspace's data, and why each stays when a workspace is deleted. */
export const KEPT_TABLES: Record<string, string> = {
  users: "a person's account, which may be in other workspaces",
  revoked_sessions: "a person's account",
  mfa_backup_codes: "a person's account",
  elsie_assist_prefs: "a person's account",
  platform_settings: "the platform's own",
  prospect_pool_sources: "the platform's own",
  prospect_pool_usage: "the platform's own: units used per source, no people",
  oauth_clients: "apps that may ask to connect, for every workspace",
  page_descriptions: "the product's own text",
  domain_scrape_cache: "public web pages, by domain",
  company_name_lookups: "public company names, by domain",
  global_organizations: "public company facts, shared by every workspace",
  organization_domains: "public company facts, shared by every workspace",
  organization_technologies: "public company facts, shared by every workspace",
  organization_funding_events: "public company facts, shared by every workspace",
  workspace_deletions: "the record that a workspace was deleted",
};

export type WorkspaceTable = MySqlTable & { workspaceId: MySqlColumn };

const all: MySqlTable[] = (Object.values(schema) as unknown[]).filter((v): v is MySqlTable => is(v, MySqlTable));

/** Every table that carries the workspace's id and is its data, by name. */
export const WORKSPACE_TABLES: WorkspaceTable[] = all
  .filter((t) => "workspaceId" in getTableColumns(t) && !(getTableName(t) in KEPT_TABLES))
  .sort((a, b) => getTableName(a).localeCompare(getTableName(b))) as WorkspaceTable[];

export type ChildTable = { table: MySqlTable; column: MySqlColumn; parent: WorkspaceTable; parentId: MySqlColumn };

const child = (table: MySqlTable, column: MySqlColumn, parent: MySqlTable & { id: MySqlColumn; workspaceId: MySqlColumn }): ChildTable =>
  ({ table, column, parent, parentId: parent.id });

/** Tables with no workspace id of their own, reached through the row they belong to. Deleted before it. */
export const CHILD_TABLES: ChildTable[] = [
  child(schema.contactImportRows, schema.contactImportRows.importId, schema.contactImports),
  child(schema.proposalSections, schema.proposalSections.proposalId, schema.proposals),
  child(schema.proposalMilestones, schema.proposalMilestones.proposalId, schema.proposals),
  child(schema.proposalFeedback, schema.proposalFeedback.proposalId, schema.proposals),
  child(schema.proposalRevisions, schema.proposalRevisions.proposalId, schema.proposals),
  child(schema.proposalScoreHistory, schema.proposalScoreHistory.proposalId, schema.proposals),
  child(schema.aiHelpMessages, schema.aiHelpMessages.conversationId, schema.aiHelpConversations),
  child(schema.tourSteps, schema.tourSteps.tourId, schema.tours),
  child(schema.helpArticleFeedback, schema.helpArticleFeedback.articleId, schema.helpArticles),
];

/**
 * Hangs off a connected LinkedIn account, not a row id, and the same account
 * can be connected in two workspaces: the delete handles it with the account.
 */
export const BY_CONNECTED_ACCOUNT = schema.linkedinDailyUsage;

/** Name two workspaces, the lender and the borrower: keys, mailboxes and settings that are shared. */
export const TWO_SIDED = [schema.workspaceKeyShares, schema.workspaceMailboxShares, schema.workspaceMailboxPastShares, schema.workspaceSettingShares, schema.workspaceVoiceAgentShares] as const;

/** Every table of the schema, by name (for the test that none is forgotten). */
export const ALL_TABLE_NAMES: string[] = all.map((t) => getTableName(t));
