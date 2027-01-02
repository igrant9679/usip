/**
 * assistantActionCatalog — "virtually any action you can do in the app",
 * for the AI Assistant (owner ask 2026-09-08).
 *
 * Instead of hand-writing a tool per feature, the catalog is DERIVED from
 * the tRPC app router: every procedure is a candidate, a policy decides
 * whether the assistant may see it, and zod 4's JSON-schema export turns the
 * procedure's own input gate into the schema the model fills in. So the
 * assistant's reach grows with the product, and its inputs are validated by
 * the exact schema the UI's own calls go through.
 *
 * The policy is the safety model, and it is explicit:
 *   - ALLOWED_GROUPS: only routers in this map are exposed (CRM, outreach,
 *     lists, reports, engine, inbound, analytics…). Admin, security, billing,
 *     credentials, team, workspace and danger-zone routers are never listed.
 *   - DENY_LEAF: any procedure whose last segment sends, deletes, wipes, or
 *     touches secrets is excluded regardless of router — sends stay behind
 *     the approval queues (the line the assistant has never crossed), and
 *     hard deletes are a human's click, not a chat reply.
 *   - Queries execute immediately in the chat loop (through createCaller,
 *     under the user's own role). Mutations are PROPOSED and run only after
 *     the user confirms the card — same as every purpose-built tool.
 *
 * assistantActionCatalog.test.ts pins the policy: the catalog is large, and
 * nothing matching the deny list ever appears in it.
 */
import { z } from "zod";
import { COMMUNICATIONS_PAUSE_EFFECT, COMMUNICATIONS_RESUME_EFFECT } from "@shared/communications";

export type ActionKind = "query" | "mutation";

export interface CatalogEntry {
  /** Dotted tRPC path, e.g. "sequences.create". */
  path: string;
  kind: ActionKind;
  group: string;
  title: string;
  description: string;
  /** JSON schema for the procedure input (zod → JSON schema), or a permissive object when the input is untyped. */
  inputSchema: Record<string, unknown>;
  /** The zod gate the confirm path re-validates the stored input with. */
  parse: (input: unknown) => unknown;
  /** True for the approval-queue sends — the card and the model are told email goes out. */
  sends: boolean;
  /** True for the settings-class reads (READ_ONLY_PATHS): the result is passed through redactForModel. */
  readOnly: boolean;
}

