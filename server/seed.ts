/**
 * USIP demo seeder. Idempotent — only seeds once per workspace.
 * Called from the auth flow after the first workspace is created for a user.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  accounts,
  auditLog,
  contacts,
  contractAmendments,
  customers,
  dashboards,
  dashboardWidgets,
  enrollments,
  emailDrafts,
  leads,
  opportunities,
  opportunityContactRoles,
  products,
  qbrs,
  sequences,
  supportTickets,
  tasks,
  territories,
  workflowRules,
  workspaceMembers,
  workspaces,
} from "../drizzle/schema";
import { getDb } from "./db";
import { seedHelpContent } from "./seedHelpContent";
import { churnRiskFor, healthTierFor } from "@shared/customerHealth";

const COMPANIES = [
  { name: "Avalon Foundation", industry: "Nonprofit", domain: "avalonfnd.org", region: "Northeast" },
  { name: "Meridian Health", industry: "Healthcare", domain: "meridianhealth.com", region: "Midwest" },
  { name: "Northline Capital", industry: "Finance", domain: "northlinecap.com", region: "Northeast" },
  { name: "Borealis Logistics", industry: "Logistics", domain: "borealis.io", region: "West" },
  { name: "Stonehaven Insurance", industry: "Insurance", domain: "stonehaven-ins.com", region: "South" },
  { name: "Halcyon Analytics", industry: "SaaS", domain: "halcyon.ai", region: "West" },
  { name: "Ironpeak Manufacturing", industry: "Manufacturing", domain: "ironpeak.co", region: "Midwest" },
  { name: "Civic Energy", industry: "Utilities", domain: "civicenergy.com", region: "Midwest" },
  { name: "Fallow & Fisk", industry: "Legal", domain: "fallowfisk.com", region: "Northeast" },
  { name: "Verity Education", industry: "Education", domain: "verityed.org", region: "South" },
  { name: "Larkstone Realty", industry: "Real Estate", domain: "larkstone.com", region: "South" },
  { name: "Pomelo Software", industry: "SaaS", domain: "pomelo.dev", region: "West" },
  { name: "Kestrel Biotech", industry: "Biotech", domain: "kestrelbio.com", region: "Northeast" },
  { name: "Quiver Media", industry: "Media", domain: "quiver.media", region: "West" },
  { name: "Summit Trust Bank", industry: "Finance", domain: "summittrust.com", region: "Northeast" },
  { name: "Ashburn Community Fdn", industry: "Nonprofit", domain: "ashburncf.org", region: "South" },
  { name: "Tideline Ventures", industry: "Venture Capital", domain: "tideline.vc", region: "West" },
  { name: "Cedarhill Aerospace", industry: "Aerospace", domain: "cedarhill.aero", region: "South" },
  { name: "Beacon Nonprofit Network", industry: "Nonprofit", domain: "beaconnet.org", region: "Northeast" },
  { name: "Solstice Retail Group", industry: "Retail", domain: "solsticeretail.com", region: "Midwest" },
  { name: "Harbinger Security", industry: "Cybersecurity", domain: "harbingersec.io", region: "West" },
  { name: "Thornbury Pharma", industry: "Pharma", domain: "thornburypharma.com", region: "Northeast" },
  { name: "Orchid Labs", industry: "Biotech", domain: "orchidlabs.bio", region: "Northeast" },
  { name: "Ridgemark Partners", industry: "Consulting", domain: "ridgemark.com", region: "South" },
];

const FIRST_NAMES = ["Ava", "Noah", "Liam", "Maya", "Eli", "Zara", "Owen", "Priya", "Ethan", "Nia", "Leo", "Iris", "Kai", "Sana", "Mateo", "Ana", "Ravi", "Jade", "Cyrus", "Grace", "Jonas", "Nadia", "Theo", "Amara", "Idris", "Daria", "Nico", "Yumi", "Malik", "Esme", "Finn", "Anya", "Kiran", "Lia", "Omar", "Petra", "Arjun", "Sofia", "Tess", "Rami", "June", "Asa", "Lena", "Victor", "Mei", "Rafael", "Talia"];
const LAST_NAMES = ["Okafor", "Chen", "Lindgren", "Shah", "Mercer", "Bishara", "Silva", "Ortega", "Novak", "Park", "Romano", "Bergström", "Adebayo", "Hayashi", "Kerry", "Abrams", "Knox", "Vance", "Seidl", "Dumont", "Kurtz", "Pires", "Amaya", "Trent", "Holloway", "Vogel", "Pryce", "Saldaña", "Halliwell", "Forsyth", "Rask", "Kitamura", "Velasco", "Radcliffe", "Zayid", "Halstead", "Brandt", "Elbaz", "Torres", "Ng", "Mahler", "Albright", "Sosa"];
const TITLES = ["Chief Executive Officer", "Chief Operating Officer", "Chief Financial Officer", "Chief Revenue Officer", "Chief Technology Officer", "VP of Sales", "VP of Marketing", "VP of Operations", "Director of Development", "Director of Philanthropy", "Director of Partnerships", "Director of Marketing", "Head of Growth", "Senior Manager Revenue Operations", "Major Gifts Officer", "Executive Director", "Programs Director"];

const STAGES = ["discovery", "qualified", "proposal", "negotiation", "won", "lost"] as const;
const SOURCES = ["LinkedIn", "Referral", "Inbound", "Event", "CSV import", "Cold outbound"];

const TERRITORY_NAMES = ["Northeast", "Midwest", "South", "West"] as const;
const SEED_SEQUENCE_NAMES = ["Cold outbound — VP RevOps", "Inbound nurture — pricing page visit", "Champion re-engagement"] as const;
const SEED_WORKFLOW_NAMES = ["Auto-assign new leads to RevOps", "Flag stalled deals after 14d", "Churn risk escalation"] as const;
const SEED_CAMPAIGN_NAMES = ["Q2 Renewal Push", "Mid-market expansion", "Spring brand refresh"] as const;
const SEED_PRODUCT_SKUS = ["USIP-CORE-A", "USIP-CORE-M", "USIP-INTEL", "USIP-SOCIAL", "USIP-CS", "USIP-IMPL-PRO", "USIP-IMPL-ENT"] as const;
const SEED_DASHBOARD_NAME = "Revenue overview";
const SEED_TASK_TITLES = ["Call champion", "Send pricing breakdown", "Confirm security review timing", "Schedule QBR", "Draft renewal proposal"] as const;

/**
 * The demo data's identity, exported for the sample-data remover
 * (services/sampleData.ts). The seeder has no marker column — these constants
 * ARE how a seeded row is recognized, so the remover and the seeder must share
 * one vocabulary: the loops below consume the same constants. The 24 company
 * domains are fictional and collision-checked by being, well, fictional.
 */
