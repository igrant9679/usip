/**
 * A failed query's text stays on the server (2026-12-27).
 *
 * Drizzle's error message is the statement and its values, and about sixty
 * places hand an error's message to a member. It is reworded where every
 * statement runs, so these tests run real Drizzle statements against a driver
 * that fails. If an upgrade of Drizzle moves the method that is wrapped, they
 * fail. dbErrorTextPool.test.ts covers the app's own connection.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { drizzle } from "drizzle-orm/mysql2";
import { UNEXPECTED_ERR_MSG } from "@shared/const";
import { users } from "../drizzle/schema";
import { dbFaultLabel } from "./_core/sessionCheck";
import { driverErrorOf, plainDatabaseMessage, rewordDatabaseError, rewordQueryErrors, rewordTransactionErrors } from "./_core/dbErrorText";
import { describeWriteError, isDuplicateKeyError } from "./services/dbWriteError";

const PERSON = "someone@example.com";
const mysqlSays = (code: string, errno: number, sqlMessage: string) => Object.assign(new Error(sqlMessage), { code, errno, sqlState: "HY000", sqlMessage });
const tooLong = () => mysqlSays("ER_DATA_TOO_LONG", 1406, "Data too long for column 'company_domain' at row 1");
const duplicate = () => mysqlSays("ER_DUP_ENTRY", 1062, `Duplicate entry '${PERSON}' for key 'users.openId'`);
const deadlock = () => mysqlSays("ER_LOCK_DEADLOCK", 1213, "Deadlock found when trying to get lock; try restarting transaction");
const refused = () => Object.assign(new Error("connect ECONNREFUSED 10.20.30.40:3306"), { code: "ECONNREFUSED", syscall: "connect", address: "10.20.30.40", port: 3306, fatal: true });

/** Real Drizzle over a driver whose statements fail with `fault`, and whose pool may too. */
function failing(fault: () => Error, noConnection?: () => Error) {
  const query = async (q: { sql?: string } | string) => {
    const text = typeof q === "string" ? q : q.sql ?? "";
    if (/^(begin|commit|rollback)/i.test(text)) return [{}, []];
    throw fault();
  };
  const client = { query, getConnection: async () => { if (noConnection) throw noConnection(); return { query, release() {} }; } };
  const db = drizzle({ client: client as never });
  rewordQueryErrors();
  rewordTransactionErrors(db);
  return db;
}
const failure = async (p: PromiseLike<unknown>): Promise<Error & { cause?: any; query?: string }> => {
  try { await p; } catch (e) { return e as Error; }
  throw new Error("expected a failure");
};
let logged: string[] = [];
beforeEach(() => {
  logged = [];
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(" ")); });
});

type Db = ReturnType<typeof failing>;
const statements: Array<[string, (db: Db) => PromiseLike<unknown>]> = [
  ["a read", (db) => db.select().from(users).where(eq(users.email, PERSON))],
  ["a read of some columns", (db) => db.select({ id: users.id }).from(users).where(and(eq(users.email, PERSON), eq(users.id, 5)))],
  ["raw SQL", (db) => db.execute(sql`select * from users where email = ${PERSON}`)],
  ["an insert", (db) => db.insert(users).values({ openId: "o", email: PERSON } as never)],
  ["an update", (db) => db.update(users).set({ email: PERSON }).where(eq(users.id, 1))],
  ["a delete", (db) => db.delete(users).where(eq(users.email, PERSON))],
  ["a statement in a transaction", (db) => db.transaction(async (tx) => { await tx.select().from(users).where(eq(users.email, PERSON)); })],
];

describe("whatever hands the message on, it is a sentence for a person", () => {
  it.each(statements)("%s", async (_n, run) => {
    const e = await failure(run(failing(deadlock)));
    expect(e.message).toBe(UNEXPECTED_ERR_MSG);
    expect(String(e)).toBe(`Error: ${UNEXPECTED_ERR_MSG}`);
  });

  it("a connection that cannot be opened does not name the database's address", async () => {
    for (const [, run] of [statements[0], statements[6]]) {
      const e = await failure(run(failing(refused, refused)));
      expect(e.message).toBe(UNEXPECTED_ERR_MSG);
    }
  });

  it("the member's own input is said as what it was, without the index", async () => {
    expect((await failure(statements[4][1](failing(tooLong)))).message).toBe("That couldn't be saved: company domain is too long.");
    expect((await failure(statements[3][1](failing(duplicate)))).message).toBe("That couldn't be saved: a record with this value already exists.");
  });

  it("an error of our own thrown inside a transaction is left alone, and so is its log", async () => {
    const e = await failure(failing(deadlock).transaction(async () => { throw new Error("This proposal was already sent."); }));
    expect(e.message).toBe("This proposal was already sent.");
    expect(logged).toEqual([]);
  });

  it("wrapping twice changes nothing: one message, one line in the log", async () => {
    rewordQueryErrors();
    rewordQueryErrors();
    const e = await failure(statements[6][1](failing(deadlock)));
    expect(e.message).toBe(UNEXPECTED_ERR_MSG);
    expect(logged).toHaveLength(1);
    expect(rewordDatabaseError(e)).toBe(e);
    expect(logged).toHaveLength(1);
    // The driver's own error, passing out through two transactions.
    const raw = refused();
    rewordDatabaseError(rewordDatabaseError(raw));
    expect(logged).toHaveLength(2);
    expect(logged[1]).toContain("connect ECONNREFUSED");
  });
});

