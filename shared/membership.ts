/**
 * membership — signing up for a workspace (owner, 2026-11-26: "enable sign-up
 * via the website, with new subscriber/membership creation handled on the
 * front end … I want to be able to sign up for a new workspace from the
 * front-end website and from within the app itself (both places)").
 *
 * Two doors, one result (a workspace on a membership plan, with its owner):
 *
 *   1. THE WEBSITE. The membership site (meyousocial.com: WordPress and
 *      MemberPress) takes the sign-up and the payment, then tells Velocity
 *      over the signed API in server/membershipApi.ts. Velocity never sees a
 *      card and the site never sees a Velocity password.
 *   2. THE APP. Someone who registers here and has no workspace creates one
 *      for themselves, on the Trial plan, when the platform owner has opened
 *      that (SELF_SERVE_SIGNUP). Paid plans are bought on the website.
 *
 * This file is the ONE definition both sides of the wire agree on: the header
 * names, what is signed, what a request may carry, and every sentence a
 * person reads. Pure, so a test can hold all of it. docs/membership-api.md is
 * the same contract written for whoever builds the website side.
 */
import { MEMBERSHIP_PLANS, PLAN_LABEL, PLAN_MONTHLY_LIMIT, isMembershipPlan, type MembershipPlan } from "./prospectAllowance";

/** The env var holding the secret the website signs with. The API is closed while it is unset. */
export const MEMBERSHIP_SECRET_ENV = "MEMBERSHIP_API_SECRET";
/** A secret shorter than this is refused, so a placeholder never becomes the lock. */
export const MEMBERSHIP_SECRET_MIN_LENGTH = 32;
/** Seconds since 1970 (UTC), as the sender's clock had it. */
export const MEMBERSHIP_TIMESTAMP_HEADER = "x-velocity-timestamp";
/** "sha256=" followed by the hex HMAC-SHA256 of `${timestamp}.${rawBody}`. */
export const MEMBERSHIP_SIGNATURE_HEADER = "x-velocity-signature";
/** How far the sender's clock may be from ours, either way. */
export const MEMBERSHIP_MAX_SKEW_SECONDS = 300;

/** What is signed: the timestamp, a dot, then the body exactly as it was sent. */
export function membershipSigningPayload(timestamp: string, rawBody: string): string {
  return `${timestamp}.${rawBody}`;
}

/** Where a link came from: the membership site, or the app's own Trial sign-up. */
export const MEMBERSHIP_SOURCES = ["meyousocial", "app"] as const;
export type MembershipSource = (typeof MEMBERSHIP_SOURCES)[number];
/** The source the signed API writes. The app's own sign-up can never be reached through it. */
export const SITE_SOURCE: MembershipSource = "meyousocial";

/** A membership is paid up ("active") or over ("ended"). */
export const MEMBERSHIP_STATUSES = ["active", "ended"] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];
export function isMembershipStatus(v: unknown): v is MembershipStatus {
  return typeof v === "string" && (MEMBERSHIP_STATUSES as readonly string[]).includes(v);
}

export const EXTERNAL_ID_MAX = 120;
export const WORKSPACE_NAME_MAX = 120;
/** Days a new member's activation link works. It can be issued again at any time. */
export const ACTIVATION_LINK_DAYS = 30;

export type ProvisionInput = {
  /** The site's own id for this membership (one per workspace): a subscription id, not a person. */
  externalId: string;
  email: string;
  name: string | null;
  workspaceName: string | null;
  plan: MembershipPlan;
};

export type UpdateInput = {
  externalId: string;
  plan: MembershipPlan | null;
  status: MembershipStatus | null;
};

export type AddressInput = { externalId: string; email: string };

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
/** Letters, digits and the few marks an id from another system carries. No spaces, nothing that needs escaping. */
const EXTERNAL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:\-]*$/;

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** A number id from the site (MemberPress ids are numbers) is taken as its digits. */
export function parseExternalId(v: unknown): Parsed<string> {
  const s = typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? String(v) : str(v);
  if (!s) return { ok: false, error: "externalId is required: the site's own id for this membership." };
  if (s.length > EXTERNAL_ID_MAX) return { ok: false, error: `externalId is longer than ${EXTERNAL_ID_MAX} characters.` };
  if (!EXTERNAL_ID_RE.test(s)) return { ok: false, error: "externalId may hold letters, digits, dots, dashes, underscores and colons only." };
  return { ok: true, value: s };
}

const PLAN_LIST = MEMBERSHIP_PLANS.join(", ");

function parseEmail(v: unknown): Parsed<string> {
  const email = str(v)?.toLowerCase() ?? null;
  if (!email || email.length > 320 || !EMAIL_RE.test(email)) return { ok: false, error: "email is required and must be an email address." };
  return { ok: true, value: email };
}

