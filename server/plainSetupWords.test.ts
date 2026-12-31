/**
 * Members are never told about the server's settings (2026-12-30).
 *
 * Connected accounts told every member of every workspace that
 * "MS_GRAPH_CLIENT_ID and MS_GRAPH_CLIENT_SECRET are not set on Railway yet",
 * and showed it for a moment on every load, set or not. Only the platform owner
 * can set them, so only they read the names; everyone else reads plain words.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ status: undefined as any, role: "user" }));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 1, role: h.role } }) }));
vi.mock("@/lib/trpc", () => {
  const noop: any = new Proxy(() => undefined, { get: () => noop, apply: () => undefined });
  const node = (path: string[]): any => new Proxy({}, {
    get(_t, key: string) {
      if (key === "useQuery") return () => ({ data: path.join(".") === "graph.status" ? h.status : undefined, isLoading: !h.status, isError: false });
      if (key === "useMutation") return () => ({ mutate: () => {}, isPending: false });
      if (key === "useUtils") return () => noop;
      return node([...path, key]);
    },
  });
  return { trpc: node([]) };
});

import { MicrosoftGraphCard } from "../client/src/components/usip/MicrosoftGraph";

const card = () => renderToStaticMarkup(createElement(MicrosoftGraphCard)).replace(/&#x27;/g, "'");
const status = (envConfigured: boolean) => ({ envConfigured, connected: false, needsReconnect: false, msEmail: null, onenoteSyncedAt: null, lastSyncResult: null });
const SETTING = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/;

beforeEach(() => { h.status = undefined; h.role = "user"; });

describe("the Microsoft 365 card", () => {
  it("not set up: a member reads plain words and can't press Connect", () => {
    h.status = status(false);
    const html = card();
    expect(html).toContain("Connecting a Microsoft account isn't available in Velocity yet. There is nothing for you to set up.");
    expect(html).not.toMatch(SETTING);
    expect(html).not.toContain("Railway");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*Connect Microsoft account/);
  });

  it("not set up: the platform owner reads which settings are missing", () => {
    h.status = status(false);
    h.role = "admin";
    const html = card();
    expect(html).toContain("MS_GRAPH_CLIENT_ID");
    expect(html).toContain("MS_GRAPH_CLIENT_SECRET");
    expect(html).not.toContain("nothing for you to set up");
  });

  it("says nothing about setup while it is still loading, or once it is set up", () => {
    for (const s of [undefined, status(true)]) for (const role of ["user", "admin"]) {
      h.status = s;
      h.role = role;
      expect(card()).not.toMatch(/setup pending|isn't available|MS_GRAPH/);
    }
    h.status = status(true);
    expect(card()).not.toContain("disabled=\"\"");
  });
});

describe("error messages", () => {
  const root = join(__dirname, "..");
  /** Read by the platform owner alone, or by the program that calls the membership API: they can act on the name. */
  const OPERATOR = new Set(["server/routers/aiCredentials.ts", "server/membershipApi.ts"]);

  it("none that a member can get names a server setting or the host", () => {
    const files = execFileSync("git", ["ls-files", "server/*.ts", "server/**/*.ts"], { cwd: root, encoding: "utf8" })
      .split("\n").filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !OPERATOR.has(f));
    expect(files.length).toBeGreaterThan(300);
    const named: string[] = [];
    for (const f of Array.from(new Set(files))) {
      const src = readFileSync(join(root, f), "utf8");
      for (const m of src.matchAll(/\bmessage:\s*(["'`])((?:(?!\1).)*)\1|\bfail\((["'`])((?:(?!\3).)*)\3\)/g)) {
        const text = m[2] ?? m[4] ?? "";
        if (/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:KEY|SECRET|TOKEN|ID|URL|PASSWORD)\b|\bRailway\b/.test(text)) named.push(`${f}: ${text.slice(0, 90)}`);
      }
    }
    expect(named).toEqual([]);
  });
});
