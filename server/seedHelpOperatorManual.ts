/**
 * seedHelpOperatorManual.ts — the "Operator's Manual" Help Center category.
 *
 * Owner ask 2026-09-08: a complete, detailed manual for using, controlling and
 * getting the most out of Velocity — every page, the data model, the Revenue
 * Engine, the autopilots, and daily / weekly / monthly routines with
 * repeatable processes — built into the Help Center (and, through
 * help_lookup / Ask AI, into the AI Assistant).
 *
 * Same knowledge, three homes, kept in step by hand:
 *   - .claude/skills/velocity-operator/   (the skill any Claude instance reads)
 *   - server/productKnowledge.ts          (the assistant's compact digest)
 *   - this file                           (what users read in /help)
 *
 * Articles are markdown; HelpArticle.tsx renders headings, lists, fenced code,
 * **bold**, `code`, [links](/path) and simple pipe tables. Seeded slugs are
 * re-applied on every boot (see seedHelpContent.ts), except an article an
 * admin has edited or deleted: that one is left as they made it
 * (services/helpSeedOverrides, 2026-11-06), and stops receiving shipped
 * updates.
 */

export type OperatorArticle = {
  slug: string;
  categorySlug: "operator-manual";
  title: string;
  summary: string;
  readingTimeMinutes: number;
  tags: string[];
  pageKey?: string;
  bodyMarkdown: string;
};

export const OPERATOR_CATEGORY = { slug: "operator-manual", name: "Operator's Manual", icon: "📖", sortOrder: 0 } as const;

