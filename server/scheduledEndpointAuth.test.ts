/**
 * Every `/api/scheduled/*` endpoint must be gated, and gated FIRST.
 *
 * Three of them are registered by one function in emailTracking.ts. Exactly one
 * — icp-regen — had a secret check, added with the note that it "was completely
 * unauthenticated — anyone could run up the bill". Its two siblings, twenty
 * lines away, had nothing. An anonymous POST to proposal-followup runs across
 * EVERY workspace: creates tasks, mails clients an expiry reminder, and flips
 * proposals to `not_accepted`. rejection-digest re-notifies every campaign
 * owner and has no dedupe marker of its own, so repeat calls repeat the digest.
 *
 * 🔴 The guard that was supposed to cover this asserted
 *      expect(src).toContain("SCHEDULED_TASK_SECRET")
 * against the WHOLE FILE. One gated endpoint satisfies it forever, no matter
 * how many ungated siblings join it — which is exactly what happened. A
 * file-level toContain is not a per-endpoint check, and this file exists
 * because that distinction cost two open endpoints.
 *
 * These tests are per-endpoint, discover the endpoints rather than listing
 * them, and assert a floor so a scan that finds nothing fails loudly.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import type { AddressInfo } from "node:net";

/** Counts the times a handler got past its gate to the database. */
const reachedDb = vi.hoisted(() => ({ n: 0 }));
vi.mock("./db", async (a) => ({
  ...(await a<typeof import("./db")>()),
  getDb: async () => { reachedDb.n++; return null; },
}));

const ROOT = join(__dirname, "..");

/** Source with comments removed — a gate mentioned in prose is not a gate. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...sourceFiles(p));
    else if (/\.ts$/.test(e.name) && !/\.(test|spec)\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

interface Endpoint {
  file: string;
  path: string;
  /** Handler body, from the route registration to its closing `});`. */
  body: string;
}

/**
 * Find every `app.post("/api/scheduled/…", handler)` in server/, and slice each
 * handler's body by matching braces from the registration onwards. Brace
 * counting rather than a regex, because a handler containing `});` (every one
 * of these does) truncates any lazier slice — and a truncated body reads as
 * "no gate here" or "gate present", arbitrarily.
 */
