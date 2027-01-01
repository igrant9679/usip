/**
 * What a campaign is about, as its email writer is told it.
 *
 * Until 2026-12-29 neither writer saw the campaign's description: the plan
 * and the per-person copy were written from the workspace's whole profile and
 * the AI's own guesses about the prospect. A campaign described as "WCAG 2.1
 * AA accessibility audits" had 41 people enrolled and not one of its emails
 * mentioned accessibility.
 *
 * The description is typed in a rich-text box and stored as HTML, so it is
 * read as plain text here and nowhere else.
 */
import { createHash } from "node:crypto";
import { plainText } from "@shared/htmlText";
import { productFactLines, type ProductFacts } from "../productProfile";

type BriefSource = { name?: string | null; description?: string | null };

/** Longer than any description people write; a pasted page must not crowd out the rest of the prompt. */
const MAX_BRIEF = 2000;

/**
 * Descriptions the app wrote itself, which say where a campaign came from and
 * not what it offers (routers/playbooks, services/campaignProposals, a
 * converted sequence). Those campaigns carry their offer in their instructions.
 */
const AUTOMATIC = /^(?:Made by the .+ playbook\b|Converted from the sequence "|\d+ people in the CRM share this profile\b)/;

/** The campaign's description as plain text, or "". */
export function campaignPurpose(c: BriefSource): string {
  const text = plainText(c.description).slice(0, MAX_BRIEF).trim();
  return AUTOMATIC.test(text) ? "" : text;
}

/** A campaign's name without the date people put in front of it ("9/16/26 - Audits"). */
function topicName(name: string | null | undefined): string {
  return String(name ?? "").replace(/^\s*\d{1,4}[/.-]\d{1,2}(?:[/.-]\d{1,4})?\s*[-–—:]*\s*/, "").trim();
}

/**
 * The section both writers get. "" when the campaign has no description: its
 * name alone ("Nonprofit executives") says who, not what, and would be taken
 * for the subject.
 */
export function campaignBriefBlock(c: BriefSource, product: ProductFacts | null = null): string {
  return [product ? productBlock(product) : "", purposeBlock(c)].filter(Boolean).join("\n\n");
}

/**
 * The one thing this campaign sells, out of several (owner, 2027-01-01). The
 * sender's profile describes the whole company, so without this an email for
 * one product offered another.
 */
function productBlock(p: ProductFacts): string {
  return (
    `## The ${p.kind === "service" ? "service" : "product"} this campaign sells\n` +
    `${productFactLines(p)}\n` +
    `- Every message is about ${p.name}. The sender sells other things too: never offer, describe or price them here.\n` +
    `- These facts come before anything the sender's profile says that differs, and nothing about ${p.name} is added to them.\n` +
    `- Give no web address but the ones above, and only where the step calls for one.`
  );
}

function purposeBlock(c: BriefSource): string {
  const purpose = campaignPurpose(c);
  if (!purpose) return "";
  const name = topicName(c.name);
  return (
    `## What this campaign is about\n` +
    (name ? `Campaign: ${name}\n` : "") +
    `Purpose: ${purpose}\n` +
    `This is the subject of every message. It was written for the sender's own team, so never quote it: say plainly what the reader would get.\n` +
    `- The first message names this subject in plain words, and every later one stays on it.\n` +
    `- If it only says who the campaign is for, take what is on offer from the campaign's instructions or the facts about the sender, and write for that audience.\n` +
    `- The sender does other things too. Leave them out: they are not what this campaign offers.\n` +
    `- Notes about the prospect are there to make this subject matter to them. Leave out any note that pulls towards something else, however good it is.`
  );
}

/**
 * For the plan: no step that needs proof nobody has. The old plans asked for
 * "a case study showing how similar teams reduced {pain} by {outcome}" and "a
 * success story from {recentClient}", so the per-person writer supplied both.
 */
export const PLAN_HONESTY_RULES =
  `## Proof\n` +
  `- Use the social_proof archetype only when the facts you were given name a real client, project or result of the sender's, and write that fact into the skeleton. Use resource only when they name something the sender really has to send, and name it. Otherwise choose opener, value, check_in or break_up.\n` +
  `- Never ask for a client, similar company, case study, metric, result, number, guide, checklist, template or report that is not in those facts, and never leave a placeholder for one: the writer would have to make it up.\n` +
  `- A step with no proof behind it can explain why the subject matters to this kind of organization, say exactly what the sender checks or does and what the reader is handed, answer a common worry, or ask one good question. It never promises a result (more sales, lower costs, less risk). Give each step a different job.\n` +
  `- Never build a step on what clients ask, raise or worry about, or on an earlier conversation: there may have been neither. A later step can mention "my last note". They have not answered, so no step thanks them for their time, thought or openness, and only the final step says it is the last.\n` +
  `- Never describe the sender as having helped, moved or served other organizations unless those facts say so, and never say what the sender usually finds, or what most organizations do, miss or find out too late.\n` +
  `- No step asks for contact details, a website or a signature: those are added for the sender.`;

/**
 * Stamped on the campaign's saved plan. A plan written for another purpose,
 * or before plans were given one (no stamp), is written again instead of
 * being reused, whichever screen or job changed the description.
 * Raise the version when the plan's own instructions change.
 */
const PLAN_VERSION = 2;
export function campaignPlanKey(c: BriefSource, product: ProductFacts | null = null): string {
  // The product only when there is one: a campaign without keeps the plan it has.
  return createHash("sha256").update(JSON.stringify([PLAN_VERSION, topicName(c.name), campaignPurpose(c), ...(product ? [productFactLines(product)] : [])])).digest("hex").slice(0, 16);
}
