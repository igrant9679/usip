/**
 * The report builder's filter choices, by what kind of field it is (sweep
 * 2026-12-12). Every operator was offered on every field with a plain text
 * box, so a date took free text and an Owner needed a user's number typed in.
 */
export type ReportFieldKind = "text" | "number" | "date" | "user";
export type ReportFilter = { field: string; op: string; value?: string };
type Op = { value: string; label: string; needsValue: boolean };

const EMPTY: Op[] = [
  { value: "is_empty", label: "is empty", needsValue: false },
  { value: "not_empty", label: "is not empty", needsValue: false },
];
const EQ: Op[] = [
  { value: "eq", label: "equals", needsValue: true },
  { value: "neq", label: "not equal", needsValue: true },
];
const CONTAINS: Op = { value: "contains", label: "contains", needsValue: true };
const SIZES: Op[] = [
  { value: "gt", label: ">", needsValue: true },
  { value: "gte", label: "≥", needsValue: true },
  { value: "lt", label: "<", needsValue: true },
  { value: "lte", label: "≤", needsValue: true },
];
/**
 * Semantic stage ops: they resolve against the workspace's pipeline flags, so
 * they keep meaning the right thing after a stage is renamed. The server takes
 * them on the deal stage field and refuses them anywhere else.
 */
const STAGE: Op[] = [
  { value: "is_won", label: "is won", needsValue: false },
  { value: "is_lost", label: "is lost", needsValue: false },
  { value: "is_open", label: "is open", needsValue: false },
];

const BY_KIND: Record<ReportFieldKind, Op[]> = {
  text: [CONTAINS, ...EQ, ...EMPTY],
  number: [...EQ, ...SIZES, ...EMPTY],
  date: [
    { value: "gte", label: "on or after", needsValue: true },
    { value: "lte", label: "on or before", needsValue: true },
    { value: "gt", label: "after", needsValue: true },
    { value: "lt", label: "before", needsValue: true },
    { value: "eq", label: "on", needsValue: true },
    { value: "neq", label: "not on", needsValue: true },
    ...EMPTY,
  ],
  user: [{ value: "eq", label: "is", needsValue: true }, { value: "neq", label: "is not", needsValue: true }, ...EMPTY],
};
const ALL: Op[] = [CONTAINS, ...EQ, ...SIZES, ...EMPTY, ...STAGE];

/** The operators to offer for a field. One a saved report already holds stays on the list, so opening it changes nothing. */
export function reportOpsFor(object: string, field: string, kind: ReportFieldKind, current?: string): Op[] {
  const ops = [...BY_KIND[kind], ...(object === "deals" && field === "stage" ? STAGE : [])];
  if (!current || ops.some((o) => o.value === current)) return ops;
  return [...ops, ALL.find((o) => o.value === current) ?? { value: current, label: current, needsValue: true }];
}

/** The filter after its field is changed: the operator is kept where the new field has it, and a value of another kind is dropped. */
export function filterOnField(f: ReportFilter, next: { key: string; kind: ReportFieldKind }, from: ReportFieldKind | undefined, object: string): ReportFilter {
  const ops = reportOpsFor(object, next.key, next.kind);
  const op = ops.some((o) => o.value === f.op) ? f.op : ops[0].value;
  return { field: next.key, op, value: from === next.kind ? f.value : "" };
}

/**
 * Filters still waiting for a date or a person are left out of the run: the
 * server would refuse the date, and "owner is (nobody)" would match nothing.
 */
export function runnableFilters(filters: ReportFilter[], object: string, kindOf: (field: string) => ReportFieldKind | undefined): ReportFilter[] {
  return filters.filter((f) => {
    const kind = kindOf(f.field);
    if (kind !== "date" && kind !== "user") return true;
    const op = reportOpsFor(object, f.field, kind, f.op).find((o) => o.value === f.op);
    return op?.needsValue === false || !!f.value?.trim();
  });
}
