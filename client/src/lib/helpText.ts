/**
 * helpText.ts — the ONE place hover-help copy lives.
 *
 * Written because the person who commissioned this app said, plainly, that he
 * did not know how to use it. Fifty-five help articles already existed; the
 * problem was never the volume of documentation, it was that none of it was
 * where the confusion happens. This registry puts a sentence under the cursor.
 *
 * Two rules, both learned the hard way elsewhere in this codebase:
 *
 *  1. **Copy lives here, not inline at the call site.** Scattered strings go
 *     stale invisibly — the same failure as tour targets drifting from their
 *     `data-tour-id`s. One registry can be audited in one read.
 *  2. **Say what it is FOR and what it DOES, not what it is called.** "Segments:
 *     saved filters over your contacts" teaches; "Segments page" does not. If a
 *     tip only restates the label, delete it — a tooltip that says nothing
 *     trains people to stop reading tooltips.
 *
 * Keep every entry to one or two sentences. Anything longer belongs in a help
 * article, which is what `article` links to.
 */

export interface HelpEntry {
  /** One or two sentences. What it's for, in the user's language. */
  body: string;
  /** Optional help-article slug for "Learn more" (see seedHelpContent.ts). */
  article?: string;
}

/**
 * Sidebar navigation, keyed by href — `renderNavLink` in Shell.tsx is a single
 * choke point, so every item is covered from this one map.
 *
 * Ordered to mirror the sidebar so a reader can diff the two by eye.
 */
