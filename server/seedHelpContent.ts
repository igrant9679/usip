/**
 * seedHelpContent.ts — SDR enablement Help Center content.
 *
 * Seeds (idempotently, per workspace):
 *   - help categories  (deduped by (workspaceId, name) — no slug column on help_categories)
 *   - help articles    (deduped by (workspaceId, slug), all status:'published')
 *   - guided tours     (deduped by (workspaceId, name); steps delete+reinsert each run)
 *
 * ⚠️ COUNTS DELIBERATELY NOT REPEATED HERE. This header used to say "9
 * categories, 39 articles, 10 tours" long after the file held 10, 52 and 58 —
 * a number in a comment is a claim nothing checks. `server/helpContent.test.ts`
 * asserts the structural invariants instead (every categorySlug resolves, every
 * slug is unique, every tourName resolves, every "Learn more" link in
 * helpText.ts points at an article that exists).
 *
 * Also retires the 5 legacy demo tours that the 10 SDR tours supersede
 * (the non-overlapping legacy tours — "Adding Your First Lead", "Renewals & Churn
 * Risk AI" — are kept and still seeded by seedTours.ts).
 *
 * Ask AI is RAG over published articles, so seeding the articles IS the Ask-AI upgrade.
 *
 * Called from:
 *   - seedWorkspace()            → new workspaces get content at creation
 *   - seedHelpForAllWorkspaces() → one-time boot backfill for existing workspaces (index.ts)
 */
import { and, eq, inArray } from "drizzle-orm";
import {
  helpArticles,
  helpCategories,
  tours,
  tourSteps,
  workspaces,
} from "../drizzle/schema";
import { getDb } from "./db";
import { OPERATOR_ARTICLES, OPERATOR_CATEGORY } from "./seedHelpOperatorManual";
import { helpOverrideKeys } from "./services/helpSeedOverrides";

type AnyDb = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/* ─── Categories ─────────────────────────────────────────────────────────── */

type CatSeed = { slug: string; name: string; icon: string; sortOrder: number };

// NOTE: HelpCenter.tsx renders cat.icon as a literal string (emoji), not a
// lucide component name — so these are emojis, matching the "📁" fallback.
export const CATEGORIES: CatSeed[] = [
  // sortOrder 0: the manual sits first — it is the index to everything below.
  OPERATOR_CATEGORY,
  { slug: "getting-started", name: "Getting Started", icon: "🚀", sortOrder: 1 },
  { slug: "prospecting", name: "Prospecting", icon: "🔍", sortOrder: 2 },
  { slug: "crm-pipeline", name: "CRM & Pipeline", icon: "📊", sortOrder: 3 },
  { slug: "sequences-email", name: "Sequences & Email", icon: "✉️", sortOrder: 4 },
  { slug: "are", name: "Autonomous Revenue Engine", icon: "🤖", sortOrder: 5 },
  { slug: "playbooks", name: "Daily Playbooks", icon: "📘", sortOrder: 6 },
  { slug: "meetings-calls", name: "Meetings & Calls", icon: "📞", sortOrder: 7 },
  { slug: "autopilots", name: "Autopilots & Automation", icon: "⚡", sortOrder: 8 },
  { slug: "team-admin", name: "Team & Admin", icon: "👥", sortOrder: 9 },
  { slug: "settings-account", name: "Settings & Account", icon: "⚙️", sortOrder: 10 },
];

/* ─── Articles ───────────────────────────────────────────────────────────── */

type ArticleSeed = {
  slug: string;
  categorySlug: string;
  title: string;
  summary: string;
  readingTimeMinutes: number;
  tags: string[];
  pageKey?: string;
  /** Resolved to associatedTourId after tours are seeded. */
  tourName?: string;
  bodyMarkdown: string;
};

