/**
 * Fit rules where there are none yet (2026-12-31). The sample data comes with
 * a set that holds no rule and made-up scores: its page showed an empty form
 * and "Scored 76 of 126 people", turning for good, since nothing is ever
 * scored by no rules. A workspace like that starts from the same card as one
 * without a set.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({ queries: {} as Record<string, unknown>, mutations: {} as Record<string, unknown>, isAdmin: true }));
vi.mock("@/lib/trpc", () => {
  const proc = (path: string) => ({ useQuery: () => h.queries[path] ?? { data: undefined, isError: false }, useMutation: () => ({ mutate: () => {}, ...(h.mutations[path] as object) }) });
  return { trpc: new Proxy({ useUtils: () => ({}) } as Record<string, unknown>, { get: (t, r: string) => (r in t ? t[r] : new Proxy({}, { get: (_u, p: string) => proc(`${r}.${p}`) })) }) };
});
vi.mock("@/components/usip/Shell", async () => {
  const { createElement: el } = await import("react");
  return { Shell: ({ children }: any) => el("main", null, children), PageHeader: () => null, SubNav: () => null, QueryError: ({ what }: any) => el("p", null, `Couldn't load ${what}`) };
});
vi.mock("wouter", async () => {
  const { createElement: el } = await import("react");
  return { Link: ({ href, children }: any) => el("a", { href }, children), useLocation: () => ["/v2/settings/fit-rules", () => {}], useSearch: () => "" };
});
vi.mock("@/hooks/useWorkspaceRole", () => ({ useWorkspaceRole: () => ({ isAdmin: h.isAdmin }) }));
vi.mock("@/lib/leaveGuard", () => ({ askBeforeLeaving: (go: () => void) => go(), useUnsavedChangesGuard: () => {} }));

import FitRulesPage from "../client/src/pages/usip/FitRules";
import { FIT_RATINGS, FIT_STARTER } from "@shared/fitRules";

const page = (active: unknown, progress = { total: 126, waiting: 0 }) => {
  h.queries["scoring.fitRules"] = { data: { active, earlier: [], ...progress }, isLoading: false };
  h.queries["scoring.fitProgress"] = { data: progress };
  return renderToStaticMarkup(createElement(FitRulesPage));
};
const set = (rules: unknown) => ({ name: "Ideal buyer fit", version: "v1", changedAt: new Date(0), rules });

beforeEach(() => { h.queries = {}; h.mutations = {}; h.isAdmin = true; });

it("without a set, it offers a start and says what is missing", () => {
  const html = page(null);
  expect(html).toContain("No fit rules yet");
  expect(html).toContain("every one of your people says “Not scored”");
  expect(html).toContain("Start with a suggestion");
});
it("a set that holds no rule is no rules yet, and its scores are nobody's rules", () => {
  for (const sections of [[], [{ name: "Empty", best: true, rules: [] }]]) {
    const html = page(set({ ...FIT_STARTER.person, sections }));
    expect(html).toContain("No fit rules yet");
    expect(html).toContain("Any score you see now isn&#x27;t by a rule of yours.");
    expect(html).not.toContain("says “Not scored”");
    expect(html).not.toContain("Name of these rules");
  }
});
it("a set with rules is shown as it is", () => {
  const html = page(set(FIT_STARTER.person));
  expect(html).not.toContain("No fit rules yet");
  expect(html).toContain("Name of these rules");
});
it("a rule still without words isn't said to match nobody", () => {
  const rule = (value: string[]) => ({ field: "title", op: "mentions", points: 10, kind: "adds" as const, note: null, value });
  const rules = { ...FIT_STARTER.person, sections: [{ name: "What they do", best: true, rules: [rule(["principal"]), rule([])] }] };
  const none = Object.fromEntries(FIT_RATINGS.map((r) => [r.id, 0]));
  h.mutations["scoring.tryFitRules"] = {
    isPending: false, variables: { object: "person", rules },
    data: { looked: 50, total: 50, then: none, now: null, matches: [[0, 0]], ruledOut: 0, examples: [], suggested: null },
  };
  const html = page(set(rules));
  expect(html.split("Matches none of the 50 it was tried on.").length - 1).toBe(1);
});
