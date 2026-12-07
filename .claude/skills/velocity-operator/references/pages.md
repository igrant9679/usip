# Velocity page directory — every page, what it is for, how to use it

Organised the way All tools (`/v2/library`) groups it: Daily, Find, Capture, Engage, Close, Automate and measure, Settings and help — one card per page, with a page's tabs and strip links listed on its card (`tabOf` in `client/src/lib/toolRegistry.ts`). `★` = a `primary` registry tool, i.e. a sidebar row. The rail (layout step 1, 2026-12-06; since layout step 6, 2026-12-07, **Calls**, **LinkedIn**, **Customers** and **Inbound** wait in a closed **Not set up yet** group under the sections until their page is in use — Calls: a voice agent or a call task; LinkedIn: a connected LinkedIn account; Customers: a customer, which a won deal makes; Inbound: a form, landing page, chat agent or lead — and the group opens by itself on one of their pages), top to bottom: **Search…**; the quick links Home, Inbox, Tasks; the sections **Find** (People, Find prospects, Companies, Lists, Data tools), **Capture** (Leads, Website visitors, Forms, Landing pages [admin], Chat agents [admin]), **Engage** (Campaigns, Sequences, Emails, Calls, LinkedIn), **Close** (Meetings, Pipeline, Proposals, Customers) and **Automate and measure** (Autopilots, Research, Analytics); **All tools**; then at the bottom **Help Center** and **Settings** (one row for everyone; it opens the Settings hub) and the person's name row, a menu with Colour theme, Dark mode / Light mode, Your profile, Notification preferences and Sign out. A page with no rail row is a strip link on the page it belongs with (`client/src/lib/pageStrips.ts`, the campaign strip in `AreSubNav.tsx`, the Sending accounts strip), a card or link on All tools, and a Ctrl+K palette row. The top bar: workspace switcher, communications switch, Elsie, Assist, Search, `?` (help drawer) and the notifications bell. Since 2026-11-23 the palette (also the header's and the rail's **Search…**) searches records first: people, companies and leads by name, company, email address or domain (`search.records`, every word must match, six per kind, archived left out), each row showing the facts on file and opening its record, with pages underneath. When nobody matches it offers **Look up … as a person** / **Look up the company …** (`search.lookup`: LinkedIn through a connected account for a person's name, plus the connected databases' free previews; an email address or a domain is looked up as its company, since no source finds a person from an address). It runs on a press, never on a keystroke, because each one is a LinkedIn search against the account's daily cap. Each found row has **Create record** (`search.createFromLookup`): free from LinkedIn, and a source that sells its rows shows the credits and is pressed twice. A record already in the workspace is opened, not made twice. `[admin]` = admin-only. Hover any rail item in the app for its one-line help; the `?` in the top bar opens the Help drawer for the current page.

Table of contents: Daily · Find · Capture · Engage · Close · Automate and measure · Settings and help · Public pages.

---

## Daily

### ★ Home — `/v2/home`
The first stop every day. Three things:
1. **Attention panel** — the single aggregator of everything waiting on a human (`attention.summary`): AI drafts, engine approvals by campaign, unhandled replies, proposed meetings, draft tasks, paused campaigns, sequence drafts, social replies, optimisation recommendations, chat follow-ups, routing suggestions, campaign proposals. `totalNeedingYou` is the sum. Empty panel = the machines are handling it.
2. **24-hour digest** — emails sent, prospects discovered, replies received, meetings booked.
3. **What the autopilots did** — the recent engine and autopilot events.
Work it top to bottom; each row links to the queue it came from.

Since layout step 6 (2026-12-07) an admin also sees **Set up Velocity** above the attention panel until all four steps are done: **Connect a mailbox** (Settings → Mailboxes), **Add a data source** (Settings → Data sources; a key the workspace borrows or the shared pool counts), **Say who you sell to** (an active ICP, `/are/icp`) and **Launch a campaign** (one that is active, paused or finished; a draft does not count). It shows N of 4 done, links each step left to where it is done, and **Hide** puts it away for that workspace in that browser. Read from `setup.status`.

### Home → Pipeline — `/v2/home?view=pipeline` (the Pipeline view of Home)
Was the Dashboard; off the rail since 2026-12-06, and the page is headed Home on both views. Pipeline at a glance: revenue by period, win/loss, stage funnel, top reps, recent deals. Read-only. Good for a manager's Monday glance; `/dashboards` is where custom boards live.

### Elsie — `/v2/ai-assistant`
The guide and assistant in one since 2026-11-15 (the separate AI Assistant and its sparkles button are gone), reachable from every page (the **Elsie** button in the top bar or **Ctrl+J** opens a drawer; this path is the full page, with no rail row since 2026-12-06; one conversation follows the user across pages). It looks things up (people, companies, sequences, lists, campaigns, pipeline, attention panel, read-only queries over every core table), runs and saves reports, recommends with the numbers behind it, asks a focused question with option buttons when a decision changes the outcome, and walks through what it does. It can **propose** almost any app action: purpose-built tools (enroll, tasks, lists, batches by criteria into campaigns/sequences/lists, create sequence, draft campaign, queue/log calls, propose meetings, enrich, update/archive people, pin a brand) plus a generic catalog of every allowlisted tRPC mutation (`list_actions` → `run_action`); up to three proposals per turn, each a confirm card. Reads execute immediately. Sends only from the approval queues (send approved drafts, approve-and-send proposed meetings; the card says "Sends email now"); never composes-and-sends email or LinkedIn messages, never places calls, never deletes, never touches team/credentials/billing/workspace settings.

