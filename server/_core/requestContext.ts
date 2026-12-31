/**
 * Per-request async-context store. Lets deeply nested code (e.g. `invokeLLM`
 * inside helper functions) read the active workspaceId without threading it
 * through every function signature.
 *
 * Established for EVERY tRPC call by the base middleware in `_core/trpc.ts`
 * (client IP), then narrowed by `workspaceProcedure` (workspaceId + userId).
 * Background jobs (cron, workers) have no request context at all and should
 * pass `workspaceId` explicitly.
 */
import { AsyncLocalStorage } from "async_hooks";

export type RequestStore = {
  workspaceId?: number;
  userId?: number;
  /**
   * `req.ip` under the trusted hop count (_core/clientIp.ts), else the socket
   * address. The key the public LLM ceiling falls back to when there is no
   * signed-in user.
   */
  clientIp?: string;
  /**
   * What the request is doing, for the spend report (services/spend): the
   * tRPC path, set by the base middleware. Background engines have none and
   * name themselves on each paid call.
   */
  feature?: string;
  /**
   * Server-side background work started on someone's behalf (a persisted bulk
   * job, services/jobs/runner.ts). Set only by server code, never from a
   * request. The per-user burst ceiling is an interactive control and skips
   * it; the workspace's monthly budget still applies.
   */
  background?: boolean;
  /**
   * Set by workspaceProcedure on a mutation (audit 2026-10-20, G49):
   * recordAudit flips `recorded` when the procedure writes its own entry, so
   * the automatic entry (_core/autoAudit.ts) is not added on top. An object,
   * not a flag, so a store merged deeper in the call still points at it.
   */
  auditMark?: { recorded: boolean };
  /**
   * Whose page a visitor is on (2026-12-31). A public call names no workspace:
   * it finds a booking link, a form or a token first, and says so with
   * `visiting`. An object, for the same reason as auditMark.
   */
  visit?: { workspaceId?: number };
};

const als = new AsyncLocalStorage<RequestStore>();

/** A public call found whose page this is. If it fails from here on, that workspace is told (failedCalls.ts). */
export function visiting(workspaceId: number): void {
  const visit = als.getStore()?.visit;
  if (visit) visit.workspaceId = workspaceId;
}

/** Which workspace's visitor met an error. Kept beside the error, because tRPC reports it outside this context. */
const visitOf = new WeakMap<object, number>();
export function noteVisitFailed(error: object, visit: { workspaceId?: number }): void {
  if (visit.workspaceId) visitOf.set(error, visit.workspaceId);
}
export function visitedWorkspaceOf(error: object): number | null {
  return visitOf.get(error) ?? null;
}

/** recordAudit's half of the G49 handshake: this request wrote its own audit entry. */
export function noteAuditRecorded(): void {
  const mark = als.getStore()?.auditMark;
  if (mark) mark.recorded = true;
}

/**
 * The same mark, for a call that decided it changed nothing worth an entry
 * ("nothing to move"): a deliberate no-op stays out of the log, as before.
 */
export const noteNothingToAudit = noteAuditRecorded;

export function runWithRequestContext<T>(
  store: RequestStore,
  fn: () => Promise<T> | T
): Promise<T> | T {
  return als.run(store, fn);
}

/**
 * Add to the current store rather than replace it.
 *
 * ⚠️ `als.run` installs a NEW store, so a second `runWithRequestContext` deeper
 * in the stack silently DROPS whatever the outer one set. That is exactly what
 * would happen to `clientIp` when `workspaceProcedure` runs after the base
 * middleware — the ceiling would then have neither a user (not yet set at the
 * time it mattered) nor an IP, and would quietly no-op. Merge instead.
 */
export function mergeRequestContext<T>(
  patch: RequestStore,
  fn: () => Promise<T> | T
): Promise<T> | T {
  return als.run({ ...(als.getStore() ?? {}), ...patch }, fn);
}

/**
 * mergeRequestContext, handing `fn` the store it installs, so a run that moves
 * through steps can rename `feature` as it goes (areEngine's tick): every paid
 * call in a step, however deep, is then recorded under that step. The store
 * is this run's own copy; a request the run was started from keeps its own.
 */
export function mergeOwnRequestContext<T>(
  patch: RequestStore,
  fn: (store: RequestStore) => Promise<T>
): Promise<T> {
  const store = { ...(als.getStore() ?? {}), ...patch };
  return als.run(store, () => fn(store));
}

/**
 * Run `fn` with NO request context — the way the cron engines run. For a
 * bulk job a person starts from a request that must not be billed against
 * that person's INTERACTIVE model ceiling (_core/llm.ts, 30 calls a minute):
 * async work started inside a request inherits its store, so a background
 * loop would fail part-way through. The caller must then pass workspaceId
 * explicitly to every model call, exactly as the engines do.
 */
export function runOutsideRequestContext(fn: () => void): void {
  als.exit(fn);
}

export function getRequestWorkspaceId(): number | undefined {
  return als.getStore()?.workspaceId;
}

export function getRequestUserId(): number | undefined {
  return als.getStore()?.userId;
}

export function getRequestClientIp(): string | undefined {
  return als.getStore()?.clientIp;
}

export function getRequestFeature(): string | undefined {
  return als.getStore()?.feature;
}

export function isBackgroundWork(): boolean {
  return als.getStore()?.background === true;
}
