/**
 * What a campaign sells, chosen from the lists of campaigns (owner, 2027-01-02):
 * the Campaigns page's menu and a button beside each campaign on the hub.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const h = vi.hoisted(() => ({ products: undefined as any[] | undefined, options: null as any, saved: [] as any[], refreshed: [] as string[], said: [] as string[], buttons: [] as any[], dialog: null as any, pending: false }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      are: { invalidate: async () => { h.refreshed.push("are"); } }, products: { invalidate: async () => { h.refreshed.push("products"); } },
      prospects: { outreach: { invalidate: async () => {} } }, attention: { summary: { invalidate: async () => {} } },
    }),
    products: { list: { useQuery: () => ({ data: h.products }) } },
    are: { campaigns: { update: { useMutation: (o: any) => { h.options = o; return { isPending: h.pending, mutate: (v: any, own: any) => { h.saved.push(v); own.onSuccess(); } }; } } } },
  },
}));
vi.mock("sonner", () => ({ toast: { success: (t: string) => h.said.push(t), error: (t: string) => h.said.push(`error: ${t}`) } }));
vi.mock("@/components/ui/dialog", () => {
  const plain = (p: any) => createElement("div", null, p.children);
  return { Dialog: (p: any) => { h.dialog = p; return createElement("div", { role: "dialog" }, p.children); }, DialogContent: plain, DialogHeader: plain, DialogFooter: plain, DialogTitle: plain, DialogDescription: plain };
});
vi.mock("@/components/ui/button", () => ({ Button: (p: any) => { h.buttons.push(p); const { variant, size, onClick, ...rest } = p; return createElement("button", rest); } }));
vi.mock("@/components/ui/select", () => {
  const plain = (tag: string) => (p: any) => createElement(tag, { ...(p.value !== undefined ? { "data-value": p.value } : {}), ...(p["aria-label"] ? { "aria-label": p["aria-label"] } : {}) }, p.children);
  return { Select: plain("div"), SelectContent: plain("ul"), SelectGroup: plain("section"), SelectLabel: plain("h6"), SelectItem: plain("li"), SelectTrigger: plain("button"), SelectValue: () => null };
});

import { CampaignProductButton, CampaignProductDialog } from "../client/src/components/usip/are/CampaignProductDialog";
import { HubCampaign, HubGroup } from "../client/src/components/usip/are/HubCampaigns";

const read = (p: string) => readFileSync(join(__dirname, "..", p), "utf8").replace(/\r\n/g, "\n");
const draw = (el: ReactNode) => renderToStaticMarkup(createElement(Router, { ssrPath: "/are" }, el));
const campaign = (id: number, productId: number | null = null) => ({ id, name: `Spring ${id}`, productId, prospectsContacted: id }) as any;
let closed = 0;
const box = (c = campaign(7)) => draw(createElement(CampaignProductDialog, { campaign: c, onClose: () => { closed++; } }));
const button = (text: string) => h.buttons.find((b) => b.children === text);

beforeEach(() => {
  Object.assign(h, { products: [{ id: 1, name: "Kite Ledger", category: null, active: true }, { id: 2, name: "Harbor Audits", category: null, active: true }], options: null, saved: [], refreshed: [], said: [], buttons: [], dialog: null, pending: false });
  closed = 0;
});

describe("the box", () => {
  it("names the campaign, starts on what it sells, and says what choosing one does", () => {
    const html = box(campaign(7, 2));
    expect(html).toContain("Spring 7");
    expect(html).toMatch(/<div data-value="2"><button aria-label="Product or service">/);
    expect(html).toContain("Emails already written keep their words until you regenerate them.");
    expect(html).toContain('<a href="/products/2" class="underline">Open Harbor Audits</a>');
    expect(html).toContain('<a href="/products" class="underline">Product catalog</a>');
  });

  it("there is nothing to save until another one is chosen, nor while it is saving", () => {
    box(campaign(7, 2));
    expect(button("Save").disabled).toBe(true);
    h.pending = true; h.buttons = [];
    box(campaign(7, 2));
    expect(button("Saving…").disabled).toBe(true);
    expect(read("client/src/components/usip/are/CampaignProductDialog.tsx")).toContain("disabled={save.isPending || product === campaign.productId}");
  });

  it("saves that one field of that campaign, says so, and closes", async () => {
    box(campaign(7, 2)); button("Save").onClick();
    box(campaign(8)); h.buttons.filter((b) => b.children === "Save").at(-1).onClick();
    expect(h.saved).toEqual([{ id: 7, productId: 2 }, { id: 8, productId: null }]);
    expect(h.said).toEqual(['"Spring 7" sells Harbor Audits now', '"Spring 8" sells nothing in particular now']);
    expect(closed).toBe(2);
    await h.options.onSuccess();
    expect(h.refreshed.sort()).toEqual(["are", "products"]);
    h.options.onError({ message: "Product not found" });
    expect(h.said.at(-1)).toBe("error: Product not found");
  });

  it("closes without saving", () => {
    box(); button("Cancel").onClick(); h.dialog.onOpenChange(false);
    expect([closed, h.saved]).toEqual([2, []]);
  });

  it("a workspace that lists no products is told where to add them", () => {
    h.products = [];
    const html = box();
    expect(html).toContain("This workspace lists no products or services yet.");
    expect(html).toContain('href="/products"');
    expect([button("Save"), button("Close") != null]).toEqual([undefined, true]);
    // Still loading, and one that sells an archived product: the choice stays.
    h.products = undefined; h.buttons = [];
    expect(box()).not.toContain("lists no products");
    h.products = [{ id: 3, name: "Old Thing", category: null, active: false }]; h.buttons = [];
    expect(box(campaign(7, 3))).toContain("Old Thing (archived)");
  });
});

describe("the hub", () => {
  it("the button says what it sells, or that it can be chosen, and whose it is", () => {
    const b = (c: any) => draw(createElement(CampaignProductButton, { campaign: c }));
    expect(b(campaign(7, 1))).toMatch(/aria-label="Kite Ledger: Spring 7".*Kite Ledger<\/span>/);
    expect(b(campaign(7))).toMatch(/aria-label="What it sells: Spring 7".*What it sells<\/span>/);
    expect(b(campaign(7))).not.toContain("dialog");
  });

  it("stands beside the row's link, not in it", () => {
    const html = draw(createElement(HubCampaign, { c: campaign(7), children: "Spring 7" }));
    expect(html).toMatch(/<a href="\/are\/campaigns\/7"[^>]*>Spring 7<\/a><button/);
  });

  it("three of a kind, with a way to all of them", () => {
    const group = (n: number, dashed?: boolean) => draw(createElement(HubGroup, { title: "Paused", campaigns: Array.from({ length: n }, (_, i) => campaign(i + 1)), mark: null, said: (c: any) => `${c.prospectsContacted} contacted`, dashed }));
    expect(group(0)).toBe("");
    expect(group(3).match(/href="\/are\/campaigns\//g)).toHaveLength(3);
    expect(group(3)).not.toContain("Show all");
    expect(group(5).match(/href="\/are\/campaigns\//g)).toHaveLength(3);
    expect(group(5)).toMatch(/Paused \(5\).*2 contacted.*aria-expanded="false"[^>]*>Show all 5</);
    expect([group(1, true).includes("border-dashed"), group(1).includes("border-dashed")]).toEqual([true, false]);
    expect(read("client/src/components/usip/are/HubCampaigns.tsx")).toContain("(all ? campaigns : campaigns.slice(0, 3)).map(");
  });

  it("every campaign on it is drawn this way", () => {
    const hub = read("client/src/pages/usip/AREHub.tsx");
    for (const kind of ["paused", "draft", "completed"]) expect(hub).toContain(`campaigns={${kind}Campaigns}`);
    // With four figures in the row, a button beside them cut the name to a few letters.
    expect(hub).toContain('<HubCampaign c={c} under className="bg-card hover:shadow-sm">');
    expect(draw(createElement(HubCampaign, { c: campaign(7), under: true, children: "Spring 7" }))).not.toContain("sm:flex-row");
    expect(draw(createElement(HubCampaign, { c: campaign(7), children: "Spring 7" }))).toContain("sm:flex-row");
    expect(hub).not.toContain("<Link key={c.id}");
  });
});

describe("the Campaigns page", () => {
  it("its menu opens the box for that campaign, and an archived one has no such choice", () => {
    const page = read("client/src/pages/usip/ARECampaigns.tsx");
    expect(page).toMatch(/\{!c\.archivedAt && <DropdownMenuItem title="[^"]*" onClick=\{\(\) => setSelling\(c\)\}><Package className="size-4 mr-2" \/> What it sells<\/DropdownMenuItem>\}/);
    expect(page).toContain("{selling && <CampaignProductDialog key={selling.id} campaign={selling} onClose={() => setSelling(null)} />}");
  });
});
