/**
 * Brand voice asks only for what is used (2026-12-31).
 *
 * Its page asked for a sender name and address, a signature "appended to all
 * outbound emails" and two colours "used in email templates". Nothing read
 * them. The colour is true now, from Settings, Branding; the rest is gone from
 * the page and from what the server takes.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ admin: true, profile: null as any }));
vi.mock("@/lib/trpc", () => ({ trpc: new Proxy({}, { get: (_t, ns: string) => ns === "useUtils" ? () => ({}) : new Proxy({}, { get: (_u, proc: string) => ({
  useQuery: () => ({ data: ns === "brandVoice" && proc === "get" ? h.profile : undefined, isLoading: false, error: null }),
  useMutation: () => ({ mutate: () => {}, isPending: false }),
}) }) }) }));
vi.mock("wouter", () => ({ Link: ({ href, children }: any) => createElement("a", { href }, children), useLocation: () => ["/x", () => {}] }));
vi.mock("@/components/usip/Shell", () => ({ Shell: ({ children }: any) => createElement("main", null, children), PageHeader: ({ children }: any) => createElement("header", null, children) }));
vi.mock("@/components/usip/QueryState", () => ({ FailedLoadsBanner: () => null }));
// A static render runs no effects, so the page is given the form its answer would fill.
vi.mock("@/hooks/useFormFrom", async (a) => ({ ...(await a<object>()), useFormFrom: (blank: object) => ({ form: h.profile ?? blank, set: () => {}, dirty: false, fill: () => {}, saved: () => {} }) }));
vi.mock("@/hooks/useWorkspaceRole", () => ({ useWorkspaceRole: () => ({ isAdmin: h.admin, isManager: true }) }));

import { contrastRatio } from "../client/src/lib/accentFill";
import { blocksInBrand, DEFAULT_BLOCK_COLOR, propsInBrand } from "../client/src/lib/brandBlocks";
import { addWords, MAX_BRAND_WORDS } from "../client/src/lib/brandWords";
import BrandVoicePage from "../client/src/pages/usip/BrandVoice";
import { BLOCK_DEFS, STARTER_TEMPLATES } from "../client/src/pages/usip/EmailBuilder";

const read = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");
const between = (s: string, a: string, b: string) => { const i = s.indexOf(a); expect(i, a).toBeGreaterThan(-1); const j = s.indexOf(b, i); expect(j, b).toBeGreaterThan(i); return s.slice(i, j); };

describe("a new email block's colour", () => {
  const button = BLOCK_DEFS.find((d) => d.type === "button")!.defaultProps;
  it("is the workspace's, with a label that can be read on it", () => {
    for (const brand of ["#C0561B", "#F5D90A", "#0f172a", "#ffffff"]) {
      const p = propsInBrand(button, brand);
      expect(p, brand).toMatchObject({ label: button.label, bgColor: brand });
      expect(contrastRatio(p.bgColor, p.textColor), brand).toBeGreaterThanOrEqual(4.5);
    }
  });
  it("stays as it was without a colour, with the default one, or with one that isn't a colour", () => {
    for (const brand of [undefined, null, "", DEFAULT_BLOCK_COLOR, DEFAULT_BLOCK_COLOR.toLowerCase(), "red", "#12", "#fff;x:url(a)"]) expect(propsInBrand(button, brand), String(brand)).toBe(button);
  });
  it("leaves a colour somebody chose, and blocks without one", () => {
    const blocks = [{ type: "header", props: { bgColor: "#1e293b", textColor: "#ffffff" } }, { type: "text", props: { content: "Hi" } }, { type: "divider" }, { type: "button", props: { bgColor: "#14b89a", textColor: "#ffffff" } }];
    expect(blocksInBrand(blocks, "#C0561B")).toEqual([...blocks.slice(0, 3), { type: "button", props: { bgColor: "#C0561B", textColor: "#ffffff" } }]);
    expect(blocks[3].props!.bgColor).toBe("#14b89a");
  });
  it("reaches every way a block is made: added, a starter layout, and the AI's", () => {
    const src = read("client/src/pages/usip/EmailBuilder.tsx");
    expect(src).toContain("const useBrandColor = () => trpc.workspace.getBranding.useQuery().data?.brandPrimary;");
    expect(src.match(/const brand = useBrandColor\(\);/g)).toHaveLength(2);
    expect(between(src, "const addBlock = (type: BlockType) => {", "const updateBlock = ")).toContain("props: propsInBrand({ ...def.defaultProps }, brand),");
    expect(src).toContain("const withIds = blocksInBrand(tmpl.blocks, brand).map(");
    expect(src).toContain("designData: blocksInBrand(blocks, brand)");
    // The starters and the AI's example wear the default, or nothing would be replaced.
    expect(STARTER_TEMPLATES.flatMap((t) => t.blocks).filter((b) => b.type === "button").every((b) => b.props.bgColor === DEFAULT_BLOCK_COLOR)).toBe(true);
    expect(read("server/routers/emailBuilder.ts").match(/"bgColor": "#14B89A"/g)).toHaveLength(2);
  });
});

describe("the Brand voice page", () => {
  beforeEach(() => { h.admin = true; h.profile = { tone: "direct", vocabulary: ["plain"], avoidWords: ["synergy", "leverage"], applyToAI: true, signatureHtml: "<p>Old</p>", fromName: "Old name" }; });
  const page = () => renderToStaticMarkup(createElement(BrandVoicePage));

  it("asks for nothing that isn't used, and says where those are set", () => {
    const html = page();
    expect(html).not.toMatch(/From Name|From Email|appended to all|Secondary Color|Old name|Old<|Used in email templates/);
    const links = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    expect(links).toEqual(["/v2/settings/sending-accounts", "/v2/settings/signature", "/v2/settings/branding"]);
    const hub = read("client/src/pages/usip/SettingsHub.tsx");
    for (const l of links) expect(hub, l).toContain(`{ id: "${l.split("/").pop()}", label:`);
    expect(html).toContain(">1 word<");
    expect(html).toContain(">2 words<");
  });
  it("is there to read for somebody who can't change it", () => {
    h.admin = false;
    const html = page();
    expect(html).toContain("Only workspace admins can change the brand voice.");
    expect(html).toContain("synergy");
    expect(html).not.toMatch(/aria-label="(Remove|Add to) /);
    expect(html.match(/<button[^>]*aria-pressed[^>]*>/g)!.every((b) => b.includes("disabled"))).toBe(true);
    h.admin = true;
    expect(page()).toMatch(/aria-label="Remove synergy"/);
  });
  it("the server takes no more than the page asks, so the assistant can't set a signature nobody gets", () => {
    const save = between(read("server/routers/emailBuilder.ts"), "save: adminWsProcedure\n    .input(\n      z.object({\n        tone: z.enum([\"professional\"", ".mutation(");
    expect([...save.matchAll(/^ {8}(\w+): z\./gm)].map((m) => m[1])).toEqual(["tone", "vocabulary", "avoidWords", "applyToAI"]);
  });
});

describe("the brand's words", () => {
  it("are added one by one or with commas, each once, and no more than the AI is given", () => {
    expect(addWords(["plain"], " synergy, Leverage,, SYNERGY ,Plain")).toEqual(["plain", "synergy", "Leverage"]);
    expect(addWords(["a"], " , ")).toEqual(["a"]);
    const many = Array.from({ length: MAX_BRAND_WORDS }, (_, i) => `w${i}`);
    expect(addWords(many.slice(0, 49), "x, y")).toHaveLength(50);
    expect(addWords(many, "one more")).toEqual(many);
    expect(read("server/services/brandContext.ts")).toContain(`const asList = (v: unknown, max = ${MAX_BRAND_WORDS}): string[] =>`);
    for (const f of ["components/usip/settings/BrandingSection.tsx", "pages/usip/BrandVoice.tsx"]) expect(read(`client/src/${f}`), f).toMatch(/onChange\(addWords\((value, draft|words, input)\)\);/);
  });
});
