# Automation — autopilot dials, crons, workflow rules, the attention panel

## The one convention: Off / Approve / Auto
Every autonomous feature has the same three-way dial (`workspace_settings.*Mode` = `off` | `approval` | `auto`), all on the Autonomy Center (`/v2/workflows`) and mirrored on each feature's own page. Admin-only to change.

- **Off** — nothing happens.
- **Approve** — the AI does the work and stops; it arrives as a draft task, draft email, proposed meeting or suggestion. Nothing reaches a prospect. This is a dry run on real data: the setting to learn on.
- **Auto** — it acts and tells you afterwards (Inbox + Home digest).

| Dial | Setting | Default | What Approve produces | What Auto does |
|---|---|---|---|---|
| Task Autopilot | `taskAutopilotMode` | off | `draft` tasks (next-best action per prospect, every 30 min) | open tasks |
| Meeting Autopilot | `meetingAutopilotMode` | off | `proposed` meetings with candidate times (every 45 min) | sends the invite |
| Conversation Autopilot | `conversationAutopilotMode` | off | classifies every reply + suggested reply (every 5 min) | acts per class: willing-to-meet gets your booking link; unsubscribe → suppression; referral → the referred person is created in People + an intro draft lands in review (2026-09-20); wrong-person → contact flagged departed. Inbound SOCIAL refuses to act outside outreach scope (2026-09-20): a DM is classified only where we sent in that chat / DM'd / invited that person, and the booking-link DM needs the two message tiers — an accepted invite alone is not permission to write back |
| Deal Autopilot | `dealAutopilotMode` | off | DRAFT next-step tasks carrying suggested win-prob (hourly, 2026-09-20 — Approve no longer rewrites the deal record) | writes next step + win-prob onto the deal and opens follow-up tasks |
| Social Autopilot | `socialAutopilotMode` | off | draft invite tasks (hourly) | sends LinkedIn invites within caps, opener DM on accept |
| Job-change Autopilot | `jobChangeAutopilotMode` | off | re-engagement tasks when enrichment detects a move (daily) | starts the re-engage sequence |
| Chat agent | per agent `mode` | off | chats, captures lead, qualified visitor → high-priority task | books the meeting itself |
| Chat follow-up | per agent `followUpMode` | off | drafts one follow-up to visitors who left an email and did not book (every 15 min) | **sends that email** |
| Enrichment sweep | `enrichmentSweepMode` | off | attended run only | unattended backlog email-finding every 6h (Reoon credits, daily cap, 20h gap per person) |
| Company backfill | `companyBackfillMode` | off | attended | unattended LinkedIn company backfill (~100 lookups/day) |
| Campaign routing + proposals | `campaignRoutingMode` (+ `campaignRoutingDailyCap` 25) | off | routing suggestions + campaign proposals on the hub | enrolls best-fit people into campaigns |
| Optimisation | `optimizationMode` | **approval** | proposals from outcomes (daily), attribution judges them (12h) | edits sequences within limits; auto-reverts what made outbound worse |
| Email AI auto-send | boolean | off | — | high-scoring AI drafts send themselves |

Revenue Engine campaigns use their own vocabulary: `full` | `batch_approval` | `review_release` (see `revenue-engine.md`).

**Where a dial can be flipped (2026-09-20):** the Autonomy Center, the feature's own page, or an AI Assistant confirm card. The assistant path is admin-only twice over — every setter is `adminWsProcedure`, and the assistant refuses to mint the card for a rep at all — and the card leads with "⚠ Changes an autonomy dial" (or "⚠⚠ Turns on UNATTENDED action" when the value asked for is `auto`/`full`). Three dials are **not** in the assistant's action catalog and never will be by root absence from `ALLOWED_GROUPS`: Social Autopilot (`unipile`), Job-change Autopilot (`linkedinEnrichment`) and Email AI auto-send (`emailAutoSend`) — for those the assistant navigates the operator to `/v2/workflows`. Revenue Engine `full` is refused through the assistant on every path (`are.campaigns.create` / `update` / `setAllAutonomy`); it is set by a human on the campaign's Settings tab behind the acknowledgement.

**Sane starting posture:** everything that only *does work* (tasks, deals, sweeps, backfill, job-change detection, chat agent) on Auto; everything that *sends* (meetings, conversation replies, social, chat follow-up, campaigns in full mode, email auto-send) on Approve until a week of output has been read. Promote one dial at a time so you can tell which change caused what.

