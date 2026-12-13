/**
 * A note stores "@[Sam Lee](user:7)"; people should read "@Sam Lee". Notices
 * carried the stored form, in the bell and (sweep 2026-12-12, item 35) the
 * email.
 */
const MENTION = /@\[([^\]]+)\]\(user:\d+\)/g;

export function readableMentions(text: string): string {
  return text.replace(MENTION, "@$1");
}