describe("what code reads from the error is still there", () => {
  it("the class, the statement, the driver's error, and the helpers that use them", async () => {
    const e = await failure(statements[3][1](failing(duplicate)));
    expect(e).toBeInstanceOf(DrizzleQueryError);
    expect(e.query).toContain("insert into");
    expect(e.cause.code).toBe("ER_DUP_ENTRY");
    expect(isDuplicateKeyError(e)).toBe(true);
    expect(dbFaultLabel(e)).toBe("ER_DUP_ENTRY");
    expect(describeWriteError(await failure(statements[4][1](failing(tooLong))))).toBe("company domain is too long");
  });
});

describe("the log keeps what the message lost, without the values", () => {
  it("the code, MySQL's reason, the statement and where it was asked for", async () => {
    const db = failing(tooLong);
    const renameSomebody = async () => { await statements[4][1](db); };
    await failure(renameSomebody());
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("[Database] ER_DATA_TOO_LONG: Data too long for column 'company_domain' at row 1");
    expect(logged[0]).toContain("update `users` set `email` = ?");
    expect(logged[0]).toMatch(/\| at (async )?renameSomebody /);
    expect(logged[0]).not.toMatch(/node_modules|rewordingFailures/);
    expect(logged[0]).not.toContain(PERSON);
    expect(logged[0]).not.toContain("\n");
  });

  it("a read of every column still says which table, and a short one is whole", async () => {
    await failure(statements[0][1](failing(deadlock)));
    expect(logged[0]).toContain("| select … from `users` where `users`.`email` = ?");
    await failure(statements[1][1](failing(deadlock)));
    expect(logged[1]).toContain("| select `id` from `users` where");
  });

  it("MySQL quotes the value it refused; the log does not", async () => {
    await failure(statements[3][1](failing(duplicate)));
    expect(logged[0]).toContain("Duplicate entry '?' for key 'users.openId'");
    await failure(statements[4][1](failing(() => mysqlSays("ER_TRUNCATED_WRONG_VALUE", 1292, `Incorrect datetime value: '${PERSON}' for column 'at' at row 1`))));
    expect(logged[1]).toContain("Incorrect datetime value: '?' for column 'at' at row 1");
    expect(logged.join("\n")).not.toContain(PERSON);
  });
});

describe("telling a database error from any other", () => {
  it("by what the driver puts on it, through the errors around it", () => {
    for (const make of [tooLong, duplicate, deadlock, refused]) {
      expect(driverErrorOf(make())).not.toBeNull();
      expect(driverErrorOf(new Error("outer", { cause: new Error("middle", { cause: make() }) }))).not.toBeNull();
    }
    expect(driverErrorOf(Object.assign(new Error("Connection lost"), { code: "PROTOCOL_CONNECTION_LOST" }))).not.toBeNull();
    // A mail server refusing a login, a missing file, a vendor's answer.
    for (const e of [Object.assign(new Error("Invalid login"), { code: "EAUTH", responseCode: 535 }), Object.assign(new Error("ENOENT"), { code: "ENOENT" }), new Error("HTTP 429"), null, "text"]) {
      expect(driverErrorOf(e)).toBeNull();
      expect(rewordDatabaseError(e)).toBe(e);
    }
    expect(logged).toEqual([]);
  });

  it("a failed query with no reason in it is still ours, not theirs", () => {
    const e = new DrizzleQueryError("select 1", ["cannot be null"], undefined);
    expect((rewordDatabaseError(e) as Error).message).toBe(UNEXPECTED_ERR_MSG);
    expect(plainDatabaseMessage(new Error("column 'x' cannot be null"))).toBe(UNEXPECTED_ERR_MSG);
  });
});
