/** What a routing rule's box holds, for a new rule and for a change to one (2027-01-01). */
export type RuleRow = {
  name: string; priority: number | null; industry: string | null; country: string | null; state: string | null;
  companyContains: string | null; territoryId: number | null; ownerUserId: number | null;
};

const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim() || null;
const id = (f: FormData, k: string) => (f.get(k) ? Number(f.get(k)) : null);

export function ruleFrom(f: FormData): RuleRow {
  const priority = text(f, "priority");
  return {
    name: text(f, "name") ?? "",
    priority: priority === null || !Number.isFinite(Number(priority)) ? 100 : Math.round(Number(priority)),
    industry: text(f, "industry"), country: text(f, "country"), state: text(f, "state"),
    companyContains: text(f, "companyContains"),
    territoryId: id(f, "territoryId"), ownerUserId: id(f, "ownerUserId"),
  };
}

/** A new rule leaves out what was left blank. */
export function newRuleInput(r: RuleRow) {
  return {
    name: r.name, priority: r.priority ?? 100,
    industry: r.industry ?? undefined, country: r.country ?? undefined, state: r.state ?? undefined,
    companyContains: r.companyContains ?? undefined,
    territoryId: r.territoryId ?? undefined, ownerUserId: r.ownerUserId ?? undefined, active: true,
  };
}

/**
 * Only what was changed: a box emptied clears that condition, and a rule whose
 * owner has since left can still be renamed (the server refuses naming them).
 */
export function rulePatch(was: RuleRow, now: RuleRow) {
  const out: Partial<{ [K in keyof RuleRow]: RuleRow[K] }> = {};
  for (const k of Object.keys(now) as Array<keyof RuleRow>) {
    if ((now[k] ?? null) !== (was[k] ?? null)) (out as Record<string, unknown>)[k] = now[k];
  }
  return out as Omit<typeof out, "name" | "priority"> & { name?: string; priority?: number };
}