export const OPERATOR_ARTICLES: OperatorArticle[] = [
  {
    slug: "om-how-velocity-fits-together",
    categorySlug: "operator-manual",
    title: "How Velocity fits together",
    summary: "The five ideas behind every page: meeting engines, the Off/Approve/Auto dial, the attention panel, who-vs-deal, and the three things called sequences.",
    readingTimeMinutes: 6,
    tags: ["operator-manual", "overview", "model", "getting-started"],
    // 2026-11-15: was "home", which no route resolves to; /v2/home resolves to "dashboard".
    pageKey: "dashboard",
    bodyMarkdown: `Velocity has one job: **get sales meetings booked**. The People database, sequences, scoring and the autonomous engine exist to feed that. If you hold five ideas in your head, every page in the product becomes obvious.

## 1. Meetings arrive five ways

Each is an independent engine. You do not need all five, and most teams should start with the two that send nothing.

| Engine | Where | Sends anything? | Best for |
|---|---|---|---|
| Website chat agent | Inbound → Chat agents | No | Inbound visitors, zero deliverability risk |
| Booking links | Close → Meetings (/b/your-slug) | No | Anyone you are already talking to |
| Sequences | Engage → Sequences | Yes, fixed steps | People you already have |
| Revenue Engine campaigns | Engage → Campaigns | Yes, written per person | Net-new outbound at scale |
| Meeting Autopilot | Automate and measure → Autopilots | Yes, invites | Prospects who look ready |

## 2. One dial everywhere: Off / Approve / Auto

Every autonomous feature has the same three-way switch, and they all live on the **Autopilots** page: click **Autopilots** in the sidebar, under *Automate and measure*, or click **Search…** at the top of the sidebar (Ctrl+K) and type Autopilots.

- **Off** — nothing happens.
- **Approve** — the AI does the work and then stops. It arrives as a draft task, a draft email, a proposed meeting or a suggestion. Nothing reaches a prospect.
- **Auto** — it acts on its own and tells you afterwards.

Approve is not a half-measure. It is a dry run on your real data. Learn on Approve; when you find yourself approving everything unchanged, promote that one dial to Auto. Only admins can move dials.

## 3. Home is where the machines confess

**Home** (the first quick link in the sidebar) carries the attention panel: the single list of everything waiting on a human — AI drafts, engine approvals, unhandled replies, proposed meetings, draft tasks, paused campaigns, routing suggestions, campaign proposals — plus a 24-hour digest of what was sent, discovered, replied and booked. An empty panel is the system working, not something you missed. Every routine in this manual starts there.

## 4. Separate the who from the deal

A name enters as a **Person** (Find → People). When it engages it becomes a **Lead** (Inbound → Leads). Converting a lead creates an **Account** (company), a **Contact** (person on that account) and an **Opportunity** (the deal) in one step. Accounts and Contacts persist for years; only the Opportunity travels the pipeline and closes Won or Lost. Won turns the account into a **Customer** with health, renewals and QBRs.

## 5. Three things get called "sequences"

- **Sequences** (Engage → Sequences): fixed multi-step flows; the same steps go to everyone you enroll; a reply pauses that person, and booking a meeting ends their sequence.
- **Revenue Engine campaigns** (Engage → Campaigns): autonomous outbound that finds people, writes to each one from a dossier, sends, and works replies.
- A campaign's **Sequences tab**: the written steps for that campaign's people.

When someone says "add them to the sequence", ask which page they mean.

## Where to go next

- [Every page, explained](/help/articles/om-page-directory)
- [The daily routine](/help/articles/om-daily-routine), [the weekly routine](/help/articles/om-weekly-routine), [the monthly and quarterly routine](/help/articles/om-monthly-routine)
- [The Revenue Engine, end to end](/help/articles/om-revenue-engine-lifecycle)
- [The autopilots and what runs on a schedule](/help/articles/om-autopilots-and-schedules)
- [Glossary](/help/articles/om-glossary) and [Troubleshooting](/help/articles/om-troubleshooting)`,
  },
  {
    slug: "om-page-directory",
    categorySlug: "operator-manual",
    title: "Every page, explained",
    summary: "Section by section: what each page is for, what you see on it, and the actions that matter.",
    readingTimeMinutes: 14,
    tags: ["operator-manual", "pages", "navigation", "reference"],
    pageKey: "library",
    bodyMarkdown: `The sidebar shows the pages you work in: the quick links Home, Inbox and Tasks at the top, then five sections in the order the work happens: Find, Capture, Engage, Close, and Automate and measure. Calls, LinkedIn, Customers and Inbound wait in a closed **Not set up yet** group under the sections until their page has something in it (a voice agent or call task, a connected LinkedIn account, a customer, or a form, landing page, chat agent or lead). Below them, **All tools** (/v2/library) lists every page, one card each, with a page's tabs and strip links on its card, and **Search…** (Ctrl+K) finds any page or tab by name. At the bottom are **Help Center** and **Settings**, then your name, which opens a menu with the colour theme, dark or light mode, your profile, notification preferences and Sign out. The headings below follow the All tools groups. Hover any sidebar item for its one-line help; the **?** in the top bar opens the Help drawer for the page you are on. Pages marked *admin* are hidden from reps.

## Daily

**Home** (/v2/home) — the attention panel (everything waiting on a human), the 24-hour digest, and what the autopilots did. Work it top to bottom; each row links to its queue. Until a new account is set up, an admin also sees **Set up Velocity** above it: connect a mailbox, add a data source, say who you sell to, launch a campaign, each linking to where it is done; **Hide** puts it away in that browser. Somebody new in a workspace sees **Your first steps** there for their first month: check your name and job title, connect your calendar, write your email signature.

**Home → Pipeline** (/v2/home?view=pipeline, the Pipeline view of Home; it was the Dashboard) — pipeline at a glance: revenue by period, win/loss, stage funnel, top reps, recent deals. Read-only.

**Elsie** (/v2/ai-assistant, or the Elsie button in the top bar, or Ctrl+J; she has no sidebar row) — the guide and assistant in one; she was called the AI Assistant before 2026-11-15. Chat over your own data. She also reads settings, usage, the team, key sharing and the sending mailboxes (never a key or password, and she changes none of them), knows which record you have open, and hands back a guided tour when asked to show something. It searches people and companies, lists sequences, lists and campaigns, reads the pipeline, runs read-only queries over every core table, looks up help, and hands you links. It can *propose* actions — enroll, tasks, add to list, enrich, pause or activate a campaign, draft a campaign, propose meetings, build a list from a filter, pin a company brand, update or archive prospects — which run only when you press Confirm. Admins can also confirm an Off / Approve / Auto dial change from chat; the card names the dial and says what Auto does unattended. Two things it will not do: fully unattended campaign autonomy (a human sets that on the campaign's Settings tab behind the acknowledgement), and composing mail — it can only send what an approval queue already holds (an approved draft, a proposed meeting, a chat follow-up), and the card says so.

**Inbox** (/v2/inbox) — everything that came back, in tabs. **Replies**: genuine replies to sequences, Revenue Engine campaigns and emails written by hand from a shared mailbox, classified, each naming its sequence or campaign and the next thing to do; opening one marks it read, its answer is written and sent right there from the mailbox they wrote to, and Unread and Mine (your own mailbox) narrow the list. **Waiting on you** (?tab=waiting): emails from people and companies you know, where they wrote last, with a drafted answer to check and send, and the companies with an open deal that are going quiet, whose check-in can be snoozed or deleted. **Introductions** (?tab=introductions): people you were introduced to by email; Confirm checks what the email said and adds them to People and your contacts, at their company, and a reply with your open times can be drafted. **Mailbox** (?tab=mailbox): your connected email account, with Reply, Reply all, Forward and Compose; "Read the whole conversation in your Mailbox" under a reply lands here. **LinkedIn & social** (?tab=social): replies to our outreach, and All chats to read and answer live. **Calls** (?tab=calls): the voice agents' calls. **Notifications** (?tab=notifications): mentions, tasks, deals, renewals, approvals, workflow and engine events. The old Inbox, My Mailbox, Conversations and Unified Inbox addresses open the matching tab.

**Tasks** (/v2/tasks) — your queue, including AI-proposed draft tasks awaiting approval. Assign a task to a teammate when you create it (blank means you), see the owner on every queue row, and filter the queue by assignee; the assignee is notified when it is not you.

## Find

**People** (/v2/people) — two tabs since 6 December 2026. **Saved** is the master person table: everyone already in the workspace. Filters for title, seniority, company, email status, confidence tier, verification, list and campaign membership, and **Lead or contact** (A lead or contact / Not yet a lead or contact; it was called Saved status); the three tiles in the filter rail read **All · Lead/contact · Not yet**. The **Add to ▾** menu adds to a list, enrolls in a sequence, adds to a campaign (the Add existing wizard), enriches, verifies, converts to a lead, creates a task or archives. The person drawer shows the dossier, the data-source chips (where each fact came from), memberships and the timeline. **Send email**, or the address itself, opens Velocity's own email box: choose the mailbox it leaves from, and it shows on their Activities once sent. **Needs Review** is the verification filter. **Net new** is described next; **Look up by name** in the header opens it.

**People → Net new** (/v2/people?tab=net-new) — people in the prospect sources who are not in the workspace yet, in one search: a rail with two ways to ask and one results table for whichever was asked last. In the rail, **Find a person or a company by name** (your own records first, then the table asks before looking in the prospect sources), then **Or by role, company and place** (it was the Source search tab of Data tools: the prospect databases in waterfall order, free previews where a source allows them, a batch target and Run; the source strip and Earlier searches sit above the table, and Promote selected shows the spend first). Folded underneath, **More ways to search: web discovery and LinkedIn search**, open by itself while finds wait for review (it was the Find prospects tab: Person or Account discovery with Sources for this run, Review before saving, the LinkedIn search card, run detail, Recent discovery runs, and the Needs Review and Verified queues). Each search asks before it spends. The old addresses /find-prospects, /v2/data-enrichment?tab=find-prospects and ?tab=source-search open this tab.

**Companies** (/v2/companies) — every company with its people, enrichment, brand identity (pin the right logo and domain; pins beat every provider), deals and activity. **Relationships** (/v2/companies/relationships) lists every company with an open deal, a contract or a conversation in the last 90 days, scored from 0 to 100 on what is on record, the weakest first, each with the one thing to do. One whose check-in was snoozed (until a day) or deleted (until somebody is in touch again) is under **Put away**, where Bring it back undoes it. Another tab, since 7 December 2026, is **Mindmaps** (/v2/companies/mindmaps; /mindmaps redirects): account maps — org charts, buying committees, deal plans — with tasks and notes made from a node; a map opens at /mindmaps/ID.

**Lists** (/v2/lists) — one page with three tabs since 7 December 2026: **Lists**, **Segments** (/v2/lists/segments) and **Auto-enroll rules** (/v2/lists/auto-enroll). A list is a named static set of people or companies for targeting and bulk actions. Rename or delete a list from its row's ⋯ menu or with Delete list on its own page; tick several rows to delete them together. Deleting a list is permanent, and the people and companies on it stay.

**Data tools** (/v2/data-enrichment; called Data Enrichment until December 2026) — the hub. Its tabs: Data health center, Import contacts, **LinkedIn import** (?tab=linkedin-import; paste or upload LinkedIn profile URLs to enrich and match them to People — its own page at /v2/data-enrichment/linkedin until 7 December 2026, which redirects), Job change alerts and Form enrichment; Find prospects and Source search moved to People → Net new on 6 December 2026. The CRM tab was removed on 7 December 2026: it only said that syncing with an outside CRM is not available. *Enrich* fills missing emails, titles and companies (select people → Enrich ▾ → Enrich fully). *Import Contacts* brings in a CSV with exact-match column mapping and per-destination required fields. *Data Health* shows three separate checks — duplicate People, duplicate contacts, and people split across People and Contacts (one human with a People row and a CRM contact that are not linked) — plus field gaps and import audits. **Duplicate People (merge)** is the People merge: two People rows holding one email collapsed into one, preview first, then confirm. **Merge all N shown** merges every group listed in one confirmed click; the confirm names how many rows will be deleted and every address the LinkedIn pass drops, and any group that changed since the list loaded is refused. The survivor is the row a contact already points at, otherwise the lowest id; it keeps every value it already has and fills its blanks from the rows being deleted, so a phone on one and a city on the other both survive; everything pointing at the deleted rows — contacts, enrolments, drafts, replies, campaign queues, saved lists, tasks, meetings, activity, scores and the LinkedIn dossier — is repointed first, and where only one row per person is allowed the rows are combined into that one rather than dropped. The confirm carries the ids the preview showed: if the rows change while the dialog is open (a new import row, or a contact linked from the section above), the cluster is refused rather than merged onto a different survivor. It is admin-only and **irreversible** — the losing People rows are deleted and only the audit log keeps a copy, which is written before anything is destroyed. **Duplicate People (same LinkedIn profile)** is the same merge run on a second key: it groups rows that name the same linkedin.com/in/ profile (ignoring www., capitals, a trailing slash and tracking parameters) and finds the duplicates the email pass cannot — two rows for one person whose addresses enrichment guessed from different patterns, e.g. tyler@richeymay.com and tyler.house@richeymay.com. Rows with no LinkedIn URL are never grouped, and neither are rows whose URL is a placeholder like /in/unknown or /in/N/A — one of those can be held by dozens of unrelated people. Because those rows hold different addresses the merge drops one: the survivor is the row a contact points at, otherwise the row whose address was verified valid (an invalid one is never preferred, and a row with no address at all never wins on a verdict), otherwise the lowest id — and the verdict stays with the address it describes, so a survivor keeping its own address is never relabelled valid or invalid by the row being deleted — and the dropped address is named in the preview before you confirm and written to the audit log, because Velocity has no second-address field on a person and this merge does not invent one. The **Enrichment sweep** and **Company backfill** cards run backlog email-finding and LinkedIn company backfill on their own dials and daily caps.

**Segments** (/v2/lists/segments, a tab of Lists; /segments redirects, and a segment's own page stays /segments/ID) are saved audiences that stay current; **Auto-enroll rules** (/v2/lists/auto-enroll, the next tab; /segment-rules redirects) enroll matches into a sequence, and Autopilots shows the same rules with their switches. Segments are built from the people in People (they read Contacts until November 7, 2026); to put a lead into outreach use Add to… on the Leads page. (The Broadcasts page that prepared one message to a segment was retired on 2026-10-27; a fixed-copy Revenue Engine campaign does that job.)

## Capture

**Leads** (/v2/inbound/leads, the first tab of **Inbound**) — inbound and engaged people awaiting qualification: score, owner, status new → working → qualified or unqualified → converted. **Convert** creates the account, contact and opportunity together.

**Website visitors** (/v2/inbound/website-visitors) — visits to your site and the pages that show intent (pricing and demo pages are high); it does not identify companies, and it names a visitor only when they came through a link to your site in a Velocity email, which carries a signed id for the person it went to (while click tracking is on). **Forms** (/v2/forms) — embeddable capture forms; submissions create and route leads. **Landing pages** (/v2/landing-pages, admin) — hosted pages at /l/your-slug with a capture form, optional booking button and the chat bubble. **Chat agents** (/v2/chat, admin) — the website chat widget: persona, greeting, qualifying questions, what it knows, booking user, its own Off / Approve / Auto dial, and a follow-up dial for visitors who left an email without booking.

## Engage

**Campaigns** (/are/campaigns) — the engine's campaigns. Under each name: how many people are in line for a message, how many wait for approval, and how many are on hold because their address isn't marked valid. Its strip: **Hub**, **Campaigns**, **Approvals**, **Campaign results**, **ICP Agent** and **ARE Settings**. **What it sells** (in the New Campaign box, under a row's three dots, beside each campaign on the **Hub**, and under the campaign's Settings) ties a campaign to one product: its empty Targeting boxes come from that product's own customer profile, and its emails are about that product alone. Under a row's three dots, **Clone** copies a campaign's setup into a new draft and **Archive** takes it out of the list and keeps everything (the **Archived** button shows them, **Unarchive** brings one back). **Approvals** (/are/approvals, on that strip) is one queue of every campaign's waiting prospects. Detail tabs: Prospects (queue, approve, reject, restore, Add existing), Sequences (each person's written steps with a quality score), Step performance (sends, opens, replies and meetings per step, table and funnel), A/B (variants and winners), Signals (opens, clicks, replies, bounces), Rejections (auto-screened people with reasons), Sources, Logs, Settings. See [The Revenue Engine, end to end](/help/articles/om-revenue-engine-lifecycle).

**Revenue Engine** (/are, **Hub** on the campaign strip) — the hub: funnel from discovered to meetings, per-campaign status, engine logs, ICP link, routing suggestions and campaign proposals.

**Playbooks** (/playbooks) — ready-made starts for tasks, sequences and campaigns: see who each reaches, get a draft, review it.

**Sequences** (/v2/sequences) — fixed multi-step flows with merge tags, delays and subject tests; enroll people or lists; drafts land in Email Drafts when review is required.

**Emails** (/v2/emails) — every email in and out, sitewide. **AI Pipeline** and **Email Drafts** are saved filters of this page where you approve, edit or discard.

**Replies** (Inbox, /v2/inbox) — inbound replies that need a human, classified with sentiment and a suggested reply. Handling one stops the sequence for that person. The Social counters count replies to OUR outreach only (a DM from someone we messaged or invited first), so they will not match a raw DM count; strangers sit under the **Not our outreach** filter, unclassified and never auto-answered.

**Calls** (/v2/calls) is the call queue and log, plus the AI voice agents: they answer calls to their numbers, and place the outbound calls a manager or admin approved under AI calls → To approve. On incoming calls the agent works out what the call is about, then answers, takes a message, offers a meeting, or puts the caller through to the phone set on the agent (**Put calls through to**). Every call is logged with its transcript and a summary (reason, mood, urgency, promises); messages and promises become tasks for the agent's owner.

**LinkedIn** (/social; called Social until December 2026) — LinkedIn invites, DMs and replies under the Social Autopilot and LinkedIn limits. **LinkedIn limits** (/v2/settings/linkedin-limits, a Settings section, on the LinkedIn page's strip) — per-account caps, pacing, working hours and the Active/Paused switch; people searches, invites, messages and profile lookups all pass this gate, so Paused stops the Revenue Engine's LinkedIn discovery too.

## Close

**Meetings** (/v2/meetings; its **Calendar** tab is your synced calendar) — proposed, invited, scheduled, completed, no-show. Confirm AI proposals here; a proposal whose offered times have all passed shows a **Regenerate** button (fresh future times, fresh invite). Each autopilot tick also moves outdated ones to new times by itself, and "Regenerate outdated" does the whole queue, 10 per click; both keep the invite's wording, and write it again only where the new times do not fit the text. Offered times start between 9:00 and 16:00 in the workspace time zone; a proposal holding any time outside that window, or on a public holiday, counts as outdated too. Tick several proposals to dismiss them together; dismissed ones wait in the **Dismissed** tab, and the autopilot leaves those people out, along with anyone who declined before and anyone whose address is not marked valid. Invites go only to valid addresses: a card for any other can't be approved until the address is checked (**Verify** on their page) or replaced in People. **Past** first asks whether each agreed meeting took place (**It took place** / **They didn't come**; the tab's number counts them), and lists invites whose time went by without a yes, with **Offer new times** to draft a new proposal. On **Upcoming**, a meeting's menu has **Move to another time**: the calendar invite moves with it. Your **booking link** lives here: set its timezone (it defaults to UTC), and under **Availability** choose whether people can book you on public holidays (blocked to start with). **My Calendar** (/calendar, on the Meetings strip) — your schedule synced from your calendar provider, including meetings the AI booked.

**Pipeline** (/pipeline) — the one deal board: every opportunity by stage with value, win probability and next step. Drag a deal or use its **Move** menu (a move to a lost stage asks why); start one with **New opportunity**, or **Start a deal** on a person's page (**Deals**) or a company's (**Deals** tab); filter by **Owner** and **Close date**; fold the won and lost columns, and **Show more** pages past their latest 50. The **Deal Autopilot** dial (Off, Approve, Autonomous) and **Analyze with AI** sit in the header; the **Pipeline Alerts** strip lists stale, low-probability, no-champion and slipped deals.

The **Forecast** view beside the board is Velocity's one forecast: the forecast call first (Closed, Commit, Best case and Pipeline for this quarter, next quarter or this year, on the workspace's fiscal quarters, with quota pacing and each deal's category), then the weighted pipeline with AI commentary (the retired Forecast page's address opens it); **New opportunity**, **Export CSV** and a switcher between your configured pipelines are in the header too.

**Proposals** (/proposals) are client-facing documents with sections, milestones, a portal link and an e-signature on accept; their **Pricing** section is a versioned quote priced from the **Product catalog** (/products, on the Proposals strip), and saving it can set the deal's value. A product's own page says what it does, what it costs, who it is for and which campaigns sell it.

**Customers** (/customers) are won accounts, and companies you add yourself, with health tiers; on its strip, **Renewals** (/renewals) track contract stages from 90 days out; **QBRs** (/qbrs) hold AI-drafted prep and history, and turn next actions into tasks.

## Automate and measure

**Autopilots** (/v2/workflows; called the Autonomy Center until December 2026) — every Off / Approve / Auto dial on one screen, grouped by what each does (Sends to people, Spends credits, Changes records), plus AI-suggested workflow rules. Admin-only to change. **Workflow rules** (/workflows) are on its strip.

**Research** (/research) — the markets you sell into and the sectors inside them: buyers and pains, targeting and never-target words, messaging, market facts and sources, each with version history. Managers and admins edit; only this workspace sees it. Its tabs are **Personas** (/personas) and **ICP Agent** (/are/icp). See [Research: markets, sectors and personas](/help/articles/research-markets-sectors).

**Analytics** (/v2/analytics) is one page with tabs: **Overview**, **Campaign results**, **Reports**, **Dashboards** and **Quota**. Overview is the one cross-channel funnel: five bands over ONE population — the people the engine sourced — all time, every campaign, stated on the page. A campaign's Step performance tab answers a narrower question (one campaign's journeys, step by step) and is not expected to match band for band. **Reports** (/reports) is the row-level builder with schedules. **Dashboards** (/dashboards) hold custom boards, with a filter bar for date range, owner, stage and source. **Campaign results** (/are/performance; called Engine Performance and What's Working until December 2026) shows what the engine sent, booked and learned, filtered by campaign and dates, with a CSV export. The forecast is on Pipeline (above); the Quota tab holds the targets. The **Email** section at the foot of Overview (it was the Email tab; /email-analytics opens it) shows sends, opens, clicks, replies and bounces, with sequence, CRM and AI-draft email and Revenue Engine campaign email counted apart, reply rates from matched replies only, and the same numbers as the Emails page. Campaign links are not click-tracked, so a campaign's clicks show as site visits from its links.

## Settings and help

**Settings** (/v2/settings, the **Settings** row at the bottom of the sidebar, for everyone) — opens on an overview of seven groups, inside the app frame; a section is /v2/settings/ID. **You**: profile (with MFA), appearance, email signature, notifications, social accounts. **Workspace and team**: overview, users and teams, sharing (admin: let another workspace use this one's mailboxes and keys), SCIM provisioning (admin), security, notification policy, branding, audit log, engine status (admin: is every engine running), tour builder, danger zone. **Sending**: mailboxes, sending accounts (set a display name on every sender; it is the From header and the signature), sender pools, deliverability, suppressions, connected accounts, email delivery, LinkedIn limits, voice agents and numbers. **Data and sources**: data sources, enrichment sweep, imports and exports, data enrichment. **AI**: integrations (AI keys, model tiers, webhooks), brand voice, knowledge base. **Sales setup**: pipelines, fit rules (who is a good fit: the rules behind every person's and company's Fit score), lead scoring (press **Recompute all** after enrichment waves), lead routing, territories, custom fields, proposals. **Billing and plan**: billing and credits. Each page that used to stand alone (/sending-accounts, /lead-scoring, /team and the rest) redirects to its section, query string kept.

**Help Center** (/help).

## Public pages

/b/slug booking, /c/slug chat, /l/slug landing page, and proposal portal links. None require a login.`,
  },
  {
    slug: "om-data-model",
    categorySlug: "operator-manual",
    title: "Records and their lifecycles",
    summary: "People, Leads, Contacts, Accounts, Deals, Customers, Tasks, Meetings, campaign prospects — what each is and every status it can have.",
    readingTimeMinutes: 8,
    tags: ["operator-manual", "data", "statuses", "reference"],
    pageKey: "people",
    bodyMarkdown: `## The funnel every record moves through

\`\`\`
People → Net new / Import / Campaign discovery
        |
        v
    PERSON (People)  --engages-->  LEAD  --Convert-->  ACCOUNT + CONTACT + OPPORTUNITY
                                                             |  stages
                                                             v
                                       WON -> CUSTOMER      LOST -> account kept
\`\`\`

## Four person-shaped records, on purpose

| Record | Page | What it is | Created by |
|---|---|---|---|
| Person | People | The master record: email and its status, LinkedIn, company, confidence, fit score, provenance | People → Net new, import, discovery, wizard |
| Lead | Leads | Engaged or inbound, awaiting qualification; scored and routed | Forms, pages, chat, booking, New lead |
| Contact | Companies → people | The durable person on an account | Lead conversion, import |
| Campaign prospect | Campaign → Prospects | That person inside one campaign, with its own enrichment and sequence status | Discovery, Add existing, routing, proposals |

One human can be in several campaigns; each membership is its own row pointing back at one Person.

## Statuses

**Lead**: new → working → qualified or unqualified → converted.

**Opportunity stage**: free text, defined per pipeline behind the **Configure pipelines** button on Pipeline. The seeded default pipeline uses discovery → qualified → proposal → negotiation → won → lost, but any stage can be renamed or replaced. What decides revenue, losses and open forecast is the **Won** / **Lost** tickbox on the stage, not its name. Each deal has value, win probability, close date, days in stage and an AI next step.

**Customer**: tier enterprise / midmarket / smb; health healthy / watch / at risk / critical; renewal stage early → 90 days → 60 → 30 → past due → renewed or churned. The stage is **derived from the contract end date**, not set by hand: more than 90 days out is Early, then the 90 / 60 / 30 day buckets, and **past due** (stored as at_risk) means the end date has passed with no outcome recorded — it is a statement about the DATE, not about the health score beside it. **Renewed** and **churned** are outcomes, and the only thing that records one is a contract amendment (Customers → a customer → Add amendment, type renewal or termination); nothing derived ever overwrites them.

**Task**: open, in progress, snoozed, done, cancelled, and **draft** (AI-proposed, awaiting approval). The ... on a task, wherever it is listed, snoozes it until a day or deletes it for good; cancelling keeps it in the history. Types include call, email, meeting, LinkedIn, follow-up, meeting prep, CRM update.

**Meeting**: proposed (candidate times, nothing sent) → invited → scheduled → completed, no-show, cancelled or rescheduled. Source: manual, AI, campaign reply, inbound.

**Sequence**: draft, active, paused, archived. **Enrollment**: active, paused, finished, exited; a reply pauses, and booking a meeting exits it ("Booked a meeting") unless the sequence switches that off.

**Campaign**: draft → active → paused. Only active campaigns run; pausing also stops enrichment spend. A campaign can be **archived** (paused if it was active, out of the list, everything kept, Unarchive brings it back) and **cloned** into a new draft. The page has no button that marks a campaign completed: when every prospect has finished, the owner gets a notice and archives it. Autonomy: full, batch approval (default), review and release.

**Campaign prospect**: enrichment pending → enriching → complete or failed; sequence sourcing (discovered without an email — staged outside the queue, shown only as "finding email", admitted to pending when the AI lands an address, rejected if it can't) → pending → approved → enrolled → completed, replied, paused, canceled, or skipped (rejected; restorable from the Rejections tab). A prospect without an email is never in a campaign's queue. Each has a dossier, an ICP score and, once written, a sequence with a quality score out of 40. Each step becomes a scheduled row that turns into sent (with opens) or skipped.

**Person quality**: email status valid / accept-all / unverified / invalid; confidence tier high / medium / low; verification verified / needs review / rejected.

**Reply classes**: willing to meet, follow-up question, referral, out of office, left company or wrong person, not interested, unsubscribe, other. Sentiment positive / neutral / negative / objection.

## Roles

super_admin (everything, including creating and transferring workspaces) → admin (settings, dials, team, sending) → manager (team views and approvals) → rep (own records and queues). Dials are admin-only.

## Lists, segments, personas, ICP, brand voice

Lists are hand-picked and static. Segments are rule-based and stay current. Personas describe the buyers (who to find, what they care about, pains, objections, angle) set a new campaign's targeting, and are read by the AI writers; they live under Research, optionally in a sector. The ICP profile is regenerated from won deals and engagement on the workspace's ICP Re-inference Schedule (ARE Settings) — daily by default, and Manual Only turns the automatic pass off — and drives discovery targeting. Brand voice (tone, vocabulary, avoid-words, from-name) is read by every AI-written email and chat reply.`,
  },
  {
    slug: "om-revenue-engine-lifecycle",
    categorySlug: "operator-manual",
    title: "The Revenue Engine, end to end",
    summary: "Campaign anatomy, the seven-phase engine loop, how people enter, the human gates, how to read a campaign, and the checks before you go live.",
    readingTimeMinutes: 10,
    tags: ["operator-manual", "are", "campaigns", "engine"],
    pageKey: "are",
    bodyMarkdown: `The Revenue Engine is the one part of Velocity that spends real sending reputation. Understand it before you switch a campaign to active.

## Campaign anatomy

- **Targeting** — titles, industries, geographies, keywords, company size, personas. Drives discovery and the fit screen. Weak targeting makes weak prospects; invest here first.
- **Prospect sources** — which discovery sources the campaign may use. An explicitly empty list means **no discovery**: use that for a curated campaign you seed by hand.
- **Target prospect count** — discovery runs only while working prospects are below it.
- **Copy mode** — per person (the writer reads the dossier, your brief, brand voice and personas) or fixed (one template with merge tags).
- **Sequence prompt** — the brief in the writer's ear. State in one plain sentence what you do, give the voice, and give the do-not list: no invented programs or numbers the dossier does not show, one meaning across all steps (a new angle is a new question, not a new product), no credentials in names.
- **Cadence** — steps with day offsets (default gap seven days), email or LinkedIn, optional A/B variants per step.
- **Autonomy** — full (discover to send with no human), batch approval (you approve enriched batches; the default), review and release (you approve each person).
- **Screen** — the enrichment fit gate (default 40), the auto-approve threshold, and the auto-reject floor (fit below 30 is skipped with a reason in Rejections).
- **Daily send cap**, sender or pool, suppression list, goal.

## The engine loop (every three minutes)

1. **Enrich** — pending people across all active campaigns, one at a time, best fit first.
2. **Screen** — approve or reject per the autonomy mode and thresholds.
3. **Write** — a sequence for each approved person; a judge that can see the dossier scores it out of 40.
4. **Enroll** — steps become scheduled sends on the cadence. Steps already sent are kept on re-enrol.
5. **Dispatch** — due steps send through the pool within the campaign's daily cap AND each mailbox's own daily and hourly caps (one allowance per mailbox, shared with sequence, CRM, Inbox and warmup sends), and outside BOTH suppression lists (the campaign's own and the workspace's site-wide one); every campaign email carries one-click unsubscribe headers, plus your opt-out footer when that setting is on; the sender's display name becomes the From header and the signature; tracking is injected.
6. **Complete** and recount the funnel.
7. **Discover** — if the queue is drained and below target, pull from one source.

The Logs tab shows each phase per tick. A paused campaign runs none of this and spends nothing.

## How people enter a campaign

- **Discovery** as above.
- **Add existing** (Prospects tab): a three-step wizard. *Select* from a table with search, filters and select-all, or from a list. *Verify* shows duplicates already in this campaign and where each person is in other campaigns and sequences. *Add* pushes in batches; pushed people are enriched one at a time in the background.
- **Campaign routing** (a dial on Autopilots): every 30 minutes, people in no campaign are matched to the best-fit active campaign — suggested in Approve, enrolled in Auto, within a daily cap.
- **Campaign proposals** (same dial): hourly, people no active campaign fits are clustered into proposed new campaigns with a name, targeting, a drafted brief and the people. Create (born as a draft with its people pending), redraft, or reject from the hub.
- **Elsie** can draft a campaign or propose enrollments; both wait for your confirm.

## The human gates

In batch approval, the engine enriches and then waits. On the Prospects tab, select the rows and press **Approve**; that is the gate every send waits behind. Approve exactly the people you looked at: discovery may have added strangers since, so check the count before you press. Reject sends a row to Rejections with a reason; Restore brings it back. The Home attention panel counts pending approvals per campaign, and the **Approvals** page (Revenue Engine sub-nav) lists every campaign's waiting prospects in one queue, with filters and an approve-by-score that counts before it approves.

## Reading a campaign

- **Prospects** — enrichment and sequence status per person, fit score, filters.
- **Sequences** — every written step with subject, body, day, variant and the quality score; regenerate or edit.
- **Step performance** — sends, opens, replies and meetings per step and variant in a sortable, filterable table, plus the funnel diagram.
- **Signals** — opens, clicks, replies, bounces and unsubscribes as they arrive.
- **A/B** — variants per step and the promoted winner.
- **Rejections** — who was screened out and why; restore real fits.
- **Logs** — what the engine did each tick.

## Replies and the sender

A reply marks the person replied, stops their remaining steps and lands in Inbox → Replies, classified. Mailboxes are polled every minute. **SendGrid senders have no inbox**: set their Reply-To to a mailbox that is connected under Settings → Mailboxes, or replies will never appear. Set a **display name** on every sender; it is the From header and fills the signature.

## Workspace limits and notices (Revenue Engine settings)

**Max Concurrent Campaigns** (default 5) is how many campaigns may be *active* at once. It is checked when a campaign is launched, when one is started from draft or pause, and when the Auto router accepts a proposal — never while a campaign is running, so moving the slider down will not freeze work in flight. At the limit, starting another is refused with the count and the limit, drafts are still allowed, and pausing a campaign frees a slot at once. Only an **admin** can raise it, and the reps who hit it cannot, so the message tells them to ask one. The Auto router does not fail at the limit: it leaves the proposal pending on the hub for a human.

**Notification Preferences** are three switches: meeting booked (on), prospect auto-approved (off — one digest per campaign per engine pass, only in full autonomy), and ICP profile updated or restored (on, and it covers the automatic re-inference as well as the buttons). Two ARE notices are **not** covered by them and always arrive: engagement signals (every open, click and LinkedIn accept) and the weekly rejection digest.

**Brand voice is not set here.** ARE writes in the one workspace Brand Voice profile (the Brand Voice page, or Settings → Branding). Turning **Apply to AI** off there stops every AI writer using it, ARE included — check that first when copy ignores the tone you set.

## Before you set a campaign active

1. Sender display names set; reply mailbox connected.
2. Sources are what you intend (empty for curated).
3. The prompt has your voice and the do-not list.
4. Daily cap set (start at 20 to 30).
5. Booking link timezone set.
6. Read the first three written sequences; fix the prompt and regenerate before approving.
7. Approve a first batch of about ten, watch Signals for 48 hours, then widen.

See the process [Launch a Revenue Engine campaign](/help/articles/om-process-launch-campaign).`,
  },
  {
    slug: "om-autopilots-and-schedules",
    categorySlug: "operator-manual",
    title: "The autopilots and what runs on a schedule",
    summary: "Every dial with what Approve produces and what Auto does, the jobs that run in the background and how often, workflow rules, and the budgets that cap them.",
    readingTimeMinutes: 8,
    tags: ["operator-manual", "autopilot", "automation", "schedule", "budget"],
    pageKey: "workflows",
    bodyMarkdown: `## The dials

All on the **Autopilots** page (sidebar: *Automate and measure → Autopilots*); admin-only. Everything defaults to Off except Optimisation, which defaults to Approve.

| Dial | Approve produces | Auto does |
|---|---|---|
| Task Autopilot | draft next-best-action tasks | open tasks |
| Meeting Autopilot | proposed meetings with candidate times 9:00–16:00, spread across proposals and around the owner's live calendar; edit, regenerate, reassign, approve | Autonomous: sends each new invite as it is drafted, inside the send window; the queue still needs approval |
| Conversation Autopilot | classifies every reply with a suggested answer | acts per class: willing-to-meet gets your booking link, unsubscribe goes on suppression, referral becomes a task |
| Deal Autopilot | draft next-step tasks carrying a suggested win probability | writes next step + win probability onto the deal and opens follow-up tasks |
| Social Autopilot | draft invite tasks (up to 80 waiting) | sends LinkedIn invites at the pace the LinkedIn limits allow, opener on accept |
| Job-change Autopilot | re-engagement tasks when a move is detected | starts the re-engage sequence |
| Chat agent | chats, captures the lead, qualified visitor becomes a task | books the meeting itself |
| Chat follow-up | drafts one follow-up to a visitor who left an email and did not book | sends that email |
| Enrichment sweep | attended runs only | unattended backlog email-finding every six hours |
| Company backfill | attended | unattended LinkedIn company backfill (about 100 lookups a day) |
| Campaign routing and proposals | suggestions and proposed campaigns on the hub | enrolls best-fit people, within a daily cap |
| Optimisation | proposals from outcomes | edits sequences within limits; auto-reverts what made outbound worse |
| Email AI auto-send | off | high-scoring AI drafts send themselves |

**The send window.** Everything above that sends to prospects on its own (campaign emails, sequence auto-send and LinkedIn DMs, Autonomous invites, reminders, booking-link replies, chat follow-ups) waits for the workspace's send window: Settings → Workspace overview, default 6 AM–5 PM Monday to Friday in the workspace time zone. Held work goes at the first check inside it, except a Social Autopilot opener, which becomes a task for the rep, and a booking-link reply still held after a week, which is dropped. What a person clicks (Approve & send, Send now) is never held.

A sane starting posture: everything that only does work (tasks, deals, sweeps, backfill, job change, the chat agent) on Auto; everything that sends (meetings, conversation replies, social, chat follow-up, email auto-send, campaigns in full mode) on Approve until you have read a week of its output. Promote one dial at a time so you can tell which change caused what.

## What runs in the background

| Job | Every | What it does |
|---|---|---|
| Revenue Engine tick | 3 min | enrich, screen, write, enroll, dispatch, recount, discover |
| Sequence engine | 5 min | advance enrollments, then the AI auto-send pass |
| Reply poller | 1 min | pull new replies from connected mailboxes |
| Conversation autopilot | 5 min | classify and act on replies |
| Pipeline alerts | 15 min | stale, low-probability, no-champion, slipped deals |
| Chat follow-up | 15 min | one follow-up per abandoned qualified chat |
| Task autopilot, campaign routing, warmup, calendar and OneNote sync, company-name verification | 30 min | |
| Meeting autopilot | 45 min | propose meetings for ready prospects |
| Social autopilot | 10 min | LinkedIn invites, or invite tasks on Approve |
| Segment rules, scheduled reports, campaign proposals, meeting reminders, proposal expiry reminders, deal autopilot | hourly | |
| Enrichment sweep, company backfill, photo and logo backfill, brand reconcile | 6 h | data-quality backfills |
| Attribution of optimisations | 12 h | judge and revert |
| Optimisation, nightly AI batch, LinkedIn job-change check, hygiene backfills | daily | |
| ICP inference | daily pass | per-workspace: the pass runs daily but honours each workspace's ICP Re-inference Schedule (daily / weekly / on new won deal / manual) |

Archived workspaces are excluded from every job.

## Workflow rules

**Workflow rules** (open **Autopilots** and click **Workflow rules** on its strip, or search for it with Ctrl+K) are deterministic if-this-then-that automations, separate from the AI dials. Triggers (six, and only six — *field equals* and *schedule* were retired; a saved rule on either is flagged "never fires"): record created and record updated, each scoped on the rule to leads, contacts, opportunities or any; stage changed (all five stage-writing paths, including an accepted proposal); task overdue; signal received (job change); deal stuck (nightly, and its conditions apply). Accounts are not a scope yet. The conditions a record rule offers are the fields that event carries and nothing else, so "why did my rule never fire?" is usually a condition on a field the payload does not have — a lead has no score yet when it is created (scoring runs afterwards), and a contact has no stage. Actions: webhook, Slack, Teams, create task, notify, update field, enroll in sequence, AI email draft. Bulk paths — imports, prospect imports, ARE bulk approval — never fire rules, and a burst of public form submissions is capped per minute. **Test (sends nothing)** lists what each action would do and runs none of them. The Autopilots page also suggests rules from what it observes; adopt the ones that describe something you actually do.

## Budgets and caps

- **Monthly AI budget** (Settings → Billing and credits): tokens; 0 means unlimited.
- **Verification credits** (Reoon) and prospect-database email lookups: monthly cycles, no rollover; the sweep's daily cap tunes spend.
- **LinkedIn**: about 100 lookups a day per connected account; invite caps on LinkedIn limits (on the LinkedIn page's strip).
- **Daily send caps** per campaign and per sender; sender pools spread load.
- Interactive AI calls are rate-limited per user (about 30 a minute); background jobs are not.`,
  },
  {
    slug: "om-daily-routine",
    categorySlug: "operator-manual",
    title: "The daily routine",
    summary: "The ten-minute loop everyone runs from Home, plus the SDR, AE, customer-success and admin blocks, and the end-of-day close.",
    readingTimeMinutes: 7,
    tags: ["operator-manual", "routine", "daily", "playbook"],
    // 2026-11-15: was "home", which no route resolves to; /v2/home resolves to "dashboard".
    pageKey: "dashboard",
    bodyMarkdown: `The pattern under every routine: the machines act, the attention panel confesses, a human reads the confession. Daily is for sends and replies.

## Everyone: the ten-minute loop

1. **Home → attention panel**, top to bottom. Each row is a queue; empty the queue, not the row.
   - **AI drafts** (Emails → AI Pipeline): approve, edit or discard. Read at least two in full every day; you are training your own trust.
   - **Engine approvals** (campaign → Prospects, or the Approvals page for every campaign at once): release the batch if the campaign runs batch approval. Nothing sends until you do.
   - **Replies to answer** (Inbox → Replies): answer within one business day. **Away notes** are listed apart; press **Resume when they're back** once for all of them. A human reply beats any sequence step, and handling one stops the sequence for that person.
   - **Proposed meetings** (Meetings): confirm or decline the candidate times.
   - **Draft tasks** (Tasks): accept or dismiss the next-best actions.
   - **Routing suggestions and campaign proposals** (Revenue Engine hub): decide; the engine keeps proposing until you do.
2. **Inbox → Notifications**: read the engine events. Anything red (bounce spike, failed send, expired credential) is fixed before noon.
3. **Today's meetings** (Meetings, or its Calendar tab): open each record for the prep note; afterwards set the disposition and log the activity.
4. **Tasks due today**: work them or reschedule with a reason.

If the panel is empty, you are done with this block.

## SDR block (about 45 minutes)

1. **Needs Review** (People → Saved, verification filter; new finds waiting for review are on People → Net new): fix emails, verify, archive junk. 15 minutes.
2. **People → Net new**: search against today's ICP slice — one title, one industry, one region — into a named list. 15 minutes.
3. **Enroll** the high-fit, valid-email people into the right sequence or campaign from People → Add to ▾. For campaigns use the Add existing wizard so duplicates and other memberships are visible before you commit. 10 minutes.
4. **LinkedIn**: accepts and replies, within LinkedIn limits. 5 minutes.

## AE block (about 30 minutes)

1. **Pipeline**: every open deal has a dated next step and an owner; move stages honestly.
2. **Pipeline Alerts**: clear each alert by acting or by acknowledging with a note.
3. **Proposals**: anything sent more than five days ago without an open gets a call task.
4. Log every touch on the record; it feeds the Deal Autopilot and the forecast.

## Customer success (about 15 minutes)

1. Customers at risk or critical get a touch today.
2. Renewals in the 30 days or past due columns have an owner and a dated plan. Those columns fill themselves off the contract end date, so a card sitting in the wrong one means the date is wrong — fix the date or record an amendment.
3. QBRs due this month: review the AI prep draft and schedule the meeting.

## Admin (about 5 minutes)

1. Deliverability: bounce and spam rates, warmup progress, any sender in error. A mailbox that has not reached enough recipients in the last 30 days reads "not enough data" rather than 0% — a blank is not good news, it is no news.
2. Sending accounts: no single campaign saturating a daily limit — "sent today" on Mailboxes is everything that mailbox sent, campaign, sequence, CRM, Inbox and warmup together; display names set on every sender.
3. Audit Log: skim for surprises — deletions, role changes, dial flips. Filter to the entity type or the member you are suspicious about, then **Export CSV**: the download is the filtered set as the server sees it, not just the page in front of you, and it carries the before-and-after values, the IP and the user agent. That is how a skim becomes evidence.

## End of day (5 minutes, everyone)

- Every touch logged; every active deal and hot contact has a dated next step.
- Stages honest; win and loss reasons captured on closed deals.
- AI Pipeline and Email Drafts empty so overnight sends fire.
- No approval requests left unread in Inbox.`,
  },
  {
    slug: "om-weekly-routine",
    categorySlug: "operator-manual",
    title: "The weekly routine",
    summary: "The 45-minute review of what is working: engine performance, campaign health, sequences, replies, data, pipeline, leads, inbound, dials and reports.",
    readingTimeMinutes: 6,
    tags: ["operator-manual", "routine", "weekly", "playbook"],
    // 2026-11-15: was "are-performance", which no route resolves to (every /are page
    // resolves to "are"). Analytics had no article, and this is the weekly numbers review.
    pageKey: "analytics",
    bodyMarkdown: `Same day every week, 30 to 60 minutes. Weekly is for trends: what to double down on and what to retire.

1. **Campaign results** (a tab of Analytics; filter it by campaign and by dates) and each active campaign's **Step performance**: which steps and variants get opens and replies. Retire losers, promote winners on the A/B tab. The optimisation dial tunes within limits; retiring a whole angle is your call.
2. **Campaign health** (Campaigns): per campaign — working count against target, enrichment backlog, the quality-score spread (open two low-twenties sequences and read them), Rejections for false negatives (restore real fits), sources still what you intend, daily cap sane, status as expected — nothing active that should be paused.
3. **Sequences**: enrollment counts, stuck steps, drafts sitting in Email Drafts.
4. **Inbox → Replies**: classification quality. Correct anything misclassified. If "needs classify" grows, the classifier is starved or a mailbox is disconnected.
5. **Data health** (Data tools → Data health center, the sweep and backfill cards): what the sweeps found, credits spent, how many people still lack an email or a company. You are checking for a stall, not doing the work.
6. **Pipeline** (the deal board and Forecast): stage by stage; slipped close dates; deals with no activity in 14 days; forecast against quota. Update win probabilities honestly.
7. **Leads**: anything still new after two days is a routing problem (Lead Routing) or a capacity problem.
8. **Inbound**: the high-intent visitor list, form submissions, three chat transcripts (promote the agent's dial if you approved everything unchanged), landing-page views against submits.
9. **Autopilots**: adopt or dismiss the suggested workflow rules; confirm every dial is still where you meant it.
10. **Reports**: run the saved weekly reports — open pipeline by stage, leads created, calls and meetings — and schedule them to email if the same people read them every week.
11. **Managers**: per rep, replies handled, meetings held, tasks overdue; rebalance load.

Close the week when: performance read, losers retired, pipeline honest, leads routed, data not stalled, dials verified.`,
  },
  {
    slug: "om-monthly-routine",
    categorySlug: "operator-manual",
    title: "The monthly and quarterly routine",
    summary: "Budgets, scoring, ICP, pruning, promoting one dial, deliverability, prompts, customer health, hygiene, access, backup — and the quarterly strategy half-day.",
    readingTimeMinutes: 6,
    tags: ["operator-manual", "routine", "monthly", "quarterly", "playbook"],
    // 2026-11-15: was "settings", which only LinkedIn Limits and Pipeline settings
    // resolve to. The Settings hub resolves to "admin-setup".
    pageKey: "admin-setup",
    bodyMarkdown: `Monthly is for budgets and trust. Calendar 60 to 90 minutes.

1. **Budgets** (Settings → Billing and credits): AI token usage against the monthly budget; verification and email-lookup credit cycles have no rollover — if a cycle ended with credits unspent raise the sweep's daily cap, if it ran dry early lower it; LinkedIn lookup usage.
2. **Recalculate lead scoring** (Lead Scoring → **Recompute all**) and confirm the primary model is still right. A month of enrichment changed the fields it reads.
3. **ICP review** (ICP Agent): read this month's profile against last month's. If won deals moved it, adjust campaign targeting and consider running campaign proposals. If you Restore an older version, it now holds — the automatic pass dates itself from the newest version generated, not from whichever is active — and setting ARE Settings → ICP Re-inference Schedule to Manual Only stops the pass entirely.
4. **Prune**: archive finished campaigns (Archive on the campaign's row or header; there is no complete button, and Unarchive brings one back); archive sequences nobody enrolls into; delete lists that served their purpose; clear Needs Review to zero once.
5. **Autonomy review**: any dial that spent a clean month on Approve with everything approved unchanged is a candidate for Auto. Promote one per month and write down the date.
6. **Deliverability month-end**: warmup graduations, suppression growth, unsubscribes by campaign; retire any sender with rising bounces. Bounce and spam are a rolling 30-day window counted per RECIPIENT, shown only once a mailbox has reached enough recipients to rate, so a quiet sender stays blank rather than looking clean.
7. **Brand voice and personas**: update avoid-words from what replies complained about; add personas for segments that converted.
8. **Prompts**: fold the month's lessons into the campaign sequence prompts as do-not lines; regenerate unsent steps if the change is material.
9. **Customer success**: health tiers reviewed; every card in the 90 days column or nearer has a plan; anything in past due either renews or is recorded as churned; next month's QBRs scheduled.
10. **Data hygiene**: duplicates in Data Health; the Split across People & Contacts list (Link all unlinked, then work the rest); company brand pins and merges; departed contacts re-routed.
11. **Team and access**: roles right-sized; departed members deactivated and reassigned; 2FA is now a workspace policy, not a per-person habit — Settings → Security → Enforce 2FA blocks anyone without an authenticator app (connect your own first; a super admin is never blocked), and a lost phone is an admin reset from the Team page, not a support ticket. Check the session timeout while you are there: it is the absolute age of a sign-in and lands at each member's next one.
12. **Backup**: Danger zone → Export if compliance wants an offline copy; skim the month's Audit Log and export it — Audit Log → Export CSV takes up to 2,000 matching entries, newest first, and tells you if there were more.

## Quarterly (half a day)

- **Targeting strategy**: which ICP slices produced meetings and revenue; rewrite campaign targeting; retire angles; plan next quarter's campaigns (one launch process each).
- **Sequence library**: bake A/B winners into fixed sequences.
- **Forecast accuracy**: compare last quarter's forecast to actuals; adjust stage win probabilities.
- **People and structure**: onboard and offboard, seat count, separate workspaces if brands or regions diverge.
- **Demo workspace** refresh if you demo the product.

Close the month when: budgets set, scores recalculated, ICP reviewed, pruned, one dial promoted or explicitly not, deliverability reviewed, prompts updated, access right-sized.`,
  },
  {
    slug: "om-process-launch-campaign",
    categorySlug: "operator-manual",
    title: "Process: launch a Revenue Engine campaign",
    summary: "The repeatable eight-step launch, from a one-sentence audience to a widened daily cap, with the definition of done.",
    readingTimeMinutes: 5,
    tags: ["operator-manual", "process", "campaign", "are"],
    // 2026-11-15: was "are-campaigns", which no route resolves to; every /are page resolves to "are".
    pageKey: "are",
    bodyMarkdown: `1. **Define the audience in one sentence** — who, and why now. Check the ICP profile agrees; add a persona if one is missing.
2. **Create the campaign** (Campaigns → New): name; **what it offers**, one or two sentences on what you would do for the reader, because every email stays on it (edit it later under Settings, Email Prompt Editor); goal; targeting; **sources** as an explicit list (choose existing people only for a curated campaign — an empty list means no discovery); target count; copy mode per person; the **sequence prompt** with one plain sentence of what you do, the voice, and the do-not list (one meaning across steps, no credentials in names; clients, results, figures and guides you have not written down are already kept out, and an email that still names one is held for review); the **sequence template** (3, 7 or 14 steps, or custom) and the campaign's step gap, one week by default; channels (email and LinkedIn — SMS and AI Voice are shown disabled because no provider is connected); daily cap of 20 to 30; autonomy batch approval.
3. **Sender**: choose the pool or sender; confirm display names are set; make sure the reply mailbox is connected (for SendGrid, point Reply-To at a connected mailbox); set your booking link timezone.
4. **Seed people**: Add existing from a list (the Verify step shows duplicates and other memberships) or let discovery run.
5. **Set active**. Watch Logs for the first tick and Prospects for enrichment. Open the first three written sequences and read them; fix the prompt and regenerate before approving anything.
6. **Approve the first batch of about ten** — exactly those rows. Watch Step performance and Signals for 48 hours for bounces and opens.
7. **Widen**: approve larger batches; raise the daily cap when the bounce rate is low and replies arrive.
8. **Weekly**: run the campaign-health items of the weekly routine.

Definition of done: sender display names set, reply mailbox connected, sources intended, prompt carries voice and do-not list, cap set, first three sequences read, first batch approved by name, replies handled within a day.`,
  },
  {
    slug: "om-process-list-to-meeting",
    categorySlug: "operator-manual",
    title: "Process: from a list to a meeting",
    summary: "Build, enrich, verify, score, enroll, handle the reply, book, convert.",
    readingTimeMinutes: 3,
    tags: ["operator-manual", "process", "sequences", "prospecting"],
    // 2026-11-15: was "people"; the Lists page had no article, and this process starts from a list.
    pageKey: "lists",
    bodyMarkdown: `1. **Build the list**: People → Net new, or the Saved tab's filters → Add to ▾ → List.
2. **Enrich fully**; verify emails; clear Needs Review for the list.
3. **Score**: recalculate fit; keep good and excellent with a valid email.
4. **Enroll**: People → Add to ▾ → Sequence, or a campaign through the Add existing wizard. Drafts appear in Email Drafts if the sequence requires review.
5. **Replies** land in Inbox → Replies; handle them. Willing to meet gets the booking link or proposed times (the reply Autopilot in Auto sends the link inside the send window; the Meeting Autopilot in Autonomous sends invites). A meeting counts as booked only when the prospect accepts the invite. A "Declined: …" email marks an upcoming meeting declined by itself; read the note if they wrote one.
6. **Meeting held**: set the disposition, log the activity, convert the lead, work the opportunity.

Every step is visible on the person's drawer: memberships, timeline, and where each fact came from.`,
  },
  {
    slug: "om-process-inbound-and-replies",
    categorySlug: "operator-manual",
    title: "Process: inbound leads and reply handling",
    summary: "What happens when a form, page, chat or booking creates a lead, the same-day SLA, and the per-class playbook for replies.",
    readingTimeMinutes: 4,
    tags: ["operator-manual", "process", "inbound", "replies", "conversations"],
    // 2026-11-15: was "conversations", a page folded into the Inbox on 2026-11-07.
    pageKey: "inbox",
    bodyMarkdown: `## Inbound leads

1. A form, landing page, chat session or booking creates a **Lead** (auto-create) and routes it (Lead Routing). Check routing weekly.
2. The owner works the lead the same day. High-intent visits and qualified chats create a call task automatically; log the call.
3. **Qualify → Convert** (account, contact and opportunity in one step) or unqualify with a reason.
4. Chat-qualified visitors: in Approve the agent raises a high-priority task; in Auto it books the meeting. Read the transcript before the meeting either way.

## Replies (Inbox → Replies)

Newest first. Read the class, the sentiment and the suggested reply, then act:

| Class | Do |
|---|---|
| Willing to meet | propose times or send the booking link (the Meeting Autopilot does this in Auto) |
| Follow-up question | answer in your voice, log it |
| Referral | automatic: the referred person is created in People at the referrer's company, an intro email is drafted for your review (when the reply carried their address — otherwise enrichment hunts one first), and the task quotes their exact words |
| Out of office | automatic (Approve or Auto only — Off never classifies, so those pause until you resume them by hand): the enrollment is scheduled to restart on the stated return date, 7 days as the fallback, 90 days as the cap; a real reply cancels it, and we stop after three consecutive out-of-offices. One that gives a new address files a task to change it instead, and they stay paused |
| Left company or wrong person | automatic: the contact is flagged departed (filterable, never deleted); the daily LinkedIn check surfaces their new role and feeds Job Change re-engagement. Whoever writes that they no longer work there has that address set aside as soon as the reply is classified, and somebody they name instead goes into People |
| Names a colleague (any class) | the row says **Names …**: open the reply, check the name, press **Add to People** |
| Not interested | mark it, respect it |
| Unsubscribe | goes on suppression (automatic in Auto) |

Handling a reply marks it handled and stops the sequence for that person. Correct a wrong classification when you see one; the counts on Home depend on it.`,
  },
  {
    slug: "om-process-pipeline-and-forecast",
    categorySlug: "operator-manual",
    title: "Process: weekly pipeline and forecast review",
    summary: "Deals by stage, alerts, autopilot suggestions, forecast honesty, and proposal follow-ups.",
    readingTimeMinutes: 3,
    tags: ["operator-manual", "process", "pipeline", "forecast", "deals"],
    // 2026-11-15: was "deals", a page folded into /pipeline on 2026-11-08.
    pageKey: "pipeline",
    bodyMarkdown: `1. **Pipeline** by stage, sorted by days in stage. Every deal: a dated next step, a named champion, a realistic close date. Move stages honestly; stage history is kept.
2. **Pipeline Alerts** cleared; Deal Autopilot suggestions accepted or dismissed.
3. **Forecast** (Pipeline → Forecast): pick the fiscal quarter, set each deal's category (Commit, Best case, Pipeline or Omitted), read Commit against Best case and the quota pacing table; adjust win probabilities; note slips with reasons.
4. **Proposals**: follow up on anything sent more than five days ago; check portal opens.
5. **Log** every call, meeting and note on the record; the autopilot and the forecast read them.

Managers: compare forecast to actuals at quarter end and adjust stage probabilities.`,
  },
  {
    slug: "om-process-team-and-hygiene",
    categorySlug: "operator-manual",
    title: "Process: teammates, offboarding, data hygiene, dial changes",
    summary: "Four small repeatable processes admins run: onboarding a rep, offboarding one, the hygiene sweep, and changing a dial safely.",
    readingTimeMinutes: 4,
    tags: ["operator-manual", "process", "team", "admin", "hygiene"],
    pageKey: "team",
    bodyMarkdown: `## New teammate

1. Team → Invite: email, name, role (super_admin, admin, manager, rep), title.
2. They connect a mailbox (and LinkedIn if they prospect); set the sender display name; set their booking-link timezone.
3. Assign lists and territories (Lead Routing); add their sender to pools if campaigns send as them.
4. Point them at Home, the Getting Started category, and Elsie's first tour.

## Offboarding

1. Team → deactivate; reassign owned leads, deals, tasks, meetings and booking links.
2. Remove their sender from pools; disconnect their mailbox; revoke LinkedIn.
3. Check nothing still acts as them: campaigns sending from their account, a chat agent booking to them, report recipients.

## Data hygiene sweep

1. Data Health: merge duplicate contacts and companies; merge duplicate People from the Duplicate People (merge) card (preview the plan, then confirm — this is irreversible and deletes the losing rows); link people split across People and Contacts (this LINKS the contact to its People record and merges the contact’s own values into it — it never deletes a row and never merges two People rows); fix import-mapping issues.
2. Needs Review to zero.
3. Companies: pin the correct brand and domain where enrichment guessed; merge duplicates.
4. Recalculate scores; refresh segments.

## Changing a dial safely

1. Read a week of that feature's Approve output first.
2. Flip one dial; write the date somewhere you will see it next month.
3. Watch Home's digest and the feature's page for three days; revert if quality drops.

Dials are admin-only wherever you change them: the Autopilots page, the feature's own page, or by confirming a card from Elsie (the card names the dial and what Auto does). Three can be set only on the Autopilots page and the assistant cannot touch them at all — Social Autopilot, Job-change Autopilot and Email AI auto-send. Fully autonomous Revenue Engine campaigns are set on the campaign's Settings tab behind the acknowledgement, never from chat.`,
  },
  {
    slug: "om-glossary",
    categorySlug: "operator-manual",
    title: "Glossary",
    summary: "Every term you will meet in Velocity, defined in one line.",
    readingTimeMinutes: 5,
    tags: ["operator-manual", "glossary", "reference"],
    bodyMarkdown: `- **Attention panel** — the list on Home of everything waiting on a human.
- **Add existing** — the campaign wizard that adds people you already have, with duplicate and membership checks.
- **Approve mode** — the AI works and stops; drafts and proposals, nothing sent.
- **ARE / Revenue Engine** — the autonomous outbound engine behind Campaigns.
- **Autopilots** — the page holding every Off / Approve / Auto dial (the Autonomy Center until December 2026).
- **Batch approval** — a campaign mode where a human releases enriched batches before anything sends.
- **Booking link** — your public /b/slug scheduling page.
- **Brand pin** — a manual company logo or domain that overrides every enrichment provider.
- **Brand voice** — tone, vocabulary and avoid-words every AI-written message reads.
- **Approvals** — the one queue of every campaign's prospects waiting for a decision.
- **Archive (campaign)** — take a campaign out of the list without deleting it; an active one is paused, and Unarchive brings it back.
- **Broadcast** — a page retired on October 27, 2026. It prepared one message to a segment and never sent; a fixed-copy Revenue Engine campaign does that job.
- **Campaign proposal** — an engine-suggested new campaign for people no active campaign fits.
- **Campaign routing** — matching unenrolled people to the best-fit active campaign.
- **Chat agent** — the website widget that qualifies visitors and can book meetings without sending.
- **Confidence tier** — how sure the identity of a person is, from the provenance ledger.
- **Conversion** — turning a lead into an account, contact and opportunity in one step.
- **Daily cap** — two different ceilings with the same name. A *campaign's* daily cap is how many steps that campaign may dispatch per day. A *mailbox's* daily cap is how much mail that inbox may send per day from every source combined — campaign, sequence, CRM, Inbox compose and warmup — and it has an hourly sibling. A campaign step blocked by a mailbox cap is re-scheduled, not failed.
- **Dial** — the Off / Approve / Auto switch on a feature.
- **Discovery** — a campaign sourcing new people while its working count is below target.
- **Dossier** — the enriched profile the writer reads before writing to a person.
- **Draft task** — an AI-proposed task awaiting approval.
- **Enrichment** — filling missing emails, titles and companies from providers, reconciled with provenance.
- **Fit gate** — the score a person must reach before the campaign spends enrichment on them.
- **Fit score** — how well a person or company matches your primary scoring model.
- **Forecast category** — Commit, Best case, Pipeline or Omitted: the call on whether an open deal closes in the fiscal period.
- **Full mode** — a campaign that discovers and sends with no human gate.
- **ICP** — the ideal customer profile, regenerated from wins and engagement on the workspace's ICP Re-inference Schedule (daily by default).
- **Job change** — a detected move to a new company; triggers re-engagement.
- **Key sharing** — an admin letting another workspace use this workspace's vendor key as a live link; the other workspace never sees the key.
- **Lead** — an engaged or inbound person awaiting qualification.
- **List** — a hand-picked static set of people or companies.
- **Merge tag** — a placeholder such as first name or company filled at send time.
- **Needs Review** — people whose identity or email needs a human check.
- **Opportunity / deal** — the record that travels the pipeline and closes.
- **Persona** — a buyer archetype the AI writes toward.
- **Person** — the master record on the People page.
- **Prospect queue** — a person's membership in one campaign.
- **Provenance** — where each fact on a record came from (the data-source chips).
- **Quality score** — the judge's score out of 40 for a written sequence.
- **Rejections** — people a campaign screened out, with reasons; restorable.
- **Review and release** — a campaign mode where each person's sequence is approved individually.
- **Sector** — a group of organizations that buy alike, inside a market on the Research page.
- **Segment** — a saved rule-based audience of people in People that stays current.
- **Send window** — the hours and days Velocity may send to prospects on its own.
- **Sender display name** — the From name and the signature on every send.
- **Sender pool** — a group of senders campaigns share: each email goes from the one that has sent the least today.
- **Default mailbox** — the one that sends whatever nobody sends from a mailbox of their own (contact, lead, sequence and proposal email). Set it in Settings → Mailboxes, in the row's menu.
- **Sequence** — a fixed multi-step flow you enroll people into.
- **Signals** — opens, clicks, replies, bounces and unsubscribes.
- **Step performance** — per-step sends, opens, replies and meetings for a campaign.
- **Suppression list** — addresses that must never be emailed.
- **Sweep** — the background job that finds emails for the backlog.
- **Warmup** — gradual ramp of a new mailbox's sending volume.
- **Workflow rule** — a deterministic if-this-then-that automation.
- **Workspace** — one company's data; a user can belong to several.`,
  },
  {
    slug: "om-troubleshooting",
    categorySlug: "operator-manual",
    title: "Troubleshooting: symptom, cause, fix",
    summary: "The problems people actually hit, and the page that fixes each one.",
    readingTimeMinutes: 5,
    tags: ["operator-manual", "troubleshooting", "support"],
    bodyMarkdown: `| Symptom | Likely cause | Fix |
|---|---|---|
| Nothing sends | no enabled sender, campaign paused or draft, daily cap hit, batch not approved, drafts not approved | Sending accounts; campaign status; approve the batch; empty AI Pipeline and Email Drafts; read the Logs tab. If it is a MAILBOX cap, the Logs say "email steps held and re-scheduled" — nothing is lost, the steps go out as capacity returns; raise the mailbox's limit or add a sender to the pool if you want them sooner |
| Blank signature or no sender name | the sender has no display name | Sending accounts → set a display name on every sender |
| Replies not in Velocity | SendGrid has no inbox; Reply-To mailbox not connected; poller mailbox disconnected | Settings → Mailboxes: connect the Reply-To mailbox; Connected Accounts |
| Booking link offers night-time slots | timezone defaults to UTC | Meetings → booking link → timezone |
| Strangers appeared in a curated campaign | discovery ran because working count was below target and sources defaulted | set sources to existing-only (empty list = no discovery); reject the strangers; lower the target |
| People stuck pending | below the fit gate, enrichment failed, or the campaign is paused | Rejections tab shows gate skips; adjust the gate; resume the campaign |
| Quality scores all identical | stale totals | ask an admin to run the quality repair, then regenerate |
| Emails invent programs or numbers | the brief overrode the dossier | add do-not lines to the sequence prompt; regenerate unsent steps |
| Campaign proposal says "Model draft unavailable" | rate limit during drafting | press Redraft |
| Proposals cluster badly | people lack industry or country | enrich companies first |
| A dial snaps back | dials are admin-only | ask an admin |
| A help article I edited no longer changes when Velocity is updated | an article or tour an admin has edited or deleted is kept as they made it, so shipped updates stop reaching it | expected; to keep getting shipped updates, leave the shipped article alone and write your own article beside it |
| Import put the wrong column in email | headers must match exactly; two columns cannot claim one field | fix headers and re-map |
| Names carry PMP, MBA and the like | LinkedIn suffixes | the name cleaner runs on import and enrichment; fix legacy rows via Data Health |
| Company shows the wrong brand | enrichment guessed from a mailbox domain or slug | pin the brand on the company |
| LinkedIn actions fail | disconnected or caps reached | Connected Accounts; LinkedIn limits |
| AI features stop mid-day | monthly AI budget exhausted, provider key missing, or the workspace that shared its key removed the key or stopped sharing | Billing and credits; Integrations |
| A campaign is active that should be paused | someone resumed it | check the Audit Log; pause it; do not trust a note that says paused |

Still stuck: Ask AI in the Help Center searches every article, and Elsie can read your live data to see what a queue actually contains.`,
  },
];