export const SEED_FINGERPRINT = {
  accountDomains: COMPANIES.map((c) => c.domain),
  territoryNames: [...TERRITORY_NAMES],
  sequenceNames: [...SEED_SEQUENCE_NAMES],
  workflowNames: [...SEED_WORKFLOW_NAMES],
  campaignNames: [...SEED_CAMPAIGN_NAMES],
  productSkus: [...SEED_PRODUCT_SKUS],
  dashboardName: SEED_DASHBOARD_NAME,
  taskTitles: [...SEED_TASK_TITLES],
  // scripts/seed_demo.py filled the first workspaces in April 2026 with three
  // more titles, and sixteen of those tasks outlived "Remove sample data". A
  // person could write one of them today, so only ones that old are samples.
  oldScriptTasks: { titles: ["Follow up on POC results", "Prepare exec briefing", "Send contract redlines"], before: new Date("2026-05-01T00:00:00Z") },
} as const;

export function computeHealth(input: { productUsage: number; engagement: number; supportHealth: number; npsScore: number }): number {
  const { productUsage, engagement, supportHealth, npsScore } = input;
  return Math.round(productUsage * 0.35 + engagement * 0.25 + supportHealth * 0.2 + ((npsScore + 100) / 2) * 0.2);
}

// The shared tiers, not a second set of cut-offs (audit 2026-10-20, R58).
export function churnRiskFromScore(score: number): "low" | "medium" | "high" {
  return churnRiskFor(healthTierFor(score));
}

function rand<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]!;
}
function randInt(min: number, max: number) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}
function daysFromNow(d: number) {
  return new Date(Date.now() + d * 86400000);
}

