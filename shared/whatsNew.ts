/**
 * What's new: the changes members see in the banner at the top of the app,
 * newest first. Add an entry with every member-visible change, written for
 * the people who use Velocity (no internal names, no prospect-data vendor
 * names). `at` is when it went live (UTC); the banner shows entries newer
 * than the person's last look, or the last seven days. An entry dated ahead
 * stays hidden until then, so several on one day go a minute apart, not an
 * hour: on 2026-12-31 that had put nineteen of them up to 18 hours late.
 */
export type WhatsNewEntry = {
  id: string;
  at: string;
  title: string;
  body: string;
  /** Where to see it, an in-app path. */
  href?: string;
  /**
   * Worth stopping for: something new to do, or something that now happens (or
   * no longer happens) by itself. Few of them: a busy week had 140 entries, and
   * these are what the banner names and the list opens with (2026-12-31).
   */
  main?: true;
};

/** Up to here a list needs no folding. */
export const WHATS_NEW_SHORT = 6;

/** What a list opens with, and what it keeps behind "smaller improvements". Newest first, both. */
export function whatsNewParts(entries: WhatsNewEntry[]): { first: WhatsNewEntry[]; smaller: WhatsNewEntry[] } {
  if (entries.length <= WHATS_NEW_SHORT) return { first: entries, smaller: [] };
  const first = entries.filter((e) => e.main);
  if (first.length) return { first, smaller: entries.filter((e) => !e.main) };
  return { first: entries.slice(0, WHATS_NEW_SHORT), smaller: entries.slice(WHATS_NEW_SHORT) };
}

export const WHATS_NEW_WEEK_MS = 7 * 86_400_000;

