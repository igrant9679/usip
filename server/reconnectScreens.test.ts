/**
 * Which screen shows while the server has not answered (2026-12-27): never the
 * sign-in form, the new-password form of an invitation, or a spinner that does
 * not end.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const h = vi.hoisted(() => ({ ws: {} as any }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => h.ws }));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ logout: async () => {} }) }));
vi.mock("@/lib/trpc", () => {
  const idle = { useQuery: () => ({ data: undefined }) };
  return { trpc: { workspace: { access: idle, signUp: idle } } };
});
vi.mock("@/components/usip/CreateOwnWorkspace", () => ({ CreateOwnWorkspace: () => null }));
vi.mock("@/components/usip/EmailVerificationBanner", () => ({ EmailVerificationBanner: () => null }));
vi.mock("@/components/usip/PendingInvitations", () => ({ PendingInvitations: () => null }));

import { WorkspaceAccessGate } from "../client/src/components/usip/WorkspaceAccessGate";
import { Reconnecting } from "../client/src/components/usip/Reconnecting";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
/** The text between two anchors, both of which must be there once. */
const between = (src: string, from: string, to: string) => {
  const a = src.split(from);
  expect(a.length, from).toBe(2);
  const b = a[1].split(to);
  expect(b.length, to).toBeGreaterThan(1);
  return b[0];
};
const gate = () => renderToStaticMarkup(createElement(WorkspaceAccessGate, null, createElement("p", null, "the app")));

beforeEach(() => { h.ws = { workspaces: [], current: null, isLoading: false, unreachable: false, switchTo: () => {}, retry: () => {} }; });

describe("the workspace list", () => {
  it("never loaded: says it is reconnecting, not an endless spinner", () => {
    h.ws.unreachable = true;
    expect(gate()).toContain("Reconnecting to Velocity");
    // The next try is running: still the same screen.
    h.ws.isLoading = true;
    expect(gate()).toContain("Reconnecting to Velocity");
  });

  it("really empty is not 'reconnecting', and a loaded one opens the app", () => {
    expect(gate()).not.toContain("Reconnecting");
    const mine = { id: 2, name: "LSI", role: "rep", archivedAt: null };
    h.ws = { ...h.ws, workspaces: [mine], current: mine };
    expect(gate()).toContain("the app");
  });
});

describe("the screen itself", () => {
  it("says the person is not signed out, that it opens by itself, and offers a try now", () => {
    const out = renderToStaticMarkup(createElement(Reconnecting, { onRetry: () => {} }));
    expect(out).toContain('role="status"');
    expect(out).toContain("signed you out");
    expect(out).toContain("opens by itself");
    expect(out).toContain("Try now");
  });
});

describe("where 'who is signed in' is read", () => {
  const line = "if (unreachable) return <Reconnecting onRetry={() => void refresh()} />;";

  it("the app's front door asks before it shows the sign-in form", () => {
    expect(between(read("client/src/App.tsx"), "function AuthGate(", "return <Landing")).toContain(line);
  });

  it("an invitation asks before it offers a new password", () => {
    expect(between(read("client/src/pages/InviteAccept.tsx"), "export default function InviteAccept(", "if (previewQuery.isLoading || authLoading)")).toContain(line);
  });

  it("the redirect to the sign-in page waits for an answer too", () => {
    const hook = read("client/src/_core/hooks/useAuth.ts");
    expect(between(hook, "if (!redirectOnUnauthenticated) return;", "window.location.href =")).toContain("|| unreachable) return;");
    expect(hook).toContain("refetchInterval: reconnectInterval,");
  });

  it("the workspace list asks again by itself", () => {
    expect(between(read("client/src/contexts/WorkspaceContext.tsx"), "trpc.workspace.list.useQuery(", ");")).toContain("refetchInterval: reconnectInterval");
  });
});
