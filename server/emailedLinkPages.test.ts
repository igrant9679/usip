/**
 * The pages an emailed link opens (2026-12-31). Each way one can end offers a
 * next step, a link that can't work never offers the same button again, and a
 * server that isn't answering is never told as a bad link.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";

type Failure = { message: string; data?: { code: string } };
const h = vi.hoisted(() => ({
  /** What the page's first read answers. */
  query: {} as Record<string, unknown>,
  /** Fails the page's mutation once, as pressing its button would. */
  fail: null as null | { message: string; data?: { code: string } },
}));
const query = () => ({ data: undefined, error: null, isLoading: false, isFetching: false, refetch: () => {}, ...h.query });
const mutation = (o?: { onError?: (e: unknown) => void }) => {
  const f = h.fail;
  h.fail = null;
  if (f) o?.onError?.(f);
  return { mutate: () => {}, isPending: false };
};
vi.mock("@/lib/trpc", () => ({
  trpc: {
    team: {
      acceptInvitePreview: { useQuery: () => query() }, inviteLinkPreview: { useQuery: () => query() },
      setInvitePassword: { useMutation: () => ({ mutate: () => {}, isPending: false }) }, finaliseAcceptance: { useMutation: (o: never) => mutation(o) },
    },
    profile: { confirmEmailChange: { useMutation: (o: never) => mutation(o) } },
    accountVerification: { confirm: { useMutation: (o: never) => mutation(o) }, resendFromLink: { useMutation: () => ({ mutate: () => {}, isPending: false }) } },
  },
}));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: null, loading: false, unreachable: false, logout: async () => {}, refresh: async () => {} }) }));

import ConfirmEmail from "../client/src/pages/ConfirmEmail";
import InviteAccept from "../client/src/pages/InviteAccept";
import JoinViaLink from "../client/src/pages/JoinViaLink";
import ResetPassword from "../client/src/pages/ResetPassword";
import VerifyEmail from "../client/src/pages/VerifyEmail";
import { profileRouter } from "./routers/profile";

