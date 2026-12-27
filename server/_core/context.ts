import type { CreateExpressContextOptions } from "@trpc/server/adapters/express";
import type { User } from "../../drizzle/schema";
import { sdk } from "./sdk";
import { couldNotCheckSession } from "./sessionCheck";

export type TrpcContext = {
  req: CreateExpressContextOptions["req"];
  res: CreateExpressContextOptions["res"];
  user: User | null;
  /**
   * The database did not answer, so `user` is null because nobody knows, not
   * because nobody is signed in (sessionCheck.ts). A procedure that treats a
   * missing user as signed out calls `assertSessionChecked` (trpc.ts) first.
   */
  sessionUnchecked?: boolean;
};

export async function createContext(
  opts: CreateExpressContextOptions
): Promise<TrpcContext> {
  let user: User | null = null;
  let sessionUnchecked = false;

  try {
    user = await sdk.authenticateRequest(opts.req);
  } catch (error) {
    // Authentication is optional for public procedures.
    user = null;
    sessionUnchecked = couldNotCheckSession(error);
  }

  return {
    req: opts.req,
    res: opts.res,
    user,
    sessionUnchecked,
  };
}