export const NAV_HELP: Record<string, HelpEntry> = {
  // ── Overview ──
  "/v2/home": { body: "Your starting point: what needs attention today (Today), your week by day (This week), or the pipeline numbers (Pipeline). Set as home picks which one Velocity opens on, on every device.", article: "navigating-the-app" },
  "/v2/home?view=week": { body: "Your week by day: what slipped, what is due, your meetings, and what moved in the pipeline. The This week view of Home.", article: "navigating-the-app" },
  "/v2/home?view=pipeline": { body: "The pipeline at a glance — revenue by period, win/loss, stage funnel, top reps and recent deals. The Pipeline view of Home.", article: "navigating-the-app" },
  "/are/campaigns": { body: "Every Revenue Engine campaign: targeting, copy, prospects, and how each step performed.", article: "are-tuning-campaign" },
  "/pipeline?view=forecast": { body: "The forecast call for a fiscal period (Closed, Commit, Best case, quota pacing, each deal's category), then the open pipeline weighted by win %, with AI commentary." },
  "/v2/library": { body: "All tools: every page in the product, grouped as the sidebar is, with each page's tabs listed on its card. Or press Ctrl+K." },
  "/v2/ai-assistant": { body: "Ask questions about your own data in plain English — \"which deals slipped this month?\" — and have it propose actions (enroll, tasks, lists, enrich, pause/activate or create a campaign) that run only when you confirm.", article: "ai-assistant" },
  "/v2/inbox": { body: "Everything that came back, in one place: replies to your outreach with what to do next, your mailbox, LinkedIn and social messages, calls and notifications.", article: "conversations-autopilot" },
  "/v2/meetings/calendar": { body: "Your meetings, including any the AI booked for you." },

  // ── Prospect and enrich ──
  "/v2/people": { body: "Saved: every person you've imported or sourced, the database the rest of the app draws on. Net new: people in your prospect sources who are not here yet. Inbound enquiries still to be qualified are Leads.", article: "leads-contacts-accounts" },
  "/v2/companies": { body: "The organisations behind your contacts, with the enrichment data found for each, Relationships for how each live one is doing, and Mindmaps for account maps.", article: "leads-contacts-accounts" },
  "/v2/companies/relationships": { body: "Every company with an open deal, a contract or a conversation in the last 90 days, scored from 0 to 100 on what is on record, the weakest first, with the one thing to do about each. A tab of Companies.", article: "leads-contacts-accounts" },
  "/v2/companies/mindmaps": { body: "Account maps — org charts, buying committees, deal plans — with tasks and notes made from them. A tab of Companies." },
  "/v2/lists": { body: "Who you target: hand-picked lists, segments that stay current, and auto-enroll rules that put a segment into a sequence, as tabs. With more than one product, a list or segment can say which one it is for." },
  "/v2/saved-people": { body: "People you saved from a prospect search, before deciding whether to work them." },
  "/v2/saved-companies": { body: "Companies you saved from a search, ready to pull contacts from." },
  // Re-keyed 2026-12-06 (layout step 2): Find prospects and Source search are
  // People's Net new tab; navHelpFor matches EXACTLY, so the key is the
  // registry tool's href.
  "/v2/people?tab=net-new": { body: "People in your prospect sources who are not in the workspace yet: look one up by name, search your databases by role and place, or run web discovery. Looking is free where the source allows; a save that spends asks first.", article: "prospect-source-registry" },
  "/v2/data-enrichment": { body: "Data tools: fill in missing details — company, job title, email — on contacts you already have, import a CSV or LinkedIn profile URLs, and check data health.", article: "how-email-finding-works" },
  "/data-health": { body: "What's missing or wrong across your data, and what that's costing you in reach." },
  // Re-keyed 2026-08-21: Import Contacts folded into Data Enrichment's tab.
  "/v2/data-enrichment?tab=import-contacts": { body: "Bring contacts in from a CSV file.", article: "import-prospects-csv" },
  "/v2/data-enrichment?tab=linkedin-import": { body: "Paste or upload LinkedIn profile URLs; each is enriched and matched to a person in People." },
  "/v2/inbound": { body: "Everyone who came to you, as tabs: Leads, Website visitors, Forms, and for admins Landing pages and Chat agents.", article: "landing-pages-web-forms" },
  "/v2/inbound/leads": { body: "Inbound people who haven't been qualified yet — from the chat agent, booking pages and forms. Not the person database: that is People.", article: "leads-contacts-accounts" },

  // ── Engage ──
  "/playbooks": { body: "Ready-made starting points for outreach. Each shows who it would reach and who is left out, and makes tasks or a draft for you to review.", article: "using-playbooks" },
  "/v2/sequences": { body: "Fixed multi-step email follow-ups — the same steps to everyone you enroll. Not the same as a Revenue Engine campaign, which writes per person and can source its own people.", article: "sequences-vs-campaigns" },
  "/v2/lists/segments": { body: "Saved filters over the people in People that stay up to date as data changes. A tab of Lists." },
  "/v2/lists/auto-enroll": { body: "Every hour, each rule that is on enrols the people its segment matches into its sequence. A tab of Lists." },
  "/v2/settings/sending-accounts": { body: "The mailboxes and services that actually send your email, with per-account daily limits.", article: "email-sending-preferences" },
  "/email-builder": { body: "Design reusable email templates and snippets. Say which product a template is for and the AI writes about that one alone.", article: "email-builder-templates" },
  "/v2/emails": { body: "Every email sitewide — campaign and sequence steps, CRM sends, Inbox mail, proposals, system notifications and inbound replies — with what it was part of and what came back.", article: "email-drafts-sending" },
  "/v2/calls": { body: "Call logs and outcomes, including AI voice-agent calls.", article: "calls-page" },
  "/v2/tasks": { body: "Your to-do queue. AI-proposed tasks land here for approval before they become real work.", article: "autonomy-control-center" },
  "/social": { body: "LinkedIn outreach — connection requests, messages and replies.", article: "linkedin-social-outreach" },
  "/v2/settings/linkedin-limits": { body: "Per-account LinkedIn caps, pacing, working hours and the Paused switch. Searches, invites, messages and lookups all pass this gate.", article: "linkedin-social-outreach" },

  // ── Inbound (no outbound send required) ──
  "/v2/inbound/chat-agents": { body: "The AI chat agent on your website. It qualifies visitors and can book meetings on its own, with no email sent. Choose what it sells and it answers about that product alone.", article: "website-chat-agent" },
  "/v2/inbound/landing-pages": { body: "Public pages you host to capture leads.", article: "landing-pages-web-forms" },

  // ── Autonomy ──
  "/v2/workflows": { body: "Autopilots: every autonomous feature and whether it's Off, asking your approval, or running on its own.", article: "autonomy-control-center" },
  "/are": { body: "The Autonomous Revenue Engine: it sources prospects, writes to them and books meetings with minimal input.", article: "are-overview" },
  "/v2/analytics/campaign-results": { body: "Campaign results: reply and meeting rates by sequence step and by prospect source.", article: "are-overview" },

  // ── Customers ──
  // NOTE ON KEYS: these must be the href the SIDEBAR renders, because
  // navHelpFor() is only called from renderNavLink in Shell.tsx and matches
  // exactly. "/v2/customers" and "/v2/renewals" were authored with a /v2/
  // prefix the sidebar does not use, so the copy existed, the links existed,
  // and the two never met — the tip could not appear on either page.
  // /v2/pipeline and /v2/opportunities below have NO sidebar link at all (both
  // are reached via a SubNav), so those entries are inert. Kept because the
  // copy is good and costs nothing; do not assume they display.
  "/v2/pipeline": { body: "Your deals, by stage.", article: "managing-pipeline" },
  "/v2/opportunities": { body: "Individual deals with their value, stage and history.", article: "opportunities-deep-dive" },
  "/v2/meetings": { body: "Booked meetings and the AI's meeting preparation.", article: "meeting-autopilot-reminders" },
  "/customers": { body: "Accounts that have already bought, with health scores and renewal dates." },
  "/renewals": { body: "Contracts coming up for renewal, bucketed by how far off the contract end date is. Past due means the date has gone by with no outcome recorded; renewed and churned come from a contract amendment." },
  "/qbrs": { body: "Quarterly business reviews: the AI drafts the prep, you run the meeting." },

  // Restored to the rail 2026-09-20 (owner: "bring back the traditional Sales
  // Pipeline page"). Distinct from Deals — say so here, because the two sit
  // side by side under CRM and the label alone will not explain the pair.
  "/pipeline": { body: "The deal board: every deal by stage, with the Deal Autopilot, the at-risk alerts, owner and close-date filters, the weighted forecast, CSV export and a switcher between configured pipelines. With more than one product, the switch at the top shows one product's deals, in its own pipeline where it has one.", article: "managing-pipeline" },
  "/pipeline-alerts": { body: "Warnings about deals going quiet or slipping their close date." },
  "/proposals": { body: "Proposals, with their versioned pricing, and whether the client has opened, accepted or declined them." },
  "/proposals/library": { body: "What the AI may use when it drafts a proposal: case studies, services, team bios and the instructions it follows every time. Missing facts come back as [CONFIRM: …] for you to fill in." },
  "/products": { body: "What you sell. Each product can say what it does, what it costs and who it is for; a campaign, sequence or website chat that sells one writes about that product alone, and a campaign looks for its customers. Quotes and deals use its price. Its page shows what it has brought in: people written to, answers, meetings and deals." },

  // ── Automation and analytics ──
  "/v2/settings/brand-voice": { body: "How the AI should sound when it writes as you. Every AI-written email and chat reply reads from this." },
  "/personas": { body: "The buyers you sell to: who to find, and what they care about, their pains, objections and the angle that works. A tab of Research." },
  "/research": { body: "The markets you sell into and the sectors inside them: who buys, their pains, targeting, messaging and sources. Only this workspace sees its research.", article: "research-markets-sectors" },
  "/workflows": { body: "If-this-then-that rules over CRM events — e.g. when a lead comes in from the web form, assign it. Record rules are scoped to leads, contacts or opportunities, and the conditions offered are the fields that event carries.", article: "workflow-rules" },
  "/v2/settings/fit-rules": { body: "Who is a good fit for you. Everyone's Fit score comes from these rules.", article: "understanding-scores-badges" },
  "/v2/settings/lead-scoring": { body: "The rules that decide a lead's 0-100 score, so the best ones surface first.", article: "understanding-scores-badges" },
  "/v2/settings/lead-routing": { body: "Who a new lead gets assigned to, and on what basis." },
  "/v2/analytics": { body: "The autonomous funnel — sourced through closed-won, all time, plus pipeline and outreach performance." },
  "/v2/analytics/reports": { body: "Build your own report over any records in the system.", article: "reports-builder" },
  "/v2/analytics#email": { body: "The Email section of Overview: sends, opens, clicks, replies and bounces, with sequence and CRM email and Revenue Engine email counted apart, a daily chart and every send." },
  "/v2/analytics/quota": { body: "Set revenue, deal and activity quotas per rep and period, and see attainment as it stands. The tick on each bar is where an even pace would put you today." },
  "/v2/analytics/monday-brief": { body: "Last week's numbers, relationships going quiet, this week's deadlines and each person's top three. Put it in your drafts, or have it drafted to the owner every Monday; it is never sent by itself." },
  "/v2/analytics/dashboards": { body: "Saved charts and numbers you want to check regularly." },

  // ── Inbound ──
  "/v2/inbound/website-visitors": { body: "Companies that visited your site, identified where possible, before anyone fills a form." },
  "/v2/inbound/forms": { body: "Embeddable forms that create a lead when someone submits them.", article: "landing-pages-web-forms" },

  // ── Support ──
  "/v2/settings/deliverability": { body: "Whether your email is reaching inboxes rather than spam folders.", article: "mailbox-warmup" },
  "/help": { body: "Guides and walkthroughs. Start here if you're unsure where to begin.", article: "welcome-to-velocity" },
  "/v2/settings": { body: "Settings, in seven groups: you, workspace and team, sending, data and sources, AI, sales setup, and billing. Opens on an overview; search the hub for any setting." },
};

