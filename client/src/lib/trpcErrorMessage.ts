import { inputMessage, type InputIssue } from "@shared/inputMessage";

/**
 * A refused save with this page's own names for its fields (audit 2026-10-20,
 * P121): "Title seniority weight must be 40 or less."
 *
 * `err.message` is already a sentence everywhere (server/_core/trpc.ts,
 * 2026-12-31), with a name made from the field's key. Use this only where the
 * form calls its fields something the key doesn't say.
 */
export function readableErrorMessage(
  err: { message: string; data?: { inputIssues?: ReadonlyArray<InputIssue> | null } | null },
  labels: Record<string, string>,
): string {
  const issues = err.data?.inputIssues;
  return issues?.length ? inputMessage(issues, labels) : err.message;
}