/** Router prefix → group label + what it is for (the model reads these). */
export const ALLOWED_GROUPS: Record<string, { group: string; description: string }> = {
  prospects: { group: "People", description: "People (prospects): search, create, update, verify, enrich, convert to lead, archive" },
  contacts: { group: "CRM", description: "Contacts on accounts" },
  accounts: { group: "CRM", description: "Accounts (companies in the CRM)" },
  companies: { group: "CRM", description: "Company records: search, brand pin, enrich, duplicates" },
  leads: { group: "CRM", description: "Leads: create, update, convert (scores: leadScoring)" },
  opportunities: { group: "CRM", description: "Deals / opportunities: create, update, stage moves" },
  deals: { group: "CRM", description: "Deal autopilot and pipeline helpers" },
  tasks: { group: "CRM", description: "Tasks: create, complete, snooze, approve drafts" },
  activities: { group: "CRM", description: "Log calls, meetings and notes on records" },
  crmNotes: { group: "CRM", description: "Notes on CRM records" },
  "customFields": { group: "CRM", description: "Custom fields on records" },
  cs: { group: "Customer Success", description: "Customers, health, renewals, QBRs" },
  meetings: { group: "Outreach", description: "Meetings: create, propose, reschedule, complete, dispositions, autopilot settings" },
  conversations: { group: "Outreach", description: "Inbound replies: classify, mark handled, apply the suggested action" },
  sequences: { group: "Outreach", description: "Sequences: create, update steps, enroll, pause, archive" },
  emailDrafts: { group: "Outreach", description: "Email drafts: approve, reject, compose" },
  emailTemplates: { group: "Outreach", description: "Email templates" },
  snippets: { group: "Outreach", description: "Reusable snippets" },
  sequenceAb: { group: "Outreach", description: "Sequence subject A/B tests" },
  // 2026-11-07 (audit X6.2/G67): the legacy Broadcasts page was retired on 2026-10-27 and its
  // writes are deleted; only the list of old rows remains.
  campaigns: { group: "Marketing", description: "Legacy broadcasts (retired): list the old rows, read only. Autonomous campaigns are under are." },
  segments: { group: "Marketing", description: "Saved audiences (rule-based)" },
  segmentRules: { group: "Marketing", description: "Auto-enroll a segment into a sequence" },
  are: { group: "Revenue Engine", description: "Autonomous campaigns: create, update, status, approve/skip/restore people, push people in, regenerate sequences, routing and proposals, metrics, ICP" },
  recordLists: { group: "Lists", description: "People and company lists: create, add and remove members" },
  personas: { group: "Configuration", description: "Buyer personas and categories" },
  // 2026-11-14: the assistant could read personas but not the markets and
  // sectors they belong to, so it could not say what the AI writers know
  // about a market. Reads, and edits a manager confirms; see DENY_PATH for
  // what stays a person's click on the Research page.
  research: { group: "Research", description: "Market and sector research the AI writers read: markets, sectors, versions, research runs and reply results" },
  brandVoice: { group: "Configuration", description: "Brand voice profile" },
  scoring: { group: "Configuration", description: "Fit-scoring models and criteria" },
  leadScoring: { group: "Configuration", description: "Lead scoring thresholds and recalculation" },
  leadRouting: { group: "Configuration", description: "Lead assignment rules" },
  workflows: { group: "Automation", description: "Workflow rules: create, update, toggle, test fire" },
  workflowsAi: { group: "Automation", description: "AI workflow suggestions" },
  optimization: { group: "Automation", description: "Optimisation recommendations: approve, dismiss, revert" },
  proposals: { group: "Proposals", description: "Client proposals: create, update, sections, milestones, share links, extensions" },
  quotes: { group: "Proposals", description: "Quotes and line items" },
  products: { group: "Proposals", description: "Product catalog" },
  reports: { group: "Analytics", description: "Row-level reports: run, save, schedule, export" },
  dashboards: { group: "Analytics", description: "Custom dashboards and widgets" },
  forecast: { group: "Analytics", description: "Forecast" },
  forms: { group: "Inbound", description: "Lead-capture forms" },
  landingPages: { group: "Inbound", description: "Hosted landing pages" },
  chatAgents: { group: "Inbound", description: "Website chat agents, knowledge and sessions" },
  websiteVisitors: { group: "Inbound", description: "Website visitor tracking" },
  bookingLinks: { group: "Inbound", description: "Your booking link" },
  voiceAgents: { group: "Dialer", description: "AI voice agents (inbound call-backs) and call logs" },
  notifications: { group: "Daily", description: "Inbox notifications" },
  attention: { group: "Daily", description: "What needs a human" },
  mindmaps: { group: "Analytics", description: "Planning canvases" },
  discovery: { group: "Prospecting", description: "Searches for new people (People → Net new)" },
  dataHealth: { group: "Prospecting", description: "Duplicates, gaps and import audits" },
  emailVerification: { group: "Prospecting", description: "Email verification jobs" },
  helpCenter: { group: "Help", description: "Help articles (read)" },
  // 2026-11-23 (owner: "re-enable/disable all communications ... within the
  // Elsie/AI Assistant also"). A router of exactly two procedures: the read,
  // and the one switch, which is admin-only and proposed as a card.
  // 2026-11-23 (owner: the search, "within the Elsie/AI Assistant also"). Two
  // reads and one save: the workspace's own records, the same name looked up
  // outside, and a found row saved (a confirm card; see LOOKUP_SAVE_PATH).
  search: { group: "CRM", description: "One search across people, companies and leads by name, company or email address" },
  communications: { group: "Outreach", description: "The communications switch: whether email, LinkedIn and AI calls are on, and pausing or resuming them all" },
};

/**
 * The communications switch (2026-11-23). The one settings-class WRITE the
 * assistant may propose, because the owner asked for it by name. It is an
 * adminWsProcedure, the card leads with what stops or starts (below), and
 * both run_action legs refuse a non-admin before a card is ever made.
 */
export const COMMUNICATIONS_SWITCH_PATH = "communications.setPaused";

/** Starts, pauses or ends a campaign. The card is written from the campaign itself (services/are/campaignStart). */
export const CAMPAIGN_STATUS_PATH = "are.campaigns.setStatus";

/**
 * Saving a row an outside lookup found (owner, 2026-11-23: "offer to create a
 * record in the system"). Its card is written from the row itself
 * (services/recordLookup.describeLookupSave): who is saved, from which source,
 * and what it spends, because a source that sells its rows is paid at this step.
 */
export const LOOKUP_SAVE_PATH = "search.createFromLookup";

/**
 * Procedures the assistant never sees, whatever router they live in.
 * Sends and messages: the outbound gate. Deletes and wipes: a human's click.
 * Secrets and credentials: never a chat argument.
 */
// (approve|deny)Extension (2026-10-06): each emails the client its decision, a
// send the name does not say; like proposals.sendToClient, it stays a human's.
export const DENY_LEAF = /(send|dispatch|message|reply(?!Class)|delete|remove|purge|wipe|destroy|reset|password|invite|apiKey|secret|token|credential|transfer|archiveWorkspace|acceptByToken|submit$|book$|byToken|import|approveExtension|denyExtension)/i;
/** Whole paths that are read-only public surfaces or otherwise out of scope. */
// Bulk actions on "all matching" and People's bulk enrich (2026-11-07, F30,
// R66) are a person's click with a stated count: one can delete thousands of
// records or spend vendor credits on thousands of people.
// Research (2026-11-14): starting a run spends the workspace's Anthropic key
// on web research, and accepting one decides what every writer says about a
// market, so both stay on the Research page where the estimate and the parts
// are in view. Downstream links and research settings are an admin's.
export const DENY_PATH = /^(helpCenter\.(upsert|create|update|delete|generate)|chatAgents\.(getPublic|sessionByToken)|landingPages\.(getBySlug)|forms\.getByPublicId|bookingLinks\.getPublic|are\.execution\.(pause|resume)|(prospects|leads|companies)\.bulkByFilter|prospects\.enrichFullBulk|research\.(runs\.(start|accept|redraft|cancel|discard)|downstream\.|settings\.set|revisions\.restore))/;

