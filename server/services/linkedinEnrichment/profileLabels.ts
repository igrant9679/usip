/**
 * LinkedIn's own labels, read where a company name should be (2026-12-28).
 *
 * Several jobs at one company are shown as a group: the company's name on the
 * title line, and "Full-time · 9 yrs 10 mos" underneath. Read as one job, that
 * is a company called "Full-time" and a title that is the company's name. Live,
 * a bank's director "moved" to Full-time and back: two job-change alerts, and a
 * place in the Changed jobs playbook. A move also retires the address at the
 * company left behind, so a good one could have been set aside.
 */
const HOURS = /^(?:(?:permanent|contract|temporary)\s+)?(?:full|part)[-\s]time$/;
const TENURE = /^(?:less than a year|\d+\s*(?:yrs?|years?)(?:,?\s*\d+\s*(?:mos?|months?))?|\d+\s*(?:mos?|months?))$/;
/** Labels too, but also what people type as their company, so never enough alone. */
const ALSO_TYPED = /^(?:self-employed|freelance|contract|internship|apprenticeship|seasonal|temporary|permanent)$/;

/** Is this whole value a job type or a length of time, rather than a company? "Full-Time Fitness" is a company. */
export function isProfileLabel(value: string | null | undefined): boolean {
  const parts = (value ?? "").toLowerCase().split(/[·•|]/).map((p) => p.trim()).filter(Boolean);
  const plain = (p: string) => HOURS.test(p) || TENURE.test(p);
  return parts.some(plain) && parts.every((p) => plain(p) || ALSO_TYPED.test(p));
}