### ★ Inbox — `/v2/inbox`
The one reply workspace (2026-11-07, audit F25; the old Inbox `/inbox`, My Mailbox `/mailbox`, Conversations `/v2/conversations` and Unified Inbox `/unified-inbox` are retired and redirect to its tabs, query strings kept). Tabs:
- **Replies** (default): genuine replies to sequences and Revenue Engine campaigns, classified (willing to meet, question, referral, OOO, left company, not interested, unsubscribe, other) with sentiment, confidence and a suggested reply; each row names its sequence or campaign and the next action. Opening one marks it read; **Mark unread** puts it back; **Unread** and **Mine** (replies to your own mailbox) filter on the server. Handle = apply the action, mark handled, or **Open the thread in Mailbox** to reply. Handling stops the sequence for that person, except an out-of-office, where it schedules the restart (stated return date, else +7d, capped at +90d). Conversation Autopilot dial and "Classify with AI" are here. `?reply=<id>` opens one reply (Meetings links "the reply that booked this" this way).
- **Mailbox** (`?tab=mailbox`): your connected email account: folders, threads, **Reply**, **Reply all**, **Forward** (attachments carried), Compose. `?tab=mailbox&reply=<id>` opens that reply's thread. Managers can view a rep's mailbox. Send one-off mail from a record instead when you want it logged against the record.
- **LinkedIn & social** (`?tab=social`): **Replies to our outreach** (scoped: a DM counts as a reply only where we sent in that chat, DM'd that provider id, or invited it; everything else sits under the **Not our outreach** filter, never classified, counted or auto-answered) and **All chats** (`&view=chats`, live from Unipile: read and reply).
- **Calls** (`?tab=calls`): the voice agents' calls with transcripts.
- **Notifications** (`?tab=notifications`, the top-bar bell): mentions, task assigned/due, deal won/lost, renewal due, churn risk, approval requests, workflow fired, email replies, engine events, system. Per user; **Mark all read**.
The sending status bar shows what holds the mailbox (or LinkedIn, on the LinkedIn & social tab).

### ★ Tasks — `/v2/tasks`
The one task page (2026-11-08: the old `/tasks` page is retired and redirects here). Views: Queue, Today, Overdue, Upcoming, Done, All (`?view=`), filtered by assignee (managers) and related record; Reopen a closed task, Cancel an open one. Your to-do queue: open, in progress, snoozed, done. AI-proposed **draft** tasks land here for approval (Task Autopilot in Approve). Types cover call, email, meeting, LinkedIn, follow-up, meeting prep, CRM update. Overdue tasks fire the `task_overdue` workflow trigger. Tasks can be **assigned**: pick an assignee when creating one (blank means you), see the owner on each queue row, and filter the queue by assignee — the assignee is notified when it is not you. The filter scopes the queue only; the stat cards above it count the whole workspace.

---

## Find

### ★ People — `/v2/people`
Two tabs since layout step 2 (2026-12-06); the page is headed People. **Look up by name** in the header opens Net new; `?tab=saved` (default) or `?tab=net-new`.

**Saved** — the master person table: everyone already in the workspace. Search, filters (title, seniority, company, email status, confidence tier, verification, list, campaign membership), column chooser, saved searches (per user, persisted server-side; private to you — the picker restores the one you last applied, and a search stores its columns, filters and sort). Row actions and bulk **Add to ▾** menu: add to list, enroll in sequence, add to campaign (opens the Add existing wizard), enrich, verify email, convert to lead, create task, archive. The person drawer shows the dossier, data-source chips (provenance), campaign and sequence memberships, activity timeline, fit score. Needs Review is a filter (`verificationStatus = needs_review`). The filter once called *Saved status* is **Lead or contact** (options *A lead or contact* / *Not yet a lead or contact*), and the three tiles in the filter rail read **All · Lead/contact · Not yet**.

**Net new** (`?tab=net-new`) — people in the prospect sources who are not in the workspace yet. Every search here still asks before it spends. One search: a rail on the left with two ways to ask, and one results table (Person, Company, Email, Source, Status) on the right that shows whichever search was asked last.
- Rail, top: **Find a person or a company by name** — your own records first (rows marked *your records*, with Open); then the table asks before looking in the prospect sources, and what they find lands in the same table with Create record / Create company.
- Rail, below: **Or by role, company and place** — what was the Source search tab of Data tools: the capability-aware vendor search (prospect-source registry, 2026-09-14). The filter panel is the union of every connected vendor's filters; the **source strip** shows per vendor *full match / approximate / cannot honour* for the current query (hover = reason); set a batch target beside the combined remaining allowance; **Run search** walks the vendors in the workspace's checking order and stops at the target, previewing for free where the source allows it (masked emails); select rows → **Promote selected** shows the exact units the selection will spend before anything is acquired. Promoted people enter People with per-field provenance naming the vendor. The source strip and **Earlier searches** sit above the table. No vendor connected → the rail's role section links to Settings → Data sources instead of erroring, and the search by name still asks LinkedIn.
- **More ways to search: web discovery and LinkedIn search** — folded under the search, and open by itself while finds wait in Needs Review; what was the Find prospects tab: Person or Account discovery with **Sources for this run** (Person: LinkedIn, news and the prospect sources; Account: Google Business, news and a prospect source), **Review before saving**, the LinkedIn search card, run detail, **Recent discovery runs**, and the **Needs Review** / **Verified** queues.

Old addresses `/find-prospects`, `/v2/data-enrichment?tab=find-prospects` and `?tab=source-search` redirect here, carrying `runId` / `searchRun`.

**A person's page** (`/prospects/:id`, **Open full** in the drawer). Since layout step 5 part 3 (2026-12-07) it has the record layout the company page shares: the actions in the header (**Add to ▾**, **Re-enrich**, **Edit**, **Approve** while awaiting review, **Archive** / **Restore**); on the left the facts — **Contact** (email with **Verify** for a manager, phone, LinkedIn, location), **Work** (title, company, which opens the company's page when the person is linked to one, domain, industry), the CRM contact's custom fields, the **Velocity priority score** and the discovery run; in the centre tabs kept in the address as `?tab=`, opening on **Activities**: Activities, Notes, Files (the person's own, plus what was logged on their CRM contact before the contact pages retired; new entries go on the person), Tasks, LinkedIn, Campaigns (one intelligence dossier per campaign, shown only for someone in one) and Sources (every source URL and the verification notes). Notes can be kept on a person since then (`crmNotes` takes `prospect`).