export function parseProvision(body: unknown): Parsed<ProvisionInput> {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const id = parseExternalId(b.externalId);
  if (!id.ok) return id;
  const email = parseEmail(b.email);
  if (!email.ok) return email;
  if (!isMembershipPlan(b.plan)) return { ok: false, error: `plan must be one of: ${PLAN_LIST}.` };
  const name = str(b.name)?.slice(0, 200) ?? null;
  const workspaceName = str(b.workspaceName);
  if (workspaceName && workspaceName.length > WORKSPACE_NAME_MAX) return { ok: false, error: `workspaceName is longer than ${WORKSPACE_NAME_MAX} characters.` };
  if (workspaceName && workspaceName.length < 2) return { ok: false, error: "workspaceName must be at least 2 characters." };
  return { ok: true, value: { externalId: id.value, email: email.value, name, workspaceName, plan: b.plan } };
}

export function parseUpdate(body: unknown): Parsed<UpdateInput> {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const id = parseExternalId(b.externalId);
  if (!id.ok) return id;
  const hasPlan = b.plan !== undefined && b.plan !== null;
  const hasStatus = b.status !== undefined && b.status !== null;
  if (hasPlan && !isMembershipPlan(b.plan)) return { ok: false, error: `plan must be one of: ${PLAN_LIST}.` };
  if (hasStatus && !isMembershipStatus(b.status)) return { ok: false, error: `status must be one of: ${MEMBERSHIP_STATUSES.join(", ")}.` };
  if (!hasPlan && !hasStatus) return { ok: false, error: "Send plan, status, or both: there is nothing to change." };
  return {
    ok: true,
    value: { externalId: id.value, plan: hasPlan ? (b.plan as MembershipPlan) : null, status: hasStatus ? (b.status as MembershipStatus) : null },
  };
}

/** A correction of the owner's address: which membership, and the right address. */
export function parseAddress(body: unknown): Parsed<AddressInput> {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const id = parseExternalId(b.externalId);
  if (!id.ok) return id;
  const email = parseEmail(b.email);
  if (!email.ok) return email;
  return { ok: true, value: { externalId: id.value, email: email.value } };
}

/** What a new workspace is called when the site sends no name: the person's first name, or their address. */
export function defaultWorkspaceName(name: string | null, email: string): string {
  const first = (name ?? "").trim().split(/\s+/)[0];
  if (first) return `${first}'s Workspace`.slice(0, WORKSPACE_NAME_MAX);
  const local = email.split("@")[0] || "My";
  return `${local}'s Workspace`.slice(0, WORKSPACE_NAME_MAX);
}

/** The public plan list (GET /api/membership/plans): what each plan includes, for a pricing page. */
export type PublicPlan = { id: MembershipPlan; label: string; prospectRecordsPerMonth: number };
export function publicPlans(): PublicPlan[] {
  return MEMBERSHIP_PLANS.map((id) => ({ id, label: PLAN_LABEL[id], prospectRecordsPerMonth: PLAN_MONTHLY_LIMIT[id] }));
}

/** How the app's own sign-up is set: closed, or open on the Trial plan. */
export type SelfServeMode = "off" | "trial";
/** SELF_SERVE_SIGNUP=trial opens it. Anything else, or nothing, leaves it closed. */
export function selfServeMode(env: Record<string, string | undefined>): SelfServeMode {
  return (env.SELF_SERVE_SIGNUP ?? "").trim().toLowerCase() === "trial" ? "trial" : "off";
}
/** The plan a workspace made in the app starts on. */
export const SELF_SERVE_PLAN: MembershipPlan = "trial";