export const WHATS_NEW: WhatsNewEntry[] = [
  {
    id: "enquiry-follows-them",
    at: "2027-01-01T11:05:00Z",
    title: "What somebody asked comes along with them",
    body: "The message somebody leaves on a form, a landing page or a booking is in the notice you get, at the top of their lead, and on the timeline of the person, company and deal they become. Answer from the lead with Write back. A deal made from a lead, a proposal or a campaign meeting now has its person on it.",
    href: "/v2/inbound/leads",
  },
  {
    id: "import-without-email",
    at: "2027-01-01T11:00:00Z",
    title: "Importing people who have no email address",
    body: "The import's check step says how many people are left out only because a CRM contact needs an email address, and one button puts the file into People instead, which doesn't need one. It no longer says that people it leaves out will be imported.",
    href: "/v2/data-enrichment?tab=import-contacts",
  },
  {
    id: "empty-pages-lead-on",
    at: "2027-01-01T10:30:00Z",
    title: "An empty page says how it fills",
    body: "Customers, Renewals and QBRs say that a company becomes a customer when you win a deal with it, and open your pipeline. Companies, Leads and Workflow rules offer the first step too. With nobody in People yet, Data tools no longer says that everyone's email is missing.",
    href: "/customers",
  },
  {
    id: "notices-open-their-page",
    at: "2027-01-01T10:00:00Z",
    title: "Notifications say what happened, and open the right page",
    body: "A notification from the Revenue Engine now names the person and what they did, like \"Pat Lee opened your email\", instead of \"Engagement signal received\". Notices about your customer profile, the enrichment sweep, a colleague who left and the Google Places budget have a link to the page they are about.",
    href: "/v2/inbox?tab=notifications",
  },
  {
    id: "empty-workspace-is-empty",
    at: "2027-01-01T09:30:00Z",
    title: "A new workspace starts empty, as it says",
    body: "A workspace made without sample data still got a sample campaign with made-up people a while later. It no longer does. The sample campaign that comes with sample data can't be started, and the setup list on Home counts only a campaign of your own. To remove sample data, open Settings → Danger zone.",
    href: "/v2/settings/danger",
  },
  {
    id: "invites-name-offered-times",
    at: "2027-01-01T09:00:00Z",
    title: "A meeting invite never names a time that's gone",
    body: "When one of the offered times has passed, been taken or falls on a holiday, it now leaves the invite's text as well as its links. The card shows the text as it will be sent. New times also keep your own wording more often, and if a change to a proposal can't be saved, the box stays open with what you typed.",
    href: "/v2/meetings?view=suggested",
  },
  {
    id: "deleted-person-stops",
    at: "2027-01-01T08:00:00Z",
    title: "Deleting someone ends what was still going on about them",
    body: "Their campaigns and sequences stop, and open tasks about them are cancelled. Before, a campaign could still send its LinkedIn steps, and a sequence went on making tasks about nobody. Deleting a deal or a proposal cancels its open tasks too, and the box says so. To make sure nobody writes to someone again, opt them out instead.",
    href: "/v2/people",
  },
  {
    id: "ai-draft-whole",
    at: "2027-01-01T07:40:00Z",
    title: "An AI draft that breaks off no longer costs you your text",
    body: "In the email builder, your text stays until the rewrite is finished, and one press puts the old text back. In a reply, what you typed can be put back after an AI draft took its place. A draft that stopped before its end now says so, in replies, proposals and company briefs.",
    href: "/v2/inbox?tab=mailbox",
  },
  {
    id: "agreements-read",
    at: "2027-01-01T07:20:00Z",
    title: "Open an agreement to read it",
    body: "On a deal or a company, press Read on an agreement to see its text, who signed it, when and from where. A draft can now be changed instead of typed again, and a paper one takes the day it was signed. The notice that somebody signed opens the agreement, and the signer can print a copy and keeps it after the end date.",
    href: "/pipeline",
  },
  {
    id: "public-pages-kinder",
    at: "2027-01-01T07:00:00Z",
    title: "Your forms and booking pages keep more visitors",
    body: "When a visitor's connection drops, your forms, booking, chat and proposal pages now offer to try again. They used to say the link was paused or invalid. Each page names your company, the browser can fill in a visitor's name and email, and a cancelled booking offers another time.",
    href: "/v2/inbound",
  },
  {
    id: "client-answers-reach-you",
    at: "2027-01-01T06:30:00Z",
    title: "You hear it when a client answers your proposal",
    body: "When a client asks for changes, accepts, declines or needs more time, the person who wrote the proposal is told, and so is the workspace's owner. A change request also becomes a task. The client's page says who the proposal is from, and that their request has arrived. Notifications now open what they are about: the proposal, the deal, your tasks, the meeting.",
    href: "/v2/inbox?tab=notifications",
    main: true,
  },
  {
    id: "formatted-text-shows",
    at: "2027-01-01T06:15:00Z",
    title: "Lists, headings and links show as you wrote them",
    body: "Bullets, numbers, headings, quotes and the space between paragraphs now show in every text box, in every email preview and on the proposal page your client opens. Company briefs are laid out too. Emails are shown on white in the dark theme, so their text can always be read, and the email builder shows the whole of a long block.",
  },
  {
    id: "messages-with-a-gap",
    at: "2027-01-01T05:45:00Z",
    title: "A campaign message with a gap in it waits for you",
    body: "If the AI left something like [your link] or [time] in a message, nothing goes to that person until somebody fills it in. The campaign's Sequences tab lists them under “Has a gap”, and Start tells you how many there are. Your name and your booking link are filled in by themselves. Editing a paused person's message now changes the one that will be sent.",
    href: "/are/campaigns",
    main: true,
  },
  {
    id: "tasks-of-deleted-records",
    at: "2027-01-01T05:20:00Z",
    title: "Clear the tasks nobody can do any more",
    body: "When a person or a deal is deleted, its open tasks stayed on the list for good. Tasks now says how many there are, shows them, and cancels them in one go if you say so. They stay under All, where each can be reopened.",
    href: "/v2/tasks",
  },
  {
    id: "phone-lists",
    at: "2027-01-01T05:00:00Z",
    title: "Mailboxes, customers and lists fit a phone",
    body: "On a phone your mailboxes, your customers and the people on a list are cards now, with everything about one in one place and its buttons beside the name. Before, most of it sat past the right edge. Deal alerts show the whole name, and all their buttons fit.",
    href: "/v2/settings/mailboxes",
  },
  {
    id: "asks-first",
    at: "2027-01-01T04:40:00Z",
    title: "Velocity asks before typed work is left behind",
    body: "Leave a proposal's details or prices, a deal's win or loss reason, a sequence's settings, a chat agent, a help article, a tour or a meeting you are changing, and Velocity asks first. A half-written note on a campaign's person waits for you under that person. And a deal's reason no longer goes back when you change something beside it.",
    href: "/v2/sequences",
  },
  {
    id: "save-knows", at: "2027-01-01T04:20:00Z",
    title: "Settings: Save tells you whether anything is unsaved",
    body: "In the settings forms, Save is now only on when something has changed, so a Save you can press means it isn't saved yet. Velocity asks before you leave a form with changes in it, and saving one form no longer undoes what you changed in another on the same page. Typing a new AI key no longer clears the model you chose for it.",
    href: "/v2/settings/workspace",
  },
  {
    id: "red-means-lost", at: "2027-01-01T04:08:00Z",
    title: "A red button now means something will be lost",
    body: "Questions such as \"Verify this address?\", \"Run discovery?\" and \"Re-score these leads?\" had the same red button as a delete. Now only a question that removes or stops something, or that gives up control of it, has a red one. What each of them costs is still said before you press.",
  },
  {
    id: "people-list-shows-more", at: "2027-01-01T04:07:00Z",
    title: "The People list shows more of each person at once",
    body: "The name column takes half the room it did, so the score and the company are in view without scrolling sideways. What campaign someone is in now stands under their name. On a phone, a card leaves out what isn't known, so more people fit on the screen, and a lead's card shows the next action too.",
    href: "/v2/people",
  },
  {
    id: "buttons-stay-in-reach", at: "2027-01-01T04:06:00Z",
    title: "The buttons in a list stay where you can reach them",
    body: "On Campaigns, Leads, Sequences, Products, Lead routing and Users and teams, a row's buttons no longer slide off the right edge. The one you use most stays visible and the rest are under the three dots. On a phone, Campaigns and Sequences are cards now, with the numbers and the buttons on them.",
    href: "/are/campaigns",
  },
  {
    id: "say-who-you-sell-to", at: "2027-01-01T04:05:00Z", main: true,
    title: "Say who you sell to yourself",
    body: "The ICP page only worked once the AI had won deals to learn from. A manager can now write the first profile by hand: job titles, industries and places, or one sentence the AI turns into those. What you write is kept when the AI learns more later. The setup list on Home now shows on both Today and Pipeline.",
    href: "/are/icp",
  },
  {
    id: "launch-says-what-is-missing", at: "2027-01-01T04:04:00Z",
    title: "A launch that can't go yet says how to fix it",
    body: "When a new campaign can't start, the New campaign box keeps the reason on screen. With no mailbox, a button saves a draft and takes you to add one. With nobody to look for, a button goes back to Targeting; such a campaign used to start and find no one. On a plan, the box offers only the prospect source your plan uses.",
    href: "/are/campaigns",
  },
  {
    id: "goals-you-set", at: "2027-01-01T04:03:00Z",
    title: "Goals on Home are yours to set",
    body: "The cards on Home's Pipeline view used to start with goals nobody had chosen, such as $5.0M of pipeline. A card now has a goal only after you set one. Goals you set before are kept.",
    href: "/v2/home?view=pipeline",
  },
  {
    id: "paused-campaign-waits", at: "2027-01-01T03:35:00Z",
    title: "A paused campaign's emails say they are waiting",
    body: "On Emails they read \"Waiting\" with the reason, where they used to read \"Scheduled\" with a date that had passed. The Scheduled box counts how many wait. The campaign's own page says its overdue steps go once it is started, and get new times then.",
    href: "/v2/emails",
  },
  {
    id: "easier-to-read", at: "2027-01-01T03:34:00Z",
    title: "Easier to read, above all in the dark theme",
    body: "Figures, links and status words that were too pale now stand out on every page, in light and dark. Names cut off with \"…\" show in full when you rest the pointer on them. Pop-up boxes keep their words while they close, and a second click on the way out does nothing.",
    href: "/v2/settings/appearance",
  },
  {
    id: "long-chats-go-on", at: "2027-01-01T03:05:00Z",
    title: "Elsie keeps up in a long chat",
    body: "After about a dozen questions in one chat, Elsie went on from how it began and had lost her latest answers. She now goes on from the last thing said, and asks you to say it again when you mean something from too far back. Ask AI in Help does the same.",
  },
  {
    id: "left-out-reasons-say-it-alike", at: "2027-01-01T02:50:00Z",
    title: "A campaign's left-out reasons count and read alike",
    body: "On a campaign's Rejections tab, picking a reason now lists everybody it was counted for; some were missing before. Where a reason mentions a data source, it is called by its number, such as Source 1, there, in the CSV file, in the weekly digest and on a person's page, as in the rest of Velocity.",
    href: "/are/campaigns",
  },
  {
    id: "home-fits-without-email", at: "2027-01-01T02:35:00Z",
    title: "Home shows the good fits who have had no email",
    body: "People to reach out to could end at \"Nobody new to suggest\" while good fits with a confirmed address had never been written to. The card now says how many there are and opens the list, so you can see who a campaign left out and decide for yourself.",
    href: "/v2/home",
  },
  {
    id: "people-by-outreach", at: "2027-01-01T02:15:00Z",
    title: "List the people nobody has written to",
    body: "People has an Outreach filter: no email yet and in no campaign, in a campaign but no email yet, emailed without an answer, or answered. With Fit score it finds the good fits nobody has contacted. It stays in a saved search, and Select all takes exactly those people.",
    href: "/v2/people?outreach=untouched",
  },
  {
    id: "campaign-mail-on-timeline", at: "2027-01-01T01:45:00Z",
    title: "A person's activity shows the emails campaigns sent them",
    body: "Activities said \"No activity yet\" for people a campaign had written to. Each email is now there with its date, its campaign and how it began, and says so when it came back undelivered. The same goes for their lead.",
    href: "/v2/people",
  },
  {
    id: "person-outreach-standing", at: "2027-01-01T01:10:00Z", main: true,
    title: "See where a person stands with outreach",
    body: "A person's page, and the panel beside People, now say whether anybody has written to them and whether they answered. Under it is every campaign and sequence that has them, had them or left them out, with the reason, and what keeps automatic outreach away. One press opens their emails.",
    href: "/v2/people",
  },
  {
    id: "teal-words-read-easily", at: "2027-01-01T00:40:00Z",
    title: "Links in the teal theme are easier to read",
    body: "On a light page, links and other teal words were too pale to read comfortably. They are now a deeper teal. Buttons, icons, dark mode, the other colour themes and your workspace's own brand colour look the same as before.",
    href: "/v2/settings/appearance",
  },
  {
    id: "tasks-name-their-person", at: "2027-01-01T00:05:00Z",
    title: "Tasks say who they are for",
    body: "Home, Tasks and Calls show the name of the person, company or deal a task is about, and say so when that record was deleted instead of opening a page that isn't there. Also: in an email's body you can click anywhere in the box to start typing, and the sort box in People opens on the sort you have.",
    href: "/v2/tasks",
  },
  {
    id: "accepted-by-email-is-booked", at: "2026-12-31T23:35:00Z", main: true,
    title: "An invite accepted by email counts as booked",
    body: "Some calendars never report an answer, and then a yes that came by email left the meeting waiting. It is now booked within 15 minutes: it counts in your numbers, sequences to that person stop, and they get the usual reminder the day before. A maybe still waits.",
    href: "/v2/meetings",
  },
  {
    id: "shared-mailbox-answers-said-right", at: "2026-12-31T23:10:00Z",
    title: "Sharing a mailbox says rightly where answers go",
    body: "For a SendGrid mailbox with its own address as Reply-to, the box said answers come to the other workspace's Inbox. They go to that address. The box now says so, and that clearing the Reply-to on the Sending accounts page brings them to the Inbox.",
    href: "/v2/settings/sharing",
  },
  {
    id: "mailbox-list-sender-names", at: "2026-12-31T22:58:00Z",
    title: "Your mailbox list shows the name people see",
    body: "Under each address in Settings, Mailboxes you now see the sender name on its emails. It replaces an email alias count that always said 0. Also, a sales target keeps the name of somebody who was deactivated, and Save on the Email signature page wakes up only when there is something to save.",
    href: "/v2/settings/mailboxes",
  },
  {
    id: "mailboxes-with-any-workspace", at: "2026-12-31T22:35:00Z",
    title: "Share any mailbox with any of your workspaces",
    body: "Settings, Sharing now shows every mailbox with a tick for each workspace you run, laid out like shared keys, and one tick for all of them. Mailboxes whose inbox Velocity reads can be shared too: each answer goes to the Inbox of the workspace that sent the email it answers, also after you stop sharing.",
    href: "/v2/settings/sharing",
  },
  {
    id: "settings-between-workspaces", at: "2026-12-31T21:55:00Z", main: true,
    title: "Let another workspace follow your settings",
    body: "Under Settings, Sharing, an admin of both workspaces can tick what the other one follows: company profile, brand, time zone, sending rules, campaign defaults, autopilots and AI models. You see what would change before it does. Later changes are passed on by themselves. Stop at any time, and the other workspace keeps the settings or goes back to its old ones.",
    href: "/v2/settings/sharing",
  },
  {
    id: "mailboxes-between-workspaces", at: "2026-12-31T21:50:00Z", main: true,
    title: "Let another workspace send from your mailboxes",
    body: "Admins of two workspaces can tick, under Settings, Sharing, which mailboxes the other one may send from. The password or key stays where it is, the daily and hourly limits count what both send, and somebody who unsubscribes from one is left alone by the other. Untick to stop. An emptied From name or Reply-to on a sending account is now really taken off.",
    href: "/v2/settings/sharing",
  },
  {
    id: "answers-while-mailboxes-are-off", at: "2026-12-31T21:49:00Z",
    title: "Answers still arrive while your mailboxes are off",
    body: "Where answers come straight into Velocity, switching off the last mailbox also threw away what people wrote back to email already sent. They now reach your Inbox either way, under the mailbox they answer.",
    href: "/v2/inbox",
  },
  {
    id: "room-beside-elsie", at: "2026-12-31T21:30:00Z",
    title: "Pages keep their shape with Elsie's suggestions open",
    body: "With her suggestions open beside a page, Home squeezed its five number cards until their names were cut off. Cards now wrap onto the next row until there is room. The bar at the top shows your workspace's whole name, and the search box gives way instead.",
    href: "/v2/home",
  },
  {
    id: "hourly-limit-that-holds", at: "2026-12-31T21:10:00Z",
    title: "A mailbox's hourly limit shows what really applies",
    body: "Mailboxes said 6 an hour even where no hourly limit was on. It now says Not set, and one click opens the setup to choose one. A number you type there, or bring in with a file, applies right away. A mailbox added under Sending accounts now starts at 50 emails a day, not 500. Switching on the opt-out line fills in its text, and the setup uses the whole screen.",
    href: "/v2/settings/mailboxes",
  },
  {
    id: "brand-voice-keeps-its-word", at: "2026-12-31T20:45:00Z",
    title: "Emails start in your brand colour, and Brand voice is simpler",
    body: "New headers and buttons in the Email builder take the colour from Settings, Branding, with a label you can read on it. Brand voice no longer asks for a sender name, a signature or colours: no email used what was typed there. It now links to the pages that set them.",
    href: "/v2/settings/brand-voice",
  },
  {
    id: "publish-what-you-see", at: "2026-12-31T20:15:00Z", main: true,
    title: "The Email builder publishes what you see",
    body: "Publish, Preview and Duplicate left out whatever you typed in the last half minute, and Publish then put the older version back on screen. All three now use what is on screen. Publish also names what is still unfinished, such as a button without a link.",
    href: "/email-builder",
  },
  {
    id: "typing-stays-while-saving", at: "2026-12-31T20:10:00Z",
    title: "What you type while something saves stays",
    body: "In settings, brand voice, signatures, custom fields, company plans and deal scorecards, words typed right after pressing Save could vanish when the save finished. They stay now, and the page still tells you they aren't saved.",
  },
  {
    id: "fresh-page-per-workspace", at: "2026-12-31T20:05:00Z",
    title: "Switching workspace clears what you had ticked",
    body: "Rows ticked in one workspace stayed ticked after you switched to another, with the buttons for them still on screen. Each workspace now starts with nothing ticked and its boxes closed.",
  },
  {
    id: "what-matters-first", at: "2026-12-31T20:00:00Z",
    title: "What's new starts with what matters",
    body: "The list had grown too long to read. It now opens with the changes worth knowing about, and keeps the smaller improvements together below them.",
  },
  {
    id: "assist-off-the-page", at: "2026-12-31T19:55:00Z",
    title: "Elsie Assist no longer covers the page by itself",
    body: "On a wide screen the pane sits beside the page and stays as you left it. On a phone or a small window it lies over the page, so it now opens only when you press its button, and goes away when you follow one of its suggestions.",
  },
  {
    id: "dates-with-years", at: "2026-12-31T19:40:00Z",
    title: "Older dates say their year",
    body: "From January on, \"Apr 30\" could be last April or this coming one. Tasks, emails, replies, calls, meetings and campaigns now add the year to a date from another year, unless it is only weeks away.",
  },
  {
    id: "files-kept", at: "2026-12-31T19:25:00Z",
    title: "Pages open with less waiting between visits",
    body: "Your browser asked about every part of Velocity again on each visit. It now keeps each part until an update changes it, so a page you have opened before opens without that wait.",
  },
  {
    id: "smaller-downloads", main: true, at: "2026-12-31T19:10:00Z",
    title: "Pages download a fraction of what they did",
    body: "What Velocity sends to your browser is compressed now, so a page downloads three to ten times less. In a large workspace Tasks went from 576 KB to 54, and the Revenue Engine from 359 to 65. You will notice it most on a phone or a slow connection.",
  },
  {
    id: "faster-pages", at: "2026-12-31T19:00:00Z",
    title: "Company pages and Campaign results open faster",
    body: "Both waited two seconds or more for one question about your replies. They no longer do. On the Emails page, an email that hasn't gone out now ends in [sender's name] until its mailbox is picked.",
    href: "/v2/analytics/campaign-results",
  },
  {
    id: "emails-as-read", at: "2026-12-31T18:45:00Z",
    title: "Scheduled campaign emails read the way they will arrive",
    body: "The Emails page and the campaign's message preview showed {{company}} and {{first name}} where the person's company and name will be. Now you read what they will read. An email that hasn't gone out says its mailbox is picked when it goes, and its date is no longer called Sent. Renewals and QBRs also open faster.",
    href: "/v2/emails",
  },
  {
    id: "held-not-due", at: "2026-12-31T18:25:00Z",
    title: "Engine status no longer calls paused work due",
    body: "Steps of a paused campaign or sequence counted as due, some for months, as if an engine had stopped. Now only what an engine will really take counts as due. The rest is listed as on hold, with the reason: the campaign or sequence isn't running, or outbound is paused for the workspace.",
    href: "/engine-status",
  },
  {
    id: "switch-asks-first", at: "2026-12-31T18:10:00Z",
    title: "Switching workspace asks about unsaved changes",
    body: "Velocity asks before you leave a page with changes you haven't saved. Switching to another workspace didn't ask and threw them away; now it does. Signing out asks too, also when a note, message or email you started isn't finished. And a LinkedIn post you began stays in the workspace you wrote it in.",
  },
  {
    id: "scores-follow-company", at: "2026-12-31T17:55:00Z",
    title: "Fit scores follow the company too",
    body: "When you correct a company, for example its industry, the people who work there get a new fit score within minutes. It could take a week. On the Fit rules page, what you type while a save is under way now stays in the form, and a rule you haven't filled in yet no longer says that it matches nobody.",
    href: "/v2/settings/fit-rules",
  },
  {
    id: "verify-once", at: "2026-12-31T17:35:00Z",
    title: "An address several people share is verified once",
    body: "Verify emails on People paid one credit for each person, also when two of them had the same address. It checks each address once now and gives everybody with that address the result, also when you verify one person. Somebody set aside because they left stays set aside until you verify them yourself.",
    href: "/v2/people",
  },
  {
    id: "left-or-not", at: "2026-12-31T17:15:00Z",
    title: "Somebody who left a committee hasn't left their job",
    body: "A reply like \"I'm no longer part of the purchasing committee\" was read as having left the job, and their address was marked invalid though it still works. That is told apart now. And when somebody really has left, every person in People with that address is set aside, not only the one the reply was filed under. A shared inbox such as office@ stays in use for the others.",
    href: "/v2/inbox",
  },
  {
    id: "suggested-not-met", at: "2026-12-31T17:00:00Z",
    title: "People to reach out to: nobody you are already talking to",
    body: "The card on Home still offered people who had a meeting waiting for your yes, a finished task or a logged call. It leaves them out now, and reads further down the list when the best fits are taken. The line about good fits without a confirmed address says how many were never checked and how many were checked without a clear answer, so you know before you spend credits.",
    href: "/v2/home",
  },
  {
    id: "verify-in-turn", at: "2026-12-31T16:25:00Z",
    title: "Verify a long list, the best fits first",
    body: "Verify emails on People was switched off for more than 200 people. Managers can now press it on up to 5,000: it verifies 200 at a time, starting with the addresses nobody has verified and the best fits among them, and says how many are left. Press it again to go on. You still confirm the credits first. On a phone, People, Companies and Leads now let you select a whole page in one tap.",
    href: "/v2/people",
  },
  {
    id: "unconfirmed-fits", at: "2026-12-31T16:00:00Z",
    title: "Good fits a campaign can't write to",
    body: "Campaigns only write to email addresses that are confirmed, so good fits with an address nobody has verified were left out without a word. People to reach out to on Home now says how many there are and opens exactly those people, so a manager can select them and choose Enrich, then Verify emails.",
    href: "/v2/home?view=today",
  },
  {
    id: "company-industry", main: true, at: "2026-12-31T15:50:00Z",
    title: "Find people by their company's industry",
    body: "The Industry filter on People found almost nobody, because it read a field that is blank for nearly everyone. It now uses the industry of the company a person works at, and offers the most common ones to pick from. The Industries column, its sort, the export and a person's own page show it too, and an industry rule on Fit rules counts it, as scores are refreshed.",
    href: "/v2/people",
  },
  {
    id: "fit-filter", at: "2026-12-31T15:45:00Z",
    title: "Show only the good fits",
    body: "People can be filtered by Fit score: excellent, good, fair, not a fit or not scored yet. It works with the other filters, stays in a saved search, and Select all takes everyone it matches, so the best people go into a list or a sequence in one go. Asking Elsie for good fits now goes by that score too, not by how complete a record is.",
    href: "/v2/people?fit=excellent,good&sort=fit",
  },
  {
    id: "fit-rules", main: true, at: "2026-12-31T15:15:00Z",
    title: "Say who is a good fit",
    body: "The rules behind the Fit score have a page now: Settings, Fit rules. Write them in plain words, such as job title mentions superintendent or principal, and say how much each one counts. You see at once how your own people would come out, before anything is saved. When an admin saves, everyone is scored again, and earlier rules can be put back.",
    href: "/v2/settings/fit-rules",
  },
  {
    id: "scores-keep-up", at: "2026-12-31T14:15:00Z",
    title: "Fit scores keep up by themselves",
    body: "Most people said Not scored, because a fit score was only worked out when somebody pressed Recalculate. Velocity now scores new people and companies within about ten minutes by your workspace's fit rules, and again when they or the rules change. People can be sorted by Fit score. Press a score to see what it is made of.",
    href: "/v2/people?sort=fit",
  },
  {
    id: "people-to-reach", main: true, at: "2026-12-31T13:45:00Z",
    title: "Home suggests people worth reaching out to",
    body: "The Suggested leads card listed whoever was added last. It is now People to reach out to: your best fits with a checked address that nobody is working on yet, then your newest people without a score. Anyone already in a campaign or sequence, written to, given a task, unsubscribed or set aside is left out. Press a name to open that person. Nothing is sent.",
    href: "/v2/home?view=today",
  },
  {
    id: "home-opens", at: "2026-12-31T13:30:00Z",
    title: "Home opens what it shows",
    body: "Press a task, reply, lead, company or deal on Home and that one opens. Before, most did nothing, and Open beside a reply took you to the whole Inbox. Your tasks starts with what is due today, then what slipped most recently, and says when each is due. Recent replies is now called Replies to answer, and shows who wrote.",
    href: "/v2/home?view=today",
  },
  {
    id: "phone-names", at: "2026-12-31T13:15:00Z",
    title: "Names have room on a phone",
    body: "On a phone, the people in a campaign showed as a score and a row of buttons, with no name. Their name, title and address show now, with the buttons underneath. The same goes for rejected people, lists, mind maps, imported files and a record's tasks. Search boxes are wide enough to read what you type, and no button runs off the edge.",
    href: "/are/campaigns",
  },
  {
    id: "past-meetings", main: true, at: "2026-12-31T13:00:00Z",
    title: "Past meetings ask how it went",
    body: "Once a booked meeting's time has gone by, Meetings, Past asks whether it took place. Say they didn't come and a task to book them again is made for you. Invites nobody answered in time used to vanish from the page: they are listed there now, and Offer new times writes a fresh proposal for you to review.",
    href: "/v2/meetings?view=past",
  },
  {
    id: "invite-answers", at: "2026-12-31T12:45:00Z",
    title: "A declined invite is read as one",
    body: "When someone declines your meeting invite by email, the upcoming meeting is now marked declined and they get no reminder. Inbox shows which meeting they answered and any note they wrote. An answer with no note no longer waits under Need an answer, and someone who accepted isn't offered a second meeting.",
    href: "/v2/inbox",
  },
  {
    id: "away-notes-apart", at: "2026-12-31T12:30:00Z",
    title: "Away notes no longer count as replies to answer",
    body: "\"Replies to answer\" on Home and in Inbox now counts what a person wrote. Automatic out-of-office notes are listed apart, and one press on Resume when they're back lets each of those people carry on from the day they return, instead of opening the notes one by one.",
    href: "/v2/inbox",
  },
  {
    id: "reply-names-somebody", main: true, at: "2026-12-31T12:15:00Z",
    title: "When a reply names someone else, add them in one press",
    body: "\"I've left, please contact Dana Reyes\" now shows on the reply as \"Names Dana Reyes\", in away notes too. Open it, check the name and press Add to People: their company is filled in and the sentence is on their timeline. Whoever writes that they no longer work there isn't emailed again. And the button on a reply says what it will do.",
    href: "/v2/inbox",
  },
  {
    id: "visitor-failures-told", main: true, at: "2026-12-31T12:00:00Z",
    title: "You hear about it when a visitor couldn't get through",
    body: "If a booking, a form, a landing page, the website chat, an invitation, an agreement or a proposal fails for a visitor on Velocity's side, the workspace's owner now gets a notice, at most once a day for each. And a form that could not be saved asks the visitor to send it again instead of thanking them.",
    href: "/engine-status",
  },
  {
    id: "server-failures-listed", at: "2026-12-31T11:45:00Z",
    title: "Engine status shows what failed on Velocity's side too",
    body: "For admins: when somebody was told that something went wrong, nothing here said what. Engine status now lists those failures of the last 7 days beside the errors from people's browsers, with how often each happened, how many people met it and what they were doing.",
    href: "/engine-status",
  },
  {
    id: "linkedin-post-waits", at: "2026-12-31T11:30:00Z",
    title: "A LinkedIn post you started waits for you",
    body: "On the LinkedIn page, a post you were writing was gone after a look at another page. It now waits there until you publish it, and so does a comment under somebody's post, each with its own post.",
    href: "/social",
  },
  {
    id: "errors-of-the-week", at: "2026-12-31T11:15:00Z",
    title: "Engine status shows a week of page errors",
    body: "For admins: errors that people's browsers reported are listed for the last 7 days instead of one, with how many people met each and on which pages. And after an update, a Settings section opened in an older tab now loads the new version by itself instead of asking you to reload.",
    href: "/engine-status",
  },
  {
    id: "call-notes-wait", at: "2026-12-31T11:00:00Z",
    title: "Call notes wait while you look something up",
    body: "Notes typed under Log call or Log meeting were gone after a look at the timeline, or once the panel was closed. They now stay with that person, company or deal until you log them, and the tab says (draft). You can start them in the side panel and finish them on the full page.",
  },
  {
    id: "drafts-survive-an-update", at: "2026-12-31T10:45:00Z",
    title: "Your drafts survive an update",
    body: "When Velocity was updated while you worked, the next page could reload and take an unfinished reply, note or email with it. Now they come along, also when you press Reload yourself, and an email box that was open waits under Continue email. Signing out or closing the tab still clears them.",
  },
  {
    id: "letters-to-leads-wait", at: "2026-12-31T10:30:00Z",
    title: "An email to a lead stays with that lead",
    body: "On Leads, an email you started and cancelled was still in the box when you ticked other leads and pressed Send email again. Now each email belongs to the leads it was written for, and waits for them. The Send Email and LinkedIn tabs of a lead or contact keep what you wrote too, and Send Email says (draft).",
    href: "/leads",
  },
  {
    id: "unfinished-emails-wait", main: true, at: "2026-12-31T10:20:00Z",
    title: "An email you didn't finish waits for you",
    body: "In Inbox → Mailbox, closing the email box threw away what you had written. Now it's kept, attachments and all, while the tab stays open: the button reads Continue reply, Continue forward or Continue email until you send it or press Discard. The box also shows which mailbox the email goes out from.",
    href: "/v2/inbox?tab=mailbox",
  },
  {
    id: "linkedin-steps-as-plain-text", at: "2026-12-31T10:10:00Z",
    title: "Edited LinkedIn steps go out as plain text",
    body: "Editing a LinkedIn step in a campaign used the email editor, so the message could reach the person with code around the words, such as <p>. LinkedIn steps now open in a plain box without a subject line, and any already saved the old way are cleaned up as they are sent.",
    href: "/are/campaigns",
  },
  {
    id: "replies-stay-with-their-person", at: "2026-12-31T10:00:00Z",
    title: "A reply you started stays with its person",
    body: "In Inbox → Social → All chats, text typed to one person was still in the box when you opened someone else's chat. Now each chat keeps its own, marked Draft in the list, and messages go out as plain text. A note you started on a record also waits there when you look at another tab, and never turns up on somebody else's record.",
    href: "/v2/inbox?tab=social&view=chats",
  },
  {
    id: "asks-before-leaving", at: "2026-12-31T09:40:00Z",
    title: "Velocity asks before you leave unsaved changes",
    body: "Moving to another page used to drop changes you hadn't saved in a proposal, a workflow, your signature, the brand voice, lead scoring and most Settings pages. Now a link, a menu, a shortcut or your browser's Back button asks first. So does another tab of a proposal, or another rule in Workflows. Choose Stay to go back and save.",
  },
  {
    id: "typed-text-is-kept", main: true, at: "2026-12-31T09:21:00Z",
    title: "A stray tap no longer loses what you typed",
    body: "Tapping beside a pop-up box used to close it, and often what you had typed was gone. Now the box stays open and tells you the text is still there. Tap outside again, or press Esc, to close it anyway. The X, Cancel and Save work as before, and a box you typed nothing in still closes on the first tap.",
  },
  {
    id: "dialogs-fit-any-screen", at: "2026-12-31T09:20:00Z",
    title: "Every pop-up box fits your screen",
    body: "On a phone held sideways, a small window or a zoomed-in page, a pop-up box could run past the top and bottom with its buttons out of reach. Now every box stays on the screen, with a margin at each side, and scrolls, so Save and Cancel can always be reached.",
  },
  {
    id: "sequences-on-a-phone", at: "2026-12-31T08:40:00Z",
    title: "Sequences can be read on a phone",
    body: "On a phone, a campaign's Sequences tab shows each person's name, title, company and email in full, with the status and buttons underneath. In a sequence, each step's subject or message has its own line above the buttons.",
    href: "/v2/sequences",
  },
  {
    id: "names-on-a-phone", at: "2026-12-31T08:22:00Z",
    title: "Names keep their room on a phone",
    body: "On a phone, buttons and dates no longer squeeze the text beside them on Approvals, People, Personas, Forecast, Data health and the audit log. Each person waiting for approval shows which campaign they are for. Figures' labels show in full, and Personas and Snippets have a margin on every screen.",
    href: "/are/approvals",
  },
  {
    id: "calls-on-a-phone", at: "2026-12-31T08:21:00Z",
    title: "Your calls fit a phone, and small green words are clearer",
    body: "On a phone, the title of each call has the whole line, with its priority and due date underneath, as on Tasks. Small green, amber, orange and light blue words across the app are a shade deeper on a light page, and coloured words that had no shade for the dark theme have one.",
    href: "/v2/calls",
  },
  {
    id: "coloured-words-readable", at: "2026-12-31T08:20:00Z",
    title: "Coloured labels you can read",
    body: "Scores, statuses and confidence labels were pale green, amber or red words on a light page, hardest to read on Proposals, the Engine page and the audience profile. The words are now a deeper shade of the same colour. In the dark theme, a few notices that turned grey with dark words on them have a dark background.",
  },
  {
    id: "button-labels-readable", at: "2026-12-31T08:19:00Z",
    title: "Button labels are easier to read",
    body: "On pages with a blue, violet, slate or teal accent, the main button had dark words on a dark colour. Each label is now light or dark to suit its button, in every colour theme, and on your chat page and landing pages too. The colours themselves haven't changed.",
  },
  {
    id: "campaign-start-says-the-same", at: "2026-12-31T08:18:00Z",
    title: "Starting a campaign says the same everywhere",
    body: "Start on the Autopilots page, and Elsie's card when you ask her to start a campaign, now say what the campaign page says: who it writes to, when, how many a day, and anything to know first. If something would make it fail, you are told what to fix and it isn't offered.",
    href: "/v2/workflows",
  },
  {
    id: "campaign-long-silence", at: "2026-12-31T08:17:00Z",
    title: "Restarting an old campaign says who it left waiting",
    body: "When you activate a campaign that has been paused for a while, Velocity now says how many people last heard from it more than 30 days ago and still have steps waiting. Their next step goes out once it runs. To leave someone out, pause or cancel their sequence first.",
    href: "/are/campaigns",
  },
  {
    id: "sources-told-apart", at: "2026-12-31T08:16:00Z",
    title: "Prospect sources you can tell apart",
    body: "Where you tick the sources for a campaign, each prospect database now has its own name, such as Source 1 or Source 2. All of them used to be called \"Prospect source\". The review before you create a campaign uses the same names.",
    href: "/are/campaigns",
  },
  {
    id: "task-queue-in-reach", at: "2026-12-31T08:15:00Z",
    title: "Your task queue is back in reach",
    body: "On Tasks, five AI drafts now show first and the rest are one press away, so your own tasks no longer start below all of them. Also, a link from an email that has run out, or was cut short, now has a button for what to do next.",
    href: "/v2/tasks",
  },
  {
    id: "forms-say-what-to-fix", at: "2026-12-31T08:14:00Z",
    title: "A form that can't be saved says what to fix",
    body: "When something in a form isn't right, Velocity now tells you in a sentence, such as \"Fill in the job title\" or \"The daily limit must be 40 or less\". Most pages used to show a block of program text instead.",
  },
  {
    id: "tasks-in-bulk", main: true, at: "2026-12-31T08:13:00Z",
    title: "Give or cancel many tasks at once",
    body: "On Tasks, press Select, tick the ones you mean or select them all, then give them to a colleague or cancel them. Filters count, so you can hand on every task no one has yet in one go. Your colleague gets one notification, and a cancel can be undone.",
    href: "/v2/tasks",
  },
  {
    id: "tasks-have-an-owner", at: "2026-12-31T08:12:00Z",
    title: "Every new task belongs to somebody",
    body: "Tasks from a sequence, an autopilot or a job change now go to whoever looks after that person or sequence. Approve a draft nobody has yet and it becomes yours; before, it could drop out of sight. On Tasks you can also give a task to a colleague, who is told, and list the ones no one has yet.",
    href: "/v2/tasks",
  },
  {
    id: "proposals-keep-wording", at: "2026-12-31T08:11:00Z",
    title: "A waiting meeting proposal keeps its wording",
    body: "When every time a proposal offers has passed, Velocity moves it to new times and leaves the rest of the invite alone, including anything you changed. Before, the whole invite was written again. To get new wording, press Regenerate.",
    href: "/v2/meetings",
  },
  {
    id: "approval-lists-stop", at: "2026-12-31T08:10:00Z",
    title: "Lists waiting for approval stop growing",
    body: "On Approve, the Task and Meeting Autopilots stop adding once two days' worth is waiting for an answer, and carry on when you approve or dismiss some. The page says so while they wait. Autonomous, and the buttons you press yourself, work as before.",
    href: "/v2/meetings",
  },
  {
    id: "charts-in-dark-theme", at: "2026-12-31T08:09:00Z",
    title: "Charts can be read on the dark theme",
    body: "Chart labels, gridlines and pop-up boxes now use the theme's own colours. On the dark theme the labels were black on a dark background and could not be seen. On the light theme they are now the same grey as other small text.",
    href: "/v2/home?view=pipeline",
  },
  {
    id: "tasks-on-a-phone", at: "2026-12-31T08:08:00Z",
    title: "Tasks can be read on a phone",
    body: "On a phone, the Tasks page now shows each task's whole title, with its priority and due date on the line below. Titles used to be cut to their first few letters. AI drafts and items waiting for your approval got the same room.",
    href: "/v2/tasks",
  },
  {
    id: "elsie-home-agrees", at: "2026-12-31T08:07:00Z",
    title: "Elsie and Home now give the same numbers",
    body: "Elsie's suggestions on Home count what came in during the last 30 days, the same as the cards beside them. On a phone, the three numbers at the top of Home share one row, so there is more room for the list.",
    href: "/v2/home?view=today",
  },
  {
    id: "clear-old-task-drafts", at: "2026-12-31T08:06:00Z",
    title: "Clear old AI-drafted tasks in one press",
    body: "On Tasks, a button now dismisses every AI draft older than 30 days, with an Undo. Nothing is sent, and dismissed drafts are kept in the All view. When you dismiss a suggestion, the autopilot leaves that person alone for 90 days, or that deal until something new happens on it. It used to suggest them again on its next run.",
    href: "/v2/tasks",
  },
  {
    id: "home-new-and-older", at: "2026-12-31T08:05:00Z",
    title: "Home counts what's new, not everything ever left waiting",
    body: "The number under Needs your attention, and the cards below it, are now what came in during the last 30 days. Anything that has waited longer is named on one line underneath, with a link to each list, so nothing is hidden. Paused campaigns are listed there too and no longer add to the number.",
    href: "/v2/home?view=today",
  },
  {
    id: "elsie-longer-reports", at: "2026-12-31T08:04:00Z",
    title: "Elsie can run longer reports",
    body: "Ask Elsie for a report on your contacts, people, emails or activities and she now answers however many rows it has. A report of about 40 rows or more used to fail. She sees the first rows, the full count and the totals, and tells you when there are more than she can list.",
    href: "/reports",
  },
  {
    id: "easier-on-a-phone-or-tablet", main: true, at: "2026-12-31T08:03:00Z",
    title: "Velocity is easier to read on a phone or a tablet",
    body: "On a small screen, Replies, Autopilots, Meetings and some Settings pages squeezed their text into a narrow strip beside the buttons. The text now has its room, with buttons and dates below it. On a tablet held upright, or in a narrow window, the menu now opens from the button at the top left, as on a phone. On a full-size screen it stays where it was.",
    href: "/v2/inbox",
  },
  {
    id: "mailbox-search-by-name", at: "2026-12-31T08:02:00Z",
    title: "Search your Mailbox by someone's name",
    body: "Type the name of someone who has written to you, and the Mailbox search brings their emails and the ones you sent them, old ones too. A search now brings up to 100 matches instead of 30, and says so when there are older ones: add a word to find those.",
    href: "/v2/inbox?tab=mailbox",
  },
  {
    id: "mailbox-on-a-phone", at: "2026-12-31T08:01:00Z",
    title: "Your Mailbox fits a phone, and Load more adds to the list",
    body: "On a phone, Inbox, Mailbox shows your emails, then the one you open, with an arrow to go back. Mailboxes and folders are behind the button at the top. Load more now adds older emails below instead of taking the newer ones away, and it's in the Central Inbox too. An email you delete or move leaves the list right away.",
    href: "/v2/inbox?tab=mailbox",
  },
  {
    id: "mailbox-search-looks-everywhere", main: true, at: "2026-12-31T08:00:00Z",
    title: "Mailbox search looks through all your email",
    body: "Searching in Inbox, Mailbox looked through the newest 30 emails, so older ones could be missing from the results without a word. With an Outlook or Gmail mailbox it now searches the subject and text of every email you have, sent ones too. Deleted and junk mail show only when you search in those folders.",
    href: "/v2/inbox?tab=mailbox",
  },
  {
    id: "mailbox-shows-your-answers", at: "2026-12-31T07:00:00Z",
    title: "Your Mailbox scrolls, and shows your answers",
    body: "In Inbox, Mailbox, long emails and long message lists were cut off at the bottom and the right, with no way to scroll. They scroll now, and dates show in the list. With an Outlook or Gmail mailbox, a conversation also shows your own answers. Delete and Move still act only on the newest email in the open folder, and \"Mark unread\" stays unread.",
    href: "/v2/inbox?tab=mailbox",
  },
  {
    id: "answers-from-outlook-count", main: true, at: "2026-12-31T06:00:00Z",
    title: "Answers you send from Outlook or Gmail count",
    body: "\"Waiting on you\" and \"Going quiet\" only knew about emails sent from Velocity, so someone you had answered from Outlook, Gmail or your phone stayed on the list. With a connected Outlook or Gmail mailbox, those answers now count within about ten minutes. The company's health score and check-in reminders use them too.",
    href: "/v2/inbox",
  },
  {
    id: "invitation-answers-are-from-people", at: "2026-12-31T05:00:00Z",
    title: "An answer to your invitation counts as a person writing",
    body: "Someone who declined a calendar invitation could be mistaken for a newsletter, and so left out of your notifications and \"Waiting on you\". Now they show. An acceptance needs no answer, so it isn't listed as waiting. A newsletter from a company you work with no longer makes its deal look active.",
    href: "/v2/inbox",
  },
  {
    id: "notifications-from-people", at: "2026-12-31T04:00:00Z",
    title: "Notifications for people, not newsletters",
    body: "Every email that arrived used to ring as \"Reply from\", newsletters and cold pitches included. Now you hear about replies to your emails, and about contacts, leads and companies you know. Each has a switch in Notification Preferences. \"Waiting on you\" leaves mass mailings out too. Every email is still in your Mailbox.",
    href: "/v2/inbox?tab=notifications",
  },
  {
    id: "one-copy-of-each-email", at: "2026-12-31T03:00:00Z",
    title: "Each email reply shows once, and Done stays done",
    body: "Some replies from connected mailboxes were saved twice, so they showed twice, notified you twice and counted twice. Each one now shows and counts once, the ones already here included. In \"Waiting on you\", Done clears the whole conversation instead of bringing back the message before it.",
    href: "/v2/inbox",
  },
  {
    id: "every-reply-readable", at: "2026-12-31T02:00:00Z",
    title: "Every email reply can be read, and its words are used",
    body: "Many Outlook emails arrive without a plain-text version. Those replies opened empty, and the AI judged them, or drafted your answer, without seeing what they said. Velocity now reads the words in them everywhere. Replies with a large picture in the signature, which could go missing, now come in too.",
    href: "/v2/inbox",
  },
  {
    id: "inbox-opens-faster", at: "2026-12-31T00:45:00Z",
    title: "The Inbox opens faster",
    body: "With a busy mailbox connected, the \"Waiting on you\" list could hold the Inbox up for a few seconds. It now reads only the emails it shows.",
    href: "/v2/inbox",
  },
  {
    id: "plain-setup-words", at: "2026-12-31T00:20:00Z",
    title: "Connected accounts says plainly what isn't available yet",
    body: "The Microsoft 365 card showed server setup details that only the people who run Velocity can act on. It now says in plain words when connecting a Microsoft account isn't available yet, and that there is nothing for you to set up.",
    href: "/v2/settings/connected-accounts",
  },
  {
    id: "data-health-faster", at: "2026-12-30T23:59:00Z",
    title: "Data Health loads faster",
    body: "Checking for people who are in both People and your contacts could take more than half a minute in a large workspace. Velocity now looks each address up directly instead of reading everyone.",
    href: "/data-health",
  },
  {
    id: "header-buttons-fit", at: "2026-12-30T23:58:00Z",
    title: "Buttons no longer run off the side of the page",
    body: "On a laptop, some buttons at the top of a page were cut off at the right edge: Connect Account in Settings, and Clone and Archive on a campaign. They now move to a second line when they don't fit. On Connected accounts, the one-time set-up buttons are under More.",
    href: "/v2/settings/connected-accounts",
  },
  {
    id: "own-targeting-own-scoring", main: true, at: "2026-12-30T23:08:00Z",
    title: "Campaigns with their own targeting are scored on it",
    body: "The ICP page's anti-patterns, learned from past deals, no longer lower a prospect's score in a campaign that has its own job titles or industries. To leave people out of such a campaign, use Never target in its Settings. Scores already given stay as they are.",
    href: "/are/campaigns",
  },
  {
    id: "confirm-email-links", at: "2026-12-30T22:50:00Z",
    title: "Confirming a new account's email is easier",
    body: "When someone new signs up, any confirmation link we sent them in the last day now works, not only the newest one. Opening a link again after confirming says the address is already confirmed instead of showing an error, and a link that has run out has a button to send a new one.",
  },
  {
    id: "voice-faster-hello", at: "2026-12-30T20:20:00Z",
    title: "Voice agents say hello sooner",
    body: "On AI calls the agent now gets ready while the phone is still ringing, so it can speak soon after someone picks up. If they say nothing, it greets them within about a second instead of two or more. The call log shows how long the hello took.",
    href: "/v2/calls?view=ai",
  },
  {
    id: "voice-short-calls", at: "2026-12-30T20:10:00Z",
    title: "AI calls are shorter and go straight to the meeting",
    body: "When a voice agent calls someone, it says a simple hello, asks for less than a minute of their time, gives one plain reason for calling and asks for a meeting. It no longer asks several questions first. If the person is unsure, it asks one, and it takes a clear no for an answer.",
    href: "/v2/calls?view=ai",
  },
  {
    id: "voice-greets-first", at: "2026-12-30T19:40:00Z",
    title: "Voice agents say hello first when nobody speaks",
    body: "If someone answers an AI call and says nothing, the agent now greets them after about two seconds. It also hears a hello said the moment they pick up. Some finished calls were missing their summary, timeline entry and notice; new calls get them. The call log updates by itself during a call.",
    href: "/v2/calls?view=ai",
  },
  {
    id: "download-everything", main: true, at: "2026-12-29T23:50:00Z",
    title: "Download everything in your workspace",
    body: "A super admin can now take away the whole workspace as one ZIP file: every record as spreadsheets, your attachments, and the newest PDF of each quote and account brief. It's in Settings, Danger Zone, and replaces the summary that only had counts.",
    href: "/v2/settings/danger",
  },
  {
    id: "ended-membership-read-only", at: "2026-12-29T23:49:00Z",
    title: "If a membership ends, you have 30 days to export",
    body: "Its workspaces become read-only: you can open everything and download it, but nothing can be changed. We email you when it ends, 7 days before a workspace is due for deletion, and when it has been deleted. Renew before then and everything opens again as you left it. Nothing changes while your membership is active.",
    href: "/settings",
  },
  {
    id: "campaign-emails-second-pass", at: "2026-12-29T20:46:00Z",
    title: "Campaign emails: fewer guesses, easier to read",
    body: "Campaign emails no longer promise results, mention a talk you never had, say what most companies do, or state our guesses about a company as fact. Market research written for one industry stays out of campaigns aimed at another. Long emails now come in short paragraphs. The AI adds no sign-off of its own, so write your signature under Settings, Email Prompt Editor in each campaign.",
    href: "/are/campaigns",
  },
  {
    id: "voice-put-through", main: true, at: "2026-12-29T20:14:00Z",
    title: "Voice agents can put a caller through to a person",
    body: "Give an agent a phone number under Settings, Voice agents and numbers. When a caller asks for a person, or it can't wait, the agent rings it and says who is calling and why. Press 1 to take the call. If nobody does, the agent comes back, takes a message and alerts you. It works on Plivo numbers, on weekdays from 9 to 5 unless you choose any time.",
    href: "/v2/calls?view=ai",
  },
  {
    id: "voice-incoming-by-reason", at: "2026-12-29T20:13:00Z",
    title: "Incoming AI calls: help first, and messages taken",
    body: "When a customer rings, the agent now works out whether they need support, have a billing question or a complaint, or want to buy, and answers to suit instead of steering everyone to a meeting. If it can't help, it takes a message, which becomes a call task for the agent's owner with an alert.",
    href: "/v2/calls?view=ai",
  },
  {
    id: "voice-call-summaries", main: true, at: "2026-12-29T20:12:00Z",
    title: "Every AI call gets a summary, and promises become tasks",
    body: "After each AI call, Velocity writes down why the person called, their mood, how urgent it is and anything that was promised. Promises your side made become tasks for the owner, and urgent calls send an alert. Open a call in the call log to see it above the full transcript.",
    href: "/v2/calls?view=ai",
  },
  {
    id: "campaign-emails-on-subject", at: "2026-12-29T19:55:00Z",
    title: "Campaign emails stay on the subject, with nothing made up",
    body: "The AI now writes every campaign email about what that campaign offers, which you can edit under Settings, Email Prompt Editor. It's told never to invent clients, results or guides, and each email is checked: one that claims something you haven't written down is rewritten, or held for you to look at. Emails already waiting to go don't change.",
    href: "/are/campaigns",
  },
  {
    id: "voice-agent-hint-and-opening", at: "2026-12-29T19:30:00Z",
    title: "Voice agents: the language hint works, the AI notice stays",
    body: "A voice agent's language hint now works on every call. Before, calls the agents placed ignored it. On numbers registered with xAI, writing your own instructions used to replace the built-in script, including the part where the agent says it's an AI. Your instructions now add to that script, and every agent that answers says it's an AI and that the call is transcribed.",
  },
  {
    id: "ended-membership-data", at: "2026-12-29T18:08:00Z",
    title: "When a membership ends, its prospect data stops",
    body: "Once a membership is over, our prospect databases can't be used in its workspaces, searches and previews included, until it's renewed. Everyone you've already saved stays, and prospect source keys of your own keep working. Nothing changes while your membership is active.",
    href: "/settings",
  },
  {
    id: "extra-workspaces-share", main: true, at: "2026-12-29T16:05:00Z",
    title: "Extra workspaces share your plan's prospect data",
    body: "On a membership plan, a workspace you make for a client now uses the same monthly prospect data as the one you made it from. You can make as many as you need, and the plan's number is what they have between them. Settings, Data sources says how many workspaces share it and what they've all used. Workspaces you already had haven't changed.",
    href: "/settings",
  },
  {
    id: "titles-either-way", at: "2026-12-29T15:19:00Z",
    title: "A job title counts whichever way round it's written",
    body: "Source search and campaigns now read Finance Director, Director of Finance and Director, Finance as the same job, and VP as Vice President. Campaigns used to score the other wording lower, which screened good matches out. And when Velocity has no last name for somebody, your emails, invites and LinkedIn messages leave it out instead of printing (unknown).",
    href: "/v2/people?tab=net-new",
  },
  {
    id: "in-the-news-only-the-county", at: "2026-12-29T14:02:00Z",
    title: "County searches skip lookalikes; credentials aren't names",
    body: "Find people on In the news no longer spends searches on churches, foundations, nonprofits, chambers of commerce and universities that have the county's name in theirs. And when a source sends a credential such as PMP as somebody's last name, Velocity uses the name in their email address if it's spelled out there. If not, it leaves the last name blank and says so on their page.",
    href: "/playbooks",
  },
  {
    id: "in-the-news-own-address", at: "2026-12-28T23:05:00Z",
    title: "Find people no longer turns away the right person",
    body: "In the news checks each person's full record before saving them. Sometimes that record gives the wrong employer for somebody whose verified email address is the county's own. They're now saved under the county. Anyone turned away for that reason earlier is offered again, and saving them costs nothing more.",
    href: "/playbooks",
  },
  {
    id: "in-the-news-both-wordings", at: "2026-12-28T22:12:00Z",
    title: "Find people looks for a title written either way",
    body: "In the news now asks for every role your audience lists, in both word orders, so a Finance Director is also found as Director of Finance. A county is looked up as both Pine County and County of Pine, and its schools, sheriff's office and libraries are left out of the search. Tick a company where nobody was found to look there again.",
    href: "/playbooks",
  },
  {
    id: "count-first", main: true, at: "2026-12-28T21:41:00Z",
    title: "See how many people match before you pay",
    body: "When a ticked prospect source charges for every person it lists, press Count first under your filters on People, Net new. It says how many people match that you haven't had from that source yet. Counting is free and saves nothing, so you can adjust the filters until the number looks right.",
    href: "/v2/people?tab=net-new",
  },
  {
    id: "in-the-news-look-again", at: "2026-12-28T21:40:00Z",
    title: "In the news can look for people again",
    body: "Where Find people came back with nobody, tick the company to look there again. Someone a search already found can still be saved, without paying for that search twice. Each person's full record is now checked before they're saved, so nobody is added who turns out to work somewhere else or in another role.",
    href: "/playbooks",
  },
  {
    id: "in-the-news-no-notices", at: "2026-12-28T20:12:00Z",
    title: "In the news leaves out notices and collections",
    body: "Holiday schedules, road and office closures, toy and food drives, and incidents such as a data breach or an outage no longer show in the news list. None of them is a reason to congratulate anyone. Lines like that already on your list are gone too.",
    href: "/playbooks",
  },
  {
    id: "in-the-news-each-kind", at: "2026-12-28T19:51:00Z",
    title: "In the news no longer skips stories further down",
    body: "Search the news now reads each kind of news by itself, with one AI call for each kind you tick, so it finds more of what is there. It leaves out awards somebody won, people leaving, year-in-review pages, and counties saying what they spend or whom they fund. A county already on your list gets its state when a search can tell it.",
    href: "/playbooks",
  },
  {
    id: "in-the-news-both-searches", at: "2026-12-28T04:36:00Z",
    title: "In the news finds more from your audience's states",
    body: "When an audience names a few states, Search the news now looks for stories from those states as well as across the country, and puts them together. In a check on county news it read three times as many headlines about counties in the chosen states. A search for several topics at once also misses fewer recent stories.",
    href: "/playbooks",
  },
  {
    id: "in-the-news-own-states", at: "2026-12-28T02:10:00Z",
    title: "In the news keeps to your audience's states",
    body: "When an audience names the states it covers, counties, cities and towns in other states are now left out of its news list. The list says how many were left out, and you can show them to correct a state that was read wrong. One with no clear state stays until you choose it.",
    href: "/playbooks",
  },
  {
    id: "in-the-news-states", at: "2026-12-28T01:55:00Z",
    title: "In the news knows which state a county is in",
    body: "Many counties, cities and towns share a name. Each one in the news now shows its state, read from the headline and who published it, and you can change it. Velocity uses it to spot the people you already have there and to look for new ones. It also matches a job title in either word order, and leaves out stories about giving money away.",
    href: "/playbooks",
  },
  {
    id: "playbook-in-the-news", main: true, at: "2026-12-28T01:30:00Z",
    title: "New playbook: In the news",
    body: "Find companies in your audience that just got funding, launched something or have a new leader. Velocity shows each headline with a link to the story, finds the right person there, and drafts a campaign whose emails open with the news. You see what a lookup can cost before it runs, and nothing is sent until you approve it.",
    href: "/playbooks",
  },
  {
    id: "job-change-labels", at: "2026-12-28T00:45:00Z",
    title: "Fewer false job change alerts",
    body: "When someone has held several jobs at one company, LinkedIn labels them \"Full-time\" or \"9 yrs 10 mos\", and Velocity sometimes read that label as the name of a new employer. It now reads the real company name, so those people no longer show as having changed jobs in the alerts or in the Changed jobs playbook.",
    href: "/playbooks",
  },
  {
    id: "playbooks", main: true, at: "2026-12-28T00:35:00Z",
    title: "New: Playbooks, ready-made starting points",
    body: "Pick one of five: people who opened your emails but never replied, people who changed jobs, a new audience, the follow-up after an event, or the one after a meeting or proposal. Each shows who it would reach and who is left out, then makes tasks or a draft for you to review. Nothing is sent until you approve it. Playbooks is in the menu beside Campaigns.",
    href: "/playbooks",
  },
  {
    id: "meeting-invites-valid-only", main: true, at: "2026-12-27T19:30:00Z",
    title: "Meeting invites go only to valid addresses",
    body: "Meeting proposals now follow the same rule as campaigns. If someone's email address isn't marked valid, their card says so and can't be approved. A manager can check the address with Verify on the person's page, and once People has a valid one, the proposal uses it. People who booked through your link, replied to you or agreed a time by phone aren't affected.",
    href: "/v2/meetings",
  },
  {
    id: "booking-link-holidays", main: true, at: "2026-12-27T17:15:00Z",
    title: "Your booking link no longer offers public holidays",
    body: "People can't book you on a public holiday any more. In a US time zone that means the federal holidays, and the weekday each is observed on when it falls on a weekend. Anywhere else it's New Year's Day and Christmas Day. To take bookings on those days, press Availability next to your booking link and switch off Block public holidays.",
    href: "/v2/meetings",
  },
  {
    id: "meeting-proposals-tidy", at: "2026-12-27T05:45:00Z",
    title: "Meeting proposals skip holidays, dead addresses and past no's",
    body: "Proposed times no longer fall on a public holiday. The autopilot leaves out people who declined before, whose proposal you dismissed, or whose address is marked invalid, and each card says so before you approve. You can tick several proposals and dismiss them together. The new Dismissed tab lets you put any of them back.",
    href: "/v2/meetings",
  },
  {
    id: "plain-error-messages", at: "2026-12-27T03:25:00Z",
    title: "Error messages are in plain words",
    body: "When something failed on our side, the message could show a long line of database text. Now it says that something went wrong and to try again, or names what was wrong with what you entered, such as a company name that's too long. The technical details go to our own log so we can fix it.",
    href: "/v2/home",
  },
  {
    id: "reconnects-by-itself", at: "2026-12-27T02:50:00Z",
    title: "A brief connection problem no longer looks like signing out",
    body: "If Velocity loses touch with its database for a few seconds, you used to be told to log in again, even though you were still signed in. Now the page says it's reconnecting and opens by itself when it's back. If you press Save at that moment, it asks you to try again.",
    href: "/v2/home",
  },
  {
    id: "if-clicked-warning", at: "2026-12-27T01:30:00Z",
    title: "\"If clicked\" steps say when clicks can't be counted",
    body: "Velocity hears about clicks only from a mailbox someone signed in to, such as Outlook. In a sequence that sends from any other mailbox, an \"If clicked\" step sends everyone down No. The step now tells you so while you're building it, and also when click tracking is switched off for the workspace.",
    href: "/v2/sequences",
  },
  {
    id: "scanner-clicks-not-counted", at: "2026-12-26T23:55:00Z",
    title: "Mail scanners no longer count as clicks",
    body: "Some companies' mail systems follow every link in an email before the person sees it. That used to count as a click and could send someone down the Yes path of an \"If clicked\" step. Now only clicks that look like a person count. Automatic ones stay on the email's history, marked as not counted. Click totals from before today are unchanged.",
    href: "/v2/sequences",
  },
  {
    id: "deal-last-activity", at: "2026-12-26T23:55:00Z",
    title: "Last activity on deals counts calls, meetings and notes",
    body: "In deal reports, Last activity only moved when the client replied by email, so a deal you were working could look quiet. It is now the newest call, meeting, note or email reply, whether you show it, sort, filter or group by it. Saved reports and Elsie's answers use it too.",
    href: "/reports",
  },
  {
    id: "invitations-by-account", at: "2026-12-26T23:55:00Z",
    title: "LinkedIn steps go by the sender's own invitation",
    body: "When a colleague had already invited someone, a campaign could treat that invitation as its sender's and try to message a person they weren't connected to. Each campaign now goes by its own sender's account. If only a colleague has invited them, the step is skipped, so nobody is invited twice.",
    href: "/are/campaigns",
  },
  {
    id: "found-addresses-shared", at: "2026-12-26T23:55:00Z",
    title: "Addresses Velocity finds reach your contacts",
    body: "When Velocity finds a new email address for someone in People, the contact linked to them now gets it too, if the contact had none or still held the old one. Someone who opted out keeps the address they have, and a checked address is only replaced by another checked one.",
    href: "/v2/people",
  },
  {
    id: "campaigns-skip-customers", main: true, at: "2026-12-26T22:23:00Z",
    title: "Campaigns leave out your customers and open deals",
    body: "Whichever source finds them, people at a customer, people at a company with a deal open, and anyone named on an open deal are no longer added to a campaign. The campaign's log says how many were left out. Someone you add by hand still goes in. LinkedIn steps now send a message, not an invitation, to someone you are already connected to.",
    href: "/are/campaigns",
  },
  {
    id: "addresses-follow-the-person", main: true, at: "2026-12-26T22:23:00Z",
    title: "Correct an address once, and every record follows",
    body: "A new address on a person, contact or lead now replaces the old one on their other records and in the campaigns working them. When LinkedIn shows someone has changed companies, their old work address is marked invalid, so nothing more is sent to it. And one full mailbox no longer blocks an address for good: it takes three failed emails in 90 days.",
    href: "/v2/people",
  },
  {
    id: "meetings-writable-calendar", at: "2026-12-26T22:23:00Z",
    title: "Meetings go on a calendar that can take them",
    body: "If you connected Microsoft 365 for files as well as a calendar, a client confirming a meeting time could get an error, because Velocity picked the connection that only shows events. It now uses the calendar it can add events to, and checks your free time there. With no such calendar, you are told before a proposal goes out.",
    href: "/v2/meetings",
  },
  {
    id: "opens-every-mailbox", at: "2026-12-26T22:23:00Z",
    title: "\"If opened\" works from every mailbox",
    body: "Emails from a mailbox set up with its own server details never counted as opened, so a sequence always took the No path. They are counted now, while open tracking is on. A mail scanner no longer counts as your client opening a proposal or moves its expiry date. Priority scores count only the activity of the person or company they are for.",
    href: "/v2/sequences",
  },
  {
    id: "set-aside-everywhere", at: "2026-12-25T18:23:00Z",
    title: "Sequences leave people alone once you know better",
    body: "Someone archived in People, marked as having left, or whose address is known to be invalid is not added to a sequence, and gets no more automatic email if they are already in one. An opt-out follows the person however they were added. LinkedIn invites by hand ask the stop lists too. Contacts that Elsie adds to a sequence now start at its first step instead of its second.",
    href: "/v2/sequences",
  },
  {
    id: "sent-means-sent", at: "2026-12-25T18:23:00Z",
    title: "A proposal is Sent only once its email has gone",
    body: "If the email fails, the proposal stays a draft and you are told why, so no client is chased about something they never received. If you share the link yourself, set the status to Sent. Automatic follow-ups now wait for your send window, and one that can't be sent tells you instead of waiting unseen.",
    href: "/proposals",
  },
  {
    id: "away-replies-not-counted", at: "2026-12-25T18:23:00Z",
    title: "Away replies no longer count as answers",
    body: "An out-of-office no longer counts in reply rates, step and A/B results, or a lead's score, and once the person writes themselves, the old return date won't restart their sequence. The Emails page's bounced figure now counts campaign email. New people never join an archived company, and you're told when a teammate or the website chat adds a lead that's routed to you.",
    href: "/are/campaigns",
  },
  {
    id: "valid-addresses-only", main: true, at: "2026-12-24T16:20:00Z",
    title: "Campaigns email only addresses marked valid",
    body: "Anyone else waits under Address on hold on the campaign's Prospects tab until the address is confirmed or a manager chooses Email anyway. LinkedIn steps carry on. A campaign also picks up a newer valid address from People. And a message that could not be delivered now counts as a bounce, is not mailed again, and no longer sits in Replies.",
    href: "/are/campaigns",
  },
  {
    id: "search-run-source-numbers", at: "2026-12-21T18:00:00Z",
    title: "A people search says which source answered, by number",
    body: "The line above a people search's results (People, Net new) now names each source by its number, like the rest of the page, and lists only the sources your workspace can use.",
    href: "/v2/people",
  },
  {
    id: "appsumo-sources-ticked", at: "2026-12-19T22:45:00Z",
    title: "Three more prospect sources are ticked, and asked first",
    body: "A people search (People, Net new) now starts with three more prospect sources ticked, and asks them before the free ones. Each preview row they return counts one record, as before. Untick any of them for a search you would rather keep free.",
    href: "/v2/people",
  },
  {
    id: "sources-included", at: "2026-12-18T18:12:00Z",
    title: "Prospect sources come with your workspace",
    body: "Prospect data comes from the sources included with your workspace, each shown by its number and a short description. There is nothing to connect, so Data sources no longer asks for prospect-data keys of your own. A people search now starts with Has email unticked, so every source can take part. Email checking is unchanged.",
    href: "/v2/settings/data-sources",
  },
  {
    id: "right-mailbox", at: "2026-12-13T16:08:00Z",
    title: "Emails leave from the right mailbox",
    body: "An email to a contact or lead never leaves from a mailbox that is switched off, or from a colleague's. Set as default now works: that mailbox sends whatever nobody sends from their own. One that can't sign in is skipped and you are told, so it can't hold up your campaigns. Settings that did nothing (pool rotation, weights, delay) are gone.",
    href: "/v2/settings/mailboxes",
  },
  {
    id: "social-autopilot-reach", at: "2026-12-13T16:08:00Z",
    title: "Social Autopilot reaches your older leads",
    body: "It used to look only at your newest leads, and sent about one LinkedIn invite an hour. It now works back through every new or working lead with a profile, at the pace your LinkedIn limits allow. On Approve you still approve each invite, and it won't suggest someone again once you have closed the suggestion.",
    href: "/v2/workflows",
  },
  {
    id: "proposal-reminders-run", at: "2026-12-13T16:08:00Z",
    title: "Proposal reminders go out every day",
    body: "In the last two days before a sent proposal expires, the client gets one reminder a day. The job behind them often stopped early, and a reminder that failed was logged as sent. Now a failure tells you and is tried again every hour.",
    href: "/proposals",
  },
  {
    id: "alerts-system-sender", at: "2026-12-13T16:08:00Z",
    title: "Alert emails come from your System Sender",
    body: "Alerts about leads, deals and tasks come from the System Sender chosen in Settings, as team invitations do. Being mentioned in a note on any record now sends an email as well. Switch either off under Notifications.",
    href: "/v2/settings/notifications",
  },
  {
    id: "people-by-level", at: "2026-12-13T04:20:00Z",
    title: "Management level finds people by their job title",
    body: "Most people we find have no level on file, so the filter used to miss them. It now reads the job title when the level is blank: a VP of Sales is under VP. The score once called ICP fit is now Data confidence, which is what it measures: how complete and well sourced the record is.",
    href: "/v2/people",
  },
  {
    id: "territories-everywhere", at: "2026-12-13T04:20:00Z",
    title: "Territories and routing see every new company and lead",
    body: "A company now gets its territory however it arrives: an import, discovery, a web form or a person you promote. Lead rules match a state or country however it was written (TX or Texas), and the page or chat a lead came from. Companies already here keep the territory they have.",
    href: "/v2/settings/territories",
  },
  {
    id: "companies-add-to-list", at: "2026-12-13T04:20:00Z",
    title: "Add ticked companies to a list",
    body: "On Companies, tick some rows and choose Add to list to put them on a list you have or a new one. The button used to just open the Lists page.",
    href: "/v2/companies",
  },
  {
    id: "report-dates-and-totals", at: "2026-12-13T04:20:00Z",
    title: "Report dates and emailed totals are right",
    body: "A report's date filters now use your workspace's days and include the last day, and you pick a date instead of typing one. Emailed reports carry the same totals as the page, and an emailed dashboard writes out every chart and table, where some used to show only a dash.",
    href: "/v2/analytics/reports",
  },
  {
    id: "social-inbox-every-account", at: "2026-12-13T04:20:00Z",
    title: "The social inbox shows every connected account",
    body: "The newest chats across all your accounts come first, so a busy account no longer hides a quiet one. If an account can't be read, the page says which. Whoever is handed a website chat can now open its transcript too.",
    href: "/v2/inbox?tab=social",
  },
  {
    id: "workflow-nightly-checks", at: "2026-12-13T04:20:00Z",
    title: "Stuck-deal workflows and A/B winners run every night",
    body: "Both used to run only where the nightly pipeline was switched on. A workflow's webhook with no body typed now sends the event's details, where it could send nothing.",
    href: "/v2/workflows",
  },
  {
    id: "no-dead-controls", at: "2026-12-13T04:20:00Z",
    title: "Controls that did nothing are gone or now work",
    body: "The People page's empty Lists filter, Show in list view on custom fields and the sequence step limit are gone. A recorded tour now opens as steps you can edit, and NPS stays blank until a customer has answered. The mention switch in Settings, Notifications now mutes mentions inside Velocity.",
    href: "/v2/settings/notifications",
  },
  {
    id: "proposal-keeps-deal-value", at: "2026-12-13T04:10:00Z",
    title: "Proposals leave your deal's value alone",
    body: "Accepting a proposal with no budget used to turn its deal into a $0 win, and saving any change to a proposal overwrote the deal's value. The value now moves only when you change the proposal's budget and the deal is still open. An RFP deadline also stays on the day you picked; it used to slip back a day with each save.",
    href: "/proposals",
  },
  {
    id: "proposal-exports-have-pricing", at: "2026-12-13T04:10:00Z",
    title: "Proposal PDF and Word files include your pricing",
    body: "The pricing table was left out of both, without a word. It is now in the pricing section, with the same totals the client sees on their page.",
    href: "/proposals",
  },
  {
    id: "workflow-stage-moves-count", at: "2026-12-13T04:10:00Z",
    title: "A workflow that moves a deal does the whole job",
    body: "When a workflow sets a deal's stage, the deal now gets its closing date, win chance and history, and a win makes the customer record, as when you move it yourself.",
    href: "/v2/workflows",
  },
  {
    id: "join-from-the-invitation", at: "2026-12-13T04:10:00Z",
    title: "Join another workspace from the invitation email",
    body: "If you already use Velocity, the link in an invitation now asks you to sign in and accept, then opens the workspace you joined. It used to ask for a new password and never join you. Until someone accepts, Users and teams shows them as invited, with Resend and Copy link.",
    href: "/v2/settings/users-teams",
  },
  {
    id: "sign-out-includes-claude", at: "2026-12-13T04:10:00Z",
    title: "Sign out everywhere disconnects Claude too",
    body: "So does an admin resetting someone's password or two-factor sign-in. Connect Claude again in Settings afterwards if you use it.",
    href: "/v2/settings/profile",
  },
  {
    id: "clear-your-alert-address", at: "2026-12-13T04:10:00Z",
    title: "You can remove a personal alert address",
    body: "Clear the box in Settings, Notifications and save, and alerts go back to your sign-in address. It used to say saved and keep sending to the old one.",
    href: "/v2/settings/notifications",
  },
  {
    id: "stop-lists-everywhere", at: "2026-12-13T03:15:00Z",
    title: "Someone who says stop is stopped everywhere",
    body: "An email you send from a contact or lead, a meeting proposal, a chat follow-up and the Social Autopilot now check both of Velocity's stop lists, as sequences and campaigns do. Some checked only one, or none. \"Stop\" in a LinkedIn reply now counts too, when the Conversation Autopilot is on.",
    href: "/v2/settings/suppressions",
  },
  {
    id: "do-not-contact-tab", at: "2026-12-13T03:15:00Z",
    title: "See who is on the do-not-contact list",
    body: "Suppressions has a Do not contact tab: people who told a campaign to stop, people with no email address, and whole companies. It was never shown before. An admin can take someone off, and removing an address now tells you if something else still stops them.",
    href: "/v2/settings/suppressions",
  },
  {
    id: "sequence-stops-at-booking", at: "2026-12-13T02:41:00Z",
    title: "Booking a meeting stops a sequence right away",
    body: "A person's sequence now ends the moment their meeting is booked, so the Contacts tab shows \"Booked a meeting\" straight away. It used to show them as Active until their next step came due.",
    href: "/v2/sequences",
  },
  {
    id: "auto-enroll-leaves-out-exits", at: "2026-12-13T02:41:00Z",
    title: "Auto-enroll rules don't put people back",
    body: "Once someone leaves a sequence, because you took them out or they booked a meeting, its auto-enroll rules leave them out. A rule could start them again at step 1 within the hour. You can still enrol them yourself.",
    href: "/v2/lists/auto-enroll",
  },
  {
    id: "campaigns-completed-filter", at: "2026-12-11T04:00:00Z",
    title: "Completed campaigns are listed",
    body: "On the Campaigns page, Status: Completed now lists every campaign whose prospects have all finished with no step waiting, and those campaigns carry a Completed badge. It used to show nothing.",
    href: "/are/campaigns",
  },
  {
    id: "sequence-stops-on-booking", at: "2026-12-11T03:00:00Z",
    title: "Sequences stop when someone books",
    body: "Once a person books a meeting, their sequence stops before the next step, whatever step they're on, and a draft written before they booked isn't sent. The Contacts tab shows \"Booked a meeting\". Switch it off in a sequence's Settings if it's meant for people who have booked.",
    href: "/v2/sequences",
  },
  {
    id: "sequence-if-then", at: "2026-12-09T23:00:00Z",
    title: "Sequences can branch",
    body: "Add an If / then step to a sequence: people who opened or clicked your last email, or booked a meeting, go one way and everyone else another, or finish the sequence there.",
    href: "/v2/sequences",
  },
  {
    id: "ip-allowlist-works", at: "2026-12-09T22:05:00Z",
    title: "The IP allowlist now works",
    body: "Settings, Security: add your office or VPN addresses and members connecting from anywhere else are blocked from the workspace. Your own address must be on the list to save it, and super admins are never blocked, so nobody gets locked out.",
    href: "/v2/settings/security",
  },
  {
    id: "mailbox-connect-that-sends", at: "2026-12-09T22:05:00Z",
    title: "Connecting Gmail and Outlook mailboxes",
    body: "Link mailbox: Outlook opens Sign in with Microsoft, and Gmail connects with an app password, so every mailbox you connect can send. Test IMAP now signs in to check the details.",
    href: "/v2/settings/mailboxes",
  },
  {
    id: "integrations-only-what-works", at: "2026-12-09T22:05:00Z",
    title: "Integrations lists only what Velocity uses",
    body: "The payments, custom webhook and maps tiles are gone: nothing used what they saved. Saving a key now keeps the form open until the save finishes, so a failed save loses nothing.",
    href: "/v2/settings/integrations",
  },
  {
    id: "show-more-history", at: "2026-12-09T21:45:00Z",
    title: "See further back",
    body: "Past meetings, completed calls, the AI call log and the audit log each have Show more, so they no longer stop at the latest few. The leads CSV exports every match, up to 100,000.",
  },
  {
    id: "errors-say-so", at: "2026-12-09T21:45:00Z",
    title: "Failures say what went wrong",
    body: "Exporting leads, re-scoring, checking LinkedIn profiles and marking notifications read now tell you when they fail, instead of doing nothing. The email builder says when a template is missing, and works on a phone one panel at a time.",
    href: "/email-builder",
  },
  {
    id: "booking-link-time-zone", at: "2026-12-09T20:40:00Z",
    title: "Booking links use your time zone",
    body: "A new booking link offers times in your own time zone, not UTC. If your link has no time zone saved yet, Meetings, Availability says so: check the zone shown and save.",
    href: "/v2/meetings",
  },
  {
    id: "stage-names-everywhere", at: "2026-12-09T20:40:00Z",
    title: "Your stage names everywhere",
    body: "Home, Pipeline alerts and Analytics now show the names you gave your deal stages, not their internal codes.",
    href: "/pipeline",
  },
  {
    id: "clearer-names", at: "2026-12-09T20:40:00Z",
    title: "Clearer names",
    body: "The Revenue Engine is called by its name everywhere, a deal is a deal on every button and page, and page headings match their tabs. The campaign form offers only the channels it can send, and the CRM card that led nowhere is gone.",
  },
  {
    id: "sequence-opt-out-wording", at: "2026-12-09T20:40:00Z",
    title: "Your opt-out wording in Sequences",
    body: "If you turned on your own opt-out message in Settings, sequence emails now end with it in place of the standard unsubscribe line. The link in it still unsubscribes in one click.",
  },
  {
    id: "whats-new-banner", at: "2026-12-09T18:00:00Z",
    title: "What's new, right here",
    body: "This banner lists what changed since you last looked. Choose This week to see the last seven days, or Got it to hide it until the next change.",
  },
  {
    id: "assign-owners", at: "2026-12-09T14:23:19Z",
    title: "Assign owners in bulk",
    body: "Data Health, Missing basics: managers and admins can give every company or open deal with no owner to one person, or share them out evenly. You see who gets how many before anything changes.",
    href: "/data-health",
  },
  {
    id: "claude-connector", at: "2026-12-09T12:33:10Z",
    title: "Ask Claude about Velocity",
    body: "Add Velocity to Claude as a connector and ask about this week, deals, people, tasks and approvals. It only reads: it can't change or send anything. Set it up in Settings, Profile, Security.",
    href: "/v2/settings/profile?tab=mfa",
  },
  {
    id: "monday-brief", at: "2026-12-09T10:45:40Z",
    title: "Monday brief, Missing basics and a pace marker",
    body: "Analytics has a Monday brief: last week's numbers, relationships going quiet, this week's deadlines and everyone's top three tasks. Data Health opens with records missing an owner, people or a next step. Quota bars show where an even pace would put you today.",
    href: "/v2/analytics/monday-brief",
  },
  {
    id: "introducers-qualification", at: "2026-12-09T09:57:33Z",
    title: "Who introduced a deal, and a qualification scorecard",
    body: "Deals, companies and people show who introduced them, and Introductions shows who brings in the most work. Each deal has a weighted scorecard (need, budget, authority, timeline, fit, competition): go at 70, review at 55.",
  },
  {
    id: "account-plans", at: "2026-12-09T09:56:08Z",
    title: "Account plans",
    body: "A company page can hold an account plan written from its records: goals, people, risks and next steps, with tasks you can create from it. Download a client copy that leaves out internal notes, or the full plan, as a Word file.",
    href: "/v2/companies",
  },
  {
    id: "agreements", at: "2026-12-09T09:10:33Z",
    title: "Agreements with a signing link",
    body: "Keep NDAs and contracts on the company: status, dates and a link the other side can open to sign. You get a reminder before one ends. Velocity doesn't email the link for you: copy it into your own message.",
  },
  {
    id: "proposal-review", at: "2026-12-09T08:55:18Z",
    title: "Proposal review and win/loss",
    body: "Have a proposal read through a buyer's eyes, with findings tied to each section. A Ready to send? check runs before sending, and a proposal can't go out while a [CONFIRM] question is unanswered. Record why you won or lost.",
    href: "/proposals",
  },
  {
    id: "stage-moves-minutes", at: "2026-12-09T08:31:24Z",
    title: "Suggested stage moves, meeting minutes and call debriefs",
    body: "A reply that agrees to a meeting, asks for a proposal or accepts terms can suggest the next deal stage. Stage moves have their own Autopilot setting, which starts Off. Meetings get minutes and calls get a short debrief.",
  },
  {
    id: "relationship-health", at: "2026-12-09T07:55:12Z",
    title: "Relationship health and going quiet",
    body: "Companies get a health score and a warning when a relationship goes quiet, with a follow-up draft ready for your approval. Nothing is sent unless the Follow-up Autopilot is set to Auto.",
  },
  {
    id: "inbox-waiting", at: "2026-12-09T07:18:36Z",
    title: "Inbox: Waiting on you and introductions",
    body: "The Inbox now picks up mail from people at companies you know, not only replies to your sends, and lists the messages waiting on you with a Draft reply. Introductions has its own tab.",
    href: "/v2/inbox",
  },
  {
    id: "proposal-drafting", at: "2026-12-09T06:46:37Z",
    title: "Proposals that start from the client's brief",
    body: "Upload or paste a brief: Velocity pulls out the facts and requirements, outlines the sections and checks each requirement. Build it for me drafts every empty section from your library of case studies, services and bios, and asks [CONFIRM] questions instead of guessing. It never overwrites your text.",
    href: "/proposals",
  },
  {
    id: "proposal-templates", at: "2026-12-09T06:15:17Z",
    title: "Proposal templates",
    body: "Each proposal follows a template whose sections you choose, each with its own instructions and length, instead of a fixed list.",
    href: "/proposals/library",
  },
  {
    id: "phone-layout", at: "2026-12-09T04:20:55Z",
    title: "Fits a phone, and Home opens with the last 24 hours",
    body: "Record pages, tabs and long toolbars now fit a phone screen, dark mode was tidied up, and Home starts with a glance at the last 24 hours.",
    href: "/v2/home",
  },
  {
    id: "one-look", at: "2026-12-09T00:34:18Z",
    title: "One look across the app",
    body: "Every page has the same header with its title, actions and tabs. Cards and number tiles share one style, empty widgets say what to do next, and your chosen colour palette now reaches every accent.",
  },
  {
    id: "reload-notice", at: "2026-12-08T19:58:36Z",
    title: "Reload when Velocity is updated",
    body: "A tab left open on an older version tells you Velocity was updated and offers to reload, so you're never working on stale screens.",
  },
  {
    id: "fewer-tools", at: "2026-12-07T22:28:31Z",
    title: "Fewer, clearer tools",
    body: "Three overlapping tools were folded together: one forecast, the Email tab inside Overview, and prompt templates retired. Every card on All tools now has a home, and Mindmaps lives under Companies.",
  },
  {
    id: "setup-checklist", at: "2026-12-07T14:47:27Z",
    title: "Setup checklist on Home",
    body: "Home shows what's left to set up, and the sidebar marks what's ready. People, companies and leads share one list and record layout.",
    href: "/v2/home",
  },
];

/** Entries newer than `since` (all of them when it's null), newest first. */
export function whatsNewSince(since: Date | string | null | undefined, entries: WhatsNewEntry[] = WHATS_NEW): WhatsNewEntry[] {
  if (since == null) return entries;
  const t = new Date(since).getTime();
  return entries.filter((e) => new Date(e.at).getTime() > t);
}

/** The last seven days. */
export function whatsNewThisWeek(now: Date = new Date(), entries: WhatsNewEntry[] = WHATS_NEW): WhatsNewEntry[] {
  const from = now.getTime() - WHATS_NEW_WEEK_MS;
  return entries.filter((e) => new Date(e.at).getTime() > from && new Date(e.at).getTime() <= now.getTime());
}