### ★ Companies — `/v2/companies` (tabs: Companies · Mindmaps `/v2/companies/mindmaps`)
One page with two tabs since 2026-12-07 (owner: "move Mindmaps to Companies instead"); `/mindmaps` redirects to the Mindmaps tab and a map's canvas keeps `/mindmaps/:id`. The Companies tab:
Every company with its people, enrichment (industry, size, revenue, HQ, tech), brand identity (logo/domain with pin/merge), account stage, score, deals and activity. Brand pins override every enrichment provider. A company's page (`/v2/companies/:id`) has the record layout since layout step 5 part 3 (2026-12-07): the actions in the header (**Enrich** for a manager, **Add N people to…**, **Find people**, Archive / Restore for an admin); on the left **Company details**, the **Customer** card (health, ARR, contract end, renewal, Record renewal or churn; customers only) and custom fields; in the centre tabs kept in the address as `?tab=`, opening on **Activities**: Activities, Notes, Files, **People** (with Open in People), **Deals**, **Tasks** and **Research** (the research card, the AI Account Brief, brand identity with Resolve brand / Pin, and the enrichment history). The page's separate Activity list is gone: it read the same rows as the Activities tab.

### ★ Lists — `/v2/lists` (tabs: Lists · Segments `/v2/lists/segments` · Auto-enroll rules `/v2/lists/auto-enroll`)
One page with three tabs since 2026-12-07 (owner: incorporate the All tools cards that had no sidebar row). The Lists tab:
Named static sets of people or companies. Create from a filter (AI Assistant or People bulk action), add/remove members, use as the source in the Add existing wizard, bulk enroll, export. Rename or delete a list from its row's ⋯ menu or from the list's own page (Delete list); tick several rows to delete them together (up to 200). Deleting removes the list for good; the people and companies on it stay. The AI Assistant does not delete lists.

### Saved People / Saved Companies — `/v2/lists?type=people|companies`
Bookmarks from sourcing, before deciding whether to work them. Same page as Lists with a filter.

### ★ Data tools — `/v2/data-enrichment`
Renamed from Data Enrichment on 2026-12-06 (same address; the page is headed Data tools). Tabs: Data health center, Import contacts, LinkedIn import, Job change alerts, Form enrichment. **LinkedIn import** (`?tab=linkedin-import`, 2026-12-07) is the LinkedIn profile-URL import that was its own page at `/v2/data-enrichment/linkedin`, which redirects with its `?batch=`. The **CRM** tab was removed the same day: it only said outside-CRM sync is not available; an old `?tab=crm` opens the first tab. **Find prospects** and **Source search** moved to People → Net new in layout step 2 (2026-12-06); their old `?tab=` links redirect there. What the hub holds:
- **Enrich** — fill missing emails, titles, companies on people you have. Select on People → **Enrich ▾ → Enrich fully (all sources)**. Sources reconcile field by field with a provenance ledger.
- **Import Contacts** (`?tab=import-contacts`) — CSV in. Mapping is exact-match on headers, refuses two columns to one field, enforces required fields per destination (People / Leads / Contacts). Bad files fail at mapping time.
- **Data Health** (`?tab=data-health-center`) — duplicates, gaps, import-mapping audits, what missing data costs in reach. Three duplicate surfaces, each naming its table: **Duplicate People** (the KPI card), **Duplicate contacts** (mergeable — the loser row is deleted), and **Split across People & Contacts** (2026-09-20): one human with a People row and a CRM contact that are not linked, or linked to the wrong People row. The repair LINKS — **Link** / **Re-link** per row, **Link all unlinked** for the batch — and also merges the contact’s own values onto the People record. It never deletes a row and never merges two People rows, so pairs marked *Needs a merge* (two People rows holding one address) stay until someone edits them by hand. Re-linking an already-linked contact needs manager.
- The **Enrichment sweep** and **Company backfill** cards: backlog email-finding (Reoon credits) and LinkedIn company backfill (~100 lookups/day), each with its own dial and daily cap.

### Segments — `/v2/lists/segments` · Auto-enroll rules — `/v2/lists/auto-enroll`
Tabs of Lists since 2026-12-07; `/segments` and `/segment-rules` redirect to them, and a segment's own page keeps `/segments/:id`. Autopilots still shows the auto-enroll rules with their switches.
Saved rule-based audiences that stay current (match all/any, rules over person and company fields); Auto-enroll rules (headed so since 2026-12-06; Segment Rules / Segment Auto-Enroll before) enroll matching people into a sequence hourly.

---

## Capture

### ★ Inbound — `/v2/inbound`
One page with tabs since layout step 4 (2026-12-06): Leads, Website visitors, Forms, and for admins Landing pages and Chat agents. It is the module's one sidebar row. Each tab is at `/v2/inbound/ID`; the old addresses (`/leads`, `/v2/website-visitors`, `/v2/forms`, `/v2/landing-pages`, `/v2/chat`) redirect to their tabs with the query kept. A lead's own page keeps `/leads/:id`.

### Leads — `/v2/inbound/leads` (the first tab)
Inbound and engaged people awaiting qualification. Score 0–100 (Lead Scoring), owner (Lead Routing), status new → working → qualified/unqualified → converted. **Convert** creates Account + Contact + Opportunity in one step. Since layout step 5 (2026-12-06) it is laid out like People: filters on the left (**Status**, **Score grade** A–D or Not scored, **Source**, each with counts; kept in the address, e.g. `?status=new&grade=A`), one toolbar with the search, and ticking rows shows a bar with **Send email** (at most 50), **Add to…** and **Delete**. Select all N matching, Delete all matching and **Export CSV** follow the filters. AI Pipeline nightly batch drafts outreach for leads above the score threshold.

### Website visitors — `/v2/inbound/website-visitors`
Companies and known contacts identified on your site, with intent (high = pricing/demo pages). High-intent known visitors create tasks. Anonymous identification needs a paid provider and is not on.

### Forms — `/v2/inbound/forms`
Embeddable lead-capture forms; each submission creates a lead (auto-create) and routes it (auto-route). Submissions tab per form. The webform bridge can feed the CRM funnel directly.

### [admin] Landing pages — `/v2/inbound/landing-pages`
Hosted pages at `/l/your-slug` with headline, sections, a capture form, optional booking CTA and the chat bubble. Submissions create leads. Publish/unpublish per page.

### [admin] Chat agents — `/v2/inbound/chat-agents`
Website chat widgets (`/c/your-slug` and hosted pages). Persona, greeting, qualifying questions with weights, qualify threshold, knowledge base ("What it knows" — the only facts it may state), booking user, mode Off/Approve/Auto, follow-up mode for visitors who left an email and did not book. Sessions list with transcript, score, intent, outcome. The only meeting source that sends nothing.

---

## Engage