/**
 * The approval-queue sends (owner decision 2026-09-09: "open the
 * approval-queue sends to it too"). These are the exact procedures the
 * Emails / Email Drafts / Meetings pages run when a human presses Send or
 * Approve & send on something already approved or proposed — they are
 * exempt from DENY_LEAF and from the router allowlist, flagged `sends`, and
 * their confirm card says out loud that email goes out now. Composing and
 * sending arbitrary mail (contacts.sendAdHocEmail, unipile.sendMessage,
 * proposals.sendToClient) stays excluded: the assistant sends what a queue
 * already holds, never what it wrote a moment ago.
 */
export const SEND_ALLOWLIST: Record<string, string> = {
  "emailDrafts.send": "SENDS EMAIL NOW: send one approved draft to its recipient.",
  "smtpConfig.sendDraft": "SENDS EMAIL NOW: send one approved draft the way the row's Send does (the campaign's or sender's mailbox, caps, footer).",
  "smtpConfig.sendBulkApproved": "SENDS EMAIL NOW: send approved drafts (or the given draftIds), oldest first, one per second, at most 25 a run; what is left stays approved for the next run.",
  "meetings.approveAndSend": "SENDS EMAIL NOW: approve one proposed meeting and email the prospect its offered times as links; the calendar event is made only when they pick one (chosenTime optional: offer only that time).",
  "meetings.approveAllProposed": "SENDS EMAIL NOW: approve and email every pending meeting proposal with its free offered times; nothing goes on the calendar until each prospect picks (skipped and reported: expired ones, addresses not marked valid, anyone with an earlier declined meeting, and times that are all on a public holiday).",
  // 2026-10-06: in Autonomous this button sends what it finds; the card must say so.
  "meetings.generateProposals": "SENDS EMAIL NOW when Meeting Autopilot is Autonomous: find best-fit prospects and propose meetings; in Autonomous (and with outbound not paused) each invite goes out at once, otherwise the proposals wait for approval.",
  "tasks.sendChatFollowUp": "SENDS EMAIL NOW: approve one chat follow-up task and email the suggested follow-up to the visitor.",
  "tasks.sendAllChatFollowUps": "SENDS EMAIL NOW: approve and send every pending chat follow-up (max 50).",
  "tasks.sendSocialInvite": "SENDS A LINKEDIN INVITE NOW: approve one Social Autopilot invite task (within LinkedIn limits).",
  "tasks.sendAllSocialInvites": "SENDS LINKEDIN INVITES NOW: approve every pending Social Autopilot invite task (stops at the LinkedIn limit).",
};

/**
 * Settings-class READS (owner decision 2026-11-15: "widen reads"). The
 * assistant could not answer "which keys are set up", "who is on the team",
 * "what have we spent this month" or "is anything shared with another
 * workspace", because none of those routers is in ALLOWED_GROUPS. They stay
 * out of it: nothing here can be changed from chat.
 *
 * This is a list of PATHS, not routers, on purpose. Opening a whole router
 * would also open every query added to it later, and these routers sit next
 * to credentials. Each path below was read on 2026-11-15 and returns flags,
 * names, counts or settings, never a secret (the 2026-10-20 audit's safe
 * projections: settingsForMember, safeSendingAccount, redactIntegrationConfig,
 * maskSecret). redactForModel still runs over every result as a second line.
 *
 * Only queries are taken from this list (buildCatalogFrom skips a path whose
 * procedure is a mutation), and each still runs through createCaller under
 * the user's own role, so an admin-only read stays admin-only.
 */