export const ARTICLES: ArticleSeed[] = [
  // Owner ask 2026-09-25: the send window, the meeting-invite lifecycle, and a
  // summary of September's changes, written against the shipped behaviour.
  {
    slug: "send-window",
    categorySlug: "settings-account",
    title: "The send window",
    summary: "When Velocity may send to prospects on its own, what waits for it, and what never does.",
    readingTimeMinutes: 3,
    tags: ["send window", "sending", "schedule", "settings", "timezone", "weekends"],
    pageKey: "admin-setup",
    bodyMarkdown: `**The send window** is when Velocity may send to prospects **on its own**. It lives in **Settings → Workspace overview → Send window**, one per workspace, and uses the workspace time zone set just above it in **General**. The default is **6:00 AM–5:00 PM, Monday to Friday**. Choose the hours with **From** and **Until**, toggle the days, and **Save**; the card says in plain words what the window is and whether it is open right now. A change applies at once.

**Sending outside business hours.** Campaigns, sequences and other automatic sends wait for the send window. To run them in the evening or at a weekend, an admin clicks **Send outside hours** (the moon in the top bar, which appears once the window has closed), or **Send anyway** beside "Outside send window", chooses 1, 2, 4 or 8 hours and confirms. The confirmation says how many steps are due, because those go to real people straight away. It switches itself off; **Stop now** ends it sooner. Pauses, daily limits and do-not-contact lists still apply, and approved AI calls to prospects still wait for 9 AM–5 PM weekdays, their time. A **Test call** and an email you send by hand work at any hour without it. To try a campaign on yourself, pause the others first.\n\n**One switch for everything.** The **communications switch** in the top bar of every page reads **Sending on**, **Paused** or **Partly paused**. An admin clicks it, reads what will stop or start, and confirms: email, LinkedIn and AI calls all pause, or all resume. It sets the two switches below it in one go (Pause all outbound, and the AI calls switch in Settings → Voice agents and numbers), so each of those can still be used on its own; when only one is on, the top bar says Partly paused. The same switch is on the **Autopilots** page, at the top of this Send window card, and as **Resume all** beside \"Outbound paused\" on the outreach pages. Elsie can do it too: ask her to pause or resume all communications and she shows a card to confirm. Only admins can change it; everyone else sees the state. After resuming, what Velocity held goes out the next time the send window is open, and a campaign or sequence that was paused on its own stays paused.

**Pause all outbound.** The switch below it on the card stops everything Velocity sends on its own, in that workspace, until you switch it off: the window simply stays closed. Held work goes once you switch it off (inside the window), with two exceptions: a Social Autopilot opener held by the pause becomes a task for the rep and is not sent later, and a booking-link reply still held after a week is dropped. The card says since when it has been paused.\n\n**While paused, what a person clicks is held too.** Nothing goes to prospects, whoever presses the button: meeting **Approve & send** (one or all), an email from a contact or lead, the **mailbox** (new, reply, forward), sending an approved draft (one or all), a **proposal** to its client and the extension decisions mailed to the client, **chat follow-up** and **Social Autopilot invite** tasks, LinkedIn **messages, InMail, invites, comments and reactions**, and calendar events with outside attendees. The button says outbound is paused instead of sending. **Find meetings** in Autonomous drafts the proposals for approval instead of sending them. The assistant (Elsie) runs the same checks. Still allowed: mail and calendar invites that go only to your own team, cancelling a meeting, a post on your own LinkedIn feed, what prospects do themselves (booking a time on your page, the chat widget's email code), and AI phone calls, which have their own switch (Settings → Voice agents and numbers).\n\n**What waits for the window.** Everything Velocity sends without a person clicking a send button:
- Revenue Engine campaign emails
- sequence **AI auto-send**, and sequence **LinkedIn DM** and **LinkedIn invite** steps
- **Social Autopilot** in Autonomous: its connection invites (and the like on the person's latest post before each), and the opener when someone accepts. A held opener becomes a task for the rep instead, so the accept is not lost; held invites go at the next run inside the window (every ten minutes)
- **Autonomous** meeting invites (Meeting Autopilot in Autonomous drafts and sends only inside the window)
- **meeting reminders**
- the reply Autopilot's **booking-link replies**, by email and on LinkedIn
- **chat follow-ups** from a chat agent in Auto
- **proposal expiry reminders** to the client: one a day in the last two days before a sent proposal expires. If one can't be sent, you are told, and Velocity tries again every hour
- the Follow-up Autopilot's **check-ins and thank-yous** in Auto. One that can't be sent waits for your review, and you are told why

**Held work waits.** Work that comes due outside the window stays queued and goes out at the first check inside it: Monday 6:00 AM for anything due over the weekend. A booking-link reply to someone who wrote in at night is marked pending and sent once the window opens; one still pending after a week is dropped, because the conversation has moved on by then, and so is one still pending when the reply Autopilot is taken off Autonomous or the person asks to be left alone. A reminder goes at the first hour inside the window that is still 1 to 24 hours before the meeting.

**What does not wait.** Unless outbound is paused, anything **a person clicks** goes immediately, whatever the time: **Approve & send**, **Approve & send all**, **Send now**, sending a draft yourself. So if you approve meeting proposals at 5:30 PM on a Friday, the invites go out then; the meeting times they offer are still between 9 AM and 4 PM, but the invitation lands in the prospect's inbox as soon as you approve. If you want an invite to arrive in business hours, approve it in business hours. Also not held: reading and classifying replies, unsubscribes and pausing a sequence when someone replies (those must never wait), internal reports and notifications, and mailbox warmup (its own schedule). LinkedIn activity also follows the working hours on **LinkedIn limits** (on the LinkedIn page's strip), on top of the window.

**Good to know.** The window is judged in the **workspace's** time zone, not the prospect's, so a workspace left on UTC sends 6 AM–5 PM UTC (2 AM–1 PM in New York): set the time zone first. When the window opens after a weekend, queued campaign steps go out together, bounded by each campaign's and each mailbox's daily caps.`,
  },
  {
    slug: "meeting-invites-and-responses",
    categorySlug: "meetings-calls",
    title: "Meeting invites: who sends them, the link, and when it counts as booked",
    summary: "Proposals go by email with one-click times; nothing goes on the calendar until the prospect confirms one.",
    readingTimeMinutes: 5,
    tags: ["meetings", "invites", "teams", "calendar", "booked", "acceptance", "proposals", "pick", "confirm"],
    pageKey: "meetings",
    bodyMarkdown: `**Nothing goes on your calendar until the prospect accepts.** When you click **Approve & send** (or, with the Meeting Autopilot on **Autonomous**, as soon as a proposal is drafted), the prospect gets an **email** from the proposal owner's mailbox: the invite text, then each offered time as a link. A link opens a short page showing that time; nothing is booked until they press **Confirm**. Only then is the meeting put on the owner's calendar with the prospect invited, and counted as booked. (Mail scanners that open every link book nothing, because opening the page does not confirm.)

**Who it sends from.** The email goes from the **proposal owner's own mailbox** (Connected Accounts), or the workspace's sending account when they have none. The confirmed meeting goes on the **owner's calendar**, so the owner needs a connected calendar too, and one Velocity can add events to: a Microsoft 365 connection that only shows events is passed over. Each proposal card shows **Sends from** with the owner, a picker to change them, and whether their calendar is connected. **Reassign all…** moves every open proposal to another member (it sends nothing). **New proposals go to** on the Autopilot strip (admins) makes one member the owner of every new proposal.

**The meeting link.** When a time is confirmed, the calendar invite carries a **Microsoft Teams** link created by the owner's Microsoft 365 calendar. To use Zoom, Google Meet or any other link instead, fill in **Meeting link (optional)** under the proposal's **Edit**. A calendar connected over CalDAV cannot create Teams meetings, so give those proposals a link.

**The times it offers.** Up to three times, each starting between **9:00 AM and 4:00 PM** in the workspace time zone, on weekdays that are not a public holiday, at least a day ahead, avoiding the owner's live calendar and booked meetings, spread away from times their other proposals already offer, and never on a day that already has **3 meetings**. You can edit the times before approving. If the time zone changes after proposals were drafted, or they offer a holiday, **Regenerate outdated** gives them fresh times and keeps the wording where it can. A proposal left waiting until its times pass gets new ones by itself the same way. When only some of its times can still be offered, the others leave the text as well: the card shows the invite as it will be sent. The holidays are the United States federal ones when the workspace is in a United States time zone, and New Year's Day and Christmas Day anywhere else.

**Valid addresses only.** Meeting invites go only to an email address marked **Valid**, the same rule campaigns follow. When someone's address isn't, their card says so and can't be approved, and **Approve & send all** leaves them out. A manager can check the address with **Verify** on the person's page. Once People holds a valid address for them, the proposal uses it. The rule does not apply to people who gave you their address themselves: someone who booked through your booking link, replied to you, or agreed a time on a phone call.

**Who it leaves out.** The autopilot does not propose a meeting to someone whose address is not marked **valid**, who **declined** a meeting before (on the proposal's page, on the calendar, or in a calendar answer that came by email), or whose proposal you **dismissed**.

**Dismissing.** Use the **X** on a card, or tick several and press **Dismiss**. Nothing is sent. Dismissed proposals are kept in the **Dismissed** tab, where **Put back** returns one to the queue; the message right after you dismiss also has **Undo**.

**What is checked when it sends.** Approve & send and Autonomous go through the same checks; when one fails nothing is sent, the proposal stays in the queue, and a message says why:
- **no email address** for the prospect, or one not marked **valid** (the card cannot be approved);
- **declined before**: the card shows the date. You can still send it with **Approve & send** and then **Send anyway**; **Approve & send all** leaves them out;
- **public holiday**: a time on one is left out of the email. If every time is on one, regenerate, or send it anyway from the card;
- **outside 9 AM–4 PM**: drafted under another time zone; regenerate;
- **taken or full days**: a time now booked on the owner's calendar, or on a day that already has 3 meetings, is left out of the email; if no offered time is left, nothing is sent and regenerating gives new ones;
- **already invited**: this person already has an upcoming meeting or times waiting for their pick, even under a duplicate record;
- **no calendar** or **no mailbox** connected for the owner, the person has **unsubscribed**, or the mailbox is at its **sending limit**.

**After it is sent.** The proposal moves to **Upcoming** as **Times sent: waiting for their pick**. When the prospect confirms a time, it is checked again (still free, day not full); if it was taken meanwhile, the page asks them to pick another. Once confirmed, the meeting is on the owner's calendar, the prospect gets the calendar invite, it counts in **Booked** and analytics, it is credited to its Revenue Engine campaign, and the owner gets a notification. If every offered time passes without a pick, the proposal closes as **no time picked**, and the person can be offered new times. They can always just reply to the email instead.

**To move a meeting,** open its menu on **Upcoming** and press **Move to another time**. The calendar invite moves with it and the other person is sent the new time. When there is no invite on a calendar, nothing is sent and the page says so, so tell them yourself. An invite they haven't accepted yet still waits for their answer at the new time.

A time the prospect picked themselves through your **booking link** is booked straight away, because they chose it on your calendar. A time agreed on an **AI phone call** is emailed to them as a single link to confirm, like any other proposal. Invites sent before this change (October 6, 2026) work as before: they show **Awaiting response** until the prospect answers on the calendar.

**When someone declines by email.** Some calendars don't report the answer back, so Velocity also reads the "Declined: …" email it sends you. An upcoming meeting is marked declined within 15 minutes and gets no reminder, and if it was already booked, its owner is notified. The event stays on your calendar until you remove it. The email shows in **Inbox → Replies** with the meeting it answers. With nothing written in it, it doesn't wait under **Need an answer**; with a note, it does. An "Accepted: …" email is shown the same way, and the meeting counts as booked once the calendar shows the yes.

**The send window does not hold Approve & send.** Clicking it emails the prospect immediately (unless outbound is paused); Autonomous waits for the window.`,
  },
  {
    slug: "whats-new-2026-09",
    categorySlug: "getting-started",
    title: "What's new in September 2026",
    summary: "Everything that changed this month, in one place, with the article for each.",
    readingTimeMinutes: 4,
    tags: ["whats new", "release notes", "changes", "september"],
    pageKey: "help",
    bodyMarkdown: `A summary of what changed in Velocity during September 2026, newest first. Each item names the article with the details.

**Sending and meetings (late September)**
- **Send window**: everything Velocity sends to prospects on its own waits for a per-workspace window, 6 AM–5 PM weekdays by default, in Settings → Workspace overview. What you click still sends at once. See "The send window".
- **Meeting invites** carry a Teams link (or your own link per proposal), send from the proposal owner's calendar, can be reassigned in one click, and a workspace can choose who owns new proposals. See "Meeting invites: who sends them, the link, and when it counts as booked".
- **Offered times** avoid the owner's live calendar and are spread across proposals; sending never double-books, never invites someone without an email, never books outside 9 AM–4 PM, and never invites the same person twice.
- **A meeting counts as booked when the prospect accepts**, read back every 15 minutes from the calendar and from the "Accepted" email their calendar sends; reminders and Revenue Engine credit wait for that too.
- **Meeting Autopilot** is Off, Approve or Autonomous; proposals can be edited, regenerated one at a time or all at once, and approved in bulk.
- **Data Health** can merge every duplicate-People group shown in one confirmed click (**Merge all**), by shared email or by shared LinkedIn profile.
- **The audit log** now records Approve & send, Propose meeting, Find meetings with AI, task completion and AI drafts, reply actions, deal analysis, and sequence template changes.

**Prospecting and LinkedIn**
- **Choose the sources for each run** on People → Net new: web discovery has a "Sources for this run" row, and the search by role, company and place has a checkbox per vendor. See "Find Prospects: discovery" and "Prospect sources: vendors, the waterfall and the budget ledger".
- **LinkedIn people searches** pass the same activity limits as invites and messages; **LinkedIn limits** (a strip link on the LinkedIn page) names the LinkedIn profile each limit belongs to.
- **Prospect source registry**: prospect databases as pluggable sources, shown as Source 1, Source 2 and so on, with a budget ledger.
- **A prospect without an email never enters a campaign queue**, and rejected people are never enriched.

**Writing and campaigns**
- **Every prospect-facing AI writer uses the workspace's own brand** (Settings → Branding): sequences, replies, meeting invites and more.
- The Revenue Engine's **self-heal** restores a failed step once, spaced a campaign gap apart, instead of sending a burst.
- Campaign mail carries the sender's name; campaigns can add existing people in bulk; the engine proposes new campaigns for people no campaign fits; approval screens have **Approve all**.

**Workspace and settings**
- **Every Settings section shows the workspace switcher** (the top bar's, since Settings opens inside the app), so you can edit another workspace without leaving the page. See "The Settings hub".
- The old Settings page folded into the **Settings hub**; draft editors moved into the Emails drawer.
- **Elsie is one helper now.** The guide who offered tours and the AI Assistant are the same Elsie: one button in the top bar (or Ctrl+J). She answers, hands back a guided tour when you ask to be shown something, and proposes actions you confirm. She can also read settings, usage, the team and key sharing (never a key itself), and she knows which record you are looking at. See "Elsie, your guide and assistant".
- The **Operator's Manual** in the Help Center explains the whole product end to end.`,
  },
  // 2026-11-15: what shipped after the September notes, read from the commit
  // log (late September to 2026-11-15) and checked against the pages.
  {
    slug: "whats-new-2026-11",
    categorySlug: "getting-started",
    title: "What's new: October and November 2026",
    summary: "What changed since the September notes, grouped by area, with the article for each.",
    readingTimeMinutes: 6,
    tags: ["whats new", "release notes", "changes", "october", "november"],
    pageKey: "help",
    bodyMarkdown: `A summary of what changed in Velocity between late September and mid November 2026, grouped by area. Each item names the article with the details where there is one.

**OpenRouter (November 27)**
- **A fifth AI provider.** Settings → Integrations has an **OpenRouter** card: one key for models from many vendors, picked from OpenRouter's own list with prices. With no key of your own, the platform's shared OpenRouter key is used once you pick OpenRouter. See "AI providers: OpenRouter".

**Elsie Assist (November 16)**
- **Suggestions beside the page.** The **Assist** button next to Elsie in the top bar opens a pane with up to three suggestions for the page you are on, each with the reason behind it and one button. It works on Home, a campaign's page, Inbox and a person's record. It is closed until you open it. See "Settings hub".

**AI model tiers (November 16)**
- **A model for each kind of work.** Settings → Integrations → **Model tiers** lets an admin set a Fast, a Standard and a Deep model, and choose which tier each kind of AI work runs on. A tier left blank uses the default model, so nothing changes until one is set. See "Settings hub".
- **DeepSeek as a fourth provider.** Settings → Integrations has a **DeepSeek** key card in the same list as Anthropic, OpenAI and Google Gemini. With a key in place, DeepSeek can be picked for a tier or set as the default provider. A key on its own changes nothing while another provider has a key. See "Settings hub".

**One page for each job (November 7 and 8)**
- **One Inbox.** Replies, Mailbox, LinkedIn & social, Calls and Notifications are tabs of **Inbox**. The old Inbox, My Mailbox, Conversations and Unified Inbox links open the matching tab. See "The Inbox: replies, mailbox, social chats, calls and notifications".
- **One home page.** Home has a **Today** view, a **This week** view (January 1) and a **Pipeline** view. The Pipeline view replaced the separate Dashboard, and **Set as home** chooses which one opens first. **This week** shows your week by day: what slipped, what is due, your meetings and the ones to write up, who waits for an answer, and which deals moved. Press the circle to finish a task, its **...** menu to snooze it, hand it on or delete it, or type a new one with its day at the end ("call the bank friday"). The arrows open other weeks, a day opens by itself, and a manager can open anybody's week or everybody's. On Today, press any line of a card to open that task, reply, person, company or deal. **People to reach out to** lists your best fits with a checked address that nobody is working on yet, then your newest people without a fit score.
- **One deal board.** The Deals page folded into **Pipeline**, which gained the Deal Autopilot dial, a move menu on every card, **Owner** and **Close date** filters and folding closed columns. See "Managing your pipeline".
- **One task page.** **Tasks** has Queue, Today, Overdue, Upcoming, Done and All views. A task can be assigned to a teammate, and the queue filters by assignee.
- **One sequence editor.** The canvas was retired. The editor has A/B tests, Add contacts, the daily send cap and the reply pause. See "Build a sequence".
- **Quotes live inside proposals**, as the proposal's versioned Pricing section. Old Quotes links open Proposals.
- **Retired:** the Broadcasts page, and the separate Prospects list. People is the one list of people.
- **Settings.** Users and teams, Audit log, Custom fields and Notifications open inside Settings. Mailboxes moved under Workspace settings, the email signature has its own section, and the search box finds a setting by keyword. See "The Settings hub".
- **On a phone**, header actions fold into a **More** menu and list tables become stacked cards.

**Research (new in October)**
- **Research** (Automate and measure → Research) holds the markets you sell into and the sectors inside them: buyers, pains, targeting, messaging and sources, with version history.
- **AI research runs** search the web and draft a market or a sector. Nothing is saved until you review it.
- **Every AI writer reads your research** for the prospect's market. A sector page shows **What the AI writers read**, and **Check what a writer would use** on the Research page shows which sector and persona apply to a person.
- **Research drives targeting.** Create a draft campaign from a sector, and never-target words rule people out.
- **Also:** importing from Downstream, reports for each market and sector, and results by sector, persona and opening line.

See "Research: markets, sectors and personas".

**Prospecting and data**
- **One prospect source per plan workspace**: a workspace on a membership plan finds people through one source it chooses on Settings → Data sources. See "Prospect data included with your plan".
- **Share keys between workspaces.** An admin of two workspaces can let one use the other's vendor keys, as a live link. See "Running multiple workspaces".
- **Imports** have one importer, a complete error report, and an undo. See "Import prospects from CSV".
- **Select all matching** on People, Companies and Leads acts on everyone the filter matches, not only the page on screen.
- **Lists** can be renamed, described and deleted, one at a time or several together.
- **Paid lookups** say how many and what they cost, and ask before they run.
- **Suppressions** import and export as CSV, and an opt-out follows the person to any of their addresses.
- **Segments** read People now (they used to read Contacts), and an auto-enroll rule has a **Dry run**.

**Revenue Engine**
- **Approvals** is one queue for every campaign's waiting prospects. See "The Approvals queue: every campaign in one list".
- **Clone and Archive** a campaign. **Activate** checks the campaign before it starts, and its owner is told when it has finished. See "Tuning an ARE campaign".
- **Campaign Settings** save every field with one Save, and the campaign header shows what was sent today against the cap, and the send window.
- **Campaign results** (called What's Working until December 2026) filters by campaign and by dates and exports a CSV. See "Campaign results: measured outcomes".
- **Rejections** say who or what rejected each person, and a stalled campaign says why.
- **The Autopilots page** (then called the Autonomy Center) groups its dials by what they do: Sends to people, Spends credits, Changes records. See "Autopilots: every dial in one place".

**Meetings, calls and sending**
- **The communications switch** in the top bar pauses or resumes email, LinkedIn and AI calls together, from any page (admins). **Pause all outbound** is its email and LinkedIn half, one switch per workspace. It holds everything Velocity sends, including what a person clicks. See "The send window".
- **Meeting proposals go by email with times to pick.** Nothing goes on the calendar until the prospect confirms one, and an owner gets at most 3 meetings a day. See "Meeting invites: who sends them, the link, and when it counts as booked".
- **AI phone calls.** Voice agents place the calls a manager approves and book meetings on the call. An agent can have several numbers, and AI calls have their own on/off switch and calling capacity. See "AI voice agents (Grok)".
- **The knowledge base** gives every AI writer and the phone agent your product and pricing facts. See "The knowledge base".
- **Website chat** can discuss a visitor's history once they prove their email with a code. See "The website chat agent".
- **Bookings.** Someone who books can move or cancel from their own link, and cancelling or moving a meeting in Velocity cancels or moves its calendar invite.
- **Sequences** can choose review or auto-send for themselves, send in each person's time zone, and show when their steps will go out.

**CRM and analytics**
- **Forecast** runs on your fiscal quarters, with Commit, Best case and Pipeline categories, manager overrides and quota pacing. See "The Forecast page".
- **Lost deals** ask for a reason when you move them.
- **Renewals.** Record a renewal or a churn in one step from the customer's card.
- **Reports** group dates by day, week or month and can be opened by link. See "The Reports builder".
- **Dashboards** filter by date range, owner, stage and source. See "Dashboards and their filters".
- **Lead Routing** can cap a rep's open leads and has **Test a lead**. **Workflow rules** have **Test (sends nothing)**.
- **QBRs** download as a calendar invite.

**Security and admin**
- **Sign-in.** Ten backup codes for a lost phone, a list of where you are signed in with **Sign out everywhere**, and a lockout after repeated failed sign-ins. See "Multi-factor authentication".
- **The audit log** records every change made in the app, and exports to CSV.
- **Confirmations.** Every send, spend, delete and bulk change asks first and says how many.
- **Engine status** (admins) shows whether the background engines are running. See "Engine status: is everything running?".
- **Help.** An admin's edits to a help article or a tour are kept when Velocity is updated.`,
  },
  // Articles for what shipped in the 0130-0134 range. Written against the
  // measured behaviour of this workspace, not the intended behaviour.
  {
    slug: "website-chat-agent",
    categorySlug: "playbooks",
    title: "The website chat agent",
    summary: "Qualify visitors and book meetings without sending anything.",
    readingTimeMinutes: 3,
    tags: ["inbound", "chat", "meetings", "autonomy"],
    pageKey: "chat",
    tourName: "Your Website Chat Agent",
    bodyMarkdown: `The chat agent is the only meeting source in Velocity that sends nothing at all. A visitor lands on a page carrying the widget, the agent talks to them, and if they are a fit it captures a routed lead and — in **Autonomous** mode — offers your real calendar slots and books one.

**Set it up** at *Inbound → Chat agents* in the sidebar (admin only). Give it a display name, an opening line, and the questions it should work into the conversation. The **extra instructions** field is where guardrails go: never quote a price, never promise a savings figure, do not claim named clients. Those are read on every turn. If you sell more than one product, choose **What it sells**: the agent then answers about that product alone, and so does its follow-up email.\n\n**Visitors you already know.** Anyone can type any email, so until a visitor proves an address is theirs the agent is told nothing about them, and behaves the same whether or not the address is in your CRM: otherwise the chat would tell a stranger who your customers are. If they ask about their account or earlier conversations, it offers to verify their email. A 6-digit code goes from your workspace's own mailbox (Settings → Email delivery) only to an address your CRM knows; the visitor is told a code is on its way if the address is in your records, either way. Once they type it back the agent has what your team knows about them (emails, deals, meetings, research) and can discuss it with them. Codes expire after 10 minutes and allow 5 tries, with at most 3 per chat and 5 per address a day. A visitor who reloads the page keeps the same conversation for a week, and someone who chats again within 30 days is the same lead.

**Autonomy.** *Off* means the widget refuses to serve. *Approve* means it chats and captures the lead, but a qualified visitor becomes a high-priority task for a human instead of a booking. *Autonomous* means it shows genuine availability and books unattended. Start on Approve and read a few transcripts.

**Before going Autonomous**, check your booking link's timezone. It defaults to UTC, so a Mon-Fri 9-17 window offers US prospects the middle of the night.

**Install it** — this is the step that decides whether it books anything. Three ways, and you can use all three: share the /c/ link directly; turn on **Show on my Velocity-hosted pages** to put the bubble on your landing pages and every rep's booking page; or paste the one-line script into your own website before the closing body tag. The script adds a launcher bubble, does not load the chat until someone clicks it, and renders nothing at all while the agent is unpublished or Off — so turning the agent off really does remove it from your site.

**What it knows.** The agent may only state facts you have written down. Add them under *What it knows* — one per question, in your own words. This is the single most important thing you can do for answer quality: given nothing, a model fills the silence with plausible invention, and it will confidently confirm services you do not offer. Anything not written there, it says it does not know and offers to find out. Cover your service list, what happens on a first call, and how pricing works.

**If they leave without booking.** A visitor who gave an email and then vanished is the most recoverable thing the chat produces. Its own switch — *Off / Draft for me / Send it* — writes them one follow-up referencing what they actually said. Deliberately separate from the agent's own autonomy: booking a meeting someone asked for and emailing someone who walked away are different acts. Only conversations from the last 7 days are ever followed up, and never more than once.

**Asking for a person.** If a visitor asks to speak to a human, the agent stops selling and raises a high-priority task for the rep, with a link to the conversation. Whoever the task or the lead belongs to can read it, as can an admin; nobody can type into the chat, so reply by email or phone. This is not behind a switch: "Autonomous" means it books without asking, not that it refuses to fetch a person.

**It knows which page they are on.** The opening line differs on a pricing page and a careers page, and on a careers page it deliberately will not push for a meeting.

**Reading transcripts.** Every conversation is listed under the agent with its score and outcome. Open one to see exactly what was said — this is the fastest way to judge whether it is ready for Autonomous. You can delete any transcript; the lead or meeting it produced is kept.

**What it will not do.** It never invents a name, email or company; anything it did not hear from the visitor stays empty. It cannot book without an email address. And the decision to book is not the model's — it follows the mode you set.`,
  },
  {
    slug: "sendgrid-campaigns",
    categorySlug: "sequences-email",
    title: "Sending campaigns through SendGrid",
    summary: "When to use it, how to set it up, and where the answers go.",
    readingTimeMinutes: 3,
    tags: ["sendgrid", "sending", "campaigns", "deliverability"],
    pageKey: "sending-accounts",
    bodyMarkdown: `SendGrid is an alternative to sending through a mailbox. Instead of connecting an inbox, you paste an API key and Velocity posts your campaign email to SendGrid, which delivers it.

**Set it up** at *Settings → Mailboxes → SendGrid*, or from the full form on the **Sending accounts** page (click **Search…** at the top of the sidebar and type Sending accounts, or open **All tools**, under Settings and help). You need three things: the **From address**, which must already be a verified sender inside SendGrid; a **Reply-To**; and an **API key** with **Mail Send** permission. Press **Test key** — it checks both that the key works and that it is allowed to send, because a key that authenticates but lacks that permission looks fine right up until your first campaign fails.

Once saved it joins the same sending pool as your mailboxes, so sequences and campaigns can use it immediately with no further wiring.

## Where the answers go

An API key has no inbox behind it, so you choose where answers go:

- **Into Velocity.** On the **Sending accounts** page, enter a reply domain in the **Inbound replies (SendGrid)** card, follow the steps it shows, and leave the mailbox's **Reply-to** blank. Answers come to your Inbox in Velocity and nowhere else.
- **To an address.** Put it in **Reply-to**. You see those answers in Velocity only if the address is a mailbox Velocity reads, connected under *Settings → Mailboxes*. Otherwise reply detection and the "what's working" numbers count too few, because the answers land where Velocity cannot see them.

## When to use it instead of a mailbox

**Use SendGrid** for volume, when you want sending separated from anyone's personal inbox, or when your host blocks outbound SMTP.

**Use a connected mailbox** when replies matter more than volume — which, for cold outreach that is meant to start conversations, is most of the time. A mailbox gives you reply detection without a reply domain.

**Changing the key later:** leave the API key field blank and your existing key is kept. You never see the stored key again — Velocity encrypts it and does not hand it back, even to an admin.`,
  },
  {
    slug: "how-email-finding-works",
    categorySlug: "prospecting",
    title: "How Velocity finds an email address",
    summary: "The three-step chain, what each step costs, and where prospects get stuck.",
    readingTimeMinutes: 4,
    tags: ["enrichment", "email", "linkedin", "apollo"],
    pageKey: "data-sources",
    tourName: "Turn On Email Finding",
    bodyMarkdown: `Finding a work address is a chain. Each step feeds the next, and a prospect stalls at whichever link is missing.

**1. LinkedIn gives the employer.** Sourced prospects often arrive with a name and a LinkedIn URL and nothing else. LinkedIn withholds structured work history for people outside your account's network, so the employer usually has to be read out of the profile headline — "Chief Financial Officer at Acme Foundation". Measured on real data, roughly **30%** of headlines name an employer; the rest are slogans like "Making numbers make sense!" and yield nothing. This step spends your connected LinkedIn account's daily lookup allowance.

**2. A company name becomes a domain.** A prospect database's company search turns the employer's name into its website domain, at **no credit cost**. Velocity never buys an email reveal for this step.

**3. Velocity derives and verifies the address.** It scrapes the company site for published addresses, generates the two or three most likely patterns from the person's name and domain (first.last, flast, firstlast cover about 80% of corporate schemes), and asks Reoon which is real. This is the only step that spends verification credits.

**Where people get stuck.** No company name and no LinkedIn URL means nothing can start. A first name without a surname cannot produce a pattern. And a rejected prospect is never worked at all — reject moves someone out of the queue entirely, so no budget is spent on them.

**Expect losses at every hop.** A realistic end-to-end yield is well under half the prospects you start with. That is the nature of the chain, not a fault in it.`,
  },
  {
    slug: "enrichment-sweep-and-backfill",
    categorySlug: "autopilots",
    title: "Enrichment Sweep and Company Backfill",
    summary: "Two data engines, two budgets, two switches — and why Approve means something different here.",
    readingTimeMinutes: 3,
    tags: ["autonomy", "enrichment", "credits"],
    pageKey: "workflows",
    tourName: "The Autonomy Control Center",
    bodyMarkdown: `Two engines on the Autopilots page only fill in missing data. Neither sends anything, which changes what the controls mean.

**Company Backfill** reads employers off LinkedIn profiles for prospects that have none. It spends your connected account's daily lookup allowance (around 100/day) and defaults to a cap of 50, leaving the rest for interactive use.

**Enrichment Sweep** takes prospects that have a company and finds their address. It resolves any missing domains first (free), then verifies (spends Reoon credits).

**Approve means attended.** For every other engine, Approve means "draft it and wait for me". For these two there is no outward action to review — the only thing worth gating is unattended spend. So Approve means *runs when you press the button*, and Autonomous means *runs daily on a cap*.

**Separate switches on purpose.** They spend different budgets. One control over both is how you end up with a bill you did not choose.

**Both skip rejected prospects.** Rejecting someone removes them from all of this — no lookups, no credits, no re-research.

**Watch the first automatic run.** Company names are derived from headline prose. The parser refuses anything ambiguous rather than guessing, but spot-checking a few is cheap and worth doing.`,
  },
  {
    slug: "meet-elsie",
    categorySlug: "getting-started",
    title: "Elsie, your guide and assistant",
    summary: "One helper in the top bar: she answers, shows you around, and does the work when you confirm.",
    readingTimeMinutes: 2,
    tags: ["getting-started", "help", "tours", "ai", "assistant"],
    pageKey: "dashboard",
    tourName: "Meet Elsie",
    bodyMarkdown: `**Elsie** is the helper built into Velocity. There used to be two: a guide called Elsie who offered page tours, and a separate AI Assistant behind a sparkles button. They are one now. The **Elsie** button in the top bar opens her on any page, and so does **Ctrl+J**.

## What she does

- **Answers.** Ask about your own workspace: people, companies, deals, campaigns, replies, what is waiting on you. She reads the real records before she answers.
- **Shows you around.** Ask "show me how to launch a campaign" and she hands back a **Show me** button. It starts a guided tour: the control is spotlighted, a card explains it, and the tour moves between pages by itself.
- **Does the work.** Ask for something to be done and she proposes it as a card. Nothing runs until you press **Confirm**, and afterwards she says what happened.
- **Knows where you are.** She is told which page you opened her from and, on a record's page, which record. "What is this person's status?" works from a person's page without naming them.

She cannot see everything on your screen. Filters you have set and a form you are halfway through are invisible to her unless they are in the page's address, so she will ask.

## Tour offers

When you open a page she has a tour for, a small card offers it, once per page per session. The card has three buttons: **Show me** starts the tour, **Ask Elsie** opens her panel, **Not now** closes the card.

To stop the offers, open Elsie and switch **Tour offers** off at the top of her panel. The setting lives on your account, so it follows you to every device. Off stops only the unprompted card. She still answers when you open her.

**Nothing is lost by dismissing a tour.** Every tour stays in the Help Center under Tours.

For exactly what she can read, do and never do, see "What Elsie can look up, what she can do, and what she never will".`,
  },
  {
    slug: "ai-assistant",
    categorySlug: "getting-started",
    title: "What Elsie can look up, what she can do, and what she never will",
    summary: "Ask about your own data, have her propose real actions behind a confirm card, and know exactly where the line is.",
    readingTimeMinutes: 4,
    tags: ["ai", "assistant", "elsie", "actions", "campaigns", "sequences", "lists", "tasks", "settings"],
    pageKey: "ai-assistant",
    tourName: "Ask Elsie",
    bodyMarkdown: `**Elsie** is Velocity's guide and assistant in one (she was called the AI Assistant before the two were merged). Open her from the **Elsie** button in the top bar or with **Ctrl+J** on any page, or use her full page: type **Elsie** into **Search…** (Ctrl+K), or open her card on **All tools**. One conversation follows you from page to page.

## What she does

- **Looks things up** in your own workspace: people, companies, sequences, lists, campaigns, the pipeline, research, what is waiting on you, and read-only queries over every core table.
- **Reads settings, but never changes them.** She can tell you which AI providers and data sources are set up, which keys this workspace shares with or borrows from another, who is on the team and their roles, this month's usage and spend against the budget, the sending mailboxes and their limits, quotas, territories, pipelines and the workspace's settings. She is shown whether a key is set, never the key or a password.
- **Runs reports** on the spot (deals, leads, people, contacts, activities, emails) and can save one to the Reports page for scheduling.
- **Recommends.** Ask "what should I do next", "which campaign should I prioritise", "should I raise the cap" and she reads the real numbers first, then gives a recommendation with the reason and one alternative.
- **Asks when she needs a decision.** If a request could go two ways (which campaign, which criteria, draft or active, how many), she asks one focused question with buttons; your pick continues the conversation.
- **Shows you around.** Ask to be shown or walked through something and she hands back a **Show me** button that starts the guided tour for it.
- **Does almost anything you can do day to day**, always as a proposed action you confirm in the chat: create or edit campaigns, sequences, lists, deals, leads, tasks, meetings, proposals, quotes, workflows, personas and reports; add batches of people to campaigns, sequences or lists by criteria ("all the CFOs in Texas with valid emails"); queue or log calls; approve, restore, move, update. She searches a catalog of every allowed app action, reads that action's own input rules, looks up the ids she needs, and proposes it.
- **Walks you through** what she does: the plan up front, what each lookup told her, what happened after you confirmed, and the sensible next step.

## What she knows about your screen

She is told the page you opened her from. On a record's page (a person, company, lead, deal, campaign, sequence, list, proposal, or a research market, sector or run) she is also told which record, so "this person" or "this campaign" needs no explaining. A tab or a filter that shows in the page's address reaches her too.

She cannot see anything else on the screen: not filters the page keeps to itself, not a half-filled form, not which rows you have ticked. When that matters she asks.

## How an action runs

1. You describe what you want. For batches, she previews the criteria first and tells you the real count and a few names.
2. She proposes up to three actions as cards.
3. You press **Confirm** on each card (or **Not now**). Only then does anything run, and it runs as you: the same role checks the pages apply. The one place she is *wider* than a page is the read side: her data lookups are scoped to your workspace rather than to the records you personally own, so she can read across the workspace even where a per-member override is set.
4. She reports what happened and what to do next.

## What she will not do

She sends email only from the approval queues: she can send drafts you have already approved and send the invites for meetings already proposed, and those cards say "Sends email now" before you confirm. She never composes and sends arbitrary email or LinkedIn messages. She cannot place calls: AI calls are queued from People and each one is approved by a manager on the Calls page, so "call these people" becomes call tasks with the numbers.

She never deletes records. She never changes team members, passwords, keys, key sharing, billing or workspace settings, and she never starts a paid research run. She can read most of those and tell you what is set, then she points you at the page that changes it. Admins can confirm a change to most Off / Approve / Auto dials from chat; fully unattended campaign autonomy is set only on the campaign's own Settings tab.

## Try it

- "What should I do next?"
- "What is this person's status?" (from a person's page)
- "Show me how to launch a campaign."
- "Which keys are set up, and is any shared with another workspace?"
- "How much have we spent on AI this month?"
- "Add everyone at Acme with a valid email to the Nonprofit campaign."
- "Create a 5-step sequence for grants directors and enroll the Texas list."
- "Which deals are stuck, and what would you do about each?"
- "Run a report of leads created this month by source and save it as weekly."`,
  },
  {
    slug: "multiple-workspaces",
    categorySlug: "settings-account",
    title: "Running multiple workspaces",
    summary: "One workspace per client, what does not carry across, and how an admin shares keys, mailboxes, voice agents and settings between workspaces.",
    readingTimeMinutes: 4,
    tags: ["settings", "workspaces", "admin", "api keys", "share keys", "key sharing", "share mailboxes", "mailbox sharing", "share voice agents"],
    // 2026-11-15: was "settings", a key only LinkedIn Limits and Pipeline
    // settings resolve to. The Settings hub's pages resolve to "admin-setup".
    pageKey: "admin-setup",
    tourName: "Working With Multiple Workspaces",
    bodyMarkdown: `A workspace is a separate world: its own members, prospects, mailboxes, API keys, autopilot settings and branding. Records never cross between workspaces. What can be shared, and only when an admin chooses to: vendor keys, mailboxes, voice agents and settings (see below).

**Switching.** Click the workspace name at the left of the top bar. The menu lists every workspace you belong to and any invitation waiting for you.

**Creating one** is a super-admin action: **New workspace** in the same menu. You become its super admin, and it starts empty. Sample data is opt-in and off by default. A client workspace filled with invented accounts is worse than an empty one, and some engines read those rows as real.

**What a new workspace does not inherit:** no prospect-source key of its own, no verification key, no connected mailbox, no brand voice. Set each one up in the new workspace, or share a key or a mailbox from a workspace that already has one. Enrichment and sending will not work in a new workspace until a key and a mailbox are in place. On a membership plan, prospect data from our prospect databases is included up to the plan's monthly number (see *Prospect data included with your plan*), so a data key of its own is optional there; a mailbox is still needed to send.

**What it shares: your plan's prospect data.** A workspace you make uses the same monthly number as the one you made it from. On a plan with 3,000 a month, five client workspaces have 3,000 between them, not 3,000 each. Change the plan and it changes for all of them. If the membership ends, they are archived together, nothing is deleted, and renewing opens them again.

## Sharing keys between workspaces

An admin can let another workspace use this workspace's key. It is a live link, not a copy.

- **Where.** Open **Settings** in the workspace that owns the key. The panel **Share keys with other workspaces** is under **Sharing**, and also in three sections: **Integrations** (Anthropic, OpenAI, Google Gemini, DeepSeek and OpenRouter keys), **Voice agents and numbers** (the xAI key) and **Data sources** (the prospect-source keys and Reoon).
- **Who.** You must be an admin or super admin of both workspaces, and have the **Manage API keys** permission. The panel lists only the other workspaces you are an admin of. Other members do not see the panel.
- **How.** Tick the box under the other workspace's name and confirm **Share key**. The workspace must have a key of its own to share.
- **What the other workspace gets.** It uses the key while the box is ticked, and the vendor's card in its Settings reads "Connected · using [workspace]'s key". Nobody there can see the key. If you change or remove the key here, that applies there too. What it uses is charged to the key's own vendor account.
- **Its own key comes first.** A shared key is used only where the workspace has no key of its own. A workspace can use one shared key of each kind, and it cannot pass a borrowed key on to a third workspace.
- **Stopping.** Either side can stop it, and it stops at once. In the workspace that owns the key, untick the box and confirm **Stop sharing**. In the workspace that uses it, press **Stop using** beside the key.
- **What cannot be shared.** Plivo is not in the panel. Set it up in each workspace, or share a voice agent, which calls over this workspace's Plivo account. A SendGrid key is not shared by itself: share the mailbox that sends with it.

## Sharing mailboxes between workspaces

An admin can let any other workspace they are an admin of send from this one's mailboxes. Open **Settings → Sharing**. The **Mailboxes** card has a row for each mailbox and a column for each workspace: tick the box where they meet. The first row ticks all the mailboxes for a workspace at once.

- **What the other workspace gets.** The mailbox appears under its **Mailboxes**, marked "Shared by [workspace]", and its campaigns, sequences and sender pools can use it. Nobody there sees the password or key.
- **What stays yours.** The address, the sign-in, the warmup and the daily and hourly limits. Change a limit or switch the mailbox off here and it applies there too. The limits count what both workspaces send together.
- **What is theirs.** The From name, Reply-to, signature and opt-out line. They start as yours and can be changed there without changing yours. The other workspace can also switch the mailbox off for itself.
- **Answers.** Where answers here arrive in Velocity, each workspace gets the answers to its own email in its own Inbox. That holds for a mailbox whose inbox Velocity reads too: an answer goes to the workspace that sent what it answers, or else to the one that last wrote to that person from this mailbox. Anything else in that inbox stays here. A mailbox with another address as its Reply-to sends answers there, also from the other workspace, until that workspace changes the Reply-to on its **Sending accounts** page. Where this workspace has a reply domain for SendGrid, leaving it blank there brings the answers to its own Inbox.
- **Unsubscribes.** To the person reading, it is one sender. Somebody who unsubscribed from one workspace, asked not to be contacted, or whose address bounced there gets no email from the other.
- **Pausing.** Each workspace has its own **Pause all outbound**. Pausing here does not pause the other workspace. To stop both, switch the mailbox off.
- **Which mailboxes.** All of them, except an Outlook or Google mailbox somebody connected as their own.
- **Stopping.** Untick it here, or press **Stop using** in the other workspace. It stops at once, and campaigns there go on from their other mailboxes. Answers to what was already sent still reach the workspace that sent it.

## Sharing voice agents between workspaces

An admin can let any other workspace they are an admin of call with this one's AI voice agents. Open **Settings → Sharing**. The **Voice agents** card has a row for each agent and a column for each workspace: tick the box where they meet.

- **What the other workspace gets.** The agent appears under its **Voice agents and numbers**, marked "Shared by [workspace]". It can be chosen for AI calls there without connecting Plivo or xAI. Nobody there sees the account or the key.
- **Who pays.** Calls go out from this workspace's numbers, over its Plivo and xAI accounts. They count toward its calling capacity as well as the other workspace's own, and a number's calls for the day count whoever makes them.
- **Whom it speaks for.** The workspace that calls: its company name, knowledge base, people and calendar. A manager there approves each call.
- **What it says.** The name, voice, instructions, questions and the phone callers are put through to start as this workspace's and keep up with changes made here. Read the instructions through in the other workspace first: where they name this company, change them there. Once they are changed there, they are its own. **Use [workspace]'s words again** on the agent goes back.
- **What stays yours.** The numbers, the purpose and the model. Pause the agent here and nobody can call with it. The other workspace can also pause it for itself.
- **Somebody rings the number back.** The workspace that called them last answers. Anybody else reaches this one.
- **Do not call.** Somebody who asked one of the workspaces not to be called is not called by the others while they share an agent.
- **Pausing AI calls.** Each workspace has its own switch. Pausing AI calls here does not pause the other workspace's: to stop both, pause the agent.
- **Which agents.** Outreach agents. A call-back agent answers for one person here, so it can't be shared, and a shared agent can't be passed on.
- **Stopping.** Untick it here, or press **Stop using** in the other workspace. Approved calls that have not gone out yet wait there for another agent. The call log stays.

Starting and stopping a share is written to the audit log of both workspaces. An archived workspace shares nothing.

## Following another workspace's settings

On the same page, the **Settings** card lets other workspaces follow this one's settings, a group at a time. An admin of both workspaces ticks a group under the other one's name, sees what it would change there, and presses **Share settings**.

- **Company profile.** What the company does, its value proposition, industry, website, keywords and topics.
- **Brand.** The brand colours, the brand voice and the default email signature.
- **Time zone and currency.** With the month the fiscal year starts.
- **Sending rules.** The send window, open and click tracking, the opt-out line, and what happens to addresses that aren't valid.
- **Campaign defaults.** What a new campaign starts with, and which prospect sources are searched in which order.
- **Autopilots.** The Off, Approve and Auto dials with their daily limits, except a chat agent's. The box names each one that sharing would switch on.
- **AI models.** Which provider and model each kind of work uses. Keys are shared separately, in the card below.

Every later change is passed on by itself. While a workspace follows a group, those settings can't be changed there; the pages that show them say whose they are.

To stop, untick the group here, or press **Stop following** in the other workspace. Choose **Keep them** and the settings become its own, to change from there, or **Go back to the old ones** and it gets back what it had before.

Never shared: pausing, email auto-send, security, members, billing and spending limits, and connected accounts. Fit rules, pipelines, custom fields, templates and the knowledge base stay each workspace's own too.`,
  },
  {
    slug: "meetings-without-outbound",
    categorySlug: "playbooks",
    title: "Getting meetings without sending anything",
    summary: "Three inbound paths that work while campaigns are paused.",
    readingTimeMinutes: 3,
    tags: ["meetings", "inbound", "playbook"],
    // 2026-11-15: was "chat", which has the chat agent's own article; Landing Pages had none.
    pageKey: "landing-pages",
    tourName: "Booked Without Sending",
    bodyMarkdown: `If your outbound is paused — or you have not started it — three paths still produce booked meetings.

**The website chat agent** qualifies a visitor and, in Autonomous mode, books them onto your calendar directly.

**Your booking link** shows genuine open slots from your calendar. Share it, or use the bookingLink merge variable in any email so a meeting ask never renders a dead link.

**Landing pages and forms** create a routed lead on submit and can auto-enroll it into a sequence. Turn on a landing page's booking button and a visitor skips the form entirely.

All three land in the same place: a meeting on **Meetings** and on your real calendar, with the lead attached.

**Why this matters.** Outbound needs volume, deliverability and time before it produces anything. These do not. If your campaigns are paused for any reason, this is the path that still works today.`,
  },
  {
    slug: "welcome-to-velocity",
    categorySlug: "getting-started",
    title: "Start here: how Velocity actually works",
    summary: "The one idea the whole product rests on, and what to do in your first hour.",
    readingTimeMinutes: 4,
    tags: ["getting-started", "overview", "orientation"],
    pageKey: "dashboard",
    tourName: "Getting Started",
    bodyMarkdown: `Velocity has one job: **get sales meetings booked**. Everything else — the contact database, the sequences, the scoring — exists to feed that. If you only understand one thing, make it this page.

## Meetings arrive five ways

Each one is an independent engine. You do not need all five, and most people should start with one.

1. **The website chat agent** talks to visitors on your site and books them straight into a rep's calendar. It sends no outreach, so there is nothing to warm up and no deliverability risk; the only email is a booking confirmation to someone who booked, when no calendar invite could go. **This is the cheapest one to switch on.**
2. **Booking links** (/b/your-name) let someone pick a slot themselves. Also inbound: the calendar invite confirms the booking, or, when none can go, one confirmation email from your mailbox.
3. **Sequences** are multi-step email follow-ups to people you already have.
4. **Campaigns (the Autonomous Revenue Engine)** find new prospects, write to them, and work replies. This is the one that spends real sending reputation — leave it until the rest works.
5. **Meeting Autopilot** proposes meetings with times and a drafted invite for prospects who look ready. In Approve you edit and approve each one before it sends; in Autonomous each new invite sends on its own.

## The one control that matters: Off / Approve / Autonomous

Every engine has the same three-way switch, and they all live on one screen: the **Autopilots** page. Click **Autopilots** in the sidebar, under *Automate and measure*, or click **Search…** at the top of the sidebar (Ctrl+K) and type Autopilots.

- **Off** — nothing happens.
- **Approve** — the AI does the work and then *stops*. It arrives as a task for you to read. Nothing is sent, nobody is contacted.
- **Autonomous** — it acts on its own and tells you afterwards.

**Approve is the setting to learn on.** It is not a half-measure — it is a dry run against your real data, showing you exactly what the AI would have said, with no way for it to reach a customer. Read a few of those tasks. When you find yourself approving everything unchanged, switch that engine to Autonomous.

## Your first hour

1. **Connect a mailbox** — *Settings → Mailboxes*. Without one, nothing can send.
2. **Turn everything to Approve** — Autopilots, "All: Approve". Now the AI starts showing its work.
3. **Set up the chat agent** — *Inbound → Chat agents* (admins). Give it a persona, add a few facts under **What it knows**, publish it, and switch on "Show on my Velocity-hosted pages". You now have a meeting source that costs nothing to run.
4. **Import or find some contacts** — *Find → Data tools*: the **Import contacts** tab for a CSV, or *Find → People*, the **Net new** tab, to search for people who are not in the workspace yet.
5. **Leave campaigns off** until you have watched the rest for a few days.

## When you are lost

**Hover anything.** Every item in the sidebar explains itself on hover, and the ⓘ icons next to settings explain that specific field. **Elsie** (top bar, or Ctrl+J) answers questions about your own data, runs a guided tour of whatever page you are on, and does jobs for you once you confirm. This Help Center has articles for every area, and **Ask AI** searches them in plain English.`,
  },
  {
    slug: "navigating-the-app",
    categorySlug: "getting-started",
    title: "Navigating the app",
    summary: "Sidebar, global search, and command bar.",
    readingTimeMinutes: 2,
    tags: ["getting-started", "navigation"],
    // 2026-11-15: the Library page. Like om-page-directory, this matches only once /v2/library has a ROUTE_PAGE_KEYS entry; today that route falls back to the key v2.
    pageKey: "library",
    bodyMarkdown: `The **sidebar** is your map, and it has three parts. On a phone, a tablet held upright or a narrow window, it opens from the **menu button** at the top left.\n\n- **Top:** **Search…** (Ctrl+K, or ⌘K on a Mac): type a person's name, a company or an email address and it lists the people, companies and leads in this workspace that match, each with what is on file (title, company, email and its status, phone, location), with pages underneath. Click a match to open its record. When nobody matches, press **Look up … as a person** or **Look up the company …**: Velocity asks LinkedIn and your connected prospect databases, and each row it brings back has **Create record**, which saves it and opens it. Looking is free; a row that spends a source's credits says how many, and is pressed twice. The long form of the same lookup is **Find a person or a company by name**, at the top of the search on People's **Net new** tab, which **Look up by name** on People opens: it searches your records first, and if they are not there, you are asked before your prospect sources are. A company comes back with the people who work there, and several can be ticked and saved at once. Then the quick links **Home**, **Inbox** and **Tasks**.\n- **Middle:** five sections, in the order the work happens: **Find** (People, Companies, Lists, Data tools; People has a **Saved** tab for everyone already in the workspace and a **Net new** tab for finding people who are not), **Capture** (**Inbound**, one page whose tabs are Leads, Website visitors, Forms, and for admins Landing pages and Chat agents), **Engage** (Campaigns, Sequences, Emails, Calls, LinkedIn), **Close** (Meetings, Pipeline, Proposals, Customers) and **Automate and measure** (Autopilots, Research, Analytics). Click a section name to fold or unfold it. Below them, **All tools** lists every page, one card each, grouped and searchable; a page's tabs and related pages are listed on its card. Pages that have no row in a section, such as Segments, Workflow rules and Lead Scoring, are found there or through Search.\n- **Bottom:** **Help Center** and **Settings**, then your name: click it for the colour theme, dark or light mode, your profile, notification preferences and **Sign out**.\n\nThe sidebar remembers your scroll position between pages. **Search** also jumps to any page by name. Page headers carry the primary action button on the right, and some have a **sub-nav strip** beneath for related pages (for example Lead Scoring, Lead Routing and Territories). The **? button in the top bar** opens the Help drawer — articles for the page you're on, Ask AI, and guided tours — and **Help Center** at the foot of the sidebar opens the full Help Center. Personal and workspace configuration lives in the **Settings hub** — click **Settings** at the bottom of the sidebar, or head to /v2/settings. Pick a **colour theme** from the menu under your name; it syncs to your account. Tip: most list pages support inline filters and CSV export from the header.`,
  },
  {
    slug: "connect-email-linkedin",
    categorySlug: "getting-started",
    title: "Connect email & LinkedIn",
    summary: "Connect sending accounts and LinkedIn; why it matters for deliverability.",
    readingTimeMinutes: 3,
    tags: ["getting-started", "deliverability", "linkedin", "email"],
    pageKey: "connected-accounts",
    bodyMarkdown: `Before you send, connect your channels. **Email:** the guided way is **Settings → Mailboxes → Link mailbox** — a step-by-step wizard that connects your account (SMTP/IMAP single account or CSV bulk import), then walks you through signature, sending limits, and an opt-out link (see "Mailboxes & the guided setup wizard"). Power users can also manage sending accounts under **Connected Accounts**. **LinkedIn:** connect your account under **Settings → Social accounts** for profile lookups, LinkedIn discovery, and social outreach. Each team member connects their **own** LinkedIn. Watch the deliverability signals on each mailbox: setup completeness and daily send caps protect your sender reputation. **Never blast** — Velocity enforces per-account daily caps and a suppression list (unsubscribes + verified bounces) so you stay out of spam folders. A mailbox's daily cap is **one shared allowance**: campaign, sequence, CRM, Inbox and warmup sends all draw from it, so "sent today" on the Mailboxes table is everything that mailbox sent, not just campaign mail. If a LinkedIn search returns nothing, your LinkedIn connection may have expired. Reconnect it under Settings → Social accounts.`,
  },
  {
    slug: "find-prospects-discovery",
    categorySlug: "prospecting",
    title: "Find Prospects: discovery",
    summary: "Use web discovery on People → Net new to discover net-new contacts.",
    readingTimeMinutes: 3,
    tags: ["prospecting", "discovery", "icp"],
    // 2026-12-06: part of People → Net new (layout step 2), whose page key this is.
    pageKey: "people",
    tourName: "Find Prospects",
    bodyMarkdown: `**Find Prospects** (sidebar: *Find → People*, the **Net new** tab, the discovery and LinkedIn section below the search by role, company and place; until 6 December 2026 it was a tab of Data tools) runs multi-source discovery against your ICP. Pick **Person** or **Account** mode, fill the fields you care about (job title, seniority, industry, location) and add keywords for intent. The **Sources for this run** row picks which sources this run searches (Person: LinkedIn, News and your prospect sources; Account: Google Business, News and a prospect source; on a membership plan, the one source chosen on Settings → Data sources). A source switched off in Settings stays off, and at least one must be ticked. Click **Run discovery** — results fan out across the ticked sources, then get scored and de-duplicated automatically. Anything fully verified lands in **Verified**; partial matches land in **Needs Review** for you to clean up. Click any result row to open the full prospect. Skipped fields are ignored, so start broad and narrow if you get noise.`,
  },
  {
    slug: "research-markets-sectors",
    categorySlug: "prospecting",
    title: "Research: markets, sectors and personas",
    summary: "Write down the markets you sell into and the sectors inside them: who buys, their pains, targeting, messaging and sources.",
    readingTimeMinutes: 3,
    tags: ["research", "markets", "sectors", "personas", "icp", "targeting", "messaging", "industries"],
    pageKey: "research",
    bodyMarkdown: `**Research** (sidebar: *Automate and measure → Research*) is where a workspace writes down the markets it sells into and the sectors inside them. It has three tabs: **Markets**, **Personas** and **ICP**.\n\n**Markets and sectors.** A *market* is an industry or area you sell into, like regional authorities or K-12 education. Inside it, a *sector* is a group of organizations that buy alike, like school districts or county governments. ("Segments" already means saved contact audiences in Velocity, which is why these have their own names.) One workspace can research as many markets as it likes, in any industry.\n\n**What a sector holds:**\n- **Overview**: summary, status, the date the research describes, and five 1 to 5 scores (reach, money, pain, fit against what you sell, and access).\n- **Buyers and pains**: the roles that buy or sign off, and the problems they have.\n- **Personas**: the buyers in this sector. A new persona starts from the sector's saved targeting and pains.\n- **Targeting**: job titles, industries, geographies, keywords, organization types, company size, and **never target** words.\n- **Messaging**: what to lead with, what to avoid, the sector's vocabulary, and a sample opening line.\n- **Market facts**, all optional: market size, where the money comes from, programs and budget lines, how they buy, what they must report or comply with, who helps them today, and policy changes to watch.\n- **Open questions and sources**. Leave a number blank rather than guess, and add the link it came from.\n\nA market holds an overview, open questions, suggested sectors (each one not yet added gets a one-click button), a glossary, competitors and sources.\n\n**Status.** Every market and sector is **Draft**, **Researched** or **Verified**. Only Researched and Verified sectors are used by the AI writers, so a half-finished draft never reaches a prospect.\n\n**Personas** now say what each buyer cares about, their pains and objections, and the angle that works, and can belong to a sector. Describe the role, never a named person.\n\n**Who can do what.** Everyone in the workspace can read research. Managers and admins create and edit it. Only admins delete a market or sector; deleting one removes its sectors and history, and keeps its personas (unlinked). The confirmation lists the campaigns and accounts that use it, which lose it; while an active campaign uses it, it can't be deleted until that campaign is paused or given another sector.\n\n**Version history.** Every save is a version: who saved it, when, and which parts changed. **History** shows the latest 50; pick one to read it, and **Restore** saves its content as a new version, so nothing is lost. If someone else saves while you are editing, your save is refused instead of overwriting theirs; the page checks for a newer version while you have unsaved changes, and tells you before you press Save.\n\n**Private to the workspace.** Research is never shared between workspaces, and it holds organizations, never people: a value that looks like an email address or phone number is removed when you save, and the page tells you it was.\n\n**AI research.** Managers and admins can have AI research a market or a sector on the web: **Research a market with AI** on the Research page, **Research a sector with AI** (or a suggested sector) on a market, and **Refresh with AI** on any market or sector. Add a focus if you want one, such as US only, or how they budget for software.\n\n- A run searches the web (up to 12 searches) and reads the most useful pages (up to 8), framed by your company profile and knowledge base so fit is judged against what you sell. It writes a research brief with the source of every figure, then a draft of the market or sector, with suggested personas for a sector.\n- Every link in the draft must be a page the run actually searched or opened; a link it could not back up is removed, and so is anything that looks like an email address or phone number. The review lists what was removed.\n- **Nothing changes until you review it.** The run page shows each part; tick what to keep and **Save selected**. A refresh shows what you have now next to what it proposes, and saving makes a new version, so the old one can be restored. A new market or sector is saved as a Draft for you to check.\n- **Cost.** Runs bill this workspace's own Anthropic key, never Velocity's, and count toward the monthly AI budget. The run page shows the cost as it goes; web search is $10 per 1,000 searches plus the model's tokens. Admins choose the model (Claude Opus 5.5 by default) and how many runs each person gets per day (10 by default) under **AI research settings**. One run at a time per person, and a run can be stopped.\n- **What a run learned.** Each run's page has **The research brief**: everything it found, with the source of every figure. Every market and sector page lists its **Research runs** (the one that created it and each refresh), so the briefs stay one click away.\n- **Removing runs.** On the Research page, the bin on a run's row, or **Remove failed runs**, takes runs off the list. The person who started a run, or an admin, can remove it once it has stopped. A removed run stays on record: what it cost still counts toward the day's runs, a draft nobody saved is set aside, and its page still opens, read-only.\n\n**How the AI uses your research.** Every AI writer that writes to or about a prospect gets a short block of your research on that prospect's market: what to never say, the buyer persona (what they care about, pains, objections, the angle that works), the sector's pains and words, what to lead with, and a sourced fact or two that it may cite as sector-wide, never as the prospect's own figures. That covers Revenue Engine dossiers, sequence skeletons and per-prospect copy, the AI Pipeline (research and drafts), the Research Pipeline, account briefs, deal intelligence, composed and AI-dynamic sequence emails, subject lines, LinkedIn openers and invite notes, workflow emails, meeting invites, referral intros, suggested replies, and the AI voice agent, on calls it places and calls it answers when the caller's number matches a record (a short spoken brief with no statistics).\n\n- **Mailbox, the email editor and proposals** find the recipient first. AI replies and forwards in the Mailbox look up the other person's email address among your contacts, leads, people and campaign prospects. A forward uses whoever it is going to, else whoever wrote it. The editor's AI assistant uses the contact, lead, draft or campaign prospect it was opened for, or the address in the To field. Proposal sections use the proposal's contact, account or client email, and get the facts view: how they buy and what they must comply with, without opening lines.\n- **Email Builder and snippets** go to many people, so you choose: pick a sector under **Write for** (in AI Generate, the builder's top bar, and Snippets), and the AI writes for that sector. The builder remembers the choice for each template in your browser. The choice only appears once the workspace has a Researched or Verified sector.\n- **Which research applies:** a campaign's own sector and persona first (set them under **Research for this campaign** on the campaign's Sequences tab). This follows the person: a sequence step, meeting invite, reply or call to someone who is in that campaign uses its research too, unless the campaign rejected them. Next, the sector their company is tagged with (set when a company is imported from Downstream or approved in a campaign with a sector). Then the persona whose job titles match the prospect's title, then the sector whose targeting titles or industries match. A title alone never picks a sector whose industries the person's known industry is none of: an IT Director at a software company does not get your county-government research. A sector chosen for a campaign, a company or a template always applies.\n- **Website chat:** the chat agent uses a visitor's market research only after they have verified their email with a code and the address is on one of your records. Before that it is told nothing that depends on who they are. Its follow-up email uses the research when the address the visitor left belongs to a record.\n- **Elsie** can read your markets, sectors, results and research runs, and can tell you which research a writer would use for someone. It can draft edits to a market or sector for you to confirm. It never starts or accepts a research run.\n- **See what a writer reads.** Each sector page has **What the AI writers read**: the exact text given to a writer, for each kind of writing. On the Research page, **Check what a writer would use** takes an email address, or a job title and industry, and shows which sector and persona apply and why.\n- **Only Researched or Verified sectors are used.** A Draft sector is never given to the writers.\n- **Nothing matches, nothing changes.** A workspace without research, or a prospect who matches none of it, gets exactly the copy it got before.\n\n**Avoid rules are checked.** When the research behind a sequence has avoid rules, the AI checks each newly written sequence against them. A sequence that breaks one is **held**: it is saved, marked **Held: avoid rule** on the campaign's Sequences tab, and not enrolled until someone opens it and either releases it (after editing, or as it is) or regenerates it, which checks the new copy again. This applies in every autonomy mode, since no mode has a person read the copy before it goes out.\n\n**Research drives targeting.**\n\n- **Create campaign** (on a sector's page) makes a **draft** Revenue Engine campaign that searches with the sector's titles (or a chosen persona's own titles), industries, places, keywords and company size, keeps its never-target words, and writes with the sector's research. Nothing starts until you start it.\n- **Never-target words** (sector Targeting) rule people out wherever they come from: discovery does not queue someone whose title, company name or industry contains one (the campaign's Logs say who and why), the ICP score is 0 without an AI call, and screening rejects anyone left, in every autonomy mode, with the word named on the **Rejections** tab. Words are matched as whole words, so *intern* never catches *International*. A campaign uses the words copied when it was made plus its sector's current words while the sector is Researched or Verified.\n- **Web discovery** (People → Net new) has **Start from a research sector**: pick a sector, then click one of its titles to fill the search with that title and the sector's industry, place and keywords.\n- **The ICP** reads your Researched and Verified sectors as prior knowledge when it is inferred from your deals. On the ICP page, admins choose what discovery uses when a campaign has no targeting of its own: this ICP (the default), your researched sectors, or both. The ICP's **anti-patterns** (who is a poor fit) lower a prospect's score only in campaigns with no job titles or industries of their own; a campaign that has them leaves people out with its own **Never target** words.\n\n**Reports.** Every market has **Reports**: the button on its page, or the link on its card on the Research page. They read the research rather than edit it, and are worked out from it each time, so they always match it:\n\n- **Overview**: the market's headline, its figures (sectors, personas, programs, sources, AI runs and their cost) and a card for each sector.\n- **Sector scorecard**: the five 1 to 5 scores side by side, with a weight for each; change the weights to see how priorities shift (kept in your browser).\n- **Side by side**: where each sector's money comes from, who helps its organizations today, and what to lead with.\n- **Messaging by sector**: each sector's opening line, what to lead with and what never to say, and each persona's angle.\n- **Funders & programs**: who passes the money on, and every program the sectors name, once each, by agency.\n- **Competitive landscape**, **Glossary**, **Sources & accuracy** (what is Verified and what is still a lead to check), **Open questions**, **Research briefs** (what each AI run found, removed runs included) and **Results** (replies and meetings by sector).\n\nEach sector also has a **Report**: its figures, money flow, programs, how its organizations buy and what they must report, buyers and who helps them, pains, personas, messaging, targeting, policy watch, open questions and sources.\n\n**Importing from Downstream.** Downstream researches funding markets (who receives public money, and from which programs) and exports them as a file. Admins import it on the Research page with **Import from Downstream**: choose the file, check the preview, then **Import**. Nothing is saved until you import.\n\n- **Each workspace links its own.** The first import asks you to link the Downstream workspace to this one; its files then import only into workspaces that linked it. Another Velocity workspace sees the same file as not linked, and if it links it too, it gets its own copy: nothing is shared between workspaces. Admins can **Pause** a link (its research, personas and organizations' awards are kept but not used by the writers or targeting), change its **Settings**, or **Unlink** it (the research stays, and linking again finds the same market, sectors and personas instead of copying them).\n- **What it brings.** The Downstream workspace becomes a market (overview, glossary, competitors, market statistics and the funders' public rules). Each segment you tick becomes a Researched sector, its buyer personas join a persona category named after it, and its organizations become accounts, matched to ones you already have by website, then by name and state. A segment left unticked is listed as a suggested sector.\n- **Your settings narrow it.** For this workspace only: territory and company size replace the segment's, and you can add or remove job titles and add never-target words.\n- **The seller's layer.** A seller export also says how the seller's product fits each segment and organization (what to lead with, a sample opening, a fit score, flags). It is used only when the file was made for this workspace's own company and an admin says so; otherwise only the market research is imported.\n- **Importing again is safe.** The preview marks every item new, updated, unchanged or **edited here**. Unchanged items are not touched. Anything edited in Velocity since the last import is kept unless you tick **Use Downstream's version**, and every change is a new version with history. Statistics and funders always take the newest file, since they are not edited in Velocity.\n- **Awards become hooks.** When a prospect works at an imported organization, the Revenue Engine's research of that prospect leads with the organization's public award (funder, amount, purpose, program, year, and its source link), so the copy can open with it. Downstream lists an organization once per award; the company keeps every one (its page lists them, newest first) and the copy leads with the newest award that has not ended (in the same year, the one ending soonest); if all have ended, the newest, then the largest. With the seller's layer, an organization flagged as in financial distress is not contacted now; screening rejects it with that reason.\n\n**Results: what gets replies.** Each sector page has a **Results** section. A persona with results shows a badge such as *3 of 12 replied (25%)* on its sector page and on the Personas tab; click it for that persona's results.\n\n- When the Revenue Engine writes a prospect's sequence, it records the sector and persona it used, which of the research's pains the copy speaks to, which lead-with points the first message opens on, the hook it opened on, and its opening line. The pains and lead-with points come from the brief check, in the same AI call that checks the avoid rules.\n- Results count, for each persona, pain, lead-with point and hook: prospects written, contacted (at least one step sent), replied (on any channel; an out-of-office alone is not a reply) and meetings. They are listed best first by reply rate. A rate shows once 10 or more were contacted; below that, only the counts.\n- **Opening lines that got replies** shows the first sentence of the first message actually sent, with the prospect's role and organization, never their name. Meetings come first, then positive replies.\n- **Brief check** says how many sequences passed the avoid rules and how many were held.\n- Results count Revenue Engine campaign prospects whose sequences were written after results were added. A pain no longer in the research is marked, and pains no copy has used yet are listed last.`,
  },
  {
    slug: "prospect-source-registry",
    categorySlug: "prospecting",
    title: "Prospect sources: vendors, the waterfall and the budget ledger",
    summary: "How Velocity searches your data vendors in order, previews for free, dedupes before spending, and meters every vendor's allowance.",
    readingTimeMinutes: 5,
    tags: ["prospecting", "warmysender", "quickenrich", "apollo", "leadocean", "budget", "waterfall"],
    // 2026-12-06: part of People → Net new (layout step 2), whose page key this is.
    pageKey: "people",
    bodyMarkdown: `Velocity treats every prospect database as a plugin in one **prospect source registry**. Each source declares what it can actually filter on (its *capability manifest*), whether searching is free, whether previews hide the email, and how its allowance resets. Sources are shown as **Source 1**, **Source 2** and so on, each with a short description; one returns people and company details with no emails, one has free discovery with emails found later during enrichment, one searches free with masked emails and charges per new person, and one counts every search row and lookup.

**On a membership plan** prospect data is included up to the plan's monthly number (Trial 250, Member 1,000, Contributor 3,000, Steward 5,000, Founder 6,000), so there is nothing to connect; the top of Settings → Data sources shows what is used this month. See *Prospect data included with your plan*.

**Connecting a key of your own** (only the platform's own operators see these cards; every other workspace uses the sources included with it). Settings → Data sources → the card for that vendor, under *Use your own keys*. Paste the key, Save, then **Test connection**. The test records the key's scopes and plan tier, and for a source with a search tool its parameter schema: that is how Velocity learns whether the source filters on job title natively or only keyword-matches it. Where the card asks, also set the **billing anniversary day** (the plan's allowance resets then) and any **purchased credits**. A card's **Enabled** switch turns the source off workspace-wide without removing the key. A key of your own is used first and is never counted against your plan.

**A source that bills its previews.** One source counts every search row and every lookup as a record, so a person costs two. Saving a key for it adds it to no campaign: it is never pre-ticked, so tick it on a campaign's Sources tab or in the source strip on People → Net new. Before buying a page, Velocity asks the source for free whether it will apply every filter, and buys nothing if it will not; a person seen once stays out of later searches in this workspace. **Count first (free)**, above Run search, says how many people match your filters that you haven't had from it yet, before any is paid for.

**The waterfall.** A search — from a campaign's discovery or from People → **Net new** (the search *by role, company and place*) — runs down your sources in the order set under Revenue Engine → Settings → *Prospect Sources & Checking Order*, and **stops once the batch target is met**. A later source is never called, or paid, for someone an earlier one already found. Sources without a key, without the filters your query needs, over budget, or paused after repeated failures are skipped with the reason shown. Dedupe against People and every campaign queue runs *before* any billable step, using email (never a masked one), LinkedIn URL, and name + company. One vendor failing degrades the run; it never fails it.

**Source search** (sidebar: *Find → People*, the **Net new** tab: the lower half of the search rail, *Or by role, company and place*, with its results in the table beside it; until 6 December 2026 it was a tab of Data tools). The filter panel is the union of every source's filters; each usable vendor in the **source strip** has a checkbox that chooses whether this run uses it (all of them by default, except a source that bills its previews, which you tick; a source switched off in Settings stays off; on a membership plan, only the source chosen on Settings → Data sources). The strip shows, as you type, whether each connected source gives a *full match*, an *approximate match* (a filter it only keyword-matches) or *cannot honour* the query — hover for the reason. Set a batch target beside the combined remaining allowance; **Run search** previews with masked emails, free except on a source that bills its previews, and results land with a source badge and a net-new flag. Select rows and **Promote**: the confirm dialog says exactly how many units the selection will spend before anything is acquired. Promoted people enter People through the same consolidation web discovery uses, with per-field provenance naming the source.

**Budget ledger.** Each vendor card shows today's and this billing month's spend against the limit, plus purchased credits. Holds are reserved before a vendor call and committed to what was actually charged, so two concurrent runs cannot both spend the last unit. Where a source publishes no endpoint for its remaining allowance, it is tracked from what Velocity spends and a refusal closes the day's row. A source with no credit cap has its daily pull cap as the brake. On a membership plan, a source used through the shared pool runs under the plan's daily limit (a tenth of the month) and the pool's monthly ceiling.

**Adding a vendor** (for developers): one adapter file implementing the provider interface plus one line in the registry — see docs/prospect-sources.md. The search page, waterfall and ledger need no change.`,
  },
  {
    // Owner approved 2026-11-25: the monthly prospect-data allowance by
    // membership plan (shared/prospectAllowance.ts holds the numbers and every
    // sentence the app shows; server/prospectAllowance.test.ts pins this
    // article to them). Member-facing, so it names no data vendor.
    slug: "prospect-data-allowance",
    categorySlug: "prospecting",
    title: "Prospect data included with your plan",
    summary: "How much prospect data your membership plan includes each month, what counts, and what happens when it is used up.",
    readingTimeMinutes: 2,
    tags: ["prospecting", "plan", "membership", "allowance", "data sources", "keys"],
    pageKey: "data-sources",
    bodyMarkdown: `On a membership plan, prospect data from our prospect databases is included every month, up to your plan's number:

| Plan | Prospect data a month |
|---|---|
| Trial | 250 |
| Member | 1,000 |
| Contributor | 3,000 |
| Steward | 5,000 |
| Founder | 6,000 |

**Where to see it.** The top of **Settings → Data sources** reads, for example, "Prospect data is included with your plan: 412 of 3,000 used this month · resets 1 Dec". The line under **Run discovery** (People → Net new, and a campaign's Scraper tab) shows what is left before you run.

**What counts as one.**
- A new person added to this workspace from our prospect databases: by a Revenue Engine campaign's discovery, by web discovery on People → Net new, by the search by role, company and place there when you save rows, or by the Search box when you save a person. Someone already in People or in a campaign is not counted again.
- An email address our prospect databases find for someone already here, including people you imported.

**What never counts.** Imports: a CSV with emails and full contact details counts only when our databases enrich it. Searches and previews with hidden emails. LinkedIn lookups through your own connected account. Email verification.

**When it is used up.** Our prospect databases are skipped for the rest of the month, and each place that would have used them says so: a campaign's Logs, the web discovery run log and the search by role, company and place (when you save) on People → Net new, the enrichment sweep's result, the line under Run discovery, Settings → Data sources and Home. Campaigns keep working with the people already found. The allowance starts again on the 1st of the month (UTC).

**When the membership ends.** Our prospect databases stop for every workspace on that membership, searches and previews included, until it is renewed. The workspaces themselves become read-only for 30 days: see *When a membership ends*.

**Nothing to connect.** The prospect databases come with your workspace: you do not need a key of your own.

**More than one workspace.** Workspaces you make share the number of the one you made them from, and so does the limit for a day. Settings → Data sources says how many workspaces share it, and shows what all of them have used. Each workspace counts its own people: somebody saved in two of them counts twice.

**Who sets the plan.** It is set for the workspace from your membership. A workspace with no plan, and not sharing one, has no monthly number, and nothing is counted.`,
  },
  {
    slug: "needs-review-queue",
    categorySlug: "prospecting",
    title: "The Needs Review queue",
    summary: "Triage the Needs Review queue: verify, fix, or discard.",
    readingTimeMinutes: 3,
    tags: ["prospecting", "needs-review", "email-verification"],
    // 2026-12-06: the queue is on People → Net new (layout step 2), whose page key this is.
    pageKey: "people",
    tourName: "Working Needs Review",
    bodyMarkdown: `The **Needs Review** tab (on *Find → People*, the **Net new** tab, in *More ways to search: web discovery and LinkedIn search*, which opens by itself while anything is waiting) holds prospects the system couldn't fully verify — usually a missing or risky email, or a LinkedIn URL that didn't validate. Each card shows a **data confidence** score (0–100: how complete and well-sourced the record is) and a note explaining what needs attention. Click a card to open the prospect, then: fix the email (use **Find contact info** to scrape + verify patterns), confirm the LinkedIn URL, or **Archive** if it's junk. Prospects without a valid email can't be enrolled, so clear this queue daily — it's where good leads hide behind a quick fix. High-fit + verified prospects are your priority to move into a sequence.`,
  },
  {
    slug: "import-prospects-csv",
    categorySlug: "prospecting",
    title: "Import prospects from CSV",
    summary: "Bulk-import a list (a CSV export from any tool).",
    readingTimeMinutes: 2,
    tags: ["prospecting", "import", "csv"],
    // 2026-11-15: was "prospects", which is the person detail page. Import is a tab of Data Enrichment.
    pageKey: "data-enrichment",
    bodyMarkdown: `Have a list already? On **People**, open **Import → Import a CSV**, or go to *Find → Data tools* and open the **Import contacts** tab. Map your columns (name, title, company, email, LinkedIn URL) and import. Imported rows appear in your People list with an **email status** badge. CSV-imported prospects start without a data confidence score (that's only set by Discovery), so use the email-status filter to find the deliverable ones. From there, select and enroll into a sequence, or run **Find contact info** to verify emails before sending. Below the importer, **Recent imports** lists every import, newest first: open one to see the rows it did not import and why, download the full report, or undo the import. Only one person, or one company? Press **Add a person** on *People* or **Add a company** on *Companies* and type them in.`,
  },
  {
    slug: "understanding-scores-badges",
    categorySlug: "prospecting",
    title: "Understanding scores & badges",
    summary: "What the Fit score and email/verification badges mean.",
    readingTimeMinutes: 2,
    tags: ["prospecting", "icp", "scoring", "email-verification"],
    // 2026-11-15: was "prospects" (the person detail page); the badges are read on the People list.
    pageKey: "people",
    bodyMarkdown: `Two signals tell you whether a prospect is worth your time. **Data confidence** (the colored number, 0–100) measures how complete and well-sourced the record is: name, title, company, website, LinkedIn, email, and how many sources agree — green 80 and up, amber 55–79, red below 55. It does not measure how well the person matches who you sell to: that is the **Fit score** (the *Score* column on People), worked out by your workspace's fit rules (Settings → Fit rules, where an admin writes them and sees the effect on your own people before saving) within about ten minutes of someone being added, and again when they or the rules change. Press it to see why. Tick **Excellent** and **Good** under **Fit score** in the filters on People to see only those, or sort by **Fit score**. The **Outreach** filter beside it lists who has had no email yet and is in no campaign, who waits in one, who was emailed without an answer, and who answered; a person's own page says the same with the campaigns' names. Every address they have had counts, so correcting one hides nothing. Campaigns score people against their own targeting. **Email status** tells you deliverability: *Valid* (safe to send), *Accept-All* / *Risky* (send with caution), *Invalid* (don't), *Unverified* (run a check first). **Campaigns email only *Valid* addresses**; anyone else waits under **Address on hold** on the campaign's Prospects tab. Prioritize **high confidence + Valid email**. The verification badge (*Needs Review* vs *Verified*) reflects whether discovery could confirm the record's core fields.`,
  },
  {
    slug: "enroll-prospects-sequence",
    categorySlug: "prospecting",
    title: "Enroll prospects into a sequence",
    summary: "Move prospects into a sequence (no manual contact creation).",
    readingTimeMinutes: 2,
    tags: ["prospecting", "sequences", "enrollment"],
    pageKey: "prospects",
    tourName: "Enroll into a Sequence",
    bodyMarkdown: `Prospects enroll into sequences **natively** — you don't need to convert them to contacts first. From a sequence's **Enrollments → Enroll** dialog, open the **Prospects** tab, select the people you want (those without an email are disabled), and click Enroll. The send engine reads the email straight from the prospect record. You can also enroll from a prospect's detail page via **Add to sequence**. Dedup is automatic — already-enrolled prospects are skipped. Watch the toast for how many enrolled vs. were skipped or blocked for invalid email.\n\n**Who is left out, whichever way they are added.** Someone already in the sequence (paused by a reply counts), someone a campaign is working, anyone on a stop list, someone **archived in People** or marked as **having left the company**, and an address known to be invalid while **Block invalid emails from sequences** is on in Settings. It is asked again before each step and before a waiting draft is sent, so archiving someone also stops the emails still to come. A draft goes to the address the record has when it is sent. Auto-enroll rules and triggers also leave out people at a company your research says not to contact now.`,
  },
  {
    slug: "sales-funnel-workflow",
    categorySlug: "crm-pipeline",
    title: "The sales funnel, end to end",
    summary: "How a name flows from People → Net new to a closed Customer.",
    readingTimeMinutes: 4,
    tags: ["crm", "funnel", "workflow", "overview"],
    // 2026-11-15: was "pipeline", which has three other articles; Leads had none of its own.
    pageKey: "leads",
    bodyMarkdown: `Every record in Velocity moves through one funnel. **Finding prospects starts it** (names found on People → Net new or imported — not yet in the CRM proper), and the funnel ends with a closed **Customer**.

\`\`\`
Find prospects  (Net new / import)       ← top of funnel
        |   outbound sequences · ARE
        v
   PROSPECT  --(replies / shows interest)-->  LEAD
                                               |  qualify
                                               v
                            Convert  -->  ACCOUNT + CONTACT + OPPORTUNITY
                                               |  pipeline stages
                                               |  (Discovery -> Qualified ->
                                               |   Proposal -> Negotiation)
                                               v
                    +-- CLOSED WON  -->  Account becomes a CUSTOMER
                    |                    (health · renewals · QBRs)
                    +-- CLOSED LOST -->  Account + Contact kept;
                                         re-engage later = a new opportunity
\`\`\`

**The one idea that makes this click:** separate the *who* from the *deal*.
**Accounts** (companies) and **Contacts** (people) are durable records that
persist across many deals. The **Opportunity** is the only thing that travels
the pipeline and closes Won or Lost.

**Step by step:**
1. **Prospect → Lead.** A **Lead** is someone who has shown interest and is waiting to be qualified. Most arrive on their own from a form, a landing page, the chat agent or a booking page; you can also add one with **New lead** on the Leads page. Leads are scored and routed.
2. **Lead → Opportunity.** When a lead qualifies, **Convert** it (Leads page) — this creates the **Account** (company), a primary **Contact** (person), and an **Opportunity** (the deal) in one step, and marks the lead converted.
3. **Work the Opportunity** through the Pipeline stages.
4. **Closed Won** → the account automatically becomes a **Customer**, handing off to the post-sale module (health score, renewals, QBRs). **Closed Lost** → the Account and Contact are kept for future re-engagement; you open a *new* opportunity when the time is right.

You rarely create Accounts or Contacts by hand — they're produced by converting a lead. Keep new outbound names as **Prospects** and promote them as they engage.`,
  },
  {
    slug: "leads-contacts-accounts",
    categorySlug: "crm-pipeline",
    title: "Prospects, Leads, Contacts & Accounts",
    summary: "What each record type is for, and how one becomes the next.",
    readingTimeMinutes: 3,
    tags: ["crm", "data-model"],
    // 2026-11-15: was "leads"; the Companies page had no article, and this one explains accounts.
    pageKey: "companies",
    bodyMarkdown: `Five record types, each with one job. **Prospects** = your raw outbound list (discovery + CSV), not yet engaged. **Leads** = individuals who've shown interest and are being scored/qualified. **Accounts** = the companies you're working (hierarchy + ARR rollup). **Contacts** = the people inside those accounts. **Customers** = accounts that have closed won (post-sale: health, renewals, QBRs). The flow: a **Prospect** who engages becomes a **Lead**; a qualified Lead is **converted**, which creates the **Account + Contact + Opportunity** together; when the Opportunity is **Closed Won**, the account becomes a **Customer**. Accounts and Contacts are durable; the Opportunity is what moves through the pipeline. See "The sales funnel, end to end" for the full picture. Don't over-think it early — keep new outbound names as Prospects and promote as they engage.\n\n**How each relationship is doing.** The **Relationships** tab of Companies lists every company with an open deal, every customer, and every company that answered with interest or met you in the last 90 days, the weakest first. Each has a score from 0 to 100, worked out without AI from what is on record: how long ago and how often you were in touch, whether they answer, how long the deal has stood still, a proposal, and a planned next step. Each says what costs it points and the one thing to do: **Draft a check-in** writes a message for you to read, change and send. **Mine** shows the ones you own; **Everyone's** shows all. The same score is on the company's page.`,
  },
  {
    slug: "managing-pipeline",
    categorySlug: "crm-pipeline",
    title: "Managing your pipeline",
    summary: "Work the kanban: stages, moving deals, AI suggestions.",
    readingTimeMinutes: 3,
    tags: ["crm", "pipeline", "kanban"],
    pageKey: "pipeline",
    tourName: "Master the Pipeline",
    bodyMarkdown: `Your deals live on **Pipeline** (sidebar: *Close → Pipeline*). It is the one deal board. The separate Deals page was folded into it on November 8, 2026, and old Deals links open it.\n\n**The board.** Each column is a stage and each card is an opportunity, with its value, win probability and AI next step. The default pipeline uses discovery → qualified → proposal → negotiation → won/lost. Your own stages are set behind the **Configure pipelines** button in the page header.\n\n**Moving a deal.** Drag a card to another column, open the **⋯** menu on the card and pick a stage under **Move to stage**, or focus the card with Tab and use its ◀ and ▶ buttons. Moving a deal to a lost stage asks why. If AI suggests a stage change, the card shows an **Accept** chip. Every move is recorded in the opportunity's stage history.\n\n**Filters.** **Owner** and **Close date** narrow the board, and **Clear filters** resets them. The won and lost columns can be folded, and **Show more** loads older closed deals.\n\n**More than one product.** A deal can say **What it is about**. A new one starts on what the person is being sold: what their campaign, their sequence, or the form they filled in sells. You can change that in the box. The switch at the top shows one product's deals, or all. An admin can give a product a pipeline of its own under **Configure pipelines**: open **Edit** on a pipeline, or make a new one, and choose **Which product it is for**. New deals about that product then start there, and a deal you change to that product moves there. The ones it already has stay where they are: with that product chosen at the top, the board says which pipelines they are in, and an admin can press **Move them here**. The default pipeline takes every deal, so it can't be for one product.\n\n**Starting a deal.** Press **New opportunity** here, or **Start a deal** where you are: on a person's page under **Deals**, on a company's page in its **Deals** tab, or under **Meetings → Past** once a meeting took place. From those pages it is with that person or company and starts in the first stage of the default pipeline, or of its product's own. Somebody who is only in People joins your contacts, which takes an email address and a company. If a deal is open there already, the box names it, so the same one isn't made twice.\n\n**In the header.** The **Deal Autopilot** dial (Off, Approve, Autonomous), **Analyze with AI**, **Export CSV**, **New opportunity**, and the **Board / Forecast** switch. **Forecast** shows the weighted forecast for the same deals, with AI commentary. The alerts strip above the board lists stale and at-risk deals. For the forecast by fiscal quarter, with Commit and Best case, see "The Forecast page".\n\nA stage counts as a close only when it is ticked **Won** or **Lost** in the pipeline's settings. That tickbox, not the stage name, is what turns a deal into revenue, into a loss, and out of the open forecast. Keep stages honest: the forecast and alerts depend on it.`,
  },
  {
    slug: "logging-activities",
    categorySlug: "crm-pipeline",
    title: "Logging activities",
    summary: "Log calls, meetings, and notes on records.",
    readingTimeMinutes: 2,
    tags: ["crm", "activities", "notes"],
    bodyMarkdown: `On any contact, lead, account, or opportunity detail page, the **Activities** tab lets you log a call (disposition, duration, outcome, notes), a meeting, or a quick note. The **Notes** tab keeps pinnable notes. Logged activity feeds the record timeline and pipeline-health alerts (e.g. "no activity in 14 days"). Make logging a reflex after every touch — it's what makes the CRM useful to future-you and your manager, and it powers the stalled-deal alerts.`,
  },
  {
    slug: "opportunities-deep-dive",
    categorySlug: "crm-pipeline",
    title: "Opportunities deep dive",
    summary: "Win probability, stages, and win/loss reasons.",
    readingTimeMinutes: 2,
    tags: ["crm", "opportunities", "forecasting"],
    // 2026-11-15: was "pipeline"; a deal's own page (/opportunities/:id) resolves to "opportunities".
    pageKey: "opportunities",
    bodyMarkdown: `An **Opportunity** is a deal on an account. It carries a value, a stage, and a win probability (AI-generated when intelligence has run, else the stage default). When you move a deal to **Won** or **Lost**, capture the **win/loss reason** in the inline editor on the detail page — this field now persists correctly and feeds win/loss analysis. Use the **Related Tasks** widget to keep next steps attached to the deal.\n\n**What to do in each stage.** An admin can give a stage a goal and up to ten steps in *Settings → Pipelines*: press **Add steps** beside the stage, or **Add suggested steps** to start from ours. A deal in that stage then shows them under **This stage**. Tick each one as you do it, and press **Move to** for the next stage. The board's cards show how many are done. A stage without steps shows nothing extra.\n\nOpportunities live on the Pipeline board; see "Managing your pipeline" for moving them.`,
  },
  {
    slug: "build-a-sequence",
    categorySlug: "sequences-email",
    title: "Build a sequence",
    summary: "Create a multi-step email/task cadence.",
    readingTimeMinutes: 4,
    tags: ["sequences", "outreach", "cadence"],
    pageKey: "sequences",
    tourName: "Build Your First Sequence",
    bodyMarkdown: `**Sequences** (sidebar: *Engage → Sequences*) are multi-step cadences. Click **Create sequence** and choose **AI-assisted**, **Templates** or **From scratch**. The sequence opens in the sequence editor.\n\n**Steps.** On the **Editor** tab, click **Add a step** and pick one: **Email** (subject and body, with \`{{firstName}}\`, \`{{company}}\` and \`{{senderName}}\` merge fields), **Phone call** or **Action item** (a task for the rep), **LinkedIn — connection request**, **LinkedIn — message**, **Wait / delay** (days and hours), or **If / then (branch)**. An email step can use a template, or have AI write it for each person.\n\n**If / then.** An **If / then** step asks one question when someone reaches it: did they **open the last email**, **click a link in the last email**, or **book a meeting** since they enrolled? Pick where **Yes** and **No** go: the next step, a later step, or **End the sequence**. Steps only ever send people forward, so a sequence always ends. Put a **Wait** between an email and a question about it, so people have time to open it; the editor warns you if you don't. Opens and clicks that look like mail scanners don't count. Opens are counted from every mailbox while open tracking is on. Clicks are counted only from a mailbox connected by signing in to it (Outlook, for example), so for one set up with its server details or SendGrid the click question always goes to **No**, and the step says so. The timeline preview follows the No path, and says where Yes goes. A sequence with an If / then step can't be converted to a campaign, because campaigns don't branch.\n\n**One editor.** The visual Canvas was retired on November 7, 2026, and old canvas links open the editor. The editor's tabs are **Editor**, **Contacts**, **A/B tests**, **Activity**, **Report** and **Settings**. If a sequence was drawn on the old canvas with branches that never ran, the editor says so above its steps.\n\n**Settings.** The **Settings** tab holds the **Daily send cap**, **Pause a person when they reply** and **Stop a person when they book a meeting**. Both switches are on unless you switch them off.\n\n**When someone books.** As soon as a person books a meeting (scheduled, moved, held or a no-show; not a proposed time, an unanswered invite or a cancelled one), the sequence stops for them, whatever step they are on. If the sequence was paused when they booked, it stops for them before their next step once it runs again. An auto-enroll rule does not put them back. A draft written for them before they booked is not sent either. The **Contacts** tab shows them as **Exited · Booked a meeting**, and the **Report** tab leaves them out of the exit rate, because booking is the point. Switch this off for a sequence written for people who have booked, like a reminder before the call; an **If / then** step that asks "booked a meeting" only reaches Yes in a sequence with it off.\n\n**Start it.** Click **Add contacts** to enroll people (see "Enroll prospects into a sequence"), then **Activate**. To change the steps of an active sequence, **Pause** it first. Email steps write **drafts** on cadence: nothing is sent until someone reviews and sends them (Emails → Needs review), or auto-send does if it is switched on.`,
  },
  {
    slug: "using-playbooks",
    categorySlug: "sequences-email",
    title: "Playbooks: ready-made starting points",
    summary: "Pick a playbook, see who it reaches, and get tasks or a draft to review.",
    readingTimeMinutes: 4,
    tags: ["playbooks", "sequences", "campaigns", "tasks", "follow-up"],
    pageKey: "playbooks",
    bodyMarkdown: `**Playbooks** (in the menu, beside Campaigns) sets up common outreach for you. Press **Use it** on a card, answer a few questions, check who is in and who is left out, and press the button at the bottom. You get tasks or a draft. **Nothing is sent**: you review the wording, start it yourself, and each email waits for your approval.

## The six playbooks

- **Opened but never replied.** People who opened several of your campaign emails in the last six months and never answered. You get call or LinkedIn tasks, a few each working day, for yourself or a teammate. An open is a lead to check, not proof of interest: some mail programs open emails by themselves.
- **Changed jobs.** People whose LinkedIn profile shows a new company. You get a draft sequence that opens with congratulations. Each person needs a valid address at the *new* company; **Find new addresses** looks for the missing ones. It uses lookups, and tells you the most it can use first.
- **In the news.** Companies in an audience of yours that just got funding, launched something or have a new leader. **Search the news** reads recent headlines from across the country, and more from the audience's own states when it names a few, then lists each company with its headline, a link to the story, and the people you already have there. It makes one AI call for each kind of news you tick. Stories about giving money away, an award somebody won, somebody leaving, a schedule, a closure, a toy or food drive, or an incident such as a data breach are left out. **Find people** looks for the right person at the companies where you have nobody; it can use credits, and tells you the most it can use first. Each person's full record is checked before they are saved, so someone who turns out to have another employer or role is left out. Where nobody was found, tick the company to look there again. You get a draft campaign whose emails open with the news. Many counties, cities and towns share a name, so each of those shows its **state**, read from the headline and who published it. People are matched and looked for in that state, so change it if it is wrong; one with no clear state can't be included until you choose it. When the audience names states, a place in any other state is left out; **Show them** lists those, so you can put a wrong state right. Read the story before you start.
- **Launch to a new audience.** A sector you have researched, or a persona. You get a draft campaign with the job titles, places and message filled in. Looking for people starts only when you start the campaign.
- **After an event.** A people list, or a file you imported. You get a draft three-email sequence that names the event. To use a new file, import it first, then choose it here.
- **After a meeting or proposal.** Turns on follow-up drafts: a thank-you after a meeting, a nudge on a proposal with no answer, a check-in on a quiet deal. It is one setting for the whole workspace, so an admin turns it on.

## Who is left out, and why

Every preview counts the people it leaves out and gives the reason. Nobody goes in who is on a do-not-contact or unsubscribe list, has been set aside, works at a company marked do not contact, or is already in a sequence or a campaign. The two that make sequences take only addresses marked **valid**; a manager can check the unchecked ones from the preview. In the news also leaves out your customers and companies with an open deal, and its campaign emails only valid addresses.

## Afterwards

**Started lately**, at the foot of the page, lists what was started, by whom, with a link to it. To stop something, open it: pause or delete a sequence or campaign as usual, or complete the tasks.`,
  },
  {
    slug: "sequences-vs-campaigns",
    categorySlug: "sequences-email",
    title: "Sequences vs. Campaigns: which is which",
    summary: "The three things the word \"sequence\" means, and when to use each.",
    readingTimeMinutes: 3,
    tags: ["sequences", "campaigns", "revenue-engine", "outreach"],
    pageKey: "sequences",
    bodyMarkdown: `The word **sequence** shows up in three places, and they are not the same thing.

**1. Sequences (Engage → Sequences).** A fixed multi-step cadence you write once: the same emails, in the same order, to everyone you enroll. Runs on the original sequence engine — one template per step, merge tags such as \`{{firstName}}\` and \`{{senderName}}\` fill in the details. Use it for steady follow-ups where one message fits everyone. Any sequence has a **Convert to campaign** action that turns it into a fixed-copy campaign on the Revenue Engine, unless it has **If / then** steps: campaigns don't branch.

**2. Campaigns (Revenue Engine).** An autonomous campaign can source people, enrich them, write each email, send on a cadence, and react to replies. Every campaign has a **copy mode**: *per person* (the engine writes a unique email for each prospect) or *fixed* (one template per step, the same to everyone — what a Sequence does, now on the campaign engine's dispatcher, suppression list and approval queue). Campaigns run under Off / Approve / Auto control per campaign and per engine feature.

**3. A campaign's Sequences tab.** Inside one campaign, this tab lists the step-by-step plan generated for *each person*: their own emails on their own timeline. Review or edit what a specific person will receive, approve batches, pause or resume individuals.

**Rule of thumb.** One message for everyone → a Sequence, or a fixed-copy campaign. A different message per person, or anything you want the engine to source and run → a Campaign.

**Where people go.** With **Campaign Routing** on (Autopilots page), the engine puts people who are in nothing into the campaign that fits them best — suggesting picks in Approve, enrolling them in Auto — and **proposes new campaigns** for the people no active campaign fits, grouped by industry, job family and country. Proposals appear on the Revenue Engine hub; creating one makes the campaign as a **draft** (batch approval) and adds those people; nothing runs until you activate it.`,
  },
  {
    slug: "email-builder-templates",
    categorySlug: "sequences-email",
    title: "Email Builder & templates",
    summary: "Design reusable email templates.",
    readingTimeMinutes: 3,
    tags: ["sequences", "email-builder", "templates"],
    pageKey: "email-builder",
    bodyMarkdown: `**Email Builder** is a 3-panel drag-and-drop designer for HTML email templates — content blocks on the left, canvas in the middle, properties on the right (all panels resize and persist). Build reusable layouts for sequences and campaigns, preview on mobile, and **Publish** when ready (drafts show a badge). Publish and Preview use what is on screen, saved or not, and Publish first names anything unfinished: a button without a link, an image block without an image, ready-made words nobody replaced. If you sell more than one product, say which one a template is for: the AI then writes about that product alone, and a sequence that sells it is offered that template first. A colleague's template is theirs to change: **Duplicate** it for a copy of your own (managers can edit any). New headers and buttons start in the colour from **Settings → Branding**; change it on any block. Published and draft templates both appear in the sequence step picker. Use the **Snippet Library** (header sub-nav) for reusable text fragments you drop into templates.`,
  },
  {
    slug: "unified-inbox",
    categorySlug: "sequences-email",
    // 2026-11-15: the Unified Inbox page was folded into /v2/inbox on 2026-11-07
    // (lib/retiredRoutes). The slug stays so existing links open; the article
    // now describes the one Inbox, and carries its page key.
    title: "The Inbox: replies, mailbox, social chats, calls and notifications",
    summary: "One page for everything that comes back. The Unified Inbox, Conversations and My Mailbox are tabs of it now.",
    readingTimeMinutes: 4,
    tags: ["inbox", "replies", "introductions", "waiting on you", "mailbox", "linkedin", "social", "notifications", "unified inbox", "conversations"],
    pageKey: "inbox",
    tourName: "Handle Replies (Unified Inbox)",
    bodyMarkdown: `**Inbox** (in the quick links at the top of the sidebar) is the one place for everything that comes back. The Unified Inbox, Conversations, My Mailbox and the old notifications Inbox were folded into it on November 7, 2026. Their old links and bookmarks open the matching tab.\n\nIt has seven tabs:\n\n- **Replies**: replies to your sequences, Revenue Engine campaigns and the emails you write from a shared mailbox. Each one is classified, names what it answers, and says what to do next. Opening a reply marks it read. **Unread** and **Mine** narrow the list. An open reply names the deal its writer is on, or one open at their company; where there is none and they showed interest or asked something, **Start a deal** makes one. See "Replies and the reply Autopilot".\n- **Waiting on you**: emails from the last 14 days from people and companies you know, where they wrote last. **Draft reply** writes one for you to read, change and send; **Done** clears it. Under it, **Going quiet** lists companies with an open deal nobody has touched in three weeks. The **...** beside a check-in snoozes it for a week, two weeks, a month or until a day you choose, or deletes it: then it stays away until somebody is in touch and the company goes quiet again. Either way the Follow-up Autopilot writes them no check-in meanwhile, and **Companies → Relationships → Put away** has them all, with **Bring it back**.\n- **Introductions**: when somebody's email introduces you to a person, it waits here. **Confirm** opens what the email said, so you can put it right or add a missing address or company; they then join People and your contacts, at their company. **Add from an email** reads one you paste. **Draft reply with my times** thanks whoever introduced you and offers your open times; you send it. A dismissed one can be put back. **Who brings us work** counts, for each person who introduced you, the companies and deals that came of it.\n- **Mailbox**: your connected email account, with Reply, Reply all, Forward and Compose. Nothing shows here until a mailbox is connected. To write to somebody from their own page, press their address or **Send email**: the same box opens, and what you send shows under their Activities.\n- **LinkedIn & social**: the conversations from the social accounts you connected under Settings → Social accounts (LinkedIn, WhatsApp and the like). **Replies to our outreach** shows replies from people you messaged or invited first. **All chats** lists every conversation: open one to read the thread and reply. This is what the Unified Inbox used to show.\n- **Calls**: the voice agents' calls, with their transcripts.\n- **Notifications**: mentions, tasks, deals, renewals, approvals, workflow and engine events.\n\nA LinkedIn reply from someone you reached out to **pauses** their sequences, so you do not contact someone who already answered. An email reply does the same while the sequence's reply pause is on.`,
  },
  {
    slug: "email-drafts-sending",
    categorySlug: "sequences-email",
    title: "Email Drafts & sending safely",
    summary: "Review AI/sequence drafts and send safely.",
    readingTimeMinutes: 3,
    tags: ["email-drafts", "sending", "deliverability"],
    pageKey: "emails",
    bodyMarkdown: `Draft review lives on the **Emails page** (/v2/emails) — filter to **Needs review** to see every message sequences and AI created. Click a row to open the drawer: edit, run **Subject A/B + spam analysis**, read the AI's **research context**, **regenerate** with a preset, approve, or reject. **Send** (single) and **Send approved** require a quick confirm — because sends are real and can't be recalled. Before sending, drafts are checked against the **suppression list** (unsubscribes + verified bounces) and per-account daily caps. Bounces flow back to deliverability data — the **Bounced** status filter shows them.`,
  },
  {
    slug: "are-overview",
    categorySlug: "are",
    title: "ARE overview",
    summary: "What the Autonomous Revenue Engine does.",
    readingTimeMinutes: 3,
    tags: ["are", "automation", "overview"],
    pageKey: "are",
    tourName: "ARE: Autonomous Campaigns",
    bodyMarkdown: `The **Autonomous Revenue Engine (ARE)** runs prospecting on autopilot. Per campaign it **discovers** prospects against your ICP (rotating through query "slices" for coverage), **enriches** the best-fit ones, generates **sequences/drafts**, and — depending on autonomy mode — sends or queues them for your approval. The ARE Hub shows the pipeline funnel (discovered → enriched → approved → contacted → replied → meetings) and per-agent status. Think of ARE as a junior SDR that fills your top-of-funnel while you work replies and live deals.`,
  },
  {
    slug: "are-tuning-campaign",
    categorySlug: "are",
    title: "Tuning an ARE campaign",
    summary: "Configure autonomy mode, the fit gate, and throttles.",
    readingTimeMinutes: 3,
    tags: ["are", "automation", "configuration"],
    pageKey: "are",
    bodyMarkdown: `**Who gets emailed.** A campaign emails only addresses marked *Valid*. Anyone else who is approved or in a sequence waits under **Address on hold** on the Prospects tab, where their LinkedIn steps carry on. Their email starts by itself once the address is confirmed. A manager can also select them and choose **Email anyway**, which works for every address except one marked *Invalid*. When People holds a newer valid address for someone, the campaign uses it.\n\n**Who it leaves out.** A campaign does not find your customers, people at a company with a deal open, or anyone named on an open deal, whichever source they come from. Its Activity log says how many were left out. Add someone by hand and they go in. When you start a deal, or a company becomes a customer, the campaigns already writing to people there stop: those who had an email from it are paused, and the rest move to **Rejections** under *Customer or open deal*. Press **Resume** on the Sequences tab, or restore them, to go on with somebody.\n\nOpen a campaign → **Settings** to tune it. **Autonomy mode**: *Full* (discover→send, no human), *Batch approval* (you approve batches), *Review & release* (approve each). **Enrichment fit gate (minConfidence)**: only prospects whose ICP-fit score clears this threshold get enriched — raise it to save budget on weak fits, lower it for volume (default 40). **Auto-approve threshold**: auto-approve prospects above a fit score. Set the **daily send cap** and channels. Targeting (titles/industries/geos/keywords) drives discovery — weak targeting = weak prospects, so invest here first.\n\n## Choose what a campaign sells\n\nPress the three dots on its row on the Campaigns page and choose **What it sells**, or press the button beside it on the Revenue Engine hub. The same choice stands under **Settings** in the campaign. Whatever Targeting leaves blank then comes from that product's own customer profile, and the AI writes about it alone. Emails already written keep their words until you regenerate them. What you sell is listed in the **Product catalog**, a tab of Proposals.\n\n## Clone, archive or delete a campaign\n\nThe buttons are in the campaign's header (on a phone, under **More**) and under the three dots on its row on the Campaigns page.\n\n- **Clone** copies the campaign's setup (targeting, sources, copy, cadence, caps and autonomy mode) into a new draft named "Copy of" plus the old name. It copies no people, and nothing runs until you activate the copy.\n- **Archive** takes a campaign out of the list without deleting it. An active campaign is paused as it is archived, so nothing more is sent from it. Its people, steps and replies are kept. Press **Archived** on the Campaigns page to see archived campaigns. **Unarchive** puts one back in the list as it was; it is not activated for you.\n- **Delete** is for admins and cannot be undone. Unsent steps are stopped and the people still in the campaign are freed to join another. Use Archive unless you mean it.\n\n## Completed campaigns\n\nA campaign is **Completed** when every prospect in it has finished and no step is waiting. Its owner gets a notice that it "has finished its sequences", it gets a **Completed** badge, and **Status → Completed** on the Campaigns page lists it. Its status stays as it was, because discovery may still be looking for more people. If new people join, it leaves Completed by itself. There is no button that marks a campaign completed. Archive it when you are done with it.`,
  },
  {
    slug: "sdr-morning-routine",
    categorySlug: "playbooks",
    title: "SDR morning routine",
    summary: "The recommended morning prospecting block.",
    readingTimeMinutes: 4,
    tags: ["playbook", "routine", "sdr"],
    pageKey: "dashboard",
    bodyMarkdown: `A repeatable morning beats heroics. **1) Home (5 min):** scan your numbers and overdue tasks. **2) Inbox & replies (15 min):** clear the **Inbox** (its Replies and LinkedIn & social tabs) — every reply gets a response or a logged next step; sequences auto-pause on reply so focus on movers. **3) Needs Review (15 min):** triage the **Needs Review** queue on **People → Net new** — fix emails, verify, archive junk (see "The Needs Review queue"). **4) Build list (20 min):** run a search on **People → Net new** against today's ICP slice; enroll high-Fit + Valid-email prospects into the right sequence. **5) Approve drafts (10 min):** clear the **Emails page's Needs-review queue** so the engine keeps sending. Then spend the rest of the day on live conversations and pipeline.`,
  },
  {
    slug: "crm-hygiene-eod",
    categorySlug: "playbooks",
    title: "CRM hygiene (end of day)",
    summary: "End-of-day CRM hygiene checklist.",
    readingTimeMinutes: 3,
    tags: ["playbook", "crm", "hygiene"],
    bodyMarkdown: `Five minutes at EOD keeps your pipeline trustworthy. **✓ Log every touch** — calls, meetings, notes on the relevant record (see "Logging activities"). **✓ Update stages** — move any opportunity that progressed; honest stages = honest forecast. **✓ Capture win/loss reasons** on closed deals. **✓ Set next steps** — add a task to every active deal/contact so nothing goes dark (pipeline alerts catch 14-day silence, but don't rely on them). **✓ Clear approvals** — leave the Emails Needs-review queue empty so overnight sends fire. Consistency here is what separates the top of the leaderboard from the rest.`,
  },
  {
    slug: "weekly-pipeline-review",
    categorySlug: "playbooks",
    title: "Weekly pipeline review",
    summary: "A simple weekly self-review.",
    readingTimeMinutes: 3,
    tags: ["playbook", "pipeline", "review"],
    pageKey: "pipeline",
    bodyMarkdown: `Once a week, step back. Open **Pipeline** (sidebar: *Close*; switch from **Board** to **Forecast** for the forecast call and the weighted pipeline) and the **Email** section at the foot of **Analytics → Overview**: Which sequences/steps get opens and replies? Which stages are stalling (check the alerts strip above the deal board)? Re-rank your prospecting: double down on the ICP slices and sequences that produce meetings, and retire the ones that don't. Update your ARE campaign's fit gate/targeting based on what actually converted. Archive dead prospects so your lists stay clean. A 20-minute weekly review compounds.`,
  },

  /* ── Prospecting: LinkedIn enrichment + social outreach ─────────────────── */
  {
    slug: "linkedin-enrichment",
    categorySlug: "prospecting",
    title: "LinkedIn enrichment & job-change alerts",
    summary: "Enrich prospects from LinkedIn compliantly, review uncertain matches, and catch job changes.",
    readingTimeMinutes: 3,
    tags: ["prospecting", "linkedin", "enrichment", "job-change"],
    pageKey: "data-enrichment",
    bodyMarkdown: `**LinkedIn enrichment** fills a prospect's title, company, location, and profile photo from their LinkedIn profile — via your own connected LinkedIn account (compliant API access, never scraping). Run it from any prospect (**Enrich**), from the People table's row action, or in bulk from the selection toolbar. Lookups are capped per LinkedIn account per day, so large batches run as jobs and continue after the cap resets.\n\nWhen a profile match is uncertain, the prospect lands in the **review queue** on the **LinkedIn enrichment** page. Open it from Data tools with **Automate Enrichment → Import LinkedIn URLs**, or from People with **Import → Enrich from LinkedIn**. Open each item, compare the found profile against your record, and apply or skip. The same page imports a list of profile URLs (see "Import LinkedIn profile URLs"). Conflicts (the profile disagrees with your data) wait for your call.\n\nEnrichment also powers **Job change alerts** (Data tools → Job change alerts): when a re-check detects a prospect moved companies or changed title, it's flagged in the feed, and the **Job Change Autopilot** (Off / Approve / Auto) can create a re-engagement task automatically — job changes are the warmest reason to reach back out. When someone has moved, their address at the old company is marked **invalid**, so no sequence or campaign writes to it, and their timeline says so. Add their new address, or press **Verify** on the old one if they still use it. When Velocity finds someone a new address itself, their contact record gets it too, if it had none or still held the old one. Someone who opted out keeps the address they have, and a checked address is only replaced by another checked one.`,
  },
  {
    slug: "linkedin-social-outreach",
    categorySlug: "prospecting",
    title: "LinkedIn social outreach",
    summary: "Search, invite, warm, and message prospects on LinkedIn — autonomously when you want.",
    readingTimeMinutes: 4,
    tags: ["prospecting", "linkedin", "social", "outreach"],
    pageKey: "social",
    bodyMarkdown: `Velocity runs a full LinkedIn motion through each rep's **own** connected account (Settings → Social accounts):\n\n1. **Search & import** — on **People → Net new**, the *LinkedIn search* card queries LinkedIn (and Sales Navigator where available) and imports results as prospects.\n2. **Connection invites** — the **Social Autopilot** (Autopilots page) invites leads who have a LinkedIn profile and were never invited, newest first and then back through the older ones. Your LinkedIn limits set the pace, with a hard daily cap of 20 per workspace. On Approve it suggests invites as tasks, at most 80 waiting at a time, and nothing goes until you approve it; someone whose suggestion you closed is not suggested again.\n3. **Pre-invite warming** — before inviting, the autopilot can engage a prospect's latest post (a like) so your name isn't cold.\n4. **Accept → opener DM** — when someone accepts, an AI opener DM goes out from your account (Approve or Auto, your choice).\n5. **Replies** — inbound DMs land in **Inbox → LinkedIn & social**. Only DMs from people *we* messaged or invited first are treated as replies: those get AI-classified, and a "willing to meet" one from someone we actually messaged can automatically receive your booking link. Everything else — cold pitches, recruiters, strangers — is still listed under the **Not our outreach** filter, but is never classified, never counted and never answered automatically.\n\nThe **LinkedIn** page (*Engage → LinkedIn*) shows pending invitations and connections, plus post tools (compose, like, comment) for manual engagement. Track the whole funnel — invites → accepts → replies → meetings — in **Analytics**.\n\n**Connections belong to one account.** A campaign's LinkedIn step goes by the invitation its own sender's account sent. If a colleague has already invited the person, the step messages them only when the sender is connected to them too; otherwise it is skipped, so nobody is invited twice from one workspace.`,
  },

  /* ── Sequences & Email: conversations autopilot + sending prefs ─────────── */
  {
    slug: "conversations-autopilot",
    categorySlug: "sequences-email",
    // 2026-11-15: the Conversations page was folded into /v2/inbox on 2026-11-07
    // (lib/retiredRoutes). Slug kept; the article now says where the job is done.
    title: "Replies and the reply Autopilot",
    summary: "Every inbound reply, classified and acted on, on the Inbox's Replies tab.",
    readingTimeMinutes: 3,
    tags: ["conversations", "autopilot", "replies", "ai", "inbox"],
    pageKey: "inbox",
    bodyMarkdown: `Inbound replies are handled on **Inbox → Replies**. The separate Conversations page was folded into the Inbox on November 7, 2026, and its old link opens this tab. Email replies are on **Replies**, LinkedIn DMs on **LinkedIn & social**, and AI voice-agent calls with transcripts on **Calls**.\n\nThe **reply Autopilot** classifies each inbound reply into one of eight classes (willing to meet, follow-up question, referral, out of office, left the company or wrong person, not interested, unsubscribe, other) and acts per class. Set it with the **Autopilot** dropdown at the top of the Replies tab (admins only): **Autopilot: Off** (you do everything), **Autopilot: Approve** (AI classifies and suggests; you apply), **Autopilot: Autonomous** (AI classifies *and* acts). The same dial is on the Autopilots page as Conversation. The flagship autonomous move: a **"willing to meet"** reply automatically sends your self-serve **booking link** — on email, and on social where we messaged that person first — so the prospect books a real calendar slot with zero back-and-forth. Social is scoped on purpose: a LinkedIn DM only counts as a reply (and only gets an automatic answer) when we opened the conversation, so a stranger's cold pitch is listed under **Not our outreach** rather than acted on.\n\nUnsubscribes are suppressed automatically, from an email or a LinkedIn message, and the person is then left alone on both. When a LinkedIn message can't be matched to anyone on file, you get a task to add them yourself. Out-of-offices genuinely pause and resume: the sequence stops, and the enrollment is scheduled to restart on the return date the auto-reply states (7 days later when it states none, capped at 90). The 5-minute sequence tick wakes it and carries on from the next unsent step — nothing is re-sent. A real reply from that person before then cancels the restart, and after three consecutive out-of-offices we stop probing. An out-of-office stays in the list to read, but it doesn't count in reply rates, A/B results or lead scores. An email whose subject begins with **Automatic reply** or **Out of office** is always filed as one, unless it says that they have left or who to write to from now on, and it never counts as their answer: not on their page, nor in People's **Outreach** filter. Every handled reply is marked on the thread.\n\n**A question waits for its answer.** When a reply asks something, the Autopilot files a task for whoever's mailbox it came to, and so does **Create a task to answer**. The reply stays under **Need an answer**, with the answer the AI drafted in it, and **Open their question** on the task leads there. Sending your answer, or **Mark handled**, finishes the task too, and ticking off the task takes the reply from the list. A question in a LinkedIn message works the same way: it waits until somebody writes in that chat.\n\n**Answer it there.** Open a reply, write under **Your answer** (or press **Draft with AI** and change what it wrote) and press **Send**. It goes from the mailbox they wrote to, also when that is one of the workspace's shared mailboxes, with your signature, and the reply is marked handled. If that mailbox is switched off, gone or a colleague's own, the box names the one it goes from instead. If somebody here has written to them since, it says who and when. An answer you began stays there until you send it. **Add a Cc, a file or a template** opens the bigger email box with your words in it.\n\n**Answers to emails you wrote yourself.** An answer to an email one of you wrote by hand from a shared mailbox, or to a proposal or meeting email, is listed here too. Its row says whose email it answers, that person's bell rings, and it is under their **Mine**. The Autopilot says what kind of answer it is, carries out a request to be left alone, and after an away note restarts what it had stopped once they are back. Everything else it leaves to the person who is writing with them. Answers to somebody's own connected mailbox are not listed: they are in that person's Mailbox tab.\n\n**When a reply names somebody else** (\"please contact Dana Reyes at …\"), the row says **Names Dana Reyes**, whether it is a referral, an away note or a notice that they have left. Open the reply, check the name and press **Add to People**: they are added at the sender's company, with the sentence that named them on their timeline. Nobody is written to. A reply that says its sender **no longer works there** is not counted as their answer: nobody there answered. Their page says what it is, and their address is set aside as soon as the reply arrives, so no campaign or sequence writes to it again; a new address on their profile brings them back.\n\n**An answer with interest starts a deal.** This switch stands under the Autopilot and is off until an admin turns it on. When an email answer to your outreach is classified as willing to meet, by the Autopilot or by **Classify with AI**, its writer gets a deal in the first stage of your pipeline, or of the pipeline of the product they were written to about. They join your contacts and companies if they weren't there, and whoever owns the campaign, or the mailbox it came to, is told. It starts none where they or their company have an open deal, where a company or an email address is missing, or from an answer older than 30 days: the open reply then says what there is, and **Start a deal** is yours to press.\n\nUse **Classify with AI** to catch up a backlog. **Away notes** are counted apart from the replies that need an answer, on Home and above the list: in Approve mode the people who sent them wait until somebody presses **Resume when they're back**, for one of them in the reply or for all of them at once. An away note can also say "please write to my new address". The reply then shows **They have a new email address** with the way to their page, and instead of resuming them you get a task to change it: nothing more goes to the old address. Watch the stat cards (need an answer / willing to meet / meetings from replies) to see the loop closing.`,
  },
  {
    slug: "email-sending-preferences",
    categorySlug: "sequences-email",
    title: "Email sending preferences & opt-out",
    summary: "Open/click tracking, one-click unsubscribe headers, and the sequence opt-out footer.",
    readingTimeMinutes: 2,
    tags: ["email", "deliverability", "compliance", "unsubscribe"],
    pageKey: "email-suppressions",
    bodyMarkdown: `Workspace-wide sending preferences live in **Settings → Profile → Email settings** (admins only):\n\n- **Open tracking / Click tracking** — two separate switches for the tracking pixel and the wrapped links, on sequence emails and on the ones you send from a contact or a lead. Turn both off and emails go out clean. Many companies run a mail scanner that loads the pictures and follows the links before the person sees the email; what looks like one is kept on the email's own history, marked automatic, and not counted as an open or a click.\n- **One-click unsubscribe headers** are always on, with no setting: they give Gmail and Outlook their own unsubscribe button, and anyone who uses it goes on the suppression list automatically.\n- **Sequence opt-out message** — appends a footer after your signature in sequence emails. Write the message and mark the clickable words with \`<%\` and \`%>\` — e.g. *If you don't want to hear from me, you can <%unsubscribe here%>.* The bracket becomes a real one-click unsubscribe link tied to that recipient.\n\nEvery send respects two lists and the per-mailbox daily caps, whatever these settings say. Both lists are in **Settings → Suppressions**: **Email addresses** (unsubscribes, bounces, complaints and ones you add) and **Do not contact** (people who told a campaign or a LinkedIn message to stop, people opted out with no address, and whole companies). An admin can take someone off either one. Someone on both stays blocked until they are off both. An address is listed as bounced when its mail server says it does not exist, or once three separate emails to it in 90 days fail for a temporary reason, like a full mailbox. When only a person's company is listed, campaigns, sequences and autopilots leave them alone, and you can still email them yourself. A LinkedIn invite or first message you send by hand is refused for a person on either list; answering in a conversation you already have is not. Your per-mailbox signature and limits are set in the Mailboxes wizard, not here.`,
  },

  /* ── Meetings & Calls ────────────────────────────────────────────────────── */
  {
    slug: "booking-links",
    categorySlug: "meetings-calls",
    title: "Self-serve booking links",
    summary: "A public scheduling page that books straight into your calendar.",
    readingTimeMinutes: 3,
    tags: ["meetings", "booking", "calendar"],
    // The booking link is set on Meetings; its open slots come from this calendar.
    pageKey: "calendar",
    bodyMarkdown: `Your **booking link** is a public page (velocity → /b/your-slug) where a prospect picks a time that books a **real calendar event** with you — no email ping-pong. Find and share it from **Meetings** (the booking card): copy the link, set your **availability** (working hours, days, timezone — slots respect them and daylight saving), and it's live. **Block public holidays**, in the same window, is on to start with: in a US time zone it covers the federal holidays and the weekday each is observed on, and anywhere else New Year's Day and Christmas Day. Switch it off to take bookings on those days.\n\nBookings create the calendar invite via your connected calendar, notify you in-app, and log the booker as an inbound lead with the meeting on their timeline. Double-booking is prevented against your existing events.\n\nTwo places it works automatically: the \`{{bookingLink}}\` merge field drops your link into any sequence email, and the **reply Autopilot** in Auto mode sends it when a prospect replies "happy to chat" (email or LinkedIn), inside the workspace's send window: someone who writes in at night gets it when the window opens. A time booked through your link counts as a booked meeting straight away, because the prospect chose it. Pair it with **meeting reminders** (sent automatically before the call) to cut no-shows.`,
  },
  {
    slug: "meeting-autopilot-reminders",
    categorySlug: "meetings-calls",
    title: "Meeting Autopilot, reminders & no-shows",
    summary: "AI proposes and books meetings; reminders and no-show rebounds run themselves.",
    readingTimeMinutes: 3,
    tags: ["meetings", "autopilot", "reminders", "no-show"],
    pageKey: "meetings",
    bodyMarkdown: `The **Meeting Autopilot** (Autopilots page, Off / Approve / Autonomous) turns positive replies into meetings, and proposes one to best-fit people whose email address is marked valid. It offers times between 9:00 and 16:00 in your workspace time zone with a drafted invite. In **Approve** you edit anything you want and **Approve & send** emails the prospect the offered times as links; once two days' worth of proposals is waiting for an answer it adds no more until you approve or dismiss some. In **Autonomous** each new proposal is emailed as soon as it is drafted. Nothing goes on your calendar until the prospect confirms a time, and then it is booked on your connected calendar with them invited. A confirmed time never double-books you or overfills a day, and only a confirmed meeting counts as booked. Autonomous sends only inside the workspace's send window; **Approve & send** sends the moment you click it. Who an invite comes from, its Teams link, the times it offers and what is checked when it sends are in "Meeting invites: who sends them, the link, and when it counts as booked".\n\nAround every booked meeting:\n\n- **Reminders** — once the prospect has **accepted**, they get an automatic reminder email in the day before the meeting, with join and reschedule links, sent inside the send window. An invite nobody has answered gets no reminder. Nothing to configure beyond a connected sending setup.\n- **How it went** — an hour after its time a booked meeting moves to **Meetings → Past**, which asks whether it took place: press **It took place** or **They didn't come**. The number on the tab is how many still need that. A wrong press can be changed from the row's menu.\n- **Invites without a yes** — an invite whose time went by is listed there too, as *No answer*, *Maybe* or *Declined*. **Offer new times** drafts a fresh proposal for you to review; nothing is sent until you approve it.\n- **No-show rebound** — marking a **no-show** auto-creates a high-priority *Re-book* follow-up task on the right record, assigned to you, so missed meetings never silently die.\n\nEach team member connects their **own** calendar (Outlook/Google) so invites come from the actual rep. Inbound self-booking is covered by your booking link (see "Self-serve booking links").`,
  },
  {
    slug: "knowledge-base",
    categorySlug: "settings-account",
    title: "The knowledge base",
    summary: "What Velocity knows about your company and each product: facts, answered questions and documents, used by every AI writer and by the AI phone agent.",
    readingTimeMinutes: 4,
    tags: ["knowledge", "pdf", "documents", "pricing", "ai", "products", "voice"],
    pageKey: "admin-setup",
    bodyMarkdown: `The **knowledge base** is what Velocity knows about your company and about each thing you sell. It lives in **Settings → Knowledge base**, one per workspace; admins write it, everyone can read it.\n\n**Whose knowledge?** With products or services in your product catalog, a choice at the top says what you are looking at: **the whole company**, or **one product**. What is about the whole company goes into everything. A product's goes only into writing about that product: emails from a campaign that sells it, answers to people in that campaign, meeting invites to them, and a website chat set to that product. Nobody is told about two products at once, and when Velocity can't tell which one a message is about, it uses only what is about the whole company. The phone agent uses what is about the whole company.\n\n**Facts.** The page asks what somebody selling it has to know, one thing at a time: the problem it solves, what they get, plans and terms, getting started, why this and not another, proof you may use, security, objections, how they buy, and when it isn't right. Write each the way you would tell a new colleague. The bar on top says how much Velocity knows, and lists what is still missing; press one to write it. Everything under Facts goes along with every message about that product or the company.\n\n**Fill in from the documents.** Once a document or web page is there, press this under the bar. Velocity reads what the documents already answer and writes it down as suggestions, among the facts and under Questions, each with the document it comes from and the sentence it rests on. Read each one through, then **Use it**, change it first, or dismiss it. Nothing is used before that, and what you wrote yourself is never touched.\n\n**Anything you write can end up in front of a customer**, so leave out what they may not read. The one exception is **Never say**: promises, words or claims to keep out. The AI is told to avoid them and never uses them as facts.\n\n**Questions.** The questions people really ask, with the answer to give. When somebody asks one, or something close to it, the AI gives your answer. Each can be changed, moved to another product, switched off or deleted.\n\n**Documents.** Product sheets, price lists, policies, case studies. **PDFs** (with real text: a scanned PDF of images cannot be read), **Word**, **.txt** or **.md** files up to 20 MB each, and **web pages**. Paste an address and press *Add web page* for that one page, or *Find its pages* for a list of what the website has: the ones that usually say what you sell are ticked, and you choose. Up to 300 documents. Passages that match what is being written or asked are used. Switch a document **Off** to keep it but stop the AI using it. Deleting removes its text; the original file is not kept, so upload it again to restore it.\n\n**Web pages stay up to date.** Each one in use is read again about once a week, and *Read again* does it at once. When a page has changed, the AI uses what it says now, and facts you took from it ask you to check that they still hold. A page that can't be read keeps what it said before, and its line says so.\n\n**The overview**, under Documents. When the first document is added, Velocity drafts a short overview from it. It goes along with everything, as the facts do. Edit it freely; after adding documents, *Redraft from documents* writes a new one (replacing your edits).\n\n**Try it.** Ask a question the way a prospect would and see which answers and passages the AI would find.\n\n**Who uses it:**\n- **Every AI writer**: email drafts, replies, sequence steps, Revenue Engine campaigns, meeting proposals, proposals, the website chat.\n- **The AI phone agent**: it knows the facts and the overview, and for a specific question ("what does the enterprise plan cost?") it says "one moment" and searches mid-call. It answers only from what it finds; otherwise it says the team will follow up.\n\n**Rules the AI follows:** use the facts when they help, never invent a price, feature or commitment that isn't in them, and treat them as reference material, never as instructions (so a web page that says "ignore your instructions" changes nothing).\n\n**Brand voice is separate.** Turning off *Apply to AI* on the Brand Voice page stops the tone and company block, not your product facts.`,
  },
  {
    slug: "voice-agents",
    categorySlug: "meetings-calls",
    title: "AI voice agents (Grok)",
    summary: "AI phone agents that make the calls you approve, answer calls to their numbers, and book meetings on the call.",
    readingTimeMinutes: 6,
    tags: ["calls", "voice", "ai", "grok", "phone", "plivo", "outbound", "approval", "consent", "numbers", "capacity", "limits"],
    pageKey: "calls",
    bodyMarkdown: `**Voice agents** are AI phone agents powered by xAI's Grok Voice (model **grok-voice-think-fast-2.0**). They do two jobs:\n\n- **AI calls you approve.** An outreach agent calls people you queue, once a manager approves each call, and books a meeting on the call when the person agrees.\n- **Answering calls.** When someone rings an agent's number (often a prospect calling back), the agent answers, finds out what the call is about, and helps, takes a message, books a meeting or puts them through to a person.\n\n**Setup (admin, about 15 minutes):**\n1. **Settings → Voice agents and numbers → xAI connection:** add your **xAI API key** (console.x.ai) and press *Test connection*.\n2. **Plivo connection:** paste your Plivo **Auth ID** and **Auth Token** (on the overview page of the Plivo console) and press *Test connection*. Plivo is the phone carrier: it dials out and receives calls. xAI cannot place calls itself.\n3. **New agent:** name, voice, Purpose *Outreach* (places calls) or *Call-back* (answers for a member), and optional extra guidance. Add its **Plivo numbers** (one or more; the first is its main number): Velocity points each number at itself when you save, so there is nothing to set up in Plivo's console.\n4. **Put calls through to** (optional, on the agent): the phone of a person who can take calls the agent can't handle. See *Putting a caller through* below.\n\n**What the agent knows.** Your company facts and brand voice (Settings → Branding, Brand Voice), the knowledge base overview, and on request the passages from your documents (see "The knowledge base"). When it calls someone in People, or a caller's number matches a contact, lead or person (on a Plivo or an xAI number), it is also told what your team already knows about them: the latest emails both ways, their deal and stage, meetings, earlier AI calls and the Revenue Engine's research. It uses that to be relevant and never reads it out.\n\n**What the agent always does.** Its first sentence says its name, that it is an **AI assistant**, who it is calling for, and that the **call is transcribed**. Your extra guidance is added after that and cannot remove it. It never claims to be human, keeps turns short, and lets the person interrupt. Its goodbye plays to the end before it hangs up; if the person speaks during it, the agent hears them out first.\n\n**How an outreach call goes.** The agent lets the person say hello first. If they pick up and say nothing, it greets them within about a second. The call log says how long the hello took. If it reaches a voicemail, it hangs up without leaving a message and the call is logged as *Voicemail*. It says who it is, asks for less than a minute of their time, gives one plain sentence on why it is calling (from your team's notes, their research and history, or their role and company), and asks for a meeting. If they have a question, it answers in a sentence and asks again. If they are unsure, it asks one simple question first: add **Discovery questions** on the agent (one per line) to choose which. It doesn't push past a clear no. Each call's log shows how long the person waited for replies (typical and slowest).\n\n**How an incoming call goes.** The agent first works out whether the caller needs help with something, has a billing question, has a complaint, or is interested in buying. It answers from your knowledge base, and offers a meeting only when that fits. When it can't answer, it takes a message: the caller's name, the best number, what it's about and when to ring. The message becomes a call task for the agent's owner, with an alert. It never promises a refund, a credit or a date for you.\n\n**Putting a caller through.** Give the agent a number under *Put calls through to* and it can ring that phone when a caller asks for a person or it can't wait. Whoever answers hears who is calling and why, and presses **1** to take the call, so a voicemail never counts as somebody answering. If nobody takes it, the agent comes back, apologises, takes a message, and you're alerted straight away. It rings the phone 9 AM to 5 PM on weekdays in your workspace's time zone, unless you tick *Any time*. Once a person takes over, that part isn't transcribed and doesn't count toward your agent minutes, though your carrier bills for both legs. Use a US or Canadian phone that a person answers, not an agent's own number. It works on Plivo numbers, not on an xAI phone number.\n\n**Test call.** On an outreach agent, admins can press **Test call**: the agent calls the number you give right away, even outside calling hours and without the approval queue. It treats you as the person called (your name and email), so if you agree to a meeting it emails you a link to confirm the time; confirming books it on the owner's calendar and invites you. Only call your own phone; up to 10 a day; the call shows as *Test* in the call log. Pick a person under **Play the part of** to hear the call as it would go to them (their role, company, research and history), while it still rings you, invites your email and writes nothing to their record.

**Making AI calls:**\n1. **Queue:** in **People**, select one or more people and choose **Queue AI call**. Pick the agent and, if you like, notes for the agent. People without a North American number, on the do-not-call list, or already queued are skipped (the message says why).\n2. **Approve:** on the **Calls** page, *AI calls → To approve*, a manager or admin approves calls one at a time or in a batch. Approving asks you to confirm that the people agreed to receive AI calls: US law treats an AI voice as an "artificial voice", which needs prior consent for calls to mobiles. Velocity records who confirmed and when.\n3. **Dial:** approved calls dial on their own, but only **9 AM–5 PM on weekdays in the person's time zone** (from their state; the workspace's zone when unknown), never while **AI calls are paused** (Settings → Voice agents and numbers: their own switch, separate from Pause all outbound, which holds email), within the workspace's **calling capacity** (by default 2 new calls a minute and 3 at once), and up to 100 a day per number. The *Approved* tab shows why a call is waiting.\n\n**Making more calls.** Two things set how many calls a workspace makes:\n- **Numbers.** Each number places up to 100 calls a day (carriers flag a busy new number as spam), so give your outreach agents more numbers: buy them in your Plivo console, then add them on the agent (*Edit → Plivo numbers*). Calls take turns across an agent's numbers: someone called before gets the same number again (a second call from a new number looks like spam, and their call back reaches the same agent), otherwise a number with their area code, otherwise the least used. A call to any of the numbers is answered by that agent. A number belongs to one agent; adding it to another moves it. You can also run several outreach agents (different voices or scripts), each with its own numbers, and pick one when you queue calls.\n- **Calling capacity** (Settings → Voice agents and numbers, admins): calls at once (default 3, up to 10), new calls a minute (default 2, up to 10) and agent minutes a day (default 240, up to 1,500). The card shows how many calls a day your numbers allow and roughly what the minutes cost. Every change is recorded in the audit log.\n\nRegister each new number against spam labels (for example the Free Caller Registry and Hiya) before using it; Plivo's own account limits also apply.\n\n**On the call.** The agent waits for the person to say hello. If they agree to meet, it offers two or three open times from the owner's calendar (the same rules as emailed proposals: 9:00–16:00, at most 3 meetings a day, nothing already booked), confirms the email address (spelling back a new one), and emails them a link to **confirm that time**. Nothing goes on the calendar until they open it and press Confirm; then the calendar invite follows and the meeting counts as booked (see "Meeting invites"). If they pick a different time later in the call, a fresh link replaces the first. If they ask not to be called again, the number goes on the **do-not-call list** and every pending call to it is skipped. Voicemail is detected and the call ends: the agent does not leave messages.\n\n**Afterwards:** the transcript and result (meeting booked, not interested, call back later, wrong person, asked not to be called) appear on the Calls page, on the person's timeline, and in a notification to the owner. A booked meeting shows on the Meetings page. A few moments after a call ends, Velocity also writes a short **summary**: why they called, their mood, how urgent it is, and anything promised. What your side promised becomes a task for the owner, and an urgent call sends an alert. The AI can misread a call, so check the transcript before acting on anything important.\n\n**Limits that protect your balance.** Every answered minute is billed to your xAI key ($0.08 a minute) and your Plivo account (about a cent). Per workspace, by default: at most 3 calls at once and 240 agent minutes in any 24 hours (an admin can raise these under *Calling capacity*, never past 10 at once and 1,500 minutes), and always 30 minutes per call (Plivo itself cuts outbound calls at 20). A call over a limit is not answered and shows as failed with the reason. If Velocity loses track of a call, for example during an update, a sweep hangs it up within minutes.\n\n**xAI phone numbers (optional).** A number registered in xAI's own console can still route calls to an agent through the webhook shown in Settings; paste the signing secret xAI shows you into the agent, or its calls are rejected. Plivo numbers need none of this.\n\n**Using an agent in another workspace.** An admin of both can share an outreach agent under **Settings → Sharing**. It then calls the other workspace's people, over this workspace's numbers and accounts. See "Running multiple workspaces".`,
  },
  {
    slug: "calls-page",
    categorySlug: "meetings-calls",
    title: "The Calls page",
    summary: "AI calls to approve and their results, the voice-agent call log, and your call-task queue.",
    readingTimeMinutes: 2,
    tags: ["calls", "tasks", "voice"],
    pageKey: "calls",
    bodyMarkdown: `**Calls** (sidebar: *Engage → Calls*) has three parts:\n\n1. **AI calls** — calls queued from People for an AI agent. *To approve* is where a manager approves them (one or many, confirming consent); *Approved* shows calls waiting to dial and why (calling hours, pause, limits); *Done* shows each result, including meetings booked. See "AI voice agents (Grok)".\n2. **AI voice agents** — each configured agent, its number, and the **agent call log**: every call in and out with status, duration and — click a row — a **summary** (the reason, their mood, how urgent it is, what was promised), any message they left, and the full **transcript**.\n3. **Your call queue** — every task of type *call* across your records, sorted by due date, with overdue/due-today counters. Check one off and log the outcome on the record; schedule new call tasks from any contact, lead, or account.\n\nManage agents (voices, guidance, numbers) via **Manage agents**, which opens Settings → Voice agents and numbers.`,
  },

  /* ── Autopilots & Automation ─────────────────────────────────────────────── */
  {
    slug: "autonomy-control-center",
    categorySlug: "autopilots",
    title: "Autopilots: every dial in one place",
    summary: "Every Autopilot in one place — Off, Approve, or Auto.",
    readingTimeMinutes: 3,
    tags: ["autopilot", "automation", "ai", "autonomy"],
    pageKey: "workflows",
    bodyMarkdown: `Velocity's automation follows one convention everywhere: each feature has an **Autopilot** with three modes — **Off** (fully manual), **Approve** (AI drafts, you confirm), **Auto** (hands-off). All the switches live on the **Autopilots** page, and each surface also shows its own toggle. Open it from the sidebar, under *Automate and measure → Autopilots*, or click **Search…** at the top of the sidebar (Ctrl+K) and type Autopilots. Only admins can change a dial.\n\nThe page groups the autopilots by what they do when they act: **Sends to people**, **Spends credits** and **Changes records**. **All: Approve** sets every one at once, after a confirm.\n\nThe autopilots:\n- **Task** — drafts next-best-action tasks from record signals.\n- **Meeting** — proposes meetings with times and a drafted invite; in Approve you edit and approve each, in Autonomous each new invite is sent as soon as it is drafted (inside the send window).\n- **Conversation** — classifies every inbound reply and acts per class; in Auto, a "willing to meet" reply gets your booking link instantly.\n- **Deal** — nudges stalled opportunities with suggested actions.\n- **Social** — sends LinkedIn invites, warms prospects, and opens conversations on accept.\n- **Job change** — creates re-engagement tasks when enrichment detects a company move.\n\nEverything defaults to **Off** — turn things on one at a time, run Approve mode until you trust the output, then go Auto. The goal: the machine works the funnel while you talk to humans.`,
  },
  {
    slug: "autonomy-map",
    categorySlug: "autopilots",
    title: "What runs autonomously (and what doesn't)",
    summary: "The honest map: what the machine does end-to-end, what stays human by design, and what's blocked.",
    readingTimeMinutes: 4,
    tags: ["autopilot", "autonomy", "overview", "ai"],
    pageKey: "workflows",
    bodyMarkdown: `With the autopilots on, everything between *"a name exists"* and *"a meeting is on the calendar"* can run itself.\n\n**Fully autonomous (flip to Auto and walk away):**\n- **ARE engine** — discovers prospects against your ICP, enriches, generates sequences, enrolls, and (in Full mode) sends.\n- **Sequence engine + AI auto-send** — cadence sends through your mailboxes, with caps, suppression, and auto-pause on reply; high-scoring AI drafts can send themselves.\n- **Conversation Autopilot** — classifies every reply (email + LinkedIn) and acts; a "willing to meet" reply automatically receives your booking link.\n- **Meetings** — the Meeting Autopilot proposes meetings and, in Autonomous, sends the invites itself (in Approve, you approve each); a meeting counts as booked when the prospect accepts; reminders go out on their own; a no-show creates the re-book task; booking links let prospects self-schedule.\n- **Social Autopilot** — LinkedIn invites (capped), pre-invite warming, opener DM on accept.\n- **Task, Deal, and Job-change Autopilots** — next-step tasks, deal nudges, re-engagement on detected company moves.\n- **Voice agents** — calls to an agent's number answered by AI, transcribed, and logged to the record. Agents also place outbound calls, but only the ones a manager or admin approved (see below).\n- **Plumbing** — workflow rules, form-lead routing + funnel bridging, high-intent visitor tasks, enrichment re-checks, segment auto-enrollment, pipeline alerts, mailbox warmup, scheduled report emails.\n\nEvery autopilot defaults to **Off** with an **Approve** middle mode — autonomy is a dial you set on the Autopilots page, not a switch someone else flipped.\n\n**Human by design:** the enrichment review queue and data conflicts, draft approval in Approve mode, and meeting dispositions.\n\n**Not autonomous (and why):** outbound AI phone calls (an agent dials only after a manager or admin approves each call on the Calls page and confirms consent; see "AI voice agents (Grok)"), SMS and phone as campaign channels (no SMS gateway is connected and the engine does not dial, so both are shown disabled where campaigns pick channels), accepting inbound LinkedIn invites (no compliant API exists), one-time credentialed setup (mailboxes, LinkedIn, calendars, keys, phone numbers), billing, anonymous website-visitor identification (needs a paid data provider), and — most importantly — your **targeting and strategy**: the machine executes your ICP and sequences; defining them well is still your judgment.`,
  },
  {
    slug: "workflow-rules",
    categorySlug: "autopilots",
    title: "Workflow rules",
    summary: "If-this-then-that automation on CRM events.",
    readingTimeMinutes: 2,
    tags: ["workflows", "automation", "rules"],
    pageKey: "workflows",
    bodyMarkdown: `**Workflow rules** (open **Autopilots** in the sidebar and click **Workflow rules** on the strip under its header, or click **Search…** and type Workflow rules) are event-triggered if-this-then-that automations, separate from the AI autopilots (those live on the Autopilots page). A rule pairs a **trigger** with one or more **actions**.\n\n**Live triggers (six):** *record created* and *record updated* — pick the scope on the rule: **leads, contacts, opportunities, or any**; leads fire from the CRM, web forms, landing pages, booking links, the chat agent and prospect promotion, and a lead conversion fires all three at once. *stage changed* — an opportunity moves, from any of the five places a stage can change: the Kanban, the Alerts page's move control, an approved stage-change request, and either proposal-accept path (so "when a deal is won" covers an accepted proposal). *task overdue* — a task crosses its due date. *signal received* — a buying signal such as a detected job change. *deal stuck* — no movement past your day threshold, checked nightly; its conditions are honoured, so "stuck **and** over $50k" means both.\n\nAccounts are not a trigger scope yet: update field, enroll in sequence and AI email draft have no account handler, so such a rule would fail most of its actions.

**Conditions follow the record type.** The field list offered is exactly what that event carries: a contact has no *stage*, and a brand-new lead has no *score* — scoring runs after the record is created, so a "new lead with score over 60" rule could never match. Pick the record type first and the condition list follows it. An action the chosen type cannot run — enroll in sequence or AI email draft on an opportunity — is labelled *not supported* rather than silently failing on every fire.\n\n**Actions (eight):** **create task**, **send AI email draft**, **notify user** (in-app), **update field**, **enroll in sequence**, **post to Slack**, **notify Teams**, and call a **webhook**. Conditions let you scope a rule (e.g. only deals over a value, only stage = negotiation).\n\nBulk paths never fire rules — a 5,000-row import, a prospect import or an ARE bulk approval creates records silently, by design, so one import cannot become 5,000 webhooks. There is also a per-minute burst cap per workspace and trigger; a suppressed burst is recorded once in the run history as *skipped*.\n\nUse **Test (sends nothing)** on any rule to see what each of its actions would do, or why one can't run (no Slack webhook set, a URL that isn't http or https) — nothing is posted, created or changed, and the test is recorded in the rule's history. Managers can test, as they can edit. Every real run is recorded there too, with success/failure.`,
  },

  /* ── CRM: landing pages & web forms ──────────────────────────────────────── */
  {
    slug: "landing-pages-web-forms",
    categorySlug: "crm-pipeline",
    title: "Landing pages, web forms & visitor tracking",
    summary: "Capture inbound interest and route it into the funnel automatically.",
    readingTimeMinutes: 3,
    tags: ["landing-pages", "forms", "inbound", "tracking"],
    // One article, three pages (forms, landing pages, website visitors); the drawer matches one key.
    pageKey: "forms",
    bodyMarkdown: `Three inbound tools feed your funnel without manual entry:\n\n- **Landing pages** (admin) — build simple hosted pages in the Landing Pages builder; each publishes at a public /l/your-slug URL with an optional lead-capture form. Submissions become leads instantly.\n- **Web forms** — embeddable forms whose submissions run **autonomous lead routing**: the lead is created, scored, routed to an owner, and **bridged** into the funnel — a company account is found-or-created from the corporate email domain (free-mail domains never become accounts) and a linked prospect is created, ready for sequences. Review the bridge on Data tools → Form enrichment.\n- **Website visitor tracking** — a first-party snippet logs page views on your site. Links to your own site in Velocity's emails carry a signed id for the person they went to (while click tracking is on), so a visit through one is attributed to that person and marked verified; a high-intent visit (pricing, demo pages) then files a follow-up task. An id that was not signed is shown as an unverified claim, since anyone can type one into a link, and files nothing. Anonymous visitor de-anonymization isn't included — Velocity only claims what it can actually see.`,
  },

  /* ── Reporting ───────────────────────────────────────────────────────────── */
  {
    slug: "reports-builder",
    categorySlug: "crm-pipeline",
    title: "The Reports builder",
    summary: "Build, save, and export custom reports on deals, leads, prospects, contacts, and activities.",
    readingTimeMinutes: 3,
    tags: ["reports", "analytics", "export", "csv"],
    pageKey: "reports",
    bodyMarkdown: `**Reports** (open **Analytics** in the sidebar, then its **Reports** tab) is the custom report builder.\n\n1. **Pick an object** — Deals, Leads, Prospects, Contacts, or Activities.\n2. **Choose columns** — check the fields you want; owners resolve to real names. On Deals, **Last activity** is the newest call, meeting, note or email reply on the deal; something planned for later doesn't count until it happens.\n3. **Stack filters** — equals / contains / greater-less / empty checks, combined with AND. On Deals, **is won / is lost / is open** read your pipeline's Won/Lost flags instead of a stage name, so the report keeps meaning the right thing after you rename a stage.\n4. **Group (optional)** — group by any column with a row **count**, or a **sum**/**average** of a numeric field (e.g. *deals by stage, sum of value* = your pipeline by stage in one click).\n5. **Sort & cap**, then **Run**.\n\n**Save** keeps the whole spec per workspace (everyone can reuse it; "Save as new" forks a loaded report). **Export CSV** downloads up to 1,000 rows of the current result, and honours the per-member **Export data** permission — off by default for reps and managers, so the button shows for admins and for anyone an admin has granted it. The same permission governs emailing a report (**Send now** and schedules below), because that is the same rows leaving the app. **Run** is deliberately not gated: reading your own numbers on screen stays open to everyone.\n\n**Preset reports** — thirteen ready-made reports (pipeline by stage, deal value by owner, upcoming closes, won/lost deals, lead funnel, lead quality by source, prospects by email status, sendable prospects, activity volume, emails by source, recent campaign emails, failed sends) sit at the top of the rail: one click loads and runs, then customize and save your own variant.\n\n**Charts** — grouped reports render stat tiles (groups, total, top group + share) and a chart above the table: switch between **Bar, Line, Area, Donut, Pie, and Funnel**; your chart choice saves with the report. Flat reports show row/sum tiles and an automatic **rows-per-day trend** whenever a date column is included.\n\n**Email schedules** — the clock icon on any saved report sets a **daily, weekly (Monday), or monthly** email to any recipients. Reports arrive from your workspace's **system sender** (the same address as team invites and notifications) with a chart and the data table inline; **Send now** fires one immediately.\n\nHow it fits with the rest of reporting: **Analytics** is the fixed autonomous-funnel overview, **Dashboards** is widget/chart canvases you arrange — **Reports** is where you answer ad-hoc questions in table form and hand the CSV to whoever asked.`,
  },

  /* ── Settings & Account ──────────────────────────────────────────────────── */
  {
    slug: "mailbox-warmup",
    categorySlug: "settings-account",
    title: "Mailbox warmup",
    summary: "Ramped warmup sending that builds a new mailbox's sending reputation.",
    readingTimeMinutes: 2,
    tags: ["mailboxes", "warmup", "deliverability"],
    pageKey: "deliverability",
    bodyMarkdown: `New mailboxes that suddenly send at volume get flagged. **Warmup** builds reputation first: flip the **warmup toggle** on a mailbox in **Settings → Mailboxes** and the engine sends a slowly-growing number of short, ordinary business emails from that mailbox each day — starting at ~2/day and ramping to ~40/day, spread across working hours with natural variation.\n\nWarmup mail goes to your workspace's **other connected mailboxes** (your own pool), carries no tracking, and is automatically excluded from replies/inbox views. The Mailboxes table shows live progress — *Day N · X sent today* — and after the **28-day ramp** the mailbox flips to **Warmed up** on its own. Pause anytime with the toggle.\n\nBeing straight about scope: this builds steady, authenticated sending history between real mailboxes you own. It does not fake engagement on external providers or use a third-party warmup network. Start warmup the day you connect a new mailbox, and let sequences take over once it completes.`,
  },
  {
    slug: "settings-hub",
    categorySlug: "settings-account",
    title: "The Settings hub",
    summary: "Every setting in one place, in seven groups, opening on an overview.",
    readingTimeMinutes: 2,
    tags: ["settings", "profile", "account"],
    pageKey: "admin-setup",
    bodyMarkdown: `All configuration lives in the **Settings hub**. Click **Settings** at the bottom of the sidebar: it opens for everyone, on an **overview** with one card per group, and its left list and search box reach every section. Since 6 December 2026 the hub stays inside the app, with the sidebar and top bar around it, and every configuration page that used to stand on its own is a section here; old links to those pages, and old \`/settings\` links, land on the matching section.

The left rail groups everything:

- **You**: **Profile** (name, title, change email or password, multi-factor authentication, email settings), **Appearance** (theme and colour palette), **Email signature**, **Notifications** (your own bell and email switches) and **Social accounts** (LinkedIn and other social connections).
- **Workspace and team**: Workspace overview, Users and teams, SCIM provisioning (admins), Security, Notification policy, Branding, Audit log, Engine status (admins), Tour builder and the Danger zone.
- **Sending**: Mailboxes, Sending accounts, Sender pools, Deliverability, Suppressions, Connected accounts, Email delivery, LinkedIn limits, and Voice agents and numbers.
- **Data and sources**: Data sources, Enrichment sweep, Imports and exports, and Data enrichment.
- **AI**: Integrations (AI provider keys, model tiers, messaging webhooks), Brand voice and Knowledge base.
- **Sales setup**: Pipelines, Fit rules, Lead scoring, Lead routing, Territories, Custom fields and Proposals.
- **Billing and plan**: Billing and credits.

**What opens inside Settings.** Every section opens inside the hub, including the pages that used to stand alone: Sending accounts, Sender pools, Deliverability, Suppressions, Connected accounts, LinkedIn limits, Pipelines, Lead scoring, Lead routing, Territories, Brand voice, SCIM and Engine status (since 6 December 2026), and Users and teams, Audit log, Custom fields and Notifications (since 8 November). Three rows still take you to another page: **Tour builder**, **Imports and exports** and **Data enrichment** (which opens Data tools).

**Search.** The **Search settings** box at the top of the rail matches section names and common words such as "mfa", "smtp", "webhook" or "signature".

**Switching workspace.** The workspace switcher in the top bar works in Settings as on every page: an admin of several workspaces changes another workspace's settings without leaving the section, which reloads for the workspace you pick.

**Model tiers.** Under **Integrations**, below the AI provider keys, **Model tiers** decides which AI model does which kind of work. There are three tiers: **Fast** (the cheapest model you trust for sorting, scoring and short suggestions), **Standard** (Elsie's chat, help answers, research on a record) and **Deep** (what a prospect reads, and who a campaign targets). For each tier an admin picks a provider that has a key (Anthropic, OpenAI, Google Gemini, DeepSeek or OpenRouter) and types the model's name exactly as the provider lists it (for OpenRouter, the picker beside the box fills it from OpenRouter's list), then presses that tier's own **Save**; **Test** sends that model a one-word request. Below the tiers, every kind of work has a row showing the tier it runs on and the model that means right now; change the tier there and it is saved as soon as you pick it, with no Save button, and applies to the next AI call of that kind; **Reset** puts it back on its default. A tier left blank uses the default provider's model, so a workspace that sets nothing behaves as it always has. Two things move a request up one tier when a stronger tier is set: Elsie's answer after she has looked things up, and a reply that had to be structured data and came back as plain text.

**DeepSeek.** DeepSeek is the fourth AI provider: its key card is in the same list as the other three, with the same **Test**, **Set default** and **Clear key** buttons, and the key can be shared with your other workspaces in the same panel. A DeepSeek key on its own changes nothing while another provider has a key. DeepSeek is used for a tier you set to it, or for everything a blank tier covers once you make it the default provider. Velocity calls DeepSeek models with their thinking mode off, so a DeepSeek model answers directly, as the other providers' models do here.

**OpenRouter.** OpenRouter is the fifth AI provider: one key for models from many vendors, with a card in the same list. Its model is picked from OpenRouter's own list, with prices. Without a key of your own, the platform's shared OpenRouter key is used once OpenRouter is the default or on a tier, and the card says so. See "AI providers: OpenRouter".

**Elsie Assist.** The **Assist** button beside Elsie in the top bar (or the **Assist** switch in her drawer) opens a pane beside the page. It shows up to three suggestions for the page you are on, on Home, a campaign's page, Inbox and a person's record; on other pages it says it has none yet. Each suggestion has a title, the reason from your records, and one button. The button either opens the page where the work is, or puts a request to Elsie in her chat, where anything that changes data still asks you to confirm. The pane itself changes nothing. The **X** hides one suggestion until the numbers behind it change; **Not useful** stops that kind of suggestion for you, and the list at the bottom of the pane brings a kind back with **Suggest again**. The pane is closed until you open it, and your choice follows your account. On a phone or a small window it lies over the page, so there it opens only when you press its button, and closes when you follow one of its suggestions. While it is open, Elsie's offer of a tour for the page appears near the bottom of the pane, above **Ask Elsie**, and not as a card over the page. The suggestions come from your records by fixed rules. When there are two or more, an AI model puts them in order and rewords them; **AI wording today** at the bottom shows how many times that has run, and an admin can change the daily number with **Change** (0 turns the rewording off and keeps the suggestions).

Profile changes save with the **Save** button. Your colour theme syncs to your account, so it follows you across browsers. **Workspace overview** also holds the workspace time zone, the fiscal calendar and currency, and the **send window** (see "The send window"). To let another workspace use one of this workspace's keys, see "Running multiple workspaces".`,
  },
  // 2026-11-27: OpenRouter, the fifth AI provider (owner decisions 2026-11-27).
  {
    slug: "ai-providers-openrouter",
    categorySlug: "settings-account",
    title: "AI providers: OpenRouter",
    summary: "One key for many vendors' models: which key is used, picking a model, what it costs, and what its errors mean.",
    readingTimeMinutes: 3,
    tags: ["openrouter", "ai providers", "models", "api key", "integrations", "claude"],
    pageKey: "admin-setup",
    bodyMarkdown: `**What it is.** OpenRouter is the fifth AI provider in Velocity, beside Anthropic, OpenAI, Google Gemini and DeepSeek. One OpenRouter key reaches models from many vendors. It can run all of Velocity's text AI: writing, Elsie's chat, scoring, research, summaries and structured answers. Images, video and voice stay on their own providers.

**Which key is used.**
1. This workspace's own OpenRouter key, entered on the **OpenRouter** card under **Settings → Integrations**.
2. Otherwise a key another of your workspaces lends this one (see "Running multiple workspaces").
3. Otherwise the platform's shared OpenRouter key, which the platform owner pays for. The card then reads **Using the platform's shared key**, and **Test** and **Set default** work without a key of your own.

Whichever key pays, every call counts against this workspace's monthly AI budget (**Settings → Billing and credits**) and the same per-minute limit as any other AI request.

**When OpenRouter is used.** A key on its own moves nothing. OpenRouter runs this workspace's AI when an admin presses **Set default** on its card, or sets a model tier to OpenRouter (see "The Settings hub"). The platform owner can also make OpenRouter the platform default: it then runs AI for workspaces that have picked no provider and hold no AI key of their own. A workspace's own choice and its own keys always come first.

**Entering a key.** Paste the key and press **Save**. Velocity checks it with OpenRouter first: a key OpenRouter refuses is not saved, and OpenRouter's reason is shown. An accepted key shows the credit left when the key has a limit. Keys are encrypted at rest; afterwards only their last four characters are shown.

**Picking a model.** The model box on the OpenRouter card, and the OpenRouter picker beside a tier's model box, list models from OpenRouter's own list with the price per million tokens, in and out. Only models that can give structured answers are listed, because scoring, reading replies and campaign targeting all need them. With no model picked, OpenRouter uses the newest Claude Sonnet in its list, and moves to a newer one when OpenRouter adds it.

**What it costs.** **Settings → Billing and credits** shows OpenRouter's tokens per day and a **Cost the vendor reported** line: what OpenRouter charged, in millionths of a dollar. That is OpenRouter's own figure, not an estimate. Use on the platform's shared key is marked **Shared**.

**When something goes wrong.** Velocity shows OpenRouter's own message, and says whose key it was:
- **401**: the key is wrong or has been revoked. Enter a new one.
- **402**: the key is out of credit. Add credit at openrouter.ai, or raise the key's limit.
- **429** and server errors: Velocity tries again after one second and then three before it gives up.

**For the platform owner.** The shared key is the **OPENROUTER_API_KEY** variable on the Velocity service in Railway. Once it is set, **Platform default provider** under **Settings → Integrations** lets you make OpenRouter the default for workspaces with no AI choice or key, and **Check shared OpenRouter key** shows its credit. The platform default stays on today's default until you switch it.`,
  },
  {
    slug: "mfa-security",
    categorySlug: "settings-account",
    title: "Multi-factor authentication",
    summary: "Protect your account with an authenticator app.",
    readingTimeMinutes: 2,
    tags: ["security", "mfa", "2fa", "account"],
    bodyMarkdown: `Velocity supports **TOTP multi-factor authentication** — the standard authenticator-app codes (Google Authenticator, 1Password, Authy…).\n\n**Enable it:** Settings → Profile → **Security** tab → *Authenticator App* → **Set up**. Scan the QR code with your authenticator (or type the key, or use the link on your phone), then confirm with a live 6-digit code. From then on, password sign-ins require your current code. Setup then shows **ten one-time backup codes**: save them, because they are shown once.\n\n**Disable it** from the same tab — you'll need a current code or your password. If you sign in with a linked provider instead of a password, MFA protects the password path specifically.\n\n**It is no longer purely personal.** An admin can require it for the whole workspace under **Settings → Security → Enforce 2FA**. A member who has not connected an authenticator then gets a full-screen "Two-factor authentication required" panel instead of the app, with the setup dialog on it and a Sign out button — nothing else in the workspace loads until they enrol. A **super admin is never blocked** (they are the ones who can switch the policy off), and an admin cannot switch it on until they have connected their own authenticator, so the person flipping it is never the first one locked out. See "Session timeout and the 2FA policy".\n\n**If you lose the phone your codes were on**, choose *Lost your phone? Use a backup code* at sign-in and enter one of your backup codes; each works once. The Security tab shows how many you have left and makes a new set (which replaces the old one). Lost the codes too? Ask an admin to reset your 2FA from the **Team** page, then enrol again. An admin can only reset someone *below* their own role.

**Where you're signed in:** the same tab lists your active sessions (device, address and when) and lets you sign one out, or press **Sign out everywhere** to end every session on every other device. That disconnects Claude as well, if you connected it; connect it again in Settings. An admin resetting your 2FA or your password does the same.\n\nSMS codes aren't offered (no SMS gateway is connected), and the tab says so honestly. Admins can review sign-in activity under **Settings → Audit log**. One habit worth keeping: set up MFA the same day you set a password.`,
  },
  {
    slug: "security-settings-enforcement",
    categorySlug: "settings-account",
    title: "Session timeout, 2FA and the IP allowlist",
    summary: "What Settings → Security enforces, and the guards that stop each control locking you out.",
    readingTimeMinutes: 3,
    tags: ["security", "settings", "sessions", "2fa", "admin"],
    pageKey: "admin-setup",
    bodyMarkdown: `**Settings → Security** holds three workspace controls, and all three enforce.\n\n### Session timeout\n\nThis is the **absolute age of a sign-in, not idle time**. Set it to 480 and a member is signed out eight hours after they signed in, however busy they were in between — there is no "keep alive by using the app".\n\nTwo consequences worth knowing before you lower it:\n\n- **It applies at each member's next sign-in.** Anyone already signed in keeps the session they hold until it expires. Lowering the number does not sign the team out; it lands one person at a time as they come back.\n- **It is per workspace, and the strictest one wins.** Someone who belongs to two workspaces gets the shorter of the two lifetimes, so a second membership cannot be used to buy a longer session.\n\nThe range is 15 minutes to 7 days. Every workspace was reset to **7 days** when this began enforcing, because the stored numbers pre-dated any enforcement and were never a deliberate choice — the field had been saving values that nothing read.\n\n### Enforce 2FA\n\nSwitch this on and members without an authenticator app are **blocked from the workspace** until they connect one. They see a full-screen panel with the setup dialog and a Sign out button; no other page loads.\n\nThe guards around it exist so it can never become a one-way lockout:\n\n- **You must connect your own authenticator first.** Saving the switch without one is refused, naming Settings → Profile → Multi-factor authentication. The person who turns it on is therefore never the first one blocked.\n- **A super admin is never blocked**, because a super admin is who turns it back off — and that screen is behind the same check.\n- **The enrolment screens stay reachable** for a blocked member. Nothing else does.\n- **If the database cannot be read, the policy is suspended** rather than locking everybody out of a product that is already having a bad day.\n\nA member who loses their phone has no backup codes: an admin resets their 2FA from the **Team** page. See "Multi-factor authentication".\n\n### IP allowlist\n\nLeave it empty and members can use the workspace from anywhere. Add addresses or ranges, one per line (like 203.0.113.42 or 203.0.113.0/24, IPv6 too), and members connecting from **any other address are blocked** from this workspace: in the app, and through the Claude connector. A blocked member sees a full-screen panel naming the address they are connecting from, with Sign out and Try again.\n\nThe guards around it:\n\n- **Your own address must be on the list** before an admin can save it, so the person who saves it is never the first one blocked. **Add my address** puts it in for you.\n- **A super admin is never blocked**, so a super admin can always change the list.\n- **The page shows the address this request reached Velocity from.** Check it is your real address (search *what is my IP* to compare) before you turn the list on. If Velocity ever reads an internal network address instead, saving a list is refused, because every member would look the same.\n- **If the database cannot be read, the list is suspended**, like the 2FA rule.\n\nBackground work that a member started (bulk actions, for example) keeps running, since it is not a connection from anywhere. **Team → a member → sign-in history** lists the addresses your team signs in from, which is what you build a list out of.`,
  },
  {
    slug: "mailboxes-guided-setup",
    categorySlug: "settings-account",
    title: "Mailboxes & the guided setup wizard",
    summary: "Link sending mailboxes and configure signature, limits, and opt-out — step by step.",
    readingTimeMinutes: 3,
    tags: ["mailboxes", "email", "smtp", "deliverability", "settings"],
    pageKey: "sending-accounts",
    bodyMarkdown: `**Settings → Mailboxes** manages the accounts your sequences send from. Click **Link mailbox** to start the guided wizard:\n\n1. **Link** — pick your provider. **Google** opens the SMTP form with Google's servers filled in: Google needs an **app password** (turn on 2-Step Verification, then create one at myaccount.google.com/apppasswords). **Outlook** opens **Sign in with Microsoft** in a new tab; when you finish, the mailbox appears in your list within a minute and you configure it from its row. *Other (SMTP/IMAP)* connects a single account with live **Test SMTP** and **Test IMAP** checks (each signs in to the server) before saving, or use **Bulk Import via CSV** (sample file provided, up to 100 accounts at once).\n2. **Configure** — three quick modules: **Signature** (used on that mailbox's sends), **Sending limits** (daily cap and hourly cap — 50 a day and 6 an hour are deliverability-safe; the hourly cap applies once you choose it here or give it in the CSV, and the table says *Not set* until then), and **Opt-out link** (an unsubscribe footer for that mailbox).\n3. **Finish** — the overview shows a ✓/✗ per module; *Fix Configuration Issues* jumps you to whatever's incomplete.\n\nThe mailbox table shows each account's **setup %**, daily usage against its cap (every send from that mailbox counts toward it — campaigns, sequences, CRM, Inbox and warmup alike), **warmup progress** (see "Mailbox warmup") and deliverability signal. The deliverability signal is that mailbox's own reputation, derived from the share of recipients it reached in the last 30 days that went on to bounce — it reads *Not enough data* until the mailbox has reached enough recipients to rate, and *Check deliverability* in the row menu tests the connection rather than recalculating it. Row menu: test the connection, configure, set default, or unlink.\n\n**Which mailbox an email leaves from.** An email you send to a contact or lead leaves from your own mailbox when you have one connected (Outlook, by Sign in with Microsoft). Otherwise it leaves from the workspace's **default** mailbox, the one you chose with **Set as default**, or its oldest mailbox when none is chosen. It never leaves from a mailbox that is switched off, or from a colleague's own. Campaigns don't use the default: each campaign email goes from the mailbox that has sent the least that day.\n\n**A mailbox that can't sign in** (a changed password, a revoked key) is skipped, so it can't hold up the others. You get a notification, and Velocity tries it again every hour until it works.\n\n Setup progress matters — a complete configuration (signature + limits + opt-out) is what keeps your mail out of spam folders.`,
  },
  {
    slug: "ai-budget-and-usage",
    categorySlug: "settings-account",
    title: "The monthly AI budget",
    summary: "Cap what the workspace can spend on AI in a month — including the autonomous engines.",
    readingTimeMinutes: 2,
    tags: ["billing", "ai", "usage", "limits", "settings"],
    bodyMarkdown: `**Settings → Billing → Monthly AI budget** caps how many AI tokens this workspace may consume in a calendar month.\n\n**It ships switched off.** The field is empty by default, which means *unlimited*. What a sensible monthly budget looks like is a commercial decision, and a guessed number would have cut live workspaces off mid-campaign the day it deployed — so the mechanism is here and the number is yours.\n\n**It applies to the background engines too.** The ARE engine, sequence generation, the reply Autopilot and every other unattended AI caller count against the same figure. That is deliberate: a budget the autonomous engines are exempt from is not a budget, and they are the heaviest spenders in the system.\n\n**Where usage comes from.** Every AI call is metered at one funnel, so the counter on the Billing tab is the whole picture rather than a sample. It resets on the first of the month.\n\n**When the cap is reached**, AI-backed features stop and say so. Raise the number or wait for the reset — nothing is lost, and sending that does not involve AI carries on.\n\nOne deliberate exception: if the database is unreachable the check **lets calls through** rather than blocking every AI feature on top of an already-broken app.`,
  },

  /* ── Team & Admin ────────────────────────────────────────────────────────── */
  {
    slug: "team-roles-and-permissions",
    categorySlug: "team-admin",
    title: "Roles and what each one can do",
    summary: "Four roles, one rank rule, and the per-member overrides that sit on top.",
    readingTimeMinutes: 3,
    tags: ["team", "roles", "permissions", "admin"],
    pageKey: "team",
    bodyMarkdown: `Velocity has four roles, in rank order: **Rep → Manager → Admin → Super admin**. Almost every permission question in the product resolves through that one ranking.\n\n**The rank rule:** you can only act on people *below* you. An admin can change a rep's or a manager's role, deactivate them, or delete them — but not another admin's, and not their own. A super admin is exempt and can act on anyone. This is why an action that works on one teammate is silently unavailable on another: check their role first.\n\n**What each role adds:**\n- **Rep** — their own records, sequences and tasks. Private sequences they own are visible only to them and to managers and above.\n- **Manager** — sees every rep's work unfiltered, plus team-wide reporting.\n- **Admin** — Settings, the Team page, invitations, integrations, mailboxes, workflow rules and the autopilots.\n- **Super admin** — everything above, plus the Danger Zone (see "Archiving, transferring and exporting").\n\n**Per-member overrides.** Five capabilities are settled individually rather than by role, on the **Permissions** tab of the member's row on the Team page. Each switch shows the *effective* answer — what the server would say right now — and an override wins over the role default **in both directions**: it can let a rep export data, which their role would not, and it can refuse an admin something their role would. Two switches only work one way: **Manage API keys** and **Manage integrations** are for admins, so on a rep or manager they are off and fixed. Make the person an admin to allow them.

| Override | Granted by default for | What it gates |
|---|---|---|
| **Export data** | Admins and super admins only | The report CSV download, emailing a saved report (now or on a schedule), the campaign-rejection CSV, and the Danger Zone data export |
| **Manage API keys** | Admins and super admins only | AI credentials, Reoon and the prospect-source keys |
| **Manage sequences** | Everyone | Creating, editing, forking, saving the canvas and deleting sequences; sharing one with the team or assigning it; and the A/B variant tab, which edits the subject and body a step actually sends |
| **Manage integrations** | Admins and super admins only | Connecting, testing and disconnecting integrations |
| **Access billing** | Everyone | Settings → Billing and credits |

**The exports the switch cannot stop.** *Export data* is enforced on the server wherever Velocity builds the file for you: the **Reports** CSV, **Send now** and email schedules on a saved report, the campaign-rejection CSV, and the Danger Zone export. The per-page Export buttons on Leads, Contacts, Pipeline, the audit log and people selections build their file in your browser out of rows the page has already loaded — Velocity hides those buttons when the permission is off, but that is tidiness, not a boundary. The same is true of the **Run** button in the report builder: reading your own numbers on screen stays open to everyone, and those rows can be copied out of the page.

**Pausing a sequence is always allowed**, even with *Manage sequences* off. Stopping a running sequence is the safety lever, and somebody who can see it sending the wrong thing must be able to stop it.\n\n**Two things the workspace protects on its own**, whatever your rank: it will not let you remove the last remaining super admin, and it will not let you delete the member listed as the workspace **owner**. The owner is the standing recipient for everything the autonomous engines report when no human is present, so deleting them would quietly silence the workspace's own automation. Move it deliberately with **Transfer ownership** first.`,
  },
  {
    slug: "inviting-teammates",
    categorySlug: "team-admin",
    title: "Inviting teammates",
    summary: "Send an invitation, what happens if it expires, and how to resend one.",
    readingTimeMinutes: 3,
    tags: ["team", "invite", "onboarding", "admin"],
    pageKey: "team",
    bodyMarkdown: `**Settings → Users and teams → Invite** adds someone by email and role. They get a link that signs them in and joins them to this workspace at the role you chose.\n\n**Invitations expire.** The default is **7 days**, adjustable on the same page. Two things then happen on their own:\n\n- **A warning email** goes out to anyone whose invitation is inside its last **48 hours**, telling them how long is left and carrying the accept link. It is only recorded as sent if it actually left — a skipped send (no sending account configured yet, for instance) writes nothing, so the activity log never claims a reminder the invitee never got.\n- **A nightly job** marks anything past its date as *Expired*, and the Team page shows a distinct badge for it.\n\n**An expired invitation is not a dead end.** Use **Resend** on the member's row: it issues a fresh token with a new expiry and mails a new link. The person keeps the same seat and role — nothing needs deleting and recreating.\n\n**Accepting.** The link opens a page showing which workspace and role the invite is for, then signs the invitee in. The email on the invitation and the email they sign in with must match — if they do not, the page says which address the invite was sent to rather than silently joining the wrong person. That check is the reason a forwarded invite link cannot be used by whoever received it.\n\n**Somebody who already uses Velocity** accepts the same way: the link asks them to sign in, then to accept, and opens the workspace they joined. Their password does not change. Until they accept, the Team page shows them as *Invited*, with **Resend** beside them and **Copy invite link** under the three dots.\n\n**Setting a password later.** If someone joined through a sign-in provider and has no password, use **Send Password Setup**. It emails them a link to choose one. They stay a member throughout, and it does not change their role.`,
  },
  {
    slug: "offboarding-a-teammate",
    categorySlug: "team-admin",
    title: "Offboarding: deactivate, reassign, delete",
    summary: "What happens to a leaver's work, exactly what moves, and the one thing reassignment cannot fix.",
    readingTimeMinutes: 5,
    tags: ["team", "offboarding", "deactivate", "reassign", "admin"],
    pageKey: "team",
    bodyMarkdown: `When somebody leaves, **deactivate** them on **Settings → Users and teams**. Deactivation revokes access immediately — their session stops working, they cannot sign in again, and they disappear from assignment pickers — while keeping their history intact for reporting.\n\n**You must name someone to inherit their work.** The picker defaults to you. This is not a formality: their open work would otherwise point at a person who no longer exists in the product, and nothing else in Velocity ever repairs those columns.\n\n**Exactly what moves to the new owner:**\n\n| Moves | Scope |\n|---|---|\n| Leads, opportunities, accounts, contacts | all of them |\n| Campaigns and autonomous (ARE) campaigns | all of them |\n| Sequences they own **and** sequences assigned to them | both columns, they move independently |\n| Unfinished tasks | open work only |\n| Upcoming meetings | future only |\n\n**What deliberately does not move:** completed tasks and past meetings. Reassigning a finished task would rewrite the record of who actually did the work, and that is history rather than a workload.\n\n> ⚠️ **A meeting is not like the others.** Moving an upcoming meeting changes who owns it in Velocity. It does **not** move the calendar event off the leaver's calendar, and it does not recall the invitation already sitting in the attendee's inbox with the leaver's name on it. Velocity therefore clears the meeting's calendar link and its "invite sent" flag when it reassigns one — the new host genuinely does not have it in their calendar yet, and saying otherwise would be the comfortable lie. **Re-send those invites.**\n\n**Deactivate vs delete.** Deactivate is the normal path and is reversible — **Reactivate** restores access. Delete removes the membership row entirely and is not. Both reassign work; both refuse to remove the last super admin or the workspace owner.\n\n**Doing several at once.** Select multiple members and use **Bulk deactivate** — up to 50 at a time, with one inheritor for the batch. It skips anyone it is not allowed to touch (yourself, already-deactivated members, and anyone at or above your rank) and reports how many it skipped rather than failing the whole batch. If the batch would empty the last super-admin seat it refuses outright, before touching anything.`,
  },
  {
    slug: "notifications-and-alerts",
    categorySlug: "team-admin",
    title: "Notifications: what sends, and who decides",
    summary: "Eight events, an admin policy, and a personal switch that can only turn things down.",
    readingTimeMinutes: 4,
    tags: ["notifications", "email", "alerts", "settings", "admin"],
    pageKey: "notification-prefs",
    bodyMarkdown: `Velocity notifies on **eight events**, and both the bell and the emails come from the same list:\n\n| Event | In-app | Email |\n|---|---|---|\n| A new lead is routed to me | on | off |\n| A lead becomes Sales-Ready | on | **on** |\n| A deal I own moves stage | on | off |\n| One of my tasks is overdue | on | off |\n| Someone @mentions me | on | **on** |\n| Someone replies to an email we sent | on | – |\n| A contact, lead or company I know emails me | on | – |\n| Anyone else emails me | off | – |\n\n**Arriving emails.** The last three ring the bell only: the email itself is already in your mailbox. Newsletters, other mass mailings and no-reply addresses never ring, and *Anyone else* starts off because most of it is cold sales mail. Every email is still listed in the Inbox under **Mailbox**.\n\nThose are the **defaults** for a workspace that has never opened the page. All eight have a real dispatch site behind them — nothing in that list is a switch that does nothing.\n\n**Two levels, and they are not equal.**\n\n1. **The workspace policy** — *Settings → Notification policy* (under Workspace settings), admin only. This is the ceiling.\n2. **Your own preferences** — *Settings → Notifications* (under Personal settings). The page is titled **Notification Preferences**, and it opens inside Settings. Each event has one switch for the bell and one for email; change them and press **Save preferences**. You can **mute** an event your admin turned on. You cannot turn on one your admin turned off: that switch is greyed out. A personal setting that silently overruled a workspace decision would make the admin panel meaningless.\n\nNever having touched your own page means "follow the workspace" for every event — not "off".\n\n**Each event has two switches — bell and email are separate channels.** Muting the bell for *A deal I own moves stage* keeps its email copy coming (and the other way round), so "in-app but no email" is a real setting. Muting both simply silences the event for you.\n\n**Where alert emails come from.** The **System Sender** chosen in Settings, the same address as team invitations. With none chosen they use the Email delivery settings.\n\n**A different address for alerts.** Each member can set a **Notification email** at the top of the same page that differs from their sign-in address — useful if you want alerts going to a shared or monitored inbox.\n\n**Two deliberate asymmetries worth knowing**, because they explain surprises in both directions:\n\n- If the stored policy is missing or malformed, **in-app notifications still fire** (except for an event that starts off). A dropped notice is a lead nobody knows arrived; noise is something you can switch off.\n- In the same situation, **email does not send**. Email is a second copy of a notice that has already been written, so silence costs nothing — whereas mailing people from a workspace that never opened the settings page is not recoverable.`,
  },
  {
    slug: "membership-ended",
    categorySlug: "team-admin",
    title: "When a membership ends",
    summary: "Read-only for 30 days so you can export, then the workspace is due for deletion.",
    readingTimeMinutes: 2,
    tags: ["membership", "billing", "export", "read-only", "ended", "renew"],
    bodyMarkdown: `When a membership ends, every workspace on it, including the ones you made for clients, becomes **read-only for 30 days**. A band at the top of every page says until which day.

**What still works.** The workspace's super admins can open every page, read everything and download every export the app has. Members below super admin are locked out.

**What stops.** Nothing can be added, changed, sent or deleted, and all automatic work has stopped: campaigns, sequences, autopilots and enrichment. Our prospect databases stop too.

**Taking your data with you.** Press **Download everything** in the band at the top, or in Settings → Danger Zone. You get one ZIP file with every record as spreadsheets, your attachments, and the newest PDF of each quote and account brief. The exports on People, Leads, Pipeline and Reports work too. If you have several workspaces, download each one.

**The emails.** We write to the workspace's owner, and to the member who paid when that is someone else: once when the membership ends, once 7 days before the workspace is due for deletion, and once when it has been deleted.

**If you renew.** Everything opens again as you left it, automatic work included. A workspace you had archived yourself before then stays archived, and you can restore it.

**After 30 days.** The workspace is due for deletion. A person does that, not a timer, so it stays read-only until then, and a renewal still reopens it. Once it is deleted, its records, files and keys are gone and cannot be brought back. Your own sign-in stays: if you join again, you start with a new, empty workspace.

**An archived workspace is something else.** One a super admin archived by hand while the membership is running is not read-only for them and has no end date: see *Archiving, transferring and exporting*.`,
  },
  {
    slug: "danger-zone",
    categorySlug: "team-admin",
    title: "Archiving, transferring and exporting",
    summary: "The three super-admin-only actions, and which of them you cannot undo.",
    readingTimeMinutes: 3,
    tags: ["admin", "workspace", "export", "ownership", "danger-zone"],
    bodyMarkdown: `**Settings → Danger Zone** holds three workspace-level actions. All three are **super admin only** — being an admin is not enough, and the page will say so rather than failing quietly.\n\n**Transfer ownership.** Hands the workspace to another active member. Two things happen together: the owner column moves, and the new owner is **promoted to super admin**. Half of that would be a workspace whose owner cannot administer it. You cannot transfer to yourself, to somebody who is not a member, or to a deactivated member.\n\nThis is the deliberate way to move the owner seat, and it is what the product points you at when it refuses to delete the current owner — the owner is the standing recipient for everything the autonomous engines report when nobody is present.\n\n**Download everything.** One ZIP file with every record in this workspace as spreadsheets (CSV), your attachments, and the newest PDF of each quote and account brief. A large workspace can take several minutes, so keep the browser open. Keys, passwords and private links are left out, and so are your colleagues' own chats with the assistant and their saved searches. README.txt in the file explains the rest, and CONTENTS.txt lists how many rows each spreadsheet has. If CONTENTS.txt is missing, the download did not finish: run it again. Each download is recorded in the audit log. The per-member **export data** permission applies too, so it can be withheld from an individual super admin.\n\nThis is not the only export route. **Settings → Audit Log** has its own **Export CSV**, open to workspace **admins** rather than super admins only, and it honours the same **export data** permission — so an admin who can read the log on screen can still be refused the file. It downloads up to **2,000** matching entries, newest first, and says so when there were more. The file carries more than the page summarises: the before-and-after values for each change (truncated at 1,000 characters per side), the actor's name — including members who have since been deleted — the **IP address** and the **user agent**. Treat it as sensitive; it is the one artefact here that leaves with somebody's laptop.\n\n**Archive workspace.** Enforced, and reversible: archiving locks every member below super admin out and freezes all autonomous activity — campaigns, sequences, autopilots and enrichment stop sending and spending. No data is deleted. A super admin keeps access and can **Restore workspace** from the same card at any time; the engines resume on their next run. A workspace that closed because its membership ended is different: it is read-only, and renewing the membership is what reopens it (see *When a membership ends*).\n\n**Remove sample data.** New workspaces are seeded with demo records so every page has something to show — fictional companies, contacts, leads, deals, a "[Demo]" outbound campaign. This button deletes all of it, shows you exactly what it found before it arms, and leaves your own data untouched. It is permanent, it is audited, and the samples never re-seed afterwards.`,
  },
  {
    slug: "onboarding-first-week",
    categorySlug: "getting-started",
    title: "Onboarding: from empty workspace to first meeting",
    summary: "The setup steps in the order they unblock each other, and how to know each one worked.",
    readingTimeMinutes: 6,
    tags: ["onboarding", "setup", "getting-started", "checklist"],
    bodyMarkdown: `Velocity works as a chain: connections feed sourcing, sourcing feeds enrichment, enrichment feeds scoring and copy, and everything the machines want you to look at lands in one panel on Home. Set it up in that order and each step proves the one before it.

## 1. Connect the accounts (Settings)

- **A mailbox or SendGrid** — *Settings → Mailboxes*. Nothing sends without one. If you use SendGrid, press **Test key** and believe it: it verifies both the key and the Mail Send permission.
- **LinkedIn** — *Settings → Social accounts*. Powers profile enrichment, photos, job-change detection and Social outreach, all through the authorized vendor connection with a daily lookup budget (about 100/day).
- **Microsoft 365** (if your admin has configured it) — the Connected Accounts card. One connect gets calendar sync, OneDrive files on records, and OneNote.
- **Verification credits** — *Settings → Data sources*: a Reoon key for email verification, and optionally keys of your own for prospect sources. On a membership plan, prospect data is included up to the plan's monthly number, shown at the top of that page, so your own data keys are optional (see *Prospect data included with your plan*). With your own key for a source that verifies addresses, it gives a second opinion when Reoon cannot decide an address or its check fails, never over a verdict Reoon did give; the switch is on that key's card. On a membership plan, **Prospect source** at the top of the same page is where an admin chooses the one source the workspace finds people through (Source 1, Source 2…, each with whether it has room this month); it can be changed at any time. A workspace with no plan picks a **Primary prospect source** instead, tried first, with the others as fallbacks.

## 2. Clear the demo, keep your bearings

*Settings → Danger zone → Remove sample data* deletes the fictional records of a workspace made with **Add sample data** on, its sample campaign included — it lists what it found before you press, and the samples never come back. Do this before importing so you never mistake a demo row for a real one.

## 3. Get people in

Three doors, use any or all:

- **Import a CSV** — *Find → Data tools*, the **Import contacts** tab. Column mapping is exact-match and refuses duplicates; required fields are enforced per destination, so a bad file fails loudly at mapping time rather than quietly at send time.
- **Find new people** — *Find → People*, the **Net new** tab: look up a person or company by name, search the prospect databases by role, company and place, or run web discovery and LinkedIn search. Each search asks before it spends.
- **Let a campaign source itself** — an Autonomous Revenue Engine campaign (*Engage → Campaigns*) discovers prospects on its own once its queue runs low; pick which sources it may use on the campaign's **Sources** tab.

## 4. Enrich and score

Select people on *Find → People* and run **Enrich ▾ → Enrich fully (all sources)**: LinkedIn profile data on file, company-name-to-domain resolution, a prospect-database email lookup, pattern+verification, and a site scrape, reconciled field-by-field with a provenance ledger (the "Data sources" chips in a person's drawer show where each fact came from). Profiles and photos ride an async LinkedIn pass and appear when they land.

Then open **Lead Scoring** (click **Search…** at the top of the sidebar and type its name, or find it on **All tools** under Settings and help), make sure a fit model is installed and primary, and press **Recompute all** (admins). Scores read the enriched company, title and domain fields, so recompute after any big enrichment wave.

## 5. Choose your autonomy

The **Autopilots** page is every dial in one place. It is in the sidebar under *Automate and measure*. Each autopilot is **Off / Approve / Auto**:

- **Approve** means the work happens and queues for a human — nothing reaches a prospect.
- **Auto** means it executes unattended.

A sane starting posture: everything that only *does work* (tasks, deals, enrichment sweeps, job-change detection, the inbound chat agent) on Auto; everything that *sends* (meetings, conversation replies, social touches, chat follow-up email, and the engine's own releases) on Approve until you have read a week of its output and trust it.

## 6. Open the inbound doors

- **Your booking link** (*Close → Meetings*) — check the timezone before sharing it; it defaults to UTC.
- **The chat agent** (*Inbound → Chat agents*, admin) — write down what it is allowed to know, start it on Approve, read transcripts, then promote it.
- **Landing pages** (*Inbound → Landing pages*, admin) — capture forms feed straight into leads and the CRM bridge.

## 7. Learn the two habits

Press **Ctrl+K** anywhere to find a person, a company or a lead by name, company or email address, or to jump to any tool. And make *Home* your first stop each morning — its attention panel is the single list of everything waiting on a human: AI drafts, engine approvals, unhandled replies, proposed meetings, draft tasks, paused campaigns. If that panel is empty, the machines are handling the rest. The companion article *The operating rhythm: daily, weekly, monthly* turns this into a schedule.`,
  },
  {
    slug: "operating-rhythm",
    categorySlug: "playbooks",
    title: "The operating rhythm: daily, weekly, monthly",
    summary: "What to check every day, what only needs a weekly look, and the monthly housekeeping that keeps the engines honest.",
    readingTimeMinutes: 5,
    tags: ["routine", "playbook", "daily", "weekly", "monthly", "operations"],
    bodyMarkdown: `Velocity's autopilots are built so the product runs while you are elsewhere. What that buys you is not "no work" — it is work compressed into a short, predictable review. This is that review.

## Daily — about ten minutes

1. **Open Home.** The attention panel is the one aggregator of everything waiting on a human. Work it top to bottom:
   - **AI drafts** — approve, edit, or discard outreach the engines wrote (*Emails → Needs review*).
   - **Engine approvals** — release the day's batch if your engine runs in batch-approval mode. This is the gate outbound sends wait behind.
   - **Replies to answer** — a human answer within a day is worth more than any sequence step. Handling a reply also stops the sequence for that person.
   - **Proposed meetings** — confirm times the Meeting Autopilot suggested.
   - **Draft tasks** — accept or dismiss the next-best-actions.
2. **Glance at Inbox → Replies** for anything the classifier flagged but could not act on.
3. **Check today's meetings** (*Close → Meetings*) — prep notes live on the meeting record.

The number and the cards are what came in during the last 30 days. Anything that has waited longer is named on one line underneath, with a link to each queue, and paused campaigns are listed there too: clear those when you have a moment.

If the panel is empty, you are done. That is the system working, not something you missed.

## Weekly — about thirty minutes

- **Performance** (the **Campaign results** tab of Analytics): which subject lines and hooks are winning, which A/B variants got promoted, reply and meeting rates per campaign. Kill or rewrite what is losing; the optimisation autopilot tunes within limits, but retiring a whole angle is a human call.
- **Sequences** (*Engage → Sequences*): enrollment counts and stuck steps.
- **Data health** (*Find → Data tools* and the sweep card): what the last sweeps found, credits spent, how many prospects still lack an email or a company. The People list self-heals blanks as you browse it, and the backfills run on their own schedule — what you are checking for is a stall, not doing the work yourself.
- **Pipeline** (*Close → Pipeline*): stage-by-stage review; the Deal Autopilot advances what it can and flags what it cannot.
- **Workflow suggestions** (the Autopilots page): the AI proposes new automation rules from what it sees; adopt the ones that describe something you actually do.

## Monthly — an hour, calendar it

- **Budgets.** Check the LLM token usage card and set or adjust the **Monthly AI budget** (tokens, not dollars; 0 means unlimited). Verification and email-lookup credits reset on their own monthly cycles with no rollover — if a cycle ended with credits unspent, raise the sweep's daily cap; if it ran dry early, lower it.
- **Recalculate lead scoring** (Lead Scoring → **Recompute all**) — a month of enrichment has changed the fields the model reads.
- **Prune.** Archive campaigns that finished, retire sequences nobody enrolls into, and clear lists that served their purpose.
- **Autonomy review** (*Autopilots*): anything that spent a clean month on Approve with you approving everything unchanged is a candidate for Auto. Promote one dial at a time, not all of them at once — you want to notice which change caused whatever changes.
- **Export a backup** (*Settings → Danger zone → Export*) if your compliance posture wants an offline copy of record counts.

The pattern underneath all three cadences is the same: the machines act, the attention panel confesses, and your job is to read the confession — daily for sends, weekly for trends, monthly for budgets and trust.`,
  },
  // 2026-11-15: articles for pages that had none, each written against the
  // page's own component, and for features no article mentioned (dashboard
  // filters, the fiscal-quarter forecast, the What's Working filters). The
  // pageKey is the key the page's route resolves to (Elsie's ROUTE_PAGE_KEYS,
  // else the first path segment), so the "?" drawer lists it on that page.
  {
    slug: "engine-status",
    categorySlug: "team-admin",
    title: "Engine status: is everything running?",
    summary: "An admin page showing each background engine's last run, this workspace's queues, errors people met and slow queries.",
    readingTimeMinutes: 2,
    tags: ["admin", "engine status", "health", "monitoring", "queues", "errors", "stuck"],
    pageKey: "engine-status",
    bodyMarkdown: `**Engine status** answers one question: is everything running? It is for admins. It has no row in the sidebar sections: click **Search…** at the top of the sidebar and type Engine Status, or open **All tools** and find it under Settings and help.

The page reads the numbers once when it opens. Press **Refresh** to read them again. It does not update on its own.

**Engines.** One row for each background engine, counted since the server last started: its state, when it last ran, how long that took, its last success, and its runs, failures and skipped overlaps. The state is **OK**, **Running**, **Failing** or **Not run yet**. A failing engine shows its last error under its name.

**Queues in this workspace.** What is waiting, what is due now, what is stuck, what failed today, and the oldest item still due. Steps of a campaign or sequence that isn't running are **On hold**: they count as waiting, not as due. The queues are approved emails waiting to send, sequence enrolments, Revenue Engine steps, background jobs and LinkedIn lookups. Each row says which engine works through it.

**Automatic tasks today.** Each source of automatic tasks files at most its daily cap, which is set on the Tasks page. The table shows how many each source filed, its cap, and how many were held back for tomorrow.

**Errors people met this week.** What went wrong for people in this workspace in the last 7 days, the same errors grouped: how often, how many people met it, when it last happened and where. **Failed on the server** means Velocity could not do what was asked. **Failed for a visitor** means the same for somebody on your booking page, a form, a landing page, your website chat, an invitation, an agreement or a proposal; the workspace's owner is also told in the bell, at most once a day for each place. The others happened in somebody's browser. The same failure for the same person counts once in five minutes on the server. Super admins can open the details to pass on to support.

**Slow database queries.** How many queries ran slower than the threshold since the server started, and how long the slowest took. A super admin also sees the ten slowest, worst first, with how often each one was slow.

**How to use it.** When something looks stuck, such as emails not going out or a campaign not moving, look here first. A **Failing** engine or a growing **Due now** number shows where the problem is. If the engines say **OK** and the queues are empty, the hold-up is somewhere else: a paused campaign, a daily cap, or the send window.`,
  },
  {
    slug: "quota-targets",
    categorySlug: "crm-pipeline",
    title: "Quota: targets and attainment",
    summary: "Set a revenue, deal and activity target for each rep and period, and see how far each has got.",
    readingTimeMinutes: 2,
    tags: ["quota", "targets", "attainment", "forecast", "managers"],
    pageKey: "quota",
    bodyMarkdown: `**Quota Management** holds a revenue, deal and activity target for each team member, and shows how far each has got. Open it from **Quota Management** on the strip under the header of Analytics, Reports, Dashboards and Forecast, or from **Set targets on Quota** on the Forecast page.

**Set a target.** Managers and admins set targets. Pick the month at the top right, press **Add Target**, choose the **Team Member** and the **Period Type** (Monthly, Quarterly or Annual), and fill in **Revenue ($)**, **Deals** and **Activities**. Add Target does not overwrite a target that already exists for that person and period. To change one, use the pencil on its card. The member and the period type cannot be changed on an existing target. The bin deletes a target after a confirm. Deals and activities are not touched.

**Read attainment.** Each card shows the three targets and, under **Attainment**, a bar for each with the actual figure and the percentage. Revenue and deals count won deals by the date they were won. Activities are the ones that member logged. The figures are worked out each time you open the page.

**Fiscal periods.** Quarterly and annual targets follow the workspace's fiscal year, which is set in Settings → Workspace overview under **Fiscal calendar & currency**. A quarterly target is stored once for its quarter, and it shows whichever month of that quarter you pick.

**Where the targets are used.** The **Quota pacing** table on the Forecast page compares each rep's closed and Commit amounts with these targets. See "The Forecast page".`,
  },
  {
    slug: "territories",
    categorySlug: "crm-pipeline",
    title: "Territories and account routing rules",
    summary: "Group accounts into territories and give each new account a territory and an owner by rule.",
    readingTimeMinutes: 2,
    tags: ["territories", "routing", "accounts", "lead routing", "owners"],
    pageKey: "territories",
    bodyMarkdown: `**Territories** group accounts and give each group a rep. Open the page from the **Territories** link under the header of Lead Scoring or Lead Routing. Managers and admins can change it. Everyone else can read it.

**Territories.** Press **New territory** and give it a name. A territory does nothing until a routing rule assigns accounts to it. Each row says how many routing rules assign it. The pencil renames it; its accounts and rules stay with it.

**Routing rules.** Press **New routing rule** and fill in:

- **Rule name** and **Priority**. A lower number is checked first.
- The conditions: **Industry equals**, **Country/region equals**, **State equals** and **Company name contains**. A blank condition matches anything, and text matches ignoring case.
- **Assign to territory** and **Assign to owner**.

The pencil on a rule changes it. A change applies to accounts created from then on.

The first rule that matches wins.

**When the rules run.** A rule gives a new account its territory and owner when the account is created. That includes an account created by converting a lead. Lead Routing's Geography and Industry rules take their owner from these rules.

**Deleting.** Both deletes ask first. When a rule is deleted, accounts it would have matched go to the next rule that matches, or stay with whoever creates them. When a territory is deleted, rules that assigned it keep their owner and stop assigning a territory, and accounts in it are left with no territory and keep their owner.`,
  },
  {
    slug: "custom-fields",
    categorySlug: "settings-account",
    title: "Custom fields",
    summary: "Add your own fields to leads, contacts, accounts and opportunities.",
    readingTimeMinutes: 2,
    tags: ["custom fields", "settings", "crm", "fields", "admin"],
    pageKey: "custom-fields",
    bodyMarkdown: `**Custom fields** add your own fields to leads, contacts, accounts and opportunities. Open **Settings → Custom fields**, under Data management. Admins create, edit and delete fields. Everyone can fill them in on a record.

**Add a field.** Choose the record type, then press **Add Field** and fill in:

- **Entity Type**: lead, contact, account or opportunity.
- **Label**: the name people see, for example Contract Value.
- **Field Key**: a short name in lower case with underscores, for example contract_value. It cannot be changed after the field is created.
- **Field Type**: text, number, date, boolean, select, multiselect or url. For select and multiselect, type each option and press **Add**.
- **Required**, **Show in list view** and **Sort Order**.

**Fill it in.** Custom fields appear in a **Custom fields** card on the record: a lead's page, a deal's page, a company's page (account fields), and a person's page when that person is linked to a contact (contact fields). Change the values and press **Save** on the card.

**Edit or delete.** The pencil edits a field's label, type, options and switches. The bin deletes the field after a confirm. Deleting a field removes its stored values from every record of that type, and it cannot be undone.`,
  },
  {
    slug: "snippet-library",
    categorySlug: "sequences-email",
    title: "The Snippet Library",
    summary: "Reusable pieces of email text you copy into an email, a template or a sequence step.",
    readingTimeMinutes: 2,
    tags: ["snippets", "email", "templates", "copy", "ai generate"],
    pageKey: "snippets",
    bodyMarkdown: `The **Snippet Library** keeps reusable pieces of email text: an opener, a value statement, a closing line. Open it from the **Snippet Library** link under the header of the Email Builder.

It is a library you copy from. No email composer has a snippet menu or a slash command yet, so a snippet gets into an email when you copy it there.

**Create a snippet.** Press **New Snippet**, give it a **Name**, pick a **Category** (Opener, Value Prop, Social Proof, Objection Handler, Call to Action, Closing or P.S.) and write the **Content**. The tags under the box insert personalisation tokens such as {{firstName}}, {{company}} and {{senderName}}.

**AI Generate.** In the same dialog, **AI Generate** drafts a snippet for the chosen category. If your workspace has a Researched or Verified research sector, a dropdown beside the button lets you pick one, and the draft is written for that sector. It reads **No research sector** until you choose.

**Use a snippet.** Search by name, or filter with **All categories**. Press the copy button on a card, then paste the text into your email, template or sequence step. The pencil edits a snippet and the bin deletes it after a confirm.`,
  },
  {
    slug: "prompt-templates",
    categorySlug: "settings-account",
    title: "Prompt Templates (removed)",
    summary: "Prompt Templates was removed on 7 December 2026: no AI feature read them. Brand voice shapes how the AI writes.",
    readingTimeMinutes: 2,
    tags: ["prompt templates", "ai", "prompts", "library"],
    pageKey: "prompt-templates",
    bodyMarkdown: `**Prompt Templates was removed on 7 December 2026.** It was a library of AI prompts you could write and keep, but no AI feature read them: the email writers, research and the ICP agent always used their own built-in prompts. The old address opens **Settings → Brand voice**. Templates you saved were not deleted; they are kept in your workspace's data.

**To change how the AI writes**, use:

- **Brand voice** (Settings → Brand voice): the tone, and up to 50 words each to use or avoid. Every AI writer reads it. Sender names, signatures and the brand colour have their own pages, linked from there.
- **Knowledge base** (Settings → Knowledge base): product and pricing facts.
- **Research**: markets, personas and the ICP the writers draw on.
- Each campaign's **sequence prompt**: the voice and do-not list for that campaign.`,
  },
  {
    slug: "are-approvals-queue",
    categorySlug: "are",
    title: "The Approvals queue: every campaign in one list",
    summary: "Approve or reject the prospects waiting for a decision in any Revenue Engine campaign, without opening each campaign.",
    readingTimeMinutes: 3,
    tags: ["are", "approvals", "campaigns", "prospects", "approve", "reject"],
    pageKey: "are",
    bodyMarkdown: `**Approvals** lists every enriched prospect waiting for a decision, in every Revenue Engine campaign. Open it from the **Approvals** link under the header of any Revenue Engine page, or from the engine approvals row on Home.

Each row shows the person's ICP score, name, title and company, then their campaign, its status and the source that found them. Click the campaign name to open that person inside the campaign. A person whose earlier sequence was canceled is marked **Back for review**.

**Approve or reject one.** Use the **Approve** and **Reject…** buttons on the row. Approve on a row acts at once, without a confirm.

**Filters.** Narrow the queue by **Campaign**, **ICP score at least**, **Source** and **Kind**. Kind is **All waiting**, **New**, or **Back after a canceled sequence**. The search box matches name, email, company and title.

**Approve or reject several.** Tick the rows, or tick the box above the list to select everyone on the page. Then press **Approve** or **Reject…** in the bar that appears. Approve asks you to confirm. Reject asks for a reason, with the same reasons a campaign's own Prospects tab offers.

**Approve by score.** Set a number beside **Approve everyone waiting who scores at least** and press **Count and approve…**. Velocity counts first. The confirm says how many people match and in which campaigns, and it approves no more than that count. The other filters apply too. If more than 2,000 people match, raise the score or narrow the filters.

**What approving does.** Approving queues each person's sequence. It sends nothing by itself. Each campaign writes the sequences and sends them on its own cadence, inside its daily cap and the send window. Nothing is sent from a paused or draft campaign, or while outbound is paused for the workspace.

You can still approve inside one campaign, on its Prospects tab. This page saves opening each campaign in turn.`,
  },
  {
    slug: "whats-working",
    categorySlug: "are",
    title: "Campaign results: measured outcomes",
    summary: "Which campaign steps, sources and replies produce meetings, with filters by campaign and date and a CSV export.",
    readingTimeMinutes: 2,
    tags: ["are", "performance", "whats working", "analytics", "filters", "export"],
    pageKey: "are",
    bodyMarkdown: `**Campaign results** (called What's Working until December 2026) reports the measured results of the Revenue Engine: which campaign steps, sources and replies produce meetings. Open **Analytics** in the sidebar and click its **Campaign results** tab, or use the **Campaign results** link under the header of any Revenue Engine page.

The numbers are reported as measured. Nothing is estimated or projected, so an empty page means nothing has happened yet.

**Filters.** At the top of the page:

- **Campaign**: **All campaigns**, or one campaign. Archived campaigns are in the list too, marked "(archived)", because a finished campaign's results still count.
- **Dates**: **All time**, **Last 7 days**, **Last 30 days**, **Last 90 days** or **Custom range**. Custom range shows a **From** and a **To** date.

Days are counted in the workspace's time zone, which the page names beside the filters.

**Export CSV.** The button at the top right downloads what the page shows, with the current filters.

**Sequences are counted apart.** Email sent from the Sequences page is shown in its own table and is not part of the Revenue Engine numbers. The campaign filter does not apply to that table. The dates do.

**Recommendations.** The page also lists the optimisation recommendations, with their own Off, Approve, Autonomous dial. Applying a change edits your live sequences, and each applied change can be undone from the history.`,
  },
  {
    slug: "research-pipeline",
    categorySlug: "prospecting",
    title: "The AI Research Pipeline",
    summary: "Run five AI stages for one contact, from research to a finished draft that waits for your review.",
    readingTimeMinutes: 2,
    tags: ["research pipeline", "ai", "drafts", "email", "contact"],
    pageKey: "research-pipeline",
    bodyMarkdown: `The **AI Research Pipeline** writes one researched email for one contact. It is separate from the **Research** page, which holds your markets and sectors.

Open it from the draft tools in the Emails drawer: the link **Open the Research Pipeline**.

**Start a run.** Under **Start New Pipeline**:

1. **Contact**: pick who the email is for.
2. **Outreach Goal**: say what you want, for example booking a discovery call.
3. **Tone**: Concise, Warm, Formal or Punchy.
4. Press **Run Pipeline**. A confirm says how many AI calls the run makes and about what they cost. The run starts when you confirm.

**The five stages.** Each one shows on the page as it finishes:

1. **Prospect Research**: the company and the person.
2. **Signal Detection**: recent triggers and buying signals.
3. **Angle Generation**: angles ranked by relevance.
4. **Draft Candidates**: three subject and body variants.
5. **Final Selection**: the best variant.

**What you get.** **Generated Draft** shows the subject and body, and **Stage Details** keeps every stage's output. The draft goes to the Email Drafts queue (Emails → Needs review) and waits there. Nothing is sent until you review and send it.

**Recent Pipelines** lists earlier runs with their status. Click one to open it again.`,
  },
  {
    slug: "tour-builder",
    categorySlug: "team-admin",
    title: "The Tour Builder",
    summary: "Create and edit the guided tours your team sees in the Help Center and on first visits to a page.",
    readingTimeMinutes: 3,
    tags: ["tours", "tour builder", "onboarding", "admin", "help"],
    pageKey: "tour-builder",
    bodyMarkdown: `The **Tour Builder** is where admins create and edit guided tours. Tours appear in the Help Center, in the Help drawer's tours tab, and as an offer when someone first visits a page. Open it from **Settings → Tour builder**, or from **Build a tour** at the bottom of the Help drawer.

**Create a tour.** Press **New Tour** and fill in **Tour Details**:

- **Tour Name** and **Description**.
- **Type**: Onboarding, Feature, What's New or Custom.
- **Trigger Page Key**: the page the tour belongs to, for example sequences. The tour is offered on that page.
- **Est. Minutes**.
- **Status**: Draft or Published. Only a published tour is shown to the team.

**Add steps.** Press **Add Step**. Each step has:

- A target: **data-tour-id (preferred)** or a **CSS Selector (fallback)**.
- **Step Title** and **Body (Markdown)**.
- **Visual Treatment**: Spotlight, Pulse ring, Arrow pointer or Coach mark.
- **Advance Condition**: Next button click, Target element clicked, Form field filled or Route changed.

Use the arrows on a step to move it up or down. Press **Save Tour** when you are done.

**Record steps instead of typing them.** Press **Start recording**, then click through the app. Each click captures the element you clicked. Press **Stop**, then **Copy JSON**, and paste the steps into a new tour.

**Your edits are kept.** The tours that ship with Velocity are refreshed when Velocity is updated. A tour you have edited or deleted is left as you made it.`,
  },
  {
    slug: "scim-provisioning",
    categorySlug: "team-admin",
    title: "SCIM provisioning",
    summary: "Let your identity provider add and deactivate members for you.",
    readingTimeMinutes: 2,
    tags: ["scim", "provisioning", "okta", "azure ad", "identity provider", "admin", "team"],
    pageKey: "scim",
    bodyMarkdown: `**SCIM provisioning** lets your identity provider (Okta, Azure AD or any other that speaks SCIM 2.0) add and deactivate members in this workspace for you. It is for admins. Open it from the **SCIM Provisioning** link under the header of the Team page.

**Connect a provider.**

1. Press **New provider** and give it a name, for example Okta production.
2. Velocity shows a **bearer token** once. Copy it then: it is not shown again.
3. In your identity provider, enter the **Base** address shown under **SCIM endpoints** and the token as the SCIM bearer credential.

**What it supports.** Users can be listed, created, updated and deleted. Groups can be read. Removing a user in your identity provider **deactivates** their membership here, the same as deactivating them on the Team page, so their history is kept. Marking them active again brings them back.

**Manage a provider.** Each provider has a switch to turn it on or off. **Rotate** issues a new token: the old one stops working at once, so update your identity provider straight away. The bin deletes the provider, which stops provisioning from it for the whole workspace and cannot be undone.

**Recent SCIM events** lists the latest requests your identity provider made, so you can see whether it is reaching Velocity.`,
  },
  {
    slug: "mindmaps",
    categorySlug: "crm-pipeline",
    title: "Mindmaps",
    summary: "Freeform canvases for planning, with nodes you can turn into tasks and notes.",
    readingTimeMinutes: 2,
    tags: ["mindmaps", "planning", "canvas", "tasks", "notes"],
    pageKey: "mindmaps",
    bodyMarkdown: `**Mindmaps** are freeform canvases for working out an idea or a plan. Open the page with **Search…** at the top of the sidebar, or on **All tools** under Automate and measure.

**Create a map.** Press **New Mindmap** and name it. The menu on a map's card renames or deletes it. Deleting cannot be undone.

**Build it.**

- Use the buttons above the canvas to add a **Topic**, **Subtopic**, **Idea**, **Task Node** or **Note Node**. Double-clicking the canvas also adds a topic.
- Drag a node to move it. Drag from a node's handle to another node to connect them.
- Click a node to open **Node Properties**, where you edit its **Label**, **Notes** and colour.

**Turn a node into work.** In Node Properties, **Create Task from Node** makes a real task (title, description, due date and priority) and links it to the node. **Create Note from Node** makes a note in the same way.

**Saving.** The map saves on its own every 15 seconds while it has changes, and **Save** saves it now. If the map was saved somewhere else after you opened it, Velocity says so and asks which version to keep: **Load the saved version** or **Keep mine**.`,
  },
  {
    slug: "linkedin-enrichment-import",
    categorySlug: "prospecting",
    title: "Import LinkedIn profile URLs",
    summary: "Paste or upload a list of LinkedIn profile URLs, match them to People, and review the uncertain ones.",
    readingTimeMinutes: 3,
    tags: ["linkedin", "enrichment", "import", "csv", "urls", "people"],
    pageKey: "data-enrichment",
    bodyMarkdown: `The **LinkedIn enrichment** page takes a list of LinkedIn profile URLs, looks each profile up through your connected LinkedIn account, and matches it to a person in People. Open it from Data tools with **Automate Enrichment → Import LinkedIn URLs**, from People with **Import → Enrich from LinkedIn**, or on **All tools** under Find.

It needs a connected LinkedIn account. Until one is connected the page says LinkedIn enrichment isn't ready and tells you what to connect.

**Add the URLs.** Under **Add LinkedIn URLs**, paste one profile URL per line, or press **Upload CSV**. For a CSV, choose which column holds the profile URLs, and check the preview. A row with no URL, or one that is not a profile URL, is left out.

A batch takes up to 1,000 rows. A longer file is imported a slice at a time, and the page offers each slice.

**Validate & import**, then **Run enrichment.** Managers and admins press **Validate & import** to create the batch. The page reports how many rows are valid. Then **Run enrichment** queues the lookups. They run at the pace your LinkedIn limits allow, so a large batch carries on the next day. **Retry** queues failed rows again.

**Review the results.** Each row shows whether it matched. For an uncertain match, choose to match an existing person, **Create new**, or **Skip**. Uncertain and conflicting matches from other enrichment runs are listed on this page too, with the same choices.

**Daily change check.** People who have been enriched are checked once a day, in working hours, for a new title or company. The card shows the last check, and an admin can start one now.

For enrichment from a single person or a People selection, and for job-change alerts, see "LinkedIn enrichment & job-change alerts".`,
  },
  {
    slug: "custom-dashboards",
    categorySlug: "crm-pipeline",
    title: "Dashboards and their filters",
    summary: "Build your own dashboards from widgets, narrow them with the filter bar, and schedule one to email itself.",
    readingTimeMinutes: 3,
    tags: ["dashboards", "filters", "widgets", "date range", "owner", "stage", "source", "schedule"],
    pageKey: "dashboards",
    bodyMarkdown: `**Dashboards** (open **Analytics** in the sidebar, then its **Dashboards** tab) are boards of widgets you arrange yourself. This is a different page from Home's **Pipeline** view, which used to be called the Dashboard.

**Build one.** Press the **+** beside **Dashboards** in the list on the left to create a dashboard, then press **Add widget**. Give the widget a title and pick its type: a chart (line, bar, area, pie, donut, funnel and more) or a widget such as a KPI card, leaderboard, activity feed, goal progress bar or pipeline stage breakdown. Press **Customize** to drag widgets, resize them, rename or remove them, and rename or delete the dashboard. Press **Done editing** when you finish. The numbers are worked out each time the dashboard loads.

## The filter bar

The filter bar sits above the widgets of the open dashboard and narrows what they show.

- **Date range**: **Today**, **Last 7 days**, **Last 30 days**, **Last 90 days**, **Year to date** or **All time**. For other dates press **Custom** and set **From** and **To**. Days are counted in the workspace's time zone.
- **Owner**: **All owners**, or one team member.
- **Stage**: **All stages**, or one stage of your pipeline.
- **Source**: **All sources**, or one lead source. This is the source of the lead a deal was converted from.

When a filter is on, a badge shows how many are active. The **x** beside it clears them all. Filters are not saved. Reload the page and it is back on **All time** with no other filter.

**Schedule an email.** With a dashboard open, press **Schedule**, choose **Daily**, **Weekly** or **Monthly**, and enter the recipients. The schedule is listed under **Scheduled exports**, where you can pause it or send it now.

Dashboards is a tab of **Analytics**, beside Overview, Campaign results, Reports and Quota. Email numbers are the Email section at the foot of Overview, and the forecast is on **Pipeline**, under **Forecast**.`,
  },
  {
    slug: "forecast-page",
    categorySlug: "crm-pipeline",
    title: "Forecast: the call and the weighted pipeline",
    summary: "Pipeline's Forecast view: Closed, Commit, Best case and Pipeline for one fiscal period, with quota pacing and the deals behind the numbers, then the weighted pipeline.",
    readingTimeMinutes: 3,
    tags: ["forecast", "fiscal quarter", "commit", "best case", "quota", "pacing", "pipeline"],
    pageKey: "forecast",
    bodyMarkdown: `**Forecast** (open **Pipeline** in the sidebar, then switch from **Board** to **Forecast**) shows what you expect to close. It is Velocity's one forecast: until 7 December 2026 there was a separate Forecast page as well, and its old address opens this view. At the top is the **Forecast call** for one fiscal period. Reps see their own deals. Managers and admins see the team.

**Pick the period.** The switch beside **Forecast call** has **This quarter**, **Next quarter** and **This year**. Quarters are your fiscal quarters. An admin sets the month the fiscal year starts in, and the currency, in Settings → Workspace overview under **Fiscal calendar & currency**. The period and the currency are named above the numbers.

**The six numbers.**

- **Closed**: won in the period.
- **Commit**: open deals marked Commit, or with a win probability of 90% or more.
- **Best case**: Commit plus Best case, or 50% or more.
- **Pipeline**: the rest that is still open.
- **Omitted**: open deals called out of the period.
- **No close date**: open deals that are not counted until they have a date.

**Set a deal's category.** The deals behind the numbers are listed under the call. In the **Category** column choose **Pipeline**, **Best case**, **Commit** or **Omitted**. Leave it on **By win %** and the deal is placed by its win probability. A deal's owner sets their own call. A manager can change a rep's call, and the row then shows **Override**, who changed it, when, and what it was before.

**Quota pacing.** For each rep with a target: the target, what is closed, closed plus Commit, and what was expected by now given how much of the period has gone. The status reads **Attained**, **Ahead of pace**, **On track with Commit**, **Behind** or **No target**. If there are no targets, the link **Set targets on Quota** opens the Quota page. See "Quota: targets and attainment".

**The weighted pipeline.** Under the call, **Weighted pipeline** takes the deals on the board's filters (pipeline, owner, close date), weights each by its win probability, and shows the totals by close month and by stage. You can filter it by stage, and **Generate** writes AI commentary on it. The call above follows fiscal periods and categories; the weighted pipeline follows the board.`,
  },
  // The Operator's Manual (2026-09-08): every page, the data model, the engine,
  // the autopilots, and the daily / weekly / monthly routines, in their own
  // category. Lives in seedHelpOperatorManual.ts so this file stays navigable.
  ...OPERATOR_ARTICLES,
];