## Scheduled jobs (server/_core/index.ts)
| Job | Every | Purpose |
|---|---|---|
| AreEngine | 3 min | global serial enrich, then per-campaign tick (screen → sequence → enroll → dispatch → complete → counters → discovery) |
| SequenceEngine | 5 min | advance active sequence enrollments; then the AI auto-send pass |
| Inbound reply poller | 60 s | IMAP/Gmail poll for replies |
| Conversation autopilot | 5 min | classify + act on inbound replies |
| Pipeline alerts | 15 min | stale / low-prob / no-champion / slipped deals |
| Chat follow-up | 15 min | one follow-up per abandoned qualified chat |
| Task autopilot | 30 min | next-best-action tasks |
| Campaign routing | 30 min | best-fit routing (suggest or enroll) |
| Warmup | 30 min | mailbox warmup peer sends |
| OneNote / Graph calendar sync | 30 min | Microsoft 365 mirrors |
| NameVerification | 30 min | rewrite slug-derived company names with the domain's official name |
| Meeting autopilot | 45 min | propose meetings for ready prospects |
| Segment enrollment | 1 h | segment → sequence rules |
| Scheduled reports | 1 h | daily/weekly/monthly saved-report emails |
| Dashboard report schedules | 1 h | report_schedules (dashboard digests) — cron added 2026-09-20; before that only "Send now" sent them |
| Proposal follow-up sweep | 24 h | unopened sent proposals → follow-up task + expiry handling (in-process since 2026-09-20; was an orphan HTTP endpoint) |
| Rejection digest | Mon 09:00 UTC | per-campaign CSV digest of last week's rejected prospects |
| CampaignProposals | 1 h | propose new campaigns for unmatched people |
| Meeting reminders | 1 h | one reminder per booked meeting 1–24h out |
| Deal autopilot | 1 h | next step + win-prob |
| Social autopilot | 1 h | LinkedIn invites or draft tasks |
| Enrichment sweep / company backfill / image mirror / logo backfill / brand reconcile | 6 h | data-quality backfills (auto-mode workspaces only where a dial exists) |
| Attribution | 12 h | judge applied optimisations; auto-revert regressions |
| Optimisation, ICP inference, person-link backfill, normalized backfill, verification snapshot, nightly AI batch (midnight), LinkedIn job-change check (~01:00) | 24 h | daily learning and hygiene. ICP inference ticks daily but honours each workspace's `areIcpRegenSchedule` (`daily` / `weekly` = 164 h floor / `on_new_deal` = floor plus a moved won count / `manual` = off) |
| Boot only | — | demo ARE seed, tours seed, help-content re-seed (+20 s) |

Archived workspaces are excluded from every job. Jobs are `guardOverlap`-ed so a slow run never doubles up.

## Workflow rules (`/workflows`, table `workflow_rules`)
Deterministic if-this-then-that, separate from the AI dials.
- **Triggers** (six live; `field_equals` and `schedule` are retired and flagged "never fires" on saved rules): `record_created` and `record_updated` — scoped by `triggerConfig.entity` ∈ lead | contact | opportunity | any, **absent means lead** (read-time default in the engine, so legacy and AI-generated rules stay lead-only); `stage_changed`; `signal_received` (job change); `deal_stuck` (nightly threshold check); `task_overdue`.
- **Dispatch sites**: record_created fires from crm leads/contacts/opportunities create, lead convert (contact + opportunity), forms, landing pages, booking links, chat agents and prospect promotion (only on a real insert). record_updated fires from the three CRM update mutations and from lead convert. `stage_changed` has **five doors** — `crm.setStage`, `pipelineAlerts.moveDealStage`, `opportunityIntelligence.reviewStageChange`, and both proposal-accept paths. Accounts are out of scope: `update_field`, `enroll_sequence` and `send_email_draft` have no account handler.
- **Never fires**: bulk and engine paths — CSV/prospect imports, the LinkedIn/Places/scraper finders, discovery consolidation, leadBridge, personLink, `crmMatching.findOrCreateAccount`, `prospectPromotion` (shared with the enrichment cron) and ARE promotion. A 5,000-row import must not become 5,000 webhooks.
- **Conditions**: field comparisons (value, stage, score, days in stage…). `deal_stuck` honours them too — it used to ignore them and alert on every stalled deal. For the record_* triggers the offered fields come from `RECORD_FIELDS` in `shared/workflowTriggers.ts`, the same declaration `buildRecordPayload` fills, so the condition vocabulary and the payload cannot drift: lead = company/title/source/status/email, contact = title/email/accountId/source, opportunity = name/stage/value/winProb/accountId, plus entity/id/ownerUserId, plus score/grade/changed on record_updated only. A lead's score is written by leadScoring AFTER the insert, so "new lead with score >= 60" can never match — it was the seeded sample rule until 2026-09-20. Actions the scope cannot run (enroll or email draft on an opportunity) are labelled in the builder.
- **Actions**: webhook, Slack, Teams, create task, notify (in-app), update field, enroll in sequence, AI email draft.
- **Safety**: archived workspaces fire nothing (`fireWorkflowRules`, `runTaskOverdueCron` and `checkDealAging` all consult the archive gate), and a per-process burst cap of 50 events per workspace+trigger per minute stops a public-form spam run becoming a webhook flood — logged once per window as a `skipped` run.
- **Test fire** runs the real code path with sample context; every run is in the rule's history.
The Autonomy Center also lists **AI-suggested rules** derived from what it sees; adopt the ones that describe something you actually do.

