/**
 * What Settings → Sharing and the settings pages show about settings that
 * follow another workspace (owner, 2026-12-31). The rules behind them are
 * pinned in sharedSettings.test.ts.
 */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ admin: true, followed: [] as unknown, groups: [] as unknown }));
vi.mock("@/lib/trpc", () => {
  const mutation = { useMutation: () => ({ mutate: () => {}, isPending: false }) };
  return { trpc: {
    useUtils: () => ({ invalidate: async () => {} }),
    workspaceSharing: {
      followed: { useQuery: () => ({ data: h.followed }) },
      settings: { useQuery: () => ({ data: h.groups, isLoading: false, error: null }) },
      shareSettings: mutation, unshareSettings: mutation, stopFollowing: mutation,
    },
  } };
});
vi.mock("@/hooks/useWorkspaceRole", () => ({ useWorkspaceRole: () => ({ isAdmin: h.admin }) }));
vi.mock("wouter", () => ({ Link: ({ href, children }: { href: string; children: unknown }) => createElement("a", { href }, children as never) }));

import { FollowsNote } from "../client/src/components/usip/settings/FollowsNote";
import { FollowedSettingsCard, SettingsSharingCard } from "../client/src/components/usip/settings/SharedSettings";

const text = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").replace(/ ([.,])/g, "$1").trim();
const group = (id: string, label: string, more: object = {}) => ({ id, label, inText: label.toLowerCase(), what: `About ${label}.`, from: null, sharedWith: [], cannot: [], ...more });
const card = (id = 7) => renderToStaticMarkup(createElement(SettingsSharingCard, { here: "Lender Co", target: { id, name: "Borrower Org" } }));
const box = (html: string, id: string) => html.match(new RegExp(`<button[^>]*id="share-setting-${id}"[^>]*>`))![0];

beforeEach(() => { h.admin = true; h.followed = []; h.groups = []; });

describe("the note on a page that edits settings", () => {
  const f = (group: string, label: string, from = "Lender Co") => ({ group, label, from });

  it("is not there where nothing on the page is followed, or while that is not known", () => {
    h.followed = [f("autopilots", "Autopilots")];
    expect(renderToStaticMarkup(createElement(FollowsNote, { groups: ["company", "brand"] }))).toBe("");
    h.followed = undefined;
    expect(renderToStaticMarkup(createElement(FollowsNote, { groups: ["autopilots"] }))).toBe("");
  });

  it("says whose they are, and to an admin how to stop", () => {
    h.followed = [f("company", "Company profile"), f("brand", "Brand"), f("autopilots", "Autopilots")];
    expect(text(createElement(FollowsNote, { groups: ["company", "brand"] }))).toBe("“Company profile” and “Brand” follow Lender Co, so they are changed there. To change them here, stop following under Sharing.");
    h.admin = false;
    expect(text(createElement(FollowsNote, { groups: ["brand"] }))).toBe("“Brand” follows Lender Co, so it is changed there.");
  });

  it("names each workspace when there are two", () => {
    h.admin = false;
    h.followed = [f("region", "Time zone and currency"), f("sending", "Sending rules", "Third Media")];
    expect(text(createElement(FollowsNote, { groups: ["region", "sending"] }))).toBe("“Time zone and currency” follows Lender Co, so it is changed there. “Sending rules” follows Third Media, so it is changed there.");
  });

  it("stands on every page that edits a group", () => {
    const where: Array<[string, string]> = [
      ["components/usip/settings/BrandingSection.tsx", '["company", "brand"]'],
      ["components/usip/settings/SignatureSection.tsx", '["brand"]'],
      ["pages/usip/BrandVoice.tsx", '["brand"]'],
      ["pages/usip/Settings.tsx", '["region", "sending", "autopilots"]'],
      ["pages/usip/Settings.tsx", '["models"]'],
      ["pages/usip/Settings.tsx", '["sending"]'],
      ["pages/usip/Settings.tsx", '["autopilots"]'],
      ["pages/usip/SettingsHub.tsx", '["sending"]'],
      ["pages/usip/SettingsHub.tsx", '["campaigns"]'],
      ["pages/usip/ARESettings.tsx", '["campaigns"]'],
      ["pages/usip/WorkflowsV2.tsx", '["autopilots"]'],
    ];
    for (const [file, groups] of where) expect(readFileSync(`client/src/${file}`, "utf8"), `${file} ${groups}`).toContain(`<FollowsNote groups={${groups}}`);
  });
});

describe("the card", () => {
  it("ticks what the chosen workspace follows, and offers the rest together", () => {
    h.groups = [group("company", "Company profile", { sharedWith: [{ workspaceId: 7, name: "Borrower Org" }] }), group("brand", "Brand", { sharedWith: [{ workspaceId: 2, name: "Third Media" }] }), group("region", "Time zone and currency")];
    const html = card();
    expect(box(html, "company")).toContain('aria-checked="true"');
    expect(box(html, "brand")).toContain('aria-checked="false"');
    expect(html).toContain("Also followed by Third Media.");
    expect(html).toContain("Share the other 2 with Borrower Org");
  });

  it("can't tick what this workspace follows itself, or what the other can't take, and says why", () => {
    h.groups = [group("company", "Company profile", { from: "Third Media" }), group("brand", "Brand", { cannot: [{ workspaceId: 7, why: "Borrower Org shares its own with another workspace." }] }), group("region", "Time zone and currency"), group("sending", "Sending rules")];
    const html = card();
    expect(box(html, "company")).toMatch(/\bdisabled=""/);
    expect(html).toContain("Follows Third Media here");
    expect(box(html, "brand")).toMatch(/\bdisabled=""/);
    expect(html).toContain("Borrower Org shares its own with another workspace.");
    expect(box(html, "region")).not.toMatch(/\bdisabled=""/);
    expect(html).toContain("Share the other 2 with Borrower Org");
    // Another workspace is not held back by what this one can't take.
    expect(box(card(2), "brand")).not.toMatch(/\bdisabled=""/);
  });

  it("lists what this workspace follows, each with a way out, and nothing when it follows none", () => {
    h.groups = [group("company", "Company profile", { from: "Third Media" }), group("brand", "Brand")];
    expect(text(createElement(FollowedSettingsCard, { here: "Lender Co" }))).toBe("Settings Lender Co follows Company profile From Third Media · changed there Stop following");
    h.groups = [group("brand", "Brand")];
    expect(renderToStaticMarkup(createElement(FollowedSettingsCard, { here: "Lender Co" }))).toBe("");
  });
});