function findScheduledEndpoints(): Endpoint[] {
  const found: Endpoint[] = [];
  for (const file of sourceFiles(join(ROOT, "server"))) {
    const src = stripComments(readFileSync(file, "utf8"));
    const re = /app\.post\(\s*["'`](\/api\/scheduled\/[^"'`]+)["'`]/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) {
      let depth = 0;
      let i = m.index + m[0].length;
      const start = i;
      for (; i < src.length; i++) {
        const c = src[i];
        if (c === "(" || c === "{") depth++;
        else if (c === ")" || c === "}") {
          depth--;
          if (depth < 0) break; // closed the app.post( call
        }
      }
      found.push({
        file: file.slice(ROOT.length + 1).split(sep).join("/"),
        path: m[1],
        body: src.slice(start, i),
      });
    }
  }
  return found;
}

const endpoints = findScheduledEndpoints();

describe("the scanner itself", () => {
  it("finds the scheduled endpoints (a scan that finds nothing must fail)", () => {
    expect(endpoints.length).toBeGreaterThanOrEqual(3);
  });

  it("slices whole handler bodies, not a truncated prefix", () => {
    // Every one of these handlers ends by returning a JSON result. If the brace
    // matching stopped early the body would not contain it, and the gate
    // assertions below would be reading a fragment.
    for (const e of endpoints) {
      expect(e.body, `${e.file} ${e.path}`).toMatch(/res\.(json|status)\(/);
      expect(e.body.length, `${e.file} ${e.path}`).toBeGreaterThan(200);
    }
  });

  it("covers the three known endpoints by name", () => {
    const paths = endpoints.map((e) => e.path).sort();
    expect(paths).toEqual([
      "/api/scheduled/icp-regen",
      "/api/scheduled/proposal-followup",
      "/api/scheduled/rejection-digest",
    ]);
  });
});

describe("every scheduled endpoint is gated", () => {
  it.each(endpoints.map((e) => [e.path, e] as const))("%s calls requireScheduledSecret", (_path, e) => {
    expect(
      e.body,
      `\n\n${e.file} — ${e.path} has no secret check.\n\n` +
        `Add \`if (!requireScheduledSecret(req, res, "<name>")) return;\` as the FIRST\n` +
        `statement in the handler. These endpoints walk every workspace and two of\n` +
        `them send real mail; none of that should be reachable by URL alone.\n`,
    ).toContain("requireScheduledSecret");
  });

  /**
   * PRESENCE AND ORDERING ARE NOT ENOUGH — and this guard had only those two.
   *
   * Dropping the `if (!...) return;` around the call:
   *
   *     requireScheduledSecret(req, res, "rejection-digest");
   *
   * leaves the call present, ahead of getDb(), and named in every assertion
   * above — while the handler runs the entire cron for an unauthenticated
   * caller. The 401 is even written first, so the response is already sent and
   * the work happens behind it. That mutation passed this file.
   *
   * The helper's own contract says so in its header: "On refusal it has ALREADY
   * written the 401, so every caller must `return` immediately." A contract
   * nothing enforces is a comment. Same shape as the webhook gate whose
   * membership row was bound to a literal (8893dc8): the value has to be ACTED
   * ON, not merely computed.
   */
  it.each(endpoints.map((e) => [e.path, e] as const))(
    "%s RETURNS on refusal rather than calling and continuing",
    (_path, e) => {
      expect(
        e.body,
        `\n\n${e.file} — ${e.path} calls requireScheduledSecret without acting on it.\n\n` +
          `The helper writes the 401 itself and returns false; a caller that does not\n` +
          `\`return\` runs the whole cron for an anonymous request anyway. Required shape:\n` +
          `  if (!requireScheduledSecret(req, res, "<name>")) return;\n`,
      ).toMatch(/if\s*\(\s*!requireScheduledSecret\(\s*req,\s*res,\s*["'`][^"'`]+["'`]\s*\)\s*\)\s*return;/);
    },
  );

  /**
   * The route name is what lands in the rejection log. A copy-pasted handler
   * that gates correctly but reports its sibling's name sends whoever is
   * reading that log to the wrong endpoint — and copy-paste is how all three
   * of these came to differ in the first place.
   */
  it.each(endpoints.map((e) => [e.path, e] as const))("%s names ITSELF in the gate call", (path, e) => {
    const named = /requireScheduledSecret\(\s*req,\s*res,\s*["'`]([^"'`]+)["'`]/.exec(e.body);
    expect(named, `${path}: could not read the route name passed to the gate`).not.toBeNull();
    expect(path.endsWith(`/${named![1]}`), `${path} gates under the name "${named![1]}"`).toBe(true);
  });

  /**
   * Ordering matters as much as presence — the lesson from the delete sweep,
   * where a procedure verified a parent and then deleted an unrelated child.
   * A gate after the work has already started is not a gate.
   */
  it.each(endpoints.map((e) => [e.path, e] as const))("%s gates BEFORE touching the database", (_path, e) => {
    const gate = e.body.indexOf("requireScheduledSecret");
    const db = e.body.indexOf("getDb(");
    expect(gate, `${e.path}: no gate at all`).toBeGreaterThanOrEqual(0);
    if (db === -1) return; // no DB work in this handler
    expect(
      gate,
      `\n\n${e.file} — ${e.path} opens the database before checking the secret.\n` +
        `Move the requireScheduledSecret call above getDb().\n`,
    ).toBeLessThan(db);
  });
});

describe("the gate itself", () => {
  const gateSrc = stripComments(readFileSync(join(ROOT, "server/scheduledTaskAuth.ts"), "utf8"));

  it("compares in constant time, and not with ===", () => {
    expect(gateSrc).toContain("timingSafeEqual");
  });

  it("refuses by writing a 401 rather than returning a truthy value", () => {
    expect(gateSrc).toMatch(/res\.status\(401\)/);
  });

  it("no endpoint keeps its own inline copy of the check", () => {
    // The inline version in icp-regen is what its siblings failed to copy.
    for (const e of endpoints) {
      expect(e.body, `${e.file} ${e.path}`).not.toContain("process.env.SCHEDULED_TASK_SECRET");
    }
  });
});

/**
 * Everything above asserts SHAPE. This asserts the gate actually refuses
 * someone — a structural check would pass just as happily on a function whose
 * body was `return true`.
 */
describe("requireScheduledSecret behaviour", () => {
  const fakeRes = () => {
    const r = {
      code: 0,
      payload: undefined as unknown,
      status(c: number) { r.code = c; return r; },
      json(p: unknown) { r.payload = p; return r; },
    };
    return r;
  };
  const req = (headers: Record<string, string | string[]>) => ({ headers }) as never;

  const withSecret = async (value: string | undefined, fn: () => void | Promise<void>) => {
    const prev = process.env.SCHEDULED_TASK_SECRET;
    if (value === undefined) delete process.env.SCHEDULED_TASK_SECRET;
    else process.env.SCHEDULED_TASK_SECRET = value;
    try { await fn(); } finally {
      if (prev === undefined) delete process.env.SCHEDULED_TASK_SECRET;
      else process.env.SCHEDULED_TASK_SECRET = prev;
    }
  };

  /**
   * This used to be the documented fail-open: no variable, no check. The
   * variable was never set in production, so the endpoints answered anyone
   * (found 2026-12-14 in the boot log). Unset now means "this process's own
   * random secret", which no outside caller can know.
   */
  it("refuses a caller with no header, or a guessed one, when no secret is configured", async () => {
    const { requireScheduledSecret } = await import("./scheduledTaskAuth");
    await withSecret(undefined, () => {
      for (const headers of [{}, { "x-scheduled-secret": "" }, { "x-scheduled-secret": "undefined" }, { "x-scheduled-secret": "s3cret" }]) {
        const res = fakeRes();
        expect(requireScheduledSecret(req(headers), res as never, "t"), JSON.stringify(headers)).toBe(false);
        expect(res.code, JSON.stringify(headers)).toBe(401);
      }
    });
  });

  it("accepts this process's own secret when none is configured", async () => {
    const { requireScheduledSecret, scheduledSecret } = await import("./scheduledTaskAuth");
    await withSecret(undefined, () => {
      const own = scheduledSecret();
      expect(own.length).toBeGreaterThanOrEqual(64); // 32 random bytes, hex
      const res = fakeRes();
      expect(requireScheduledSecret(req({ "x-scheduled-secret": own }), res as never, "t")).toBe(true);
      expect(res.code).toBe(0);
    });
  });

  it("a configured secret replaces the process's own, which then stops working", async () => {
    const { requireScheduledSecret, scheduledSecret } = await import("./scheduledTaskAuth");
    let own = "";
    await withSecret(undefined, () => { own = scheduledSecret(); });
    await withSecret("s3cret", () => {
      expect(scheduledSecret()).toBe("s3cret");
      const res = fakeRes();
      expect(requireScheduledSecret(req({ "x-scheduled-secret": own }), res as never, "t")).toBe(false);
      expect(res.code).toBe(401);
    });
  });

  it("refuses a missing header with a 401 once a secret is configured", async () => {
    const { requireScheduledSecret } = await import("./scheduledTaskAuth");
    await withSecret("s3cret", () => {
      const res = fakeRes();
      expect(requireScheduledSecret(req({}), res as never, "t")).toBe(false);
      expect(res.code).toBe(401);
    });
  });

  it("refuses a wrong secret, including one that is merely a prefix", async () => {
    const { requireScheduledSecret } = await import("./scheduledTaskAuth");
    await withSecret("s3cret", () => {
      for (const bad of ["nope", "s3cre", "s3cret!", ""]) {
        const res = fakeRes();
        expect(requireScheduledSecret(req({ "x-scheduled-secret": bad }), res as never, "t"), bad).toBe(false);
        expect(res.code, bad).toBe(401);
      }
    });
  });

  it("accepts the correct secret", async () => {
    const { requireScheduledSecret } = await import("./scheduledTaskAuth");
    await withSecret("s3cret", () => {
      const res = fakeRes();
      expect(requireScheduledSecret(req({ "x-scheduled-secret": "s3cret" }), res as never, "t")).toBe(true);
      expect(res.code).toBe(0);
    });
  });

  it("takes the first value when the header is sent twice", async () => {
    // The inline version this replaced did String(headers[...]) on the array,
    // yielding "s3cret,evil" — which matches nothing, so a duplicated header
    // was an accidental denial rather than a decision.
    const { requireScheduledSecret } = await import("./scheduledTaskAuth");
    await withSecret("s3cret", () => {
      const res = fakeRes();
      expect(requireScheduledSecret(req({ "x-scheduled-secret": ["s3cret", "evil"] }), res as never, "t")).toBe(true);
    });
  });
});

/**
 * The three REAL handlers, driven the way Express drives them. The gate tests
 * above would pass just as well if an endpoint stopped calling the gate, or
 * called it after its first query; these would not.
 */
describe("the real endpoints refuse an outside caller before any database work", () => {
  const routes = async () => {
    const { registerEmailTrackingRoutes } = await import("./emailTracking");
    const found: Record<string, (req: unknown, res: unknown) => Promise<unknown>> = {};
    registerEmailTrackingRoutes({
      get: () => {},
      use: () => {},
      post: (p: string, ...fns: Array<(req: unknown, res: unknown) => Promise<unknown>>) => { found[p] = fns[fns.length - 1]; },
    } as never);
    return Object.entries(found).filter(([p]) => p.startsWith("/api/scheduled/"));
  };
  const fakeRes = () => {
    const r = { code: 200, status(c: number) { r.code = c; return r; }, json() { return r; } };
    return r;
  };

  it.each([["with no secret configured", undefined], ["with a secret configured", "s3cret"]] as const)(
    "every scheduled route answers 401 to a bare POST %s",
    async (_label, value) => {
      const prev = process.env.SCHEDULED_TASK_SECRET;
      if (value === undefined) delete process.env.SCHEDULED_TASK_SECRET;
      else process.env.SCHEDULED_TASK_SECRET = value;
      try {
        const scheduled = await routes();
        expect(scheduled.map(([p]) => p).sort()).toEqual([
          "/api/scheduled/icp-regen",
          "/api/scheduled/proposal-followup",
          "/api/scheduled/rejection-digest",
        ]);
        for (const [path, handler] of scheduled) {
          reachedDb.n = 0;
          const res = fakeRes();
          await handler({ headers: {}, get: () => undefined }, res);
          expect(res.code, path).toBe(401);
          expect(reachedDb.n, `${path} reached the database before refusing`).toBe(0);
        }
      } finally {
        if (prev === undefined) delete process.env.SCHEDULED_TASK_SECRET;
        else process.env.SCHEDULED_TASK_SECRET = prev;
      }
    },
  );

  it("and lets the app's own call through, to the database", async () => {
    const { scheduledSecret } = await import("./scheduledTaskAuth");
    const [[path, handler]] = (await routes()).filter(([p]) => p.endsWith("/proposal-followup"));
    reachedDb.n = 0;
    const res = fakeRes();
    const headers = { "x-scheduled-secret": scheduledSecret() };
    await handler({ headers, get: (k: string) => (headers as Record<string, string>)[k.toLowerCase()] }, res);
    expect(reachedDb.n, path).toBe(1);
    expect(res.code, path).toBe(503); // the stub has no database, which is the point
  });
});

/**
 * Over a real socket: the helper the scheduler in `_core/index.ts` uses gets
 * through the gate, a plain POST from anyone else does not.
 */
describe("the app's own scheduled calls, over HTTP", () => {
  it.each([["with no secret configured", undefined], ["with a secret configured", "s3cret"]] as const)(
    "callOwnScheduledRoute gets through and an outside POST is refused, %s",
    async (_label, value) => {
      const prev = process.env.SCHEDULED_TASK_SECRET;
      if (value === undefined) delete process.env.SCHEDULED_TASK_SECRET;
      else process.env.SCHEDULED_TASK_SECRET = value;
      const express = (await import("express")).default;
      const { requireScheduledSecret, callOwnScheduledRoute } = await import("./scheduledTaskAuth");
      const app = express();
      let ran = 0;
      app.post("/api/scheduled/probe", (req, res) => {
        if (!requireScheduledSecret(req, res, "probe")) return;
        ran++;
        res.json({ ok: true });
      });
      const server = app.listen(0, "127.0.0.1");
      await new Promise((r) => server.once("listening", r));
      try {
        const port = (server.address() as AddressInfo).port;
        const own = await callOwnScheduledRoute(port, "probe");
        expect(own.status).toBe(200);
        const outside = await fetch(`http://127.0.0.1:${port}/api/scheduled/probe`, { method: "POST", body: "{}" });
        expect(outside.status).toBe(401);
        expect(ran).toBe(1);
      } finally {
        await new Promise((r) => server.close(r));
        if (prev === undefined) delete process.env.SCHEDULED_TASK_SECRET;
        else process.env.SCHEDULED_TASK_SECRET = prev;
      }
    },
  );

  it("is what the scheduler in _core/index.ts calls", () => {
    const src = stripComments(readFileSync(join(ROOT, "server/_core/index.ts"), "utf8"));
    expect(src).toContain("callOwnScheduledRoute(port, route)");
    // The old inline call sent no header at all when the variable was unset.
    expect(src).not.toMatch(/fetch\(`http:\/\/127\.0\.0\.1:\$\{port\}\/api\/scheduled/);
  });
});

describe("an unset secret is no longer a boot warning", () => {
  it("secretHealth says nothing about SCHEDULED_TASK_SECRET, set or not", async () => {
    const { findSecretWarnings } = await import("./_core/secretHealth");
    for (const env of [{ JWT_SECRET: "x", ENCRYPTION_KEY: "y" }, { JWT_SECRET: "x", ENCRYPTION_KEY: "y", SCHEDULED_TASK_SECRET: "z" }]) {
      expect(findSecretWarnings(env as NodeJS.ProcessEnv).map((w) => w.env)).not.toContain("SCHEDULED_TASK_SECRET");
    }
  });
});

describe("the rate-limit ceiling is actually mounted in front of the routes", () => {
  const indexSrc = stripComments(readFileSync(join(ROOT, "server/_core/index.ts"), "utf8"));

  it("covers /api/scheduled", () => {
    expect(stripComments(readFileSync(join(ROOT, "server/publicRateLimit.ts"), "utf8")))
      .toContain('app.use("/api/scheduled"');
  });

  /**
   * Express runs middleware in registration order. registerPublicRateLimits
   * used to be called AFTER registerEmailTrackingRoutes, which was harmless
   * while it only covered /api/trpc (mounted later still) and silently fatal
   * the moment it covered a route registered above it.
   */
  it("is registered before the routes it limits", () => {
    const limits = indexSrc.indexOf("registerPublicRateLimits(app)");
    const routes = indexSrc.indexOf("registerEmailTrackingRoutes(app)");
    const trpc = indexSrc.indexOf('app.use(\n    "/api/trpc"');
    expect(limits, "registerPublicRateLimits is not called").toBeGreaterThanOrEqual(0);
    expect(routes, "registerEmailTrackingRoutes is not called").toBeGreaterThanOrEqual(0);
    expect(
      limits,
      "\n\nThe rate limiter is mounted after the /api/scheduled routes, so Express\n" +
        "will never run it. Move registerPublicRateLimits(app) above them.\n",
    ).toBeLessThan(routes);
    if (trpc >= 0) expect(limits).toBeLessThan(trpc);
  });
});