export const READ_ONLY_GROUP = "Settings (read only)";
export const READ_ONLY_PATHS: Record<string, string> = {
  // Workspace and settings
  "workspace.current": "READ ONLY: this workspace's name and the caller's role in it.",
  "workspace.summary": "READ ONLY: record counts for this workspace (people, companies, leads, deals).",
  "workspace.getBranding": "READ ONLY: the workspace's branding (logo, colours, sender name).",
  "settings.get": "READ ONLY: workspace settings: time zone, fiscal year, currency, send window, notification policy, security switches. Changed on Settings (/v2/settings).",
  "settings.getAreSettings": "READ ONLY: Revenue Engine defaults: autonomy mode, daily send cap, auto-approve threshold, channels, source order.",
  "settings.revenue": "READ ONLY: revenue settings (which deal stages count as won or closed).",
  "sendingStatus.current": "READ ONLY: whether outbound is paused for this workspace, and why.",
  "emailAutoSend.getAutoSendSettings": "READ ONLY: the Email AI auto-send dial and its limits.",
  "crmPipelines.list": "READ ONLY: the deal pipelines and their stages.",
  "territories.list": "READ ONLY: sales territories.",
  "crmTerritoryRules.list": "READ ONLY: territory assignment rules.",
  "quota.list": "READ ONLY: quotas set per person and period.",
  "quota.teamSummary": "READ ONLY: the team's quota attainment.",
  "quota.myPacing": "READ ONLY: the caller's own quota pacing.",
  "linkedinLimits.overview": "READ ONLY: LinkedIn daily limits and how much of each is used.",
  "pipelineAlerts.summary": "READ ONLY: pipeline alert counts.",
  "pipelineAlerts.list": "READ ONLY: pipeline alerts (stuck or at-risk deals).",
  "audit.list": "READ ONLY (admin): the audit log: who changed what, and when.",
  // Usage and spend
  "usage.currentMonth": "READ ONLY: this month's AI tokens, emails sent and seats in use.",
  "spend.month": "READ ONLY: this month's AI and vendor spend against the budget.",
  "spend.budgets": "READ ONLY: the monthly budgets set for AI and each vendor, and prospectData: the membership plan's monthly prospect data (limit, used, remaining, resetsOn; null = no plan, nothing counted).",
  "spend.report": "READ ONLY: spend by vendor and feature over a period.",
  // Keys and connections: which are set up, never the keys
  "keyShares.overview": "READ ONLY (admin): which keys this workspace shares with other workspaces, and which it borrows. An admin changes sharing on Settings.",
  "workspaceSharing.settings": "READ ONLY (admin): which groups of settings (company profile, brand, time zone, sending rules, campaign defaults, autopilots, AI models) other workspaces follow from this one, and which this one follows. An admin changes it on Settings, Sharing.",
  "workspaceSharing.followed": "READ ONLY: which groups of this workspace's settings follow another workspace. Those are changed there, not here.",
  "workspaceSharing.mailboxes": "READ ONLY (admin): which mailboxes this workspace shares with other workspaces, and which it borrows. An admin changes sharing on Settings, Sharing.",
  "workspaceSharing.voiceAgents": "READ ONLY (admin): which AI voice agents this workspace shares with other workspaces, and which it borrows. An admin changes sharing on Settings, Sharing.",
  "aiCredentials.get": "READ ONLY: which AI providers are set up, the model each uses and the default provider. Never the key.",
  "integrations.list": "READ ONLY: which integrations are connected. Never their credentials.",
  "apollo.get": "READ ONLY: whether this workspace's own key for one prospect source is set up, and its daily pull cap. Never name the vendor to a member: sources are Source 1, Source 2….",
  "reoon.get": "READ ONLY: whether Reoon email verification is set up and enabled.",
  "quickenrich.get": "READ ONLY: whether this workspace's own key for one prospect source is set up, and its daily pull cap. Never name the vendor to a member: sources are Source 1, Source 2….",
  "prospectSources.describe": "READ ONLY: the prospect sources (Source 1, Source 2…; members never see vendor names), which are connected and what each can do.",
  // Team
  "team.list": "READ ONLY: team members: name, email, role, title, last active, invitation and two-factor status.",
  "team.myPermissions": "READ ONLY: what the caller is permitted to do.",
  "team.getPermissions": "READ ONLY (admin): one member's permissions (memberId from team.list).",
  "team.mfaCoverage": "READ ONLY (admin): how many members have no authenticator app.",
  "workspace.members": "READ ONLY: the workspace's members, for picking an owner or assignee.",
  // Mailboxes and calendars
  "sendingAccounts.list": "READ ONLY: the sending mailboxes: address, status, daily limit, warm-up. Never their passwords.",
  "sendingAccounts.deliverability": "READ ONLY: deliverability by sending mailbox.",
  "senderPools.list": "READ ONLY: sender pools and how many mailboxes each has.",
  "emailSuppressions.summary": "READ ONLY: how many addresses are suppressed, by reason.",
  "calendar.listAccounts": "READ ONLY: the caller's connected calendars and their sync status.",
  // Guidance
  "tours.list": "READ ONLY: the guided tours (find_tours is the tool that offers one).",
};

/**
 * Second line of defence for the settings-class reads: any STRING sitting
 * under a key that names a secret is replaced before the model (and the
 * stored tool digest) sees it. Numbers and booleans pass (`llmTokens` is a
 * count, `hasPassword` a flag), and so do nulls. `masked` is the "••••1234"
 * tail the settings pages show; the model has no use for even that.
 */
const SECRET_KEY = /(password|passwd|secret|token|api_?key|private_?key|signing|masked|encrypted|enc$|hash$|salt|cookie|otp)/i;
/** Keys whose STRING value is hidden but whose object is still walked: a data
 *  source's `credential` is an object saying whether it is connected. */