export async function isWorkspaceSeeded(workspaceId: number): Promise<boolean> {
  const db = await getDb();
  if (!db) return true;
  // A workspace whose owner deliberately REMOVED the sample data must never be
  // re-seeded — deleting every demo account would otherwise flip the count
  // check back to "unseeded" and the next login would resurrect it all. The
  // removal's audit row is the durable marker (no schema change, and the
  // migration runner can't swallow it).
  const removed = await db.select({ c: sql<number>`count(*)` }).from(auditLog)
    .where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.entityType, "sample_data"), eq(auditLog.action, "delete")));
  if (Number(removed[0]?.c ?? 0) > 0) return true;
  const r = await db.select({ c: sql<number>`count(*)` }).from(accounts).where(eq(accounts.workspaceId, workspaceId));
  return Number(r[0]?.c ?? 0) > 0;
}

export async function seedWorkspace(workspaceId: number, ownerUserId: number) {
  const db = await getDb();
  if (!db) return;

  // Help Center content (categories/articles/tours) — idempotent, independent of
  // the demo-data guard below so new workspaces always get the SDR enablement layer.
  try {
    await seedHelpContent(db, workspaceId);
  } catch (e) {
    console.error("[SeedHelp] seedWorkspace help seed failed:", (e as Error)?.message ?? e);
  }

  if (await isWorkspaceSeeded(workspaceId)) return;

  // Territories
  const territoryIds: number[] = [];
  for (const name of TERRITORY_NAMES) {
    const r = await db.insert(territories).values({
      workspaceId, name, ownerUserId,
      rules: { regions: [name] },
    });
    territoryIds.push(Number((r as any)[0]?.insertId ?? 0));
  }

  // Accounts (24)
  const accountIds: number[] = [];
  for (const c of COMPANIES) {
    const r = await db.insert(accounts).values({
      workspaceId,
      name: c.name,
      domain: c.domain,
      industry: c.industry,
      region: c.region,
      employeeBand: rand(["50-200", "200-500", "500-1000", "1000-5000", "5000+"]),
      revenueBand: rand(["$10M-50M", "$50M-200M", "$200M-1B", "$1B+"]),
      arr: String(randInt(0, 350) * 1000),
      ownerUserId,
    });
    accountIds.push(Number((r as any)[0]?.insertId ?? 0));
  }

  // Set 4 parent/child hierarchies (e.g., parent group with subsidiary nonprofit)
  if (accountIds.length > 6) {
    await db.update(accounts).set({ parentAccountId: accountIds[0] }).where(eq(accounts.id, accountIds[15]!));
    await db.update(accounts).set({ parentAccountId: accountIds[2] }).where(eq(accounts.id, accountIds[14]!));
    await db.update(accounts).set({ parentAccountId: accountIds[12] }).where(eq(accounts.id, accountIds[22]!));
  }

  // Contacts (3 per account)
  const contactIds: number[] = [];
  for (const accId of accountIds) {
    const n = randInt(2, 4);
    for (let i = 0; i < n; i++) {
      const fn = rand(FIRST_NAMES);
      const ln = rand(LAST_NAMES);
      const r = await db.insert(contacts).values({
        workspaceId,
        accountId: accId,
        firstName: fn,
        lastName: ln,
        title: rand(TITLES),
        email: `${fn.toLowerCase()}.${ln.toLowerCase().replace(/[^a-z]/g, "")}@example.com`,
        phone: `+1-555-${randInt(100, 999)}-${randInt(1000, 9999)}`,
        seniority: rand(["C-Level", "VP", "Director", "Manager"]),
        isPrimary: i === 0,
        ownerUserId,
      });
      contactIds.push(Number((r as any)[0]?.insertId ?? 0));
    }
  }

  // Leads (40, unconverted)
  for (let i = 0; i < 40; i++) {
    const fn = rand(FIRST_NAMES);
    const ln = rand(LAST_NAMES);
    const co = rand(COMPANIES);
    const score = randInt(10, 95);
    await db.insert(leads).values({
      workspaceId,
      firstName: fn,
      lastName: ln,
      email: `${fn.toLowerCase()}.${ln.toLowerCase().replace(/[^a-z]/g, "")}@${co.domain}`,
      phone: `+1-555-${randInt(100, 999)}-${randInt(1000, 9999)}`,
      company: co.name,
      title: rand(TITLES),
      source: rand(SOURCES),
      status: rand(["new", "new", "working", "qualified", "unqualified"] as const),
      score,
      grade: score >= 80 ? "A" : score >= 60 ? "B" : score >= 40 ? "C" : "D",
      scoreReasons: [
        score >= 60 ? "Senior title (+15)" : "Mid-level title (+5)",
        "Engaged with email (+10)",
        score >= 70 ? "Visited pricing page (+12)" : "Visited blog (+3)",
      ],
      tags: ["ICP-fit"],
      ownerUserId,
    });
  }

  // Opportunities (32 total, some won, some open)
  const oppIds: number[] = [];
  for (let i = 0; i < 32; i++) {
    const stage = rand(STAGES);
    const value = randInt(15, 380) * 1000;
    const wp = stage === "won" ? 100 : stage === "negotiation" ? randInt(60, 90) : stage === "proposal" ? randInt(40, 70) : stage === "qualified" ? randInt(25, 55) : randInt(10, 35);
    const accId = rand(accountIds);
    const accName = COMPANIES[accountIds.indexOf(accId)]?.name ?? "Account";
    // Phase 2 (R14/R16): the dates days-in-stage and won-this-period count from.
    const days = randInt(2, 35);
    const closeDate = daysFromNow(stage === "won" ? -randInt(1, 60) : randInt(5, 90));
    const r = await db.insert(opportunities).values({
      workspaceId,
      accountId: accId,
      name: `${accName} – ${rand(["Annual subscription", "Pilot expansion", "Renewal + upsell", "Multi-year deal", "Strategic partnership"])}`,
      stage,
      value: String(value),
      winProb: wp,
      closeDate,
      daysInStage: days,
      stageEnteredAt: daysFromNow(-days),
      wonAt: stage === "won" ? closeDate : null,
      lostAt: stage === "lost" ? daysFromNow(-days) : null,
      aiNote: rand(["Champion confirmed.", "Awaiting legal review.", "Procurement engaged.", "Pricing pushback expected.", "Multi-thread in progress."]),
      nextStep: rand(["Send revised quote", "Schedule exec sponsor sync", "Confirm security review", "Finalize MSA terms"]),
      ownerUserId,
    });
    oppIds.push(Number((r as any)[0]?.insertId ?? 0));
  }

  // Opportunity Contact Roles (1-2 per open opp)
  for (const oppId of oppIds.slice(0, 20)) {
    const cIds = contactIds.slice(randInt(0, contactIds.length - 4), randInt(0, contactIds.length - 4) + 2);
    for (let i = 0; i < cIds.length; i++) {
      try {
        await db.insert(opportunityContactRoles).values({
          workspaceId,
          opportunityId: oppId,
          contactId: cIds[i]!,
          role: i === 0 ? "champion" : "decision_maker",
          isPrimary: i === 0,
        });
      } catch { /* uq dup */ }
    }
  }

  // Customers (from won opps)
  const wonOpps = await db.select().from(opportunities).where(and(eq(opportunities.workspaceId, workspaceId), eq(opportunities.stage, "won")));
  for (const opp of wonOpps) {
    const start = daysFromNow(-randInt(60, 600));
    const end = new Date(start.getTime() + 365 * 86400000);
    const usage = randInt(30, 95);
    const eng = randInt(25, 95);
    const supp = randInt(40, 95);
    const nps = randInt(-20, 70);
    const score = computeHealth({ productUsage: usage, engagement: eng, supportHealth: supp, npsScore: nps });
    const tier = healthTierFor(score);
    const daysToRenewal = Math.round((end.getTime() - Date.now()) / 86400000);
    // The four time buckets agree with @shared/renewalStage at every boundary,
    // so seeded rows do not jump when the derivation runs over them.
    //
    // The past-due branch deliberately does NOT: contract dates here run from
    // -235d to +305d, so ~43% of seeded customers are already past their end
    // date, and mapping all of them to "renewed" left the Churned column
    // permanently empty in every demo tenant (2026-09-20). Both are terminal —
    // renewalStageFor never moves them — so this is the only place demo data
    // can populate an outcome, and it has to populate both.
    const renewalStage = daysToRenewal < 0
      ? (Math.random() < 0.75 ? "renewed" : "churned")
      : daysToRenewal <= 30 ? "thirty" : daysToRenewal <= 60 ? "sixty" : daysToRenewal <= 90 ? "ninety" : "early";

    const r = await db.insert(customers).values({
      workspaceId,
      accountId: opp.accountId,
      arr: opp.value,
      contractStart: start,
      contractEnd: end,
      tier: rand(["enterprise", "midmarket", "smb"] as const),
      cmUserId: ownerUserId,
      healthScore: score,
      healthTier: tier,
      usageScore: usage,
      engagementScore: eng,
      supportScore: supp,
      npsScore: nps,
      npsHistory: Array.from({ length: 6 }, (_, i) => ({
        month: i,
        score: Math.max(-100, Math.min(100, nps + randInt(-15, 15))),
      })),
      expansionPotential: String(randInt(10, 80) * 1000),
      aiPlay: tier === "critical" || tier === "at_risk"
        ? "Immediate exec outreach + roadmap review"
        : tier === "watch" ? "Schedule QBR with usage deep-dive" : "Identify expansion via team-licensing pitch",
      renewalStage,
    });
    const custId = Number((r as any)[0]?.insertId ?? 0);

    // Tickets
    for (let i = 0; i < randInt(0, 3); i++) {
      await db.insert(supportTickets).values({
        workspaceId,
        customerId: custId,
        subject: rand(["SSO config issue", "Reporting export bug", "API rate limit raised", "Onboarding question"]),
        severity: rand(["low", "medium", "high"] as const),
        status: rand(["open", "resolved", "closed"] as const),
      });
    }

    // Amendments
    if (Math.random() > 0.6) {
      await db.insert(contractAmendments).values({
        workspaceId,
        customerId: custId,
        type: rand(["upgrade", "addon", "renewal"] as const),
        arrDelta: String(randInt(5, 40) * 1000),
        effectiveAt: daysFromNow(-randInt(30, 200)),
        notes: "Annual true-up",
        createdByUserId: ownerUserId,
      });
    }

    // QBR
    if (Math.random() > 0.5) {
      await db.insert(qbrs).values({
        workspaceId,
        customerId: custId,
        scheduledAt: daysFromNow(randInt(7, 60)),
        status: "scheduled",
        aiPrep: { wins: ["Adoption up 23% QoQ"], risks: ["Champion role change"], asks: ["Expand to 2nd team"] },
      });
    }
  }

  // Sequences (3)
  const seqIds: number[] = [];
  for (const seq of [
    { name: SEED_SEQUENCE_NAMES[0], steps: [{ type: "email", subject: "Quick question" }, { type: "wait", days: 3 }, { type: "email", subject: "Re: quick question" }, { type: "wait", days: 4 }, { type: "task", body: "LinkedIn connection" }] },
    { name: SEED_SEQUENCE_NAMES[1], steps: [{ type: "email", subject: "Saw you visited pricing" }, { type: "wait", days: 2 }, { type: "email", subject: "Demo this week?" }] },
    { name: SEED_SEQUENCE_NAMES[2], steps: [{ type: "email", subject: "Catching up" }, { type: "wait", days: 5 }, { type: "email", subject: "Resource share" }] },
  ]) {
    const r = await db.insert(sequences).values({
      workspaceId, name: seq.name, status: "active", steps: seq.steps, ownerUserId, enrolledCount: randInt(8, 30),
    });
    seqIds.push(Number((r as any)[0]?.insertId ?? 0));
  }

  // Enrollments
  for (const cId of contactIds.slice(0, 15)) {
    await db.insert(enrollments).values({
      workspaceId, sequenceId: rand(seqIds), contactId: cId, status: "active", currentStep: randInt(0, 2), nextActionAt: daysFromNow(randInt(0, 7)),
    });
  }

  // Email drafts (pending review)
  for (let i = 0; i < 6; i++) {
    await db.insert(emailDrafts).values({
      workspaceId,
      subject: rand(["Following up on our chat", "Quick question on your priorities", "Resource that might help", "Re: pricing discussion"]),
      body: "Hi {{firstName}},\n\nNoticed you're working on revenue ops modernization. Curious how you're handling pipeline visibility today — happy to share what we're seeing.\n\nWorth 15 minutes?\n\nBest,\n{{senderName}}",
      toContactId: rand(contactIds),
      status: "pending_review",
      aiGenerated: true,
      aiPrompt: "Write a short follow-up email to a VP of RevOps after a discovery call.",
      createdByUserId: ownerUserId,
    });
  }

  // Tasks
  for (let i = 0; i < 20; i++) {
    await db.insert(tasks).values({
      workspaceId,
      title: rand(SEED_TASK_TITLES),
      type: rand(["call", "email", "meeting", "todo"] as const),
      priority: rand(["normal", "normal", "high", "urgent"] as const),
      status: "open",
      dueAt: daysFromNow(randInt(-2, 14)),
      ownerUserId,
      relatedType: "opportunity",
      relatedId: rand(oppIds),
    });
  }

  /**
   * Workflow rules (3). Rule 1 was dead twice over: it shipped the operator
   * `">="`, which is not in CONDITION_OPS, so evalConditions hit
   * `default: return false`; and it conditioned on `score`, which leadScoring
   * writes asynchronously AFTER the insert, so at record_created time it is
   * always the column default and `score >= 60` could never be true however
   * the operator was spelled. It now conditions on `source`, a key
   * RECORD_FIELDS declares and every lead-creating seam supplies — "auto-assign
   * the leads that came in through the web form" is a rule a demo workspace
   * can actually watch fire (2026-09-20).
   *
   * Rules 2 and 3 ship DISABLED because their triggers are retired
   * (@shared/workflowTriggers DEAD_TRIGGERS) — the page already flags them
   * "never fires", and disabled is the honest state for a rule that cannot run.
   * They are deliberately NOT repointed at deal_stuck: pipelineAlerts derives
   * every workspace's stuck-day threshold from its ENABLED deal_stuck rules,
   * and checkDealAging would then create a task plus a notification per stuck
   * deal, nightly, in every demo workspace. All three names must stay — the
   * sample-data remover identifies seeded rules by name (2026-09-20).
   */
  for (const wf of [
    { name: SEED_WORKFLOW_NAMES[0], triggerType: "record_created" as const, triggerConfig: { entity: "lead" }, conditions: [{ field: "source", op: "eq", value: "webform" }], actions: [{ type: "update_field", params: { field: "ownerUserId", value: ownerUserId } }], enabled: true },
    { name: SEED_WORKFLOW_NAMES[1], triggerType: "schedule" as const, triggerConfig: { cron: "0 9 * * *" }, conditions: [{ field: "daysInStage", op: "gte", value: 14 }, { field: "stage", op: "in", value: ["proposal", "negotiation"] }], actions: [{ type: "create_task", params: { title: "Re-engage stalled deal", priority: "high" } }, { type: "notify", params: { kind: "system" } }], enabled: false },
    { name: SEED_WORKFLOW_NAMES[2], triggerType: "field_equals" as const, triggerConfig: { entity: "customer", field: "healthTier", value: "critical" }, conditions: [], actions: [{ type: "create_task", params: { title: "Churn intervention", priority: "urgent" } }], enabled: false },
  ]) {
    await db.insert(workflowRules).values({
      workspaceId, ...wf, fireCount: randInt(3, 25), lastFiredAt: daysFromNow(-randInt(0, 5)),
    });
  }

  // Campaigns: not seeded any more. The legacy Broadcasts page was retired on
  // 2026-10-27 (phase 5 item 2), so these three rows would have no surface to
  // appear on. SEED_CAMPAIGN_NAMES and SEED_FINGERPRINT.campaignNames stay as
  // they are: workspaces seeded before that date still hold the rows, and the
  // sample-data remover finds them by exactly those names.

  // Products
  for (const prod of [
    { sku: SEED_PRODUCT_SKUS[0], name: "USIP Core (Annual)", listPrice: "12000", billingCycle: "annual" as const, category: "Platform" },
    { sku: SEED_PRODUCT_SKUS[1], name: "USIP Core (Monthly)", listPrice: "1200", billingCycle: "monthly" as const, category: "Platform" },
    { sku: SEED_PRODUCT_SKUS[2], name: "Revenue Intelligence add-on", listPrice: "6000", billingCycle: "annual" as const, category: "Add-on" },
    { sku: SEED_PRODUCT_SKUS[3], name: "Social Publishing module", listPrice: "4800", billingCycle: "annual" as const, category: "Add-on" },
    { sku: SEED_PRODUCT_SKUS[4], name: "Customer Success module", listPrice: "5400", billingCycle: "annual" as const, category: "Add-on" },
    { sku: SEED_PRODUCT_SKUS[5], name: "Implementation — Professional", listPrice: "8500", billingCycle: "one_time" as const, category: "Services" },
    { sku: SEED_PRODUCT_SKUS[6], name: "Implementation — Enterprise", listPrice: "22500", billingCycle: "one_time" as const, category: "Services" },
  ]) {
    try {
      await db.insert(products).values({ workspaceId, ...prod, active: true });
    } catch { /* uq dup */ }
  }

  // Default dashboard
  const dashRow = await db.insert(dashboards).values({
    workspaceId,
    name: SEED_DASHBOARD_NAME,
    description: "Default starter dashboard — pipeline, won, top accounts.",
    isShared: true,
    layout: [],
    ownerUserId,
  });
  const dashId = Number((dashRow as any)[0]?.insertId ?? 0);
  for (const w of [
    { type: "kpi" as const, title: "Pipeline value", config: { metric: "pipeline_value" }, position: { x: 0, y: 0, w: 3, h: 2 } },
    { type: "kpi" as const, title: "Closed won (qtr)", config: { metric: "closed_won_qtr" }, position: { x: 3, y: 0, w: 3, h: 2 } },
    { type: "kpi" as const, title: "Win rate", config: { metric: "win_rate" }, position: { x: 6, y: 0, w: 3, h: 2 } },
    { type: "kpi" as const, title: "Avg deal size", config: { metric: "avg_deal" }, position: { x: 9, y: 0, w: 3, h: 2 } },
    { type: "funnel" as const, title: "Pipeline funnel", config: { dim: "stage" }, position: { x: 0, y: 2, w: 6, h: 4 } },
    { type: "bar" as const, title: "Won by month", config: { metric: "closed_won", dim: "month" }, position: { x: 6, y: 2, w: 6, h: 4 } },
    { type: "table" as const, title: "Top accounts", config: { entity: "accounts", limit: 5 }, position: { x: 0, y: 6, w: 12, h: 4 } },
  ]) {
    await db.insert(dashboardWidgets).values({ workspaceId, dashboardId: dashId, ...w });
  }

  // The sample campaign, with the rest of what was asked for.
  const { seedAreDemo } = await import("./seedAreDemo");
  await seedAreDemo(workspaceId);
}

