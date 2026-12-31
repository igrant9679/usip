/**
 * A CSV of mailboxes, read the way the other imports are: quoted cells may hold
 * commas and quotes, and a file saved with semicolons works. It was cut at every
 * comma, so a password with one in it was stored short and couldn't sign in
 * (2026-12-31).
 */
import { parseCsvRecords } from "./linkedinCsv";

export type MailboxCsvRow = {
  fromEmail: string;
  fromName?: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpUsername?: string;
  smtpPassword?: string;
  imapHost?: string;
  imapPort?: number;
  dailySendLimit?: number;
  hourlySendLimit?: number;
};

export function parseMailboxCsv(text: string): { rows: MailboxCsvRow[]; skipped: number; error?: string } {
  const records = parseCsvRecords(text);
  if (records.length < 2) return { rows: [], skipped: 0, error: "The CSV needs a header row and at least one account row." };
  const header = records[0].map((h) => h.toLowerCase());
  const idx = (...names: string[]) => header.findIndex((h) => names.some((n) => h.includes(n)));
  const iEmail = idx("email account", "email address", "email");
  if (iEmail < 0) return { rows: [], skipped: 0, error: "No email column found — the header must include an Email Address column." };
  const col = { first: idx("first name"), last: idx("last name"), smtpHost: idx("smtp host"), smtpPort: idx("smtp port"), smtpUser: idx("smtp user"), smtpPass: idx("smtp pass"), imapHost: idx("imap host"), imapPort: idx("imap port"), daily: idx("daily"), hourly: idx("hourly") };

  const rows: MailboxCsvRow[] = [];
  let skipped = 0;
  for (const c of records.slice(1)) {
    const text = (i: number) => (i >= 0 ? c[i] || undefined : undefined);
    const num = (i: number) => { const n = Number(text(i)); return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined; };
    const email = (c[iEmail] ?? "").toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { skipped++; continue; }
    rows.push({
      fromEmail: email,
      fromName: [text(col.first), text(col.last)].filter(Boolean).join(" ") || undefined,
      smtpHost: text(col.smtpHost),
      smtpPort: num(col.smtpPort),
      smtpUsername: text(col.smtpUser),
      smtpPassword: text(col.smtpPass),
      imapHost: text(col.imapHost),
      imapPort: num(col.imapPort),
      dailySendLimit: num(col.daily),
      hourlySendLimit: num(col.hourly),
    });
  }
  if (rows.length === 0) return { rows, skipped, error: "No valid email accounts found in the CSV." };
  if (rows.length > 100) return { rows: [], skipped, error: `The CSV has ${rows.length} accounts — the maximum per import is 100.` };
  return { rows, skipped };
}