const SECRET_STRING_KEY = /(credential|webhook|openid)/i;
export function redactForModel(value: unknown, depth = 0): unknown {
  if (depth > 12 || value == null) return value;
  if (Array.isArray(value)) return value.map((v) => redactForModel(v, depth + 1));
  if (typeof value !== "object" || value instanceof Date) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEY.test(k)) {
      if (typeof v === "string") out[k] = v ? "[hidden]" : v;
      else if (v != null && typeof v === "object") out[k] = "[hidden]";
      else out[k] = v;
    } else if (SECRET_STRING_KEY.test(k) && typeof v === "string") {
      out[k] = v ? "[hidden]" : v;
    } else {
      out[k] = redactForModel(v, depth + 1);
    }
  }
  return out;
}

/**
 * The Autonomy Center's Off / Approve / Auto dials that the catalog exposes
 * (2026-09-20). These are real adminWsProcedure setters — the Autonomy Center
 * calls the identical procedures — so the assistant may arm them, but the
 * confirm card has to say WHICH dial, what Auto does unattended, and how wide
 * the write is. Without a sentence here the card read "Run Set autopilot
 * settings (tasks): Tasks: create, complete, snooze, approve drafts. Input:
 * {"mode":"auto"}" and never mentioned that the workspace starts acting
 * without a human.
 *
 * These sentences deliberately avoid the tokens sequence / report / list /
 * create / add / people: searchCatalog gives a hand-described action a x6
 * description weight plus a flat +4 (below), and those are the words the
 * pinned ranking queries are made of.
 */
export const AUTONOMY_DIALS: Record<string, string> = {
  "tasks.setAutopilotSettings": "AUTONOMY DIAL — Task Autopilot (admin only). off = nothing; approval = draft tasks wait for a human; auto = the engine opens tasks unattended, up to the daily cap.",
  "meetings.setAutopilotSettings": "AUTONOMY DIAL — Meeting Autopilot (admin only). off = nothing; approval = proposals wait in the queue for a person to edit and approve; auto = each NEW proposal's invite is sent unattended from the owner's calendar (never double-booked, only 9:00–16:00 workspace time, never without an attendee email; counts as booked only when the prospect accepts). Proposals already queued still need approval.",
  "conversations.setAutopilotSettings": "AUTONOMY DIAL — Conversation Autopilot (admin only). off = nothing; approval = the suggested action waits for a human; auto = inbound replies are classified and acted on unattended. startsDeals: true = an answer classified as willing to meet starts a deal by itself, in any mode.",
  "deals.setAutopilotSettings": "AUTONOMY DIAL — Deal Autopilot (admin only). off = nothing; approval = drafts the next step for a human; auto = writes next step and win-probability onto deals unattended.",
  "chatAgents.setAutopilotSettings": "AUTONOMY DIAL — Chat agent (admin only). Rewrites the mode of EVERY chat agent in the workspace at once. auto = agents answer visitors and book meetings unattended.",
  "chatAgents.setFollowUpSettings": "AUTONOMY DIAL — Chat follow-up (admin only). Rewrites EVERY chat agent in the workspace at once. auto MAILS abandoned visitors with no human in between.",
  "prospects.setSweepSettings": "AUTONOMY DIAL — Enrichment sweep (admin only). auto spends Reoon verification credits unattended every 6h, up to the daily cap.",
  "prospects.setBackfillSettings": "AUTONOMY DIAL — Company backfill (admin only). auto spends the connected LinkedIn account's daily lookup allowance (~100/day) unattended.",
  "are.campaigns.setRoutingSettings": "AUTONOMY DIAL — Campaign routing and proposals (admin only). approval = routing suggestions on the hub; auto routes best-fit matches into campaigns unattended, up to the daily cap.",
  "optimization.setSettings": "AUTONOMY DIAL — Optimisation (admin only). approval = proposals only; auto edits live copy within limits unattended, up to the daily change budget.",
  "are.campaigns.setAllAutonomy": "AUTONOMY DIAL — Revenue Engine autonomy (admin only). Rewrites EVERY non-archived campaign AND the workspace default in one call. batch_approval = a human releases each batch. full is NOT available from chat.",
};

/**
 * Fully-unattended Revenue Engine autonomy is a human's decision on the
 * campaign's own Settings tab, behind the acknowledgement checkbox
 * (ARECampaignDetail.tsx:2967-2970). assistantTools.ts already pins that the
 * purpose-built create_campaign tool can never mint one — but run_action
 * reaches are.campaigns.create / update / setAllAutonomy directly, and
 * are.campaigns.create is a workspaceProcedure, so before 2026-09-20 any rep
 * could mint a live fully-unattended campaign in one confirm and walk around
 * all three guards. `full` puts email in flight with no human (areEngine.ts:938
 * auto-approves at or above the threshold and sequences), and `launch` makes a
 * campaign active the moment it is created.
 */
