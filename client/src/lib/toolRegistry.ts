/**
 * toolRegistry — the ONE list of every destination in the product.
 *
 * Three surfaces render from this registry and may not maintain their own
 * copies (that is how the app ended up with two nav systems and 44 rail
 * items nobody could hold in their head):
 *   - the sidebar rail (only entries flagged `primary`)
 *   - the All Tools page, /v2/library (one card per page, grouped, searchable)
 *   - the Cmd+K command palette (everything, fuzzy-searched)
 *
 * `primary` is a budget, not an honor: the rail exists for the daily loop
 * (what needs me → what did the machine do → the handful of places I act).
 * Everything else is one keystroke away in the palette and one click away
 * on All Tools — demoted, not deleted.
 *
 * GROUPS ARE THE STEPS OF THE WORK (owner, 2026-12-06: "go ahead with step 1"
 * of the layout review). Find → Capture → Engage → Close → Automate and
 * measure, under the three daily links, then Settings and help. This replaces
 * the 2026-09-02 grouping by product (Prospecting, CRM, Outreach, Proposals,
 * Dialer, Customer Success), whose single-link sections and product names
 * the review found harder to learn than steps named as verbs.
 *
 * ONE CARD PER PAGE. An entry with `tabOf` is a tab, a saved filter or a strip
 * link of another page: All Tools lists it as a link on that page's card, not
 * as a card of its own, and Ctrl+K still finds it by name. Ten cards used to
 * open a page another card already opened.
 *
 * A LABEL IS WHAT THE PAGE IS HEADED. A card or rail row named one thing that
 * opens a page headed another reads as a broken link; the headings were
 * changed to match in the same step.
 */
import type { LucideIcon } from "lucide-react";
import {
  Activity, AlertTriangle, BarChart3, Bell, BookOpen, Bot, Building2, CalendarClock,
  CalendarDays, ClipboardCheck, ClipboardList, Database, FileText,
  Filter, GitFork, Globe, Heart, HeartPulse, HelpCircle, Home, Inbox, KanbanSquare, Magnet,
  LayoutDashboard, LayoutTemplate, Linkedin, ListChecks, Mail, MailOpen, MailWarning, Megaphone,
  MessageSquare, Mic2, Network, NotebookPen, Package, PenLine, Phone, PieChart, Plug,
  Radar, Search, Send, Settings, Share2, ShieldCheck, Sparkles, Target,
  Telescope, TrendingUp, Upload, Users, Workflow, Wrench,
} from "lucide-react";

export type ToolGroup =
  | "Daily"
  | "Find"
  | "Capture"
  | "Engage"
  | "Close"
  | "Automate and measure"
  | "Settings and help";

export interface Tool {
  href: string;
  label: string;
  icon: LucideIcon;
  group: ToolGroup;
  /** One-line answer to "when do I come here?" — shown on All Tools cards. */
  description: string;
  /** Extra search terms for the palette (synonyms, old names). */
  keywords?: string[];
  adminOnly?: boolean;
  /** Appears in the sidebar rail. Keep this list SHORT — it is the budget. */
  primary?: boolean;
  /**
   * The href of the page this one is a tab, filter or strip link of. All Tools
   * shows it as a link on that page's card; it has no card of its own.
   */
  tabOf?: string;
}

export const TOOL_GROUPS: ToolGroup[] = [
  "Daily",
  "Find",
  "Capture",
  "Engage",
  "Close",
  "Automate and measure",
  "Settings and help",
];