## The attention panel (`attention.summary`)
The one "what needs me" aggregator; Home renders it and the AI Assistant's `whats_waiting` reads it. Fields:
`totalNeedingYou`, `aiDrafts{count,items}`, `proposedMeetings{count,items}`, `unhandledReplies{count,items}`, `areApprovals{count,byCampaign}`, `draftTasks{count}`, `pausedCampaigns[]`, `sequenceDrafts{count}`, `crmDrafts{count}` (2026-09-20 — manual CRM drafts awaiting review), `socialReplies{count}` (2026-09-20 — unhandled social replies TO OUR OUTREACH only; the card now opens /v2/inbox?tab=social, the one surface that can mark them handled), `optimizationRecs{count}`, `chatFollowUps{count}`, `routingSuggestions{count,byCampaign}`, `campaignProposals{count}`, `digest24h{emailsSent,prospectsDiscovered,repliesReceived,meetingsBooked}`. Draft cards use the Emails feed's classification (sequence > ai_draft > crm — by flags, not status strings), so every card's link lands on rows.
Any new human queue in the product must join this aggregator or it will be missed.

## Budgets and caps
- **Monthly AI budget** (Settings → Billing and credits): tokens, 0 = unlimited; usage card shows spend.
- **Per-user LLM burst**: 30 calls/min for interactive users (background jobs exempt) — fan-out from a browser silently fails; go serial or use the crons.
- **Reoon** verification credits and **QuickEnrich** lookups: monthly cycles, no rollover; sweep daily cap tunes spend.
- **LinkedIn** ~100 lookups/day per connected account; invite caps on LinkedIn Limits.
- **Apollo**: search-only, zero credit; company domain is free.
- **Prospect data on a membership plan** (`workspace_settings.membershipPlan`, migration 0444): Trial 250, Member 1,000, Contributor 3,000, Steward 5,000, Founder 6,000 records a month from shared or lent keys; own keys never count, and no plan (NULL) means nothing is counted. A workspace a member makes with New workspace has no plan of its own but shares the amount (month and day) of the one it was made from (`workspace_shared_allowance`, migration 0470, `server/services/allowanceSharing.ts`; owner 2026-12-29); one the platform owner makes is linked to nothing and stays unlimited. A membership that ends archives the sharing workspaces with its own, and a renewal reopens them; until then nothing on a shared or lent key works there, by hand either (`membershipEnded`, asked by `holdAllowance` and `eligibleFor`; owner 2026-12-29), and own keys still do. One unit = a person added net new, or an email found. Used up: shared sources are skipped with the reason (campaign Logs, run logs, sweep result, launchers, Data sources, a Home attention item `prospectDataUsedUp`); resets on the 1st (UTC). The platform owner sets the plan on Settings → Billing and credits (`spend.setMembershipPlan`).
- **Shared prospect pool and one source per plan workspace** (migration 0445, 2026-11-25): the platform owner names a pool workspace whose prospect-source keys every workspace may use (own key → loan → pool → env key), each shared source with a monthly platform ceiling, a number and a description (every source starts shared, with the owner's seed in `server/services/prospectPoolSeed.ts`: known ceilings, approved descriptions; numbers follow the ceilings, Apollo last, until the owner sets one); members see "Source N", never the vendor (only `users.role === "admin"` sees true names; own-key cards keep the vendor name). Each person counts once per workspace, ever; shared use runs under ceil(plan monthly / 10) a day per source. A workspace on a plan finds people through ONE source (`workspace_settings.prospectSource`, chosen on Data sources; default: the pool source with the most room); workspaces with no plan keep their waterfall.
- **A-Leads and CluGTM sources** (migration 0446, 2026-11-25; checked against the vendors' docs only): table-mode keys on Settings → Data sources (`TableSourceKeyCard`). A-Leads finds emails synchronously (find-email by name + website, 6,000 calls/day counted in-process, then rate-limited → circuit breaker). CluGTM search hands over email-less people; its asynchronous `partial` enrichment runs as the `clugtm.enrich` job (persisted job runner), Reoon-checks each address, and lands it on the `sourcing` queue row for the engine's admit step.
- **Daily send cap** per campaign and per sending account; sender pools spread load.