/**
 * Inline field and control help, keyed by a stable id.
 *
 * The autonomy modes come first deliberately: Off / Approve / Auto is the single
 * concept this whole product is built on, it appears on a dozen screens, and it
 * is the one thing nobody guesses correctly the first time.
 */
export const FIELD_HELP: Record<string, HelpEntry> = {
  "autonomy.mode": {
    body: "How much this feature does without you. Off: nothing happens. Approve: it prepares the work and waits for your yes. Auto: it acts on its own and tells you afterwards.",
    article: "autonomy-control-center",
  },
  "autonomy.off": { body: "This feature does nothing at all. Safe default while you're still testing." },
  "autonomy.approval": { body: "The AI does the work but stops before anything leaves the building — you review it as a task first. The safest way to see what it WOULD do." },
  "autonomy.auto": { body: "The AI acts unattended and reports afterwards. Only turn this on once Approve mode has been producing work you'd have sent anyway." },

  "chat.qualifyThreshold": {
    body: "How convinced the agent must be before treating a visitor as a real prospect (0-100). Lower catches more meetings and more noise. Someone who explicitly asks for a meeting is offered one from 40 regardless.",
    article: "website-chat-agent",
  },
  "chat.knowledge": {
    body: "The only specifics the agent may state. Anything not written here it will say it doesn't know rather than guess — that's deliberate, and it's what stops it inventing things about your business.",
    article: "website-chat-agent",
  },
  "chat.followUp": {
    body: "When a visitor gives an email and then leaves without booking, write them one follow-up referencing what they actually said. Only conversations from the last 7 days, never more than once.",
    article: "website-chat-agent",
  },
  "chat.bookingUser": {
    body: "Whose calendar gets booked, and who owns any handoff task. With nobody chosen the agent can't book, and handoffs go to whoever created it. Check that person's booking page has the right hours AND time zone — an unset zone means UTC, which offers US prospects 4am slots.",
    article: "booking-links",
  },

  "sending.dailyLimit": {
    body: "Most emails this mailbox may send in 24 hours. Keep it low on a new mailbox — sending too much too early is what gets an address flagged as spam.",
    article: "mailbox-warmup",
  },
  "sending.warmup": {
    body: "Gradually raises sending volume so mail providers learn to trust a new address. Worth doing before any real campaign.",
    article: "mailbox-warmup",
  },
  "sending.replyTo": {
    body: "Where replies go. It matters most for API senders like SendGrid, which have no inbox of their own — replies only reach you if this points at a mailbox you've connected.",
    article: "email-sending-preferences",
  },

  "score.fit": {
    body: "How well someone matches your ideal customer, 0-100. Derived from their title, company size and industry — not from how interested they've seemed.",
    article: "understanding-scores-badges",
  },
  "sequence.step.delay": {
    body: "How long to wait after the previous step before this one sends. Days, not hours — a same-day follow-up reads as automated.",
    article: "build-a-sequence",
  },
};

/** Look up nav help by href, tolerating a trailing slash. */
export function navHelpFor(href: string): HelpEntry | undefined {
  return NAV_HELP[href] ?? NAV_HELP[href.replace(/\/$/, "")];
}
