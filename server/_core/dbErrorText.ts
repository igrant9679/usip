/**
 * A failed query's message is for the log, not for the person (2026-12-27).
 *
 * Drizzle puts the whole statement and its values into the error's message:
 * "Failed query: select … from … params: …". About sixty places hand an
 * error's message on, in an error of their own, in a result or as a saved
 * reason, so members read table names, column names and other people's details.
 *
 * Every query goes through one method, so the message is replaced there, once:
 * whatever a caller does with `e.message`, it is a sentence for a person. What
 * happened stays on the error (`cause`, `query`, `stack`), and one line of it
 * goes to the log without the values.
 */
import { MySqlPreparedQuery } from "drizzle-orm/mysql-core";
import { UNEXPECTED_ERR_MSG } from "@shared/const";
import { describeWriteError } from "../services/dbWriteError";
import { querySignature } from "./slowQuery";

type DriverError = { message?: unknown; code?: unknown; sqlMessage?: unknown; sqlState?: unknown; fatal?: unknown };

/** The driver's own error: one MySQL answered with, or a connection that failed. */
function isDriverError(x: unknown): x is DriverError {
  if (!x || typeof x !== "object") return false;
  const e = x as DriverError;
  return typeof e.sqlMessage === "string" || typeof e.sqlState === "string" || e.fatal === true
    || (typeof e.code === "string" && /^(ER|PROTOCOL|POOL)_/.test(e.code));
}

/** The driver's error behind this one, if that is what it comes from. */
export function driverErrorOf(e: unknown): DriverError | null {
  let x = e;
  for (let depth = 0; depth < 5 && x != null; depth++) {
    if (isDriverError(x)) return x;
    x = (x as { cause?: unknown }).cause;
  }
  return null;
}

/** What a member is told: the reason when their own input was refused, otherwise that it was us. */
export function plainDatabaseMessage(e: unknown): string {
  const driver = driverErrorOf(e);
  const why = driver ? describeWriteError(driver) : null;
  return why ? `That couldn't be saved: ${why}.` : UNEXPECTED_ERR_MSG;
}

/** MySQL's sentence, without the value it quotes. */
function withoutValues(reason: string): string {
  return reason
    .replace(/(Duplicate entry )'[\s\S]*'( for key)/i, "$1'?'$2")
    .replace(/(value: )'[\s\S]*'( for )/i, "$1'?'$2");
}

/** Where in our own code it was asked for. The stack opens with the message, which holds the values. */
export function framesOf(e: Error, keep = 3): string {
  const message = String(e.message ?? "");
  const stack = String(e.stack ?? "");
  const at = message ? stack.indexOf(message) : -1;
  return stack
    .slice(at === -1 ? 0 : at + message.length)
    .split("\n")
    .filter((l) => /^\s+at /.test(l) && !/node_modules|node:|rewordingFailures/.test(l))
    .slice(0, keep)
    .map((l) => l.trim())
    .join(" < ");
}

/** The statement for the log. A long column list would push the table's name off the end of the line. */
function statementFor(query: string): string {
  return querySignature(query.replace(/^(\(?select )[\s\S]{80,}?( from )/i, "$1…$2"));
}

const FAILED_QUERY = /^Failed query: /;
const seen = new WeakSet<object>();

/** Say it plainly and log what it was. Anything that is not a database error is returned untouched. */
export function rewordDatabaseError(e: unknown): unknown {
  if (!(e instanceof Error) || seen.has(e)) return e;
  const driver = driverErrorOf(e);
  if (!FAILED_QUERY.test(e.message) && driver !== e) return e;
  seen.add(e);
  const cause = driver ?? (e.cause as DriverError | undefined);
  const code = typeof cause?.code === "string" ? cause.code : "no code";
  const said = withoutValues(String(cause?.sqlMessage ?? cause?.message ?? "no reason given"));
  const query = (e as { query?: unknown }).query;
  console.error(`[Database] ${code}: ${said}${typeof query === "string" ? ` | ${statementFor(query)}` : ""} | ${framesOf(e)}`);
  e.message = plainDatabaseMessage(cause ?? e);
  return e;
}

type Run = (this: unknown, ...args: unknown[]) => Promise<unknown>;
const WRAPPED = Symbol("reworded");

/**
 * Wrap the one method every Drizzle statement runs through, transactions
 * included. It is internal to Drizzle: dbErrorText.test.ts runs real statements
 * through it, so an upgrade that moves it fails there, and memberMessage still
 * stops the text on its way out.
 */
export function rewordQueryErrors(): void {
  const proto = MySqlPreparedQuery.prototype as unknown as { queryWithCache?: Run & { [WRAPPED]?: true } };
  const original = proto.queryWithCache;
  if (typeof original !== "function" || original[WRAPPED]) return;
  // Named, so that framesOf can leave it out: the bundle has no file names to go by.
  const wrapped: Run & { [WRAPPED]?: true } = async function rewordingFailures(this: unknown, ...args) {
    try {
      return await original.apply(this, args);
    } catch (e) {
      throw rewordDatabaseError(e);
    }
  };
  wrapped[WRAPPED] = true;
  proto.queryWithCache = wrapped;
}

/** A transaction takes its connection outside any statement, and that failure names our database's address. */
export function rewordTransactionErrors(db: { transaction: (...args: never[]) => Promise<unknown> }): void {
  const run = db.transaction.bind(db) as unknown as Run;
  (db as { transaction: unknown }).transaction = async (...args: unknown[]) => {
    try {
      return await run(...args);
    } catch (e) {
      throw rewordDatabaseError(e);
    }
  };
}