### ★ Campaigns — `/are/campaigns`
List of Revenue Engine campaigns with status, funnel counters and autonomy mode (headed Campaigns since 2026-12-06; it was Autonomous Campaigns). The campaign strip on every engine page: **Hub** (`/are`), **Campaigns**, **Approvals** (`/are/approvals`), **Campaign results** (`/are/performance`), **ICP Agent** (`/are/icp`), **ARE Settings** (`/are/settings`). **New campaign** wizard: name, goal, targeting (titles, industries, geos, keywords, company size), prospect sources, copy mode and sequence prompt, cadence, daily send cap, channels, autonomy mode, target prospect count. Campaign detail tabs: **Prospects** (queue with enrichment/sequence status, approve/reject/restore, Add existing wizard, enrich, regenerate), **Sequences** (each person's written steps with quality score), **Step performance** (table + funnel of sends/opens/replies per step, filter and sort), **A/B** (variants per step, winners), **Signals** (opens, clicks, replies, bounces), **Rejections** (auto-screened people with reasons), **Sources/Scraper** (discovery jobs), **Logs** (engine phases per tick), **Settings**. Since layout step 5 part 2 (2026-12-07) the list is laid out like People: **Campaigns | Archived** as views under the title, a **Status** filter on the left (Any, Active, Paused, Draft, Completed; applied on the server to the list and its count), and a table (Campaign, Discovered, Enriched, Contacted, Replied, Meetings) whose rows open the campaign; each row keeps its own buttons on the right.

### Revenue Engine — `/are`
**Hub** on the campaign strip; off the rail since 2026-12-06. The hub for the autonomous outbound engine: funnel (discovered → enriched → approved → contacted → replied → meetings), per-campaign status, engine logs, ICP agent link, campaign proposals (engine-suggested new campaigns) and routing suggestions when the Campaign Routing dial is on. See `revenue-engine.md`.

### ★ Sequences — `/v2/sequences`
Fixed multi-step flows: the same steps to everyone enrolled, with merge tags. One editor at `/v2/sequences/:id` (2026-11-07, audit U14; legacy `/sequences` and the canvas `/sequences/:id/canvas` are retired and redirect to it). Tabs: **Editor** (steps: email written here or by AI per person, LinkedIn invite/message, task, wait in days and hours; template copy; retire a step; Preview as the prospect; timeline of send dates), **Contacts** (enrolled people with Pause/Resume/Exit/Mark replied; **Add contacts** opens the contacts/leads/prospects picker), **A/B tests** (variants per email step: a variant replaces the step's copy, split by weight; "Mark winner" does not change the split; a step with variants cannot be moved or removed), **Activity**, **Report** (totals plus a per-step table), **Settings** (name, daily cap, time zone and window, review or auto-send, recipient time, pause on reply, Delete). Archive is in the header. Drafts awaiting review appear in Email Drafts. A reply pauses the enrollment. Not the same thing as a Revenue Engine campaign (which writes per person and can source its own people) or a Broadcast. Since layout step 5 part 2 (2026-12-07) the list is laid out like People: **Owned by** and **Status** filters on the left, one toolbar with the search and **Sort**, and the table.

### ★ Emails — `/v2/emails`
Every email sitewide: campaign and sequence steps, CRM sends, inbox mail, proposals, system mail, inbound replies. Filters by source, status, account. **AI Pipeline** (`?status=awaiting&source=ai_draft`) and **Email Drafts** (`?status=awaiting&source=sequence`) are saved filters of this page: approve, edit, discard. Clicking a row opens the drawer with the full editor — subject A/B + spam analysis, the AI's research context, regenerate presets, effectiveness score, resolved-merge preview, delivery analytics (the retired /ai-pipeline and /email-drafts pages, folded in 2026-09-15). Header buttons: **AI compose** (run the pipeline for chosen contacts) and **Send approved** (confirm-gated). Since layout step 5 part 2 (2026-12-07) it is laid out like People: **AI compose** and **Send approved** in the title row, filters on the left (**Direction**, **Status**, **Source** with counts, and **Sequence** when opened from a sequence's "drafts awaiting review" link; untick it to see every sequence's mail), the search in the toolbar, and Prev / Next under the log.

### Conversations — now the Inbox's Replies tab
`/v2/conversations` is retired and redirects to `/v2/inbox` (see Inbox above).

### Unified Inbox — now the Inbox's LinkedIn & social tab
`/unified-inbox` is retired and redirects to `/v2/inbox?tab=social&view=chats` (see Inbox above).

### ★ Calls — `/v2/calls`
Call queue and log with outcomes and durations; AI voice agents (xAI Grok over Plivo) with transcripts logged to the record. They answer calls to their numbers, and place outbound AI calls: queued from People (**Queue AI call**), approved one by one or in a batch by a manager or admin under **AI calls → To approve** (consent confirmed), dialled 9–5 weekdays in the person's zone, with their own pause switch in Settings → Voice agents and numbers. See the help article `voice-agents`. Since layout step 5 part 2 (2026-12-07) the page has three views under the title, kept in the address as `?view=`: **Queue** (open call tasks, soonest due first, with Open / Due today / Overdue / Completed above filters for **Due** — overdue, has a due date, no due date — and **Priority**), **Completed** (the latest 10 done) and **AI calls** (`?view=ai`: the approval queue and the voice agents' call log).

### ★ LinkedIn — `/social`
Renamed from Social on 2026-12-06 (the page was headed LinkedIn Network). LinkedIn outreach: search, invites (capped, warmed), DMs, opener on accept, replies. Social Autopilot dial. Its strip: LinkedIn · **LinkedIn limits** (`/v2/settings/linkedin-limits`), which sets per-account caps and working hours.

<!-- Broadcasts (/campaigns) was retired on 2026-10-27 (audit phase 5 item 2).
     It never sent — Launch only ticked a checklist — and the fold into
     fixed-copy ARE campaigns it was meant to get (F21) could not be built:
     no row had any copy, and are_campaigns has no column for a budget,
     objective or checklist. The path redirects to /are/campaigns. The legacy
     rows are still in `campaigns` / `campaign_components`, behind no UI. -->

---

## Close

### ★ Meetings — `/v2/meetings`
Tabs: Meetings · Calendar (since layout step 4). Proposed (AI candidate times to confirm), invited, scheduled, completed, no-show, cancelled. Confirm AI proposals here; a proposal whose offered times all passed shows **Regenerate** (fresh future times + fresh invite, same row), "Regenerate expired" does the backlog in one click, and the autopilot sweeps stale proposals automatically each tick (all 2026-09-20). Reminders send 1–24h before; a no-show creates a re-book task. Your booking link (`/b/your-slug`) is managed here: title, duration, window, **timezone (defaults to UTC — set it)**. Since layout step 5 part 2 (2026-12-07) the Meetings tab has three views under the title: **Upcoming**, **Proposals** (with a count badge; it opens first when any wait) and **Past**, kept in the address as `?view=`. The autopilot dial, **Find meetings with AI** and **New meeting** are in the title row; the autopilot strip, booking link and figures stay above the views.

### Calendar — `/v2/meetings/calendar`
The Calendar tab of Meetings since layout step 4 (it was My Calendar, `/calendar`, which redirects). Your schedule synced from your calendar provider (Microsoft 365 via Connected Accounts). Meetings the AI booked appear here. Prep notes live on the Meeting record, not the calendar event.

### ★ Pipeline — `/pipeline` (the one deal board)
Every opportunity by stage (2026-11-08, audit U13: the separate Deals board was folded in here and redirects, `#alerts` included). Drag between stages or use a card's **Move** menu; a move to a lost stage asks why. Filter by **Owner** and **Close date** (`?owner=`, `?close=`: passed, this month, this fiscal quarter, next 90 days, none); won and lost columns fold away, and **Show more** pages past their latest 50. Header: pipeline switcher, **Deal Autopilot** dial (Approve proposes next steps as draft tasks; Auto writes next step + win-prob onto the deal and opens follow-up tasks), **Analyze with AI** (asks first: up to 15 AI calls), **Export CSV**, **New opportunity**. **Pipeline Alerts** strip (`#alerts`): stale, low probability, no champion, slipped close date. The **Forecast** view gives weighted projections by stage with AI commentary you can *generate*. Strip: Pipeline · Forecast (the forecast call, `/forecast`).

### ★ Proposals — `/proposals`
Client-facing proposals with sections, milestones, budget, requirements, a portal share link, an e-signature record on accept, Decline and Request changes on the portal, portal view counts, expiry with extension requests, score snapshots. Link to an opportunity. The **Pricing** tab is the quote: line items from the Products catalog, totals, discounts, notes and terms, saved as a new version on every change (earlier versions stay viewable), with the quote PDF and AI pricing advice; saving can set the deal's value after asking. The separate Quotes page was retired into it on 2026-11-07 and its old path now redirects to Proposals.

### Product catalog — `/products`
The catalog proposals are priced from. On the Proposals strip.

### ★ Customers — `/customers`
Won accounts: tier, health tier (healthy / watch / at risk / critical), ARR, notes, expansion. Churn-risk notifications come from here.

### Renewals — `/renewals` · QBRs — `/qbrs`
On the Customers strip. Renewal stages (early → 90 → 60 → 30 → past due → renewed/churned) derived from each customer's contract end date; "past due" is the enum's `at_risk` and means the date has passed with no outcome recorded, not that the customer looks unhealthy. Only a contract amendment records renewed or churned. QBR prep drafted by AI, history per customer.

---

## Automate and measure

### ★ Autopilots — `/v2/workflows`
Renamed from the Autonomy Center on 2026-12-06 and put on the rail (the page is headed Autopilots; strip: Autopilots · Workflow rules). Every Off / Approve / Auto dial on one screen: Task, Meeting, Conversation, Deal, Social, Job change, Chat agent, Chat follow-up, Enrichment sweep, Company backfill, Campaign routing, Optimisation, Email AI auto-send. "All: Approve" and "All: Off" act on every dial. Also shows AI-proposed workflow rules to adopt. Admin-only to change. An admin can also arm most of these from the AI Assistant (a confirm card that names the dial); Social, Job change and Email AI auto-send are set only on this page. See `automation.md`.

### Workflow rules — `/workflows`
On the Autopilots strip; headed Workflow rules (it was Workflow Automation). If-this-then-that on CRM events: triggers record created, stage changed, signal received (job change), deal stuck, task overdue; actions webhook, Slack, Teams, create task, notify. **Test fire** runs the real path.

### ★ Research — `/research` (tabs: Markets · Personas `/personas` · ICP `/are/icp`)
What the workspace knows about the markets it sells into. This is the "who THEY are" input to every AI writer; brand voice and the knowledge base are "who WE are".
- **Markets** hold **sectors**. A sector has buyers and pains, targeting (titles, industries, never-target words), messaging (lead with, **never say**, vocabulary, a sample opening) and optional market facts. Typed by hand, drafted by an **AI research run** (a manager starts it; nothing is saved until a person accepts the parts), or imported from Downstream by an admin.
- **Only a Researched or Verified sector reaches a writer.** A Draft reaches nothing.
- **Which research a writer uses, first match wins:** a sector or persona named directly (Email Builder's "Write for"); the person's Revenue Engine campaign (its sector, then its persona), which follows them into sequences, invites, replies and calls unless the campaign rejected them; the sector their company is tagged with; a persona whose titles match their job title; a sector whose targeting titles, then industries, match. No match means the writer behaves as if Research did not exist.
- **Who reads it:** campaign fit scores, dossiers and copy; sequence steps; subject lines; Email Builder; the editor assistant; mailbox replies and forwards; suggested replies; proposals; account briefs; deal intelligence; meeting invites; workflow drafts; LinkedIn openers; the voice agent on calls it places and answers; the website chat for a visitor who has verified their email, and its follow-up email. The AI Assistant reads markets and sectors through its tools.
- **Beyond wording:** a sector's never-say rules can **hold** campaign copy before enrolment; its never-target words reject people in screening; researched sectors fill blank campaign targeting and seed the ICP agent; results count replies by sector, persona, pain and opener.
- **What the AI writers read** (on each sector page) shows the exact text a writer is given, per kind of writing. **Check what a writer would use** (on the Research page) takes an email address, or a title and industry, and says which research applies and why. Use these before guessing why copy reads the way it does.
- Research never crosses workspaces.

### ★ Analytics — `/v2/analytics`
Tabs since layout step 4: Overview · Campaign results · Email · Reports · Dashboards · Quota, each at `/v2/analytics/ID` (overview is `/v2/analytics`); the old addresses redirect to their tabs. Overview is the one cross-channel funnel: Sourced → Contacted → Replied → Meetings booked → Closed won, all five bands counting DISTINCT prospect_queue people (`are.metrics.revenueFunnel`), all time and across every campaign — the scope is printed under the heading. No filters and no date selector: a second scope is what made the old bands measure different populations. Beside it: pipeline by stage, win/loss (90 days, labelled), outreach performance ("Emails transmitted" = every email_log row, split out from the funnel's Contacted on purpose), top reps, and a LinkedIn/social funnel when there is social activity.

### Reports — `/v2/analytics/reports`
Row-level report builder over any object (columns, filters, group by, sort), CSV export, saved reports, schedules (daily/weekly/monthly email to recipients), presets.

### Dashboards — `/v2/analytics/dashboards`
Custom CRM metric boards with widgets. A filter bar above the widgets narrows them: date presets (Today, Last 7/30/90 days, Year to date, All time) or a custom range, Owner, Stage and lead Source; not saved with the dashboard. **Schedule** emails a dashboard daily, weekly or monthly. Strip: the Analytics strip, which includes **Quota Management** (`/quota`: per-rep revenue, deal and activity targets with attainment; managers set them).

### Email — `/v2/analytics/email`
Opens, clicks, replies, bounces by send — drafts and CRM sends only; campaign sends are in Analytics and Campaign results.

### Campaign results — `/v2/analytics/campaign-results`
Headed **Campaign results** since 2026-12-06 (it was What's Working, and Engine Performance in the registry); a tab of Analytics and a link on the campaign strip. What the engine sent, booked and learned: reply and meeting rates by step, by source, by A/B variant; promoted winners; optimisation proposals and their attribution verdicts. Filters (2026-11-07): **Campaign** (archived ones included) and **Dates** (All time, Last 7/30/90 days, Custom range), in the workspace's days; **Export CSV**. Sequence email is shown apart and takes the dates only.

### Forecast — `/forecast`
On the Pipeline strip since layout step 4 (it was on the Analytics strip). One fiscal period at a time (This quarter, Next quarter, This year; the fiscal year start and currency are set in Settings → Workspace overview): Closed, Commit, Best case, Pipeline, Omitted and No close date. Each open deal's category is set by its owner (or left on its win %: Commit at 90%+, Best case at 50%+); a manager can override, and the row says who, when and from what. **Quota pacing** compares closed and Commit with the targets on `/quota`. Reps see their own deals, managers the team. The weighted forecast with AI commentary is the Forecast view of Pipeline.

### Mindmaps — `/v2/companies/mindmaps`
A tab of Companies since 2026-12-07 (a card with no sidebar row before, and a tab of Research for an afternoon; `/mindmaps` redirects). Account maps — org charts, buying committees, deal plans — with tasks and notes made from a node; a map's canvas is `/mindmaps/:id`.

---

## Settings and help

### Settings hub — `/v2/settings`
How to open it: everyone clicks **Settings** at the bottom of the sidebar (under Help Center). Since layout step 3 (2026-12-06) it opens on an **overview** (one card per group, each section a link with one line on what it sets up) and renders **inside the app's Shell**: the sidebar, the top bar (with its workspace switcher, its `?` help drawer and Elsie) stay on screen; the hub's own rail lists the sections and has **Search settings**. Each section has its own address, `/v2/settings/<id>`. Seven groups:
- **You**: profile (General, Security with MFA and sessions, Email settings), appearance, signature, notifications, social-accounts.
- **Workspace and team**: workspace (Workspace overview: the send window and **Pause all outbound**), users-teams, scim [admin], security, notification-policy, branding, system-activity (Audit log), engine-status [admin], tour-builder (links out to its editor), danger (remove sample data, export, archive, transfer ownership).
- **Sending**: mailboxes, sending-accounts, sender-pools, deliverability, suppressions, connected-accounts, email-delivery (SMTP + From-name), linkedin-limits, voice-agents.
- **Data and sources**: data-sources, enrichment-sweep, imports and enrichment (both link out to Data tools).
- **AI**: integrations (provider grid + AI keys + model tiers + verification policy + messaging/system sender), brand-voice, knowledge, prompt-templates.
- **Sales setup**: pipelines, lead-scoring, lead-routing, territories, custom-fields, proposals.
- **Billing and plan**: billing (AI monthly token budget, verification credits; hidden from a member whose `access_billing` override is off).
The pages that used to stand alone render in the hub's content panel with their own frame dropped (ShellEmbedContext), and their page strips are hidden there (the rail is the navigation). Their old addresses redirect to the section with the query string and hash kept (`client/src/lib/settingsRoutes.ts`): `/sending-accounts`, `/sender-pools`, `/v2/deliverability`, `/email-suppressions`, `/connected-accounts`, `/settings/linkedin-limits`, `/settings/pipelines`, `/lead-scoring`, `/lead-routing`, `/territories`, `/custom-fields`, `/brand-voice`, `/prompt-templates`, `/team`, `/scim`, `/audit`, `/engine-status`, `/notification-prefs`. **Sharing keys between workspaces** (2026-11-13): on Integrations (AI keys), Voice agents (xAI) and Data sources (Apollo, QuickEnrich, WarmySender, LeadOcean, Reoon) an admin sees "Share keys with other workspaces": tick a workspace to let it use this workspace's key. It is a live link, not a copy: the other workspace never sees the key, a change to the key here applies there, unticking stops it at once, and a workspace's own key always comes first. Only someone who is an admin of both workspaces (with Manage API keys) can share; a borrowed key cannot be passed on; Plivo, SendGrid and mailboxes are not shareable. The legacy `/settings` page collapsed into the hub 2026-09-15 — the route is a redirect shim (`?tab=X` maps to the matching section), so old deep links keep working.

**Communications switch** (2026-11-23) — in the top bar of every page, left of Elsie: a quiet icon reading Sending on, or a red **Paused** / amber **Partly paused** pill. An admin clicks it, confirms, and email, LinkedIn and AI calls all pause or all resume (`communications.setPaused`; it sets `outboundPausedAt` and `aiCallsPausedAt` together, each of which keeps its own switch). Also drawn as a card on the Autopilots page and at the top of Settings → Workspace overview → Send window, and as **Resume all** beside "Outbound paused" in the sending status bar on the outreach pages. Elsie proposes the same write as a confirm card, for admins only. `communications.status` reads it for anyone. Resuming does not un-pause a campaign or sequence that is paused on its own.

**Elsie Assist** (2026-11-16) — the **Assist** button beside Elsie in the top bar, or the Assist switch in her drawer, opens a pane beside the page (a column on a wide screen). Up to three suggestions for Home, a campaign's page, Inbox or a person's record; each has the reason from the records and one button that opens a page or puts a request to Elsie in her chat (confirm cards still apply). Rules pick the suggestions (`server/services/elsieAssistRules.ts`); a model on the `assist` task (Fast tier) only orders and rewords two or more, cached per set of facts and capped per workspace per day (default 200; the pane's footer shows it and an admin can change it). Closed by default, remembered per user. X hides one; Not useful mutes its kind. While the pane is open, Elsie's tour offer for the page is shown inside it, above its Ask Elsie button, and not as the floating card. API: `elsieAssist.get {pagePath}`, `prefs`, `setPrefs {open?, mute?, unmute?}`, `setDailyCap {cap}` (admin).

**Model tiers** (2026-11-16) — under Integrations, below the AI provider keys. Three tiers (Fast, Standard, Deep), each a provider and a model name an admin types and saves with that tier's own Save button; then a row per kind of AI work (emails to prospects, targeting, proposals, research, Elsie, Help, website chat, reading replies, scoring, suggestions, everything else) with the tier it runs on, whose picker saves as soon as a tier is chosen (no Save button). Defaults are in code (`shared/aiTiers.ts`): prospect-facing writing and targeting on Deep, chat and research on Standard, scoring and sorting on Fast. A blank tier uses the default provider's model, so nothing changes until one is set. Elsie's answer after a lookup, and a structured reply that came back as prose, move up one set tier. API: `aiCredentials.getTiers`, `setTier {tier, provider, model}` (empty model clears), `setTaskTier {task, tier}` (empty tier resets), `testTier {tier}`. Providers: `anthropic`, `openai`, `gemini`, `deepseek`, `openrouter`. DeepSeek (2026-11-16) has a key card in the same list (`aiCredentials.upsert {provider: "deepseek", apiKey, model}`; built-in model `deepseek-flash`). A DeepSeek key alone changes nothing while another provider has a key: it is used for a tier set to it, or as the default provider. It is called with thinking off; a schema call goes as `json_object` with the schema in the system prompt.

**OpenRouter** (2026-11-27) — the fifth AI provider: one key for many vendors' models, at OpenAI's request shape (`https://openrouter.ai/api/v1`). Text AI only (invokeLLM and streamLLM); images, video and voice stay where they are. **Key order:** the workspace's own OpenRouter key (card under Integrations; `aiCredentials.upsert {provider: "openrouter", apiKey, model}`), then one lent to it (key sharing lists OpenRouter), then the platform's shared key, the `OPENROUTER_API_KEY` env var the owner sets on Railway (the card then says "Using the platform's shared key", and Test, Set default and tiers work with no key of its own). A saved key is checked first with OpenRouter's `GET /api/v1/key`: a refused key is not kept and OpenRouter's message is shown; an accepted one reports its credit. Like DeepSeek it is last in the fallback order, so a key alone moves nobody: it runs a workspace's AI when an admin sets it as default or puts it on a tier. **Models:** picked from OpenRouter's live list (`aiCredentials.openrouterModels`, cached 3 hours on the server) with prices per million tokens; only models whose `supported_parameters` allow a structured answer (tools, structured_outputs or response_format) are offered or can be saved. No model set = the newest `anthropic/claude-sonnet…` in the list that takes tools, read at call time. A structured call (outputSchema / json_schema / json_object / own tools) never goes to a model that cannot answer it: the default model takes it instead. Claude-family models get JSON through one forced tool (`respond_with_structured_output`), as on the Anthropic path; models without tools use `response_format`. **Metering:** from the response's `usage`, in the same monthly AI budget and 30-a-minute burst ceiling as every call; OpenRouter's own `cost` is kept as the `cost_usd_micros` meter (Billing: "Cost the vendor reported"). Shared-key use is "Shared" in the spend report. **Errors** are OpenRouter's words: 401 bad or revoked key, 402 out of credit, 429 and 5xx tried again (1 s, 3 s). **Platform default** (platform owner, users.role `admin`): Settings → Integrations → Platform default provider (`aiCredentials.platformAi`, `setPlatformDefault {provider}`, `checkSharedOpenRouterKey`), a `platform_settings` row `aiDefaultProvider`, unset until the owner switches it. It applies only to workspaces with no AI choice and no AI key of their own; a provider with no shared key on the server cannot be picked. Migration 0448 adds `openrouterApiKeyEnc` and `openrouterModel`.

**Security** (2026-09-20) — two of its three controls now enforce, one deliberately does not:
- **Session timeout** — the ABSOLUTE age of a sign-in, not idle time. Applied at each member's NEXT sign-in (the JWT `exp` and the cookie `maxAge` are set from it in `passwordAuth`), so lowering it never signs the team out on the spot. A member in two workspaces gets the SHORTER of the two. Every row was reset to 10080 (7 days) by migration 0186, because the stored values pre-dated any enforcement and were nobody's deliberate choice.
- **Enforce 2FA** — one gate in `workspaceProcedure`. A member with no authenticator app gets a full-screen "Two-factor authentication required" panel (setup dialog + Sign out) and nothing else loads. A super admin is never blocked; an admin cannot save the switch before connecting their own authenticator; the four `profile.*Totp*` / `getMfaStatus` procedures stay reachable; a db fault SUSPENDS the policy rather than locking the workspace out. A lost phone is an admin reset from the Team page (`team.resetMemberMfa`) — there are no backup codes.
- **IP allowlist** — STORED AND OFF BY DESIGN, with an amber notice saying so beside the field. Nothing in `server/` sets `trust proxy`, so `x-forwarded-for` is caller-controlled at whichever hop we picked: near hop waves through anyone who sets a header, far hop locks out every member including the admin who would turn it off. The field shows the address the current request arrived from, and Team → member → sign-in history lists real sign-in addresses, so the list is authorable the day the hop count is settled.

### Sending (Settings sections)
- **Sending accounts** — `/v2/settings/sending-accounts` (it was Email Sending, then a page of its own; the Mailboxes section is the guided Google/Microsoft view of the same accounts): mailboxes (Gmail/Outlook/SMTP) and SendGrid senders, from name (**set a display name on every sender**, it is the From header and the `{{senderName}}` signature), daily limits, warmup, reply-to, test send. "Sent today" is ONE allowance per mailbox — campaign, sequence, CRM, Inbox and warmup sends all draw from it (2026-09-20); before that it showed campaign-pool volume only.
- **Sender Pools** — `/v2/settings/sender-pools`: rotate campaign sends across senders.
- **Deliverability** — `/v2/settings/deliverability` (the Deliverability suite): sending accounts, suppressions and sender pools, with warmup progress and bounce/spam rates. The rates are DERIVED at read time from `email_log` joined to `email_suppressions` (`sendingAccounts.deliverability`) — a rolling 30-day window counted per RECIPIENT, not per message — and a mailbox that has not reached the recipient floor shows "—" rather than 0%. There is no SPF/DKIM/DMARC panel on this page; the DNS rows SendGrid needs come from `sendingAccounts.getDomainAuthDns`.
- **Suppressions** — `/v2/settings/suppressions`: unsubscribes and do-not-contact; honoured by every sender.

### Connected accounts — `/v2/settings/connected-accounts`
OAuth links: mailboxes, Microsoft 365 (calendar, OneDrive, OneNote), LinkedIn via Unipile.

### LinkedIn limits — `/v2/settings/linkedin-limits`
Headed LinkedIn limits; a Settings section and a strip link on the LinkedIn page, off the rail since 2026-12-06. Per-account invite/message caps, pacing, working hours.

### Pipelines — `/v2/settings/pipelines`
Multiple named pipelines per workspace, each with its own stages (key, label, order, default win probability) and one marked default. Every stage carries a **Won** and a **Lost** tickbox, and those flags — not the stage key — are what the whole product reads: closed-won revenue, win rate, the open forecast, the Closed Won → Customer step, the closed-lost win-back task, the `is_won`/`is_lost`/`is_open` report filters. Renaming `won` to `signed` is safe as long as the tickbox travels with it. Deleting a stage leaves its opportunities holding the old key, and an unrecognised key counts as OPEN. New pipelines can clone an existing one's stages.

### Lead Scoring — `/v2/settings/lead-scoring` · Lead Routing — `/v2/settings/lead-routing`
Fit and engagement models with grade thresholds (install defaults, set primary, **Recompute all** after enrichment waves); assignment rules for new leads (round-robin, territory, owner rules), with **Test a lead** and an optional cap on a target's open leads. **Territories** (`/v2/settings/territories`) sits beside them in Settings: named territories plus account routing rules (priority, industry, country, state, company-name match → territory and owner; first match wins), which run when an account is created; managers edit.

### Brand Voice — `/v2/settings/brand-voice` · Personas — `/personas` · ICP Agent — `/are/icp`
(Personas and ICP are also tabs of **Research**, above.) How the AI sounds; who it writes to; the living ideal-customer profile (current version, history, regenerate, override, restore). There is **one** brand voice profile per workspace, edited here or at Settings → Branding, and every AI writer reads it — ARE Settings has no voice picker of its own (the one that was there wrote a column nobody read; removed 2026-09-20). **Apply to AI** off here silences branding for all of them.

### Prompt Templates — `/v2/settings/prompt-templates`
A library of versioned prompts (goal, A/B group, prompt text) that **no AI feature reads yet**: the writers use their own built-in prompts. To change how the AI writes, use Brand Voice, the Knowledge base, Research and each campaign's **sequence prompt** (voice + do-not list). **Snippets** (`/snippets`, from the Email Builder's sub-nav) is the same kind of library for email text you copy by hand.

### Custom Fields — `/v2/settings/custom-fields` · Users and teams — `/v2/settings/users-teams` · Audit Log — `/v2/settings/system-activity` · Help Center — `/help`
Your own fields on records; members, roles, invites, deactivate/reassign/delete; who changed what; guides, articles, tours and Ask AI.

### Smaller admin pages
- **Engine Status** — `/v2/settings/engine-status` [admin]: each background engine's last run and failures since the server started, this workspace's queues (waiting, due now, stuck, failed today), automatic tasks filed against their daily caps, browser errors and slow queries. Reads once; **Refresh** re-reads.
- **SCIM** — `/v2/settings/scim` [admin]: providers with a bearer token shown once, Rotate, enable/disable; deprovisioning deactivates the member.
- **Tour Builder** — `/tour-builder` [admin], from Settings or the Help drawer: tours with a trigger page key, steps (data-tour-id or CSS selector, treatment, advance condition), a click recorder, draft/published.
- **Research Pipeline** — `/research-pipeline`, linked from the draft tools in the Emails drawer: five AI stages for one contact, ending in a draft that waits in Email Drafts.
- An admin's edit or delete of a seeded help article or tour survives deploys (`help_seed_overrides`, 2026-11-06); untouched ones keep receiving shipped updates.
- The `?` help drawer lists the articles whose single `pageKey` equals the page's key (Elsie's `ROUTE_PAGE_KEYS`, else the first path segment). `help_articles.pageKeys` exists and is written by the admin editor, but nothing reads it.

**Audit Log is not read-only.** Filter by entity type (the dropdown is derived from what the workspace has actually recorded, not a fixed list) and by member, then **Export CSV**. The export is rendered server-side, so it returns the filtered set — up to **2,000** entries, newest first, with a warning when there were more — rather than the 500 rows on screen. It carries the before/after diff (1,000 chars per side), the actor's name including deleted members, the IP and the user agent. Admin role **plus** the `export_data` permission; the read alone needs only admin.

---

## Public pages (no login)
- `/b/<slug>` — booking page (self-serve scheduling; books a real calendar event).
- `/c/<slug>` — chat agent page.
- `/l/<slug>` — landing page with capture form.
- Proposal portal links (share token) for clients.
- `/api/health` — build commit and status (ops).