export function refusesUnattended(path: string, input: unknown): string | null {
  const v = (input ?? {}) as Record<string, unknown>;
  const mode = typeof v.autonomyMode === "string" ? v.autonomyMode : undefined;
  if (path === "are.campaigns.create" || path === "are.campaigns.update") {
    if (mode === "full") return "Fully unattended campaign autonomy is set by a human on the campaign's Settings tab, behind an acknowledgement. I can set batch approval.";
    if (mode && mode !== "batch_approval") return "That autonomy mode is not offered — campaigns run in batch approval, or a human sets full autonomy on the campaign page.";
  }
  if (path === "are.campaigns.create" && v.launch === true) {
    return "I make campaigns as drafts. Activating one is a second, separate confirmation (are.campaigns.setStatus).";
  }
  // Sending to someone who said no before, or for a public holiday, is decided
  // where the card shows which of the two it is.
  if (path === "meetings.approveAndSend" && Array.isArray(v.anyway) && v.anyway.length > 0) {
    return "A proposal to someone who declined before, or with times on a public holiday, is sent anyway only from the Meetings page (/v2/meetings), where the card says what stands against it.";
  }
  if (path === "are.campaigns.setAllAutonomy" && v.mode === "full") {
    return "Switching every campaign to fully unattended is done by an admin on the Autonomy Center (/v2/workflows), not from chat. I can set batch approval.";
  }
  return null;
}

/** Humanise "are.prospects.pushExisting" → "Push existing (Revenue Engine › prospects)". */
export function titleFor(path: string): string {
  const parts = path.split(".");
  const leaf = parts[parts.length - 1];
  const words = leaf.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  const scope = parts.slice(0, -1).join(" › ");
  return `${words.charAt(0).toUpperCase()}${words.slice(1)} (${scope})`;
}

/** Hand-written descriptions for the actions people ask for most. Everything else gets the router's group description. */
export const ACTION_DESCRIPTIONS: Record<string, string> = {
  "search.records": "Find a person, a company or a lead by name, company, email address or domain, in one read: q is what the user typed. Returns each match with the facts on file (title, company, email and its status, phone, location; a company's domain, industry and size). Use it first for 'who is', 'look up', 'find' and 'do we have'.",
  "search.lookup": "Look a name up OUTSIDE this workspace, in LinkedIn and the connected prospect databases, when search.records found nobody: q is the name, kind is person or company (an email or a domain is looked up as its company). Returns each match with its source, whether it is here already, and a save value. Costs one LinkedIn search from the account's daily allowance, so call it once per name, and only when the user wants someone found.",
  "search.createFromLookup": "Save one row that search.lookup found as a record here: pass that row's save value unchanged. A row whose saveCost is above 0 spends that many of the source's credits; say so before proposing it. A record already here is opened, not made twice.",
  // These two avoid the ranking tokens named above AUTONOMY_DIALS.
  "communications.status": "Whether this workspace's email, LinkedIn and AI calls are on, paused or partly paused, since when, and whether this user may change it.",
  "communications.setPaused": "COMMUNICATIONS SWITCH (admin only): pause (disable, turn off) or resume (re-enable, turn back on) all outbound sending. paused=true stops every email, LinkedIn message and invite, meeting invite, chat follow-up and AI call this workspace would send to anyone outside the team, until it is resumed. paused=false resumes them all: held automatic sends go out when the send window is open, and campaigns paused on their own stay paused.",
  "sequences.create": "Create a sequence (draft) with steps: email {subject, body}, wait {days}, task {body}, linkedin_dm {body}, linkedin_invite {note}.",
  "sequences.update": "Edit a sequence's name, description, status or steps.",
  "sequences.bulkEnroll": "Enroll people (prospectIds) into a sequence.",
  "are.campaigns.create": "Create a Revenue Engine campaign (draft unless launch=true).",
  "are.campaigns.update": "Edit a campaign: targeting, sources, prompt, cadence, caps, autonomy mode.",
  "are.campaigns.setStatus": "Set a campaign draft / active / paused / completed.",
  "are.campaigns.approveAllPending": "Approve every enriched, still-pending person in a campaign.",
  "are.prospects.pushExisting": "Add existing people (prospectIds) into a campaign — the Add existing wizard's write path.",
  "are.prospects.approve": "Approve one campaign prospect for sequencing.",
  "are.prospects.bulkApprove": "Approve up to 200 campaign prospects.",
  "are.prospects.bulkReject": "Reject up to 200 campaign prospects with a reason.",
  "are.prospects.generateSequence": "Write (or rewrite with force) one person's campaign sequence.",
  "are.prospects.enrichBatch": "Enrich the next N pending people in a campaign.",
  "recordLists.create": "Create a people or companies list.",
  "recordLists.addMembers": "Add records to a list (recordType prospect | contact | account).",
  "recordLists.removeMember": "Remove one record from a list.",
  "tasks.create": "Create one task (title, type, priority, dueAt, relatedType/relatedId).",
  "tasks.bulkCreateForProspects": "Create the same task for many people.",
  "activities.logCall": "Log a call on a record (disposition, duration, notes).",
  "activities.logMeeting": "Log a meeting on a record.",
  "activities.addNote": "Add a note to a record.",
  "meetings.create": "Create a meeting record manually.",
  "meetings.propose": "Draft a meeting proposal for a prospect (lands in the approval queue). Refused unless the address is marked valid.",
  "meetings.dismissProposals": "Dismiss proposed meetings (ids). Sends nothing. The autopilot leaves them out afterwards; restoreProposals puts them back.",
  "meetings.restoreProposals": "Put dismissed meeting proposals (ids) back in the approval queue. Sends nothing.",
  "meetings.reschedule": "Move a scheduled meeting.",
  "meetings.complete": "Mark a meeting completed with a disposition.",
  "opportunities.create": "Create a deal on an account.",
  "opportunities.update": "Update a deal (stage, value, close date, probability, next step).",
  "leads.create": "Create a lead.",
  "leads.convert": "Convert a lead into an account and a contact (an existing match is used unless told otherwise), and a deal only when createOpportunity is set, at the value given.",
  "prospects.create": "Create a person record.",
  "prospects.update": "Update a person's fields.",
  "prospects.promoteToLead": "Turn a person into a lead.",
  "reports.run": "Run a report spec (object, columns, filters, groupBy, aggregate, sort, limit) and get rows.",
  "reports.save": "Save a report spec under a name.",
  "reports.setSchedule": "Email a saved report daily / weekly / monthly to recipients.",
  "segments.create": "Create a rule-based audience.",
  "proposals.create": "Create a client proposal.",
  "quotes.create": "Create a quote on a deal.",
  "workflows.create": "Create a workflow rule (trigger, conditions, actions).",
  "chatAgents.create": "Create a website chat agent.",
  "forms.create": "Create a lead-capture form.",
  "landingPages.create": "Create a landing page.",
  "personas.create": "Create a buyer persona.",
  "brandVoice.save": "Update the brand voice.",
  "conversations.applyAction": "Apply the AI's suggested action to one reply (may propose a meeting).",
  "conversations.markHandled": "Mark a reply handled.",
  "optimization.approve": "Apply or record one optimisation recommendation.",
  "workflowsAi.applySuggestion": "Turn one AI workflow suggestion into a rule.",
  // Not an Off/Approve/Auto dial (so not in AUTONOMY_DIALS — there are many
  // rules, and labelling each one a dial floods the ranking for "workflow"),
  // but an enabled rule still acts with no human in between. Say so.
  "workflows.toggle": "Enable or disable ONE workflow rule. An enabled rule fires on its trigger with no human in between.",
  "prospects.runSweep": "Run an enrichment sweep now — SPENDS Reoon verification credits immediately, bounded by the limit given.",
  "bookingLinks.update": "Edit your booking link (title, duration, window, timezone, whether it takes bookings on public holidays).",
  "research.markets.list": "Read every research market with its sectors and their status (draft, researched, verified).",
  "research.sectors.get": "Read one research sector in full: buyers and pains, targeting, messaging (lead with, never say, vocabulary) and market facts. Only a Researched or Verified sector reaches the AI writers.",
  "research.writers.view": "Show which research the AI writers would use for a recipient (by email, or by job title and industry) and the exact text they are given, with the reason it matched.",
};

