/**
 * What is still as it came in an email template (2026-12-31): a button that
 * leads nowhere, an image block without an image, ready-made words nobody
 * replaced. The AI layout gives every button the link "#", since it can't know
 * the real one, and Publish said nothing. Asked before publishing; nothing is
 * refused.
 */
type Part = { type: string; props?: Record<string, unknown> };

/** The builder's own words that ask to be replaced. A line of a starter that could really be sent is not one. */
const READY_MADE = [
  "Your Headline Here",
  "Start writing your email content here",
  "Click Here",
  "Left column content",
  "Right column content",
  "Describe your first key benefit here",
  "Describe your second key benefit here",
  "Share your top update or announcement here",
  "Share a relevant tip or insight for your audience",
  "Let readers know what to expect next month",
];

/** "[specific result]", as a starter and the AI writers mark what they can't know. */
const TO_FILL_IN = /\[[A-Za-z][^\[\]<>{}\n]{1,60}\]/g;

const leadsNowhere = (url: unknown) => /^(#|https?:\/*)?$/i.test(String(url ?? "").trim());

export function templateLeftovers(blocks: ReadonlyArray<Part>, subject: string): string[] {
  const out: string[] = subject.trim() ? [] : ["There is no subject line."];
  const toFillIn = (text: string) => { for (const t of text.match(TO_FILL_IN) ?? []) out.push(`${t} is still to be filled in.`); };
  toFillIn(subject);
  for (const { type, props = {} } of blocks) {
    if (type === "button" && leadsNowhere(props.url)) {
      const label = String(props.label ?? "").trim();
      out.push(label ? `The button "${label}" has no link.` : "A button has no link and no label.");
    }
    if (type === "image" && !String(props.src ?? "").trim()) out.push("An image block has no image.");
    const words = ["headline", "subheadline", "content", "label", "leftContent", "rightContent"].map((k) => String(props[k] ?? "")).join("\n");
    for (const text of READY_MADE) if (words.toLowerCase().includes(text.toLowerCase())) out.push(`"${text}" is still there.`);
    toFillIn(words);
  }
  return Array.from(new Set(out));
}
