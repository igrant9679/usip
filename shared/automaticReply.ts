/**
 * An email its sender's mail program wrote by itself, told by its subject
 * (2027-01-02).
 *
 * Replies are sorted by a model, and one automatic reply with a single odd
 * sentence in it was sorted as a question: their page said "They answered",
 * and a task asked somebody to answer a machine. Outlook puts "Automatic
 * reply:" in front of the subject, and that settles it.
 *
 * Written for REGEXP over the lowercased subject, so the counts in the database
 * and the code read one rule: plain spaces and groups, no \b or \s, and no
 * accented letters (each is one or two of any character). "Re: Automatic
 * reply: …" is a person writing back, and "[EXTERNAL]" in front is their
 * company's mail system.
 */
const OUTSIDE = String.raw`^ *(\[[^\]]{1,40}\] *|ext(ernal)? *: *){0,3}`;
const END = "( *$| *(:|-)| re ?:| from )";
const WORDS = [
  `auto(matic|mated)?( |-)?(reply|response|responder|answer)${END}`,
  // "Auto: Dana Reyes is out of the office (returning 01/11/2027)".
  "auto ?: .{0,120}out of (the )?office",
  `(out of (the )?office|ooo)( auto(matic)?( |-)?reply| reply| response| notice| message)?${END}`,
  // The same words as Outlook writes them elsewhere.
  `(automatische antwort|abwesenheitsnotiz|r.{1,2}ponse automatique|respuesta autom.{1,2}tica|resposta autom.{1,2}tica|risposta automatica|automatisch antwoord|automatiskt svar|automatisk svar|autosvar|automaattinen vastaus|odpowied.{1,2} automatyczna)${END}`,
];
export const AUTOMATIC_SUBJECT = `${OUTSIDE}(${WORDS.join("|")})`;

const RULE = new RegExp(AUTOMATIC_SUBJECT);

export const isAutomaticReply = (subject: string | null | undefined): boolean => RULE.test(String(subject ?? "").replace(/\s+/g, " ").toLowerCase());