const page = (P: ComponentType, search = "?token=" + "t".repeat(40)) => {
  const location = { search, pathname: "/", href: "", hash: "" };
  vi.stubGlobal("window", { location, addEventListener() {}, removeEventListener() {}, history: { state: null } });
  vi.stubGlobal("location", location);
  vi.stubGlobal("history", { state: null });
  const html = renderToStaticMarkup(createElement(P));
  const buttons = [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").trim()).filter(Boolean);
  return { text: html.replace(/<(?:svg|button).*?<\/(?:svg|button)>/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim(), buttons };
};
const answered = (code: string, message: string): Failure => ({ message, data: { code } });
const HICCUP = answered("INTERNAL_SERVER_ERROR", "Something went wrong on our side. Try again in a moment.");
const read = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

beforeEach(() => { h.query = {}; h.fail = null; });
afterEach(() => vi.unstubAllGlobals());

describe("half a link", () => {
  it.each<[string, ComponentType, string]>([
    ["the new sign-in email", ConfirmEmail, "Open my profile settings"],
    ["the new password", ResetPassword, "Go to sign in"],
    ["the confirmation", VerifyEmail, "Go to sign in"],
    ["the invitation", InviteAccept, "Go to sign in"],
    ["the activation link", JoinViaLink, "Go to sign in"],
  ])("%s: says so in plain words, with a way on", (_, P, button) => {
    const r = page(P, "");
    expect(r.text).toContain("Part of this link is missing.");
    expect(r.text).not.toMatch(/token/i);
    expect(r.buttons).toEqual([button]);
  });
});

describe("the new sign-in email", () => {
  it("a link that can't work leads to where it is asked for, not to the same button", () => {
    h.fail = answered("BAD_REQUEST", "This link is invalid or has expired. Ask for the change again from Settings → Profile.");
    const r = page(ConfirmEmail);
    expect(r.text).toContain("This link is invalid or has expired.");
    expect(r.buttons).toEqual(["Open my profile settings"]);
    expect(read("client/src/pages/ConfirmEmail.tsx")).toContain('to="/v2/settings/profile"');
  });
  it("a hiccup keeps the button", () => {
    h.fail = HICCUP;
    const r = page(ConfirmEmail);
    expect(r.text).toContain("Something went wrong on our side.");
    expect(r.buttons).toEqual(["Use this email to sign in"]);
  });
  it("a link cut short is told like any other that doesn't work", async () => {
    const input = (profileRouter as unknown as { _def: { procedures: Record<string, { _def: { inputs: Array<{ safeParse: (v: unknown) => { success: boolean } }> } }> } })._def.procedures.confirmEmailChange._def.inputs[0];
    expect(input.safeParse({ token: "abc" }).success).toBe(true);
    expect(input.safeParse({ token: "x".repeat(2001) }).success).toBe(false);
  });
});

describe("the new password", () => {
  const src = read("client/src/pages/ResetPassword.tsx");
  it("the form, until the link is known to be dead", () => {
    const r = page(ResetPassword);
    expect(r.buttons).toEqual(["Set new password"]);
  });
  it("a dead link takes the form away and says how to get another; anything else keeps it", () => {
    // The only other 400 the server gives is for a short password, which the page checks first.
    expect(src).toMatch(/if \(password\.length < 8\) \{[\s\S]*?return;[\s\S]*?if \(res\.status === 400\) \{\n        setDead\([\s\S]*?return;\n      \}\n      if \(!res\.ok\) \{\n        setError\(/);
    const dead = src.slice(src.indexOf(") : dead ? ("), src.indexOf(") : done ? ("));
    expect(dead).toContain("<Bad>{dead} {NEW_LINK}</Bad>");
    expect(dead).toContain('<GoTo label="Go to sign in" />');
    expect(dead).not.toContain("<form");
    expect(read("client/src/App.tsx")).toContain("Forgot password?");
    expect(src).toContain('const NEW_LINK = "Press Forgot password? on the sign-in page to get a new one.";');
    const refusals = read("server/passwordAuth.ts").split('app.post("/api/auth/reset-password"')[1].split("app.post(")[0].match(/status\(400\)\.json\(\{ error: "[^"]+"/g);
    expect(refusals).toEqual([
      'status(400).json({ error: "That reset link is invalid or has expired."', 'status(400).json({ error: "Password must be at least 8 characters."', 'status(400).json({ error: "That reset link is invalid or has expired."',
    ]);
  });
});

describe("the invitation", () => {
  it("used or not ours: perhaps they joined already", () => {
    h.query = { error: answered("NOT_FOUND", "Invite link is invalid or has already been used.") };
    const r = page(InviteAccept);
    expect(r.text).toContain("If you've already joined, sign in as usual. If not, ask your workspace administrator for a new invitation.");
    expect(r.buttons).toEqual(["Go to sign in"]);
  });
  it.each([["our side", HICCUP], ["no connection", { message: "Failed to fetch" }]])("%s: try again, and no word of a bad invitation", (_, error) => {
    h.query = { error };
    const r = page(InviteAccept);
    expect(r.text).toContain("We couldn't check your invitation");
    expect(r.text).not.toMatch(/administrator|new invitation|problem/i);
    expect(r.buttons).toEqual(["Try again"]);
  });
  it("joining failed: again only when that can help", () => {
    h.query = { data: { workspaceName: "Demo", role: "rep", userName: null, userEmail: "a@example.com", expiresAt: null, hasAccount: true } };
    h.fail = HICCUP;
    expect(page(InviteAccept).buttons).toEqual(["Try again", "Go to Dashboard"]);
    h.fail = answered("FORBIDDEN", "This invitation was sent to another address.");
    expect(page(InviteAccept).buttons).toEqual(["Go to Dashboard"]);
  });
});

describe("the activation link", () => {
  it.each([
    ["used", "This activation link has already been used. If it was you, sign in as usual. If not, ask whoever shared the link to send you a fresh one."],
    ["expired", "This activation link has expired. Ask whoever shared the link to send you a fresh one."],
    ["not_found", "This activation link is not valid. Ask whoever shared the link to send you a fresh one."],
  ])("%s", (reason, text) => {
    h.query = { data: { valid: false, reason } };
    const r = page(JoinViaLink);
    expect(r.text).toContain(text);
    expect(r.buttons).toEqual(["Go to sign in"]);
  });
  it("cut short: not valid", () => {
    h.query = { error: answered("BAD_REQUEST", "The token needs at least 10 characters.") };
    const r = page(JoinViaLink);
    expect(r.text).toContain("This activation link is not valid.");
    expect(r.buttons).toEqual(["Go to sign in"]);
  });
  it.each<[string, Record<string, unknown>]>([
    ["our side", { error: HICCUP }], ["no connection", { error: { message: "Failed to fetch" } }], ["no database", { data: { valid: false, reason: "unavailable" } }],
  ])("%s: try again, and no word of a bad link", (_, q) => {
    h.query = q;
    const r = page(JoinViaLink);
    expect(r.text).toContain("We couldn't check this link");
    expect(r.text).not.toMatch(/not valid|fresh one/);
    expect(r.buttons).toEqual(["Try again"]);
  });
});