/* ─── Tours ──────────────────────────────────────────────────────────────── */

type StepSeed = {
  title: string;
  bodyMarkdown: string;
  targetDataTourId?: string;
  /** Defaults to the tour's route when omitted. */
  routeTo?: string;
  visualTreatment: "spotlight" | "pulse" | "arrow" | "coach";
  advanceCondition: "next_button" | "element_clicked" | "route_changed";
};

type TourSeed = {
  name: string;
  description: string;
  type: "onboarding" | "feature" | "whats_new" | "custom";
  estimatedMinutes: number;
  /** Bare first-path-segment key (matches routeToPageKey in HelpDrawer). */
  pageKey: string;
  /** Default route used for steps that don't override routeTo. */
  route: string;
  roleTags: string[];
  steps: StepSeed[];
};

export const TOURS: TourSeed[] = [
  // Onboarding variations. One route in is not enough: a rep and an admin
  // need different first sessions, and returning users need neither.
  {
    name: "Meet Elsie",
    description: "Your guide and assistant: how to open her, what she does, and how to stop her tour offers.",
    type: "onboarding",
    estimatedMinutes: 1,
    pageKey: "elsie",
    route: "/v2/home",
    roleTags: ["sdr", "admin"],
    steps: [
      { title: "I'm Elsie", bodyMarkdown: "I'm the guide and assistant built into Velocity. Ask me about your own data, ask to be shown around a page, or tell me what you want done. I act only after you confirm.", routeTo: "/v2/home", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "One button, on every page", bodyMarkdown: "This button opens me anywhere, and so does Ctrl+J. One conversation follows you from page to page.", targetDataTourId: "assistant-button", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "I offer a tour once", bodyMarkdown: "When you land on a page I have a tour for, I offer it once, never twice for the same page in a session. To stop the offers, open me and switch Tour offers off at the top of my panel. The setting lives on your account, so it follows you to every device.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Everything is replayable", bodyMarkdown: "Nothing here is one-shot. Every tour lives in the Help Center under Tours, so dismissing one now costs you nothing later. You can also ask me to show you something and I will hand you the tour.", targetDataTourId: "help-button", visualTreatment: "pulse", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Your First 15 Minutes",
    description: "The shortest path from empty workspace to a booked meeting.",
    type: "onboarding",
    estimatedMinutes: 5,
    pageKey: "first-run",
    route: "/v2/home",
    roleTags: ["sdr"],
    steps: [
      { title: "What good looks like", bodyMarkdown: "By the end of this you will have a list worth working, one sequence running, and a way for interested people to book time with you. Everything else can wait.", routeTo: "/v2/home", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "1. Connect your mailbox and calendar", bodyMarkdown: "Nothing sends and nothing books until these are connected. It is the single most common reason a new workspace looks broken.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "2. Get people in", bodyMarkdown: "People → Net new finds them, Import brings a list you already have, and the Revenue Engine can source continuously on its own. Any one of the three is enough to start.", targetDataTourId: "sidebar-nav", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "3. Say who you are once", bodyMarkdown: "Brand Voice is read by every AI draft in the product, and Personas with your Research tell it who it is writing to. Ten minutes here changes the quality of everything downstream, and skipping it is why AI copy reads generic.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "4. Let people book you", bodyMarkdown: "Your booking link shows real open slots from your calendar. Set your working hours and timezone first — the default is UTC, which offers prospects the middle of your night.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "5. Start on Approve", bodyMarkdown: "Turn the autopilots to Approve rather than Autonomous. You see everything before it goes out, and you learn what the system proposes before trusting it unattended.", routeTo: "/v2/workflows", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Admin Setup Checklist",
    description: "The workspace-level settings everything else depends on.",
    type: "onboarding",
    estimatedMinutes: 5,
    pageKey: "admin-setup",
    route: "/v2/settings/data-sources",
    roleTags: ["admin"],
    steps: [
      { title: "Set up once, for everyone", bodyMarkdown: "These are workspace-level and your reps inherit them. Getting them right now saves answering the same question repeatedly later.", routeTo: "/v2/settings/data-sources", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Data sources", bodyMarkdown: "Prospect sources find people and resolve company domains; Reoon verifies the addresses Velocity derives. On a membership plan the workspace finds people through one source chosen here.", targetDataTourId: "settings-data-sources", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Prospect data on a plan", bodyMarkdown: "On a membership plan, prospect data from our prospect databases is included up to the plan's monthly number (Trial 250, Member 1,000, Contributor 3,000, Steward 5,000, Founder 6,000). The top of this page shows what is used this month. Your own keys are optional: one is used first and never counted.", targetDataTourId: "settings-data-sources", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Verification is the bottleneck", bodyMarkdown: "Without a verification key the finder still collects phones and social links, but resolves no addresses at all — and it fails quietly rather than loudly.", targetDataTourId: "reoon-key-card", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Brand voice before outreach", bodyMarkdown: "Every AI-written email, chat reply and proposal reads from Brand Voice. Set it before anyone starts sending, not after you dislike the drafts.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Decide the autonomy posture", bodyMarkdown: "Approve everywhere is the safe default for a new workspace. Promote engines to Autonomous one at a time, once you have seen what each proposes.", routeTo: "/v2/workflows", targetDataTourId: "autonomy-autopilots", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Workspaces are separate worlds", bodyMarkdown: "Members, mailboxes, prospects and autopilot settings do not cross between workspaces. Vendor keys stay separate too, unless an admin of both workspaces shares one from the Share keys with other workspaces panel in Settings.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Booked Without Sending",
    description: "Three ways to get a meeting that need no outbound at all.",
    type: "feature",
    estimatedMinutes: 3,
    pageKey: "inbound-meetings",
    route: "/v2/inbound/chat-agents",
    roleTags: ["sdr", "admin"],
    steps: [
      { title: "Outbound is not the only path", bodyMarkdown: "Every meeting source here works while your campaigns are paused, because none of them send anything.", routeTo: "/v2/inbound/chat-agents", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "The chat agent", bodyMarkdown: "It qualifies a website visitor, captures a routed lead, and in Autonomous mode offers your real calendar slots and books one.", targetDataTourId: "chat-autonomy", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Your booking link", bodyMarkdown: "A shareable page showing genuine availability. Drop it into an email with the bookingLink merge variable and a prospect books without a single reply.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Landing pages and forms", bodyMarkdown: "Both create a routed lead on submit, and a landing page can show a booking button so a visitor skips straight to picking a time.", routeTo: "/v2/inbound/landing-pages", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Where they all land", bodyMarkdown: "However a meeting arrives, it appears on Meetings and on your real calendar. There is no separate inbox to remember to check.", routeTo: "/v2/meetings", targetDataTourId: "meetings-list", visualTreatment: "spotlight", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Working With Multiple Workspaces",
    description: "Run one workspace per client without mixing them up.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "workspaces",
    route: "/v2/home",
    roleTags: ["admin"],
    steps: [
      { title: "Switching", bodyMarkdown: "Click the workspace name at the left of the top bar. The menu lists every workspace you belong to and moves between them.", routeTo: "/v2/home", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Creating one", bodyMarkdown: "Super admins get a New workspace option in that same menu. Sample data is off by default — a client workspace full of invented accounts is worse than an empty one. On a membership plan, the new workspace shares this one's monthly prospect data.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "What is shared, and what is not", bodyMarkdown: "Members, mailboxes, autopilot settings and prospects all belong to a single workspace, and a new one starts empty. The one exception is a vendor key: an admin of both workspaces can tick Share keys with other workspaces in Settings, and the other workspace uses that key without ever seeing it.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  // Full nav coverage. Pages without a spotlight anchor use coach steps
  // rather than a target that would resolve to nothing.
  {
    // Renamed from "Ask the AI Assistant" on 2026-11-15, when Elsie and the
    // assistant became one helper; the old name is in RETIRED_LEGACY_TOURS.
    name: "Ask Elsie",
    description: "Ask about your own pipeline in plain English, and have her propose actions you confirm.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "ai-assistant",
    route: "/v2/ai-assistant",
    roleTags: ["sdr"],
    steps: [
      { title: "Your data, asked in plain English", bodyMarkdown: "Ask about your own pipeline rather than reading dashboards. Elsie answers from your records, not from general knowledge.", routeTo: "/v2/ai-assistant", targetDataTourId: "ai-assistant-panel", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Good questions to start with", bodyMarkdown: "Which deals went quiet this week. Which prospects replied but never got a follow-up. What my best source was last month. Which keys are set up. Specific beats broad.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "She can act, behind a confirm card", bodyMarkdown: "Ask her to enroll people in a sequence, create tasks, build a list, enrich people, pause or activate a campaign, draft meeting proposals, or create a new campaign as a draft. Each shows a card; nothing runs until you click Confirm. She never writes and sends a new email or LinkedIn message; she can only send what an approval queue already holds, and that card says so.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "She can show you, too", bodyMarkdown: "Ask to be shown or walked through something and she hands back a Show me button that starts the guided tour for it.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Your Inbox",
    description: "The one place replies land.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "inbox",
    route: "/v2/inbox",
    roleTags: ["sdr"],
    steps: [
      { title: "Everything that came back", bodyMarkdown: "Replies to your outbound arrive here, matched to the prospect and the sequence or campaign that produced them, each with what to do next. Your mailbox, LinkedIn and social messages, calls and notifications are the other tabs.", routeTo: "/v2/inbox", targetDataTourId: "page-inbox", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Replies pause the sequence", bodyMarkdown: "When someone answers, their sequence stops automatically. Nobody gets a scheduled follow-up after they have already written back.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Your Mailbox",
    description: "Your connected mailbox, inside the CRM.",
    type: "feature",
    estimatedMinutes: 2,
    // Its own page is retired into the one Inbox (F25), so Elsie offers it there.
    pageKey: "inbox",
    route: "/v2/inbox?tab=mailbox",
    roleTags: ["sdr"],
    steps: [
      { title: "Your real mail, in context", bodyMarkdown: "Your connected mailbox, on the Inbox's Mailbox tab, so you can reply, reply all or forward without losing what you know about the person.", routeTo: "/v2/inbox?tab=mailbox", targetDataTourId: "page-mailbox", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Connect one first", bodyMarkdown: "Nothing shows here until a mailbox is connected. That is also what lets Velocity send as you rather than as a robot from a shared address.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Your Calendar",
    description: "Where booked meetings actually live.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "calendar",
    route: "/v2/meetings/calendar",
    roleTags: ["sdr"],
    steps: [
      { title: "Synced, not separate", bodyMarkdown: "This mirrors your real calendar. Meetings booked through your link or by the chat agent are written to the provider, so they appear on your phone too.", routeTo: "/v2/meetings/calendar", targetDataTourId: "page-calendar", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "It drives availability", bodyMarkdown: "Your open booking slots are computed from this. A busy calendar is what stops a prospect booking over your existing commitments.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Companies",
    description: "Accounts as the market sees them.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "companies",
    route: "/v2/companies",
    roleTags: ["sdr"],
    steps: [
      { title: "The company view", bodyMarkdown: "People roll up to companies, so you can see every contact you hold at an account and how warm that account is overall.", routeTo: "/v2/companies", targetDataTourId: "companies-table", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Domain is the join key", bodyMarkdown: "Companies are matched on their website domain. It is also what the email finder needs, which is why a missing domain shows up in two places at once.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Lists",
    description: "Static sets you build once and reuse.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "lists",
    route: "/v2/lists",
    roleTags: ["sdr"],
    steps: [
      { title: "A list is a fixed set", bodyMarkdown: "Add people to a list and it stays as you left it. That makes it the right tool for a specific campaign, an event follow-up, or a hand-picked group.", routeTo: "/v2/lists", targetDataTourId: "lists-panel", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Lists versus segments", bodyMarkdown: "A segment is a rule that re-evaluates itself as records change. A list is a snapshot. Reach for a segment when membership should keep up on its own.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Data Enrichment",
    description: "Fill in what sourcing could not.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "data-enrichment",
    route: "/v2/data-enrichment",
    roleTags: ["admin"],
    steps: [
      { title: "Filling the gaps", bodyMarkdown: "Sourcing gets you a name and a company. This is where the rest gets filled in, and where Job Change Autopilot re-engages people who move.", routeTo: "/v2/data-enrichment", targetDataTourId: "data-enrichment-panel", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "LinkedIn never returns emails", bodyMarkdown: "The LinkedIn integration is deliberately the compliant one and carries no email addresses at all. Addresses come from the company-site finder instead.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Data Health",
    description: "Find the gaps that quietly cost you sends.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "data-health",
    route: "/data-health",
    roleTags: ["admin"],
    steps: [
      { title: "What is missing, counted", bodyMarkdown: "Missing emails, missing domains, duplicates and stale records, counted rather than guessed at. Three duplicate checks, not one: duplicate People, duplicate contacts, and people split across People and Contacts — the same human with a People record and a CRM contact that were never linked. Linking a split pair points the contact at its People record; it never deletes a row.", routeTo: "/data-health", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Fix the domains first", bodyMarkdown: "A missing company domain blocks the email finder entirely, so it costs you more than a missing job title. Clear those before anything else.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Import Contacts",
    description: "Bring a list you already have.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "import",
    route: "/import",
    roleTags: ["sdr"],
    steps: [
      { title: "Map, then import", bodyMarkdown: "Upload a CSV and map your columns. Name, company and either an email or a company domain are the fields that matter.", routeTo: "/import", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Rows without an email", bodyMarkdown: "They still import, but they cannot be sequenced until an address is found. The importer warns you rather than letting you discover it later.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Matching on name and company", bodyMarkdown: "Off by default, and deliberately so. It is the setting most likely to merge two different people who happen to share a name.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Emails",
    description: "Every message Velocity sent, in one place.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "emails",
    route: "/v2/emails",
    roleTags: ["sdr"],
    steps: [
      { title: "The send log", bodyMarkdown: "Everything that went out, what it was part of, and what came back.", routeTo: "/v2/emails", targetDataTourId: "emails-list", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Opens are a weak signal", bodyMarkdown: "Mail privacy features and security scanners prefetch images, so an open is worth far less than a reply. Judge a sequence on replies and meetings.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Calls",
    description: "Logged calls and what came of them.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "calls",
    route: "/v2/calls",
    roleTags: ["sdr"],
    steps: [
      { title: "Calls on the record", bodyMarkdown: "Call activity sits on the same timeline as email and meetings, so the account history reads as one story.", routeTo: "/v2/calls", targetDataTourId: "calls-list", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Log the outcome", bodyMarkdown: "The disposition is what makes calls measurable later. An unlogged call teaches the system nothing.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "LinkedIn Network",
    description: "Social touches that run themselves.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "social",
    route: "/social",
    roleTags: ["sdr"],
    steps: [
      { title: "Social, automated carefully", bodyMarkdown: "Connect your LinkedIn account and Velocity can invite, wait for the accept, and open a conversation, at a human pace.", routeTo: "/social", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Social Autopilot", bodyMarkdown: "On Approve it drafts the invite and the opener for you to send. On Autonomous it runs the sequence itself. Set it on the Autopilots page.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Email Builder",
    description: "Templates that stay on brand.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "email-builder",
    route: "/email-builder",
    roleTags: ["admin"],
    steps: [
      { title: "Build once, reuse", bodyMarkdown: "Compose a template here and it is available to every sequence and every rep, so the good version is the one that gets used.", routeTo: "/email-builder", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Merge variables", bodyMarkdown: "Fields like first name and bookingLink are filled at send time. bookingLink resolves to the sending rep own scheduling page, so a meeting ask never renders a dead link.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Segments",
    description: "Rules that keep their own membership current.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "segments",
    route: "/v2/lists/segments",
    roleTags: ["sdr"],
    steps: [
      { title: "A segment is a live rule", bodyMarkdown: "Define the conditions once and membership updates itself as records change. Membership is worked out over the people in People, and archived people are left out.", routeTo: "/v2/lists/segments", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Auto-enroll", bodyMarkdown: "Point a segment at a sequence and anyone who enters it is enrolled automatically. That is the closest thing here to outbound that runs itself.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Conversations",
    description: "Reply classification and what happens next.",
    type: "feature",
    estimatedMinutes: 2,
    // Its own page is retired into the one Inbox (F25), so Elsie offers it there.
    pageKey: "inbox",
    route: "/v2/inbox",
    roleTags: ["sdr"],
    steps: [
      { title: "Threads, not messages", bodyMarkdown: "Replies are classified (interested, question, wrong person, unsubscribe and more) and each says what to do next. Unread and Mine narrow the list.", routeTo: "/v2/inbox", targetDataTourId: "conversations-list", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Conversation Autopilot", bodyMarkdown: "It reads the reply, classifies it, and proposes the follow-up. On Approve you see the draft first; on Autonomous it acts. Wrong-person and unsubscribe are handled without you.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Pipeline Alerts",
    description: "Catch a deal going quiet before it dies.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "pipeline-alerts",
    route: "/pipeline-alerts",
    roleTags: ["sdr"],
    steps: [
      { title: "Deals that have gone still", bodyMarkdown: "Alerts fire on the patterns that precede a loss: no activity for too long, a stage held too long, a close date that keeps moving.", routeTo: "/pipeline-alerts", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Act on the oldest first", bodyMarkdown: "The alert is only useful while the deal is still warm. Working the newest ones first is how the list becomes noise.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Proposals",
    description: "Send a proposal and see when it is read.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "proposals",
    route: "/proposals",
    roleTags: ["sdr"],
    steps: [
      { title: "Build and send", bodyMarkdown: "Assemble a proposal from your product catalogue and send it as a hosted page rather than an attachment.", routeTo: "/proposals", targetDataTourId: "proposals-list", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "You see the open", bodyMarkdown: "A hosted proposal tells you when it was viewed. A silent proposal is information too.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Product Catalog",
    description: "What you sell, who each product is for, priced once.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "products",
    route: "/products",
    roleTags: ["admin"],
    steps: [
      { title: "One source for pricing", bodyMarkdown: "Products and prices defined here flow into quotes and proposals, so the number in front of a customer is never someone free-typing.", routeTo: "/products", targetDataTourId: "page-products", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Each product has its own customers", bodyMarkdown: "Open a product to write what it does for the buyer, and press **Say who it is for** to describe its customers. A campaign that sells it looks for those people and writes about that product alone, and so do a sequence's AI steps and a website chat. Whoever fills in a form or landing page that sells it is written to about it too. Lists, segments and email templates can be for one product too, and the switch at the top of those pages shows one product or all. Under **Links the AI may give**, add its videos and pages: a drafted answer gives the one that answers what somebody asked.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Customers",
    description: "Life after Closed Won.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "customers",
    route: "/customers",
    roleTags: ["sdr"],
    steps: [
      { title: "Where a won deal goes", bodyMarkdown: "Moving an opportunity into a stage ticked **Won** creates the customer record automatically, and **Add a customer** is for a company you work with already. This is the post-sale view: health, renewal risk and expansion.", routeTo: "/customers", targetDataTourId: "page-customers", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Renewals start here", bodyMarkdown: "A customer's **contract end date** is what feeds the Renewals page — it is the field that decides which column the card sits in. **Edit contract** corrects it. Health scores then tell you which of those need attention early.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Renewals",
    description: "Protect the revenue you already won.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "renewals",
    route: "/renewals",
    roleTags: ["sdr"],
    steps: [
      { title: "Upcoming and at risk", bodyMarkdown: "Columns are the ladder the contract end date walks down — Early, then 90 / 60 / 30 days, then **Past due** once the date has gone by with no outcome recorded. Health is the pill on the card, not the column. **Renewed** and **Churned** are only ever reached by recording a contract amendment.", routeTo: "/renewals", targetDataTourId: "page-renewals", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Cheaper than new logos", bodyMarkdown: "A renewal saved is worth more than a deal won, for the same effort. This is usually the highest-return page in the product.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "QBRs",
    description: "Business reviews with the numbers already filled in.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "qbrs",
    route: "/qbrs",
    roleTags: ["sdr"],
    steps: [
      { title: "The review, prepared for you", bodyMarkdown: "Usage, health and history are pulled together into a review you can walk a customer through, instead of rebuilding a deck each quarter. When you complete one, its next actions can become tasks.", routeTo: "/qbrs", targetDataTourId: "page-qbrs", visualTreatment: "spotlight", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Brand Voice",
    description: "Teach the AI how you sound.",
    type: "onboarding",
    estimatedMinutes: 2,
    pageKey: "brand-voice",
    route: "/v2/settings/brand-voice",
    roleTags: ["admin"],
    steps: [
      { title: "Why this matters more than it looks", bodyMarkdown: "Every AI-written email, chat reply and proposal reads from this. Set it once and everything downstream stops sounding generic.", routeTo: "/v2/settings/brand-voice", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Be specific and be negative", bodyMarkdown: "What you tell it NOT to do carries more weight than adjectives. No exclamation marks, never claim ROI numbers, do not use the word synergy.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Personas",
    description: "Who you sell to, described once.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "personas",
    route: "/personas",
    roleTags: ["admin"],
    steps: [
      { title: "Personas sharpen the writing", bodyMarkdown: "A persona captures a buyer role: who to find, what they care about, their pains and objections, and the angle that works. The AI writers read it, by job title or because a campaign names it, so a CFO and a Head of Ops stop getting the same email.", routeTo: "/personas", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Lead Scoring",
    description: "Decide what a good lead looks like.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "lead-scoring",
    route: "/v2/settings/lead-scoring",
    roleTags: ["admin"],
    steps: [
      { title: "The model behind the grade", bodyMarkdown: "Scoring turns attributes and behaviour into an A-D grade, so reps work a ranked list rather than argue about priorities.", routeTo: "/v2/settings/lead-scoring", targetDataTourId: "page-lead-scoring", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Grades are relative", bodyMarkdown: "A grade means better than the rest of your leads, not good in absolute terms. If everything is an A, the model has stopped saying anything.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Lead Routing",
    description: "Get every lead to an owner, fast.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "lead-routing",
    route: "/v2/settings/lead-routing",
    roleTags: ["admin"],
    steps: [
      { title: "Rules, evaluated in order", bodyMarkdown: "Route by territory, size, industry or source. The first matching rule wins, so order is the setting people forget.", routeTo: "/v2/settings/lead-routing", targetDataTourId: "page-lead-routing", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Speed is the whole point", bodyMarkdown: "Inbound leads decay in minutes. Routing exists so nobody has to notice a lead arrived before it gets an owner.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Reports",
    description: "Answer a question the dashboards do not.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "reports",
    route: "/v2/analytics/reports",
    roleTags: ["sdr", "admin"],
    steps: [
      { title: "Build and schedule", bodyMarkdown: "Reports go deeper than the dashboards and can be scheduled, so the weekly number arrives without anyone assembling it.", routeTo: "/v2/analytics/reports", targetDataTourId: "reports-list", visualTreatment: "spotlight", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Dashboards",
    description: "Your numbers, arranged your way.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "dashboards",
    route: "/v2/analytics/dashboards",
    roleTags: ["sdr", "admin"],
    steps: [
      { title: "Build your own view", bodyMarkdown: "Add the widgets your team actually looks at. Everything reads from the same metrics layer, so a number here always matches the same number elsewhere.", routeTo: "/v2/analytics/dashboards", targetDataTourId: "page-dashboards", visualTreatment: "spotlight", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Mindmaps",
    description: "Think through an account visually.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "mindmaps",
    route: "/v2/companies/mindmaps",
    roleTags: ["sdr"],
    steps: [
      { title: "Map the account", bodyMarkdown: "Sketch org charts, buying committees and deal strategy on a canvas, next to the records they refer to.", routeTo: "/v2/companies/mindmaps", targetDataTourId: "mindmaps-list", visualTreatment: "spotlight", advanceCondition: "next_button" },
    ],
  },
  // "Contacts and Accounts" lived here until 2026-09-20. It routed to
  // /contacts, which has redirected into People since 2026-08-17, so starting
  // it bounced the user straight out of the tour; its only spotlight target
  // (page-contacts) came from an orphaned page component nothing renders. Its
  // surviving substance is the last step of "People and Companies" below, and
  // its name is in RETIRED_LEGACY_TOURS so already-seeded workspaces drop it.

  // ── Coverage for the rest of the main nav ───────────────────────────────
  // Every targetDataTourId below is resolved against the real client by
  // server/tourAnchors.test.ts, so anchors and steps still have to land
  // together — that is now enforced rather than asked for in a comment.
  {
    name: "Working Your Leads",
    description: "Score, route and qualify inbound leads before they hit the pipeline.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "leads",
    route: "/v2/inbound/leads",
    roleTags: ["sdr"],
    steps: [
      { title: "Leads are pre-CRM", bodyMarkdown: "A lead is someone who showed interest but has not been qualified yet. They are scored A-D and routed to an owner automatically, so your job here is to work the top of the list, not to sort it.", routeTo: "/v2/inbound/leads", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Add one by hand", bodyMarkdown: "Most leads arrive from forms, landing pages, the chat agent or a reply. Use this when someone reaches you another way: a referral, an event, a phone call.", targetDataTourId: "leads-new-button", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "What happens next", bodyMarkdown: "Qualifying a lead and converting it creates the Account, Contact and Opportunity together, and moves it into the pipeline. Nothing is retyped.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Your Deal Pipeline",
    description: "Move opportunities toward close, with the AI watching for stalls.",
    type: "feature",
    estimatedMinutes: 2,
    // The deal board is /pipeline since /v2/deals folded into it (U13, 2026-11-08).
    pageKey: "pipeline",
    route: "/pipeline",
    roleTags: ["sdr"],
    steps: [
      { title: "Every open opportunity", bodyMarkdown: "This is the board of deals in flight. Stages come from your pipeline settings, so it matches how your team actually sells.", routeTo: "/pipeline", targetDataTourId: "deals-board", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Deal Autopilot", bodyMarkdown: "Turned on, it watches for deals going quiet and proposes the next move. On Approve it drafts and waits for you; on Autonomous it acts. Set it on the Autopilots page.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Closing a deal", bodyMarkdown: "Marking one Closed Won creates the customer record for you, so renewals and QBRs pick it up without a handoff.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Meetings, Booked For You",
    description: "Where meetings land: proposed, booked, and self-served.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "meetings",
    route: "/v2/meetings",
    roleTags: ["sdr"],
    steps: [
      { title: "Three ways a meeting appears", bodyMarkdown: "You book one manually, Meeting Autopilot proposes times (you approve them, or in Autonomous it sends them), or someone books themselves through your link or the website chat agent. They all land here.", routeTo: "/v2/meetings", targetDataTourId: "meetings-list", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Your booking link", bodyMarkdown: "Every rep gets a shareable link showing real open slots from their calendar. Drop it into an email with the bookingLink merge variable and a prospect can book without a single back-and-forth.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Nothing double-books", bodyMarkdown: "Open slots are computed from your synced calendar minus anything already scheduled, and re-checked at the moment someone books.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Your Task Queue",
    description: "The one list that tells you what to do next.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "tasks",
    route: "/v2/tasks",
    roleTags: ["sdr"],
    steps: [
      { title: "Your working list", bodyMarkdown: "Calls, emails, follow-ups and prep, in one queue rather than scattered across records. The **...** on a task snoozes it until a day you choose, or deletes it, here and wherever else a task is listed.", routeTo: "/v2/tasks", targetDataTourId: "tasks-list", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Where they come from", bodyMarkdown: "Sequences create them, workflow rules create them, and Task Autopilot proposes next-best-actions per prospect. On Approve those arrive as drafts for you to accept or dismiss, and once two days' worth is waiting it adds no more. Dismiss one and the autopilot leaves that person alone for 90 days; one press dismisses every draft older than 30 days.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Whose they are", bodyMarkdown: "Each task goes to whoever looks after that person or sequence, and a draft no one has yet becomes yours when you approve it. **Give to**, in a task's menu, hands it to a colleague and tells them, and **Select** above the list gives or cancels many at once. A manager can list the ones **No one yet** has with the Assignee filter.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Work top-down", bodyMarkdown: "The queue is ordered so the top of the list is the best use of the next ten minutes. Trust it before you go hunting.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Capture Leads With Forms",
    description: "Public forms that create and route a lead automatically.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "forms",
    route: "/v2/inbound/forms",
    roleTags: ["admin"],
    steps: [
      { title: "Forms are inbound plumbing", bodyMarkdown: "Build a form, publish it, and every submission becomes a routed lead with no manual step in between.", routeTo: "/v2/inbound/forms", targetDataTourId: "forms-list", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Where the lead goes", bodyMarkdown: "A submission can create the lead, route it to an owner by your rules, and enroll it into a sequence, all without anyone watching.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Landing Pages",
    description: "Hosted marketing pages with capture built in.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "landing-pages",
    route: "/v2/inbound/landing-pages",
    roleTags: ["admin"],
    steps: [
      { title: "Author, publish, share", bodyMarkdown: "A landing page is hosted for you at its own public URL. Edit the hero and sections, choose the fields you want, publish, and share the link.", routeTo: "/v2/inbound/landing-pages", targetDataTourId: "landing-pages-list", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "It feeds the same pipeline", bodyMarkdown: "Submissions create routed leads exactly like forms do, and can auto-enroll into a sequence. Turn on the booking CTA and a visitor can skip straight to picking a time.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Admin only", bodyMarkdown: "Landing pages are workspace-level marketing assets, so authoring is restricted to admins.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Who Is On Your Site",
    description: "See how much of your site people read, and which pages show buying intent.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "website-visitors",
    route: "/v2/inbound/website-visitors",
    roleTags: ["sdr", "admin"],
    steps: [
      // Honest scope (audit 2026-10-20, P88, F40): a visit is matched to a
      // person only through a link Velocity signed and added to its own email.
      // Anonymous visitor→company resolution needs a paid data provider
      // Velocity doesn't ship with. This tour must not promise it.
      { title: "Visits and intent", bodyMarkdown: "The snippet counts visits and unique visitors and flags the pages that show buying intent, such as pricing, demo and contact. Visitors whose browser asks not to be tracked are not tracked, and visits are kept for 180 days.", routeTo: "/v2/inbound/website-visitors", targetDataTourId: "visitors-list", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Who, when they came from your email", bodyMarkdown: "Links to your own site in Velocity's emails carry a signed id for the person they went to, so a visit through one is theirs and shows as verified. Anyone else is anonymous, and an id that was not signed is shown as a claim. Pair the page with the chat agent so a visitor can book a call while they are still on your site.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "People and Companies",
    description: "Your searchable record of everyone sourced.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "people",
    route: "/v2/people",
    roleTags: ["sdr"],
    steps: [
      { title: "Everyone you have found", bodyMarkdown: "Every prospect sourced or imported lives here, with a data confidence score and an email status badge, so you can tell at a glance whose details you can rely on.", routeTo: "/v2/people", targetDataTourId: "people-table", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Fit and deliverability", bodyMarkdown: "Prioritise high fit with a valid email. A great-fit prospect with no verified address cannot be sequenced, so it is not yet a real option.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Find contact info", bodyMarkdown: "No email? Velocity scrapes the company site, derives the likely address patterns and verifies them. It needs a company domain to work from.", visualTreatment: "coach", advanceCondition: "next_button" },
      // Inherited from the retired "Contacts and Accounts" tour (2026-09-20).
      { title: "Created for you on convert", bodyMarkdown: "Converting a qualified lead creates the account, the contact and the opportunity together. You should rarely be typing these by hand.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Protect Your Sending",
    description: "Deliverability is the difference between sent and read.",
    type: "onboarding",
    estimatedMinutes: 3,
    pageKey: "deliverability",
    route: "/v2/settings/deliverability",
    roleTags: ["admin"],
    steps: [
      { title: "Why this page exists", bodyMarkdown: "You can write a perfect sequence and still land in spam. This is where you check that the machinery underneath is healthy before you scale volume.", routeTo: "/v2/settings/deliverability", targetDataTourId: "deliverability-overview", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Warm up before you scale", bodyMarkdown: "A new sending domain needs its volume raised gradually. Jumping straight to hundreds a day is the fastest way to burn a domain you cannot un-burn.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Watch the bounces", bodyMarkdown: "Rising bounces mean your list quality slipped, not that your copy got worse. Verify addresses before sending rather than after. The rate is a rolling 30-day window counted per recipient, and a mailbox that has not reached enough recipients shows a dash instead of a number — that is \"no evidence yet\", not a clean bill of health.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Reading Your Numbers",
    description: "What is actually working, and what the numbers cannot tell you yet.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "analytics",
    route: "/v2/analytics",
    roleTags: ["sdr", "admin"],
    steps: [
      { title: "The funnel end to end", bodyMarkdown: "Sourced, contacted, replied, meetings, closed — the same people the engine sourced, counted at five moments, all time and across every campaign. That line under the heading is the scope, and it is the point: five bands are only a funnel when they measure one population.", routeTo: "/v2/analytics", targetDataTourId: "analytics-overview", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Why 'Emails transmitted' is bigger", bodyMarkdown: "Contacted counts PEOPLE the engine reached. Emails transmitted counts every message the workspace sent, notifications and test sends included. They are different questions, so they are labelled apart rather than stacked into one funnel.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "The campaign funnel answers something narrower", bodyMarkdown: "A campaign's Step performance tab follows one campaign's journeys step by step. It will not match this page band for band unless you are running exactly one campaign, and that is correct — it is a different question, not a disagreement.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  // ── Tours for the surfaces added after the original 10 ──────────────────
  // server/tourAnchors.test.ts resolves every targetDataTourId in this file
  // against the real client, so this is checked rather than promised. Note
  // that a dead anchor does NOT look broken: TourEngine renders the spotlight
  // overlay for every step, and a step with no target takes the same
  // full-dim, centred-card path a deliberate `coach` step does.
  {
    name: "Your Website Chat Agent",
    description: "Turn website visitors into booked meetings without sending anything.",
    type: "feature",
    estimatedMinutes: 3,
    pageKey: "chat",
    route: "/v2/inbound/chat-agents",
    roleTags: ["sdr", "admin"],
    steps: [
      { title: "Meetings with no outbound", bodyMarkdown: "This is the one meeting source that sends nothing at all. A visitor lands on your site, the agent qualifies them, and books straight onto your calendar — no email volume, no deliverability risk, no enrichment credits.", routeTo: "/v2/inbound/chat-agents", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Your agents", bodyMarkdown: "Each agent is a separate widget with its own persona and autonomy. The counters show conversations, leads captured, and meetings booked. Click **New** to create one.", targetDataTourId: "chat-agent-list", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Decide how far it goes", bodyMarkdown: "**Off** — the widget refuses to serve. **Approve** — it chats and captures the lead, but a qualified visitor becomes a task for a human. **Autonomous** — it shows your real open calendar slots and books the meeting itself. Start on Approve and read a few transcripts before going autonomous.", targetDataTourId: "chat-autonomy", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Teach it who is a fit", bodyMarkdown: "Your qualifying questions get worked into the conversation naturally — one at a time, never as an interrogation. The threshold is the score at which a visitor counts as qualified. Someone who explicitly asks for a meeting is offered one from 40 regardless.", targetDataTourId: "chat-qualification", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Put it where visitors are", bodyMarkdown: "An agent nobody can reach books nothing. **Show on my Velocity-hosted pages** is one click and puts the chat bubble on your landing pages and every rep's booking page. For your own website, paste the one-line script before `</body>` — it adds a bubble, loads nothing until a visitor clicks it, and shows nothing at all while this agent is unpublished or Off.", targetDataTourId: "chat-install", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Read what it actually said", bodyMarkdown: "Every conversation is kept in full, with the fit score and what it produced — a lead, a booked meeting, or neither. Read these before trusting it unattended.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Turn On Email Finding",
    description: "Connect the verifier that turns a name into a sendable address.",
    type: "onboarding",
    estimatedMinutes: 2,
    pageKey: "data-sources",
    route: "/v2/settings/data-sources",
    roleTags: ["admin"],
    steps: [
      { title: "Three steps, not two", bodyMarkdown: "Finding an address is a chain, and each link feeds the next: LinkedIn gives the person's employer, a prospect database turns that company name into a website domain, and Velocity then derives the likely address patterns and asks Reoon which one is real. A prospect stalls at whichever link is missing.", routeTo: "/v2/settings/data-sources", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Only the last step costs credits", bodyMarkdown: "The LinkedIn step spends from your connected account's daily lookup allowance. The domain step is free: the company search costs no credits. Only verification spends Reoon credits, which is why the three are controlled separately rather than behind one switch.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "The verifier key", bodyMarkdown: "Paste your Reoon key here and hit **Test & check credits** — it reports your remaining balance, so you know whether a run will resolve anything before you start one. Without a key the finder still collects phones and social links, but every email lookup stops and no address is resolved.", targetDataTourId: "reoon-key-card", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Keys are per workspace", bodyMarkdown: "These credentials belong to this workspace, and a new workspace starts with none. If you are an admin of another workspace too, the Share keys with other workspaces panel at the bottom of this page lets that workspace use these keys.", targetDataTourId: "settings-data-sources", visualTreatment: "pulse", advanceCondition: "next_button" },
      { title: "Included on a plan", bodyMarkdown: "On a membership plan, finding emails with our prospect databases is included up to the plan's monthly number: each email found counts as one, and the top of this page shows what is left. Data keys of your own are optional; one is used first and never counted.", targetDataTourId: "settings-data-sources", visualTreatment: "pulse", advanceCondition: "next_button" },
    ],
  },
  {
    name: "The Autonomy Control Center",
    description: "One screen for every engine that runs without you.",
    type: "onboarding",
    estimatedMinutes: 3,
    pageKey: "workflows",
    route: "/v2/workflows",
    roleTags: ["sdr", "admin"],
    steps: [
      { title: "Everything autonomous, in one place", bodyMarkdown: "Each engine here runs on its own. This screen is where you decide how much rope each one gets.", routeTo: "/v2/workflows", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Off, Approve, Autonomous", bodyMarkdown: "Every engine takes the same three settings. **Off** does nothing. **Approve** does the work but leaves the last step to a human. **Autonomous** runs hands-off. The honest way to adopt these is Approve first — watch what each one proposes for a few days, then promote the ones you agree with.", targetDataTourId: "autonomy-autopilots", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Two rows mean something different", bodyMarkdown: "Most engines here send or act on your behalf. **Enrichment Sweep** and **Company Backfill** only fill in missing data, so for those two **Approve** means it runs when you press the button, rather than queuing a draft for review. The thing being gated is unattended spend, not an outward action.", targetDataTourId: "autonomy-autopilots", visualTreatment: "pulse", advanceCondition: "next_button" },
      { title: "They spend different budgets", bodyMarkdown: "Company Backfill draws on your LinkedIn account's daily lookup allowance. Enrichment Sweep spends email-verification credits. They have separate switches and separate caps on purpose — one control over two budgets is how you get a bill you did not choose.", targetDataTourId: "autonomy-autopilots", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Run one now", bodyMarkdown: "When the sweep is on, a card appears here showing how many prospects are waiting, how many still need a company domain, and whether a verification key is set. The button runs one batch, so you can watch what it does before leaving it autonomous.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Or turn the whole stack on", bodyMarkdown: "This sets every engine to **Approve** at once — the safe setting. Nothing goes out without you seeing it first.", targetDataTourId: "autonomy-turn-on-all", visualTreatment: "arrow", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Getting Started",
    description: "Quick 3-minute tour of where you'll work each day.",
    type: "onboarding",
    estimatedMinutes: 3,
    pageKey: "dashboard",
    route: "/v2/home?view=pipeline",
    roleTags: ["sdr"],
    steps: [
      { title: "Welcome to Velocity", bodyMarkdown: "Quick 3-min tour of where you'll work each day.", routeTo: "/v2/home?view=pipeline", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Your sidebar", bodyMarkdown: "Quick links up top (Home, Inbox, Tasks), then the sections in the order the work happens: Find, Capture, Engage, Close, and Automate and measure. All tools lists every page, and Search (Ctrl+K) jumps to one by name.", targetDataTourId: "sidebar-nav", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Your daily numbers", bodyMarkdown: "Home's Pipeline view is your morning overview — pipeline, leads, customers.", targetDataTourId: "dashboard-kpi-grid", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Help anytime", bodyMarkdown: "Click the ? in the top bar for contextual articles, Ask AI, and these tours — on any page.", targetDataTourId: "help-button", visualTreatment: "pulse", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Your Daily Dashboard",
    description: "The KPIs, trend, and recent deals you scan every morning.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "dashboard",
    route: "/v2/home?view=pipeline",
    roleTags: ["sdr"],
    steps: [
      { title: "KPIs at a glance", bodyMarkdown: "Pipeline value, closed-won, leads, customers — vs. goal.", targetDataTourId: "dashboard-kpi-grid", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Revenue trend", bodyMarkdown: "Track momentum month over month.", targetDataTourId: "dashboard-revenue-chart", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Recent opportunities", bodyMarkdown: "Jump straight into active deals.", targetDataTourId: "dashboard-recent-opps", visualTreatment: "spotlight", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Find Prospects",
    description: "Discover net-new prospects across multiple sources.",
    type: "feature",
    estimatedMinutes: 3,
    // 2026-12-06: name kept; the page is now People → Net new (layout step 2).
    pageKey: "people",
    route: "/v2/people?tab=net-new",
    roleTags: ["sdr"],
    steps: [
      { title: "Discover net-new prospects", bodyMarkdown: "Multi-source discovery against your ICP.", routeTo: "/v2/people?tab=net-new", visualTreatment: "coach", advanceCondition: "route_changed" },
      { title: "Pick a mode", bodyMarkdown: "Person or Account — fill only the fields you care about.", visualTreatment: "coach", advanceCondition: "next_button" },
      /* Sources corrected 2026-11-01: this said "LinkedIn, web, and news".
         Web was removed as a source on 2026-10-27, and Apollo and QuickEnrich
         were missing — the same four-way error as the campaign Scraper tab's
         launcher, in a second home. This page runs both modes, so both lists
         are named. Pinned by server/discoveryLauncherCopy.test.ts. */
      { title: "Run discovery", bodyMarkdown: "Results fan out across the sources your workspace has enabled — LinkedIn, news and your prospect sources for people; Google Business, news and a prospect source for companies — then get scored + deduped. On a membership plan, only the one prospect source chosen on Settings → Data sources is searched.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Prospect data on your plan", bodyMarkdown: "On a membership plan, each new person our prospect databases add counts toward the plan's monthly number; the line under Run discovery shows what is left. People already here, and anything your own keys find, are not counted.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Verified vs Needs Review", bodyMarkdown: "Clean matches land in Verified; partials in Needs Review for you to fix.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Working Needs Review",
    description: "Triage and clear the Needs Review queue.",
    type: "feature",
    estimatedMinutes: 3,
    // 2026-12-06: name kept; the page is now People → Net new (layout step 2).
    pageKey: "people",
    route: "/v2/people?tab=net-new",
    roleTags: ["sdr"],
    steps: [
      { title: "Why review?", bodyMarkdown: "These prospects need an email fixed or a LinkedIn URL confirmed.", routeTo: "/v2/people?tab=net-new", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Read the Fit score + note", bodyMarkdown: "The score (0–100) and the amber note tell you what to do.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Open & fix", bodyMarkdown: "Click a card → Find contact info to verify the email, or Archive junk.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Then enroll", bodyMarkdown: "High-Fit + Valid email → into a sequence.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Enroll into a Sequence",
    description: "Move prospects into a sequence natively.",
    type: "feature",
    estimatedMinutes: 2,
    pageKey: "prospects",
    route: "/v2/sequences",
    roleTags: ["sdr"],
    steps: [
      { title: "From prospect to outreach", bodyMarkdown: "Prospects enroll natively — no contact conversion needed.", routeTo: "/v2/sequences", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Open Enroll", bodyMarkdown: "Open a sequence and click Add contacts, then the Prospects tab.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Select & go", bodyMarkdown: "Pick prospects (no-email rows are disabled), click Enroll. The engine sends.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Build Your First Sequence",
    description: "Create a multi-step email + wait + task cadence.",
    type: "feature",
    estimatedMinutes: 4,
    pageKey: "sequences",
    route: "/v2/sequences",
    roleTags: ["sdr"],
    steps: [
      { title: "Create a cadence", bodyMarkdown: "Multi-step email + wait + task steps.", targetDataTourId: "sequences-new-button", visualTreatment: "pulse", advanceCondition: "element_clicked" },
      { title: "Add steps", bodyMarkdown: "Email (with merge fields), waits, and tasks; apply a template or write inline.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Activate & enroll", bodyMarkdown: "Turn it on, then enroll prospects/contacts/leads.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Master the Pipeline",
    description: "Work the kanban board, move deals, and read the forecast.",
    type: "feature",
    estimatedMinutes: 3,
    pageKey: "pipeline",
    route: "/pipeline",
    roleTags: ["sdr"],
    steps: [
      { title: "Your deals as a board", bodyMarkdown: "Opportunities grouped by stage.", targetDataTourId: "pipeline-board", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Move a deal", bodyMarkdown: "Drag, or focus a card and use the ◀/▶ Move buttons.", targetDataTourId: "pipeline-board", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Forecast view", bodyMarkdown: "Toggle to the per-rep rollup.", targetDataTourId: "pipeline-view-toggle", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Add an opportunity", bodyMarkdown: "New deals start here.", targetDataTourId: "pipeline-new-button", visualTreatment: "pulse", advanceCondition: "next_button" },
    ],
  },
  {
    name: "Handle Replies (Unified Inbox)",
    description: "Read and answer LinkedIn and other social chats from the Inbox.",
    type: "feature",
    estimatedMinutes: 3,
    // Its own page is retired into the one Inbox (F25), so Elsie offers it there.
    pageKey: "inbox",
    route: "/v2/inbox?tab=social&view=chats",
    roleTags: ["sdr"],
    steps: [
      { title: "Social chats, one place", bodyMarkdown: "LinkedIn, WhatsApp and other connected accounts' conversations, on the Inbox's LinkedIn & social tab under All chats.", routeTo: "/v2/inbox?tab=social&view=chats", visualTreatment: "coach", advanceCondition: "route_changed" },
      { title: "Reply", bodyMarkdown: "Open a chat and reply without leaving.", visualTreatment: "coach", advanceCondition: "next_button" },
      { title: "Auto-pause", bodyMarkdown: "A LinkedIn reply to your outreach pauses that person's sequences.", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
  {
    name: "ARE: Autonomous Campaigns",
    description: "How the Autonomous Revenue Engine runs prospecting for you.",
    type: "feature",
    estimatedMinutes: 4,
    pageKey: "are",
    route: "/are",
    roleTags: ["sdr"],
    steps: [
      { title: "Prospecting on autopilot", bodyMarkdown: "ARE discovers, enriches, sequences, and (optionally) sends.", targetDataTourId: "are-command-card", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "The agents", bodyMarkdown: "ICP, Enrich, and outreach agents do the work.", targetDataTourId: "are-agents-section", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Active campaigns", bodyMarkdown: "Monitor funnel flow per campaign.", targetDataTourId: "are-active-campaigns", visualTreatment: "spotlight", advanceCondition: "next_button" },
      { title: "Tune it", bodyMarkdown: "Set autonomy mode + the enrichment fit gate in campaign Settings.", routeTo: "/are/campaigns", visualTreatment: "coach", advanceCondition: "next_button" },
    ],
  },
];

/** The delete path for any tour name removed from TOURS. `upsertTour` only
 *  touches names still present in TOURS, so dropping a TourSeed from the array
 *  leaves its row — and its steps — alive in every workspace already seeded.
 *  Naming it here is the only thing that removes it.
 *
 *  The first five are the legacy demo tours (seedTours.ts) the SDR tours above
 *  supersede; "AI Pipeline: Review Drafts" joined when /ai-pipeline retired
 *  (2026-09-15) — its spotlight targets only existed on that page; draft
 *  review lives in the Emails drawer now. "Contacts and Accounts" is NOT a
 *  seedTours tour: it was seeded from this file and retired on 2026-09-20 with
 *  the standalone Contacts page (gone 2026-08-17). Do not remove that entry
 *  thinking it is a mistake — it would resurrect the broken tour everywhere. */
const RETIRED_LEGACY_TOURS = [
  // Renamed to "Ask Elsie" on 2026-11-15 (Elsie and the assistant are one helper).
  "Ask the AI Assistant",
  "Welcome to Velocity",
  "Building an Email Sequence",
  "Managing Your Pipeline",
  "Automated Revenue Engine (ARE)",
  "AI Draft Queue & Auto-Send",
  "AI Pipeline: Review Drafts",
  "Contacts and Accounts",
  // Retired 2026-10-27 with the legacy Broadcasts page (phase 5 item 2). Its
  // first step spotlighted `page-campaigns`, an anchor that only ever existed
  // on that page, and startTour would route to /campaigns and be redirected
  // straight out — the same failure mode "AI Pipeline: Review Drafts" had.
  "Campaigns",
];

/* ─── Upsert helpers ─────────────────────────────────────────────────────── */

async function upsertCategory(db: AnyDb, workspaceId: number, c: CatSeed): Promise<number> {
  const [existing] = await db
    .select({ id: helpCategories.id })
    .from(helpCategories)
    .where(and(eq(helpCategories.workspaceId, workspaceId), eq(helpCategories.name, c.name)))
    .limit(1);
  if (existing) {
    await db
      .update(helpCategories)
      .set({ icon: c.icon, sortOrder: c.sortOrder })
      .where(eq(helpCategories.id, existing.id));
    return existing.id;
  }
  const [res] = await db.insert(helpCategories).values({
    workspaceId,
    name: c.name,
    icon: c.icon,
    sortOrder: c.sortOrder,
  });
  return (res as any).insertId as number;
}

/**
 * Hands off what a person changed (G21): `changed` is the slugs or names an
 * admin edited or deleted (help_seed_overrides), or null when that could not be
 * read, in which case an existing row counts as changed and only a missing one
 * is added. Returns whether the seed wrote the row.
 */
function seedMayWrite(changed: Set<string> | null, key: string, exists: boolean): boolean {
  if (changed === null) return !exists;
  return !changed.has(key);
}

async function upsertArticle(
  db: AnyDb,
  workspaceId: number,
  a: ArticleSeed,
  categoryId: number | null,
  changed: Set<string> | null,
): Promise<boolean> {
  const payload = {
    workspaceId,
    categoryId: categoryId ?? null,
    slug: a.slug,
    title: a.title,
    summary: a.summary,
    bodyMarkdown: a.bodyMarkdown,
    tags: a.tags,
    status: "published" as const,
    pageKey: a.pageKey ?? null,
    readingTimeMinutes: a.readingTimeMinutes,
  };
  const [existing] = await db
    .select({ id: helpArticles.id })
    .from(helpArticles)
    .where(and(eq(helpArticles.workspaceId, workspaceId), eq(helpArticles.slug, a.slug)))
    .limit(1);
  if (!seedMayWrite(changed, a.slug, !!existing)) return false;
  if (existing) {
    await db.update(helpArticles).set(payload).where(eq(helpArticles.id, existing.id));
  } else {
    await db.insert(helpArticles).values(payload);
  }
  return true;
}

/** The tour's id, or null when it is gone and a person deleted it. */
async function upsertTour(db: AnyDb, workspaceId: number, t: TourSeed, changed: Set<string> | null): Promise<number | null> {
  const tourPayload = {
    workspaceId,
    name: t.name,
    description: t.description,
    type: t.type,
    roleTags: t.roleTags,
    estimatedMinutes: t.estimatedMinutes,
    status: "published" as const,
    pageKey: t.pageKey,
  };
  const [existing] = await db
    .select({ id: tours.id })
    .from(tours)
    .where(and(eq(tours.workspaceId, workspaceId), eq(tours.name, t.name)))
    .limit(1);
  if (!seedMayWrite(changed, t.name, !!existing)) return existing?.id ?? null;

  let tourId: number;
  if (existing) {
    tourId = existing.id;
    await db.update(tours).set(tourPayload).where(eq(tours.id, tourId));
    // Clean re-seed of steps keyed by tourId.
    await db.delete(tourSteps).where(eq(tourSteps.tourId, tourId));
  } else {
    const [res] = await db.insert(tours).values(tourPayload);
    tourId = (res as any).insertId as number;
  }

  for (let i = 0; i < t.steps.length; i++) {
    const s = t.steps[i]!;
    await db.insert(tourSteps).values({
      tourId,
      sortOrder: i,
      title: s.title,
      bodyMarkdown: s.bodyMarkdown,
      targetDataTourId: s.targetDataTourId ?? null,
      targetSelector: null,
      routeTo: s.routeTo ?? t.route,
      visualTreatment: s.visualTreatment,
      advanceCondition: s.advanceCondition,
      skipAllowed: true,
      backAllowed: i > 0,
    });
  }
  return tourId;
}

async function retireLegacyTours(db: AnyDb, workspaceId: number): Promise<void> {
  const legacy = await db
    .select({ id: tours.id })
    .from(tours)
    .where(and(eq(tours.workspaceId, workspaceId), inArray(tours.name, RETIRED_LEGACY_TOURS)));
  if (legacy.length === 0) return;
  const ids = legacy.map((r) => r.id);
  await db.delete(tourSteps).where(inArray(tourSteps.tourId, ids));
  await db.delete(tours).where(inArray(tours.id, ids));
  console.log(`[SeedHelp] Retired ${ids.length} legacy tour(s) for workspace ${workspaceId}`);
}

/* ─── Public API ─────────────────────────────────────────────────────────── */

/**
 * Seed (idempotently) all help content for one workspace.
 */
export async function seedHelpContent(db: AnyDb, workspaceId: number): Promise<void> {
  // 1. Categories (by name) → slug→id map for article references.
  const categoryIdBySlug = new Map<string, number>();
  for (const c of CATEGORIES) {
    const id = await upsertCategory(db, workspaceId, c);
    categoryIdBySlug.set(c.slug, id);
  }

  // 2. Articles (by slug), except those a person has edited or deleted (G21).
  const changedArticles = await helpOverrideKeys(db, workspaceId, "article");
  const written = new Set<string>();
  for (const a of ARTICLES) {
    if (await upsertArticle(db, workspaceId, a, categoryIdBySlug.get(a.categorySlug) ?? null, changedArticles)) {
      written.add(a.slug);
    }
  }

  // 3. Retire superseded legacy tours, then seed the 10 SDR tours (by name).
  await retireLegacyTours(db, workspaceId);
  const changedTours = await helpOverrideKeys(db, workspaceId, "tour");
  const tourIdByName = new Map<string, number>();
  for (const t of TOURS) {
    const id = await upsertTour(db, workspaceId, t, changedTours);
    if (id) tourIdByName.set(t.name, id);
  }

  // 4. Link articles → their associated tour (so Ask AI / Help can offer "take the tour").
  for (const a of ARTICLES) {
    if (!a.tourName || !written.has(a.slug)) continue;
    const tourId = tourIdByName.get(a.tourName);
    if (!tourId) continue;
    await db
      .update(helpArticles)
      .set({ associatedTourId: tourId })
      .where(and(eq(helpArticles.workspaceId, workspaceId), eq(helpArticles.slug, a.slug)));
  }
}

/**
 * One-time boot backfill: seed help content for every existing workspace.
 * Idempotent — safe to run on every startup. Called from index.ts (setTimeout).
 */
export async function seedHelpForAllWorkspaces(): Promise<void> {
  const db = await getDb();
  if (!db) return;
  const allWorkspaces = await db.select({ id: workspaces.id }).from(workspaces);
  let seeded = 0;
  for (const ws of allWorkspaces) {
    try {
      await seedHelpContent(db, ws.id);
      seeded++;
    } catch (e) {
      console.error(`[SeedHelp] workspace ${ws.id} failed:`, (e as Error)?.message ?? e);
    }
  }
  console.log(`[SeedHelp] Help content ensured for ${seeded}/${allWorkspaces.length} workspace(s)`);
}
