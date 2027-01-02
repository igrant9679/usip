/**
 * What an automatic reply is filed as (2027-01-02).
 *
 * The model sorts replies, and it read an automatic one that gave a new address
 * as a question. Nobody asked anything: a machine can't be willing to meet,
 * ask, or say no. What it can say is that they are away, that they
 * have left, or who to write to instead, so only those stand.
 */
import { emailReplies } from "../../drizzle/schema";
import { AUTO_REPLY_CLASS } from "./replyScope";
import { replyText } from "./emailText";
import { saysTheyLeft } from "./namedInReply";

const LEFT_CLASS = "already_left_company_or_not_right_person";
const REFERRAL_CLASS = "person_referral";

/** They come back: whoever the note names stands in for a while, and isn't the one to write to from now on. */
const AWAY_FOR_A_WHILE =
  /\bout of (?:the |my |this )?(?:office|country|town)\b|\b(?:am|are|is|be|currently) (?:away|off|travell?ing)\b|\baway (?:from|until|on)\b|\bon (?:[a-z]+ )?leave\b|\b(?:vacation|holidays?|sabbatical)\b|\b(?:return|returning|back) (?:in|on|from)\b|\breturn(?:ing)? to (?:the |my )?(?:office|work)\b|\blimited access\b/i;

type Sorted = { replyClass: string; sentiment: string; confidence: number; reasoning: string; suggestedReply: string; returnsAt: string };

/** The model's answer about an automatic reply, put right where it can't be. The date of return it read is kept. */
export function filedAsAutomatic<T extends Sorted>(read: T, reply: Pick<typeof emailReplies.$inferSelect, "fromName" | "bodyText" | "bodyHtml">): T {
  const text = replyText(reply);
  const left = saysTheyLeft(text, reply.fromName);
  const stands = read.replyClass === AUTO_REPLY_CLASS || read.replyClass === LEFT_CLASS || read.replyClass === "unsubscribe"
    || (read.replyClass === REFERRAL_CLASS && (left || !AWAY_FOR_A_WHILE.test(text)));
  if (stands) return read;
  return {
    ...read,
    replyClass: left ? LEFT_CLASS : AUTO_REPLY_CLASS,
    sentiment: "neutral", confidence: 100, suggestedReply: "",
    reasoning: left ? "Their mail program answered: they no longer work there." : "Their mail program sent this by itself. Nobody has answered yet.",
  };
}