type ProcedureLike = { _def?: { type?: string; inputs?: unknown[] } };
type RouterLike = { _def?: { procedures?: Record<string, ProcedureLike> } };

let cache: CatalogEntry[] | null = null;

/** Build (once) the catalog from a router instance. Exported for tests. */
export function buildCatalogFrom(router: RouterLike): CatalogEntry[] {
  const procs = router._def?.procedures ?? {};
  const out: CatalogEntry[] = [];
  for (const path of Object.keys(procs).sort()) {
    const proc = procs[path];
    const type = proc?._def?.type;
    if (type !== "query" && type !== "mutation") continue;
    const root = path.split(".")[0];
    const sends = path in SEND_ALLOWLIST;
    // A settings-class read: by exact path, a query, in a router that is not otherwise open.
    const readOnly = !ALLOWED_GROUPS[root] && !sends && path in READ_ONLY_PATHS;
    if (readOnly && type !== "query") continue;
    const allow = ALLOWED_GROUPS[root]
      ?? (sends ? { group: "Outreach", description: "Approval-queue sends" } : undefined)
      ?? (readOnly ? { group: READ_ONLY_GROUP, description: "Settings, usage, keys, team and mailboxes, read only" } : undefined);
    if (!allow) continue;
    const leaf = path.split(".").pop() ?? "";
    if (!sends && !readOnly && (DENY_LEAF.test(leaf) || DENY_PATH.test(path))) continue;
    const zodInput = (proc._def?.inputs ?? [])[0] as z.ZodTypeAny | undefined;
    let inputSchema: Record<string, unknown> = { type: "object", additionalProperties: true, description: "Untyped input — pass what the page would" };
    if (zodInput) {
      try {
        const js = z.toJSONSchema(zodInput, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
        delete js.$schema;
        inputSchema = js;
      } catch {
        // Leave the permissive schema; the zod gate still validates at confirm time.
      }
    }
    out.push({
      path,
      kind: type,
      group: allow.group,
      title: titleFor(path),
      description: SEND_ALLOWLIST[path] ?? AUTONOMY_DIALS[path] ?? ACTION_DESCRIPTIONS[path] ?? (readOnly ? READ_ONLY_PATHS[path] : undefined) ?? `${allow.description}.`,
      inputSchema,
      parse: (input: unknown) => (zodInput ? zodInput.parse(input ?? {}) : input),
      sends,
      readOnly,
    });
  }
  return out;
}

export async function getActionCatalog(): Promise<CatalogEntry[]> {
  if (cache) return cache;
  // Dynamic import breaks the routers.ts ⇄ assistant cycle.
  const { appRouter } = await import("../routers");
  cache = buildCatalogFrom(appRouter as unknown as RouterLike);
  return cache;
}

export async function getAction(path: string): Promise<CatalogEntry | undefined> {
  return (await getActionCatalog()).find((a) => a.path === path);
}

/** Token-scored search over path, title, description and group. */
export function searchCatalog(catalog: CatalogEntry[], query: string | undefined, group?: string, limit = 15): CatalogEntry[] {
  let rows = catalog;
  if (group) rows = rows.filter((a) => a.group.toLowerCase() === group.toLowerCase());
  if (!query || !query.trim()) return rows.slice(0, limit);
  // Stopwords and two-letter tokens ("to" is inside "into", "restore",
  // "into a campaign") otherwise match every boilerplate description.
  const STOP = new Set(["the", "and", "for", "with", "into", "from", "all", "this", "that", "them", "they", "their", "new", "one", "some", "every"]);
  const tokens = Array.from(new Set((query.toLowerCase().match(/[a-z][a-z0-9]{2,}/g) ?? []).filter((t) => !STOP.has(t))));
  const scored = rows.map((a) => {
    const path = a.path.toLowerCase();
    const title = a.title.toLowerCase();
    const desc = a.description.toLowerCase();
    // Hand-described actions are the ones people ask for in plain words, so
    // their description words carry real signal; a router-group boilerplate
    // description ("Autonomous campaigns: create, update, …") matches every
    // sibling procedure equally and must not outrank them.
    const described = !!ACTION_DESCRIPTIONS[a.path] || !!AUTONOMY_DIALS[a.path] || a.sends || a.readOnly;
    let score = 0;
    for (const t of tokens) {
      if (path.includes(t)) score += 4;
      if (title.includes(t)) score += 3;
      if (desc.includes(t)) score += described ? 6 : 1;
      if (a.group.toLowerCase().includes(t)) score += 1;
    }
    if (score > 0 && described) score += 4;
    return { a, score };
  }).filter((x) => x.score > 0).sort((x, y) => y.score - x.score);
  return scored.slice(0, limit).map((x) => x.a);
}

/** Compact catalog row for the model (schema included so it can fill inputs). */
export function catalogRowForModel(a: CatalogEntry) {
  return { path: a.path, kind: a.kind, group: a.group, title: a.title, description: a.description, input: a.inputSchema };
}

/**
 * Confirmation-card sentence for a generic action. Arming a dial is the one
 * class of action whose consequence is not in the action itself but in
 * everything the workspace does afterwards, so the card leads with it — and
 * louder still when the value asked for is the unattended one.
 */
export function describeGenericAction(a: CatalogEntry, input: unknown): string {
  const args = JSON.stringify(input ?? {});
  const short = args.length > 300 ? `${args.slice(0, 300)}…` : args;
  const v = (input ?? {}) as Record<string, unknown>;
  const unattended = v.mode === "auto" || v.mode === "full" || v.autonomyMode === "full";
  if (a.path === COMMUNICATIONS_SWITCH_PATH) {
    // The card says what stops or starts, in the words the app's own confirm uses.
    return v.paused === false
      ? `⚠ Resumes ALL communications — ${COMMUNICATIONS_RESUME_EFFECT}`
      : `⚠ Pauses ALL communications — ${COMMUNICATIONS_PAUSE_EFFECT}`;
  }
  const prefix = a.sends
    ? "⚠ Sends now — "
    : AUTONOMY_DIALS[a.path]
      ? (unattended ? "⚠⚠ Turns on UNATTENDED action — " : "⚠ Changes an autonomy dial — ")
      : "";
  return `${prefix}Run ${a.title}: ${a.description} Input: ${short}`;
}

/**
 * Walk a dotted path on the tRPC caller and invoke it.
 *
 * A tRPC caller is a proxy over a FUNCTION at every level (createRecursiveProxy),
 * so `typeof caller` is "function", not "object". Until 2026-11-15 this walk
 * stepped only through objects, gave up on the first segment, and every
 * catalog action, read or write, ended in "Unknown procedure". The paths are
 * safe to walk either way: getAction has already matched the path against the
 * catalog before this is called.
 */
export async function invokeCallerPath(caller: unknown, path: string, input: unknown): Promise<unknown> {
  const walkable = (o: unknown): o is Record<string, unknown> => o != null && (typeof o === "object" || typeof o === "function");
  const fn = path.split(".").reduce<unknown>((o, k) => (walkable(o) ? o[k] : undefined), caller);
  if (typeof fn !== "function") throw new Error(`Unknown procedure ${path}`);
  return (fn as (i: unknown) => Promise<unknown>)(input);
}
