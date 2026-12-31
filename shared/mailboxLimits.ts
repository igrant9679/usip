/**
 * The hourly limit a mailbox is held to, or null when none applies.
 *
 * The number alone doesn't say. Every mailbox has one in the database, 6 unless
 * somebody typed another, and sending goes by it only once somebody chose it
 * (`sendingLimitsCompleted`). The Mailboxes page showed "6" either way, so 30
 * mailboxes looked limited and weren't (2026-12-31). Zero is "no hourly limit".
 */
export function hourlyLimitOf(mailbox: { hourlySendLimit?: number | null; sendingLimitsCompleted?: boolean | null }): number | null {
  const n = mailbox.hourlySendLimit ?? 0;
  return mailbox.sendingLimitsCompleted && n > 0 ? n : null;
}

/** The same in words: a number, "No limit" when that was chosen, "Not set" when nobody chose. */
export function hourlyLimitText(mailbox: Parameters<typeof hourlyLimitOf>[0]): string {
  const n = hourlyLimitOf(mailbox);
  return n != null ? String(n) : mailbox.sendingLimitsCompleted ? "No limit" : "Not set";
}