export const TOOLS: Tool[] = [
  /* ── Daily — the three links above the modules ─────────────────────────── */
  { href: "/v2/home", label: "Home", icon: Home, group: "Daily", primary: true,
    description: "What needs you, what the autopilots did, and today's numbers — or your week, or the pipeline dashboard, whichever you set as home." },
  { href: "/v2/home?view=week", label: "This week", icon: CalendarDays, group: "Daily", tabOf: "/v2/home",
    description: "Your week by day: what is overdue and due, meetings, who waits for an answer, and what moved in the pipeline. A manager can open anybody's. Home's This week view.", keywords: ["week", "weekly plan", "agenda", "my week", "planner", "due this week"] },
  // One home since 2026-11-08 (U33): the Dashboard is Home's Pipeline view. Off
  // the rail since 2026-12-06 (layout step 1): Home opens it with one click.
  { href: "/v2/home?view=pipeline", label: "Pipeline dashboard", icon: LayoutDashboard, group: "Daily", tabOf: "/v2/home",
    description: "Pipeline at a glance — revenue, win/loss, stage funnel, top reps, recent deals. Home's Pipeline view.", keywords: ["dashboard", "overview", "kpi", "home screen", "revenue"] },
  // One reply workspace (audit 2026-10-20, F25): Inbox, My Mailbox,
  // Conversations and Unified Inbox were four entries for four pages; they
  // are tabs of this one now, and their old paths redirect to it.
  { href: "/v2/inbox", label: "Inbox", icon: Inbox, group: "Daily", primary: true,
    description: "Every reply and message: replies with what to do next, your mailbox, LinkedIn and social, calls and notifications.",
    keywords: ["notifications", "mailbox", "my mailbox", "email", "compose", "reply", "conversations", "replies", "unified inbox", "linkedin", "whatsapp", "multichannel"] },
  // Tasks carry the Task Autopilot's proposals: a daily surface, so it sits
  // with Home and Inbox (it was under CRM).
  { href: "/v2/tasks", label: "Tasks", icon: ListChecks, group: "Daily", primary: true,
    description: "Your to-dos, including AI-proposed drafts." },
  // Elsie is the button in the top bar on every page (and Ctrl+J), so she has
  // no rail row; this entry keeps her full page findable by name.
  { href: "/v2/ai-assistant", label: "Elsie", icon: Sparkles, group: "Daily",
    description: "Your guide and assistant: ask anything, get shown around a page, or have a job done after you confirm. Also the Elsie button in the top bar.", keywords: ["ai assistant", "assistant", "chat", "guide", "help"] },

  /* ── Find — everyone you could talk to ─────────────────────────────────── */
  // People and Leads stay two lists on purpose (audit X6.3, 2026-11-08): People
  // is the person database, a lead an inbound enquiry still to qualify.
  { href: "/v2/people", label: "People", icon: Users, group: "Find", primary: true,
    description: "Everyone in the workspace on the Saved tab, and people in your prospect sources who are not here yet on Net new. Inbound enquiries are Leads.", keywords: ["contacts", "prospects", "find people", "saved"] },
  // LAYOUT STEP 2 (owner, 2026-12-06): one place to find a person. Find
  // prospects (a Data tools tab, on the rail by name in step 1), Source search
  // (another Data tools tab) and the name dialog are People's Net new tab.
  // Their old names stay as keywords, so Ctrl+K still finds them.
  { href: "/v2/people?tab=net-new", label: "Net new", icon: Radar, group: "Find", tabOf: "/v2/people",
    description: "People in your prospect sources who are not in the workspace yet: by name, by role and place, or by web discovery. Looking is free where the source allows; a save that spends asks first.",
    keywords: ["find prospects", "source search", "look up by name", "prospect sources", "discovery", "scraper", "apollo", "warmysender", "quickenrich", "leadocean", "vendor", "waterfall", "linkedin search"] },
  { href: "/v2/companies", label: "Companies", icon: Building2, group: "Find", primary: true,
    description: "Every company record with its people and activity, Relationships for how each live one is doing, and Mindmaps for account maps, as tabs.", keywords: ["accounts", "find companies", "mindmaps", "account maps"] },
  { href: "/v2/companies/relationships", label: "Relationships", icon: HeartPulse, group: "Find", tabOf: "/v2/companies",
    description: "Companies with an open deal, a contract or a recent conversation, scored on contact, deals and proposals: the weakest first, and what to do about each.", keywords: ["relationship health", "going quiet", "at risk", "score", "customers", "follow up"] },
  // A card with no sidebar row until 2026-12-07, briefly a tab of Research the
  // same day; a tab of Companies now (owner: "move Mindmaps to Companies
  // instead"). /mindmaps redirects; a map's canvas keeps /mindmaps/:id.
  { href: "/v2/companies/mindmaps", label: "Mindmaps", icon: GitFork, group: "Find", tabOf: "/v2/companies",
    description: "Account maps: org charts, buying committees and deal plans, with tasks and notes made from them.", keywords: ["mind map", "canvas", "planning", "account map", "buying committee", "org chart"] },
  // Lists, Segments and Auto-enroll rules are one page with tabs (2026-12-07):
  // Segments was a card with no sidebar row (pages/usip/ListsHub).
  { href: "/v2/lists", label: "Lists", icon: ListChecks, group: "Find", primary: true,
    description: "Who you target: lists you keep by hand, segments that stay current, and the rules that enrol a segment into a sequence, as tabs.", keywords: ["segments", "audience"] },
  // Saved People / Saved Companies were the Lists page filtered by type —
  // same router, same detail page. Folded into Lists (phase 4); the old
  // routes redirect with the type preserved.
  { href: "/v2/lists?type=people", label: "Saved people", icon: Users, group: "Find", tabOf: "/v2/lists",
    description: "Your people lists — bookmarked while sourcing.", keywords: ["bookmarks", "lists"] },
  { href: "/v2/lists?type=companies", label: "Saved companies", icon: Building2, group: "Find", tabOf: "/v2/lists",
    description: "Your company lists — bookmarked while sourcing.", keywords: ["bookmarks", "lists"] },
  // Renamed from Data Enrichment (layout step 1): finding people leaves it in
  // step 2; what stays is enrich, import and data health.
  { href: "/v2/data-enrichment", label: "Data tools", icon: Database, group: "Find", primary: true,
    description: "Fill in missing emails, titles and companies, import a CSV or LinkedIn profile URLs, and check data health.", keywords: ["data enrichment", "enrich", "quickenrich", "linkedin", "prospect"] },
  // Folded into Data Enrichment (2026-08-21); Ctrl+K still finds it by name.
  { href: "/v2/data-enrichment?tab=import-contacts", label: "Import contacts", icon: Upload, group: "Find", tabOf: "/v2/data-enrichment",
    description: "Bring in a CSV of people or prospects.", keywords: ["csv", "upload"] },
  // Folded into Data Enrichment (phase 4, 2026-09-02): the standalone page
  // read the same query as the Data-health tab. The route stays for the
  // scheduled-jobs builder the tab links out to.
  { href: "/v2/data-enrichment?tab=data-health-center", label: "Data health", icon: BarChart3, group: "Find", tabOf: "/v2/data-enrichment",
    description: "Duplicates, gaps, and import-mapping audits.", keywords: ["data quality", "duplicates"] },
  // A card of its own at /v2/data-enrichment/linkedin until 2026-12-07; a tab
  // of Data tools now, and the old address redirects to it.
  { href: "/v2/data-enrichment?tab=linkedin-import", label: "LinkedIn import", icon: Linkedin, group: "Find", tabOf: "/v2/data-enrichment",
    description: "Paste or upload LinkedIn profile URLs to enrich and match to People.", keywords: ["linkedin enrichment import", "linkedin", "csv", "urls", "unipile", "enrich"] },
  // A segment is a list that stays current, and its auto-enroll rules are the
  // one thing that reads it: both are tabs of Lists since 2026-12-07 (Segments
  // was a card with no sidebar row). /segments and /segment-rules redirect.
  { href: "/v2/lists/segments", label: "Segments", icon: Filter, group: "Find", tabOf: "/v2/lists",
    description: "Rules that pick people from People and stay current, used by auto-enroll rules.", keywords: ["audience", "marketing", "saved filters"] },
  { href: "/v2/lists/auto-enroll", label: "Auto-enroll rules", icon: GitFork, group: "Find", tabOf: "/v2/lists",
    description: "Enrol the people a segment matches into a sequence, every hour.", keywords: ["segment rules", "auto-enroll", "automation"] },

  /* ── Capture — everyone who came to you ────────────────────────────────── */
  // Inbound capture: a visitor, a form fill, a chat is a person arriving
  // instead of a person found. Five rail rows in layout step 1; one Inbound
  // page with tabs since step 4 (pages/usip/InboundHub), and the old
  // addresses redirect to the tabs (lib/moduleRoutes).
  { href: "/v2/inbound", label: "Inbound", icon: Magnet, group: "Capture", primary: true,
    description: "Everyone who came to you: leads, website visitors, forms, landing pages and chat agents, as tabs.", keywords: ["capture", "inbound"] },
  { href: "/v2/inbound/leads", label: "Leads", icon: Target, group: "Capture", tabOf: "/v2/inbound",
    description: "Inbound enquiries awaiting qualification — scored and routed. Not the person database: that is People." },
  { href: "/v2/inbound/website-visitors", label: "Website visitors", icon: Globe, group: "Capture", tabOf: "/v2/inbound",
    description: "Companies identified on your site.", keywords: ["inbound"] },
  { href: "/v2/inbound/forms", label: "Forms", icon: FileText, group: "Capture", tabOf: "/v2/inbound",
    description: "Embeddable lead-capture forms.", keywords: ["inbound"] },
  { href: "/v2/inbound/landing-pages", label: "Landing pages", icon: LayoutTemplate, group: "Capture", tabOf: "/v2/inbound", adminOnly: true,
    description: "Hosted pages with lead capture at /l/your-slug.", keywords: ["inbound"] },
  { href: "/v2/inbound/chat-agents", label: "Chat agents", icon: MessageSquare, group: "Capture", tabOf: "/v2/inbound", adminOnly: true,
    description: "AI chat widgets that qualify and book meetings.", keywords: ["inbound"] },

  /* ── Engage — everything you send ──────────────────────────────────────── */
  // The campaign list is where the owner lives (2026-09-04). The engine's hub,
  // approvals and settings are its strip, so they are links on its card.
  { href: "/are/campaigns", label: "Campaigns", icon: Megaphone, group: "Engage", primary: true,
    description: "Every campaign — targeting, copy, prospects, funnel — and the engine that runs them.", keywords: ["are", "revenue engine", "autonomous", "sequences"] },
  { href: "/are", label: "Revenue Engine", icon: Bot, group: "Engage", tabOf: "/are/campaigns",
    description: "The engine at a glance: funnel, agents, active campaigns, live signals, campaigns it proposes.", keywords: ["overview", "are", "hub", "autonomous", "command centre"] },
  { href: "/are/approvals", label: "Approvals", icon: ClipboardCheck, group: "Engage", tabOf: "/are/campaigns",
    description: "Every enriched prospect waiting for a decision, in every campaign.", keywords: ["approve", "review", "queue", "are"] },
  { href: "/are/settings", label: "Revenue Engine settings", icon: Wrench, group: "Engage", tabOf: "/are/campaigns",
    description: "Defaults for new campaigns: scoring, the prospect sources and their order, automation.", keywords: ["campaign settings", "sources", "checking order", "scoring"] },
  { href: "/playbooks", label: "Playbooks", icon: NotebookPen, group: "Engage", primary: true,
    description: "Ready-made starting points: pick one, see who it reaches, get a draft to review.", keywords: ["templates", "ready-made", "plays", "opened", "changed jobs", "event", "follow up"] },
  { href: "/v2/sequences", label: "Sequences", icon: Activity, group: "Engage", primary: true,
    description: "Multi-step outreach flows with one fixed message per step." },
  { href: "/v2/emails", label: "Emails", icon: Mail, group: "Engage", primary: true,
    description: "Every email in and out — sent, drafted, queued, replied.", keywords: ["drafts", "approve"] },
  // Both were views of the same drafts table as Emails (phase 4): they are
  // saved filters of it now.
  { href: "/v2/emails?status=awaiting&source=ai_draft", label: "AI drafts to approve", icon: Sparkles, group: "Engage", tabOf: "/v2/emails",
    description: "AI-written outreach waiting for your approval.", keywords: ["ai pipeline", "approve", "queue", "drafts"] },
  { href: "/v2/emails?status=awaiting&source=sequence", label: "Sequence drafts to review", icon: FileText, group: "Engage", tabOf: "/v2/emails",
    description: "Sequence drafts waiting for review.", keywords: ["email drafts", "drafts", "review"] },
  { href: "/v2/calls", label: "Calls", icon: Phone, group: "Engage", primary: true,
    description: "Call queue, outcomes, voice agents, and AI call summaries.", keywords: ["telemarketing", "dialer", "voice"] },
  // Renamed from Social (layout step 1): it is LinkedIn only, and the page was
  // headed "LinkedIn Network".
  { href: "/social", label: "LinkedIn", icon: Share2, group: "Engage", primary: true,
    description: "LinkedIn outreach: invites, DMs, and replies.", keywords: ["social", "linkedin network", "multichannel"] },

  /* ── Close — everything after a yes ────────────────────────────────────── */
  { href: "/v2/meetings", label: "Meetings", icon: CalendarDays, group: "Close", primary: true,
    description: "Booked and proposed meetings; approve AI proposals.", keywords: ["demo"] },
  // Off the rail since layout step 1; the Calendar tab of Meetings since step 4.
  { href: "/v2/meetings/calendar", label: "Calendar", icon: CalendarDays, group: "Close", tabOf: "/v2/meetings",
    description: "Your schedule, synced with your calendar provider.", keywords: ["my calendar", "calendar", "schedule"] },
  // THE deal board since 2026-11-08 (audit U13): /v2/deals folded in here and
  // redirects. The owner asked for it back on 2026-09-20 ("bring back the
  // traditional Sales Pipeline page"); it is the only place you can create an
  // opportunity, run the weighted forecast, export the board, or switch
  // between configured pipelines. Labelled as its page is headed.
  { href: "/pipeline", label: "Pipeline", icon: TrendingUp, group: "Close", primary: true,
    description: "Every deal by stage — the Deal Autopilot and at-risk alerts, the weighted forecast, owner and close-date filters, CSV export, and where you add an opportunity.",
    keywords: ["sales pipeline", "deals", "forecast", "opportunities", "stages", "pipeline", "weighted", "export", "autopilot", "kanban", "board"] },
  // The alerts strip on the board shows the same rows (phase 4); the route
  // stays for its in-page deal actions.
  // One forecast (2026-12-07): the board's Forecast view holds the call by
  // fiscal period and the weighted pipeline. /forecast redirects to it.
  { href: "/pipeline?view=forecast", label: "Forecast", icon: BarChart3, group: "Close", tabOf: "/pipeline",
    description: "The forecast call by fiscal quarter (commit, best case, quota pacing per rep) and the weighted pipeline with AI commentary.", keywords: ["quarter", "commit", "best case", "forecast call", "weighted forecast"] },
  { href: "/pipeline#alerts", label: "Pipeline alerts", icon: AlertTriangle, group: "Close", tabOf: "/pipeline",
    description: "Stuck-deal and at-risk warnings — the strip at the top of the deal board.", keywords: ["stuck", "at risk"] },
  // There is no electronic signing (audit 2026-10-20, R79): the client
  // accepts from their portal link. Quotes folded into proposals (F34).
  { href: "/proposals", label: "Proposals", icon: ClipboardList, group: "Close", primary: true,
    description: "Client-facing proposals, with their versioned pricing, and portal links the client accepts from.", keywords: ["quotes"] },
  { href: "/products", label: "Product catalog", icon: Package, group: "Close", tabOf: "/proposals",
    description: "What you sell: what each product does, costs and who it is for. Campaigns, quotes and proposals use it.", keywords: ["products", "services", "sku", "price"] },
  { href: "/proposals/library", label: "Proposal library", icon: BookOpen, group: "Close", tabOf: "/proposals",
    description: "Case studies, services, team bios and standing instructions the AI uses to draft proposal sections.", keywords: ["case studies", "boilerplate", "content library", "bios"] },
  { href: "/customers", label: "Customers", icon: Heart, group: "Close", primary: true,
    description: "Won accounts — health, notes, and expansion.", keywords: ["customer success", "accounts"] },
  { href: "/renewals", label: "Renewals", icon: CalendarClock, group: "Close", tabOf: "/customers",
    description: "Renewal board — columns derived from the contract end date." },
  { href: "/qbrs", label: "QBRs", icon: ClipboardCheck, group: "Close", tabOf: "/customers",
    description: "Quarterly business review prep and history.", keywords: ["quarterly business review"] },

  /* ── Automate and measure — what runs by itself, what the AI knows, results ── */
  // Renamed from Autonomy Center (layout step 1) and put on the rail: every
  // Off / Approve / Auto dial in one place, and it was reachable only by search.
  { href: "/v2/workflows", label: "Autopilots", icon: Workflow, group: "Automate and measure", primary: true,
    description: "Every Off / Approve / Auto dial in one place, with the workflow and auto-enroll rules.", keywords: ["autonomy center", "autopilot", "autonomy", "dials"] },
  { href: "/workflows", label: "Workflow rules", icon: GitFork, group: "Automate and measure", tabOf: "/v2/workflows",
    description: "If-this-then-that automations on CRM events.", keywords: ["workflow automation", "rules", "triggers"] },
  // Research (owner plan 2026-10-14): the markets and sectors a workspace
  // sells into, with Personas and the ICP on its strip.
  { href: "/research", label: "Research", icon: Telescope, group: "Automate and measure", primary: true,
    description: "The markets and sectors you sell into: who buys, what they need, how to talk to them. Personas and the ICP are its tabs.", keywords: ["markets", "sectors", "industries", "icp", "personas", "targeting"] },
  { href: "/personas", label: "Personas", icon: Users, group: "Automate and measure", tabOf: "/research",
    description: "The buyers you write to.", keywords: ["ai", "buyers", "research"] },
  { href: "/are/icp", label: "ICP Agent", icon: Target, group: "Automate and measure", tabOf: "/research",
    description: "Your ideal customer profile, learned from won and lost deals.", keywords: ["ai", "targeting", "research", "icp"] },
  // One Analytics page with tabs since layout step 4 (pages/usip/AnalyticsHub):
  // Overview, Campaign results, Email, Reports, Dashboards and Quota. The old
  // addresses redirect to the tabs (lib/moduleRoutes).
  { href: "/v2/analytics", label: "Analytics", icon: BarChart3, group: "Automate and measure", primary: true,
    description: "Cross-channel outreach and pipeline analytics: the one funnel, with campaign results, email, reports, dashboards and quota as tabs." },
  { href: "/v2/analytics/reports", label: "Reports", icon: FileText, group: "Automate and measure", tabOf: "/v2/analytics",
    description: "Row-level reports over any object, exportable." },
  { href: "/v2/analytics/dashboards", label: "Dashboards", icon: PieChart, group: "Automate and measure", tabOf: "/v2/analytics",
    description: "Build your own CRM metric dashboards." },
  { href: "/v2/analytics/quota", label: "Quota", icon: Target, group: "Automate and measure", tabOf: "/v2/analytics",
    description: "Revenue, deal and activity quotas per rep and period, with attainment and a pace marker.", keywords: ["quota management", "quota", "targets", "attainment", "pace"] },
  { href: "/v2/analytics/monday-brief", label: "Monday brief", icon: Target, group: "Automate and measure", tabOf: "/v2/analytics",
    description: "Last week's numbers, relationships going quiet, this week's deadlines and everyone's top three; drafted to you for review.", keywords: ["monday brief", "weekly brief", "weekly summary", "digest"] },
  // Renamed from Engine Performance (layout step 1): the page was headed
  // "What's Working", and it is what the campaigns sent, booked and learned.
  { href: "/v2/analytics/campaign-results", label: "Campaign results", icon: BarChart3, group: "Automate and measure", tabOf: "/v2/analytics",
    description: "What the campaigns sent, booked, and learned.", keywords: ["engine performance", "what's working", "are"] },
  // The Email tab became the Email section of Overview (2026-12-07).
  { href: "/v2/analytics#email", label: "Email", icon: Mail, group: "Automate and measure", tabOf: "/v2/analytics",
    description: "The Email section of Overview: sends, opens, clicks, replies and bounces, by send path and per send.", keywords: ["email analytics", "bounces", "opens"] },

  /* ── Settings and help ─────────────────────────────────────────────────── */
  { href: "/v2/settings", label: "Settings", icon: Settings, group: "Settings and help",
    description: "Every setting in one place, in seven groups: you, workspace and team, sending, data and sources, AI, sales setup, billing.", keywords: ["preferences", "api keys", "admin settings"] },
  { href: "/v2/settings/notifications", label: "Notifications", icon: Bell, group: "Settings and help", tabOf: "/v2/settings",
    description: "Mute any event per channel, for you only." , keywords: ["notifications", "mute", "email", "notification preferences"] },
  { href: "/v2/settings/users-teams", label: "Users and teams", icon: Users, group: "Settings and help", tabOf: "/v2/settings",
    description: "Members, roles, invitations and activation links.", keywords: ["team", "members", "invite", "users", "workspace team"] },
  { href: "/v2/settings/scim", label: "SCIM provisioning", icon: ShieldCheck, group: "Settings and help", tabOf: "/v2/settings", adminOnly: true,
    description: "Sync users and groups from your identity provider.", keywords: ["okta", "azure", "sso", "provisioning"] },
  { href: "/v2/settings/system-activity", label: "Audit log", icon: Activity, group: "Settings and help", tabOf: "/v2/settings", adminOnly: true,
    description: "Who changed what, when." },
  // Layout step 3 (2026-12-06): every configuration page is a section of
  // the Settings hub, so each is listed on the Settings card, not a card of
  // its own, and its old address redirects (lib/settingsRoutes.ts).
  { href: "/v2/settings/sending-accounts", label: "Sending accounts", icon: Mail, group: "Settings and help", tabOf: "/v2/settings",
    description: "Every account that sends, from any provider, with a connection test.", keywords: ["email sending", "sendgrid", "smtp", "mailboxes"] },
  { href: "/v2/settings/sender-pools", label: "Sender pools", icon: Network, group: "Settings and help", tabOf: "/v2/settings",
    description: "Rotate campaign sends across multiple senders." },
  { href: "/v2/settings/deliverability", label: "Deliverability", icon: MailWarning, group: "Settings and help", tabOf: "/v2/settings",
    description: "Domain health, warmup, bounce and spam monitoring.", keywords: ["deliverability", "warmup", "dns", "deliverability suite"] },
  { href: "/v2/settings/suppressions", label: "Suppressions", icon: ShieldCheck, group: "Settings and help", tabOf: "/v2/settings",
    description: "Unsubscribes and do-not-contact addresses.", keywords: ["opt-outs", "unsubscribe", "do not contact"] },
  { href: "/v2/settings/connected-accounts", label: "Connected accounts", icon: Plug, group: "Settings and help", tabOf: "/v2/settings",
    description: "OAuth links: mailboxes, calendars, LinkedIn.", keywords: ["connected accounts"] },
  // A rail row from 2026-09-22 (the day LinkedIn paused search on the owner's
  // account) until layout step 1; the LinkedIn page's strip reaches it.
  { href: "/v2/settings/linkedin-limits", label: "LinkedIn limits", icon: Linkedin, group: "Settings and help", tabOf: "/v2/settings",
    description: "Per-account caps, pacing, working hours and the Paused switch that keep LinkedIn accounts safe.",
    keywords: ["throttle", "rate limit", "invites", "ban", "restriction", "warmup", "pause", "search"] },
  { href: "/v2/settings/fit-rules", label: "Fit rules", icon: Target, group: "Settings and help", tabOf: "/v2/settings",
    description: "Say who is a good fit; every person and company is scored by it.", keywords: ["fit score", "scoring", "ideal customer", "icp"] },
  { href: "/v2/settings/lead-scoring", label: "Lead scoring", icon: Target, group: "Settings and help", tabOf: "/v2/settings",
    description: "Tune the grade thresholds that rank leads, with routing and territories beside it.", keywords: ["lead handling"] },
  { href: "/v2/settings/lead-routing", label: "Lead routing", icon: Sparkles, group: "Settings and help", tabOf: "/v2/settings",
    description: "Assignment rules for new leads.", keywords: ["lead handling", "assignment"] },
  { href: "/v2/settings/territories", label: "Territories", icon: Globe, group: "Settings and help", tabOf: "/v2/settings",
    description: "Group accounts by region or segment for routing.", keywords: ["lead handling", "region"] },
  { href: "/v2/settings/pipelines", label: "Pipelines", icon: KanbanSquare, group: "Settings and help", tabOf: "/v2/settings",
    description: "The stages deals move through, per sales motion.", keywords: ["stages", "deal stages"] },
  { href: "/v2/settings/custom-fields", label: "Custom fields", icon: Database, group: "Settings and help", tabOf: "/v2/settings",
    description: "Add your own fields to CRM records.", keywords: ["custom fields"] },
  // How the AI writes and decides — configuration, not a daily surface.
  { href: "/v2/settings/brand-voice", label: "Brand voice", icon: Mic2, group: "Settings and help", tabOf: "/v2/settings",
    description: "Teach the AI how your company sounds.", keywords: ["ai", "brand voice"] },
  { href: "/v2/settings/engine-status", label: "Engine status", icon: Activity, group: "Settings and help", tabOf: "/v2/settings", adminOnly: true,
    description: "Is every engine running? Last runs, queues, errors people met and slow queries.",
    keywords: ["health", "monitoring", "errors", "cron", "queue"] },
  { href: "/help", label: "Help Center", icon: HelpCircle, group: "Settings and help",
    description: "Guides, articles, and product tours.", keywords: ["support", "help"] },
];

/** Rail entries, in registry order. */
export const PRIMARY_TOOLS: Tool[] = TOOLS.filter((t) => t.primary);

/** All Tools cards: one per page. A tab, filter or strip link is not a card. */
export const CARD_TOOLS: Tool[] = TOOLS.filter((t) => !t.tabOf);

/** The tabs, filters and strip links listed on one page's card, in registry order. */
export function tabsOf(href: string): Tool[] {
  return TOOLS.filter((t) => t.tabOf === href);
}

/** Palette/Library search: label, keywords, group, description all match. */
export function searchTools(query: string, opts?: { isAdmin?: boolean }): Tool[] {
  const q = query.trim().toLowerCase();
  const pool = TOOLS.filter((t) => !t.adminOnly || opts?.isAdmin);
  if (!q) return pool;
  return pool.filter((t) =>
    t.label.toLowerCase().includes(q) ||
    t.group.toLowerCase().includes(q) ||
    t.description.toLowerCase().includes(q) ||
    (t.keywords ?? []).some((k) => k.toLowerCase().includes(q)),
  );
}
