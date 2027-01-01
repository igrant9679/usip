/**
 * A page's questions travel to the server together, and the answers come back
 * together: the slowest one holds up all the others. Home waited two seconds
 * for its people card before it showed a single task (2027-01-01). A question
 * that has a lot to look through is asked with ASK_ALONE, and its card fills in
 * when it is ready.
 */
export const ASK_ALONE = { trpc: { context: { askAlone: true } } } as const;

/** For the link in main.tsx: does this question travel by itself? */
export const goesAlone = (op: { context: Record<string, unknown> }): boolean => op.context.askAlone === true;
