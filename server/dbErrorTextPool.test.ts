/**
 * The app's own connection hides a failed query's text (2026-12-27): a real
 * pool, as getDb makes it, against a server that hangs up. In a file of its own
 * because the wrap is on a class the whole process shares, so a test that had
 * already applied it would hide getDb forgetting to (dbErrorText.test.ts).
 */
import { afterAll, beforeAll, expect, describe, it, vi } from "vitest";
import { createServer, type AddressInfo, type Server } from "node:net";
import { eq } from "drizzle-orm";
import { UNEXPECTED_ERR_MSG } from "@shared/const";
import { users } from "../drizzle/schema";
import { getDb } from "./db";

const PERSON = "someone@example.com";
const failure = async (p: PromiseLike<unknown>): Promise<Error> => {
  try { await p; } catch (e) { return e as Error; }
  throw new Error("expected a failure");
};

describe("the app's own connection", () => {
  let server: Server;
  const logged: string[] = [];
  const before = process.env.DATABASE_URL;
  beforeAll(async () => {
    // Accepts and hangs up, as a database that is restarting does.
    server = createServer((s) => { s.on("error", () => {}); s.destroy(); });
    await new Promise<void>((up) => server.listen(0, "127.0.0.1", up));
    process.env.DATABASE_URL = `mysql://nobody:none@127.0.0.1:${(server.address() as AddressInfo).port}/none`;
    vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(" ")); });
  });
  afterAll(async () => {
    if (before === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = before;
    await new Promise<void>((down) => server.close(() => down()));
  });

  it("getDb's reads, writes and transactions all fail in plain words", async () => {
    const db = (await getDb())!;
    for (const run of [
      () => db.select().from(users).where(eq(users.email, PERSON)),
      () => db.update(users).set({ email: PERSON }).where(eq(users.id, 1)),
      () => db.transaction(async (tx) => { await tx.select().from(users); }),
    ]) {
      const e = await failure(run());
      expect(e.message).toBe(UNEXPECTED_ERR_MSG);
    }
    expect(logged).toHaveLength(3);
    expect(logged.join("\n")).not.toContain(PERSON);
    expect(logged.join("\n")).not.toContain("node:");
  }, 30_000);
});