/**
 * Who may be given a workspace of their own just by signing in (audit
 * 2026-10-20, G10). Decided 2026-11-06, conservatively, from the policy the
 * code already states (workspace.create: "the agency shape, one workspace per
 * client, spun up by the operator — not self-serve tenant signup"):
 *
 *   · the platform owner (`users.role = "admin"`), and
 *   · anyone at all on a database with no workspace yet, so a fresh install's
 *     first sign-in still works.
 *
 * Everyone else joins by invitation, an activation link or SCIM. Sign-up still
 * creates the account; it no longer makes a stranger super_admin of a seeded
 * workspace running on the platform's AI keys. To open self-serve sign-up
 * again, return true here.
 */
export async function mayBootstrapOwnWorkspace(user: { role?: string | null }): Promise<boolean> {
  if (user.role === "admin") return true;
  const db = await getDb();
  if (!db) return false;
  const [any] = await db.select({ id: workspaces.id }).from(workspaces).limit(1);
  return !any;
}

export async function ensureUserHasWorkspace(userId: number, userName: string | null) {
  const db = await getDb();
  if (!db) return;
  // ANY accepted membership row stops this — deactivated ones included, or
  // offboarding would turn into provisioning (deactivationRevokesAccess.test).
  // An invitation nobody accepted does not (audit 2026-10-20, C1): it grants no
  // access, so someone a stranger invited would otherwise be left with no
  // workspace at all, unable to use the product they signed up for.
  const existing = await db.select().from(workspaceMembers)
    .where(and(eq(workspaceMembers.userId, userId), isNull(workspaceMembers.inviteToken))).limit(1);
  if (existing.length > 0) return;

  const slug = `ws-${userId}-${Math.random().toString(36).slice(2, 6)}`;
  // Name the workspace after the signing-up user — NEVER a hardcoded tenant
  // (multi-company requirement). They can rename it in Settings → General.
  const firstName = (userName ?? "").trim().split(/\s+/)[0];
  const wsName = firstName ? `${firstName}'s Workspace` : "My Workspace";
  const r = await db.insert(workspaces).values({
    name: wsName,
    slug,
    ownerUserId: userId,
    plan: "trial",
  });
  const wsId = Number((r as any)[0]?.insertId ?? 0);
  await db.insert(workspaceMembers).values({
    workspaceId: wsId,
    userId,
    role: "super_admin",
    title: "Founder",
  });
  await seedWorkspace(wsId, userId);
}