/** Where plans are bought (MEMBERSHIP_SITE_URL), when it is a real https address. Null otherwise. */
export function membershipSiteUrl(env: Record<string, string | undefined>): string | null {
  const raw = (env.MEMBERSHIP_SITE_URL ?? "").trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Where the sign-in page's "Join through MeYouSocial" link goes when MEMBERSHIP_SITE_URL is unset. */
export const DEFAULT_MEMBERSHIP_SITE_URL = "https://www.meyousocial.com/membership/";

/**
 * What the signed-out sign-in page needs (GET /api/auth/options): whether the
 * app's own sign-up is open, and where memberships are bought. LevelUp and
 * Producer Studio show the same "join on the website" link on their sign-in
 * pages. No secret and nothing about any account.
 */
export function signInOptions(env: Record<string, string | undefined>): { appSignUp: SelfServeMode; membershipUrl: string } {
  return { appSignUp: selfServeMode(env), membershipUrl: membershipSiteUrl(env) ?? DEFAULT_MEMBERSHIP_SITE_URL };
}

/** Why the app will not make this person a workspace, or null when it will. */
export type SelfServeBlock = "closed" | "has_workspace" | "email_unconfirmed";
export function selfServeBlock(a: { mode: SelfServeMode; hasWorkspace: boolean; emailConfirmed: boolean }): SelfServeBlock | null {
  if (a.hasWorkspace) return "has_workspace";
  if (a.mode === "off") return "closed";
  if (!a.emailConfirmed) return "email_unconfirmed";
  return null;
}

export const SELF_SERVE_BLOCK_MESSAGE: Record<SelfServeBlock, string> = {
  closed: "Workspaces are set up by your administrator: ask them to invite you, or open the activation link they sent you.",
  has_workspace: "You already have a workspace. Ask the platform owner if you need another.",
  email_unconfirmed: "Confirm your email address first: open the link we sent you, then come back and create your workspace.",
};

/** Said when a member tries to restore a workspace whose membership is over. */
export const MEMBERSHIP_ENDED_RESTORE_MESSAGE =
  "This workspace's membership has ended, so it cannot be restored here. Renew the membership and it is restored for you. Nothing has been deleted.";

/** Why another workspace is not made from one whose membership is over. */
export const MEMBERSHIP_ENDED_CREATE_MESSAGE =
  "This membership has ended, so no new workspace can be made from it. Renew the membership to make one.";

/**
 * AFTER A MEMBERSHIP ENDS (Terms, section 17): its workspaces can be opened
 * and exported, but not changed, for READ_ONLY_DAYS. Then a person deletes
 * them; nothing deletes by itself, so a workspace nobody has deleted yet
 * stays read-only past that day.
 */
export const READ_ONLY_DAYS = 30;
/** The owner is written to this many days before the workspace is due for deletion. */
export const DELETE_WARNING_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/** When the read-only time began, and the moment the workspace becomes due for deletion. */
export type ReadOnlyWindow = { endedAt: Date; until: Date };

/**
 * The window of a workspace that is archived with its membership over. It
 * starts at the later of the two dates: a workspace the platform owner
 * reopened by hand and that was closed again later gets its 30 days from
 * then, and is never due the moment it closes.
 */
export function readOnlyWindow(membershipEndedAt: Date, archivedAt: Date): ReadOnlyWindow {
  const endedAt = new Date(Math.max(membershipEndedAt.getTime(), archivedAt.getTime()));
  return { endedAt, until: new Date(endedAt.getTime() + READ_ONLY_DAYS * DAY_MS) };
}
/** When the warning email goes out. */
export function deletionWarningAt(w: ReadOnlyWindow): Date {
  return new Date(w.until.getTime() - DELETE_WARNING_DAYS * DAY_MS);
}
/** The read-only days are over: the platform owner may delete it. */
export function dueForDeletion(w: ReadOnlyWindow, now: Date = new Date()): boolean {
  return now.getTime() >= w.until.getTime();
}
/** "28 January 2027", in UTC: the same day in every email and on every screen. */
export function membershipDay(d: Date): string {
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

/** What the banner says, and why a change was refused. */
export function readOnlyMessage(w: ReadOnlyWindow, now: Date = new Date()): string {
  return dueForDeletion(w, now)
    ? `This workspace's membership ended on ${membershipDay(w.endedAt)} and its ${READ_ONLY_DAYS} read-only days are over, so it is due to be deleted. Export what you need now. Nothing here can be changed unless the membership is renewed.`
    : `This workspace's membership has ended. Until ${membershipDay(w.until)} you can open it and export your data, but nothing here can be changed. Renew the membership to carry on where you left off.`;
}

/**
 * The mutations that still run in a read-only workspace, by tRPC path.
 * Everything else is refused, so a new mutation is refused until it is listed.
 */
export const READ_ONLY_ALLOWED: ReadonlySet<string> = new Set([
  // Exports: they make a file to take away and change no record.
  "audit.exportCsv", "reports.exportCsv", "dangerZone.exportUrl", "accountBriefs.exportPdf",
  "quotes.generatePdf", "graph.downloadUrl",
  // These refuse an ended membership themselves, each in its own words, and
  // let the platform owner through (who may reopen a workspace by hand).
  "dangerZone.unarchiveWorkspace", "workspace.create",
  // The person's own account, which outlives the workspace.
  "profile.changeMyEmail", "profile.changeMyPassword", "profile.startTotpEnrollment",
  "profile.confirmTotpEnrollment", "profile.disableTotp", "profile.regenerateBackupCodes",
  "profile.signOutSession", "profile.signOutEverywhere", "profile.updateMyAppearance",
  // Reading: marks what they have seen.
  "notifications.markRead", "notifications.markAllRead",
]);

/** The Trial line on the create-your-workspace form. */
export function trialOfferLine(): string {
  return `You start on the ${PLAN_LABEL[SELF_SERVE_PLAN]} plan, which includes ${PLAN_MONTHLY_LIMIT[SELF_SERVE_PLAN].toLocaleString("en-US")} prospect records a month.`;
}
